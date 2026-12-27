import { extractValidContactFormEndpoint } from './contact-endpoint.js';
import crypto from 'node:crypto';
import { z } from 'zod';
import {
  ALLOWED_TEMPLATE_LICENSES,
  findNoviceTemplate,
  type NoviceTemplate,
} from './template-catalog.js';

export const SiteTypeSchema = z.enum(['showcase', 'portfolio', 'studio', 'landing', 'blog']);
export type SiteType = z.infer<typeof SiteTypeSchema>;

export const DeviceTypeSchema = z.enum(['mobile', 'desktop', 'tablet']);
export type DeviceType = z.infer<typeof DeviceTypeSchema>;

export const ColorToneSchema = z.enum(['light', 'dark', 'auto']);
export type ColorTone = z.infer<typeof ColorToneSchema>;

export const AssetReadinessSchema = z.enum(['ready', 'partial', 'ai_placeholder']);
export type AssetReadiness = z.infer<typeof AssetReadinessSchema>;

export const DeployPlatformSchema = z.literal('cloudflare_pages');
export type DeployPlatform = z.infer<typeof DeployPlatformSchema>;

export const CustomDomainPlanSchema = z.enum(['have_domain', 'buy_later', 'subdomain_only']);
export type CustomDomainPlan = z.infer<typeof CustomDomainPlanSchema>;

export const RequirementStatusSchema = z.enum(['draft', 'approved']);
export type RequirementStatus = z.infer<typeof RequirementStatusSchema>;

export const OpenQuestionSchema = z.object({
  id: z.string().min(1).max(64),
  question: z.string().min(1).max(500),
  blocking: z.boolean(),
  answer: z.string().max(1000).optional(),
});
export type RequirementOpenQuestion = z.infer<typeof OpenQuestionSchema>;

export const AssumptionItemSchema = z.object({
  id: z.string().min(1).max(64),
  statement: z.string().min(1).max(500),
  confirmed: z.boolean(),
});
export type RequirementAssumption = z.infer<typeof AssumptionItemSchema>;

const Sha256Hex = z.string().regex(/^[a-f0-9]{64}$/);
export const MAX_OWNED_FREEZE_HASHES = 32;
const OwnedFreezeHashes = z.array(Sha256Hex).max(MAX_OWNED_FREEZE_HASHES).optional();

export const FrozenHistoryEntrySchema = z.object({
  version: z.string().min(1).max(32),
  frozenAt: z.string().min(1).max(64),
  specJsonSha256: Sha256Hex,
  specMdSha256: Sha256Hex,
  reopenedAt: z.string().min(1).max(64),
  revisionReason: z.string().max(500).optional(),
});
export type FrozenHistoryEntry = z.infer<typeof FrozenHistoryEntrySchema>;

export const Step1Schema = z.object({
  siteName: z.string().max(120),
  oneLinePositioning: z.string().max(300),
  siteType: SiteTypeSchema,
  coreGoals: z.array(z.string().max(200)).max(12),
  targetVisitors: z.string().max(300),
  successCriteria: z.string().max(300),
});
export type Step1Positioning = z.infer<typeof Step1Schema>;

export const Step2Schema = z.object({
  visitorRoles: z.array(z.string().max(120)).max(10),
  primaryDevices: z.array(DeviceTypeSchema).max(3),
  coreUserJourney: z.string().max(1000),
  contactFormEnabled: z.boolean(),
  contactFormDelivery: z.string().max(300),
  involvesTransactionsOrAdmin: z.boolean(),
  transactionOrAdminNote: z.string().max(500),
});
export type Step2RolesAndFlow = z.infer<typeof Step2Schema>;

export const Step3Schema = z.object({
  pages: z.array(z.string().max(120)).max(20),
  mustHaveFeatures: z.array(z.string().max(200)).max(20),
  niceToHaveFeatures: z.array(z.string().max(200)).max(20),
  outOfScope: z.array(z.string().max(200)).max(20),
  acceptanceChecklist: z.array(z.string().max(300)).max(20),
});
export type Step3PagesAndScope = z.infer<typeof Step3Schema>;

export const Step4Schema = z.object({
  visualStyle: z.string().max(200),
  colorTone: ColorToneSchema,
  templateId: z.string().max(64).nullable(),
  copyAssetsStatus: AssetReadinessSchema,
  imageAssetsStatus: AssetReadinessSchema,
  brandNotes: z.string().max(600),
});
export type Step4VisualAndAssets = z.infer<typeof Step4Schema>;

export const Step5Schema = z.object({
  deployPlatform: DeployPlatformSchema,
  staticZipFallback: z.boolean(),
  customDomainPlan: CustomDomainPlanSchema,
  customDomainName: z.string().max(120),
  mainlandChinaAccessConcern: z.boolean(),
  budgetPreference: z.string().max(300),
  maintenancePreference: z.string().max(300),
  privacyAndDataNote: z.string().max(500),
});
export type Step5ConstraintsAndLaunch = z.infer<typeof Step5Schema>;

