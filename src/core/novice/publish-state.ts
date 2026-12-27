import { constants as fsConstants } from 'node:fs';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { z } from 'zod';
import { containsDotGit, isInsideRoot } from '../executor/path-guard.js';
import * as G from '../git/git.js';
import {
  DemoStageSchema,
  HEX40_SHA_RE,
  inspectHtmlAccessibility,
  runStaticSiteInspection,
  scanContentForSecrets,
  type DemoStage,
  type DualTrackAcceptance,
} from './demo-state.js';
import {
  loadVerifiedFrozenSpec,
  type ExpectedFrozenSpecDigest,
  type LoadedFrozenSpec,
} from './site-scaffold.js';

export const RELEASE_TAG_RE = /^release-v\d+\.\d+(?:-\d+)?$/;
export const PUBLISH_RELEASE_ID_RE = /^rel-[a-z0-9][a-z0-9-]{1,63}$/;
export const CLOUDFLARE_ACCOUNT_ID_RE = /^[a-f0-9]{32}$/;
export const CLOUDFLARE_PROJECT_NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export const CLOUDFLARE_DEPLOYMENT_ID_RE = /^[a-zA-Z0-9_-]{8,128}$/;
export const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

export const PublishChannelSchema = z.enum(['cloudflare_pages', 'static_zip']);
export type PublishChannel = z.infer<typeof PublishChannelSchema>;

export const PreflightStatusSchema = z.enum(['ready', 'blocked']);
export type PreflightStatus = z.infer<typeof PreflightStatusSchema>;

export const PreflightCheckCategorySchema = z.enum([
  'gate',
  'workspace',
  'privacy_contact',
  'not_found_page',
  'contact_form',
  'license',
  'security',
  'a11y',
]);
export type PreflightCheckCategory = z.infer<typeof PreflightCheckCategorySchema>;

export const PreflightCheckStatusSchema = z.enum(['passed', 'failed']);
export type PreflightCheckStatus = z.infer<typeof PreflightCheckStatusSchema>;

export const PreflightCheckItemSchema = z
  .object({
    category: PreflightCheckCategorySchema,
    code: z.string().min(1).max(64),
    label: z.string().min(1).max(120),
    status: PreflightCheckStatusSchema,
    plainSummary: z.string().min(1).max(600),
    plainSuggestion: z.string().max(600).nullable(),
    postLaunchAction: z.string().max(600).nullable(),
  })
  .strict();
export type PreflightCheckItem = z.infer<typeof PreflightCheckItemSchema>;

export const PreflightReportSchema = z
  .object({
    status: PreflightStatusSchema,
    checkedAt: z.string().min(1).max(64),
    checkedCommitSha: z.string().regex(HEX40_SHA_RE).nullable(),
    workspaceClean: z.boolean(),
    specVersion: z.string().max(32).nullable(),
    demoStage: DemoStageSchema.nullable(),
    publishUnlocked: z.boolean(),
    hasExisting404Page: z.boolean(),
    willAutoGenerate404Page: z.boolean(),
    contactFormEnabled: z.boolean(),
    contactFormDelivery: z.string().max(500),
    postLaunchEmailCheckRequired: z.boolean(),
    postLaunchEmailCheckNote: z.string().max(600).nullable(),
    items: z.array(PreflightCheckItemSchema).max(20),
    blockingReasons: z.array(z.string().min(1).max(600)).max(20),
  })
  .strict();
export type PreflightReport = z.infer<typeof PreflightReportSchema>;

export const DnsRecordGuideSchema = z
  .object({
    host: z.string().min(1).max(120),
    type: z.literal('CNAME'),
    value: z.string().min(1).max(255),
    ttlHint: z.string().min(1).max(64),
    note: z.string().min(1).max(400),
  })
  .strict();
export type DnsRecordGuide = z.infer<typeof DnsRecordGuideSchema>;

export const DnsProbeStateSchema = z.enum([
  'not_detected',
  'partial_or_propagating',
  'active',
]);
export type DnsProbeState = z.infer<typeof DnsProbeStateSchema>;

/**
 * DNS / HTTPS 真实探测快照（PRD §2.1 & §3.6）：
 * 严格使用 `.strict()`，严禁包含任何 `percent` / `progress` 等虚假百分比进度字段。
 */
export const DnsProbeSnapshotSchema = z
  .object({
    domain: z.string().min(1).max(253),
    expectedTarget: z.string().min(1).max(255),
    state: DnsProbeStateSchema,
    stateBadge: z.string().min(1).max(120),
    plainExplanation: z.string().min(1).max(600),
    observedCnames: z.array(z.string().min(1).max(255)).max(20),
    observedAddresses: z.array(z.string().min(1).max(64)).max(32),
    httpsChecked: z.boolean(),
    httpsReachable: z.boolean().nullable(),
    httpsStatusCode: z.number().int().min(100).max(599).nullable(),
    ssrfBlockedReason: z.string().max(400).nullable(),
    checkedAt: z.string().min(1).max(64),
    recordsGuide: z.array(DnsRecordGuideSchema).max(10),
  })
  .strict();
export type DnsProbeSnapshot = z.infer<typeof DnsProbeSnapshotSchema>;

export const PublishReleaseRecordSchema = z
  .object({
    releaseId: z.string().regex(PUBLISH_RELEASE_ID_RE),
    releaseTag: z.string().regex(RELEASE_TAG_RE),
    commitSha: z.string().regex(HEX40_SHA_RE),
    bundleSha256: z.string().regex(SHA256_HEX_RE),
    bundleFileCount: z.number().int().min(1).max(10000),
    bundleByteSize: z.number().int().min(1),
    channel: PublishChannelSchema,
    cloudflareProjectName: z.string().regex(CLOUDFLARE_PROJECT_NAME_RE).nullable().optional(),
    cloudflareDeploymentId: z.string().regex(CLOUDFLARE_DEPLOYMENT_ID_RE).nullable(),
    deploymentDomain: z.string().max(255).nullable(),
    customDomain: z.string().max(253).nullable(),
    exportArchiveName: z.string().max(255).nullable(),
    createdAt: z.string().min(1).max(64),
  })
  .strict();
