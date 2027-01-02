import { constants as fsConstants } from 'node:fs';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { CheckResult, ProjectChecksOutcome } from '../checks/scripts.js';
import { containsDotGit, isInsideRoot } from '../executor/path-guard.js';
import { MAX_SITE_TEXT_FILE_BYTES } from '../persistence/project-assets.js';

export const HEX40_SHA_RE = /^[a-f0-9]{40}$/;
export const DEMO_ENTITY_ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;

export const DemoStageSchema = z.enum([
  'demo_1_visual',
  'demo_2_interactive',
  'demo_3_candidate',
]);
export type DemoStage = z.infer<typeof DemoStageSchema>;

export const DEMO_STAGE_ORDER: readonly DemoStage[] = Object.freeze([
  'demo_1_visual',
  'demo_2_interactive',
  'demo_3_candidate',
]);

export type DemoFormBehavior =
  | 'disabled_static'
  | 'memory_sandbox'
  | 'explicit_destination';

export interface DemoStageHonestyMeta {
  readonly stage: DemoStage;
  readonly stepNumber: 1 | 2 | 3;
  readonly badge: string;
  readonly title: string;
  readonly honestyLabel: string;
  readonly formBehavior: DemoFormBehavior;
  readonly allowsPublishAttempt: boolean;
}

/**
 * 三级 Demo 硬编码防伪诚实标签（N3A）：
 * 严禁由持久化数据、用户输入或渲染层覆盖文案，任何对外视图均以本常量表为唯一事实来源。
 */
export const DEMO_STAGE_HONESTY_MAP: Readonly<Record<DemoStage, DemoStageHonestyMeta>> =
  Object.freeze({
    demo_1_visual: Object.freeze({
      stage: 'demo_1_visual',
      stepNumber: 1,
      badge: '【视觉效果稿】',
      title: 'Demo 1：框架与视觉稿',
      honestyLabel: '【视觉效果稿】静态布局与移动端排版演示，不承诺真实数据连通',
      formBehavior: 'disabled_static',
      allowsPublishAttempt: false,
    }),
    demo_2_interactive: Object.freeze({
      stage: 'demo_2_interactive',
      stepNumber: 2,
      badge: '【交互演示稿】',
      title: 'Demo 2：交互流程稿',
      honestyLabel:
        '【交互演示稿】Mock 模拟数据驱动，表单提交仅暂存于本地内存沙箱，未接入持久化',
      formBehavior: 'memory_sandbox',
      allowsPublishAttempt: false,
    }),
    demo_3_candidate: Object.freeze({
      stage: 'demo_3_candidate',
      stepNumber: 3,
      badge: '【真实预览稿】',
      title: 'Demo 3：全功能发布候选稿',
      honestyLabel:
        '【真实预览稿】数据去向明确，自动化验收通过后待双轨确认解锁发布',
      formBehavior: 'explicit_destination',
      allowsPublishAttempt: true,
    }),
  });

export function getDemoStageHonesty(stage: DemoStage): DemoStageHonestyMeta {
  const meta = DEMO_STAGE_HONESTY_MAP[stage];
  if (!meta) {
    throw new Error(`未知的 Demo 阶段标识：${String(stage)}`);
  }
  return { ...meta };
}

export function listAllDemoStageHonesty(): DemoStageHonestyMeta[] {
  return DEMO_STAGE_ORDER.map((s) => getDemoStageHonesty(s));
}

export function resolveNextDemoStage(current: DemoStage | null): DemoStage {
  if (current === null) return 'demo_1_visual';
  if (current === 'demo_1_visual') return 'demo_2_interactive';
  return 'demo_3_candidate';
}

export const BoundingBoxSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().min(0),
    height: z.number().finite().min(0),
  })
  .strict();
export type AnnotationBoundingBox = z.infer<typeof BoundingBoxSchema>;

export const MAX_VISUAL_ANNOTATIONS = 500;

export const VisualAnnotationStatusSchema = z.enum(['pending', 'resolved', 'discarded']);
export type VisualAnnotationStatus = z.infer<typeof VisualAnnotationStatusSchema>;

export const VisualAnnotationSchema = z
  .object({
    id: z.string().regex(DEMO_ENTITY_ID_RE),
    demoStage: DemoStageSchema,
    pagePath: z.string().min(1).max(200),
    selector: z.string().min(1).max(300),
    elementText: z.string().max(500),
    boundingBox: BoundingBoxSchema,
    comment: z.string().min(1).max(1000),
    createdAt: z.string().min(1).max(64),
    linkedTaskId: z.string().regex(DEMO_ENTITY_ID_RE).nullable(),
    resolvedCommitSha: z.string().regex(HEX40_SHA_RE).nullable(),
    status: VisualAnnotationStatusSchema.optional(),
  })
  .strict();
export type VisualAnnotation = z.infer<typeof VisualAnnotationSchema>;

export const AnnotationActionSchema = z.union([
  z.object({ replaceAnnotationId: z.string().regex(DEMO_ENTITY_ID_RE) }).strict(),
  z.object({ dismissAnnotationId: z.string().regex(DEMO_ENTITY_ID_RE) }).strict(),
]);
export type DemoAnnotationInput = z.infer<typeof AnnotationActionSchema> | NewDemoAnnotationInput;

export interface NewDemoAnnotationInput {
  demoStage?: DemoStage;
  route?: string;
  selector: string;
  elementText?: string;
  boundingBox: AnnotationBoundingBox;
  comment: string;
}

export interface VisualAnnotationInput extends NewDemoAnnotationInput {
  pagePath?: string;
}

const RawAnnotationInputSchema = z
  .object({
    demoStage: DemoStageSchema.optional(),
    route: z.string().max(200).optional(),
    pagePath: z.string().max(200).optional(),
    selector: z.string().min(1).max(300),
    elementText: z.string().max(500).optional(),
    boundingBox: BoundingBoxSchema,
    comment: z.string().min(1).max(1000),
  })
  .strict();

/**
 * 校验并规范化站点内部页面路径（例如 `/`、`/index.html`、`#sec-gallery`）：
 * 严禁传入宿主绝对路径、`..` 穿越、反斜杠或外链协议。
 */
export function normalizeSitePagePath(raw?: string): string {
  const trimmed = (raw ?? '/').trim();
  if (!trimmed) return '/';
  if (
    trimmed.length > 200 ||
    trimmed.includes('\0') ||
    trimmed.includes('\\') ||
    /^[a-zA-Z]:/.test(trimmed) ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ||
    trimmed.startsWith('//')
  ) {
    throw new Error('批注页面位置无效：仅允许站内相对页面路由（如 / 或 #区块），禁止传入外部链接或系统路径。');
  }
  if (!trimmed.startsWith('/') && !trimmed.startsWith('#')) {
    throw new Error('批注页面位置必须以 / 或 # 开头。');
  }
  const withoutHash = trimmed.split('#')[0] ?? '';
  const withoutQuery = withoutHash.split('?')[0] ?? '';
  const segments = withoutQuery.split('/').filter(Boolean);
  if (segments.some((s) => s === '.' || s === '..' || s.startsWith('.'))) {
    throw new Error('批注页面位置不允许包含 .. 或隐藏目录段。');
  }
  return trimmed;
}

export function createDemoEntityId(prefix: 'ann' | 'snap'): string {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
}