export const Step6Schema = z.object({
  openQuestions: z.array(OpenQuestionSchema).max(30),
  assumptions: z.array(AssumptionItemSchema).max(30),
  status: RequirementStatusSchema,
  frozenVersion: z.string().max(32).nullable(),
  frozenAt: z.string().max(64).nullable(),
  specJsonSha256: Sha256Hex.nullable(),
  specMdSha256: Sha256Hex.nullable(),
  frozenHistory: z.array(FrozenHistoryEntrySchema).max(50),
  pendingFreeze: FrozenHistoryEntrySchema.pick({ version: true, specJsonSha256: true, specMdSha256: true })
    .extend({
      attemptId: z.string().min(1),
      ownedJsonSha256s: OwnedFreezeHashes,
      ownedMdSha256s: OwnedFreezeHashes,
      preExistingJson: z.boolean(),
      preExistingMd: z.boolean(),
      startedAt: z.iso.datetime(),
    }).nullish(),
});
export type Step6SummaryAndFreeze = z.infer<typeof Step6Schema>;

export const RequirementDraftSchema = z.object({
  schemaVersion: z.literal(1),
  currentStep: z.number().int().min(1).max(6),
  step1: Step1Schema,
  step2: Step2Schema,
  step3: Step3Schema,
  step4: Step4Schema,
  step5: Step5Schema,
  step6: Step6Schema,
  createdAt: z.string().min(1).max(64),
  updatedAt: z.string().min(1).max(64),
});
export type RequirementDraft = z.infer<typeof RequirementDraftSchema>;

/**
 * 渲染层/控制器允许提交的分步更新补丁（严格拒绝修改冻结态元字段，确保状态机与证据不可伪造）。
 */