export type PublishReleaseRecord = z.infer<typeof PublishReleaseRecordSchema>;

export const NovicePublishRecordSchema = z
  .object({
    schemaVersion: z.literal(1),
    customDomain: z.string().max(253).nullable(),
    cloudflareProjectName: z.string().regex(CLOUDFLARE_PROJECT_NAME_RE).nullable(),
    latestDeploymentId: z.string().regex(CLOUDFLARE_DEPLOYMENT_ID_RE).nullable(),
    latestDeploymentDomain: z.string().max(255).nullable(),
    releases: z.array(PublishReleaseRecordSchema).max(200),
    lastPreflight: PreflightReportSchema.nullable(),
    lastDnsProbe: DnsProbeSnapshotSchema.nullable(),
    createdAt: z.string().min(1).max(64),
    updatedAt: z.string().min(1).max(64),
  })
  .strict();
export type NovicePublishRecord = z.infer<typeof NovicePublishRecordSchema>;

export function createInitialNovicePublishRecord(now: Date = new Date()): NovicePublishRecord {
  const iso = now.toISOString();
  return {
    schemaVersion: 1,
    customDomain: null,
    cloudflareProjectName: null,
    latestDeploymentId: null,
    latestDeploymentDomain: null,
    releases: [],
    lastPreflight: null,
    lastDnsProbe: null,
    createdAt: iso,
    updatedAt: iso,
  };
}