export function validateVisualAnnotationInput(
  raw: unknown,
  currentStage: DemoStage,
): {
  demoStage: DemoStage;
  pagePath: string;
  selector: string;
  elementText: string;
  boundingBox: AnnotationBoundingBox;
  comment: string;
} {
  const parsed = RawAnnotationInputSchema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join('.') || 'annotation'}: ${i.message}`)
      .join('；');
    throw new Error(`视觉批注参数无效：${detail}`);
  }
  const data = parsed.data;
  const pageInput = data.route !== undefined ? data.route : data.pagePath;
  const pagePath = normalizeSitePagePath(pageInput);
  const selector = data.selector.replace(/[\r\n\0]+/g, ' ').trim();
  if (!selector) {
    throw new Error('视觉批注缺少目标元素选择器。');
  }
  const comment = data.comment.replace(/\0/g, '').trim();
  if (!comment) {
    throw new Error('请填写具体的修改意见。');
  }
  const elementText = (data.elementText ?? '').replace(/\0/g, '').trim().slice(0, 500);
  return {
    demoStage: data.demoStage ?? currentStage,
    pagePath,
    selector,
    elementText,
    boundingBox: {
      x: Number(data.boundingBox.x),
      y: Number(data.boundingBox.y),
      width: Number(data.boundingBox.width),
      height: Number(data.boundingBox.height),
    },
    comment,
  };
}

/**
 * 确定性纯函数：将视觉批注转换为结构化修改需求文本，交由现有 TaskController.createTask 在隔离 worktree 中施工。
 * 相同入参输出逐字节一致，且严格控制在 4000 字以内。
 */
export function formatVisualAnnotationTaskRequest(
  annotation: Pick<
    VisualAnnotation,
    'id' | 'demoStage' | 'pagePath' | 'selector' | 'elementText' | 'boundingBox' | 'comment'
  >,
  opts: { siteName?: string } = {},
): string {
  const honesty = getDemoStageHonesty(annotation.demoStage);
  const box = annotation.boundingBox;
  const snippet = annotation.elementText.trim() || '（无可见文字）';
  const headerTitle = opts.siteName?.trim()
    ? `【视觉点选批注 · ${opts.siteName.trim()}】`
    : '【视觉点选批注修改任务】';

  const lines = [
    `${headerTitle}（批注编号：${annotation.id}）`,
    `目标阶段：${honesty.title} — ${honesty.honestyLabel}`,
    `页面位置：${annotation.pagePath}`,
    `目标选择器：${annotation.selector}`,
    `当前元素内容：${snippet}`,
    `元素框选坐标：x=${Math.round(box.x)}, y=${Math.round(box.y)}, 宽=${Math.round(box.width)}, 高=${Math.round(box.height)}`,
    '',
    '用户修改意见：',
    annotation.comment.trim(),
    '',
    '施工约束：',
    '1. 仅针对上述定位元素及关联样式/文案做精确修改，保持桌面端与手机竖屏响应式排版正常；',
    '2. 保持纯本地零外网 CDN 依赖，保留开源模板 LICENSE 与版权署名；',
    '3. 保持 <html lang>、图片 alt 说明、表单控件无障碍标签完整，严禁写入任何硬编码密钥；',
    '4. 修改完成后确保项目 build 与 test 脚本检查通过。',
  ];
  return lines.join('\n').slice(0, 3900);
}

export const DemoDiffSnapshotSchema = z
  .object({
    id: z.string().regex(DEMO_ENTITY_ID_RE),
    demoStage: DemoStageSchema,
    beforeCommitSha: z.string().regex(HEX40_SHA_RE),
    afterCommitSha: z.string().regex(HEX40_SHA_RE),
    changedFiles: z.array(z.string().min(1).max(500)).max(500),
    summary: z.string().min(1).max(1000),
    annotationIds: z.array(z.string().regex(DEMO_ENTITY_ID_RE)).max(100),
    createdAt: z.string().min(1).max(64),
  })
  .strict();
export type DemoDiffSnapshot = z.infer<typeof DemoDiffSnapshotSchema>;

export function createDemoDiffSnapshot(input: {
  id?: string;
  demoStage: DemoStage;
  beforeCommitSha: string;
  afterCommitSha: string;
  changedFiles: readonly string[];
  summary: string;
  annotationIds?: readonly string[];
  createdAt?: string;
}): DemoDiffSnapshot {
  const before = input.beforeCommitSha.trim().toLowerCase();
  const after = input.afterCommitSha.trim().toLowerCase();
  if (!HEX40_SHA_RE.test(before) || !HEX40_SHA_RE.test(after)) {
    throw new Error('前后对比快照必须绑定真实的 40 位 Git Commit SHA，拒绝生成无真实版本绑定的对比记录。');
  }
  if (before === after) {
    throw new Error('前后对比快照的 beforeCommitSha 与 afterCommitSha 相同，不存在真实代码差异。');
  }
  const cleanFiles = [...new Set(input.changedFiles.map((f) => f.trim()).filter(Boolean))];
  if (cleanFiles.length === 0) {
    throw new Error('前后对比快照缺少真实变更文件列表。');
  }
  const summary = input.summary.trim();
  if (!summary) {
    throw new Error('前后对比快照缺少摘要说明。');
  }
  return DemoDiffSnapshotSchema.parse({
    id: input.id ?? createDemoEntityId('snap'),
    demoStage: input.demoStage,
    beforeCommitSha: before,
    afterCommitSha: after,
    changedFiles: cleanFiles,
    summary: summary.slice(0, 1000),
    annotationIds: [...new Set((input.annotationIds ?? []).map((id) => id.trim()).filter(Boolean))],
    createdAt: input.createdAt ?? new Date().toISOString(),
  });
}

export const MachineCheckCategorySchema = z.enum(['build', 'test', 'a11y', 'security']);
export type MachineCheckCategory = z.infer<typeof MachineCheckCategorySchema>;

export const MachineCheckItemStatusSchema = z.enum(['not_run', 'passed', 'failed']);
export type MachineCheckItemStatus = z.infer<typeof MachineCheckItemStatusSchema>;

export const PlainLanguageDiagnosticSchema = z
  .object({
    category: MachineCheckCategorySchema,
    code: z.string().min(1).max(64),
    title: z.string().min(1).max(200),
    plainReason: z.string().min(1).max(600),
    plainSuggestion: z.string().min(1).max(600),
  })
  .strict();
export type PlainLanguageDiagnostic = z.infer<typeof PlainLanguageDiagnosticSchema>;

export const MachineCheckItemSchema = z
  .object({
    category: MachineCheckCategorySchema,
    label: z.string().min(1).max(120),
    status: MachineCheckItemStatusSchema,
    exitCode: z.number().int().nullable(),
    plainSummary: z.string().min(1).max(600),
    plainSuggestion: z.string().max(600).nullable(),
  })
  .strict();
export type MachineCheckItem = z.infer<typeof MachineCheckItemSchema>;

export const MachineTrackStatusSchema = z.enum(['not_run', 'passed', 'failed']);
export type MachineTrackStatus = z.infer<typeof MachineTrackStatusSchema>;

export const MachineTrackSchema = z
  .object({
    status: MachineTrackStatusSchema,
    checkedCommitSha: z.string().regex(HEX40_SHA_RE).nullable(),
    checkedAt: z.string().max(64).nullable(),
    items: z.array(MachineCheckItemSchema).max(10),
    diagnostics: z.array(PlainLanguageDiagnosticSchema).max(30),
  })
  .strict();
export type MachineTrackAcceptance = z.infer<typeof MachineTrackSchema>;

export const UserConfirmationsSchema = z
  .object({
    layoutResponsive: z.boolean(),
    coreFlow: z.boolean(),
    copyAndAssets: z.boolean(),
    annotationsResolved: z.boolean(),
  })
  .strict();
export type UserExperienceConfirmations = z.infer<typeof UserConfirmationsSchema>;

export const UserTrackStatusSchema = z.enum(['pending', 'passed', 'failed']);
export type UserTrackStatus = z.infer<typeof UserTrackStatusSchema>;

export const CONTACT_FORM_EMAIL_HONESTY_REMINDER =
  '诚实提醒：本地预览与自动验收仅能确认表单结构与提交去向配置无误；留言功能最终闭环，必须在网站上线后从外网真实提交一次测试留言，并确认你的接收邮箱实际收到通知邮件。';

export const UserTrackSchema = z
  .object({
    status: UserTrackStatusSchema,
    confirmations: UserConfirmationsSchema,
    rejectedReason: z.string().max(500).nullable(),
    contactFormEnabled: z.boolean(),
    contactFormHonestyReminder: z.string().max(500).nullable(),
    confirmedCommitSha: z.string().regex(HEX40_SHA_RE).nullable().optional().default(null),
    confirmedStage: DemoStageSchema.nullable().optional().default(null),
    updatedAt: z.string().max(64).nullable(),
  })
  .strict();
export type UserTrackAcceptance = z.infer<typeof UserTrackSchema>;
export type UserTrackAcceptanceInput = z.input<typeof UserTrackSchema>;

export const DualTrackAcceptanceSchema = z
  .object({
    machineTrack: MachineTrackSchema,
    userTrack: UserTrackSchema,
    publishUnlocked: z.boolean(),
    lockReason: z.string().max(600).nullable(),
  })
  .strict();
export type DualTrackAcceptance = z.infer<typeof DualTrackAcceptanceSchema>;

export type DemoAcceptanceMode = 'full' | 'machine_only' | 'user_only';

export interface UserTrackPatchInput {
  expectedCommitSha?: string | null;
  expectedStage?: DemoStage;
  confirmations?: Partial<UserExperienceConfirmations>;
  rejectedReason?: string | null;
  mode?: DemoAcceptanceMode;
}

export function createInitialMachineTrack(): MachineTrackAcceptance {
  return {
    status: 'not_run',
    checkedCommitSha: null,
    checkedAt: null,
    items: [
      {
        category: 'build',
        label: '网页打包构建检查',
        status: 'not_run',
        exitCode: null,
        plainSummary: '尚未运行网页打包构建检查。',
        plainSuggestion: null,
      },
      {
        category: 'test',
        label: '自动化功能自检',
        status: 'not_run',
        exitCode: null,
        plainSummary: '尚未运行网站自动化功能自检。',
        plainSuggestion: null,
      },
      {
        category: 'a11y',
        label: '基础无障碍与可读性检查',
        status: 'not_run',
        exitCode: null,
        plainSummary: '尚未运行基础无障碍检查。',
        plainSuggestion: null,
      },
      {
        category: 'security',
        label: '敏感凭证防泄漏扫描',
        status: 'not_run',
        exitCode: null,
        plainSummary: '尚未运行网页敏感凭证扫描。',
        plainSuggestion: null,
      },
    ],
    diagnostics: [],
  };
}

export function createInitialUserTrack(contactFormEnabled = false): UserTrackAcceptance {
  return {
    status: 'pending',
    confirmations: {
      layoutResponsive: false,
      coreFlow: false,
      copyAndAssets: false,
      annotationsResolved: false,
    },
    rejectedReason: null,
    contactFormEnabled,
    contactFormHonestyReminder: contactFormEnabled ? CONTACT_FORM_EMAIL_HONESTY_REMINDER : null,
    confirmedCommitSha: null,
    confirmedStage: null,
    updatedAt: null,
  };
}

/**
 * 组装双轨验收状态并强制执行发布锁死铁律：
 * - `publishUnlocked` 要求机器与人工双轨全部通过；
 * - 若人工确认绑定了具体 `confirmedCommitSha`，则必须与机器验收的 `checkedCommitSha` 严格一致，杜绝跨版本沿用旧人工确认。
 */
export function buildDualTrackAcceptance(
  machineTrack: MachineTrackAcceptance,
  userTrack: UserTrackAcceptanceInput,
): DualTrackAcceptance {
  const userSha = userTrack.confirmedCommitSha ?? null;
  const machineSha = machineTrack.checkedCommitSha ?? null;
  const userHasConfirm =
    userTrack.status === 'passed' ||
    Object.values(userTrack.confirmations).some(Boolean);
  const userVersionMismatch =
    machineSha !== null && userHasConfirm && userSha !== machineSha;
  const normalizedUserTrack: UserTrackAcceptance = userVersionMismatch
    ? createInitialUserTrack(userTrack.contactFormEnabled)
    : {
        ...userTrack,
        confirmedCommitSha: userSha,
        confirmedStage: userTrack.confirmedStage ?? null,
      };

  const publishUnlocked =
    machineTrack.status === 'passed' &&
    normalizedUserTrack.status === 'passed' &&
    machineSha !== null &&
    normalizedUserTrack.confirmedCommitSha === machineSha &&
    !userVersionMismatch;
  let lockReason: string | null = null;
  if (!publishUnlocked) {
    if (machineTrack.status === 'failed') {
      lockReason =
        machineTrack.diagnostics[0]?.plainReason ??
        '机器自动检查尚未全部通过，系统已自动锁定发布按钮以防带病上线。';
    } else if (machineTrack.status === 'not_run') {
      lockReason = '请先运行机器自动化验收检查并确认全部通过后，才能解锁发布。';
    } else if (userVersionMismatch) {
      lockReason = '站点版本已变更，旧版本的人工体验确认已自动失效，请基于最新版本重新确认。';
    } else if (normalizedUserTrack.status === 'failed') {
      lockReason = normalizedUserTrack.rejectedReason
        ? `你标记了体验待修改项（${normalizedUserTrack.rejectedReason}），发布已锁定。`
        : '业务体验确认未通过，发布已锁定。';
    } else {
      lockReason = '请逐项勾选确认 4 项页面与业务体验核对清单后，才能解锁发布。';
    }
  }
  return DualTrackAcceptanceSchema.parse({
    machineTrack,
    userTrack: normalizedUserTrack,
    publishUnlocked,
    lockReason,
  });
}

export function createInitialDualTrackAcceptance(contactFormEnabled = false): DualTrackAcceptance {
  return buildDualTrackAcceptance(
    createInitialMachineTrack(),
    createInitialUserTrack(contactFormEnabled),
  );
}

export function applyUserTrackPatch(
  current: UserTrackAcceptance,
  patch: UserTrackPatchInput | undefined,
  opts: {
    contactFormEnabled: boolean;
    hasPendingAnnotations?: boolean;
    currentCommitSha?: string | null;
    currentStage?: DemoStage | null;
    now?: Date;
  },
): UserTrackAcceptance {
  const hasExplicitUserMutation =
    patch !== undefined &&
    (patch.confirmations !== undefined || patch.rejectedReason !== undefined);

  const nextConfirmations: UserExperienceConfirmations = {
    layoutResponsive:
      patch?.confirmations?.layoutResponsive ?? current.confirmations.layoutResponsive,
    coreFlow: patch?.confirmations?.coreFlow ?? current.confirmations.coreFlow,
    copyAndAssets:
      patch?.confirmations?.copyAndAssets ?? current.confirmations.copyAndAssets,
    annotationsResolved:
      patch?.confirmations?.annotationsResolved ?? current.confirmations.annotationsResolved,
  };
  if (opts.hasPendingAnnotations) {
    nextConfirmations.annotationsResolved = false;
  }
  const rejectedReason =
    patch?.rejectedReason !== undefined
      ? patch.rejectedReason && patch.rejectedReason.trim()
        ? patch.rejectedReason.trim().slice(0, 500)
        : null
      : current.rejectedReason;

  const allConfirmed =
    nextConfirmations.layoutResponsive &&
    nextConfirmations.coreFlow &&
    nextConfirmations.copyAndAssets &&
    nextConfirmations.annotationsResolved;

  const hasAnyConfirm =
    nextConfirmations.layoutResponsive ||
    nextConfirmations.coreFlow ||
    nextConfirmations.copyAndAssets ||
    nextConfirmations.annotationsResolved;

  const nextConfirmedCommitSha = hasExplicitUserMutation
    ? hasAnyConfirm || rejectedReason
      ? opts.currentCommitSha ?? null
      : null
    : current.confirmedCommitSha ?? null;

  const nextConfirmedStage = hasExplicitUserMutation
    ? hasAnyConfirm || rejectedReason
      ? opts.currentStage ?? null
      : null
    : current.confirmedStage ?? null;

  const status: UserTrackStatus = rejectedReason
    ? 'failed'
    : allConfirmed && nextConfirmedCommitSha !== null
      ? 'passed'
      : 'pending';

  return UserTrackSchema.parse({
    status,
    confirmations: nextConfirmations,
    rejectedReason,
    contactFormEnabled: opts.contactFormEnabled,
    contactFormHonestyReminder: opts.contactFormEnabled
      ? CONTACT_FORM_EMAIL_HONESTY_REMINDER
      : null,
    confirmedCommitSha: nextConfirmedCommitSha,
    confirmedStage: nextConfirmedStage,
    updatedAt: hasExplicitUserMutation ? (opts.now ?? new Date()).toISOString() : current.updatedAt,
  });
}

/**
 * 清理堆栈帧、宿主路径与内部实现术语，确保面向新手的诊断信息零堆栈、零绝对路径泄露。
 */
export function sanitizeDiagnosticText(raw: string): string {
  if (!raw) return '';
  return raw
    .split(/\r?\n/)
    .filter((line) => !/^\s*at\s+\S+/.test(line))
    .join(' ')
    .replace(/file:\/\/\/\S+/gi, '[本地文件]')
    .replace(/(?:\/Volumes|\/private|\/var|\/tmp|\/opt|\/etc|\/usr)\/\S+/g, '[本地路径]')
    .replace(/[A-Za-z]:\\\S+/g, '[本地路径]')
    .replace(/\bnode:internal\/\S+/g, '[内置模块]')
    .replace(/\b(?:SyntaxError|ReferenceError|TypeError|RangeError|URIError|Error):/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

export interface RawFailureSignal {
  category: MachineCheckCategory;
  code: string;
  exitCode?: number | null;
  rawOutput?: string;
  fileHint?: string;
}

/**
 * 白话转译器：将底层构建、测试、无障碍（A11y）、敏感凭证扫描失败转译为新手易懂的中文原因与可执行建议，
 * 绝不向新手裸抛堆栈、命令原文或宿主绝对路径。
 */
export function translateFailureToPlainLanguage(signal: RawFailureSignal): PlainLanguageDiagnostic {
  const fileTag = signal.fileHint ? `（涉及网页文件：${signal.fileHint}）` : '';

  if (signal.category === 'build') {
    if (signal.code === 'stage_not_release_candidate') {
      return {
        category: 'build',
        code: 'stage_not_release_candidate',
        title: '当前仍处于演示草稿阶段，尚未进入真实预览候选稿',
        plainReason:
          '当前站点处于 Demo 1（视觉效果稿）或 Demo 2（交互演示稿）阶段，表单与数据流仍为静态或本地内存模拟态，不能直接解锁正式发布。',
        plainSuggestion:
          '请先推进并切换至「Demo 3：全功能发布候选稿」确认真实数据去向后，再运行双轨发布验收。',
      };
    }
    if (signal.code === 'dirty_workspace') {
      return {
        category: 'build',
        code: 'dirty_workspace',
        title: '站点目录中存在尚未保存入版本记录的临时修改',
        plainReason:
          '当前网页文件夹含有未生成正式版本快照的临时文件改动，为保证已验收内容与可回退的正式版本完全一致，系统已暂停解锁发布。',
        plainSuggestion:
          '请先通过任务验收保存修改或清理临时改动，使项目处于干净版本状态后再重新运行自动验收。',
      };
    }
    if (signal.code === 'scripts_changed_reauth') {
      return {
        category: 'build',
        code: 'scripts_changed_reauth',
        title: '网站打包脚本已被改动，需重新确认安全授权',
        plainReason:
          '项目的打包脚本配置与初始化受控脚手架时不一致，系统为防止运行未经审核的外部命令，已自动阻断本次构建检查。',
        plainSuggestion:
          '请恢复标准站点构建配置（重新升级/同步当前 Demo 阶段），或在专业工作台审核确认脚本内容。',
      };
    }
    if (signal.code === 'sandbox_unavailable') {
      return {
        category: 'build',
        code: 'build_env_unavailable',
        title: '安全检查环境暂未就绪',
        plainReason:
          '当前电脑的安全隔离检查环境未能启动，系统为保护你的电脑安全，不会直接裸跑网页构建脚本，因此暂未通过构建验收。',
        plainSuggestion:
          '请前往「环境准备」页面确认本地运行环境正常，或稍后点击「重新运行自动验收」。',
      };
    }
    if (signal.code === 'missing_build_script') {
      return {
        category: 'build',
        code: 'missing_build_script',
        title: '缺少网页打包步骤配置',
        plainReason: '当前项目中未找到网页打包构建配置，系统无法确认网站能否完整导出为上线文件。',
        plainSuggestion: '请点击「初始化/修复 Demo 结构」补齐标准构建配置后再重新验收。',
      };
    }
    const raw = signal.rawOutput ?? '';
    if (/SyntaxError|Unexpected token/i.test(raw)) {
      return {
        category: 'build',
        code: 'build_syntax_error',
        title: '网页代码存在格式拼写错误',
        plainReason: `网站在打包生成发布文件时遇到代码格式问题${fileTag}，导致页面无法正常打包完成。`,
        plainSuggestion: '请发起一次修复任务让 AI 自动修正代码格式，或一键恢复到上一个正常的快照版本。',
      };
    }
    if (/Cannot find module|ENOENT|not found/i.test(raw)) {
      return {
        category: 'build',
        code: 'build_missing_asset',
        title: '网页引用的文件或素材缺失',
        plainReason: `网站打包时找不到某个被页面引用的样式、脚本或图片文件${fileTag}。`,
        plainSuggestion: '请让 AI 检查并补齐缺失的页面资源引用，或回退到上一版正常快照后重新修改。',
      };
    }
    return {
      category: 'build',
      code: signal.code || 'build_failed',
      title: '网页打包构建未通过',
      plainReason: `系统尝试将网站打包为上线文件时未能成功完成${signal.exitCode !== null && signal.exitCode !== undefined ? `（状态码 ${signal.exitCode}）` : ''}，为防止发布后页面白屏，已暂时锁定发布。`,
      plainSuggestion: '建议提交修复任务交由 AI 自动排查打包问题，修复后再重新执行自动验收。',
    };
  }

  if (signal.category === 'test') {
    if (signal.code === 'scripts_changed_reauth') {
      return {
        category: 'test',
        code: 'scripts_changed_reauth',
        title: '网站自检脚本已被改动，需重新确认安全授权',
        plainReason:
          '自动化自检脚本未获授权或存在自定义构建/测试钩子，系统已阻断执行并锁定发布。',
        plainSuggestion:
          '请恢复受控站点自检脚本或改用产生结构化测试证据的标准测试框架后再重新执行验收。',
      };
    }
    if (signal.code === 'sandbox_unavailable') {
      return {
        category: 'test',
        code: 'test_env_unavailable',
        title: '安全自检环境暂未就绪',
        plainReason: '当前电脑的安全隔离检查环境未能启动，无法验证网站自动化功能自检是否通过。',
        plainSuggestion: '请先确认本地运行环境体检通过，再重新点击「运行自动验收」。',
      };
    }
    if (signal.code === 'missing_test_script') {
      return {
        category: 'test',
        code: 'missing_test_script',
        title: '缺少网站自动化自检配置',
        plainReason: '当前项目缺少自动化自检配置，系统无法自动核实页面核心结构与版权声明是否完整。',
        plainSuggestion: '请重新初始化或升级当前 Demo 阶段以补齐自检脚本，然后再执行验收。',
      };
    }
    if (signal.code === 'tests_unverified') {
      return {
        category: 'test',
        code: 'tests_unverified',
        title: '自动化自检未产出有效通过结果',
        plainReason: '自检脚本已结束，但存在跳过的检查或未能确认实际通过的检查项，系统不会将其视作通过。',
        plainSuggestion: '请确保所有站点自检项真实运行并通过后再重新执行验收。',
      };
    }
    return {
      category: 'test',
      code: signal.code || 'test_failed',
      title: '网站功能与结构自检未通过',
      plainReason: `系统在自动检查页面结构、诚实状态标签或交互行为时发现未达标项${fileTag}，已暂停解锁发布。`,
      plainSuggestion: '请交由 AI 根据未达标项修复页面结构或交互逻辑，完成后再次点击自动验收。',
    };
  }

  if (signal.category === 'a11y') {
    if (signal.code === 'missing_html_lang') {
      return {
        category: 'a11y',
        code: 'missing_html_lang',
        title: '网页缺少主要语言标记',
        plainReason: `网页头部未标注页面语言（如中文 zh-CN）${fileTag}，会导致浏览器翻译提示异常及读屏辅助工具发音不准。`,
        plainSuggestion: '请让 AI 在网页主标签上补充语言属性（例如 lang="zh-CN"）。',
      };
    }
    if (signal.code === 'missing_img_alt') {
      return {
        category: 'a11y',
        code: 'missing_img_alt',
        title: '部分图片缺少文字说明',
        plainReason: `页面中存在未填写替代文字说明（alt）的图片${fileTag}，在弱网图片加载慢或视障访客浏览时无法获知图片含义。`,
        plainSuggestion: '请为每张内容图片补充简短的文字说明，纯装饰图形也请保留空的说明属性。',
      };
    }
    if (signal.code === 'missing_form_label') {
      return {
        category: 'a11y',
        code: 'missing_form_label',
        title: '表单输入框缺少清晰的名称标签',
        plainReason: `留言或互动表单中存在未绑定名称标签的输入框${fileTag}，手机端点击与辅助阅读器难以识别该填什么内容。`,
        plainSuggestion: '请为每个输入框、下拉框和留言框绑定对应的文字标签（label）或无障碍说明。',
      };
    }
    return {
      category: 'a11y',
      code: signal.code || 'a11y_failed',
      title: '网页基础无障碍检查未达标',
      plainReason: `网页存在影响手机浏览或辅助阅读的基础可读性问题${fileTag}。`,
      plainSuggestion: '请让 AI 按提示补齐网页语言、图片文字说明或表单标签后再重新验收。',
    };
  }

  if (signal.code === 'scan_limit_exceeded') {
    return {
      category: 'security',
      code: 'scan_limit_exceeded',
      title: '网页目录文件层级或数量超出静态安全扫描上限',
      plainReason:
        '站点目录中包含过多嵌套层级或超量文件，静态安全扫描无法完整核实全部文件是否安全，已保守锁定发布。',
      plainSuggestion:
        '请清理站点目录中多余的临时文件或无关资源目录后再重新执行自动验收。',
    };
  }

  // security (敏感凭证与硬编码密钥拦截)
  return {
    category: 'security',
    code: signal.code || 'hardcoded_secret_detected',
    title: '网页文件中发现疑似明文密钥或敏感凭证',
    plainReason: `系统扫描到网页产物中含有疑似硬编码的 API Key、私钥或访问令牌${fileTag}。前端网页代码对所有外网访客公开可见，一旦发布将直接导致密钥泄露与盗刷风险。`,
    plainSuggestion:
      '请立即从网页文件中删除所有明文密钥！AI 服务密钥只应保存在 Studio 安全钥匙串中，留言表单请使用公开安全的表单网关地址。',
  };
}

// ───────────────────────── 轻量确定性静态检查（A11y + 敏感凭证防泄漏扫描） ─────────────────────────

const MAX_STATIC_SCAN_FILE_BYTES = MAX_SITE_TEXT_FILE_BYTES;
const MAX_STATIC_SCAN_DEPTH = 5;
const MAX_STATIC_SCAN_FILES = 200;
const SKIP_SCAN_DIRS = new Set(['.git', '.studio', 'node_modules', '.worktrees', '.review', 'docs', 'tests', 'e2e']);
const SITE_SCAN_EXTS = new Set([
  '.html',
  '.htm',
  '.js',
  '.mjs',
  '.cjs',
  '.css',
  '.json',
  '.svg',
  '.txt',
  '.webmanifest',
]);

function stripHtmlCommentsAndScripts(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
}

function getAttr(tagAttrs: string, attrName: string): string | null {
  const re = new RegExp(
    `(?<![A-Za-z0-9_:-])${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + '`' + `]+))`,
    'i',
  );
  const m = tagAttrs.match(re);
  if (!m) return null;
  return (m[1] ?? m[2] ?? m[3] ?? '').trim();
}

