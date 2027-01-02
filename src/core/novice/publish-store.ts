import { SerialGate } from '../proc/serial-gate.js';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  containsDotGit,
  isInsideRoot,
  resolveRealOrNearestParent,
} from '../executor/path-guard.js';
import * as G from '../git/git.js';
import { withProjectWriteLock } from '../git/project-lock.js';
import {
  RecordStore,
  StateConflictError,
  type CollectionDef,
  type Stored,
} from '../persistence/index.js';
import {
  WorktreeSecurityError,
  writeWorktreeBinaryFile,
} from '../persistence/worktree-fs.js';
import {
  CloudflareDeploymentPendingError,
  CloudflarePagesClient,
  type CloudflareConfigView,
  type CloudflareDeployResult,
  type CloudflarePagesConfigStore,
} from './cloudflare-pages.js';
import type { NoviceDemoStateView, RequirementFreezeSnapshot } from './demo-store.js';
import { computeApprovedPublicManifest, type SiteContentRecord } from './content-schema.js';
import {
  buildDnsRecordGuide,
  probeDomainDns,
  validateCustomDomain,
  type DnsResolverLike,
} from './dns-probe.js';
import {
  COMPLIANCE_ROUTING_GUIDE,
  REVERT_TAXONOMY,
  computeNextReleaseTag,
  createInitialNovicePublishRecord,
  createPublishReleaseId,
  extractValidContactFormEndpoint,
  NovicePublishRecordSchema,
  runPublishPreflight,
  validatePublishDeployInput,
  validatePublishDnsProbeInput,
  validatePublishDomainInput,
  validatePublishRollbackInput,
  type ComplianceRoutingGuide,
  type DnsProbeSnapshot,
  type DnsRecordGuide,
  type NovicePublishRecord,
  type PreflightReport,
  type PublishReleaseRecord,
  type RevertTaxonomyEntry,
} from './publish-state.js';
import type { DemoStage } from './demo-state.js';
import { assembleProductionSiteBundle, buildDeterministicZip } from './static-zip.js';

export const NOVICE_PUBLISH_COLLECTION: CollectionDef<NovicePublishRecord> = {
  name: 'novice-publish',
  schemaVersion: 1,
  schema: NovicePublishRecordSchema,
};

export const DEFAULT_NOVICE_PUBLISH_RECORD_ID = 'site-publish';
const PUBLISH_STORE_RUN_ID = 'novice-publish';

export class PublishForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PublishForbiddenError';
  }
}

export interface NovicePublishStateView {
  demoInitialized: boolean;
  specSyncRequired?: boolean;
  demoStage: DemoStage | null;
  publishUnlocked: boolean;
  customDomain: string | null;
  cloudflareProjectName: string | null;
  latestDeploymentId: string | null;
  latestDeploymentDomain: string | null;
  releaseTags: string[];
  releases: PublishReleaseRecord[];
  lastPreflight: PreflightReport | null;
  lastDnsProbe: DnsProbeSnapshot | null;
  dnsRecordsGuide: DnsRecordGuide[];
  cloudflareConfig: CloudflareConfigView;
  complianceGuide: ComplianceRoutingGuide;
  revertTaxonomy: readonly RevertTaxonomyEntry[];
  revision: number;
}

export interface PublishPreflightResult {
  state: NovicePublishStateView;
  preflight: PreflightReport;
}

export interface PublishDomainResult {
  state: NovicePublishStateView;
  recordsGuide: DnsRecordGuide[];
}

export interface PublishDnsProbeResult {
  state: NovicePublishStateView;
  probe: DnsProbeSnapshot;
}

export interface ExportedZipMetadata {
  /** 仅含导出压缩包文件名（不含任何宿主绝对路径） */
  archiveName: string;
  byteSize: number;
  sha256: string;
  entryCount: number;
  generated404Page: boolean;
}

export interface PublishExportStaticZipResult {
  cancelled: boolean;
  state: NovicePublishStateView;
  release: PublishReleaseRecord | null;
  archive: ExportedZipMetadata | null;
}

export interface PublishDeployCloudflareResult {
  state: NovicePublishStateView;
  release: PublishReleaseRecord;
}

export type PublishRollbackResult =
  | {
      kind: 'code_tag';
      releaseTag: string;
      targetCommitSha: string;
      newHeadCommitSha: string;
      state: NovicePublishStateView;
    }
  | {
      kind: 'edge_deployment';
      deploymentId: string;
      deploymentDomain: string;
      state: NovicePublishStateView;
    };

export interface PublishStoreOptions {
  projectRoot: string;
  /** 复用同一项目 RecordStore 锁（`.studio/records/novice-publish/`） */
  getRecordStore: () => Promise<RecordStore>;
  /** 复用现有 DemoStore 读取最新对账后的 Demo 阶段与双轨验收状态 */
  getDemoState: () => Promise<NoviceDemoStateView>;
  /** 代码版本回退后通知 DemoStore 立即对账并重置机器验收 */
  reconcileDemoAfterCodeRollback: () => Promise<NoviceDemoStateView>;
  /** 读取六步需求向导当前冻结状态与最新批准版本号 */
  resolveRequirementFreezeState?: () => Promise<RequirementFreezeSnapshot>;
  /** V3 A4：读取结构化经营内容记录以生成准许公开资源清单并检查未同步修改与必填联系说明 */
  peekSiteContent?: () => Promise<SiteContentRecord | null>;
  /** 检查项目是否存在施工中任务或 manualReview 异常锁定 */
  checkProjectBlockingReason?: () => Promise<string | null>;
  /** 外发网络探测/部署/回滚前必须通过 DisclosureStore.requireAccepted() 校验 */
  requireDisclosureAccepted?: () => Promise<void>;
  /** 主进程系统保存对话框（零路径参数入口），由调用方选定 `.zip` 保存目标 */
  pickZipSaveDestination?: (suggestedArchiveName: string) => Promise<string | null>;
  /** 应用级 Cloudflare Pages 加密凭证存储（userData） */
  cloudflareConfigStore?: CloudflarePagesConfigStore;
  /** 可注入官方 API 客户端（单测离线确定性覆盖） */
  cloudflareClient?: CloudflarePagesClient;
  /** 可注入 DNS 解析器（单测离线确定性覆盖） */
  dnsResolver?: DnsResolverLike;
  /** 可注入 fetch（单测离线确定性覆盖） */
  fetchFn?: typeof fetch;
  recordId?: string;
}