export function createPublishReleaseId(): string {
  return `rel-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
}

/**
 * 基于当前仓库已有的 `release-v*` Tag 列表与历史发布记录，计算下一个唯一递增发布 Tag（`release-v1.0-N`）。
 */
export function computeNextReleaseTag(
  existingTags: readonly string[],
  majorMinor = '1.0',
): string {
  const safePrefix = /^\d+\.\d+$/.test(majorMinor) ? majorMinor : '1.0';
  const pattern = new RegExp(`^release-v${safePrefix.replace('.', '\\.')}-(\\d+)$`);
  let maxSeq = 0;
  for (const tag of existingTags) {
    const m = tag.trim().match(pattern);
    if (m) {
      const seq = Number(m[1]);
      if (Number.isInteger(seq) && seq > maxSeq) maxSeq = seq;
    }
  }
  return `release-v${safePrefix}-${maxSeq + 1}`;
}

// ───────────────────────── 中国大陆与海外边缘合规分流指引（深度冻结常量） ─────────────────────────

export interface ComplianceRouteOption {
  readonly id: 'overseas_edge' | 'mainland_china_hosting';
  readonly title: string;
  readonly summary: string;
  readonly icpFilingRequired: boolean;
  readonly publicSecurityFilingRequired: boolean;
  readonly estimatedTimeline: string;
  readonly keyNotes: readonly string[];
  readonly checklist: readonly string[];
  readonly studioBoundary: string;
}

export interface ComplianceRoutingGuide {
  readonly version: 1;
  readonly headline: string;
  readonly honestyDisclaimer: string;
  readonly routes: readonly ComplianceRouteOption[];
}

export const COMPLIANCE_ROUTING_GUIDE: ComplianceRoutingGuide = Object.freeze({
  version: 1,
  headline: '上线节点与地区合规分流指引',
  honestyDisclaimer:
    '诚实声明：AI 与 AI Solo Studio 仅提供静态产物打包、受控部署与合规流程说明，绝不代办域名购买、账号付款、实名认证、ICP 备案或公安联网备案。所有资金与法务合规手续必须由网站拥有者本人在官方渠道完成。',
  routes: Object.freeze([
    Object.freeze({
      id: 'overseas_edge',
      title: '海外 / 香港边缘节点（Cloudflare Pages 默认方案）',
      summary: '无需中国大陆 ICP 备案，部署后通常数分钟内即可通过全球边缘 CDN 与自动 HTTPS 访问。',
      icpFilingRequired: false,
      publicSecurityFilingRequired: false,
      estimatedTimeline: '部署完成后通常数分钟内生效（自定义域名 DNS 全球同步时间视域名服务商而定）',
      keyNotes: Object.freeze([
        '免 ICP 备案，适合快速验证展示型网站、个人作品集与跨境访客场景。',
        '诚实提示：中国大陆部分运营商线路或晚高峰时段可能存在访问延迟波动或偶发超时，不属于程序故障。',
        '若核心访客集中在境内且需要稳定低延迟访问，建议规划境内托管并完成法定备案。',
      ]),
      checklist: Object.freeze([
        '使用本人持有的 Cloudflare 账号生成最小权限 Pages API Token。',
        '确认已阅读外发说明并在发布弹窗中完成显式二次确认。',
        '如需绑定独立域名，在域名注册商控制台按解析指引表添加 CNAME 记录并等待真实探测生效。',
      ]),
      studioBoundary:
        'Studio 仅经你的显式确认调用 Cloudflare 官方 API 上传静态产物；账号归属与付费条款由你在 Cloudflare 官方后台管理。',
    }),
    Object.freeze({
      id: 'mainland_china_hosting',
      title: '中国大陆境内服务器 / 对象存储托管（需法定实名与 ICP 备案）',
      summary: '面向中国大陆访客提供更稳定的境内线路，须依法完成域名实名、工信部 ICP 备案及公安联网备案。',
      icpFilingRequired: true,
      publicSecurityFilingRequired: true,
      estimatedTimeline: '法定 ICP 备案审核通常需 7–14 个工作日（具体以各省通信管理局审核周期为准）',
      keyNotes: Object.freeze([
        '域名须在具备资质的注册商完成实名认证，且信息与备案主体一致。',
        '个人网站需提供本人身份证件，企业/工作室网站需提供营业执照与法人实名核验。',
        '网站正式开通上线后 30 日内，须按规定在全国互联网安全管理服务平台办理公安联网备案。',
        '可使用本工作台的「纯静态 ZIP 导出」保底方案获取完整静态产物包，自行上传至已备案的境内托管空间或对象存储。',
      ]),
      checklist: Object.freeze([
        '完成域名注册商实名认证并等待实名信息同步。',
        '在境内云服务商备案系统提交主体与网站资料，配合短信核验与管局审核（约 7–14 个工作日）。',
        '审核通过取得备案号后，在网站页脚如实展示 ICP 备案号与公安备案标识。',
        '导出纯静态 ZIP 包并上传至境内静态网站托管服务，上线后完成外网访问与留言收信实测。',
      ]),
      studioBoundary:
        'AI 与 Studio 绝不代办付款、实名认证或 ICP/公安备案；所有资料提交与审核均需网站拥有者本人操作。',
    }),
  ]),
});

// ───────────────────────── 四维回退分类模型（REVERT_TAXONOMY 深度冻结常量） ─────────────────────────

export const RevertDimensionKindSchema = z.enum([
  'code_tag',
  'edge_deployment',
  'data_backup',
  'external_irreversible',
]);
export type RevertDimensionKind = z.infer<typeof RevertDimensionKindSchema>;

export interface RevertTaxonomyEntry {
  readonly kind: RevertDimensionKind;
  readonly title: string;
  readonly scope: string;
  readonly automatedInStudio: boolean;
  readonly plainDescription: string;
  readonly boundaryNote: string;
  readonly actionHint: string;
}

export const REVERT_TAXONOMY: readonly RevertTaxonomyEntry[] = Object.freeze([
  Object.freeze({
    kind: 'code_tag',
    title: '代码版本回退（Git 发布 Tag）',
    scope: '本地项目源码与 Git 保存点',
    automatedInStudio: true,
    plainDescription:
      '将本地项目代码无损恢复至历史 `release-v*` 发布 Tag 对应的版本状态，生成一条新的恢复提交，不改写或破坏既有 Git 历史。',
    boundaryNote:
      '仅恢复本地仓库文件内容并自动重置机器验收状态（需重新验收）；不会自动回滚已上线的托管版本，也无法撤回已发出的邮件。',
    actionHint: '在发布历史中选择目标 `release-v*` Tag 并确认执行代码回退。',
  }),
  Object.freeze({
    kind: 'edge_deployment',
    title: '托管部署回滚（边缘 CDN 上一版）',
    scope: 'Cloudflare Pages 线上生产站点',
    automatedInStudio: true,
    plainDescription:
      '调用 Cloudflare Pages 官方回滚接口，将线上流量重新切换回当前项目已登记的上一版静态部署（通常约 1 分钟内全球节点生效）。',
    boundaryNote:
      '仅允许回滚当前项目发布记录中已核实登记的历史部署 ID，严禁回滚陌生或跨项目部署；不会修改你本地当前工作区代码。',
    actionHint: '在发布历史中选择已验证的 Cloudflare Pages 历史部署并确认回滚。',
  }),
  Object.freeze({
    kind: 'data_backup',
    title: '数据备份恢复（本地归档与快照）',
    scope: '纯静态导出 ZIP 归档包与本地内容备份',
    automatedInStudio: false,
    plainDescription:
      '从你自行保存的静态 ZIP 归档包或本地备份副本恢复站点资源文件，适用于更换托管商或自建服务器应急恢复。',
    boundaryNote:
      '恢复备份会覆盖目标目录中的当前文件，执行前务必二次确认覆盖边界并提前保留最新副本。',
    actionHint: '定位对应版本的离线静态 ZIP 包，核对 SHA-256 指纹后解压覆盖至目标托管环境。',
  }),
  Object.freeze({
    kind: 'external_irreversible',
    title: '不可自动撤销的外部业务行为',
    scope: '已发出的咨询通知邮件、域名注册扣费、第三方账单与备案申请',
    automatedInStudio: false,
    plainDescription:
      '已经通过留言表单发往邮箱的咨询通知、已经完成的域名购买或云平台扣费、已经向监管机构提交的实名与备案资料，均无法通过软件一键回滚。',
    boundaryNote:
      '系统不会假装能够撤销外部真实世界的业务后果；此类事项必须由你本人人工线下联系收件方、域名注册商或对应服务商跟进。',
    actionHint: '核对第三方后台账单与邮件往来记录，通过人工客服或邮件沟通妥善处理。',
  }),
]);

// ───────────────────────── Pre-flight 发布前确定性离线核验 ─────────────────────────

const MAX_PREFLIGHT_FILE_BYTES = 2 * 1024 * 1024;
const EXTERNAL_ASSET_REF_RE =
  /<(?:script|link|img|iframe|source)\b[^>]*\b(?:src|href)\s*=\s*["']\s*(?:https?:)?\/\//i;
const PLACEHOLDER_DELIVERY_RE = /^(?:tbd|todo|placeholder|待定|待填|未配置|none|null)$/i;
const FORM_ENDPOINT_CANDIDATE_RE = /https:\/\/[^\s<>"'()（）[\]【】,，。;；]+/gi;
const LOCAL_OR_PRIVATE_HOST_RE =
  /^(?:localhost|.*\.localhost|.*\.local|.*\.internal|.*\.home\.arpa|.*\.lan)$/i;
const PLACEHOLDER_ENDPOINT_RE =
  /(?:your[-_]?form[-_]?id|placeholder|xxx{2,}|replace[-_]?me|example\.com\/?$|待填写|待配置)/i;

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean || LOCAL_OR_PRIVATE_HOST_RE.test(clean)) return true;
  const ipVer = net.isIP(clean);
  if (ipVer === 4) {
    const parts = clean.split('.').map(Number);
    const [a = 0, b = 0] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (ipVer === 6) {
    if (clean === '::1' || clean === '::' || clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd') || clean.includes('127.0.0.1')) {
      return true;
    }
    return false;
  }
  return !clean.includes('.');
}

/**
 * 从需求方案配置的「留言接收方式」文本中提取并严格校验可用于真实表单投递的 HTTPS 网关地址：
 * - 必须为 `https://` 协议，禁止内嵌账密凭据、回环/私网地址与占位符；
 * - 仅填写纯文字或邮箱地址（无真实 HTTPS 接口）时返回 `null`，由 Pre-flight 与打包器硬阻断发布。
 */
export function extractValidContactFormEndpoint(rawDelivery: string): string | null {
  const trimmed = rawDelivery.trim();
  if (!trimmed || PLACEHOLDER_DELIVERY_RE.test(trimmed)) return null;
  const matches = trimmed.match(FORM_ENDPOINT_CANDIDATE_RE);
  if (!matches || matches.length === 0) return null;
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;:!?。，；：！？）)]+$/, '');
    if (PLACEHOLDER_ENDPOINT_RE.test(cleaned)) continue;
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol !== 'https:') continue;
      if (parsed.username || parsed.password) continue;
      if (isPrivateOrLoopbackHost(parsed.hostname)) continue;
      return parsed.toString();
    } catch {
      continue;
    }
  }
  return null;
}