function hasAttr(tagAttrs: string, attrName: string): boolean {
  const re = new RegExp(`(?<![A-Za-z0-9_:-])${attrName}(?:\\s*=|\\s|$|/)`, 'i');
  return re.test(tagAttrs);
}

export interface A11yIssue {
  code: 'missing_html_lang' | 'missing_img_alt' | 'missing_form_label';
  file: string;
}

/**
 * 纯函数：对单个 HTML 文本执行轻量确定性无障碍检查：
 * 1) `<html lang="...">` 存在且非空；
 * 2) 所有 `<img ...>` 具备 `alt` 属性；
 * 3) 所有表单数据控件（`<input>` 排除 hidden/submit/button/reset/image、`<textarea>`、`<select>`）
 *    具备非空 `aria-label` / `aria-labelledby`、或匹配 `<label for="...">`，或包裹在非空 `<label>...</label>` 内。
 */
export function inspectHtmlAccessibility(html: string, relFile = 'index.html'): A11yIssue[] {
  const issues: A11yIssue[] = [];
  const cleaned = stripHtmlCommentsAndScripts(html);

  const htmlTagMatch = cleaned.match(/<html\b([^>]*)>/i);
  const langVal = htmlTagMatch ? getAttr(htmlTagMatch[1] ?? '', 'lang') : null;
  if (!langVal) {
    issues.push({ code: 'missing_html_lang', file: relFile });
  }

  for (const imgMatch of cleaned.matchAll(/<img\b([^>]*)>/gi)) {
    const attrs = imgMatch[1] ?? '';
    if (getAttr(attrs, 'aria-hidden') === 'true') continue;
    if (!hasAttr(attrs, 'alt')) {
      issues.push({ code: 'missing_img_alt', file: relFile });
      break;
    }
  }

  const labelForIds = new Set<string>();
  for (const lbl of cleaned.matchAll(/<label\b([^>]*)>([\s\S]*?)<\/label>/gi)) {
    const attrs = lbl[1] ?? '';
    const innerText = (lbl[2] ?? '').replace(/<[^>]+>/g, '').trim();
    const forId = getAttr(attrs, 'for');
    if (forId && innerText.length > 0) {
      labelForIds.add(forId);
    }
  }

  // 将包裹在含文字 <label>...</label> 内的表单控件标记为已关联标签
  const withoutWrappedLabeledControls = cleaned.replace(
    /<label\b[^>]*>([\s\S]*?)<\/label>/gi,
    (full, inner: string) => {
      const textOnly = inner.replace(/<[^>]+>/g, '').trim();
      return textOnly.length > 0 ? '' : full;
    },
  );

  const EXEMPT_INPUT_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image']);
  let missingFormControl = false;

  for (const ctrl of withoutWrappedLabeledControls.matchAll(
    /<(input|textarea|select)\b([^>]*)>/gi,
  )) {
    const tag = (ctrl[1] ?? '').toLowerCase();
    const attrs = ctrl[2] ?? '';
    if (tag === 'input') {
      const inputType = (getAttr(attrs, 'type') ?? 'text').toLowerCase();
      if (EXEMPT_INPUT_TYPES.has(inputType)) continue;
    }
    const ariaLabel = getAttr(attrs, 'aria-label');
    const ariaLabelledBy = getAttr(attrs, 'aria-labelledby');
    const id = getAttr(attrs, 'id');
    const hasAccessibleName =
      Boolean(ariaLabel && ariaLabel.length > 0) ||
      Boolean(ariaLabelledBy && ariaLabelledBy.length > 0) ||
      Boolean(id && labelForIds.has(id));
    if (!hasAccessibleName) {
      missingFormControl = true;
      break;
    }
  }

  if (missingFormControl) {
    issues.push({ code: 'missing_form_label', file: relFile });
  }

  return issues;
}