const EMPTY_CF_CONFIG: CloudflareConfigView = Object.freeze({
  configured: false,
  available: false,
  hasToken: false,
  tokenLast4: null,
  accountId: '',
  projectName: '',
  verifiedAt: null,
  unavailableReason: '尚未配置 Cloudflare Pages 凭证存储。',
});

function sanitizeArchiveBase(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return cleaned || 'novice-site';
}

function containsStudioSegment(targetPath: string): boolean {
  const parts = path.resolve(targetPath).split(path.sep);
  return parts.some((p) => p.normalize('NFC').toLowerCase() === '.studio');
}

/**
 * 新手建站受控发布流水线编排存储（N4A）：
 * - 持久化于 `.studio/records/novice-publish/`，复用同一项目 `RecordStore` 锁与 CAS 事件日志；
 * - 生产发布与本地保存严格正交，绝不因双轨验收通过而自动触发外网部署；
 * - 外网探测、部署与托管回滚强制通过 `DisclosureStore.requireAccepted()`，部署与回滚强制显式二次确认；
 * - 每次正式发布自动在干净 HEAD 创建唯一递增 `release-v1.0-N` Git Tag，支持 `code_tag` 与 `edge_deployment` 回退。
 */
export class PublishStore {
  private readonly projectRoot: string;
  private readonly getRecordStore: () => Promise<RecordStore>;
  private readonly getDemoState: () => Promise<NoviceDemoStateView>;
  private readonly reconcileDemoAfterCodeRollback: () => Promise<NoviceDemoStateView>;
  private readonly resolveRequirementFreezeState:
    | (() => Promise<RequirementFreezeSnapshot>)
    | undefined;
  private readonly peekSiteContent: (() => Promise<SiteContentRecord | null>) | undefined;
  private readonly checkProjectBlockingReason: (() => Promise<string | null>) | undefined;
  private readonly requireDisclosureAccepted: (() => Promise<void>) | undefined;
  private readonly pickZipSaveDestination:
    | ((suggestedArchiveName: string) => Promise<string | null>)
    | undefined;
  private readonly cloudflareConfigStore: CloudflarePagesConfigStore | undefined;
  private readonly cloudflareClient: CloudflarePagesClient;
  private readonly dnsResolver: DnsResolverLike | undefined;
  private readonly fetchFn: typeof fetch | undefined;
  private readonly recordId: string;
  private readonly gate = new SerialGate();