export const POST_LAUNCH_EMAIL_VERIFICATION_NOTE =
  '上线后必做实测：请使用手机或外部网络访问正式域名并提交一次测试留言，亲眼确认你的接收邮箱真实收到通知邮件后，方可判定留言功能闭环生效。';

async function readSafeProjectTextIfExists(
  realRoot: string,
  relPath: string,
): Promise<{ status: 'missing' } | { status: 'unsafe'; reason: string } | { status: 'ok'; content: string }> {
  const parts = relPath.split('/').filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === '.' || p === '..')) {
    return { status: 'unsafe', reason: `非法相对路径：${relPath}` };
  }
  let cur = realRoot;
  for (let i = 0; i < parts.length - 1; i++) {
    cur = path.join(cur, parts[i]!);
    let st;
    try {
      st = await fsp.lstat(cur);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'missing' };
      return { status: 'unsafe', reason: `无法访问目录：${relPath}` };
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      return { status: 'unsafe', reason: `拒绝读取符号链接或非目录路径：${relPath}` };
    }
  }
  const abs = path.join(cur, parts[parts.length - 1]!);
  if (containsDotGit(abs) || !isInsideRoot(abs, realRoot)) {
    return { status: 'unsafe', reason: `文件路径越出项目根目录：${relPath}` };
  }
  let preSt;
  try {
    preSt = await fsp.lstat(abs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'missing' };
    return { status: 'unsafe', reason: `无法检查文件状态：${relPath}` };
  }
  if (preSt.isSymbolicLink() || !preSt.isFile()) {
    return { status: 'unsafe', reason: `拒绝读取符号链接或非普通文件：${relPath}` };
  }
  if (preSt.nlink > 1) {
    return { status: 'unsafe', reason: `拒绝读取硬链接文件：${relPath}` };
  }
  let fh: fsp.FileHandle | undefined;
  try {
    fh = await fsp.open(
      abs,
      fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0),
    );
    const st = await fh.stat();
    if (!st.isFile() || st.size > MAX_PREFLIGHT_FILE_BYTES) {
      return { status: 'unsafe', reason: `文件类型或体积超出安全限制：${relPath}` };
    }
    const realFile = await fsp.realpath(abs);
    if (realFile !== abs || !isInsideRoot(realFile, realRoot)) {
      return { status: 'unsafe', reason: `文件真实路径越界：${relPath}` };
    }
    const buf = await fh.readFile();
    return { status: 'ok', content: buf.toString('utf8') };
  } catch {
    return { status: 'unsafe', reason: `读取文件失败：${relPath}` };
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

export interface RunPublishPreflightInput {
  projectRoot: string;
  liveHeadSha: string | null;
  workspaceClean: boolean;
  demoInitialized: boolean;
  demoStage: DemoStage | null;
  acceptance: DualTrackAcceptance;
  preferredSpecVersion?: string | null;
  expectedSpecDigest?: ExpectedFrozenSpecDigest;
  reopenedRequirementDraft?: boolean;
  now?: Date;
}

/**
 * 确定性离线发布前检查（Pre-flight）：
 * - 核验冻结规格、Demo 3 阶段、双轨验收解锁、HEAD 严格对齐与工作区干净；
 * - 核验隐私与联系方式说明、静态 404.html 兜底（或自动生成就绪）、表单数据去向与上线后实测提醒、
 *   MIT/Apache-2.0 LICENSE 署名完整性、零明文密钥扫描与基础无障碍检查。
 */
export async function runPublishPreflight(
  input: RunPublishPreflightInput,
): Promise<PreflightReport> {
  const checkedAt = (input.now ?? new Date()).toISOString();
  const items: PreflightCheckItem[] = [];

  const addItem = (item: PreflightCheckItem) => {
    items.push(item);
  };

  let loadedSpec: LoadedFrozenSpec | null = null;
  let specError: string | null = null;
  if (input.reopenedRequirementDraft) {
    specError = '当前需求方案已重新打开为修订草稿，尚未重新冻结正式规格版本。';
  } else {
    try {
      loadedSpec = await loadVerifiedFrozenSpec(
        input.projectRoot,
        input.preferredSpecVersion,
        input.expectedSpecDigest,
      );
    } catch (err) {
      specError = err instanceof Error ? err.message : String(err);
    }
  }

  addItem({
    category: 'gate',
    code: loadedSpec ? 'spec_frozen_ok' : 'spec_not_frozen',
    label: '需求规格已冻结并合规',
    status: loadedSpec ? 'passed' : 'failed',
    plainSummary: loadedSpec
      ? `已核验冻结规格 ${loadedSpec.spec.specVersion}（模板：${loadedSpec.template.name}，许可证：${loadedSpec.template.license}）。`
      : specError || '未找到已冻结的正式需求规格文件。',
    plainSuggestion: loadedSpec
      ? null
      : '请先在六步需求向导中完成方案确认并冻结 spec.v1.0.json（或最新修订版）。',
    postLaunchAction: null,
  });

  const isDemo3 = input.demoInitialized && input.demoStage === 'demo_3_candidate';
  addItem({
    category: 'gate',
    code: isDemo3 ? 'demo3_stage_ok' : 'demo_stage_not_candidate',
    label: '站点处于 Demo 3 发布候选稿阶段',
    status: isDemo3 ? 'passed' : 'failed',
    plainSummary: isDemo3
      ? '当前站点已升级至「Demo 3：全功能发布候选稿」，具备正式发布资格。'
      : '当前站点尚未进入「Demo 3：全功能发布候选稿」（仍处于未初始化、Demo 1 视觉稿或 Demo 2 交互模拟稿）。',
    plainSuggestion: isDemo3
      ? null
      : '请先在站点工作台推进至 Demo 3 发布候选稿后再准备发布。',
    postLaunchAction: null,
  });

  const publishUnlocked = input.acceptance.publishUnlocked === true;
  addItem({
    category: 'gate',
    code: publishUnlocked ? 'dual_track_unlocked' : 'dual_track_locked',
    label: '双轨阶段验收全部通过',
    status: publishUnlocked ? 'passed' : 'failed',
    plainSummary: publishUnlocked
      ? '机器自动化检查与用户业务体验确认双轨均已通过，发布门禁已解锁。'
      : input.acceptance.lockReason ?? '双轨阶段验收尚未全部通过，发布门禁保持锁定。',
    plainSuggestion: publishUnlocked
      ? null
      : '请返回站点工作台完成机器自动验收并逐项确认 4 项业务体验清单。',
    postLaunchAction: null,
  });

  const liveHeadValid = Boolean(input.liveHeadSha && HEX40_SHA_RE.test(input.liveHeadSha));
  const checkedSha = input.acceptance.machineTrack.checkedCommitSha;
  const headMatches = liveHeadValid && checkedSha !== null && checkedSha === input.liveHeadSha;
  const workspaceReady = input.workspaceClean && headMatches;
  let workspaceReason = '项目工作区干净，当前代码版本与已通过机器验收的 Commit SHA 完全一致。';
  let workspaceSuggestion: string | null = null;
  if (!input.workspaceClean) {
    workspaceReason =
      '当前项目目录存在未保存入正式版本的临时文件改动，无法确保发布内容与已验收版本一致，已阻断发布。';
    workspaceSuggestion = '请先保存或清理工作区未提交改动，并重新运行双轨验收。';
  } else if (!liveHeadValid || !headMatches) {
    workspaceReason =
      '项目当前 Git 提交版本（HEAD）已偏离最近一次通过机器验收的版本，说明验收后代码发生过变化，已阻断发布。';
    workspaceSuggestion = '请重新运行「双轨阶段验收」核实最新代码后再发起发布。';
  }
  addItem({
    category: 'workspace',
    code: workspaceReady ? 'workspace_head_aligned' : !input.workspaceClean ? 'workspace_dirty' : 'head_drifted',
    label: '工作区干净且与验收版本一致',
    status: workspaceReady ? 'passed' : 'failed',
    plainSummary: workspaceReason,
    plainSuggestion: workspaceSuggestion,
    postLaunchAction: null,
  });

  let realRoot: string | null = null;
  try {
    realRoot = await fsp.realpath(input.projectRoot);
  } catch {
    realRoot = null;
  }

  // 隐私与联系方式检查
  const indexRead = realRoot
    ? await readSafeProjectTextIfExists(realRoot, 'index.html')
    : ({ status: 'unsafe', reason: '项目根目录不可访问' } as const);
  let privacyContactOk = false;
  let privacyContactSummary = '未找到可安全读取的首页文件 index.html。';
  let privacyContactSuggestion: string | null = '请先初始化或修复站点首页 index.html，并确保包含联系方式与隐私说明。';
  if (indexRead.status === 'ok') {
    const html = indexRead.content;
    const hasPrivacy = /class=["'][^"']*privacy-note[^"']*["']|隐私|privacy/i.test(html);
    const hasContact =
      /id=["']contact-section["']|联系|咨询|contact|mailto:|tel:/i.test(html);
    if (hasPrivacy && hasContact) {
      privacyContactOk = true;
      privacyContactSummary = '首页已包含清晰的隐私数据说明与访客联系方式/咨询入口。';
      privacyContactSuggestion = null;
    } else if (!hasPrivacy && !hasContact) {
      privacyContactSummary = '首页缺少隐私说明与联系方式说明，发布前需补全以保障访客知情权。';
      privacyContactSuggestion = '请在首页补充联系渠道说明与简明的访客数据隐私声明。';
    } else if (!hasPrivacy) {
      privacyContactSummary = '首页缺少访客隐私与数据用途说明。';
      privacyContactSuggestion = '请在首页底部或联系区补充简明的隐私说明文字。';
    } else {
      privacyContactSummary = '首页缺少明确的联系方式或联系说明区块。';
      privacyContactSuggestion = '请在首页补充有效的联系渠道说明或留言区块。';
    }
  } else if (indexRead.status === 'unsafe') {
    privacyContactSummary = indexRead.reason;
  }
  addItem({
    category: 'privacy_contact',
    code: privacyContactOk ? 'privacy_contact_ok' : 'privacy_contact_missing',
    label: '隐私说明与联系方式完备性',
    status: privacyContactOk ? 'passed' : 'failed',
    plainSummary: privacyContactSummary,
    plainSuggestion: privacyContactSuggestion,
    postLaunchAction: null,
  });

  // 静态 404.html 兜底页核验
  const page404Read = realRoot
    ? await readSafeProjectTextIfExists(realRoot, '404.html')
    : ({ status: 'missing' } as const);
  let hasExisting404Page = false;
  let willAutoGenerate404Page = false;
  let page404Ok = false;
  let page404Summary = '';
  let page404Suggestion: string | null = null;
  if (page404Read.status === 'missing') {
    willAutoGenerate404Page = true;
    page404Ok = true;
    page404Summary =
      '项目尚未自定义 404.html，构建发布包时将基于当前站点主题确定性自动生成零外链的离线 404.html 兜底页。';
  } else if (page404Read.status === 'unsafe') {
    page404Ok = false;
    page404Summary = `现有 404.html 未通过安全读取校验：${page404Read.reason}`;
    page404Suggestion = '请移除异常符号链接/硬链接文件或恢复普通文本格式的 404.html。';
  } else {
    hasExisting404Page = true;
    const a11y404 = inspectHtmlAccessibility(page404Read.content, '404.html');
    const secrets404 = scanContentForSecrets(page404Read.content, '404.html');
    const hasExtRef = EXTERNAL_ASSET_REF_RE.test(page404Read.content);
    if (secrets404.length > 0) {
      page404Ok = false;
      page404Summary = '现有 404.html 中检测到疑似明文密钥或敏感凭证，已阻断发布。';
      page404Suggestion = '请立即删除 404.html 中的任何明文密钥。';
    } else if (hasExtRef) {
      page404Ok = false;
      page404Summary = '现有 404.html 引用了外部网络脚本或资源链接，不符合零外链静态兜底规范。';
      page404Suggestion = '请移除 404.html 中的外链脚本/样式/图片引用，仅引用站内相对样式。';
    } else if (a11y404.length > 0) {
      page404Ok = false;
      page404Summary = '现有 404.html 缺少基础无障碍标记（如 <html lang="zh-CN"> 或图片 alt 说明）。';
      page404Suggestion = '请为 404.html 补齐 lang 属性与基础无障碍标记。';
    } else {
      page404Ok = true;
      page404Summary = '已核验现有静态 404.html 兜底页：零外链、无密钥泄露且基础无障碍达标。';
    }
  }
  addItem({
    category: 'not_found_page',
    code: page404Ok ? (hasExisting404Page ? '404_page_verified' : '404_page_autogen_ready') : '404_page_invalid',
    label: '静态 404.html 兜底页完备性',
    status: page404Ok ? 'passed' : 'failed',
    plainSummary: page404Summary,
    plainSuggestion: page404Suggestion,
    postLaunchAction: null,
  });

  // 表单数据去向配置与上线后真实邮箱实测诚实核验项
  const contactFormEnabled = loadedSpec
    ? loadedSpec.spec.chapters.ch4_coreUserJourney.contactFormEnabled
    : input.acceptance.userTrack.contactFormEnabled;
  const contactFormDelivery = loadedSpec
    ? loadedSpec.spec.chapters.ch4_coreUserJourney.contactFormDelivery.trim()
    : '';
  let contactFormOk = true;
  let contactFormSummary = '本站为纯静态展示型站点，未启用在线留言表单数据收集。';
  let contactFormSuggestion: string | null = null;
  let postLaunchEmailCheckRequired = false;
  let postLaunchEmailCheckNote: string | null = null;
  let contactFormEndpoint: string | null = null;
  if (contactFormEnabled) {
    contactFormEndpoint = extractValidContactFormEndpoint(contactFormDelivery);
    if (!contactFormDelivery || PLACEHOLDER_DELIVERY_RE.test(contactFormDelivery)) {
      contactFormOk = false;
      contactFormSummary = '站点已启用留言表单，但尚未填写明确的数据接收去向（如 Formspree / Cloudflare Worker HTTPS 投递接口）。';
      contactFormSuggestion = '请在需求方案第 2 步中填写完整的 HTTPS 表单投递地址并重新冻结规格与验收。';
    } else if (!contactFormEndpoint) {
      contactFormOk = false;
      contactFormSummary = '站点已启用留言表单，但仅填写了文字或邮箱说明，缺少真实可用的 HTTPS 表单投递接口地址，无法在纯静态网站中实际发送留言。';
      contactFormSuggestion = '请在需求方案第 2 步的「留言接收方式」中填入完整的 HTTPS 表单接收接口（例如 Formspree 表单提交地址），重新冻结规格并重新通过双轨验收后再发布。';
    } else {
      contactFormOk = true;
      postLaunchEmailCheckRequired = true;
      postLaunchEmailCheckNote = POST_LAUNCH_EMAIL_VERIFICATION_NOTE;
      contactFormSummary = `表单真实投递地址已配置为「${contactFormEndpoint}」（说明：${contactFormDelivery}）。正式打包会自动注入真实投递请求；注意本地预检无法替你验证外网收信，上线后须真实提交一次测试留言确认收件箱收到邮件。`;
    }
  }
  addItem({
    category: 'contact_form',
    code: contactFormOk
      ? contactFormEnabled
        ? 'contact_form_configured_manual_check'
        : 'contact_form_not_enabled'
      : !contactFormDelivery || PLACEHOLDER_DELIVERY_RE.test(contactFormDelivery)
        ? 'contact_form_delivery_missing'
        : 'contact_form_endpoint_missing',
    label: '留言表单数据去向与上线收信核验',
    status: contactFormOk ? 'passed' : 'failed',
    plainSummary: contactFormSummary,
    plainSuggestion: contactFormSuggestion,
    postLaunchAction: postLaunchEmailCheckNote,
  });

  // LICENSE 署名完整性检查
  const licenseRead = realRoot
    ? await readSafeProjectTextIfExists(realRoot, 'LICENSE')
    : ({ status: 'missing' } as const);
  let licenseOk = false;
  let licenseSummary = '项目根目录缺少开源模板许可证文件 LICENSE，无法证明模板署名合规。';
  let licenseSuggestion: string | null = '请补齐包含 MIT 或 Apache-2.0 协议与原作者版权署名的 LICENSE 文件。';
  if (licenseRead.status === 'ok') {
    const lic = licenseRead.content;
    const hasSpdxText = /MIT License|Apache License[\s\S]*Version 2\.0/i.test(lic);
    const hasAttribution = /Copyright|Original Author/i.test(lic);
    const expectedNotice = loadedSpec?.template.copyrightNotice;
    const matchesTemplate = !expectedNotice || lic.includes(expectedNotice);
    if (hasSpdxText && hasAttribution && matchesTemplate) {
      licenseOk = true;
      licenseSummary = `已核验根目录 LICENSE 文件（${loadedSpec?.template.license ?? 'MIT / Apache-2.0'}）及原作者版权署名完整。`;
      licenseSuggestion = null;
    } else {
      licenseSummary = '根目录 LICENSE 文件缺少完整的 MIT / Apache-2.0 协议文本或原模板版权署名。';
      licenseSuggestion = '请恢复完整的开源模板 LICENSE 文件并保留原作者版权声明。';
    }
  } else if (licenseRead.status === 'unsafe') {
    licenseSummary = licenseRead.reason;
  }
  addItem({
    category: 'license',
    code: licenseOk ? 'license_verified' : 'license_invalid',
    label: 'MIT / Apache-2.0 LICENSE 署名完整性',
    status: licenseOk ? 'passed' : 'failed',
    plainSummary: licenseSummary,
    plainSuggestion: licenseSuggestion,
    postLaunchAction: null,
  });

  // 复用 runStaticSiteInspection（含 scanContentForSecrets 与基础无障碍检查）
  // 在 Git 仓库中限定仅扫描已跟踪及非忽略变更文件，与发布打包边界保持一致，避免 .gitignore 私有草稿误触发或干扰预检
  let allowedInspectPaths: Set<string> | undefined;
  if (realRoot && (await G.isRepo(realRoot).catch(() => false))) {
    const [tracked, dirty] = await Promise.all([
      G.listTrackedPathsAtCommit(realRoot, liveHeadValid && input.liveHeadSha ? input.liveHeadSha : 'HEAD').catch(() => null),
      G.dirtyFiles(realRoot).catch(() => []),
    ]);
    if (tracked !== null) {
      allowedInspectPaths = new Set([...tracked, ...dirty]);
    }
  }
  let staticResult;
  try {
    staticResult = await runStaticSiteInspection(
      input.projectRoot,
      allowedInspectPaths ? { allowedRelPaths: allowedInspectPaths } : {},
    );
  } catch {
    staticResult = {
      htmlFileCount: 0,
      scannedFileCount: 0,
      a11yIssues: [{ code: 'missing_html_lang' as const, file: 'index.html' }],
      secretFindings: [{ code: 'scan_limit_exceeded', file: '站点目录' }],
    };
  }

  const securityOk = staticResult.secretFindings.length === 0;
  addItem({
    category: 'security',
    code: securityOk ? 'secrets_clean' : staticResult.secretFindings[0]!.code,
    label: '零明文密钥与敏感凭证扫描',
    status: securityOk ? 'passed' : 'failed',
    plainSummary: securityOk
      ? `已扫描 ${staticResult.scannedFileCount} 个站点文件，未发现硬编码 API Key、私钥或访问令牌。`
      : `在站点文件（${staticResult.secretFindings[0]!.file}）中检测到疑似硬编码密钥或扫描越限，已强制阻断发布。`,
    plainSuggestion: securityOk
      ? null
      : '请立即删除网页产物中的全部明文凭证，所有 API Key 仅能保存在系统加密钥匙串中。',
    postLaunchAction: null,
  });

  const a11yOk = staticResult.htmlFileCount > 0 && staticResult.a11yIssues.length === 0;
  addItem({
    category: 'a11y',
    code: a11yOk
      ? 'a11y_baseline_ok'
      : staticResult.htmlFileCount === 0
        ? 'missing_html_file'
        : staticResult.a11yIssues[0]!.code,
    label: '基础无障碍基线检查',
    status: a11yOk ? 'passed' : 'failed',
    plainSummary: a11yOk
      ? `已检查 ${staticResult.htmlFileCount} 个 HTML 页面，语言标记、图片 alt 说明与表单标签全部达标。`
      : staticResult.htmlFileCount === 0
        ? '站点目录中未找到有效的 HTML 页面。'
        : `在 ${staticResult.a11yIssues[0]!.file} 中发现基础无障碍缺项（${staticResult.a11yIssues[0]!.code}），发布已拦截。`,
    plainSuggestion: a11yOk
      ? null
      : '请补齐页面 <html lang>、图片 alt 说明与表单输入框关联 label 后重新核验。',
    postLaunchAction: null,
  });

  const blockingReasons = items
    .filter((i) => i.status === 'failed')
    .map((i) => i.plainSummary);
  const status: PreflightStatus = blockingReasons.length === 0 ? 'ready' : 'blocked';

  return PreflightReportSchema.parse({
    status,
    checkedAt,
    checkedCommitSha: liveHeadValid ? input.liveHeadSha : null,
    workspaceClean: input.workspaceClean,
    specVersion: loadedSpec?.spec.specVersion ?? null,
    demoStage: input.demoStage,
    publishUnlocked,
    hasExisting404Page,
    willAutoGenerate404Page,
    contactFormEnabled,
    contactFormDelivery,
    postLaunchEmailCheckRequired,
    postLaunchEmailCheckNote,
    items,
    blockingReasons,
  });
}

// ───────────────────────── IPC 输入严格校验器（集中声明 Zod） ─────────────────────────

const SaveCloudflareConfigInputSchema = z
  .object({
    accountId: z.string().min(1).max(64),
    projectName: z.string().min(1).max(64),
    token: z.string().max(512).optional(),
    verify: z.boolean().optional(),
  })
  .strict();

export interface PublishCloudflareConfigInput {
  accountId: string;
  projectName: string;
  token?: string;
  verify?: boolean;
}

export function validatePublishCloudflareConfigInput(raw: unknown): PublishCloudflareConfigInput {
  const parsed = SaveCloudflareConfigInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('Cloudflare Pages 配置参数无效，请检查 Account ID、项目名与 Token。');
  }
  const accountId = parsed.data.accountId.trim().toLowerCase();
  if (!CLOUDFLARE_ACCOUNT_ID_RE.test(accountId)) {
    throw new Error('Cloudflare Account ID 格式无效：必须为 32 位小写十六进制字符。');
  }
  const projectName = parsed.data.projectName.trim().toLowerCase();
  if (!CLOUDFLARE_PROJECT_NAME_RE.test(projectName)) {
    throw new Error('Cloudflare Pages 项目名格式无效：仅允许小写字母、数字与连字符（1–63 位，首尾不能为连字符）。');
  }
  const token = parsed.data.token !== undefined ? parsed.data.token.trim() : undefined;
  if (token !== undefined && token.length > 0) {
    if (/[\s\r\n\0]/.test(token)) {
      throw new Error('Cloudflare API Token 不能包含空白字符或换行符。');
    }
    if (token.length < 16) {
      throw new Error('Cloudflare API Token 长度过短（至少 16 位），请检查是否复制完整。');
    }
  }
  return {
    accountId,
    projectName,
    ...(token !== undefined && token.length > 0 ? { token } : {}),
    ...(parsed.data.verify !== undefined ? { verify: parsed.data.verify } : {}),
  };
}

const SaveDomainInputSchema = z
  .object({
    customDomain: z.string().max(255).nullable(),
    projectName: z.string().max(64).nullable().optional(),
  })
  .strict();

export interface PublishDomainInput {
  customDomain: string | null;
  projectName?: string | null;
}

export function validatePublishDomainInput(raw: unknown): PublishDomainInput {
  const parsed = SaveDomainInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('域名绑定参数格式无效。');
  }
  const projectNameRaw = parsed.data.projectName;
  let projectName: string | null | undefined;
  if (projectNameRaw !== undefined) {
    if (projectNameRaw === null || projectNameRaw.trim() === '') {
      projectName = null;
    } else {
      const normalized = projectNameRaw.trim().toLowerCase();
      if (!CLOUDFLARE_PROJECT_NAME_RE.test(normalized)) {
        throw new Error('Cloudflare Pages 项目名格式无效。');
      }
      projectName = normalized;
    }
  }
  return {
    customDomain: parsed.data.customDomain === null ? null : parsed.data.customDomain.trim(),
    ...(projectName !== undefined ? { projectName } : {}),
  };
}

const ProbeDnsInputSchema = z
  .object({
    customDomain: z.string().max(255).optional(),
    projectName: z.string().max(64).optional(),
    checkHttps: z.boolean().optional(),
  })
  .strict();

export interface PublishDnsProbeInput {
  customDomain?: string;
  projectName?: string;
  checkHttps?: boolean;
}

export function validatePublishDnsProbeInput(raw: unknown): PublishDnsProbeInput {
  if (raw === undefined || raw === null) return {};
  const parsed = ProbeDnsInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('DNS 探测参数格式无效。');
  }
  const out: PublishDnsProbeInput = {};
  if (parsed.data.customDomain !== undefined && parsed.data.customDomain.trim()) {
    out.customDomain = parsed.data.customDomain.trim();
  }
  if (parsed.data.projectName !== undefined && parsed.data.projectName.trim()) {
    const p = parsed.data.projectName.trim().toLowerCase();
    if (!CLOUDFLARE_PROJECT_NAME_RE.test(p)) {
      throw new Error('Cloudflare Pages 项目名格式无效。');
    }
    out.projectName = p;
  }
  if (parsed.data.checkHttps !== undefined) {
    out.checkHttps = parsed.data.checkHttps;
  }
  return out;
}