export interface SecretScanFinding {
  code: string;
  file: string;
}

const SECRET_PATTERNS: readonly { code: string; re: RegExp }[] = [
  {
    code: 'hardcoded_ai_api_key',
    re: /\bsk-(?:proj-|ant-|live-|test-|or-v1-)?[A-Za-z0-9_-]{20,}\b/,
  },
  {
    code: 'hardcoded_aws_key',
    re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  },
  {
    code: 'hardcoded_github_token',
    re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{24,}\b|\bgithub_pat_[A-Za-z0-9_]{24,}\b/,
  },
  {
    code: 'hardcoded_google_api_key',
    re: /\bAIza[0-9A-Za-z_-]{35}\b/,
  },
  {
    code: 'hardcoded_slack_token',
    re: /\bxox[baprs]-[0-9A-Za-z-]{20,}\b/,
  },
  {
    code: 'hardcoded_private_key',
    re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/,
  },
  {
    code: 'hardcoded_credential_assignment',
    re: /\b(?:api[_-]?key|api[_-]?secret|client[_-]?secret|access[_-]?token|private[_-]?key|secret[_-]?key)\b\s*[:=]\s*['"`](?!YOUR_|REPLACE_|CHANGE_ME|<|\$\{)[A-Za-z0-9._~+/=-]{16,}['"`]/i,
  },
  {
    code: 'hardcoded_bearer_token',
    re: /['"`]Bearer\s+[A-Za-z0-9._~+/=-]{20,}['"`]/,
  },
];

/**
 * 纯函数：扫描单个文件内容是否包含疑似硬编码 API Key / 私钥 / 令牌。
 * 严格遵循 AGENTS.md §17：仅返回规则代号与相对文件名，绝不记录或回传任何命中明文！
 */
export function scanContentForSecrets(content: string, relFile: string): SecretScanFinding[] {
  const findings: SecretScanFinding[] = [];
  for (const rule of SECRET_PATTERNS) {
    if (rule.re.test(content)) {
      findings.push({ code: rule.code, file: relFile });
    }
  }
  return findings;
}

async function readSafeProjectTextFile(
  realProjectRoot: string,
  absPath: string,
): Promise<string | null> {
  if (!isInsideRoot(absPath, realProjectRoot) || containsDotGit(absPath)) {
    return null;
  }
  let fh: fsp.FileHandle | undefined;
  try {
    fh = await fsp.open(
      absPath,
      fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0),
    );
    const st = await fh.stat();
    if (!st.isFile() || st.size > MAX_STATIC_SCAN_FILE_BYTES) {
      return null;
    }
    const realFile = await fsp.realpath(absPath);
    if (!isInsideRoot(realFile, realProjectRoot)) {
      return null;
    }
    const buf = await fh.readFile();
    return buf.toString('utf8');
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

async function collectSiteFilesForStaticChecks(
  projectRoot: string,
  allowedRelPaths?: ReadonlySet<string>,
): Promise<{
  realRoot: string;
  files: { rel: string; ext: string; content: string }[];
  limitExceeded: boolean;
}> {
  const realRoot = await fsp.realpath(projectRoot);
  const collected: { rel: string; ext: string; content: string }[] = [];
  let limitExceeded = false;

  const visit = async (dirAbs: string, depth: number): Promise<void> => {
    if (depth > MAX_STATIC_SCAN_DEPTH) {
      limitExceeded = true;
      return;
    }
    let entries;
    try {
      entries = await fsp.readdir(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (collected.length >= MAX_STATIC_SCAN_FILES) {
        limitExceeded = true;
        return;
      }
      if (entry.name.startsWith('.')) continue;
      if (entry.isSymbolicLink()) continue;
      const childAbs = path.join(dirAbs, entry.name);
      const rel = path.relative(realRoot, childAbs).split(path.sep).join('/');
      if (entry.isDirectory()) {
        if (SKIP_SCAN_DIRS.has(entry.name.toLowerCase())) continue;
        const realChild = await fsp.realpath(childAbs).catch(() => null);
        if (!realChild || realChild !== childAbs || !isInsideRoot(realChild, realRoot)) continue;
        await visit(childAbs, depth + 1);
      } else if (entry.isFile()) {
        if (allowedRelPaths && !allowedRelPaths.has(rel)) continue;
        if (rel === 'package-lock.json') continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!SITE_SCAN_EXTS.has(ext) && entry.name !== 'LICENSE') continue;
        const text = await readSafeProjectTextFile(realRoot, childAbs);
        if (text === null) {
          limitExceeded = true;
        } else {
          collected.push({ rel, ext, content: text });
        }
      }
    }
  };

  await visit(realRoot, 0);
  return { realRoot, files: collected, limitExceeded };
}

export interface StaticSiteInspectionResult {
  htmlFileCount: number;
  scannedFileCount: number;
  a11yIssues: A11yIssue[];
  secretFindings: SecretScanFinding[];
}

export async function runStaticSiteInspection(
  projectRoot: string,
  opts: { allowedRelPaths?: ReadonlySet<string> } = {},
): Promise<StaticSiteInspectionResult> {
  const { files, limitExceeded } = await collectSiteFilesForStaticChecks(
    projectRoot,
    opts.allowedRelPaths,
  );
  const a11yIssues: A11yIssue[] = [];
  const secretFindings: SecretScanFinding[] = [];
  let htmlFileCount = 0;

  if (limitExceeded) {
    secretFindings.push({ code: 'scan_limit_exceeded', file: '站点目录' });
  }

  for (const f of files) {
    if (f.ext === '.html' || f.ext === '.htm') {
      htmlFileCount += 1;
      // dist/ 与源 index.html 内容相同时按文件各自检查，去重同编码诊断
      a11yIssues.push(...inspectHtmlAccessibility(f.content, f.rel));
    }
    secretFindings.push(...scanContentForSecrets(f.content, f.rel));
  }

  return {
    htmlFileCount,
    scannedFileCount: files.length,
    a11yIssues,
    secretFindings,
  };
}

function evaluateSingleScriptCheck(
  name: 'build' | 'test',
  result: CheckResult | undefined,
  outcome: ProjectChecksOutcome,
  opts: { authenticScaffoldTestScript: boolean },
): { passed: boolean; exitCode: number | null; diagnostic?: PlainLanguageDiagnostic } {
  if (!result) {
    return {
      passed: false,
      exitCode: null,
      diagnostic: translateFailureToPlainLanguage({
        category: name,
        code: name === 'build' ? 'missing_build_script' : 'missing_test_script',
      }),
    };
  }

  if (result.status === 'not_available') {
    const isReauth =
      result.unknownReason === 'scripts_changed_reauth' ||
      result.unknownReason === 'scripts_not_approved' ||
      outcome.unavailableReason === 'scripts_changed_reauth';
    const isSandbox =
      result.unknownReason === 'sandbox_unavailable' ||
      outcome.unavailableReason === 'sandbox_unavailable';
    return {
      passed: false,
      exitCode: null,
      diagnostic: translateFailureToPlainLanguage({
        category: name,
        code: isReauth
          ? 'scripts_changed_reauth'
          : isSandbox
            ? 'sandbox_unavailable'
            : name === 'build'
              ? 'missing_build_script'
              : 'missing_test_script',
      }),
    };
  }

  const exitCode =
    result.outcome && result.outcome.kind === 'exited' ? result.outcome.code : null;

  if (result.status === 'failed' || exitCode !== 0) {
    return {
      passed: false,
      exitCode,
      diagnostic: translateFailureToPlainLanguage({
        category: name,
        code: `${name}_failed`,
        exitCode,
        rawOutput: sanitizeDiagnosticText(result.output),
      }),
    };
  }

  if (result.status === 'passed') {
    return { passed: true, exitCode: 0 };
  }

  // status === 'unverified'：
  // 仅当 `scripts/test-site.mjs` 与 `package.json` 经 SHA-256 核实确系宿主生成的原始未篡改受控脚手架自检脚本时，
  // 才接受沙箱内 `unsupported_test_runner + exitCode === 0`；任何被改写过的非 Vitest 脚本一律按 unverified 阻断！
  if (
    name === 'test' &&
    opts.authenticScaffoldTestScript &&
    result.status === 'unverified' &&
    result.unknownReason === 'unsupported_test_runner' &&
    exitCode === 0
  ) {
    return { passed: true, exitCode: 0 };
  }

  return {
    passed: false,
    exitCode,
    diagnostic: translateFailureToPlainLanguage({
      category: name,
      code: 'tests_unverified',
      exitCode,
      rawOutput: sanitizeDiagnosticText(result.output),
    }),
  };
}

/**
 * 综合 `runProjectChecks` 真实退出码与轻量静态检查（A11y + 密钥防泄漏扫描），生成机器轨道验收结论。
 */
export function evaluateMachineTrackAcceptance(input: {
  demoStage: DemoStage;
  checksOutcome: ProjectChecksOutcome;
  staticInspection: StaticSiteInspectionResult;
  checkedCommitSha: string | null;
  workspaceClean?: boolean;
  authenticScaffoldTestScript?: boolean;
  now?: Date;
}): MachineTrackAcceptance {
  const checkedAt = (input.now ?? new Date()).toISOString();
  const diagnostics: PlainLanguageDiagnostic[] = [];
  const honesty = getDemoStageHonesty(input.demoStage);
  const workspaceClean = input.workspaceClean !== false;
  const authenticScaffoldTestScript = input.authenticScaffoldTestScript === true;

  if (!honesty.allowsPublishAttempt) {
    diagnostics.push(
      translateFailureToPlainLanguage({
        category: 'build',
        code: 'stage_not_release_candidate',
      }),
    );
  }

  if (!workspaceClean) {
    diagnostics.push(
      translateFailureToPlainLanguage({
        category: 'build',
        code: 'dirty_workspace',
      }),
    );
  }

  const buildRes = input.checksOutcome.results.find((r) => r.name === 'build');
  const testRes = input.checksOutcome.results.find((r) => r.name === 'test');

  const buildEval = evaluateSingleScriptCheck('build', buildRes, input.checksOutcome, {
    authenticScaffoldTestScript,
  });
  if (buildEval.diagnostic) diagnostics.push(buildEval.diagnostic);

  const testEval = evaluateSingleScriptCheck('test', testRes, input.checksOutcome, {
    authenticScaffoldTestScript,
  });
  if (testEval.diagnostic) diagnostics.push(testEval.diagnostic);

  const a11yDiagnostics: PlainLanguageDiagnostic[] = [];
  if (input.staticInspection.htmlFileCount === 0) {
    a11yDiagnostics.push(
      translateFailureToPlainLanguage({
        category: 'a11y',
        code: 'missing_html_file',
      }),
    );
  } else {
    const seenA11yCodes = new Set<string>();
    for (const issue of input.staticInspection.a11yIssues) {
      if (seenA11yCodes.has(issue.code)) continue;
      seenA11yCodes.add(issue.code);
      a11yDiagnostics.push(
        translateFailureToPlainLanguage({
          category: 'a11y',
          code: issue.code,
          fileHint: issue.file,
        }),
      );
    }
  }
  diagnostics.push(...a11yDiagnostics);

  const securityDiagnostics: PlainLanguageDiagnostic[] = [];
  const seenSecFiles = new Set<string>();
  for (const finding of input.staticInspection.secretFindings) {
    const key = `${finding.code}:${finding.file}`;
    if (seenSecFiles.has(key)) continue;
    seenSecFiles.add(key);
    securityDiagnostics.push(
      translateFailureToPlainLanguage({
        category: 'security',
        code: finding.code,
        fileHint: finding.file,
      }),
    );
  }
  diagnostics.push(...securityDiagnostics);

  const buildItemPassed =
    buildEval.passed && honesty.allowsPublishAttempt && workspaceClean;
  const stageOrDirtyDiag = !honesty.allowsPublishAttempt
    ? diagnostics.find((d) => d.code === 'stage_not_release_candidate')
    : !workspaceClean
      ? diagnostics.find((d) => d.code === 'dirty_workspace')
      : undefined;

  const items: MachineCheckItem[] = [
    {
      category: 'build',
      label: '网页打包构建检查',
      status: buildItemPassed ? 'passed' : 'failed',
      exitCode: buildEval.exitCode,
      plainSummary: buildItemPassed
        ? '网页打包构建已通过（真实退出码 0）。'
        : (buildEval.diagnostic ?? stageOrDirtyDiag)!.plainReason,
      plainSuggestion: buildItemPassed
        ? null
        : (buildEval.diagnostic ?? stageOrDirtyDiag)!.plainSuggestion,
    },
    {
      category: 'test',
      label: '自动化功能自检',
      status: testEval.passed ? 'passed' : 'failed',
      exitCode: testEval.exitCode,
      plainSummary: testEval.passed
        ? '网站自动化功能与结构自检已通过（真实退出码 0）。'
        : testEval.diagnostic!.plainReason,
      plainSuggestion: testEval.passed ? null : testEval.diagnostic!.plainSuggestion,
    },
    {
      category: 'a11y',
      label: '基础无障碍与可读性检查',
      status: a11yDiagnostics.length === 0 ? 'passed' : 'failed',
      exitCode: null,
      plainSummary:
        a11yDiagnostics.length === 0
          ? '网页语言标记、图片文字说明与表单无障碍标签均达标。'
          : a11yDiagnostics[0]!.plainReason,
      plainSuggestion:
        a11yDiagnostics.length === 0 ? null : a11yDiagnostics[0]!.plainSuggestion,
    },
    {
      category: 'security',
      label: '敏感凭证防泄漏扫描',
      status: securityDiagnostics.length === 0 ? 'passed' : 'failed',
      exitCode: null,
      plainSummary:
        securityDiagnostics.length === 0
          ? '未发现写死在网页代码中的 API Key 或敏感凭证。'
          : securityDiagnostics[0]!.plainReason,
      plainSuggestion:
        securityDiagnostics.length === 0 ? null : securityDiagnostics[0]!.plainSuggestion,
    },
  ];

  const allPassed =
    honesty.allowsPublishAttempt &&
    workspaceClean &&
    input.checkedCommitSha !== null &&
    items.every((item) => item.status === 'passed');

  return MachineTrackSchema.parse({
    status: allPassed ? 'passed' : 'failed',
    checkedCommitSha: workspaceClean ? input.checkedCommitSha : null,
    checkedAt,
    items,
    diagnostics,
  });
}

// ───────────────────────── 冻结规格解析与 Demo 持久化记录 Schema（集中声明 Zod Schema） ─────────────────────────

export const FrozenSpecDocumentSchema = z.object({
  schemaVersion: z.literal(1),
  specVersion: z.string().min(1).max(32),
  status: z.literal('approved'),
  frozenAt: z.string().min(1).max(64),
  chapters: z.object({
    ch0_overview: z.object({
      siteName: z.string().min(1).max(200),
      siteType: z.string().min(1).max(64),
      siteTypeLabel: z.string().optional(),
    }),
    ch1_backgroundAndGoals: z
      .object({
        coreGoals: z.array(z.string()).default([]),
      })
      .optional(),
    ch2_positioningAndSuccess: z.object({
      oneLinePositioning: z.string().min(1).max(500),
      targetVisitors: z.string().optional(),
      successCriteria: z.string().optional(),
    }),
    ch4_coreUserJourney: z.object({
      coreUserJourney: z.string().optional(),
      contactFormEnabled: z.boolean(),
      contactFormDelivery: z.string().max(500),
    }),
    ch5_pages: z.object({
      pages: z.array(z.string().min(1).max(120)).min(1),
    }),
    ch6_featureScope: z.object({
      mustHaveFeatures: z.array(z.string()).default([]),
      niceToHaveFeatures: z.array(z.string()).default([]),
    }),
    ch8_visualAndTemplate: z.object({
      visualStyle: z.string().optional(),
      colorTone: z.enum(['light', 'dark', 'auto']).default('light'),
      template: z.object({
        id: z.string().min(1).max(64),
        license: z.enum(['MIT', 'Apache-2.0']),
        author: z.string().min(1).max(200),
        copyrightNotice: z.string().min(1).max(400),
      }),
    }),
    ch9_privacyAndCompliance: z
      .object({
        privacyAndDataNote: z.string().optional(),
      })
      .optional(),
  }),
});
export type ParsedFrozenSpec = z.infer<typeof FrozenSpecDocumentSchema>;

export const ScaffoldScriptsDigestSchema = z
  .object({
    buildSha256: z.string().regex(/^[a-f0-9]{64}$/),
    testSha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type ScaffoldScriptsDigest = z.infer<typeof ScaffoldScriptsDigestSchema>;

export const NoviceDemoRecordSchema = z
  .object({
    schemaVersion: z.literal(1),
    initialized: z.boolean(),
    currentStage: DemoStageSchema.nullable(),
    specVersion: z.string().max(32).nullable(),
    appliedJsonSha256: z.string().regex(/^[a-f0-9]{64}$/).nullish(),
    appliedMdSha256: z.string().regex(/^[a-f0-9]{64}$/).nullish(),
    appliedContentVersion: z.number().int().min(1).nullish(),
    lastRenderedIndexHtml: z.string().max(500_000).nullish(),
    generatedFileDigests: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)).optional(),
    templateId: z.string().max(64).nullable(),
    siteName: z.string().max(200),
    contactFormEnabled: z.boolean(),
    contactFormDelivery: z.string().max(500),
    authorizedScriptsDigest: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),
    scaffoldScriptsDigest: ScaffoldScriptsDigestSchema.nullable().optional(),
    baselineCommitSha: z.string().regex(HEX40_SHA_RE).nullable(),
    currentCommitSha: z.string().regex(HEX40_SHA_RE).nullable(),
    annotations: z.array(VisualAnnotationSchema).max(500),
    snapshots: z.array(DemoDiffSnapshotSchema).max(500),
    acceptance: DualTrackAcceptanceSchema,
    createdAt: z.string().min(1).max(64),
    updatedAt: z.string().min(1).max(64),
  })
  .strict();
export type NoviceDemoRecord = z.infer<typeof NoviceDemoRecordSchema>;

export function createInitialNoviceDemoRecord(now: Date = new Date()): NoviceDemoRecord {
  const iso = now.toISOString();
  return {
    schemaVersion: 1,
    initialized: false,
    currentStage: null,
    specVersion: null,
    templateId: null,
    siteName: '',
    contactFormEnabled: false,
    contactFormDelivery: '',
    authorizedScriptsDigest: null,
    scaffoldScriptsDigest: null,
    baselineCommitSha: null,
    currentCommitSha: null,
    annotations: [],
    snapshots: [],
    acceptance: createInitialDualTrackAcceptance(false),
    createdAt: iso,
    updatedAt: iso,
  };
}

const RawDemoBootstrapInputSchema = z.union([
  z.undefined(),
  DemoStageSchema,
  z
    .object({
      stage: DemoStageSchema.optional(),
      confirmOverwriteExisting: z.boolean().optional(),
      confirmedConflictSignature: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    })
    .strict(),
]);

export interface DemoBootstrapInput {
  stage?: DemoStage;
  confirmOverwriteExisting?: boolean;
  confirmedConflictSignature?: string;
}

export function validateDemoBootstrapInput(raw: unknown): DemoBootstrapInput {
  if (raw === null || raw === undefined) return {};
  const parsed = RawDemoBootstrapInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('无效的 Demo 阶段初始化参数。');
  }
  if (typeof parsed.data === 'string') {
    return { stage: parsed.data };
  }
  return {
    confirmedConflictSignature: parsed.data?.confirmedConflictSignature,
    ...(parsed.data?.stage ? { stage: parsed.data.stage } : {}),
    ...(parsed.data?.confirmOverwriteExisting !== undefined
      ? { confirmOverwriteExisting: parsed.data.confirmOverwriteExisting }
      : {}),
  };
}

const RawDemoAcceptanceInputSchema = z
  .object({
    expectedCommitSha: z.string().regex(HEX40_SHA_RE).nullish(),
    expectedStage: DemoStageSchema.optional(),
    userConfirmations: UserConfirmationsSchema.partial().strict().optional(),
    rejectedReason: z.string().max(500).nullable().optional(),
    mode: z.enum(['full', 'machine_only', 'user_only']).optional(),
  })
  .strict();

export interface DemoAcceptanceInput {
  expectedCommitSha?: string | null;
  expectedStage?: DemoStage;
  userConfirmations?: Partial<UserExperienceConfirmations>;
  rejectedReason?: string | null;
  mode?: DemoAcceptanceMode;
}

export function validateDemoAcceptanceInput(raw: unknown): UserTrackPatchInput | undefined {
  if (raw === undefined || raw === null) return undefined;
  const parsed = RawDemoAcceptanceInputSchema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join('.') || 'acceptance'}: ${i.message}`)
      .join('；');
    throw new Error(`双轨验收参数无效：${detail}`);
  }
  return {
    expectedCommitSha: parsed.data.expectedCommitSha,
    expectedStage: parsed.data.expectedStage,
    ...(parsed.data.userConfirmations ? { confirmations: parsed.data.userConfirmations } : {}),
    ...(parsed.data.rejectedReason !== undefined
      ? { rejectedReason: parsed.data.rejectedReason }
      : {}),
    ...(parsed.data.mode ? { mode: parsed.data.mode } : {}),
  };
}