  constructor(opts: PublishStoreOptions) {
    this.projectRoot = opts.projectRoot;
    this.getRecordStore = opts.getRecordStore;
    this.getDemoState = opts.getDemoState;
    this.reconcileDemoAfterCodeRollback = opts.reconcileDemoAfterCodeRollback;
    this.resolveRequirementFreezeState = opts.resolveRequirementFreezeState;
    this.peekSiteContent = opts.peekSiteContent;
    this.checkProjectBlockingReason = opts.checkProjectBlockingReason;
    this.requireDisclosureAccepted = opts.requireDisclosureAccepted;
    this.pickZipSaveDestination = opts.pickZipSaveDestination;
    this.cloudflareConfigStore = opts.cloudflareConfigStore;
    this.cloudflareClient =
      opts.cloudflareClient ??
      new CloudflarePagesClient({ ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}) });
    this.dnsResolver = opts.dnsResolver;
    this.fetchFn = opts.fetchFn;
    this.recordId = opts.recordId ?? DEFAULT_NOVICE_PUBLISH_RECORD_ID;
  }

  /** 是否存在正在进行中的发布导出、云端部署、DNS 探测或发布回滚操作（用于阻断中途关闭项目）。 */
  hasActiveOperations(): boolean {
    return this.gate.hasActive();
  }

  /** 单一规范解析当前项目的目标 Cloudflare Pages 项目名，保证确认展示、DNS 指引与实际上传目标完全一致。 */
  private resolveEffectiveProjectName(
    rec: NovicePublishRecord,
    cfConfig: CloudflareConfigView,
    requestedOverride?: string | null,
  ): string | null {
    const override = requestedOverride?.trim().toLowerCase() || null;
    if (override) return override;
    if (rec.cloudflareProjectName) return rec.cloudflareProjectName.toLowerCase();
    if (cfConfig.projectName) return cfConfig.projectName.toLowerCase();
    return null;
  }

  private async assertProjectReadyForWrite(): Promise<void> {
    if (!this.checkProjectBlockingReason) return;
    const reason = await this.checkProjectBlockingReason();
    if (reason) throw new PublishForbiddenError(reason);
  }

  private async assertDisclosureAccepted(): Promise<void> {
    if (!this.requireDisclosureAccepted) {
      throw new PublishForbiddenError('未配置外发告知门禁，已拒绝执行外部网络发布操作。');
    }
    await this.requireDisclosureAccepted();
  }

  private async queryFreezeSnapshot(): Promise<RequirementFreezeSnapshot> {
    if (!this.resolveRequirementFreezeState) {
      return { reopenedDraft: false, approvedVersion: null };
    }
    return this.resolveRequirementFreezeState();
  }

  private async loadOrCreateLocked(
    now: Date,
  ): Promise<{ store: RecordStore; stored: Stored<NovicePublishRecord> }> {
    const store = await this.getRecordStore();
    const repo = store.repo(NOVICE_PUBLISH_COLLECTION);
    const existing = await repo.get(this.recordId);
    if (existing) return { store, stored: existing };

    const initial = createInitialNovicePublishRecord(now);
    const committed = await repo.commit(
      this.recordId,
      {
        runId: PUBLISH_STORE_RUN_ID,
        attemptId: RecordStore.newAttemptId(),
        expectedRevision: 0,
        note: 'novice_publish_init',
      },
      initial,
    );
    if (committed.ok) {
      return {
        store,
        stored: { id: this.recordId, value: committed.value, revision: committed.revision },
      };
    }
    if (committed.reason === 'conflict') {
      const raced = await repo.get(this.recordId);
      if (raced) return { store, stored: raced };
      throw new StateConflictError(
        NOVICE_PUBLISH_COLLECTION.name,
        this.recordId,
        committed.expected,
        committed.actual,
      );
    }
    throw new Error('初始化新手发布状态记录失败：记录运行身份已过期。');
  }

  private async commitRecordLocked(
    store: RecordStore,
    expectedRevision: number,
    nextRecord: NovicePublishRecord,
    note: string,
  ): Promise<Stored<NovicePublishRecord>> {
    const validated = NovicePublishRecordSchema.parse(nextRecord);
    const repo = store.repo(NOVICE_PUBLISH_COLLECTION);
    const outcome = await repo.commit(
      this.recordId,
      {
        runId: PUBLISH_STORE_RUN_ID,
        attemptId: RecordStore.newAttemptId(),
        expectedRevision,
        note,
      },
      validated,
    );
    if (!outcome.ok) {
      if (outcome.reason === 'conflict') {
        throw new StateConflictError(
          NOVICE_PUBLISH_COLLECTION.name,
          this.recordId,
          outcome.expected,
          outcome.actual,
        );
      }
      throw new Error('更新新手发布状态记录失败：记录运行身份已过期。');
    }
    return {
      id: this.recordId,
      value: outcome.value,
      revision: outcome.revision,
    };
  }

  private async toStateView(
    stored: Stored<NovicePublishRecord>,
    demoStateArg?: NoviceDemoStateView,
  ): Promise<NovicePublishStateView> {
    const rec = stored.value;
    const [demoState, releaseTags, cloudflareConfig] = await Promise.all([
      demoStateArg ? Promise.resolve(demoStateArg) : this.getDemoState(),
      G.listReleaseTags(this.projectRoot),
      this.cloudflareConfigStore
        ? this.cloudflareConfigStore.getView()
        : Promise.resolve({ ...EMPTY_CF_CONFIG }),
    ]);

    const effectiveProjectName = this.resolveEffectiveProjectName(rec, cloudflareConfig);
    let dnsRecordsGuide: DnsRecordGuide[] = [];
    if (rec.customDomain && effectiveProjectName) {
      try {
        dnsRecordsGuide = buildDnsRecordGuide(rec.customDomain, effectiveProjectName);
      } catch {
        dnsRecordsGuide = [];
      }
    }

    const staleOrUnsynced = Boolean(demoState.specSyncRequired || demoState.contentSyncRequired);
    const preflightStillMatchesHead =
      !staleOrUnsynced &&
      rec.lastPreflight !== null &&
      rec.lastPreflight.checkedCommitSha !== null &&
      rec.lastPreflight.checkedCommitSha === demoState.currentCommitSha;

    return {
      demoInitialized: demoState.initialized,
      specSyncRequired: staleOrUnsynced,
      demoStage: demoState.currentStage,
      publishUnlocked: !staleOrUnsynced && demoState.acceptance.publishUnlocked,
      customDomain: rec.customDomain,
      cloudflareProjectName: effectiveProjectName,
      latestDeploymentId: rec.latestDeploymentId,
      latestDeploymentDomain: rec.latestDeploymentDomain,
      releaseTags,
      releases: rec.releases.map((r) => ({ ...r })),
      lastPreflight: preflightStillMatchesHead && rec.lastPreflight ? structuredClone(rec.lastPreflight) : null,
      lastDnsProbe: effectiveProjectName && rec.lastDnsProbe?.expectedTarget === `${effectiveProjectName}.pages.dev`
        ? structuredClone(rec.lastDnsProbe) : null,
      dnsRecordsGuide,
      cloudflareConfig,
      complianceGuide: COMPLIANCE_ROUTING_GUIDE,
      revertTaxonomy: REVERT_TAXONOMY,
      revision: stored.revision,
    };
  }

  private async evaluatePreflightLocked(now: Date): Promise<{
    demoState: NoviceDemoStateView;
    siteContent: SiteContentRecord | null;
    liveHeadSha: string | null;
    workspaceClean: boolean;
    preflight: PreflightReport;
  }> {
    const [demoState, freezeSnap, siteContent, liveHeadSha, workspaceClean] = await Promise.all([
      this.getDemoState(),
      this.queryFreezeSnapshot(),
      this.peekSiteContent ? this.peekSiteContent().catch(() => null) : Promise.resolve(null),
      G.headSha(this.projectRoot).catch(() => null),
      G.isClean(this.projectRoot).catch(() => false),
    ]);

    const basePreflight = await runPublishPreflight({
      projectRoot: this.projectRoot,
      liveHeadSha,
      workspaceClean,
      demoInitialized: demoState.initialized,
      specSyncRequired: Boolean(demoState.specSyncRequired),
      demoStage: demoState.currentStage,
      acceptance: demoState.acceptance,
      preferredSpecVersion: freezeSnap.approvedVersion ?? demoState.specVersion,
      expectedSpecDigest: {
        expectedSpecJsonSha256: freezeSnap.expectedSpecJsonSha256 ?? null,
        expectedSpecMdSha256: freezeSnap.expectedSpecMdSha256 ?? null,
        expectedTemplateId: freezeSnap.expectedTemplateId ?? null,
      },
      reopenedRequirementDraft: freezeSnap.reopenedDraft,
      now,
    });

    const extraBlockingReasons: string[] = [];
    if (demoState.contentSyncRequired) {
      extraBlockingReasons.push(
        '经营内容或图片在验收后已发生修改，旧验收与发布预检已自动失效；请先回到「看效果」刷新预览并重新完成验收。',
      );
    }
    if (
      siteContent?.enabled &&
      siteContent.brief.showPublicContactSection &&
      !siteContent.brief.publicContactNotice.trim() &&
      !demoState.contactFormEnabled
    ) {
      extraBlockingReasons.push(
        '你开启了公开联系说明区块，但尚未填写已核实的联系方式说明；请补充真实联系说明或关闭公开联系区（系统不会代为编造联系方式）。',
      );
    }
    if (
      siteContent?.enabled &&
      siteContent.assets.some((a) => a.hotspots.some((h) => h.needsReviewAfterReplace))
    ) {
      extraBlockingReasons.push(
        '存在替换图片后尚未确认位置的部位定位点，请先在图片定位编辑器复核确认后再发布。',
      );
    }

    const preflight: PreflightReport =
      extraBlockingReasons.length === 0
        ? basePreflight
        : {
            ...basePreflight,
            status: 'blocked',
            blockingReasons: [...extraBlockingReasons, ...basePreflight.blockingReasons].slice(0, 20),
          };

    return { demoState, siteContent, liveHeadSha, workspaceClean, preflight };
  }

  private async createUniqueReleaseTagWithRetry(
    commitSha: string,
    knownReleaseTags: readonly string[],
  ): Promise<string> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      const existingTags = await G.listReleaseTags(this.projectRoot);
      const nextTag = computeNextReleaseTag([...existingTags, ...knownReleaseTags]);
      try {
        await G.createReleaseTag(this.projectRoot, nextTag, commitSha);
        return nextTag;
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes('已存在')) throw err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('创建唯一发布 Tag 失败。');
  }

  async getState(now: Date = new Date()): Promise<NovicePublishStateView> {
    return this.gate.run(async () => {
      const { stored } = await this.loadOrCreateLocked(now);
      return this.toStateView(stored);
    });
  }

  async runPreflight(now: Date = new Date()): Promise<PublishPreflightResult> {
    return this.gate.run(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const { demoState, preflight } = await this.evaluatePreflightLocked(now);
      const nextRecord: NovicePublishRecord = {
        ...stored.value,
        lastPreflight: preflight,
        updatedAt: now.toISOString(),
      };
      const saved = await this.commitRecordLocked(
        store,
        stored.revision,
        nextRecord,
        'novice_publish_preflight',
      );
      await store.appendEvent('novice_publish_preflight', {
        recordId: this.recordId,
        status: preflight.status,
        checkedCommitSha: preflight.checkedCommitSha,
        blockingCount: preflight.blockingReasons.length,
      });
      return {
        state: await this.toStateView(saved, demoState),
        preflight,
      };
    });
  }

  async saveDomainTarget(
    rawInput: unknown,
    now: Date = new Date(),
  ): Promise<PublishDomainResult> {
    const parsed = validatePublishDomainInput(rawInput);
    const normalizedDomain =
      parsed.customDomain === null || parsed.customDomain === ''
        ? null
        : validateCustomDomain(parsed.customDomain);

    return this.gate.run(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const nextProjectName =
        parsed.projectName !== undefined
          ? parsed.projectName
          : stored.value.cloudflareProjectName;
      const targetChanged = normalizedDomain !== stored.value.customDomain ||
        nextProjectName !== stored.value.cloudflareProjectName;

      const nextRecord: NovicePublishRecord = {
        ...stored.value,
        customDomain: normalizedDomain,
        cloudflareProjectName: nextProjectName,
        lastDnsProbe: targetChanged ? null : stored.value.lastDnsProbe,
        updatedAt: now.toISOString(),
      };
      const saved = await this.commitRecordLocked(
        store,
        stored.revision,
        nextRecord,
        'novice_publish_save_domain',
      );
      const state = await this.toStateView(saved);
      return {
        state,
        recordsGuide: state.dnsRecordsGuide,
      };
    });
  }

  async probeDns(
    rawInput?: unknown,
    now: Date = new Date(),
  ): Promise<PublishDnsProbeResult> {
    const parsed = validatePublishDnsProbeInput(rawInput);

    return this.gate.runTracked(
      async () => {
        await this.assertDisclosureAccepted();
        const { store, stored } = await this.loadOrCreateLocked(now);
        const cfView = this.cloudflareConfigStore
          ? await this.cloudflareConfigStore.getView()
          : EMPTY_CF_CONFIG;
        const domainRaw = parsed.customDomain ?? stored.value.customDomain ?? '';
        if (!domainRaw) {
          throw new Error('请先输入并保存需要绑定的自定义域名，再执行 DNS 状态探测。');
        }
        const projectName = this.resolveEffectiveProjectName(
          stored.value,
          cfView,
          parsed.projectName,
        );
        if (!projectName) {
          throw new Error('请先配置 Cloudflare Pages 项目名，再生成 DNS 解析目标并执行探测。');
        }

        const probe = await probeDomainDns({
          domain: domainRaw,
          projectName,
          ...(parsed.checkHttps !== undefined ? { checkHttps: parsed.checkHttps } : {}),
          ...(this.dnsResolver ? { dnsResolver: this.dnsResolver } : {}),
          ...(this.fetchFn ? { fetchFn: this.fetchFn } : {}),
          now,
        });

        // 只更新 lastDnsProbe，绝不因临时探测参数静默覆写已保存的 customDomain / cloudflareProjectName
        const nextRecord: NovicePublishRecord = {
          ...stored.value,
          lastDnsProbe: probe,
          updatedAt: now.toISOString(),
        };
        const saved = await this.commitRecordLocked(
          store,
          stored.revision,
          nextRecord,
          'novice_publish_dns_probe',
        );
        await store.appendEvent('novice_publish_dns_probed', {
          recordId: this.recordId,
          domain: probe.domain,
          state: probe.state,
          ssrfBlocked: Boolean(probe.ssrfBlockedReason),
        });
        return {
          state: await this.toStateView(saved),
          probe,
        };
      },
    );
  }

  async exportStaticZip(now: Date = new Date()): Promise<PublishExportStaticZipResult> {
    return this.gate.runTracked(
      async () => {
        await this.assertProjectReadyForWrite();
        const { store, stored } = await this.loadOrCreateLocked(now);
        const { demoState, siteContent, liveHeadSha, workspaceClean, preflight } =
          await this.evaluatePreflightLocked(now);

        if (preflight.status !== 'ready' || !liveHeadSha || !workspaceClean) {
          const nextBlocked: NovicePublishRecord = {
            ...stored.value,
            lastPreflight: preflight,
            updatedAt: now.toISOString(),
          };
          await this.commitRecordLocked(
            store,
            stored.revision,
            nextBlocked,
            'novice_publish_zip_blocked',
          );
          throw new PublishForbiddenError(
            preflight.blockingReasons[0] ?? '发布前检查未通过，已阻断静态 ZIP 导出。',
          );
        }

        if (!this.pickZipSaveDestination) {
          throw new PublishForbiddenError('当前环境未提供系统文件保存对话框，无法导出静态 ZIP 包。');
        }

        const approvedPublicManifest =
          siteContent && siteContent.enabled ? computeApprovedPublicManifest(siteContent) : null;
        const contactFormEndpoint = preflight.contactFormEnabled
          ? extractValidContactFormEndpoint(preflight.contactFormDelivery)
          : null;
        const bundle = await assembleProductionSiteBundle(this.projectRoot, {
          siteName: demoState.siteName,
          commitSha: liveHeadSha,
          contactFormEnabled: preflight.contactFormEnabled,
          contactFormEndpoint,
          contactFormDelivery: preflight.contactFormDelivery,
          approvedPublicManifest,
        });
        const zip = buildDeterministicZip(bundle.entries);

        const existingTags = await G.listReleaseTags(this.projectRoot);
        const previewNextTag = computeNextReleaseTag([
          ...existingTags,
          ...stored.value.releases.map((r) => r.releaseTag),
        ]);
        const suggestedArchiveName = `${sanitizeArchiveBase(demoState.siteName)}-${previewNextTag}.zip`;

        const targetAbs = await this.pickZipSaveDestination(suggestedArchiveName);
        if (!targetAbs) {
          return {
            cancelled: true,
            state: await this.toStateView(stored, demoState),
            release: null,
            archive: null,
          };
        }

        if (!path.isAbsolute(targetAbs) || targetAbs.includes('\0') || !/\.zip$/i.test(targetAbs)) {
          throw new PublishForbiddenError('导出目标必须是合法的 .zip 文件路径。');
        }

        // 物理路径边界核验：经 resolveRealOrNearestParent 阻断符号链接绕过 `.studio/`、`.git/` 或污染项目工作区
        const realProjectRoot = await fsp.realpath(this.projectRoot);
        let resolvedParent: string;
        try {
          resolvedParent = await resolveRealOrNearestParent(path.dirname(targetAbs));
        } catch {
          throw new PublishForbiddenError('无法核验导出目标目录的物理路径，已拒绝写入。');
        }
        if (
          containsDotGit(targetAbs) ||
          containsDotGit(resolvedParent) ||
          containsStudioSegment(targetAbs) ||
          containsStudioSegment(resolvedParent)
        ) {
          throw new PublishForbiddenError('禁止将静态导出包写入 .git 或 .studio 内部目录。');
        }
        if (isInsideRoot(resolvedParent, realProjectRoot)) {
          throw new PublishForbiddenError(
            '禁止将静态导出 ZIP 写入当前项目文件夹内部（会污染干净工作区），请选择项目外目录（如桌面或下载文件夹）。',
          );
        }

        // 保存对话框返回后再次复核项目状态、需求冻结、经营内容版本与工作区/HEAD 零漂移
        await this.assertProjectReadyForWrite();
        const [freezeNow, headNow, cleanNow, contentNow] = await Promise.all([
          this.queryFreezeSnapshot(),
          G.headSha(this.projectRoot),
          G.isClean(this.projectRoot),
          this.peekSiteContent ? this.peekSiteContent().catch(() => null) : Promise.resolve(null),
        ]);
        const contentDrifted =
          Boolean(siteContent?.enabled || contentNow?.enabled) &&
          (siteContent?.contentVersion ?? null) !== (contentNow?.contentVersion ?? null);
        if (freezeNow.reopenedDraft || !cleanNow || headNow !== liveHeadSha || contentDrifted) {
          throw new PublishForbiddenError('导出过程中检测到项目代码、经营内容或规格状态发生变动，已中止导出并取消打标。');
        }

        try {
          await writeWorktreeBinaryFile(targetAbs, zip.buffer);
        } catch (err) {
          if (err instanceof WorktreeSecurityError) {
            throw new PublishForbiddenError(`导出目标未通过安全校验：${err.message}`);
          }
          throw new PublishForbiddenError('写入静态 ZIP 文件失败，请检查目标目录写入权限后重试。');
        }

        const nextTag = await this.createUniqueReleaseTagWithRetry(
          liveHeadSha,
          stored.value.releases.map((r) => r.releaseTag),
        );

        const archiveName = path.basename(targetAbs);
        const iso = now.toISOString();
        const release: PublishReleaseRecord = {
          releaseId: createPublishReleaseId(),
          releaseTag: nextTag,
          commitSha: liveHeadSha,
          bundleSha256: zip.sha256,
          bundleFileCount: zip.entryCount,
          bundleByteSize: zip.byteSize,
          channel: 'static_zip',
          cloudflareProjectName: null,
          cloudflareDeploymentId: null,
          deploymentDomain: null,
          customDomain: stored.value.customDomain,
          exportArchiveName: archiveName,
          createdAt: iso,
        };

        const nextRecord: NovicePublishRecord = {
          ...stored.value,
          releases: [...stored.value.releases, release].slice(-200),
          lastPreflight: preflight,
          updatedAt: iso,
        };
        const saved = await this.commitRecordLocked(
          store,
          stored.revision,
          nextRecord,
          'novice_publish_export_zip',
        );
        await store.appendEvent('novice_publish_static_zip_exported', {
          recordId: this.recordId,
          releaseId: release.releaseId,
          releaseTag: release.releaseTag,
          commitSha: release.commitSha,
          bundleSha256: release.bundleSha256,
          archiveName,
          entryCount: zip.entryCount,
          byteSize: zip.byteSize,
        });

        return {
          cancelled: false,
          state: await this.toStateView(saved, demoState),
          release,
          archive: {
            archiveName,
            byteSize: zip.byteSize,
            sha256: zip.sha256,
            entryCount: zip.entryCount,
            generated404Page: bundle.generated404Page,
          },
        };
      },
    );
  }

  private async requireProductionSuccess(
    store: RecordStore,
    result: CloudflareDeployResult,
    context: { commitSha: string } | { requestedDeploymentId: string },
  ): Promise<void> {
    if (result.deploymentOutcome === 'succeeded') return;
    const rollback = 'requestedDeploymentId' in context;
    await store.appendEvent(rollback ? 'novice_publish_edge_rollback_pending' : 'novice_publish_cloudflare_pending', {
      recordId: this.recordId, ...context, projectName: result.projectName,
      deploymentId: result.deploymentId, deploymentDomain: result.deploymentDomain,
      stageName: result.stageName, stageStatus: result.stageStatus, outcome: result.deploymentOutcome,
    });
    throw new CloudflareDeploymentPendingError(
      `Cloudflare Pages 已受理${rollback ? '回滚' : '部署'}（编号 ${result.deploymentId}），尚未确认正式上线成功，请稍后到 Cloudflare 控制台核实。`,
      result.deploymentId, result.deploymentDomain, result.stageName, result.stageStatus, result.deploymentOutcome,
    );
  }

  async deployCloudflare(
    rawInput: unknown,
    now: Date = new Date(),
  ): Promise<PublishDeployCloudflareResult> {
    const parsed = validatePublishDeployInput(rawInput);

    return this.gate.runTracked(
      async () => {
        await this.assertDisclosureAccepted();
        await this.assertProjectReadyForWrite();

        const { store, stored } = await this.loadOrCreateLocked(now);
        const { demoState, siteContent, liveHeadSha, workspaceClean, preflight } =
          await this.evaluatePreflightLocked(now);

        if (preflight.status !== 'ready' || !liveHeadSha || !workspaceClean) {
          const nextBlocked: NovicePublishRecord = {
            ...stored.value,
            lastPreflight: preflight,
            updatedAt: now.toISOString(),
          };
          await this.commitRecordLocked(
            store,
            stored.revision,
            nextBlocked,
            'novice_publish_cf_blocked',
          );
          throw new PublishForbiddenError(
            preflight.blockingReasons[0] ?? '发布前检查未通过，已阻断 Cloudflare Pages 部署。',
          );
        }

        if (!this.cloudflareConfigStore) {
          throw new PublishForbiddenError('尚未初始化 Cloudflare Pages 凭证保险库。');
        }
        const cfView = await this.cloudflareConfigStore.getView();
        const resolvedProjectName = this.resolveEffectiveProjectName(
          stored.value,
          cfView,
          parsed.projectName,
        );
        if (!resolvedProjectName) {
          throw new PublishForbiddenError('尚未配置目标 Cloudflare Pages 项目名，无法执行部署。');
        }
        if (!parsed.expectedAccountId || !parsed.expectedProjectName || parsed.expectedCommitSha !== liveHeadSha) {
          throw new PublishForbiddenError('请重新确认部署账户、目标项目与待发布版本。');
        }
        if (parsed.expectedProjectName !== resolvedProjectName) {
          throw new PublishForbiddenError(
            `部署目标不一致：确认框展示的目标项目为「${parsed.expectedProjectName}」，但后台实际解析的目标为「${resolvedProjectName}」，已阻断部署以防误更新错误站点。`,
          );
        }

        const approvedPublicManifest =
          siteContent && siteContent.enabled ? computeApprovedPublicManifest(siteContent) : null;
        const contactFormEndpoint = preflight.contactFormEnabled
          ? extractValidContactFormEndpoint(preflight.contactFormDelivery)
          : null;
        const bundle = await assembleProductionSiteBundle(this.projectRoot, {
          siteName: demoState.siteName,
          commitSha: liveHeadSha,
          contactFormEnabled: preflight.contactFormEnabled,
          contactFormEndpoint,
          contactFormDelivery: preflight.contactFormDelivery,
          approvedPublicManifest,
        });
        const zip = buildDeterministicZip(bundle.entries);

        // 打包后再取凭据，与版本一并核对，避免使用打包期间已被替换的账户。
        await this.assertProjectReadyForWrite();
        const [freezeNow, headNow, cleanNow, creds] = await Promise.all([
          this.queryFreezeSnapshot(),
          G.headSha(this.projectRoot),
          G.isClean(this.projectRoot),
          this.cloudflareConfigStore.getCredentials(resolvedProjectName),
        ]);
        if (creds.accountId !== parsed.expectedAccountId || creds.projectName !== parsed.expectedProjectName) {
          throw new PublishForbiddenError('实际账户或项目与用户确认的部署目标不一致，已阻断部署。');
        }
        if (freezeNow.reopenedDraft || !cleanNow || headNow !== liveHeadSha) {
          throw new PublishForbiddenError(
            '外网部署前检测到项目代码或规格发生变动，已中止上传以防未验收内容上线。',
          );
        }

        const deployed = await this.cloudflareClient.deployDirectUpload(creds, bundle.entries);

        await this.requireProductionSuccess(store, deployed, { commitSha: liveHeadSha });

        // 外网部署已确认上线成功：创建唯一发布 Tag 并落盘正式发布记录
        let nextTag: string;
        try {
          nextTag = await this.createUniqueReleaseTagWithRetry(
            liveHeadSha,
            stored.value.releases.map((r) => r.releaseTag),
          );
        } catch (tagErr) {
          await store
            .appendEvent('novice_publish_cloudflare_tag_failed', {
              recordId: this.recordId,
              commitSha: liveHeadSha,
              projectName: creds.projectName,
              deploymentId: deployed.deploymentId,
              deploymentDomain: deployed.deploymentDomain,
            })
            .catch(() => undefined);
          const partialRecord: NovicePublishRecord = {
            ...stored.value,
            cloudflareProjectName: creds.projectName,
            latestDeploymentId: deployed.deploymentId,
            latestDeploymentDomain: deployed.deploymentDomain,
            updatedAt: now.toISOString(),
          };
          await this.commitRecordLocked(
            store,
            stored.revision,
            partialRecord,
            'novice_publish_cf_tag_failed_recovery',
          ).catch(() => undefined);
          throw tagErr;
        }

        const iso = now.toISOString();
        const release: PublishReleaseRecord = {
          releaseId: createPublishReleaseId(),
          releaseTag: nextTag,
          commitSha: liveHeadSha,
          bundleSha256: zip.sha256,
          bundleFileCount: zip.entryCount,
          bundleByteSize: zip.byteSize,
          channel: 'cloudflare_pages',
          cloudflareProjectName: creds.projectName,
          cloudflareDeploymentId: deployed.deploymentId,
          deploymentDomain: deployed.deploymentDomain,
          customDomain: stored.value.customDomain,
          exportArchiveName: null,
          createdAt: iso,
        };

        const nextRecord: NovicePublishRecord = {
          ...stored.value,
          cloudflareProjectName: creds.projectName,
          latestDeploymentId: deployed.deploymentId,
          latestDeploymentDomain: deployed.deploymentDomain,
          releases: [...stored.value.releases, release].slice(-200),
          lastPreflight: preflight,
          updatedAt: iso,
        };
        const saved = await this.commitRecordLocked(
          store,
          stored.revision,
          nextRecord,
          'novice_publish_deploy_cloudflare',
        );
        await store.appendEvent('novice_publish_cloudflare_deployed', {
          recordId: this.recordId,
          releaseId: release.releaseId,
          releaseTag: release.releaseTag,
          commitSha: release.commitSha,
          bundleSha256: release.bundleSha256,
          projectName: creds.projectName,
          deploymentId: deployed.deploymentId,
          deploymentDomain: deployed.deploymentDomain,
        });

        return {
          state: await this.toStateView(saved, demoState),
          release,
        };
      },
    );
  }

  async rollbackRelease(
    rawInput: unknown,
    now: Date = new Date(),
  ): Promise<PublishRollbackResult> {
    const parsed = validatePublishRollbackInput(rawInput);

    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;

      if (parsed.kind === 'code_tag') {
        await this.assertProjectReadyForWrite();
        const tag = parsed.releaseTag!;
        const registeredRelease = cur.releases.find((r) => r.releaseTag === tag);
        if (!registeredRelease) {
          throw new PublishForbiddenError(
            `拒绝回退：发布 Tag「${tag}」不属于当前项目的已登记发布记录。`,
          );
        }
        const targetCommitSha = await G.resolveReleaseTagCommit(this.projectRoot, tag);
        if (!targetCommitSha) {
          throw new PublishForbiddenError(`拒绝回退：仓库中找不到发布 Tag「${tag}」对应的提交。`);
        }
        // 强制比对 Tag 实际提交与发布记录锁定的 commitSha，防外部 `git tag -f` 篡改
        if (targetCommitSha !== registeredRelease.commitSha) {
          throw new PublishForbiddenError(
            `拒绝回退：发布 Tag「${tag}」当前指向的提交与已登记发布记录不一致，可能已被外部篡改。`,
          );
        }
        const belongsToHistory = await G.isAncestor(this.projectRoot, targetCommitSha, 'HEAD');
        if (!belongsToHistory) {
          throw new PublishForbiddenError(
            `拒绝回退：发布 Tag「${tag}」不属于当前项目主分支祖先历史，禁止越权检出。`,
          );
        }
        const drivers = await G.detectExternalDrivers(this.projectRoot);
        if (!drivers.supported) {
          throw new PublishForbiddenError(`${G.EXTERNAL_DRIVER_MESSAGE}（${drivers.drivers.join('；')}）`);
        }
        if (!(await G.isClean(this.projectRoot))) {
          throw new PublishForbiddenError('主项目存在未保存改动，请先清理后再执行代码发布 Tag 回退。');
        }

        const newHeadCommitSha = await withProjectWriteLock(this.projectRoot, async () => {
          const curHead = await G.headSha(this.projectRoot);
          const checked = cur.lastPreflight?.checkedCommitSha;
          if (curHead !== (parsed.expectedCurrentHeadSha ?? checked) || (cur.lastPreflight && checked !== curHead)) {
            throw new PublishForbiddenError('等待期间项目已有新保存成果，请刷新核对后再确认回退。');
          }
          if (!(await G.isClean(this.projectRoot))) {
            throw new PublishForbiddenError('主项目存在未保存改动，请先清理后再执行代码发布 Tag 回退。');
          }
          const curBranch = await G.currentBranch(this.projectRoot);
          return G.restoreTo(
            this.projectRoot,
            targetCommitSha,
            `studio(novice-publish): 无损回退至发布保存点 ${tag}`,
            { branch: curBranch, headSha: curHead },
          );
        });
        // 代码回退后强制触发 DemoStore 对账（若产生新提交则自动重置机器验收并重新锁定发布）
        const demoAfter = await this.reconcileDemoAfterCodeRollback();

        const nextRecord: NovicePublishRecord = {
          ...cur,
          lastPreflight: null,
          updatedAt: now.toISOString(),
        };
        const saved = await this.commitRecordLocked(
          store,
          stored.revision,
          nextRecord,
          'novice_publish_rollback_code_tag',
        );
        await store.appendEvent('novice_publish_code_tag_rolled_back', {
          recordId: this.recordId,
          releaseTag: tag,
          targetCommitSha,
          newHeadCommitSha,
        });

        return {
          kind: 'code_tag',
          releaseTag: tag,
          targetCommitSha,
          newHeadCommitSha,
          state: await this.toStateView(saved, demoAfter),
        };
      }

      // kind === 'edge_deployment'
      await this.assertDisclosureAccepted();
      const deploymentId = parsed.deploymentId!;
      const matchedRelease = cur.releases.find(
        (r) => r.channel === 'cloudflare_pages' && r.cloudflareDeploymentId === deploymentId,
      );
      if (!matchedRelease) {
        throw new PublishForbiddenError(
          `拒绝回滚：部署编号「${deploymentId}」不在当前项目已验证的 Cloudflare Pages 发布历史中，禁止回滚陌生部署。`,
        );
      }
      if (!this.cloudflareConfigStore) {
        throw new PublishForbiddenError('尚未初始化 Cloudflare Pages 凭证保险库。');
      }
      // 优先使用历史发布记录中不可变的 cloudflareProjectName 快照，防顶层项目名改写导致跨项目回滚错配
      const boundProjectName = matchedRelease.cloudflareProjectName ?? cur.cloudflareProjectName ?? undefined;
      const creds = await this.cloudflareConfigStore.getCredentials(boundProjectName);
      const rolled = await this.cloudflareClient.rollbackDeployment(creds, deploymentId);
      await this.requireProductionSuccess(store, rolled, { requestedDeploymentId: deploymentId });

      const nextRecord: NovicePublishRecord = {
        ...cur,
        cloudflareProjectName: creds.projectName,
        latestDeploymentId: rolled.deploymentId,
        latestDeploymentDomain: rolled.deploymentDomain,
        updatedAt: now.toISOString(),
      };
      const saved = await this.commitRecordLocked(
        store,
        stored.revision,
        nextRecord,
        'novice_publish_rollback_edge_deployment',
      );
      await store.appendEvent('novice_publish_edge_deployment_rolled_back', {
        recordId: this.recordId,
        requestedDeploymentId: deploymentId,
        activeDeploymentId: rolled.deploymentId,
        projectName: creds.projectName,
        deploymentDomain: rolled.deploymentDomain,
      });

      return {
        kind: 'edge_deployment',
        deploymentId: rolled.deploymentId,
        deploymentDomain: rolled.deploymentDomain,
        state: await this.toStateView(saved),
      };
    });
  }
}