const DeployCloudflareInputSchema = z
  .object({
    confirmDeploy: z.boolean(),
    projectName: z.string().max(64).optional(),
    expectedProjectName: z.string().max(64).optional(),
    expectedAccountId: z.string().regex(CLOUDFLARE_ACCOUNT_ID_RE).optional(),
    expectedCommitSha: z.string().regex(HEX40_SHA_RE).optional(),
  })
  .strict();

export interface PublishDeployInput {
  confirmDeploy: boolean;
  expectedAccountId?: string;
  expectedCommitSha?: string;
  projectName?: string;
  expectedProjectName?: string;
}

export function validatePublishDeployInput(raw: unknown): PublishDeployInput {
  const parsed = DeployCloudflareInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('发布部署参数无效：必须显式提供 confirmDeploy 二次确认标记。');
  }
  if (parsed.data.confirmDeploy !== true) {
    throw new Error('未完成用户显式二次确认（confirmDeploy !== true），已阻断外网发布。');
  }
  let projectName: string | undefined;
  if (parsed.data.projectName !== undefined && parsed.data.projectName.trim()) {
    const p = parsed.data.projectName.trim().toLowerCase();
    if (!CLOUDFLARE_PROJECT_NAME_RE.test(p)) {
      throw new Error('Cloudflare Pages 项目名格式无效。');
    }
    projectName = p;
  }
  let expectedProjectName: string | undefined;
  if (parsed.data.expectedProjectName !== undefined && parsed.data.expectedProjectName.trim()) {
    const ep = parsed.data.expectedProjectName.trim().toLowerCase();
    if (!CLOUDFLARE_PROJECT_NAME_RE.test(ep)) {
      throw new Error('预期部署目标项目名格式无效。');
    }
    expectedProjectName = ep;
  }
  return {
    confirmDeploy: true,
    expectedAccountId: parsed.data.expectedAccountId,
    expectedCommitSha: parsed.data.expectedCommitSha,
    ...(projectName ? { projectName } : {}),
    ...(expectedProjectName ? { expectedProjectName } : {}),
  };
}