export const RequirementDraftPatchSchema = z
  .object({
    currentStep: z.number().int().min(1).max(6).optional(),
    reopenForRevision: z.boolean().optional(),
    revisionReason: z.string().max(500).optional(),
    step1: Step1Schema.partial().strict().optional(),
    step2: Step2Schema.partial().strict().optional(),
    step3: Step3Schema.partial().strict().optional(),
    step4: Step4Schema.partial().strict().optional(),
    step5: Step5Schema.partial().strict().optional(),
    step6: z
      .object({
        openQuestions: z.array(OpenQuestionSchema).max(30).optional(),
        assumptions: z.array(AssumptionItemSchema).max(30).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type RequirementDraftPatch = z.infer<typeof RequirementDraftPatchSchema>;

export const SITE_TYPE_LABELS: Record<SiteType, string> = {
  showcase: '展示官网',
  portfolio: '作品集',
  studio: '个人/创意工作室',
  landing: '专题落地页',
  blog: '图文博客',
};

export const COLOR_TONE_LABELS: Record<ColorTone, string> = {
  light: '浅色明亮',
  dark: '深色沉浸',
  auto: '跟随系统明暗',
};

export const ASSET_READINESS_LABELS: Record<AssetReadiness, string> = {
  ready: '已准备好自有素材',
  partial: '部分已备好，其余先用占位',
  ai_placeholder: '先用 AI 占位，上线前替换',
};

export const CUSTOM_DOMAIN_PLAN_LABELS: Record<CustomDomainPlan, string> = {
  have_domain: '已有独立域名，计划绑定',
  buy_later: '先用免费子域名验证，后续再购独立域名',
  subdomain_only: '仅使用托管平台免费子域名',
};

export const DEFAULT_ACCEPTANCE_CHECKLIST: readonly string[] = [
  '桌面端与手机竖屏均可正常浏览，无文字遮挡或横向溢出',
  '所有导航链接与页面跳转正常，无死链与空白页',
  '页面标题、核心文案与所选开源模板版权署名信息完整准确',
  '构建编译通过且不含外泄敏感凭证或未授权外部脚本',
];

export const DEFAULT_ASSUMPTIONS: readonly RequirementAssumption[] = [
  {
    id: 'A1',
    statement: '第一版严格聚焦纯展示型站点（及可选留言咨询表单），不含在线支付或复杂会员后台',
    confirmed: false,
  },
  {
    id: 'A2',
    statement: '默认部署至 Cloudflare Pages 并保留纯静态 ZIP 包一键导出作为保底方案',
    confirmed: false,
  },
];

export interface BusinessPlanCard {
  siteName: string;
  oneLinePositioning: string;
  siteType: SiteType;
  siteTypeLabel: string;
  templateSummary: {
    id: string;
    name: string;
    stack: string;
    license: 'MIT' | 'Apache-2.0';
    author: string;
    copyrightNotice: string;
  } | null;
  pages: string[];
  mustHaveFeatures: string[];
  niceToHaveFeatures: string[];
  outOfScope: string[];
  acceptanceChecklist: string[];
  risksAndBoundaries: string[];
  deploySummary: {
    primaryPlatform: 'cloudflare_pages';
    primaryPlatformLabel: string;
    staticZipFallback: boolean;
    customDomainPlan: CustomDomainPlan;
    mainlandChinaNotice: string | null;
  };
  openQuestionsSummary: {
    total: number;
    blockingUnresolved: number;
  };
  assumptionsSummary: {
    total: number;
    unconfirmed: number;
  };
  blockingIssues: string[];
  canFreeze: boolean;
}

export interface RenderedFrozenSpec {
  version: string;
  frozenAt: string;
  specObject: Record<string, unknown>;
  jsonText: string;
  mdText: string;
  specJsonSha256: string;
  specMdSha256: string;
}

export function sha256Hex(data: string | Uint8Array): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function cleanText(s: string): string {
  return s.trim();
}

function cleanStringList(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function createDefaultRequirementDraft(now: Date = new Date()): RequirementDraft {
  const iso = now.toISOString();
  return {
    schemaVersion: 1,
    currentStep: 1,
    step1: {
      siteName: '',
      oneLinePositioning: '',
      siteType: 'showcase',
      coreGoals: [],
      targetVisitors: '',
      successCriteria: '',
    },
    step2: {
      visitorRoles: ['普通访客'],
      primaryDevices: ['mobile', 'desktop'],
      coreUserJourney: '',
      contactFormEnabled: false,
      contactFormDelivery: '',
      involvesTransactionsOrAdmin: false,
      transactionOrAdminNote: '',
    },
    step3: {
      pages: ['首页', '关于我们', '联系我们'],
      mustHaveFeatures: [],
      niceToHaveFeatures: [],
      outOfScope: ['在线支付与购物车（首期聚焦展示站）'],
      acceptanceChecklist: [...DEFAULT_ACCEPTANCE_CHECKLIST],
    },
    step4: {
      visualStyle: '',
      colorTone: 'light',
      templateId: null,
      copyAssetsStatus: 'partial',
      imageAssetsStatus: 'partial',
      brandNotes: '',
    },
    step5: {
      deployPlatform: 'cloudflare_pages',
      staticZipFallback: true,
      customDomainPlan: 'buy_later',
      customDomainName: '',
      mainlandChinaAccessConcern: false,
      budgetPreference: '优先零成本/低成本免费边缘托管',
      maintenancePreference: '偶尔修改文字或替换图片',
      privacyAndDataNote: '不收集敏感个人隐私，仅在访客主动提交留言时处理联系信息',
    },
    step6: {
      openQuestions: [],
      assumptions: DEFAULT_ASSUMPTIONS.map((a) => ({ ...a })),
      status: 'draft',
      frozenVersion: null,
      frozenAt: null,
      specJsonSha256: null,
      specMdSha256: null,
      frozenHistory: [],
    },
    createdAt: iso,
    updatedAt: iso,
  };
}

export function validateRequirementDraftPatch(raw: unknown): RequirementDraftPatch {
  const parsed = RequirementDraftPatchSchema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join('.') || 'patch'}: ${i.message}`)
      .join('；');
    throw new Error(`需求草稿参数校验失败：${detail}`);
  }
  const patch = parsed.data;
  if (patch.step4?.templateId !== undefined && patch.step4.templateId !== null) {
    const found = findNoviceTemplate(patch.step4.templateId);
    if (!found) {
      throw new Error(`所选模板不存在或未通过许可审核：${patch.step4.templateId}`);
    }
  }
  if (patch.step6?.openQuestions) {
    const ids = new Set<string>();
    for (const q of patch.step6.openQuestions) {
      const id = q.id.trim();
      if (!id) throw new Error('待确认问题的编号不能为空。');
      if (ids.has(id)) throw new Error(`待确认问题编号重复：${id}`);
      ids.add(id);
    }
  }
  if (patch.step6?.assumptions) {
    const ids = new Set<string>();
    for (const a of patch.step6.assumptions) {
      const id = a.id.trim();
      if (!id) throw new Error('假设条目的编号不能为空。');
      if (ids.has(id)) throw new Error(`假设条目编号重复：${id}`);
      ids.add(id);
    }
  }
  return patch;
}

export function applyRequirementDraftPatch(
  current: RequirementDraft,
  patch: RequirementDraftPatch,
  now: Date = new Date(),
): RequirementDraft {
  const iso = now.toISOString();
  let nextStep6: Step6SummaryAndFreeze = {
    ...current.step6,
    openQuestions: current.step6.openQuestions.map((q) => ({ ...q })),
    assumptions: current.step6.assumptions.map((a) => ({ ...a })),
    frozenHistory: current.step6.frozenHistory.map((h) => ({ ...h })),
  };

  if (current.step6.status === 'approved') {
    if (patch.reopenForRevision !== true) {
      throw new Error(
        `当前需求方案已冻结（${current.step6.frozenVersion ?? 'v1.0'}），为保护已冻结证据，禁止直接覆盖；如需修订，请先显式开启修订模式（reopenForRevision: true）。`,
      );
    }
    if (
      current.step6.frozenVersion &&
      current.step6.frozenAt &&
      current.step6.specJsonSha256 &&
      current.step6.specMdSha256
    ) {
      nextStep6.frozenHistory = [
        ...nextStep6.frozenHistory,
        {
          version: current.step6.frozenVersion,
          frozenAt: current.step6.frozenAt,
          specJsonSha256: current.step6.specJsonSha256,
          specMdSha256: current.step6.specMdSha256,
          reopenedAt: iso,
          ...(patch.revisionReason?.trim() ? { revisionReason: patch.revisionReason.trim() } : {}),
        },
      ];
    }
    nextStep6 = {
      ...nextStep6,
      status: 'draft',
      frozenVersion: null,
      frozenAt: null,
      specJsonSha256: null,
      specMdSha256: null,
    };
  }

  const nextStep1: Step1Positioning = {
    ...current.step1,
    ...(patch.step1?.siteName !== undefined ? { siteName: cleanText(patch.step1.siteName) } : {}),
    ...(patch.step1?.oneLinePositioning !== undefined
      ? { oneLinePositioning: cleanText(patch.step1.oneLinePositioning) }
      : {}),
    ...(patch.step1?.siteType !== undefined ? { siteType: patch.step1.siteType } : {}),
    ...(patch.step1?.coreGoals !== undefined ? { coreGoals: cleanStringList(patch.step1.coreGoals) } : {}),
    ...(patch.step1?.targetVisitors !== undefined ? { targetVisitors: cleanText(patch.step1.targetVisitors) } : {}),
    ...(patch.step1?.successCriteria !== undefined ? { successCriteria: cleanText(patch.step1.successCriteria) } : {}),
  };

  const nextStep2: Step2RolesAndFlow = {
    ...current.step2,
    ...(patch.step2?.visitorRoles !== undefined ? { visitorRoles: cleanStringList(patch.step2.visitorRoles) } : {}),
    ...(patch.step2?.primaryDevices !== undefined
      ? { primaryDevices: [...new Set(patch.step2.primaryDevices)] }
      : {}),
    ...(patch.step2?.coreUserJourney !== undefined ? { coreUserJourney: cleanText(patch.step2.coreUserJourney) } : {}),
    ...(patch.step2?.contactFormEnabled !== undefined ? { contactFormEnabled: patch.step2.contactFormEnabled } : {}),
    ...(patch.step2?.contactFormDelivery !== undefined
      ? { contactFormDelivery: cleanText(patch.step2.contactFormDelivery) }
      : {}),
    ...(patch.step2?.involvesTransactionsOrAdmin !== undefined
      ? { involvesTransactionsOrAdmin: patch.step2.involvesTransactionsOrAdmin }
      : {}),
    ...(patch.step2?.transactionOrAdminNote !== undefined
      ? { transactionOrAdminNote: cleanText(patch.step2.transactionOrAdminNote) }
      : {}),
  };

  const nextStep3: Step3PagesAndScope = {
    ...current.step3,
    ...(patch.step3?.pages !== undefined ? { pages: cleanStringList(patch.step3.pages) } : {}),
    ...(patch.step3?.mustHaveFeatures !== undefined
      ? { mustHaveFeatures: cleanStringList(patch.step3.mustHaveFeatures) }
      : {}),
    ...(patch.step3?.niceToHaveFeatures !== undefined
      ? { niceToHaveFeatures: cleanStringList(patch.step3.niceToHaveFeatures) }
      : {}),
    ...(patch.step3?.outOfScope !== undefined ? { outOfScope: cleanStringList(patch.step3.outOfScope) } : {}),
    ...(patch.step3?.acceptanceChecklist !== undefined
      ? { acceptanceChecklist: cleanStringList(patch.step3.acceptanceChecklist) }
      : {}),
  };

  const nextStep4: Step4VisualAndAssets = {
    ...current.step4,
    ...(patch.step4?.visualStyle !== undefined ? { visualStyle: cleanText(patch.step4.visualStyle) } : {}),
    ...(patch.step4?.colorTone !== undefined ? { colorTone: patch.step4.colorTone } : {}),
    ...(patch.step4?.templateId !== undefined ? { templateId: patch.step4.templateId } : {}),
    ...(patch.step4?.copyAssetsStatus !== undefined ? { copyAssetsStatus: patch.step4.copyAssetsStatus } : {}),
    ...(patch.step4?.imageAssetsStatus !== undefined ? { imageAssetsStatus: patch.step4.imageAssetsStatus } : {}),
    ...(patch.step4?.brandNotes !== undefined ? { brandNotes: cleanText(patch.step4.brandNotes) } : {}),
  };

  const nextStep5: Step5ConstraintsAndLaunch = {
    ...current.step5,
    ...(patch.step5?.deployPlatform !== undefined ? { deployPlatform: patch.step5.deployPlatform } : {}),
    ...(patch.step5?.staticZipFallback !== undefined ? { staticZipFallback: patch.step5.staticZipFallback } : {}),
    ...(patch.step5?.customDomainPlan !== undefined ? { customDomainPlan: patch.step5.customDomainPlan } : {}),
    ...(patch.step5?.customDomainName !== undefined
      ? { customDomainName: cleanText(patch.step5.customDomainName) }
      : {}),
    ...(patch.step5?.mainlandChinaAccessConcern !== undefined
      ? { mainlandChinaAccessConcern: patch.step5.mainlandChinaAccessConcern }
      : {}),
    ...(patch.step5?.budgetPreference !== undefined
      ? { budgetPreference: cleanText(patch.step5.budgetPreference) }
      : {}),
    ...(patch.step5?.maintenancePreference !== undefined
      ? { maintenancePreference: cleanText(patch.step5.maintenancePreference) }
      : {}),
    ...(patch.step5?.privacyAndDataNote !== undefined
      ? { privacyAndDataNote: cleanText(patch.step5.privacyAndDataNote) }
      : {}),
  };

  if (patch.step6?.openQuestions !== undefined) {
    nextStep6.openQuestions = patch.step6.openQuestions.map((q) => ({
      id: q.id.trim(),
      question: q.question.trim(),
      blocking: q.blocking,
      ...(q.answer !== undefined && q.answer.trim() ? { answer: q.answer.trim() } : {}),
    }));
  }
  if (patch.step6?.assumptions !== undefined) {
    nextStep6.assumptions = patch.step6.assumptions.map((a) => ({
      id: a.id.trim(),
      statement: a.statement.trim(),
      confirmed: a.confirmed,
    }));
  }

  return RequirementDraftSchema.parse({
    ...current,
    currentStep: patch.currentStep ?? current.currentStep,
    step1: nextStep1,
    step2: nextStep2,
    step3: nextStep3,
    step4: nextStep4,
    step5: nextStep5,
    step6: nextStep6,
    updatedAt: iso,
  });
}

/**
 * 纯函数：根据 6 步需求草稿与所选合规模板生成大白话「业务方案卡」并判定是否可冻结。
 */
export function buildBusinessPlanCard(
  draft: RequirementDraft,
  template: NoviceTemplate | null,
): BusinessPlanCard {
  const blockingIssues: string[] = [];

  if (!draft.step1.siteName.trim()) blockingIssues.push('Step 1：请填写站点名称');
  if (!draft.step1.oneLinePositioning.trim()) blockingIssues.push('Step 1：请填写一句话定位');
  if (draft.step1.coreGoals.length === 0) blockingIssues.push('Step 1：请至少填写一项核心目标');
  if (!draft.step1.targetVisitors.trim()) blockingIssues.push('Step 1：请填写目标访客说明');

  if (draft.step2.visitorRoles.length === 0) blockingIssues.push('Step 2：请至少填写一个访客角色');
  if (!draft.step2.coreUserJourney.trim()) blockingIssues.push('Step 2：请描述核心访客行动路径');
  if (draft.step2.contactFormEnabled && !extractValidContactFormEndpoint(draft.step2.contactFormDelivery)) {
    blockingIssues.push('Step 2：在线留言表单需要填写表单接收服务的 https:// 网址。也可先关闭表单，在页面直接展示邮箱或微信。');
  }

  if (draft.step3.pages.length === 0) blockingIssues.push('Step 3：请至少确认 1 个页面');
  if (draft.step3.mustHaveFeatures.length === 0) blockingIssues.push('Step 3：请至少填写 1 项必做功能');
  if (draft.step3.outOfScope.length === 0) blockingIssues.push('Step 3：请至少明确 1 项不做/排除项');
  if (draft.step3.acceptanceChecklist.length === 0) blockingIssues.push('Step 3：请至少保留 1 条通用验收清单');

  if (!draft.step4.visualStyle.trim()) blockingIssues.push('Step 4：请填写视觉风格倾向');
  const templateMatched =
    template !== null &&
    draft.step4.templateId !== null &&
    template.id === draft.step4.templateId;
  if (!templateMatched) {
    blockingIssues.push('Step 4：请从合规开源模板目录选择一个模板');
  } else if (!ALLOWED_TEMPLATE_LICENSES.includes(template.license)) {
    blockingIssues.push(`Step 4：所选模板许可证不合规（${template.license}），仅允许 MIT 或 Apache-2.0`);
  } else if (!template.author.trim() || !template.copyrightNotice.trim()) {
    blockingIssues.push('Step 4：所选模板缺少完整的原作者与版权署名信息');
  }

  let blockingUnresolved = 0;
  for (const q of draft.step6.openQuestions) {
    if (q.blocking && (!q.answer || !q.answer.trim())) {
      blockingUnresolved += 1;
      blockingIssues.push(`Step 6：待确认阻断问题未回答（${q.id}：${q.question}）`);
    }
  }

  let unconfirmed = 0;
  for (const a of draft.step6.assumptions) {
    if (!a.confirmed) {
      unconfirmed += 1;
      blockingIssues.push(`Step 6：关键假设尚未确认（${a.id}：${a.statement}）`);
    }
  }

  const risksAndBoundaries: string[] = [];
  if (draft.step2.involvesTransactionsOrAdmin) {
    risksAndBoundaries.push(
      '范围提醒（N1–N4 首期边界）：你勾选了涉及交易/支付或管理后台的诉求。首期建站闭环（N1–N4）聚焦纯展示型网站与留言咨询表单，暂不包含购物车、在线支付与完整后台管理（规划在 N5/N7 阶段）；建议首期先以展示与咨询引流落地。',
    );
  }
  if (draft.step2.contactFormEnabled) {
    risksAndBoundaries.push(
      '留言表单真实性边界：留言/咨询表单需对接第三方无服务网关（如 Formspree 或 Cloudflare Worker 邮件转发），验收以你真实邮箱收到测试留言为准，Studio 不会假装无网关自动送达。',
    );
  }
  if (draft.step4.copyAssetsStatus === 'ai_placeholder' || draft.step4.imageAssetsStatus === 'ai_placeholder') {
    risksAndBoundaries.push(
      '素材版权提醒：当前选用 AI 占位文案或图片，正式发布上线前请替换为拥有合法授权的真实素材。',
    );
  }
  const mainlandChinaNotice = draft.step5.mainlandChinaAccessConcern
    ? '中国大陆访问与备案提醒：默认部署至 Cloudflare Pages 并附带纯静态 ZIP 导出保底；若后续迁移至中国大陆境内服务器或接入大陆加速节点，需由你本人完成实名认证与 ICP 备案，Studio 不会代办。'
    : null;
  if (mainlandChinaNotice) {
    risksAndBoundaries.push(mainlandChinaNotice);
  }
  if (draft.step5.customDomainPlan !== 'subdomain_only') {
    risksAndBoundaries.push(
      '独立域名归属边界：域名注册、付费续费与 DNS 控制台配置需由你本人操作，Studio 仅提供解析记录指引与真实 DNS 探测状态。',
    );
  }
  if (!draft.step5.staticZipFallback) {
    risksAndBoundaries.push(
      '保底导出提示：你当前关闭了纯静态 ZIP 导出标记，建议保持开启以便随时迁移到任意静态托管空间。',
    );
  }

  return {
    siteName: draft.step1.siteName || '未命名站点',
    oneLinePositioning: draft.step1.oneLinePositioning,
    siteType: draft.step1.siteType,
    siteTypeLabel: SITE_TYPE_LABELS[draft.step1.siteType],
    templateSummary: templateMatched
      ? {
          id: template.id,
          name: template.name,
          stack: template.stack,
          license: template.license,
          author: template.author,
          copyrightNotice: template.copyrightNotice,
        }
      : null,
    pages: [...draft.step3.pages],
    mustHaveFeatures: [...draft.step3.mustHaveFeatures],
    niceToHaveFeatures: [...draft.step3.niceToHaveFeatures],
    outOfScope: [...draft.step3.outOfScope],
    acceptanceChecklist: [...draft.step3.acceptanceChecklist],
    risksAndBoundaries,
    deploySummary: {
      primaryPlatform: draft.step5.deployPlatform,
      primaryPlatformLabel: 'Cloudflare Pages（默认边缘托管）',
      staticZipFallback: draft.step5.staticZipFallback,
      customDomainPlan: draft.step5.customDomainPlan,
      mainlandChinaNotice,
    },
    openQuestionsSummary: {
      total: draft.step6.openQuestions.length,
      blockingUnresolved,
    },
    assumptionsSummary: {
      total: draft.step6.assumptions.length,
      unconfirmed,
    },
    blockingIssues,
    canFreeze: blockingIssues.length === 0,
  };
}

/**
 * 纯函数：确定性生成冻结规格 `spec.v1.0.json` 与 `spec.v1.0.md` 文本（覆盖 0–15 章要点、模板许可署名与通用验收清单）。
 * 相同入参保证逐字节一致，不依赖隐式系统时钟。
 */
export function renderFrozenSpec(
  draft: RequirementDraft,
  template: NoviceTemplate,
  opts: { version?: string; frozenAt?: string } = {},
): RenderedFrozenSpec {
  const version = opts.version ?? draft.step6.frozenVersion ?? 'v1.0';
  const frozenAt = opts.frozenAt ?? draft.step6.frozenAt ?? draft.updatedAt;
  const planCard = buildBusinessPlanCard(draft, template);

  const specObject: Record<string, unknown> = {
    schemaVersion: 1,
    specVersion: version,
    status: 'approved',
    frozenAt,
    chapters: {
      ch0_overview: {
        title: '0. 文档元信息与站点概览',
        siteName: draft.step1.siteName,
        siteType: draft.step1.siteType,
        siteTypeLabel: SITE_TYPE_LABELS[draft.step1.siteType],
        specVersion: version,
        frozenAt,
      },
      ch1_backgroundAndGoals: {
        title: '1. 项目初衷与核心目标',
        coreGoals: [...draft.step1.coreGoals],
      },
      ch2_positioningAndSuccess: {
        title: '2. 一句话定位、目标访客与成功标准',
        oneLinePositioning: draft.step1.oneLinePositioning,
        targetVisitors: draft.step1.targetVisitors,
        successCriteria: draft.step1.successCriteria || '首版上线并完成双轨验收',
      },
      ch3_rolesAndDevices: {
        title: '3. 访客角色与主要访问设备',
        visitorRoles: [...draft.step2.visitorRoles],
        primaryDevices: [...draft.step2.primaryDevices],
      },
      ch4_coreUserJourney: {
        title: '4. 核心行动路径与互动表单',
        coreUserJourney: draft.step2.coreUserJourney,
        contactFormEnabled: draft.step2.contactFormEnabled,
        contactFormDelivery: draft.step2.contactFormEnabled ? draft.step2.contactFormDelivery : '未启用留言表单',
      },
      ch5_pages: {
        title: '5. 页面清单与信息结构',
        pages: [...draft.step3.pages],
      },
      ch6_featureScope: {
        title: '6. 功能范围与优先级（P0/P1）',
        mustHaveFeatures: [...draft.step3.mustHaveFeatures],
        niceToHaveFeatures: [...draft.step3.niceToHaveFeatures],
      },
      ch7_assetsAndData: {
        title: '7. 文案/图片素材准备与数据说明',
        copyAssetsStatus: draft.step4.copyAssetsStatus,
        copyAssetsLabel: ASSET_READINESS_LABELS[draft.step4.copyAssetsStatus],
        imageAssetsStatus: draft.step4.imageAssetsStatus,
        imageAssetsLabel: ASSET_READINESS_LABELS[draft.step4.imageAssetsStatus],
        brandNotes: draft.step4.brandNotes,
        privacyAndDataNote: draft.step5.privacyAndDataNote,
      },
      ch8_visualAndTemplate: {
        title: '8. 视觉风格、开源模板与版权署名',
        visualStyle: draft.step4.visualStyle,
        colorTone: draft.step4.colorTone,
        colorToneLabel: COLOR_TONE_LABELS[draft.step4.colorTone],
        template: {
          id: template.id,
          name: template.name,
          category: template.category,
          stack: template.stack,
          license: template.license,
          author: template.author,
          copyrightNotice: template.copyrightNotice,
          repoUrl: template.repoUrl,
        },
      },
      ch9_privacyAndCompliance: {
        title: '9. 隐私、合规与实名边界',
        privacyAndDataNote: draft.step5.privacyAndDataNote,
        mainlandChinaAccessConcern: draft.step5.mainlandChinaAccessConcern,
        mainlandChinaNotice: planCard.deploySummary.mainlandChinaNotice,
      },
      ch10_boundariesAndExceptions: {
        title: '10. 业务边界与风险提醒',
        involvesTransactionsOrAdmin: draft.step2.involvesTransactionsOrAdmin,
        transactionOrAdminNote: draft.step2.transactionOrAdminNote,
        risksAndBoundaries: [...planCard.risksAndBoundaries],
      },
      ch11_deploymentAndDomain: {
        title: '11. 部署平台、静态保底与域名计划',
        deployPlatform: draft.step5.deployPlatform,
        staticZipFallback: draft.step5.staticZipFallback,
        customDomainPlan: draft.step5.customDomainPlan,
        customDomainPlanLabel: CUSTOM_DOMAIN_PLAN_LABELS[draft.step5.customDomainPlan],
        customDomainName: draft.step5.customDomainName,
      },
      ch12_outOfScope: {
        title: '12. 明确不做与排除项',
        outOfScope: [...draft.step3.outOfScope],
      },
      ch13_acceptanceChecklist: {
        title: '13. 通用验收清单',
        acceptanceChecklist: [...draft.step3.acceptanceChecklist],
      },
      ch14_budgetAndMaintenance: {
        title: '14. 预算与长期维护偏好',
        budgetPreference: draft.step5.budgetPreference,
        maintenancePreference: draft.step5.maintenancePreference,
      },
      ch15_openQuestionsAssumptionsAndSignoff: {
        title: '15. 待确认问题、假设清单与冻结签署',
        openQuestions: draft.step6.openQuestions.map((q) => ({ ...q })),
        assumptions: draft.step6.assumptions.map((a) => ({ ...a })),
        approvedAt: frozenAt,
        version,
      },
    },
    businessPlanCard: planCard,
  };

  const jsonText = `${JSON.stringify(specObject, null, 2)}\n`;

  const bulletList = (items: readonly string[], emptyText = '（无）'): string =>
    items.length > 0 ? items.map((item) => `- ${item}`).join('\n') : `- ${emptyText}`;

  const checklistLines = draft.step3.acceptanceChecklist.map((item) => `- [ ] ${item}`).join('\n');

  const questionLines =
    draft.step6.openQuestions.length > 0
      ? draft.step6.openQuestions
          .map(
            (q) =>
              `- [${q.blocking ? '阻断项' : '参考项'}] **${q.id}**：${q.question}\n  - 结论：${q.answer?.trim() || '（未填写）'}`,
          )
          .join('\n')
      : '- （无待确认问题）';

  const assumptionLines =
    draft.step6.assumptions.length > 0
      ? draft.step6.assumptions
          .map((a) => `- [${a.confirmed ? 'x' : ' '}] **${a.id}**：${a.statement}`)
          .join('\n')
      : '- （无额外假设）';

  const mdLines = [
    `# 网站需求规格书（${version} · 已冻结）`,
    '',
    `- **站点名称**：${draft.step1.siteName}`,
    `- **站点类型**：${SITE_TYPE_LABELS[draft.step1.siteType]}（\`${draft.step1.siteType}\`）`,
    `- **规格版本**：\`${version}\``,
    `- **冻结状态**：\`approved\``,
    `- **冻结时间**：\`${frozenAt}\``,
    '',
    '## 第 0 章：文档元信息与站点概览',
    `本规格由 AI Solo Studio 新手建站 6 步需求向导生成并经用户确认冻结，作为后续隔离施工与双轨验收的单一需求依据。`,
    '',
    '## 第 1 章：项目初衷与核心目标',
    bulletList(draft.step1.coreGoals),
    '',
    '## 第 2 章：一句话定位、目标访客与成功标准',
    `- **一句话定位**：${draft.step1.oneLinePositioning}`,
    `- **目标访客**：${draft.step1.targetVisitors}`,
    `- **成功标准**：${draft.step1.successCriteria || '首版上线并完成双轨验收'}`,
    '',
    '## 第 3 章：访客角色与主要访问设备',
    `- **访客角色**：${draft.step2.visitorRoles.join('、')}`,
    `- **主要设备**：${draft.step2.primaryDevices.join('、') || 'mobile、desktop'}`,
    '',
    '## 第 4 章：核心行动路径与互动表单',
    `- **核心行动路径**：${draft.step2.coreUserJourney}`,
    `- **留言/咨询表单**：${draft.step2.contactFormEnabled ? `开启（接收方式：${draft.step2.contactFormDelivery}）` : '关闭（纯静态展示）'}`,
    '',
    '## 第 5 章：页面清单与信息结构',
    bulletList(draft.step3.pages),
    '',
    '## 第 6 章：必做功能与优先级划分',
    '### P0 第一版必做',
    bulletList(draft.step3.mustHaveFeatures),
    '### P1 后续可选',
    bulletList(draft.step3.niceToHaveFeatures),
    '',
    '## 第 7 章：文案与图片素材准备',
    `- **文案准备**：${ASSET_READINESS_LABELS[draft.step4.copyAssetsStatus]}`,
    `- **图片素材**：${ASSET_READINESS_LABELS[draft.step4.imageAssetsStatus]}`,
    `- **品牌与素材备注**：${draft.step4.brandNotes || '（无）'}`,
    '',
    '## 第 8 章：视觉风格、所选模板与开源许可署名',
    `- **视觉风格倾向**：${draft.step4.visualStyle}`,
    `- **明暗色调**：${COLOR_TONE_LABELS[draft.step4.colorTone]}（\`${draft.step4.colorTone}\`）`,
    `- **所选模板**：${template.name}（\`${template.id}\`）`,
    `- **技术栈**：${template.stack}`,
    `- **开源许可证**：\`${template.license}\``,
    `- **原作者**：${template.author}`,
    `- **版权署名**：${template.copyrightNotice}`,
    `- **上游仓库**：${template.repoUrl}`,
    '',
    '## 第 9 章：隐私与合规约束',
    `- **数据与隐私说明**：${draft.step5.privacyAndDataNote || '不收集敏感个人隐私'}`,
    `- **中国大陆访问/备案关注**：${draft.step5.mainlandChinaAccessConcern ? '是（需关注备案与跨境访问指引）' : '否'}`,
    '',
    '## 第 10 章：范围边界与风险提醒',
    `- **是否涉及交易/后台诉求**：${draft.step2.involvesTransactionsOrAdmin ? `是（${draft.step2.transactionOrAdminNote || '已给出首期 N1–N4 纯展示边界提醒'}）` : '否'}`,
    bulletList(planCard.risksAndBoundaries, '无额外边界提醒'),
    '',
    '## 第 11 章：部署平台、静态保底与域名计划',
    `- **默认部署平台**：Cloudflare Pages（\`${draft.step5.deployPlatform}\`）`,
    `- **纯静态 ZIP 保底导出**：${draft.step5.staticZipFallback ? '开启' : '关闭'}`,
    `- **自定义域名计划**：${CUSTOM_DOMAIN_PLAN_LABELS[draft.step5.customDomainPlan]}${draft.step5.customDomainName ? `（${draft.step5.customDomainName}）` : ''}`,
    '',
    '## 第 12 章：明确不做与排除项',
    bulletList(draft.step3.outOfScope),
    '',
    '## 第 13 章：通用验收清单',
    checklistLines,
    '',
    '## 第 14 章：预算与长期维护偏好',
    `- **预算偏好**：${draft.step5.budgetPreference || '（未填写）'}`,
    `- **维护偏好**：${draft.step5.maintenancePreference || '（未填写）'}`,
    '',
    '## 第 15 章：待确认问题、假设清单与冻结签署',
    '### 待确认问题',
    questionLines,
    '',
    '### 假设清单',
    assumptionLines,
    '',
    `> 已于 \`${frozenAt}\` 确认冻结为 \`${version}\`。`,
    '',
  ];

  const mdText = mdLines.join('\n');
  return {
    version,
    frozenAt,
    specObject,
    jsonText,
    mdText,
    specJsonSha256: sha256Hex(jsonText),
    specMdSha256: sha256Hex(mdText),
  };
}