const RollbackReleaseInputSchema = z
  .object({
    kind: z.enum(['code_tag', 'edge_deployment']),
    releaseTag: z.string().max(64).optional(),
    deploymentId: z.string().max(128).optional(),
    confirmRollback: z.boolean(),
    expectedCurrentHeadSha: z.string().regex(HEX40_SHA_RE).optional(),
  })
  .strict();

export interface PublishRollbackInput {
  expectedCurrentHeadSha?: string;
  kind: 'code_tag' | 'edge_deployment';
  releaseTag?: string;
  deploymentId?: string;
  confirmRollback: boolean;
}

export function validatePublishRollbackInput(raw: unknown): PublishRollbackInput {
  const parsed = RollbackReleaseInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('回退请求参数无效。');
  }
  if (parsed.data.confirmRollback !== true) {
    throw new Error('未完成回退操作二次确认（confirmRollback !== true），已取消回退。');
  }
  if (parsed.data.kind === 'code_tag') {
    const tag = parsed.data.releaseTag?.trim() ?? '';
    if (!RELEASE_TAG_RE.test(tag)) {
      throw new Error('无效的发布 Tag 名称：仅支持 release-v* 格式的历史发布保存点。');
    }
    return { kind: 'code_tag', releaseTag: tag, confirmRollback: true, expectedCurrentHeadSha: parsed.data.expectedCurrentHeadSha };
  }
  const depId = parsed.data.deploymentId?.trim() ?? '';
  if (!CLOUDFLARE_DEPLOYMENT_ID_RE.test(depId)) {
    throw new Error('无效的 Cloudflare Pages 部署编号格式。');
  }
  return { kind: 'edge_deployment', deploymentId: depId, confirmRollback: true };
}
