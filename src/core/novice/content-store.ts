import fs from 'node:fs/promises';
import path from 'node:path';
import {
  RecordStore,
  StateConflictError,
  type CollectionDef,
  type Stored,
} from '../persistence/index.js';

export interface ContentBudgetGuardLike {
  checkBeforeRequest(): Promise<{ allowed: boolean; reason?: string; release?: () => void }>;
  recordUsage(usage: { estimatedCostCny?: number; requests?: number }): Promise<unknown>;
}
import {
  AssetValidationError,
  buildSanitizedPublicImageBuffer,
  inspectImageBuffer,
  persistOriginalAssetFile,
  readExternalImageSafely,
  readStoredOriginalAssetBuffer,
  removeStoredAssetFiles,
} from '../persistence/project-assets.js';
import { writeWorktreeBinaryFile } from '../persistence/worktree-fs.js';
import { SerialGate } from '../proc/serial-gate.js';
import {
  AllowedProposalFieldSchema,
  computeApprovedPublicManifest,
  ContentItemSchema,
  createContentEntityId,
  createInitialSiteContentRecord,
  formatItemPriceDisplay,
  ImageHotspotSchema,
  ItemPriceSchema,
  LayoutVariantSchema,
  MediaAssetRecordSchema,
  parseAndValidateContentCsv,
  SiteActionButtonSchema,
  SiteContentRecordSchema,
  SiteStyleOverridesSchema,
  STABLE_ENTITY_ID_RE,
  type AiContentProposal,
  type AllowedProposalField,
  type ChangeImpactEntry,
  type ConfirmationStatus,
  type ContentHistorySnapshot,
  type ContentItem,
  type ContentItemKind,
  type ContentVisibility,
  type CsvProofreadReport,
  type ImageHotspot,
  type ItemPrice,
  type LayoutVariant,
  type ManualEditConflict,
  type MediaAssetRecord,
  type PromotionChannel,
  type PromotionDraft,
  type ProposalFieldChange,
  type ProposalSourceKind,
  type SiteActionButton,
  type SiteContentRecord,
  type SiteStyleOverrides,
  type ThreeQuestionsBrief,
  type VisionExtractedCandidate,
  type VisionExtractionBatch,
  type VisionProofreadReport,
} from './content-schema.js';
import { buildDeterministicZip, inspectDeterministicZip } from './static-zip.js';

export const SITE_CONTENT_COLLECTION: CollectionDef<SiteContentRecord> = {
  name: 'site-content',
  schemaVersion: 1,
  schema: SiteContentRecordSchema,
};

export const DEFAULT_SITE_CONTENT_RECORD_ID = 'site-content';
const SITE_CONTENT_RUN_ID = 'novice-site-content';
const MAX_HISTORY_SNAPSHOTS = 40;
const MAX_PREVIEW_INLINE_BYTES = 256 * 1024;

export interface AssetRuntimePreview {
  assetId: string;
  originalAvailableOnDisk: boolean;
  previewDataUri: string | null;
  referencedByItemIds: string[];
  referencedByDraftIds: string[];
}

export type RestoreScopeKind = 'undo_last_edit' | 'restore_layout_only' | 'restore_full_version';

export interface RestoreFactDiffPreview {
  scope: RestoreScopeKind;
  targetSnapshotId: string | null;
  targetLabel: string | null;
  available: boolean;
  revertedFacts: string[];
  preservedScopeNote: string;
}

export interface SiteContentWorkspaceView {
  projectId: string;
  record: SiteContentRecord;
  revision: number;
  assetPreviews: Record<string, AssetRuntimePreview>;
  publicManifestSummary: {
    allowedPaths: string[];
    publicItemCount: number;
    privateDraftCount: number;
    unconfirmedItemCount: number;
    publicAssetCount: number;
    pendingHotspotReviewCount: number;
  };
  restorePreviews: Record<RestoreScopeKind, RestoreFactDiffPreview>;
}

export interface ImageBatchImportResult {
  cancelled: boolean;
  imported: MediaAssetRecord[];
  errors: { filename: string; code: string; reason: string }[];
  workspace: SiteContentWorkspaceView;
}

export interface SiteContentMutationOutcome {
  workspace: SiteContentWorkspaceView;
  cancelled?: boolean;
  csvRawText?: string;
  csvReport?: CsvProofreadReport | null;
  importedCount?: number;
  imageImport?: {
    importedCount: number;
    errors: { filename: string; code: string; reason: string }[];
  };
  proposal?: AiContentProposal;
  visionBatch?: VisionExtractionBatch;
  visionReport?: VisionProofreadReport;
  appliedDiff?: RestoreFactDiffPreview;
  backupSummary?: {
    archiveName: string | null;
    entryCount: number;
    sha256: string | null;
  };
  restoredSummary?: {
    restoredItemCount: number;
    restoredAssetCount: number;
  };
}

export interface PublishedReleaseSummary {
  releaseTag: string;
  channel: 'cloudflare_pages' | 'static_zip';
  deploymentDomain: string | null;
  createdAt: string;
}

export interface ModelTextGenerationInput {
  systemPrompt: string;
  userPrompt: string;
}

export interface ModelVisionExtractionInput {
  systemPrompt: string;
  userPrompt: string;
  image: {
    mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
    base64Data: string;
  };
}

export interface SiteContentStoreOptions {
  projectId?: string;
  projectRoot: string;
  getRecordStore: () => Promise<RecordStore>;
  /** 联动六步需求向导草稿（三问开场同步至原方案卡，关键变更自动解除旧冻结） */
  syncToRequirementsDraft?: (patch: {
    siteName?: string;
    whatWeDo?: string;
    whoReads?: string;
    desiredVisitorAction?: string;
    invalidateFrozenReason?: string;
  }) => Promise<void>;
  /** 查询已登记的发布记录（用于改价影响分析与推广稿公开链接诚实判定） */
  getPublishedReleases?: () => Promise<PublishedReleaseSummary[]>;
  /** 主进程系统多选图片对话框（零渲染层路径参数） */
  pickImageFiles?: () => Promise<string[] | null>;
  /** 主进程系统 CSV 文件选择框（零渲染层路径参数） */
  pickCsvFile?: () => Promise<string | null>;
  /** 主进程系统私有备份导出保存框（零渲染层路径参数） */
  pickBackupSavePath?: (suggestedName: string) => Promise<string | null>;
  /** 主进程系统私有备份恢复选择框（零渲染层路径参数） */
  pickBackupOpenPath?: () => Promise<string | null>;
  /** 本地月度预算保护钩子 */
  budgetGuard?: ContentBudgetGuardLike;
  /** 外发告知确认门禁 */
  requireDisclosureAccepted?: () => Promise<void>;
  /** 可选真实模型文本建议调用器（未配置时仍支持本地规则与单列模拟测试） */
  invokeTextModel?: (input: ModelTextGenerationInput) => Promise<{ modelLabel: string; rawJson: string }>;
  /** 可选真实多模态识图提取调用器（APP-47：未经人工逐行核对绝不直接写入正式条目） */
  invokeVisionModel?: (input: ModelVisionExtractionInput) => Promise<{ modelLabel: string; rawJson: string }>;
  recordId?: string;
}

function makeSnapshotFromRecord(
  rec: SiteContentRecord,
  label: string,
  nowIso: string,
  opts: { releaseTag?: string | null; commitSha?: string | null } = {},
): ContentHistorySnapshot {
  return {
    snapshotId: createContentEntityId('csnap'),
    label: label.slice(0, 160),
    contentVersion: rec.contentVersion,
    releaseTag: opts.releaseTag ?? null,
    commitSha: opts.commitSha ?? null,
    createdAt: nowIso,
    brief: structuredClone(rec.brief),
    items: structuredClone(rec.items),
    layoutVariant: rec.layoutVariant,
    sectionOrder: [...rec.sectionOrder],
    primaryAction: structuredClone(rec.primaryAction),
    secondaryAction: structuredClone(rec.secondaryAction),
    styleOverrides: structuredClone(rec.styleOverrides),
  };
}

function pushSnapshot(
  list: readonly ContentHistorySnapshot[],
  snap: ContentHistorySnapshot,
): ContentHistorySnapshot[] {
  return [...list, snap].slice(-MAX_HISTORY_SNAPSHOTS);
}

function computeRestoreDiffFacts(
  current: SiteContentRecord,
  target: ContentHistorySnapshot | undefined,
  scope: RestoreScopeKind,
): RestoreFactDiffPreview {
  if (!target) {
    return {
      scope,
      targetSnapshotId: null,
      targetLabel: null,
      available: false,
      revertedFacts: [],
      preservedScopeNote: '当前尚无可用于恢复的历史修改记录。',
    };
  }

  const facts: string[] = [];
  if (scope === 'restore_layout_only') {
    if (current.layoutVariant !== target.layoutVariant) {
      const fromLabel = current.layoutVariant === 'content_first' ? '先看内容' : '先看行动';
      const toLabel = target.layoutVariant === 'content_first' ? '先看内容' : '先看行动';
      facts.push(`页面结构：${fromLabel} → ${toLabel}`);
    }
    if (current.sectionOrder.join(',') !== target.sectionOrder.join(',')) {
      facts.push(`区块顺序：${current.sectionOrder.join(' → ')} 恢复为 ${target.sectionOrder.join(' → ')}`);
    }
    if (JSON.stringify(current.styleOverrides) !== JSON.stringify(target.styleOverrides)) {
      facts.push(
        `视觉留白与字号层级：${current.styleOverrides.spacingScale}/${current.styleOverrides.headingHierarchy} → ${target.styleOverrides.spacingScale}/${target.styleOverrides.headingHierarchy}`,
      );
    }
    return {
      scope,
      targetSnapshotId: target.snapshotId,
      targetLabel: target.label,
      available: true,
      revertedFacts: facts.length > 0 ? facts : ['当前版式与目标快照一致（无版式差异）'],
      preservedScopeNote: '只恢复布局结构、区块顺序与视觉参数；现有全部经营文字、价格、照片与推广草稿保持不变。',
    };
  }

  if (current.brief.siteTitle !== target.brief.siteTitle) {
    facts.push(`站点标题：「${current.brief.siteTitle || '空'}」→「${target.brief.siteTitle || '空'}」`);
  }
  const curById = new Map(current.items.map((i) => [i.id, i]));
  const targetById = new Map(target.items.map((i) => [i.id, i]));
  for (const [id, tItem] of targetById) {
    const cItem = curById.get(id);
    if (!cItem) {
      facts.push(`恢复已删条目：「${tItem.title}」（${id}）`);
      continue;
    }
    const cPrice = formatItemPriceDisplay(cItem.price) ?? '无价格';
    const tPrice = formatItemPriceDisplay(tItem.price) ?? '无价格';
    if (cPrice !== tPrice) {
      facts.push(`「${cItem.title}」（${id}）价格：${cPrice} → ${tPrice}`);
    }
    if (cItem.title !== tItem.title) {
      facts.push(`条目名称（${id}）：「${cItem.title}」→「${tItem.title}」`);
    }
    if (cItem.visibility !== tItem.visibility || cItem.hidden !== tItem.hidden) {
      facts.push(`「${tItem.title}」公开状态将恢复至历史设置`);
    }
  }
  for (const [id, cItem] of curById) {
    if (!targetById.has(id)) {
      facts.push(`移除后续新增条目：「${cItem.title}」（${id}）`);
    }
  }
  if (current.layoutVariant !== target.layoutVariant) {
    facts.push(
      `页面结构：${current.layoutVariant === 'content_first' ? '先看内容' : '先看行动'} → ${target.layoutVariant === 'content_first' ? '先看内容' : '先看行动'}`,
    );
  }

  return {
    scope,
    targetSnapshotId: target.snapshotId,
    targetLabel: target.label,
    available: true,
    revertedFacts: facts.length > 0 ? facts : ['内容与目标版本一致'],
    preservedScopeNote:
      scope === 'undo_last_edit'
        ? '仅撤销最近一次内容或版式修改，不影响已导出的历史压缩包与线上已发布版本。'
        : '完整恢复至所选快照的文字、价格、可见性与版式；本地照片原件与已发布历史记录不会被破坏。',
  };
}

export class SiteContentStore {
  private readonly projectId: string;
  private readonly projectRoot: string;
  private readonly getRecordStore: () => Promise<RecordStore>;
  private readonly syncToRequirementsDraft: SiteContentStoreOptions['syncToRequirementsDraft'];
  private readonly getPublishedReleases: SiteContentStoreOptions['getPublishedReleases'];
  private readonly pickImageFiles: SiteContentStoreOptions['pickImageFiles'];
  private readonly pickCsvFile: SiteContentStoreOptions['pickCsvFile'];
  private readonly pickBackupSavePath: SiteContentStoreOptions['pickBackupSavePath'];
  private readonly pickBackupOpenPath: SiteContentStoreOptions['pickBackupOpenPath'];
  private readonly budgetGuard: ContentBudgetGuardLike | undefined;
  private readonly requireDisclosureAccepted: (() => Promise<void>) | undefined;
  private readonly invokeTextModel: SiteContentStoreOptions['invokeTextModel'];
  private readonly invokeVisionModel: SiteContentStoreOptions['invokeVisionModel'];
  private readonly recordId: string;
  private readonly gate = new SerialGate();

  constructor(opts: SiteContentStoreOptions) {
    this.projectId = opts.projectId ?? path.basename(opts.projectRoot);
    this.projectRoot = opts.projectRoot;
    this.getRecordStore = opts.getRecordStore;
    this.syncToRequirementsDraft = opts.syncToRequirementsDraft;
    this.getPublishedReleases = opts.getPublishedReleases;
    this.pickImageFiles = opts.pickImageFiles;
    this.pickCsvFile = opts.pickCsvFile;
    this.pickBackupSavePath = opts.pickBackupSavePath;
    this.pickBackupOpenPath = opts.pickBackupOpenPath;
    this.budgetGuard = opts.budgetGuard;
    this.requireDisclosureAccepted = opts.requireDisclosureAccepted;
    this.invokeTextModel = opts.invokeTextModel;
    this.invokeVisionModel = opts.invokeVisionModel;
    this.recordId = opts.recordId ?? DEFAULT_SITE_CONTENT_RECORD_ID;
  }

  hasActiveOperations(): boolean {
    return this.gate.hasActive();
  }

  private async loadOrCreateLocked(
    now: Date,
  ): Promise<{ store: RecordStore; stored: Stored<SiteContentRecord> }> {
    const store = await this.getRecordStore();
    const repo = store.repo(SITE_CONTENT_COLLECTION);
    const existing = await repo.get(this.recordId);
    if (existing) return { store, stored: existing };

    const initial = createInitialSiteContentRecord(now);
    const committed = await repo.commit(
      this.recordId,
      {
        runId: SITE_CONTENT_RUN_ID,
        attemptId: RecordStore.newAttemptId(),
        expectedRevision: 0,
        note: 'site_content_init',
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
        SITE_CONTENT_COLLECTION.name,
        this.recordId,
        committed.expected,
        committed.actual,
      );
    }
    throw new Error('初始化经营内容记录失败：运行身份已过期。');
  }

  private async commitLocked(
    store: RecordStore,
    expectedRevision: number,
    nextRecord: SiteContentRecord,
    note: string,
  ): Promise<Stored<SiteContentRecord>> {
    const parsed = SiteContentRecordSchema.parse(nextRecord);
    const outcome = await store.repo(SITE_CONTENT_COLLECTION).commit(
      this.recordId,
      {
        runId: SITE_CONTENT_RUN_ID,
        attemptId: RecordStore.newAttemptId(),
        expectedRevision,
        note,
      },
      parsed,
    );
    if (!outcome.ok) {
      if (outcome.reason === 'conflict') {
        throw new StateConflictError(
          SITE_CONTENT_COLLECTION.name,
          this.recordId,
          outcome.expected,
          outcome.actual,
        );
      }
      throw new Error('保存经营内容记录失败：运行身份已过期。');
    }
    return {
      id: this.recordId,
      value: outcome.value,
      revision: outcome.revision,
    };
  }

  private async toWorkspaceView(stored: Stored<SiteContentRecord>): Promise<SiteContentWorkspaceView> {
    const rec = stored.value;
    const assetPreviews: Record<string, AssetRuntimePreview> = {};

    await Promise.all(
      rec.assets.map(async (asset) => {
        const buf = await readStoredOriginalAssetBuffer(this.projectRoot, asset.id, asset.ext);
        const referencedByItemIds = rec.items
          .filter((it) => it.assetIds.includes(asset.id))
          .map((it) => it.id);
        if (rec.hotspotShowcaseAssetId === asset.id && !referencedByItemIds.includes('__hotspot_showcase__')) {
          referencedByItemIds.push('__hotspot_showcase__');
        }
        const referencedByDraftIds = rec.promotionDrafts
          .filter((d) => d.referencedAssetIds.includes(asset.id))
          .map((d) => d.id);
        assetPreviews[asset.id] = {
          assetId: asset.id,
          originalAvailableOnDisk: buf !== null,
          previewDataUri:
            buf && buf.length <= MAX_PREVIEW_INLINE_BYTES
              ? `data:${asset.mimeType};base64,${buf.toString('base64')}`
              : null,
          referencedByItemIds,
          referencedByDraftIds,
        };
      }),
    );

    const manifest = computeApprovedPublicManifest(rec);
    const privateDraftCount = rec.items.filter((i) => i.visibility === 'private_draft').length;
    const unconfirmedItemCount = rec.items.filter((i) => i.confirmationStatus === 'unconfirmed').length;
    const pendingHotspotReviewCount = rec.assets.reduce(
      (sum, a) => sum + a.hotspots.filter((h) => h.needsReviewAfterReplace).length,
      0,
    );

    const latestSnap = rec.historySnapshots[rec.historySnapshots.length - 1];
    const earliestOrReleaseSnap =
      [...rec.historySnapshots].reverse().find((s) => s.releaseTag !== null) ??
      rec.historySnapshots[0];

    return {
      projectId: this.projectId,
      record: structuredClone(rec),
      revision: stored.revision,
      assetPreviews,
      publicManifestSummary: {
        allowedPaths: [...manifest.allowedRelativePaths].sort(),
        publicItemCount: manifest.publicItems.length,
        privateDraftCount,
        unconfirmedItemCount,
        publicAssetCount: manifest.publicAssets.length,
        pendingHotspotReviewCount,
      },
      restorePreviews: {
        undo_last_edit: computeRestoreDiffFacts(rec, latestSnap, 'undo_last_edit'),
        restore_layout_only: computeRestoreDiffFacts(rec, latestSnap, 'restore_layout_only'),
        restore_full_version: computeRestoreDiffFacts(rec, earliestOrReleaseSnap, 'restore_full_version'),
      },
    };
  }

  /** 只读获取当前项目的结构化内容记录（无记录时返回默认态，不触发写锁）。 */
  async peekRecord(): Promise<SiteContentRecord | null> {
    const store = await this.getRecordStore();
    const existing = await store.repo(SITE_CONTENT_COLLECTION).get(this.recordId);
    return existing ? structuredClone(existing.value) : null;
  }

  /**
   * R6-04：严格只读获取工作区视图（当 site-content 记录尚未创建时仅在内存中构造 revision=0 的默认视图，对持久化层严格零写入）。
   */
  async peekWorkspace(now: Date = new Date()): Promise<SiteContentWorkspaceView> {
    return this.gate.run(async () => {
      const store = await this.getRecordStore();
      const existing = await store.repo(SITE_CONTENT_COLLECTION).get(this.recordId);
      if (existing) {
        return this.toWorkspaceView(existing);
      }
      return this.toWorkspaceView({
        id: this.recordId,
        value: createInitialSiteContentRecord(now),
        revision: 0,
      });
    });
  }

  async getWorkspace(now: Date = new Date()): Promise<SiteContentWorkspaceView> {
    return this.gate.run(async () => {
      const { stored } = await this.loadOrCreateLocked(now);
      return this.toWorkspaceView(stored);
    });
  }

  private async notifyKeyFactChanged(reason: string, syncPatch?: {
    siteName?: string;
    whatWeDo?: string;
    whoReads?: string;
    desiredVisitorAction?: string;
  }): Promise<void> {
    if (!this.syncToRequirementsDraft) return;
    await this.syncToRequirementsDraft({
      ...syncPatch,
      invalidateFrozenReason: reason,
    }).catch(() => undefined);
  }

  /**
   * APP-06：保存“三问”开场资料并联动原六步方案卡；未确认事项只保存在本地草稿，不杜撰价格与资质。
   */
  async saveBriefQuestions(
    patch: Partial<ThreeQuestionsBrief>,
    now: Date = new Date(),
  ): Promise<SiteContentWorkspaceView> {
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const iso = now.toISOString();
      const prevSnap = makeSnapshotFromRecord(cur, '修改三问与站点简介前', iso);

      const nextBrief: ThreeQuestionsBrief = {
        siteTitle: patch.siteTitle !== undefined ? patch.siteTitle.trim().slice(0, 120) : cur.brief.siteTitle,
        whatWeDo: patch.whatWeDo !== undefined ? patch.whatWeDo.trim().slice(0, 500) : cur.brief.whatWeDo,
        whoReads: patch.whoReads !== undefined ? patch.whoReads.trim().slice(0, 500) : cur.brief.whoReads,
        desiredVisitorAction:
          patch.desiredVisitorAction !== undefined
            ? patch.desiredVisitorAction.trim().slice(0, 500)
            : cur.brief.desiredVisitorAction,
        showPublicContactSection:
          patch.showPublicContactSection !== undefined
            ? Boolean(patch.showPublicContactSection)
            : cur.brief.showPublicContactSection,
        publicContactNotice:
          patch.publicContactNotice !== undefined
            ? patch.publicContactNotice.trim().slice(0, 400)
            : cur.brief.publicContactNotice,
        arrivalCopyNote:
          patch.arrivalCopyNote !== undefined
            ? patch.arrivalCopyNote.trim().slice(0, 400)
            : cur.brief.arrivalCopyNote,
        unconfirmedFacts:
          patch.unconfirmedFacts !== undefined
            ? patch.unconfirmedFacts.map((f) => ({
                id: f.id.trim(),
                label: f.label.trim().slice(0, 120),
                draftNote: f.draftNote.trim().slice(0, 300),
                confirmed: Boolean(f.confirmed),
              }))
            : cur.brief.unconfirmedFacts,
      };

      const next: SiteContentRecord = {
        ...cur,
        enabled: true,
        contentVersion: cur.contentVersion + 1,
        brief: nextBrief,
        historySnapshots: pushSnapshot(cur.historySnapshots, prevSnap),
        updatedAt: iso,
      };
      const saved = await this.commitLocked(store, stored.revision, next, 'site_content_save_brief');
      await this.notifyKeyFactChanged('经营三问或关键说明已更新', {
        ...(nextBrief.siteTitle ? { siteName: nextBrief.siteTitle } : {}),
        ...(nextBrief.whatWeDo ? { whatWeDo: nextBrief.whatWeDo } : {}),
        ...(nextBrief.whoReads ? { whoReads: nextBrief.whoReads } : {}),
        ...(nextBrief.desiredVisitorAction ? { desiredVisitorAction: nextBrief.desiredVisitorAction } : {}),
      });
      return this.toWorkspaceView(saved);
    });
  }

  /**
   * APP-06 / APP-10 / APP-35：新增或编辑内容条目（稳定 ID 不随改名变化；单次改价自动生成受影响位置与手改稿冲突清单）。
   */
  async upsertItem(
    rawItem: {
      id?: string;
      kind?: ContentItemKind;
      group?: string;
      title: string;
      summary?: string;
      body?: string;
      tags?: string[];
      price?: ItemPrice;
      assetIds?: string[];
      hasDetailPage?: boolean;
      copySnippet?: string | null;
      mapSearchQuery?: string | null;
      source?: ContentItem['source'];
      confirmationStatus?: ConfirmationStatus;
      visibility?: ContentVisibility;
      hidden?: boolean;
    },
    now: Date = new Date(),
  ): Promise<SiteContentWorkspaceView> {
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const iso = now.toISOString();

      const itemId = rawItem.id?.trim() || createContentEntityId('item');
      if (!STABLE_ENTITY_ID_RE.test(itemId)) {
        throw new Error(`无效的条目标识（仅允许小写字母、数字、连字符和下划线）：${itemId}`);
      }
      const title = rawItem.title?.trim();
      if (!title) {
        throw new Error('条目名称不能为空。');
      }

      const existingIdx = cur.items.findIndex((x) => x.id === itemId);
      const existing = existingIdx >= 0 ? cur.items[existingIdx]! : null;
      const prevSnap = makeSnapshotFromRecord(
        cur,
        existing ? `修改条目「${existing.title}」前` : `新增条目「${title}」前`,
        iso,
      );

      const validAssetIds = new Set(cur.assets.map((a) => a.id));
      const nextAssetIds = (rawItem.assetIds ?? existing?.assetIds ?? []).filter((aid) =>
        validAssetIds.has(aid),
      );
      const nextPrice: ItemPrice = rawItem.price
        ? ItemPriceSchema.parse(rawItem.price)
        : existing?.price ?? { kind: 'unset' };

      const nextItem: ContentItem = ContentItemSchema.parse({
        id: itemId,
        kind: rawItem.kind ?? existing?.kind ?? 'service_item',
        group: (rawItem.group ?? existing?.group ?? '').trim().slice(0, 60),
        title: title.slice(0, 120),
        summary: (rawItem.summary ?? existing?.summary ?? '').trim().slice(0, 400),
        body: (rawItem.body ?? existing?.body ?? '').trim().slice(0, 8000),
        tags: (rawItem.tags ?? existing?.tags ?? []).map((t) => t.trim()).filter(Boolean).slice(0, 12),
        price: nextPrice,
        assetIds: nextAssetIds,
        hasDetailPage: rawItem.hasDetailPage ?? existing?.hasDetailPage ?? false,
        copySnippet:
          rawItem.copySnippet !== undefined
            ? rawItem.copySnippet?.trim() || null
            : existing?.copySnippet ?? null,
        mapSearchQuery:
          rawItem.mapSearchQuery !== undefined
            ? rawItem.mapSearchQuery?.trim() || null
            : existing?.mapSearchQuery ?? null,
        source: rawItem.source ?? existing?.source ?? 'manual',
        confirmationStatus:
          rawItem.confirmationStatus ??
          (nextPrice.kind === 'unconfirmed' ? 'unconfirmed' : existing?.confirmationStatus ?? 'confirmed'),
        visibility: rawItem.visibility ?? existing?.visibility ?? 'public',
        hidden: rawItem.hidden ?? existing?.hidden ?? false,
        sortOrder: existing ? existing.sortOrder : cur.items.length,
        updatedAt: iso,
      });

      // APP-30：若该条目替换了绑定的图片且旧图片含有定位点，自动将新图片的定位点或关联定位点标记待重核
      let nextAssets = cur.assets.map((a) => ({ ...a, hotspots: a.hotspots.map((h) => ({ ...h })) }));
      if (
        existing &&
        existing.assetIds.join(',') !== nextItem.assetIds.join(',')
      ) {
        const touchedIds = new Set([...existing.assetIds, ...nextItem.assetIds]);
        nextAssets = nextAssets.map((a) =>
          touchedIds.has(a.id) && a.hotspots.length > 0
            ? {
                ...a,
                hotspots: a.hotspots.map((h) => ({ ...h, needsReviewAfterReplace: true })),
              }
            : a,
        );
      }

      // APP-35：计算本次修改的影响范围（受管页面、详情页、手改推广稿冲突提示、已发布历史版本保持不变）
      const impacts: ChangeImpactEntry[] = [];
      let nextDrafts = cur.promotionDrafts.map((d) => ({ ...d }));
      if (existing) {
        const oldPriceStr = formatItemPriceDisplay(existing.price) ?? '无价格';
        const newPriceStr = formatItemPriceDisplay(nextItem.price) ?? '无价格';
        const priceChanged = oldPriceStr !== newPriceStr;
        const titleChanged = existing.title !== nextItem.title;
        const bodyChanged = existing.summary !== nextItem.summary || existing.body !== nextItem.body;

        if (priceChanged || titleChanged || bodyChanged) {
          impacts.push({
            targetKind: 'managed_page',
            targetId: `index.html#item-${itemId}`,
            label: `首页受管列表 · ${nextItem.title}`,
            effectSummary: priceChanged
              ? `受管页面引用将从「${oldPriceStr}」自动同步为「${newPriceStr}」（稳定引用 ID ${itemId} 保持不变）。`
              : `受管页面内容将在重新生成预览时自动同步最新标题/说明（稳定引用 ID ${itemId} 保持不变）。`,
          });

          if (nextItem.hasDetailPage) {
            impacts.push({
              targetKind: 'detail_page',
              targetId: `details/${itemId}.html`,
              label: `独立详情页 · details/${itemId}.html`,
              effectSummary: priceChanged
                ? `详情页展示金额将同步更新为「${newPriceStr}」。`
                : '详情页正文与摘要将同步更新。',
            });
          }

          nextDrafts = nextDrafts.map((draft) => {
            if (!draft.referencedItemIds.includes(itemId)) return draft;
            if (draft.userEdited) {
              const conflictNote = priceChanged
                ? `条目「${nextItem.title}」价格已由 ${oldPriceStr} 改为 ${newPriceStr}；你曾人工编辑过这份${draft.channelLabel}，系统未覆盖你的手改文字，请核对是否同步修改金额。`
                : `条目「${nextItem.title}」资料已更新；你曾人工编辑过这份${draft.channelLabel}，已保留你的手改稿并标记待复核。`;
              impacts.push({
                targetKind: 'promotion_draft_conflict',
                targetId: draft.id,
                label: `${draft.channelLabel}（人工修改稿）`,
                effectSummary: conflictNote,
              });
              return {
                ...draft,
                staleImpactNotice: conflictNote,
              };
            }
            // 未人工手改过的系统草稿：标记待一键刷新同步，也不暗中篡改历史快照
            const autoNote = priceChanged
              ? `关联条目价格已从 ${oldPriceStr} 变为 ${newPriceStr}，可点击重新生成草稿同步新价格。`
              : '关联条目内容已更新，可重新生成草稿同步。';
            impacts.push({
              targetKind: 'promotion_draft_conflict',
              targetId: draft.id,
              label: draft.channelLabel,
              effectSummary: autoNote,
            });
            return { ...draft, staleImpactNotice: autoNote };
          });

          const releases = (await this.getPublishedReleases?.().catch(() => [])) ?? [];
          for (const rel of releases.slice(-3)) {
            impacts.push({
              targetKind: 'published_release_immutable',
              targetId: rel.releaseTag,
              label: `历史已导出/发布版本 · ${rel.releaseTag}`,
              effectSummary:
                '历史已发版本与已导出压缩包保留当时旧值不变，不会被自动改写；如需对外更新，请重新完成验收并导出新版本。',
            });
          }
        }
      }

      const nextItems =
        existingIdx >= 0
          ? cur.items.map((it, idx) => (idx === existingIdx ? nextItem : it))
          : [...cur.items, nextItem];

      const next: SiteContentRecord = {
        ...cur,
        enabled: true,
        contentVersion: cur.contentVersion + 1,
        items: nextItems,
        assets: nextAssets,
        promotionDrafts: nextDrafts,
        lastChangeImpacts: impacts.length > 0 ? impacts : cur.lastChangeImpacts,
        historySnapshots: pushSnapshot(cur.historySnapshots, prevSnap),
        updatedAt: iso,
      };
      const saved = await this.commitLocked(store, stored.revision, next, 'site_content_upsert_item');
      await this.notifyKeyFactChanged(`内容条目「${nextItem.title}」已变更`);
      return this.toWorkspaceView(saved);
    });
  }

  async deleteItem(itemId: string, now: Date = new Date()): Promise<SiteContentWorkspaceView> {
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const target = cur.items.find((i) => i.id === itemId);
      if (!target) throw new Error(`未找到要删除的内容条目：${itemId}`);

      // 检查是否有主/副按钮直接指向该详情页，禁止删除后静默回退联系区（APP-29）
      for (const act of [cur.primaryAction, cur.secondaryAction]) {
        if (act && act.target.kind === 'detail_page' && act.target.itemId === itemId) {
          throw new Error(
            `按钮「${act.label}」当前指向条目「${target.title}」的详情页。请先修改该按钮的跳转目标后再删除此条目（系统不会将失去目标的按钮静默改跳联系区）。`,
          );
        }
      }

      const iso = now.toISOString();
      const prevSnap = makeSnapshotFromRecord(cur, `删除条目「${target.title}」前`, iso);
      const nextItems = cur.items
        .filter((i) => i.id !== itemId)
        .map((it, idx) => ({ ...it, sortOrder: idx }));

      const next: SiteContentRecord = {
        ...cur,
        contentVersion: cur.contentVersion + 1,
        items: nextItems,
        historySnapshots: pushSnapshot(cur.historySnapshots, prevSnap),
        updatedAt: iso,
      };
      const saved = await this.commitLocked(store, stored.revision, next, 'site_content_delete_item');
      await this.notifyKeyFactChanged(`删除了内容条目「${target.title}」`);
      return this.toWorkspaceView(saved);
    });
  }

  async reorderItems(orderedIds: readonly string[], now: Date = new Date()): Promise<SiteContentWorkspaceView> {
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const iso = now.toISOString();
      const prevSnap = makeSnapshotFromRecord(cur, '调整内容条目顺序前', iso);

      const rank = new Map(orderedIds.map((id, idx) => [id, idx]));
      const sorted = [...cur.items]
        .sort((a, b) => {
          const ra = rank.has(a.id) ? rank.get(a.id)! : 10000 + a.sortOrder;
          const rb = rank.has(b.id) ? rank.get(b.id)! : 10000 + b.sortOrder;
          return ra - rb;
        })
        .map((item, idx) => ({ ...item, sortOrder: idx, updatedAt: iso }));

      const next: SiteContentRecord = {
        ...cur,
        contentVersion: cur.contentVersion + 1,
        items: sorted,
        historySnapshots: pushSnapshot(cur.historySnapshots, prevSnap),
        updatedAt: iso,
      };
      const saved = await this.commitLocked(store, stored.revision, next, 'site_content_reorder');
      return this.toWorkspaceView(saved);
    });
  }

  /**
   * APP-09：解析并预览 CSV / TSV 表格（不修改任何既有条目，供用户逐行核对与取消）。
   */
  async previewCsvImport(rawCsvText: string, now: Date = new Date()): Promise<CsvProofreadReport> {
    return this.gate.run(async () => {
      const { stored } = await this.loadOrCreateLocked(now);
      const existingIds = new Set(stored.value.items.map((i) => i.id));
      return parseAndValidateContentCsv(rawCsvText, existingIds);
    });
  }

  async pickAndPreviewCsvFile(
    now: Date = new Date(),
  ): Promise<{ cancelled: boolean; rawText: string; report: CsvProofreadReport | null }> {
    if (!this.pickCsvFile) {
      throw new Error('当前环境未提供系统文件选择框，请直接粘贴表格文本。');
    }
    const picked = await this.pickCsvFile();
    if (!picked) {
      return { cancelled: true, rawText: '', report: null };
    }
    const st = await fs.lstat(picked);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 2 * 1024 * 1024) {
      throw new Error('所选 CSV 表格无效或超出 2 MB 大小上限。');
    }
    const rawText = await fs.readFile(picked, 'utf8');
    const report = await this.previewCsvImport(rawText, now);
    return { cancelled: false, rawText, report };
  }

  /**
   * APP-09：确认提交校对无误的 CSV 行；若仍含错行且未开启 `validRowsOnly`，严格拒绝导入并保留原稿。
   */
  async commitCsvImport(
    input: { rawCsvText: string; validRowsOnly?: boolean; visibility?: ContentVisibility },
    now: Date = new Date(),
  ): Promise<{ importedCount: number; report: CsvProofreadReport; workspace: SiteContentWorkspaceView }> {
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const existingIds = new Set(cur.items.map((i) => i.id));
      const report = parseAndValidateContentCsv(input.rawCsvText, existingIds);

      if (report.totalDataRows === 0) {
        throw new Error('表格中没有可导入的数据行，原内容未做任何修改。');
      }
      if (report.errorRowCount > 0 && input.validRowsOnly !== true) {
        const firstErr = report.errors[0]!;
        throw new Error(
          `表格中存在 ${report.errorRowCount} 行错误（首处：${firstErr.message}），请在逐行校对表中修正或显式仅导入有效行。原稿未做任何修改。`,
        );
      }

      const validRows = report.rows.filter((r) => r.errors.length === 0 && r.parsedPrice !== null);
      if (validRows.length === 0) {
        throw new Error('没有通过校对的有效表格行，原稿未做任何修改。');
      }

      const iso = now.toISOString();
      const prevSnap = makeSnapshotFromRecord(cur, `导入 ${validRows.length} 条表格数据前`, iso);
      const itemMap = new Map(cur.items.map((it) => [it.id, { ...it }]));

      for (const row of validRows) {
        const prev = itemMap.get(row.id);
        itemMap.set(row.id, {
          id: row.id,
          kind: prev?.kind ?? 'service_item',
          group: row.group,
          title: row.name,
          summary: row.note,
          body: prev?.body ?? row.note,
          tags: prev?.tags ?? (row.group ? [row.group] : []),
          price: row.parsedPrice!,
          assetIds: prev?.assetIds ?? [],
          hasDetailPage: prev?.hasDetailPage ?? false,
          copySnippet: prev?.copySnippet ?? null,
          mapSearchQuery: prev?.mapSearchQuery ?? null,
          source: 'csv_import',
          confirmationStatus: row.confirmationStatus,
          visibility: input.visibility ?? prev?.visibility ?? 'public',
          hidden: prev?.hidden ?? false,
          sortOrder: prev?.sortOrder ?? itemMap.size,
          updatedAt: iso,
        });
      }

      const nextItems = [...itemMap.values()].map((it, idx) => ({ ...it, sortOrder: idx }));
      const next: SiteContentRecord = {
        ...cur,
        enabled: true,
        contentVersion: cur.contentVersion + 1,
        items: nextItems,
        historySnapshots: pushSnapshot(cur.historySnapshots, prevSnap),
        updatedAt: iso,
      };
      const saved = await this.commitLocked(store, stored.revision, next, 'site_content_csv_import');
      await this.notifyKeyFactChanged(`批量导入了 ${validRows.length} 条经营条目`);
      return {
        importedCount: validRows.length,
        report,
        workspace: await this.toWorkspaceView(saved),
      };
    });
  }

  /**
   * APP-07 / APP-08：从系统文件框或已授权源列表批量导入照片，独立拷贝至 `.studio/assets/originals/`。
   * - 同名文件自动分配不冲突 ID 并保留同名提示；
   * - 相同内容（SHA-256 一致）标记 `duplicateOfAssetId`；
   * - 损坏图片精确报告文件名与原因，不污染既有素材；
   * - 写入中断自动回滚清理半成品。
   */
  async importImagesFromDialog(
    opts: { publicApproved?: boolean; usageRole?: MediaAssetRecord['usageRole'] } = {},
    now: Date = new Date(),
  ): Promise<ImageBatchImportResult> {
    if (!this.pickImageFiles) {
      throw new Error('当前环境未提供系统图片选择对话框。');
    }
    const picked = await this.pickImageFiles();
    if (!picked || picked.length === 0) {
      return {
        cancelled: true,
        imported: [],
        errors: [],
        workspace: await this.getWorkspace(now),
      };
    }
    return this.importImagesFromSourcePaths(picked, opts, now);
  }

  async importImagesFromSourcePaths(
    sourcePaths: readonly string[],
    opts: {
      publicApproved?: boolean;
      usageRole?: MediaAssetRecord['usageRole'];
      altTextPrefix?: string;
      simulateInterruptOnIndex?: number;
    } = {},
    now: Date = new Date(),
  ): Promise<ImageBatchImportResult> {
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const iso = now.toISOString();

      const imported: MediaAssetRecord[] = [];
      const errors: { filename: string; code: string; reason: string }[] = [];
      const writtenFilesToRollback: { assetId: string; ext: '.png' | '.jpg' | '.webp' | '.gif' }[] = [];

      const existingAssets = [...cur.assets];

      try {
        for (let idx = 0; idx < sourcePaths.length; idx++) {
          const srcPath = sourcePaths[idx]!;
          const rawBase = path.basename(srcPath || `image-${idx + 1}`);
          try {
            const readRes = await readExternalImageSafely(srcPath);
            const allKnown = [...existingAssets, ...imported];
            const dupByHash = allKnown.find((a) => a.originalSha256 === readRes.inspected.sha256);
            const sameNameDiffHash = allKnown.find(
              (a) =>
                a.originalFilename.toLowerCase() === readRes.originalFilename.toLowerCase() &&
                a.originalSha256 !== readRes.inspected.sha256,
            );

            const cleanSlug = readRes.originalFilename
              .replace(/\.[a-z0-9]+$/i, '')
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, '-')
              .replace(/^-+|-+$/g, '')
              .slice(0, 20) || 'img';
            const assetId = `asset-${cleanSlug}-${readRes.inspected.sha256.slice(0, 8)}-${(allKnown.length + 1).toString(36)}`;

            await persistOriginalAssetFile({
              projectRoot: this.projectRoot,
              assetId,
              ext: readRes.inspected.ext,
              buffer: readRes.buffer,
              ...(opts.simulateInterruptOnIndex === idx ? { simulateInterruptBeforeCommit: true } : {}),
            });
            writtenFilesToRollback.push({ assetId, ext: readRes.inspected.ext });

            const defaultAlt =
              opts.altTextPrefix?.trim()
                ? `${opts.altTextPrefix.trim()}（${readRes.originalFilename}）`
                : readRes.originalFilename.replace(/\.[a-z0-9]+$/i, '') || '站点配图';

            const record: MediaAssetRecord = MediaAssetRecordSchema.parse({
              id: assetId,
              originalFilename: readRes.originalFilename.slice(0, 200),
              format: readRes.inspected.format,
              ext: readRes.inspected.ext,
              mimeType: readRes.inspected.mimeType,
              width: readRes.inspected.width,
              height: readRes.inspected.height,
              byteSize: readRes.inspected.byteSize,
              originalSha256: readRes.inspected.sha256,
              publicSha256: null,
              altText: defaultAlt.slice(0, 200),
              usageRole: opts.usageRole ?? 'item_photo',
              publicApproved: opts.publicApproved ?? true,
              sameNameNotice: sameNameDiffHash
                ? `与已有图片「${sameNameDiffHash.originalFilename}」（${sameNameDiffHash.id}）同名但内容不同，已并存保留，未覆盖原图。`
                : null,
              duplicateOfAssetId: dupByHash ? dupByHash.id : null,
              hotspots: [],
              createdAt: iso,
            });
            imported.push(record);
          } catch (err) {
            if (err instanceof AssetValidationError && err.code === 'WRITE_INTERRUPTED') {
              throw err; // 触发整批中断恢复清理
            }
            errors.push({
              filename: rawBase,
              code: err instanceof AssetValidationError ? err.code : 'IMPORT_ERROR',
              reason: err instanceof Error ? err.message : String(err),
            });
          }
        }

        if (imported.length === 0) {
          return {
            cancelled: false,
            imported: [],
            errors,
            workspace: await this.toWorkspaceView(stored),
          };
        }

        const prevSnap = makeSnapshotFromRecord(cur, `导入 ${imported.length} 张素材前`, iso);
        const next: SiteContentRecord = {
          ...cur,
          enabled: true,
          contentVersion: cur.contentVersion + 1,
          assets: [...cur.assets, ...imported],
          historySnapshots: pushSnapshot(cur.historySnapshots, prevSnap),
          updatedAt: iso,
        };
        const saved = await this.commitLocked(store, stored.revision, next, 'site_content_import_assets');
        await this.notifyKeyFactChanged(`新增了 ${imported.length} 张图片素材`);
        return {
          cancelled: false,
          imported,
          errors,
          workspace: await this.toWorkspaceView(saved),
        };
      } catch (batchErr) {
        for (const item of writtenFilesToRollback) {
          await removeStoredAssetFiles(this.projectRoot, item.assetId, item.ext).catch(() => undefined);
        }
        throw batchErr;
      }
    });
  }

  /**
   * APP-08 / APP-30：经系统选择框或给定源路径无损替换已有照片素材，保持全部条目/展示位/推广稿引用不断裂，
   * 若原图含有定位点，自动将定位点全部置为 `needsReviewAfterReplace: true` 提醒重新核对位置。
   */
  async replaceAssetFromDialog(
    assetId: string,
    now: Date = new Date(),
  ): Promise<{ cancelled: boolean; replacedAsset: MediaAssetRecord | null; workspace: SiteContentWorkspaceView }> {
    if (!this.pickImageFiles) {
      throw new Error('当前环境未提供系统图片选择对话框。');
    }
    const picked = await this.pickImageFiles();
    if (!picked || !picked[0]) {
      return { cancelled: true, replacedAsset: null, workspace: await this.getWorkspace(now) };
    }
    return this.replaceAssetFromPath(assetId, picked[0], now);
  }

  async replaceAssetFromPath(
    assetId: string,
    newSourcePath: string,
    now: Date = new Date(),
  ): Promise<{ cancelled: boolean; replacedAsset: MediaAssetRecord | null; workspace: SiteContentWorkspaceView }> {
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const oldIdx = cur.assets.findIndex((a) => a.id === assetId);
      if (oldIdx < 0) throw new Error(`找不到要替换的图片素材：${assetId}`);
      const oldAsset = cur.assets[oldIdx]!;
      const iso = now.toISOString();

      const readRes = await readExternalImageSafely(newSourcePath);
      const cleanSlug = readRes.originalFilename
        .replace(/\.[a-z0-9]+$/i, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 20) || 'img';
      const newAssetId = `asset-${cleanSlug}-${readRes.inspected.sha256.slice(0, 8)}-${(cur.assets.length + 1).toString(36)}r`;

      await persistOriginalAssetFile({
        projectRoot: this.projectRoot,
        assetId: newAssetId,
        ext: readRes.inspected.ext,
        buffer: readRes.buffer,
      });

      const replacedRecord: MediaAssetRecord = MediaAssetRecordSchema.parse({
        id: newAssetId,
        originalFilename: readRes.originalFilename.slice(0, 200),
        format: readRes.inspected.format,
        ext: readRes.inspected.ext,
        mimeType: readRes.inspected.mimeType,
        width: readRes.inspected.width,
        height: readRes.inspected.height,
        byteSize: readRes.inspected.byteSize,
        originalSha256: readRes.inspected.sha256,
        publicSha256: null,
        altText: oldAsset.altText,
        usageRole: oldAsset.usageRole,
        publicApproved: oldAsset.publicApproved,
        sameNameNotice: null,
        duplicateOfAssetId: null,
        hotspots: oldAsset.hotspots.map((h) => ({ ...h, needsReviewAfterReplace: true })),
        createdAt: iso,
      });

      const prevSnap = makeSnapshotFromRecord(cur, `替换图片「${oldAsset.originalFilename}」前`, iso);
      const nextAssets = cur.assets.map((a, i) => (i === oldIdx ? replacedRecord : a));
      const nextItems = cur.items.map((it) =>
        it.assetIds.includes(assetId)
          ? { ...it, assetIds: it.assetIds.map((id) => (id === assetId ? newAssetId : id)), updatedAt: iso }
          : it,
      );
      const nextDrafts = cur.promotionDrafts.map((d) =>
        d.referencedAssetIds.includes(assetId)
          ? { ...d, referencedAssetIds: d.referencedAssetIds.map((id) => (id === assetId ? newAssetId : id)) }
          : d,
      );

      const next: SiteContentRecord = {
        ...cur,
        enabled: true,
        contentVersion: cur.contentVersion + 1,
        assets: nextAssets,
        hotspotShowcaseAssetId: cur.hotspotShowcaseAssetId === assetId ? newAssetId : cur.hotspotShowcaseAssetId,
        items: nextItems,
        promotionDrafts: nextDrafts,
        historySnapshots: pushSnapshot(cur.historySnapshots, prevSnap),
        updatedAt: iso,
      };
      const saved = await this.commitLocked(store, stored.revision, next, 'site_content_replace_asset');
      await this.notifyKeyFactChanged(`替换了图片素材「${oldAsset.originalFilename} → ${replacedRecord.originalFilename}」`);
      return {
        cancelled: false,
        replacedAsset: replacedRecord,
        workspace: await this.toWorkspaceView(saved),
      };
    });
  }

  async updateAssetMeta(
    input: {
      assetId: string;
      altText?: string;
      publicApproved?: boolean;
      usageRole?: MediaAssetRecord['usageRole'];
      setAsHotspotShowcase?: boolean;
    },
    now: Date = new Date(),
  ): Promise<SiteContentWorkspaceView> {
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const target = cur.assets.find((a) => a.id === input.assetId);
      if (!target) throw new Error(`找不到素材：${input.assetId}`);
      const iso = now.toISOString();

      let nextAssets = cur.assets.map((a) =>
        a.id === input.assetId
          ? {
              ...a,
              ...(input.altText !== undefined && input.altText.trim()
                ? { altText: input.altText.trim().slice(0, 200) }
                : {}),
              ...(input.publicApproved !== undefined ? { publicApproved: input.publicApproved } : {}),
              ...(input.usageRole !== undefined ? { usageRole: input.usageRole } : {}),
            }
          : a,
      );

      let nextShowcaseId = cur.hotspotShowcaseAssetId;
      if (input.setAsHotspotShowcase === true) {
        // 若从旧可点图替换为另一张新图，将旧图上的热点复制到新图并置位 needsReviewAfterReplace: true（APP-30）
        if (cur.hotspotShowcaseAssetId && cur.hotspotShowcaseAssetId !== input.assetId) {
          const prevShowcase = cur.assets.find((a) => a.id === cur.hotspotShowcaseAssetId);
          if (prevShowcase && prevShowcase.hotspots.length > 0) {
            nextAssets = nextAssets.map((a) =>
              a.id === input.assetId && a.hotspots.length === 0
                ? {
                    ...a,
                    hotspots: prevShowcase.hotspots.map((h) => ({
                      ...h,
                      needsReviewAfterReplace: true,
                    })),
                  }
                : a.id === input.assetId
                  ? {
                      ...a,
                      hotspots: a.hotspots.map((h) => ({ ...h, needsReviewAfterReplace: true })),
                    }
                  : a,
            );
          }
        }
        nextShowcaseId = input.assetId;
      } else if (input.setAsHotspotShowcase === false && cur.hotspotShowcaseAssetId === input.assetId) {
        nextShowcaseId = null;
      }

      const next: SiteContentRecord = {
        ...cur,
        enabled: true,
        contentVersion: cur.contentVersion + 1,
        assets: nextAssets,
        hotspotShowcaseAssetId: nextShowcaseId,
        updatedAt: iso,
      };
      const saved = await this.commitLocked(store, stored.revision, next, 'site_content_update_asset');
      await this.notifyKeyFactChanged(`更新了图片素材「${target.originalFilename}」权限或用途`);
      return this.toWorkspaceView(saved);
    });
  }

  /**
   * APP-30：在任意图片上新增、编辑、删除或重核确认比例定位标记（按 0..1 图像比例保存）。
   */
  async setAssetHotspots(
    input: {
      assetId: string;
      hotspots: ImageHotspot[];
      setAsHotspotShowcase?: boolean;
    },
    now: Date = new Date(),
  ): Promise<SiteContentWorkspaceView> {
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const target = cur.assets.find((a) => a.id === input.assetId);
      if (!target) throw new Error(`找不到目标图片素材：${input.assetId}`);

      const validatedHotspots = input.hotspots.map((h) => ImageHotspotSchema.parse(h));
      const seenIds = new Set<string>();
      for (const h of validatedHotspots) {
        if (seenIds.has(h.id)) throw new Error(`图片定位标记 ID 重复：${h.id}`);
        seenIds.add(h.id);
        if (h.linkedItemId && !cur.items.some((it) => it.id === h.linkedItemId)) {
          throw new Error(`定位标记「${h.label}」关联的内容条目不存在：${h.linkedItemId}`);
        }
      }

      const iso = now.toISOString();
      const prevSnap = makeSnapshotFromRecord(cur, `更新图片「${target.originalFilename}」定位点前`, iso);
      const nextAssets = cur.assets.map((a) =>
        a.id === input.assetId ? { ...a, hotspots: validatedHotspots } : a,
      );
      const nextShowcaseId =
        input.setAsHotspotShowcase === true
          ? input.assetId
          : input.setAsHotspotShowcase === false && cur.hotspotShowcaseAssetId === input.assetId
            ? null
            : cur.hotspotShowcaseAssetId ?? (validatedHotspots.length > 0 ? input.assetId : null);

      const next: SiteContentRecord = {
        ...cur,
        enabled: true,
        contentVersion: cur.contentVersion + 1,
        assets: nextAssets,
        hotspotShowcaseAssetId: nextShowcaseId,
        historySnapshots: pushSnapshot(cur.historySnapshots, prevSnap),
        updatedAt: iso,
      };
      const saved = await this.commitLocked(store, stored.revision, next, 'site_content_hotspots');
      await this.notifyKeyFactChanged(`更新了图片「${target.originalFilename}」的定位标记`);
      return this.toWorkspaceView(saved);
    });
  }

  async deleteAsset(
    assetId: string,
    opts: { confirmReferencedDelete?: boolean } = {},
    now: Date = new Date(),
  ): Promise<SiteContentWorkspaceView> {
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const target = cur.assets.find((a) => a.id === assetId);
      if (!target) throw new Error(`找不到要删除的图片素材：${assetId}`);

      const affectedItems = cur.items.filter((i) => i.assetIds.includes(assetId));
      const affectedDrafts = cur.promotionDrafts.filter((d) => d.referencedAssetIds.includes(assetId));
      const isShowcase = cur.hotspotShowcaseAssetId === assetId;
      if ((affectedItems.length > 0 || affectedDrafts.length > 0 || isShowcase) && !opts.confirmReferencedDelete) {
        const refs = [
          ...affectedItems.map((i) => `内容条目「${i.title}」`),
          ...(isShowcase ? ['首页可点定位主图'] : []),
          ...affectedDrafts.map((d) => d.channelLabel),
        ].join('、');
        throw new Error(`该照片正在被 ${refs} 引用。为避免页面缺图，请先替换引用或显式确认解除引用后再删除。`);
      }

      const iso = now.toISOString();
      const prevSnap = makeSnapshotFromRecord(cur, `删除图片「${target.originalFilename}」前`, iso);
      const next: SiteContentRecord = {
        ...cur,
        contentVersion: cur.contentVersion + 1,
        assets: cur.assets.filter((a) => a.id !== assetId),
        hotspotShowcaseAssetId: isShowcase ? null : cur.hotspotShowcaseAssetId,
        items: cur.items.map((it) => ({
          ...it,
          assetIds: it.assetIds.filter((id) => id !== assetId),
        })),
        promotionDrafts: cur.promotionDrafts.map((d) => ({
          ...d,
          referencedAssetIds: d.referencedAssetIds.filter((id) => id !== assetId),
        })),
        historySnapshots: pushSnapshot(cur.historySnapshots, prevSnap),
        updatedAt: iso,
      };
      const saved = await this.commitLocked(store, stored.revision, next, 'site_content_delete_asset');
      await removeStoredAssetFiles(this.projectRoot, target.id, target.ext).catch(() => undefined);
      await this.notifyKeyFactChanged(`删除了图片素材「${target.originalFilename}」`);
      return this.toWorkspaceView(saved);
    });
  }

  /**
   * APP-28 / APP-29：切换“先看内容 / 先看行动”两种布局结构，以及绑定稳定目标的主/副行动按钮。
   * 改按钮文字绝不改变行为；目标不存在或联系区未开启时显式拦截，绝不静默跳联系区。
   */
  async setLayoutAndActions(
    input: {
      layoutVariant?: LayoutVariant;
      sectionOrder?: SiteContentRecord['sectionOrder'];
      primaryAction?: SiteActionButton | null;
      secondaryAction?: SiteActionButton | null;
      styleOverrides?: Partial<SiteStyleOverrides>;
      expectedRevision?: number;
      conflictHintMessage?: string;
    },
    now: Date = new Date(),
  ): Promise<SiteContentWorkspaceView> {
    return this.gate.runTracked(async () => {
      const store = await this.getRecordStore();
      const existing = await store.repo(SITE_CONTENT_COLLECTION).get(this.recordId);
      const currentRevision = existing ? existing.revision : 0;
      if (input.expectedRevision !== undefined && currentRevision !== input.expectedRevision) {
        throw new Error(
          input.conflictHintMessage ??
            '站点页面内容或样式在预览后已发生新的修改；已保留你的最新修改，请重新生成试排预览后再操作。',
          {
            cause: new StateConflictError(
              SITE_CONTENT_COLLECTION.name,
              this.recordId,
              input.expectedRevision,
              currentRevision,
            ),
          },
        );
      }
      const cur = existing ? existing.value : createInitialSiteContentRecord(now);
      const iso = now.toISOString();

      const nextLayout = input.layoutVariant
        ? LayoutVariantSchema.parse(input.layoutVariant)
        : cur.layoutVariant;
      const nextPrimary =
        input.primaryAction !== undefined
          ? input.primaryAction
            ? SiteActionButtonSchema.parse(input.primaryAction)
            : null
          : cur.primaryAction;
      const nextSecondary =
        input.secondaryAction !== undefined
          ? input.secondaryAction
            ? SiteActionButtonSchema.parse(input.secondaryAction)
            : null
          : cur.secondaryAction;

      const validateAction = (act: SiteActionButton | null, roleLabel: string) => {
        if (!act) return;
        if (act.target.kind === 'detail_page') {
          const targetItemId = act.target.itemId;
          const item = cur.items.find((i) => i.id === targetItemId);
          if (!item) {
            throw new Error(`${roleLabel}「${act.label}」指向的详情条目（${targetItemId}）不存在，请重新选择有效内容。`);
          }
          if (item.visibility === 'private_draft' || item.hidden) {
            throw new Error(`${roleLabel}「${act.label}」不能指向私有草稿或已隐藏条目「${item.title}」。`);
          }
        }
        if (act.target.kind === 'contact' && !cur.brief.showPublicContactSection) {
          throw new Error(
            `${roleLabel}「${act.label}」指向联系区块，但当前站点未启用公开联系区；请先开启联系说明或将按钮指向内容/价目/详情页。`,
          );
        }
      };
      validateAction(nextPrimary, '主按钮');
      validateAction(nextSecondary, '副按钮');

      // 若按钮指向某个条目的 detail_page，自动为该条目开启独立详情页生成
      const detailTargetIds = new Set<string>();
      for (const act of [nextPrimary, nextSecondary]) {
        if (act?.target.kind === 'detail_page') detailTargetIds.add(act.target.itemId);
      }
      const nextItems =
        detailTargetIds.size > 0
          ? cur.items.map((it) =>
              detailTargetIds.has(it.id) && !it.hasDetailPage
                ? { ...it, hasDetailPage: true, updatedAt: iso }
                : it,
            )
          : cur.items;

      const defaultOrderForLayout: SiteContentRecord['sectionOrder'] =
        nextLayout === 'content_first'
          ? ['content_list', 'hotspot_showcase', 'pricing', 'arrival_copy']
          : ['pricing', 'hotspot_showcase', 'content_list', 'arrival_copy'];
      const nextOrder =
        input.sectionOrder ??
        (input.layoutVariant && input.layoutVariant !== cur.layoutVariant
          ? defaultOrderForLayout
          : cur.sectionOrder);

      const nextStyle: SiteStyleOverrides = SiteStyleOverridesSchema.parse({
        ...cur.styleOverrides,
        ...(input.styleOverrides ?? {}),
      });

      const prevSnap = makeSnapshotFromRecord(cur, '切换布局或行动按钮前', iso);
      const next: SiteContentRecord = {
        ...cur,
        enabled: true,
        contentVersion: cur.contentVersion + 1,
        items: nextItems,
        layoutVariant: nextLayout,
        sectionOrder: nextOrder,
        primaryAction: nextPrimary,
        secondaryAction: nextSecondary,
        styleOverrides: nextStyle,
        historySnapshots: pushSnapshot(cur.historySnapshots, prevSnap),
        updatedAt: iso,
      };
      const saved = await this.commitLocked(store, currentRevision, next, 'site_content_layout_actions');
      await this.notifyKeyFactChanged('更新了站点布局结构或行动按钮落点');
      return this.toWorkspaceView(saved);
    });
  }

  /**
   * APP-47：调用已连接的真实多模态模型从项目图片原件提取候选条目批次（严禁直接写入正式条目，必须先进入人工核对表）。
   */
  async extractVisionCandidatesFromAsset(
    input: { assetId: string; instruction?: string },
    now: Date = new Date(),
  ): Promise<{ batch: VisionExtractionBatch; workspace: SiteContentWorkspaceView }> {
    let releaseBudget: (() => void) | undefined;
    if (this.budgetGuard) {
      const budgetCheck = await this.budgetGuard.checkBeforeRequest();
      if (!budgetCheck.allowed) {
        throw new Error(budgetCheck.reason ?? '已触达本地月度预算上限，已停止发出云端识图请求。');
      }
      releaseBudget = budgetCheck.release;
    }
    try {
      if (this.requireDisclosureAccepted) {
        await this.requireDisclosureAccepted();
      }
      if (!this.invokeVisionModel) {
        throw new Error(
          '当前尚未连接支持图片多模态识别（Vision）的模型通道。请在「设置 → AI 与角色」连接多模态模型（如 Gemini 2.5 Flash、GPT-4o-mini 或 Claude Sonnet），或继续使用 CSV 表格与手动录入。',
        );
      }

      return await this.gate.runTracked(async () => {
        const { store, stored } = await this.loadOrCreateLocked(now);
        const cur = stored.value;
        const asset = cur.assets.find((a) => a.id === input.assetId);
        if (!asset) {
          throw new Error(`找不到待识图的照片素材：${input.assetId}`);
        }
        if (!asset.publicApproved) {
          throw new Error(
            '该照片当前标记为「仅本地参考（禁外发）」，主进程已阻止将其发送给外部云端模型。如需云端识图，请先明确开启该照片的外发/公开授权，或改用本地表格与手动录入。',
          );
        }
        const buf = await readStoredOriginalAssetBuffer(this.projectRoot, asset.id, asset.ext);
        if (!buf) {
          throw new Error('找不到该照片的本地持久原件文件，请重新导入照片后再试。');
        }
        // APP-47 隐私红线加固：即使照片已获用户开启 publicApproved，外发给多模态模型前仍强制先剥离 EXIF/GPS/注释等全部隐私元数据块
        const sanitizedBuf = buildSanitizedPublicImageBuffer(buf, asset.format);
        const supportedMime: ModelVisionExtractionInput['image']['mimeType'] =
          asset.mimeType === 'image/jpeg' ||
          asset.mimeType === 'image/webp' ||
          asset.mimeType === 'image/gif'
            ? asset.mimeType
            : 'image/png';

        const res = await this.invokeVisionModel!({
          systemPrompt:
            '你是建站资料识图提取助手。请从用户提供的价目表或服务说明照片中提取真实服务/商品条目，严格只输出 JSON `{"candidates":[{"title":"...","group":"...","priceYuan":"...","summary":"...","confidenceNote":"..."}]}`。若图中明确标明「免费」或「0元」，`priceYuan` 请填 `"免费"`；若图中标为「面议」「待定」或看不清/未标价格，`priceYuan` 必须留空字符串 `""`；营业时间、温馨提示等非服务条目请勿混入；绝对禁止猜测价格或编造图中没有的条目。',
          userPrompt: JSON.stringify({
            siteTitle: cur.brief.siteTitle,
            instruction: input.instruction?.trim() || '如实提取图片中的项目名称、分组、标价（元）与简短说明',
          }),
          image: {
            mimeType: supportedMime,
            base64Data: sanitizedBuf.toString('base64'),
          },
        });
        if (this.budgetGuard) {
          await this.budgetGuard.recordUsage({ estimatedCostCny: 0.02, requests: 1 });
        }

        const parsed = JSON.parse(res.rawJson) as {
          candidates?: Array<{
            title?: unknown;
            group?: unknown;
            priceYuan?: unknown;
            summary?: unknown;
            confidenceNote?: unknown;
          }>;
        };
        const rawList = Array.isArray(parsed.candidates) ? parsed.candidates.slice(0, 50) : [];
        if (rawList.length === 0) {
          throw new Error('模型未能从该图片识别出结构化条目，原稿未做任何改动。');
        }

        const candidates: VisionExtractedCandidate[] = rawList.map((row, idx) => ({
          rowId: `vrow-${idx + 1}`,
          title: typeof row?.title === 'string' ? row.title.trim().slice(0, 120) : '',
          group: typeof row?.group === 'string' ? row.group.trim().slice(0, 60) : '',
          rawPriceYuan:
            typeof row?.priceYuan === 'string' || typeof row?.priceYuan === 'number'
              ? String(row.priceYuan).trim().slice(0, 40)
              : '',
          summary: typeof row?.summary === 'string' ? row.summary.trim().slice(0, 400) : '',
          confidenceNote:
            typeof row?.confidenceNote === 'string' && row.confidenceNote.trim()
              ? row.confidenceNote.trim().slice(0, 240)
              : '请人工核对图中原文与金额',
        }));

        const iso = now.toISOString();
        const batch: VisionExtractionBatch = {
          batchId: createContentEntityId('vbatch'),
          assetId: asset.id,
          originalFilename: asset.originalFilename,
          modelLabel: res.modelLabel.slice(0, 160),
          candidates,
          createdAt: iso,
        };

        const existingBatches = (cur.pendingVisionBatches ?? []).filter((b) => b.assetId !== asset.id);
        const next: SiteContentRecord = {
          ...cur,
          pendingVisionBatches: [...existingBatches, batch].slice(-20),
          updatedAt: iso,
        };
        const saved = await this.commitLocked(store, stored.revision, next, 'site_content_vision_extract_pending');
        return { batch, workspace: await this.toWorkspaceView(saved) };
      });
    } finally {
      releaseBudget?.();
    }
  }

  /**
   * APP-47：提交图片识别人工核对结果，记录「原样采用 / 人工修改 / 人工补录 / 人工剔除」人工核对操作（不冒充客观模型准确率）。
   */
  async commitVisionProofread(
    input: {
      batchId: string;
      verifiedRows: Array<{
        rowId?: string;
        decision: 'accept' | 'discard' | 'added_missed';
        title: string;
        group?: string;
        rawPriceYuan?: string;
        summary?: string;
      }>;
      visibility?: ContentVisibility;
    },
    now: Date = new Date(),
  ): Promise<{ report: VisionProofreadReport; workspace: SiteContentWorkspaceView }> {
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const pending = cur.pendingVisionBatches ?? [];
      const batch = pending.find((b) => b.batchId === input.batchId);
      if (!batch) {
        throw new Error(`找不到待核对的图片识图批次：${input.batchId}`);
      }

      const origById = new Map(batch.candidates.map((c) => [c.rowId, c]));
      const seenRowIds = new Set<string>();
      let exactAcceptedCount = 0;
      const correctedWrongItems: string[] = [];
      const addedMissedItems: string[] = [];
      const discardedExtraItems: string[] = [];
      const rowsToCommit: Array<{
        title: string;
        group: string;
        price: ItemPrice;
        confirmationStatus: ConfirmationStatus;
        summary: string;
        source: ContentItem['source'];
      }> = [];

      const parseHumanVerifiedPrice = (
        rawPrice: string,
      ): { price: ItemPrice; confirmationStatus: ConfirmationStatus } => {
        const clean = rawPrice.trim();
        if (!clean || /^(待定|待确认|未知|面议)$/u.test(clean)) {
          return { price: { kind: 'unconfirmed', ...(clean ? { note: clean.slice(0, 60) } : {}) }, confirmationStatus: 'unconfirmed' };
        }
        if (clean === '0' || /^免费$/u.test(clean)) {
          return { price: { kind: 'free' }, confirmationStatus: 'confirmed' };
        }
        const normalized = clean.replace(/^[¥￥$]/u, '');
        const num = Number(normalized);
        if (!Number.isFinite(num) || num < 0) {
          throw new Error(`核对价格「${clean}」格式无效：请填写非负数字（元）、留空标为待确认，或填 0 标为免费。`);
        }
        if (num === 0) {
          return { price: { kind: 'free' }, confirmationStatus: 'confirmed' };
        }
        return {
          price: { kind: 'amount', currency: 'CNY', amountMinor: Math.round(num * 100) },
          confirmationStatus: 'confirmed',
        };
      };

      for (const row of input.verifiedRows) {
        const rId = row.rowId?.trim() || '';
        if (rId) seenRowIds.add(rId);
        const orig = rId ? origById.get(rId) : undefined;
        const cleanTitle = row.title.trim().slice(0, 120);
        const cleanGroup = (row.group ?? '').trim().slice(0, 60);
        const cleanPrice = (row.rawPriceYuan ?? '').trim().slice(0, 40);
        const cleanSummary = (row.summary ?? '').trim().slice(0, 400);

        if (row.decision === 'discard') {
          discardedExtraItems.push(`${(orig?.title || cleanTitle || rId || '未命名候选').slice(0, 80)}（人工核对剔除）`);
          continue;
        }

        if (!cleanTitle) {
          throw new Error('确认入库的条目名称不能为空；如不需导入该行请切换为「剔除不导入」。');
        }

        const parsedPrice = parseHumanVerifiedPrice(cleanPrice);
        if (row.decision === 'added_missed' || !orig) {
          addedMissedItems.push(`${cleanTitle}（人工核对补录）`);
        } else {
          const diffs: string[] = [];
          if (cleanTitle !== orig.title.trim()) diffs.push(`名称「${orig.title}→${cleanTitle}」`);
          if (cleanGroup !== orig.group.trim()) diffs.push(`分组「${orig.group || '空'}→${cleanGroup || '空'}」`);
          if (cleanPrice !== orig.rawPriceYuan.trim()) {
            diffs.push(`价格「${orig.rawPriceYuan || '空'}→${cleanPrice || '待确认'}」`);
          }
          if (cleanSummary !== orig.summary.trim()) diffs.push('说明已修订');

          if (diffs.length > 0) {
            correctedWrongItems.push(`${cleanTitle}（人工核对修订：${diffs.join('、')}）`.slice(0, 200));
          } else {
            exactAcceptedCount += 1;
          }
        }

        rowsToCommit.push({
          title: cleanTitle,
          group: cleanGroup,
          price: parsedPrice.price,
          confirmationStatus: parsedPrice.confirmationStatus,
          summary: cleanSummary,
          source: row.decision === 'added_missed' || !orig ? 'manual' : 'vision_candidate',
        });
      }

      for (const orig of batch.candidates) {
        if (!seenRowIds.has(orig.rowId)) {
          discardedExtraItems.push(`${(orig.title || orig.rowId).slice(0, 80)}（未勾选导入）`);
        }
      }

      const iso = now.toISOString();
      const prevSnap = makeSnapshotFromRecord(
        cur,
        `人工核对导入图片「${batch.originalFilename}」识别结果前`,
        iso,
      );

      const visibility: ContentVisibility = input.visibility ?? 'public';
      const nextItems = [...cur.items];
      const committedItemIds: string[] = [];
      for (const r of rowsToCommit) {
        const id = createContentEntityId('vitem');
        committedItemIds.push(id);
        nextItems.push(
          ContentItemSchema.parse({
            id,
            kind: 'service_item',
            group: r.group,
            title: r.title,
            summary: r.summary,
            body: r.summary,
            tags: r.group ? [r.group] : [],
            price: r.price,
            assetIds: cur.assets.some((a) => a.id === batch.assetId) ? [batch.assetId] : [],
            hasDetailPage: false,
            copySnippet: null,
            mapSearchQuery: null,
            source: r.source,
            confirmationStatus: r.confirmationStatus,
            visibility,
            hidden: false,
            sortOrder: nextItems.length,
            updatedAt: iso,
          }),
        );
      }

      const report: VisionProofreadReport = {
        batchId: batch.batchId,
        assetId: batch.assetId,
        modelLabel: batch.modelLabel,
        extractedCount: batch.candidates.length,
        exactAcceptedCount,
        correctedWrongItems: correctedWrongItems.slice(0, 50),
        addedMissedItems: addedMissedItems.slice(0, 50),
        discardedExtraItems: discardedExtraItems.slice(0, 50),
        committedItemIds,
        committedAt: iso,
      };

      const next: SiteContentRecord = {
        ...cur,
        enabled: true,
        contentVersion: rowsToCommit.length > 0 ? cur.contentVersion + 1 : cur.contentVersion,
        items: nextItems,
        pendingVisionBatches: pending.filter((b) => b.batchId !== batch.batchId),
        visionProofreadReports: [...(cur.visionProofreadReports ?? []), report].slice(-30),
        historySnapshots: rowsToCommit.length > 0 ? pushSnapshot(cur.historySnapshots, prevSnap) : cur.historySnapshots,
        updatedAt: iso,
      };

      const saved = await this.commitLocked(store, stored.revision, next, 'site_content_vision_proofread_commit');
      if (rowsToCommit.length > 0) {
        await this.notifyKeyFactChanged(`人工核对导入了 ${rowsToCommit.length} 条图片识别资料`);
      }
      return { report, workspace: await this.toWorkspaceView(saved) };
    });
  }

  async cancelVisionBatch(batchId: string, now: Date = new Date()): Promise<SiteContentWorkspaceView> {
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const next: SiteContentRecord = {
        ...cur,
        pendingVisionBatches: (cur.pendingVisionBatches ?? []).filter((b) => b.batchId !== batchId),
        updatedAt: now.toISOString(),
      };
      const saved = await this.commitLocked(store, stored.revision, next, 'site_content_vision_cancel');
      return this.toWorkspaceView(saved);
    });
  }

  /**
   * APP-11 / APP-46：生成或验证受控 AI 内容候选建议（明确区分真实模型、本地规则建议、单列模拟探针）。
   * 严格拦截：超预算、跨项目 ID、模型越界修改未授权字段（如偷改价格）、引用不存在条目。
   */
  async createContentProposal(
    input: {
      sourceKind: ProposalSourceKind;
      targetItemId: string;
      allowedFields: AllowedProposalField[];
      instruction?: string;
      /** 仅供 APP-11 模拟测试探针注入越界/过期回包载荷（强制标记 simulated_probe，绝不混入真实模型记录） */
      simulatedPayload?: {
        forgedProjectId?: string;
        forgedBaseContentVersion?: number;
        changes: {
          targetId: string;
          targetKind?: 'item' | 'action';
          field: string;
          afterValue: string;
          rationale: string;
        }[];
      };
    },
    now: Date = new Date(),
  ): Promise<{ proposal: AiContentProposal; workspace: SiteContentWorkspaceView }> {
    const allowedFields = input.allowedFields.map((f) => AllowedProposalFieldSchema.parse(f));
    if (allowedFields.length === 0) {
      throw new Error('必须至少指定一个允许建议修改的字段范围。');
    }
    if (input.simulatedPayload && input.sourceKind !== 'simulated_probe') {
      throw new Error('注入测试载荷只能使用 simulated_probe 来源标识，禁止冒充真实模型结果。');
    }

    // 真实模型或模拟联网调用前先检查本地预算保护（APP-11 超预算拦截）
    let releaseBudget: (() => void) | undefined;
    if ((input.sourceKind === 'real_model' || input.sourceKind === 'simulated_probe') && this.budgetGuard) {
      const budgetCheck = await this.budgetGuard.checkBeforeRequest();
      if (!budgetCheck.allowed) {
        throw new Error(budgetCheck.reason ?? '已触达本地月度预算上限，已停止继续发出云端请求。');
      }
      releaseBudget = budgetCheck.release;
    }
    try {
      if (input.sourceKind === 'real_model') {
        if (this.requireDisclosureAccepted) {
          await this.requireDisclosureAccepted();
        }
        if (!this.invokeTextModel) {
          throw new Error('当前尚未连接可用的文字生成 AI 通道，请改用「本地规则建议」或先连接 AI 密钥。');
        }
      }

    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const iso = now.toISOString();
      const targetItem = cur.items.find((i) => i.id === input.targetItemId);
      if (!targetItem) {
        throw new Error(`找不到建议目标条目：${input.targetItemId}`);
      }
      if (targetItem.visibility === 'private_draft') {
        throw new Error('该条目属于私有草稿，默认禁止向外部模型发送私有草稿内容。');
      }

      const proposalId = createContentEntityId('prop');
      let modelLabel =
        input.sourceKind === 'template_rule'
          ? '本地模板规则引擎（离线，未使用 AI 模型）'
          : input.sourceKind === 'simulated_probe'
            ? '受控边界模拟探针（仅测试记录，非真实模型）'
            : '已验证云端文字模型';

      let rawChanges: {
        targetId: string;
        targetKind: 'item' | 'action';
        field: string;
        afterValue: string;
        rationale: string;
      }[] = [];

      const effectiveProjectId = input.simulatedPayload?.forgedProjectId ?? this.projectId;
      const effectiveBaseVersion = input.simulatedPayload?.forgedBaseContentVersion ?? cur.contentVersion;

      if (input.sourceKind === 'simulated_probe' && input.simulatedPayload) {
        rawChanges = input.simulatedPayload.changes.map((c) => ({
          targetId: c.targetId,
          targetKind: c.targetKind ?? 'item',
          field: c.field,
          afterValue: c.afterValue,
          rationale: c.rationale,
        }));
      } else if (input.sourceKind === 'template_rule') {
        const cleanSummary =
          targetItem.summary.trim() ||
          `${targetItem.title}：${(input.instruction ?? '清晰说明核心服务内容与适用对象').trim()}`;
        rawChanges = [
          {
            targetId: targetItem.id,
            targetKind: 'item',
            field: allowedFields.includes('summary') ? 'summary' : allowedFields[0]!,
            afterValue: `${cleanSummary.replace(/[。！!]+$/u, '')}（按访客手机首屏阅读优化）。`,
            rationale: '按手机端三行内可读原则精炼摘要，不改动任何价格与未核实资质。',
          },
        ];
      } else {
        // 真实模型调用：仅发送获准公开的当前条目字段，绝不附带私有草稿或密钥
        const res = await this.invokeTextModel!({
          systemPrompt:
            '你是网站文案编辑助手。严格只输出 JSON `{"afterValue":"...","rationale":"..."}`，只润色用户指定字段，严禁编造价格、地址、联系方式或资质承诺。',
          userPrompt: JSON.stringify({
            siteTitle: cur.brief.siteTitle,
            whatWeDo: cur.brief.whatWeDo,
            allowedFields,
            instruction: input.instruction ?? '精炼得更自然易懂，适合手机阅读',
            item: {
              id: targetItem.id,
              title: targetItem.title,
              summary: targetItem.summary,
              body: targetItem.body.slice(0, 1200),
            },
          }),
        });
        modelLabel = res.modelLabel;
        const parsed = JSON.parse(res.rawJson) as { afterValue?: string; rationale?: string };
        const field = allowedFields.includes('summary') ? 'summary' : allowedFields[0]!;
        rawChanges = [
          {
            targetId: targetItem.id,
            targetKind: 'item',
            field,
            afterValue: String(parsed.afterValue ?? targetItem.summary).trim().slice(0, 2000),
            rationale: String(parsed.rationale ?? '按指定方向润色文案').trim().slice(0, 300),
          },
        ];
        if (this.budgetGuard) {
          await this.budgetGuard.recordUsage({ estimatedCostCny: 0.01, requests: 1 });
        }
      }

      // 校验项目身份、字段范围、目标存在性（越界候选记入 blocked 审计记录，绝不进入可应用态）
      let blockReason: string | null = null;
      const validatedChanges: ProposalFieldChange[] = [];

      if (effectiveProjectId !== this.projectId) {
        blockReason = `项目身份不匹配（回包指向 ${effectiveProjectId}，当前项目为 ${this.projectId}），已拒绝采纳。`;
      }

      for (const ch of rawChanges) {
        const parsedField = AllowedProposalFieldSchema.safeParse(ch.field);
        if (!parsedField.success || !allowedFields.includes(parsedField.data)) {
          blockReason ??= `模型建议越界尝试修改未授权字段「${ch.field}」（仅允许：${allowedFields.join('、')}），已自动拦截。`;
          continue;
        }
        if (ch.targetKind === 'item') {
          const item = cur.items.find((i) => i.id === ch.targetId);
          if (!item) {
            blockReason ??= `模型建议引用了不存在的条目 ID「${ch.targetId}」，已自动拦截。`;
            continue;
          }
          const beforeVal =
            parsedField.data === 'title'
              ? item.title
              : parsedField.data === 'summary'
                ? item.summary
                : parsedField.data === 'body'
                  ? item.body
                  : item.tags.join(', ');
          validatedChanges.push({
            targetId: item.id,
            targetKind: 'item',
            field: parsedField.data,
            beforeValue: beforeVal,
            afterValue: ch.afterValue,
            rationale: ch.rationale,
            unconfirmedWarning: /¥|\d+\s*元|免费|认证|专利|第一/.test(ch.afterValue)
              ? '建议文本中出现金额或资质字样，应用前请人工核实真实性。'
              : null,
          });
        } else {
          const act =
            cur.primaryAction?.id === ch.targetId
              ? cur.primaryAction
              : cur.secondaryAction?.id === ch.targetId
                ? cur.secondaryAction
                : null;
          if (!act || parsedField.data !== 'ctaLabel') {
            blockReason ??= `模型建议引用了无效的按钮目标「${ch.targetId}」，已自动拦截。`;
            continue;
          }
          validatedChanges.push({
            targetId: act.id,
            targetKind: 'action',
            field: 'ctaLabel',
            beforeValue: act.label,
            afterValue: ch.afterValue.slice(0, 60),
            rationale: ch.rationale,
            unconfirmedWarning: null,
          });
        }
      }

      if (!blockReason && validatedChanges.length === 0) {
        blockReason = '建议未包含任何有效字段变更。';
      }

      const fallbackChange: ProposalFieldChange = validatedChanges[0] ?? {
        targetId: targetItem.id,
        targetKind: 'item',
        field: allowedFields[0]!,
        beforeValue: targetItem.summary,
        afterValue: targetItem.summary,
        rationale: '已拦截越界建议（未产生有效变更）',
        unconfirmedWarning: null,
      };

      const proposal: AiContentProposal = {
        id: proposalId,
        projectId: effectiveProjectId,
        sourceKind: input.sourceKind,
        modelLabel,
        baseContentVersion: effectiveBaseVersion,
        allowedFields,
        changes: validatedChanges.length > 0 ? validatedChanges : [fallbackChange],
        status: blockReason ? 'blocked' : 'pending',
        blockReason,
        createdAt: iso,
        decidedAt: blockReason ? iso : null,
      };

      const next: SiteContentRecord = {
        ...cur,
        proposals: [...cur.proposals, proposal].slice(-50),
        updatedAt: iso,
      };
      const saved = await this.commitLocked(store, stored.revision, next, 'site_content_create_proposal');
      return {
        proposal,
        workspace: await this.toWorkspaceView(saved),
      };
    });
    } finally {
      releaseBudget?.();
    }
  }

  /**
   * APP-11：对候选建议执行应用（校验版本未过期）、拒绝或撤销。
   */
  async decideContentProposal(
    input: { proposalId: string; decision: 'apply' | 'reject' | 'undo' },
    now: Date = new Date(),
  ): Promise<SiteContentWorkspaceView> {
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const iso = now.toISOString();
      const idx = cur.proposals.findIndex((p) => p.id === input.proposalId);
      if (idx < 0) throw new Error(`找不到建议记录：${input.proposalId}`);
      const prop = cur.proposals[idx]!;

      if (input.decision === 'reject') {
        if (prop.status !== 'pending') {
          throw new Error('只有待确认的候选建议才能执行拒绝。');
        }
        const nextProposals = cur.proposals.map((p, i) =>
          i === idx ? { ...p, status: 'rejected' as const, decidedAt: iso } : p,
        );
        const saved = await this.commitLocked(
          store,
          stored.revision,
          { ...cur, proposals: nextProposals, updatedAt: iso },
          'site_content_reject_proposal',
        );
        return this.toWorkspaceView(saved);
      }

      if (input.decision === 'apply') {
        if (prop.status === 'blocked') {
          throw new Error(prop.blockReason ?? '该建议因越界或校验未通过已被拦截，禁止应用。');
        }
        if (prop.status !== 'pending') {
          throw new Error('该建议已处理，不能重复应用。');
        }
        if (prop.projectId !== this.projectId) {
          throw new Error('建议所属项目身份不匹配，已拒绝应用。');
        }
        if (prop.baseContentVersion !== cur.contentVersion) {
          const staleReason = `建议基于旧版本（v${prop.baseContentVersion}），而当前内容已是最新版本（v${cur.contentVersion}）；为防止旧回包覆盖你的最新修改，已自动拦截。`;
          const blockedProposals = cur.proposals.map((p, i) =>
            i === idx ? { ...p, status: 'blocked' as const, blockReason: staleReason, decidedAt: iso } : p,
          );
          await this.commitLocked(
            store,
            stored.revision,
            { ...cur, proposals: blockedProposals, updatedAt: iso },
            'site_content_stale_proposal_blocked',
          );
          throw new Error(staleReason);
        }

        const prevSnap = makeSnapshotFromRecord(cur, `应用建议（${prop.modelLabel}）前`, iso);
        let nextItems = cur.items.map((it) => ({ ...it }));
        let nextPrimary = cur.primaryAction ? { ...cur.primaryAction } : null;
        let nextSecondary = cur.secondaryAction ? { ...cur.secondaryAction } : null;

        for (const ch of prop.changes) {
          if (!prop.allowedFields.includes(ch.field)) {
            throw new Error(`建议字段 ${ch.field} 超出允许范围。`);
          }
          if (ch.targetKind === 'item') {
            const target = nextItems.find((i) => i.id === ch.targetId);
            if (!target) throw new Error(`建议目标条目已不存在：${ch.targetId}`);
            if (ch.field === 'title') target.title = ch.afterValue.trim().slice(0, 120) || target.title;
            else if (ch.field === 'summary') target.summary = ch.afterValue.trim().slice(0, 400);
            else if (ch.field === 'body') target.body = ch.afterValue.trim().slice(0, 8000);
            else if (ch.field === 'tags') {
              target.tags = ch.afterValue
                .split(/[,，\n]/)
                .map((s) => s.trim())
                .filter(Boolean)
                .slice(0, 12);
            }
            target.updatedAt = iso;
          } else if (ch.field === 'ctaLabel') {
            if (nextPrimary?.id === ch.targetId) nextPrimary.label = ch.afterValue.trim().slice(0, 60);
            if (nextSecondary?.id === ch.targetId) nextSecondary.label = ch.afterValue.trim().slice(0, 60);
          }
        }

        const nextProposals = cur.proposals.map((p, i) =>
          i === idx ? { ...p, status: 'applied' as const, decidedAt: iso } : p,
        );
        const next: SiteContentRecord = {
          ...cur,
          contentVersion: cur.contentVersion + 1,
          items: nextItems,
          primaryAction: nextPrimary,
          secondaryAction: nextSecondary,
          proposals: nextProposals,
          historySnapshots: pushSnapshot(cur.historySnapshots, prevSnap),
          updatedAt: iso,
        };
        const saved = await this.commitLocked(store, stored.revision, next, 'site_content_apply_proposal');
        await this.notifyKeyFactChanged('应用了文案/方案建议');
        return this.toWorkspaceView(saved);
      }

      // undo：将已应用的建议精确还原为应用前的 beforeValue
      if (prop.status !== 'applied') {
        throw new Error('只有已应用的建议才能执行撤销。');
      }
      const prevSnap = makeSnapshotFromRecord(cur, `撤销建议（${prop.id}）前`, iso);
      const nextItems = cur.items.map((it) => ({ ...it }));
      const nextPrimary = cur.primaryAction ? { ...cur.primaryAction } : null;
      const nextSecondary = cur.secondaryAction ? { ...cur.secondaryAction } : null;

      for (const ch of prop.changes) {
        if (ch.targetKind === 'item') {
          const target = nextItems.find((i) => i.id === ch.targetId);
          if (!target) continue;
          if (ch.field === 'title') target.title = ch.beforeValue;
          else if (ch.field === 'summary') target.summary = ch.beforeValue;
          else if (ch.field === 'body') target.body = ch.beforeValue;
          else if (ch.field === 'tags') {
            target.tags = ch.beforeValue
              .split(/[,，\n]/)
              .map((s) => s.trim())
              .filter(Boolean);
          }
          target.updatedAt = iso;
        } else if (ch.field === 'ctaLabel') {
          if (nextPrimary?.id === ch.targetId) nextPrimary.label = ch.beforeValue;
          if (nextSecondary?.id === ch.targetId) nextSecondary.label = ch.beforeValue;
        }
      }

      const nextProposals = cur.proposals.map((p, i) =>
        i === idx ? { ...p, status: 'undone' as const, decidedAt: iso } : p,
      );
      const saved = await this.commitLocked(
        store,
        stored.revision,
        {
          ...cur,
          contentVersion: cur.contentVersion + 1,
          items: nextItems,
          primaryAction: nextPrimary,
          secondaryAction: nextSecondary,
          proposals: nextProposals,
          historySnapshots: pushSnapshot(cur.historySnapshots, prevSnap),
          updatedAt: iso,
        },
        'site_content_undo_proposal',
      );
      await this.notifyKeyFactChanged('撤销了先前应用的建议');
      return this.toWorkspaceView(saved);
    });
  }

  /**
   * APP-36：生成或更新小红书图文与公众号导读双渠道本地草稿（严格仅读取已确认公开内容，未上线绝不编造网址或标“已发”）。
   */
  async generatePromotionDrafts(
    opts: { preserveUserEdited?: boolean } = { preserveUserEdited: true },
    now: Date = new Date(),
  ): Promise<SiteContentWorkspaceView> {
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const iso = now.toISOString();
      const manifest = computeApprovedPublicManifest(cur);
      const releases = (await this.getPublishedReleases?.().catch(() => [])) ?? [];
      const latestOnline = [...releases].reverse().find((r) => r.channel === 'cloudflare_pages' && r.deploymentDomain);
      const latestTag = releases.length > 0 ? releases[releases.length - 1]!.releaseTag : null;

      const honestLinkNote = latestOnline?.deploymentDomain
        ? `关联已登记部署版本 ${latestOnline.releaseTag}（域名 ${latestOnline.deploymentDomain}，发帖前请先实测外网可正常打开）`
        : '内部草稿（当前尚未公网发布，无公开链接；仅保存在本机，不会自动登录或代发到任何平台）';

      const siteTitle = cur.brief.siteTitle || '我的站点';
      const itemLines = manifest.publicItems.slice(0, 6).map((it) => {
        const priceStr = formatItemPriceDisplay(it.price);
        return `• ${it.title}${priceStr ? `（${priceStr}）` : ''}${it.summary ? `：${it.summary}` : ''}`;
      });
      const itemIds = manifest.publicItems.slice(0, 6).map((it) => it.id);
      const assetIds = manifest.publicAssets.slice(0, 6).map((a) => a.id);

      const buildDefaultForChannel = (channel: PromotionChannel): PromotionDraft => {
        if (channel === 'xiaohongshu_note') {
          return {
            id: 'promo-xhs',
            channel: 'xiaohongshu_note',
            channelLabel: '小红书图文草稿',
            headline: `${siteTitle}｜把常问的内容与参考信息整理好了`,
            body: [
              cur.brief.whatWeDo || `整理了「${siteTitle}」的重点内容：`,
              '',
              ...(itemLines.length > 0 ? itemLines : ['• 核心内容已整理就绪，详见站点页面']),
              '',
              cur.brief.arrivalCopyNote ? `说明：${cur.brief.arrivalCopyNote}` : '',
              `（本稿来源于本地内容版本 v${cur.contentVersion}，人工核对后自行复制使用）`,
            ]
              .filter(Boolean)
              .join('\n'),
            referencedItemIds: itemIds,
            referencedAssetIds: assetIds,
            sourceContentVersion: cur.contentVersion,
            sourceReleaseTag: latestTag,
            userEdited: false,
            staleImpactNotice: null,
            status: 'internal_draft',
            honestLinkNote,
            updatedAt: iso,
          };
        }
        return {
          id: 'promo-wechat',
          channel: 'wechat_article_lead',
          channelLabel: '公众号导读草稿',
          headline: `${siteTitle}：给${cur.brief.whoReads || '读者与访客'}的一份清晰指南`,
          body: [
            `导读：${cur.brief.whatWeDo || `欢迎了解 ${siteTitle}。`}`,
            cur.brief.desiredVisitorAction ? `访问建议：${cur.brief.desiredVisitorAction}` : '',
            '',
            '本期重点整理：',
            ...(itemLines.length > 0 ? itemLines : ['• 详见最新整理页面']),
            '',
            '备注：当前为本机保存的导读草稿，未自动外发。',
          ]
            .filter(Boolean)
            .join('\n'),
          referencedItemIds: itemIds,
          referencedAssetIds: assetIds,
          sourceContentVersion: cur.contentVersion,
          sourceReleaseTag: latestTag,
          userEdited: false,
          staleImpactNotice: null,
          status: 'internal_draft',
          honestLinkNote,
          updatedAt: iso,
        };
      };

      const channels: PromotionChannel[] = ['xiaohongshu_note', 'wechat_article_lead'];
      const nextDrafts = channels.map((ch) => {
        const existing = cur.promotionDrafts.find((d) => d.channel === ch);
        if (existing && existing.userEdited && opts.preserveUserEdited !== false) {
          return {
            ...existing,
            honestLinkNote,
          };
        }
        return buildDefaultForChannel(ch);
      });

      const saved = await this.commitLocked(
        store,
        stored.revision,
        {
          ...cur,
          promotionDrafts: nextDrafts,
          updatedAt: iso,
        },
        'site_content_generate_promo_drafts',
      );
      return this.toWorkspaceView(saved);
    });
  }

  async savePromotionDraft(
    input: {
      channel: PromotionChannel;
      headline: string;
      body: string;
      referencedAssetIds?: string[];
      markReadyToCopy?: boolean;
    },
    now: Date = new Date(),
  ): Promise<SiteContentWorkspaceView> {
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const iso = now.toISOString();
      const existing = cur.promotionDrafts.find((d) => d.channel === input.channel);
      const manifest = computeApprovedPublicManifest(cur);
      const approvedAssetSet = new Set(manifest.publicAssets.map((a) => a.id));
      const cleanAssets = (input.referencedAssetIds ?? existing?.referencedAssetIds ?? []).filter((id) =>
        approvedAssetSet.has(id),
      );

      const updatedDraft: PromotionDraft = {
        id: existing?.id ?? (input.channel === 'xiaohongshu_note' ? 'promo-xhs' : 'promo-wechat'),
        channel: input.channel,
        channelLabel: input.channel === 'xiaohongshu_note' ? '小红书图文草稿' : '公众号导读草稿',
        headline: input.headline.trim().slice(0, 120) || '未命名推广草稿',
        body: input.body.trim().slice(0, 5000) || '（空白草稿）',
        referencedItemIds: existing?.referencedItemIds ?? manifest.publicItems.map((i) => i.id).slice(0, 10),
        referencedAssetIds: cleanAssets,
        sourceContentVersion: existing?.sourceContentVersion ?? cur.contentVersion,
        sourceReleaseTag: existing?.sourceReleaseTag ?? null,
        userEdited: true,
        staleImpactNotice: null,
        status: input.markReadyToCopy ? 'ready_to_copy' : 'internal_draft',
        honestLinkNote:
          existing?.honestLinkNote ??
          '内部草稿（当前尚未公网发布，无公开链接；仅保存在本机，不会自动发送）',
        updatedAt: iso,
      };

      const others = cur.promotionDrafts.filter((d) => d.channel !== input.channel);
      const saved = await this.commitLocked(
        store,
        stored.revision,
        {
          ...cur,
          promotionDrafts: [...others, updatedDraft],
          updatedAt: iso,
        },
        'site_content_save_promo_draft',
      );
      return this.toWorkspaceView(saved);
    });
  }

  /**
   * APP-37：三档范围精确恢复（撤销本次修改 / 只恢复版式 / 整版恢复），恢复前可预览会变回去的关键事实。
   */
  async restoreByScope(
    input: { scope: RestoreScopeKind; snapshotId?: string },
    now: Date = new Date(),
  ): Promise<{ appliedDiff: RestoreFactDiffPreview; workspace: SiteContentWorkspaceView }> {
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const iso = now.toISOString();

      const targetSnap = input.snapshotId
        ? cur.historySnapshots.find((s) => s.snapshotId === input.snapshotId)
        : input.scope === 'restore_full_version'
          ? [...cur.historySnapshots].reverse().find((s) => s.releaseTag !== null) ??
            cur.historySnapshots[0]
          : cur.historySnapshots[cur.historySnapshots.length - 1];

      if (!targetSnap) {
        throw new Error('未找到可恢复的历史版本快照。');
      }

      const appliedDiff = computeRestoreDiffFacts(cur, targetSnap, input.scope);
      const remainingSnaps =
        input.scope === 'undo_last_edit' && !input.snapshotId
          ? cur.historySnapshots.slice(0, -1)
          : pushSnapshot(cur.historySnapshots, makeSnapshotFromRecord(cur, `执行${input.scope}恢复前`, iso));

      let next: SiteContentRecord;
      if (input.scope === 'restore_layout_only') {
        // 只恢复版式：绝对不改 brief、items、assets、promotionDrafts
        next = {
          ...cur,
          contentVersion: cur.contentVersion + 1,
          layoutVariant: targetSnap.layoutVariant,
          sectionOrder: [...targetSnap.sectionOrder],
          styleOverrides: structuredClone(targetSnap.styleOverrides),
          historySnapshots: remainingSnaps,
          updatedAt: iso,
        };
      } else {
        // undo_last_edit 或 restore_full_version：恢复事实、条目、版式与动作，同时保留当前 assets 原件与已人工修改的推广稿（标注提示）
        next = {
          ...cur,
          contentVersion: cur.contentVersion + 1,
          brief: structuredClone(targetSnap.brief),
          items: structuredClone(targetSnap.items),
          layoutVariant: targetSnap.layoutVariant,
          sectionOrder: [...targetSnap.sectionOrder],
          primaryAction: structuredClone(targetSnap.primaryAction),
          secondaryAction: structuredClone(targetSnap.secondaryAction),
          styleOverrides: structuredClone(targetSnap.styleOverrides),
          lastChangeImpacts: [],
          historySnapshots: remainingSnaps,
          updatedAt: iso,
        };
      }

      const saved = await this.commitLocked(
        store,
        stored.revision,
        next,
        `site_content_${input.scope}`,
      );
      await this.notifyKeyFactChanged(`执行了恢复操作（${input.scope}）`, {
        ...(next.brief.siteTitle ? { siteName: next.brief.siteTitle } : {}),
        ...(next.brief.whatWeDo ? { whatWeDo: next.brief.whatWeDo } : {}),
      });
      return {
        appliedDiff,
        workspace: await this.toWorkspaceView(saved),
      };
    });
  }

  /**
   * APP-34：解决重生成时的三方手工编辑冲突（选择保留人工修改 `keep_manual` 或采用新生成值 `accept_suggested`）。
   */
  async setManualConflicts(
    conflicts: ManualEditConflict[],
    now: Date = new Date(),
  ): Promise<SiteContentWorkspaceView> {
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const saved = await this.commitLocked(
        store,
        stored.revision,
        {
          ...stored.value,
          manualConflicts: conflicts,
          updatedAt: now.toISOString(),
        },
        'site_content_set_conflicts',
      );
      return this.toWorkspaceView(saved);
    });
  }

  async resolveManualConflict(
    input: { slotKey: string; resolution: 'keep_manual' | 'accept_suggested' },
    now: Date = new Date(),
  ): Promise<SiteContentWorkspaceView> {
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const hit = cur.manualConflicts.find((c) => c.slotKey === input.slotKey);
      if (!hit) throw new Error(`未找到冲突项：${input.slotKey}`);
      const nextConflicts = cur.manualConflicts.map((c) =>
        c.slotKey === input.slotKey ? { ...c, resolution: input.resolution } : c,
      );
      const saved = await this.commitLocked(
        store,
        stored.revision,
        {
          ...cur,
          manualConflicts: nextConflicts,
          updatedAt: now.toISOString(),
        },
        'site_content_resolve_conflict',
      );
      return this.toWorkspaceView(saved);
    });
  }

  /**
   * APP-41：导出脱敏私有项目备份包（包含经营资料、草稿、版式、推广稿与原件照片，严格排除任何 API Key、托管令牌、用户会话与访客私人留言）。
   */
  async exportSanitizedBackup(
    targetZipAbsOverride?: string,
    now: Date = new Date(),
  ): Promise<{ cancelled: boolean; archiveName: string | null; entryCount: number; sha256: string | null }> {
    return this.gate.runTracked(async () => {
      const { stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;

      let targetAbs = targetZipAbsOverride ?? null;
      if (!targetAbs) {
        if (!this.pickBackupSavePath) {
          throw new Error('当前环境未配置系统备份保存对话框。');
        }
        const safeBase = (cur.brief.siteTitle || 'aiss-project')
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'site';
        targetAbs = await this.pickBackupSavePath(`${safeBase}-private-backup.zip`);
      }
      if (!targetAbs) {
        return { cancelled: true, archiveName: null, entryCount: 0, sha256: null };
      }

      // 构建零凭证、零会话、零外部留言的纯净备份清单
      const sanitizedRecord: SiteContentRecord = {
        ...structuredClone(cur),
        // 剥离模型调用记录中的任何外部对话元数据与未核对待定识图批次
        proposals: [],
        pendingVisionBatches: [],
      };

      const assetEntries: { relativePath: string; content: Buffer }[] = [];
      for (const asset of cur.assets) {
        const buf = await readStoredOriginalAssetBuffer(this.projectRoot, asset.id, asset.ext);
        if (!buf) {
          throw new Error(
            `备份中止：找不到素材「${asset.originalFilename}」（${asset.id}）的本地持久原件文件，系统拒绝导出残缺不全的备份包。`,
          );
        }
        const inspected = inspectImageBuffer(buf);
        if (inspected.sha256 !== asset.originalSha256) {
          throw new Error(
            `备份中止：素材「${asset.originalFilename}」（${asset.id}）原件 SHA-256 与记录不一致，已阻止导出损坏备份。`,
          );
        }
        assetEntries.push({
          relativePath: `originals/${asset.id}${asset.ext}`,
          content: buf,
        });
      }

      const entries: { relativePath: string; content: Buffer }[] = [
        {
          relativePath: 'aiss-backup-v3.json',
          content: Buffer.from(
            JSON.stringify(
              {
                backupFormat: 'aiss-sanitized-project-backup-v3',
                exportedAt: now.toISOString(),
                excludesSecretsAndSessions: true,
                excludesVisitorMessages: true,
                siteContent: sanitizedRecord,
              },
              null,
              2,
            ),
            'utf8',
          ),
        },
        ...assetEntries,
      ];

      const zip = buildDeterministicZip(entries);
      await writeWorktreeBinaryFile(targetAbs, zip.buffer);
      return {
        cancelled: false,
        archiveName: path.basename(targetAbs),
        entryCount: zip.entryCount,
        sha256: zip.sha256,
      };
    });
  }

  /**
   * APP-41：在新测试项目内恢复脱敏私有项目副本并立即可继续编辑。
   */
  async restoreSanitizedBackup(
    sourceZipAbsOverride?: string,
    now: Date = new Date(),
    opts: { allowOverwriteExisting?: boolean } = {},
  ): Promise<{ cancelled: boolean; restoredItemCount: number; restoredAssetCount: number; workspace: SiteContentWorkspaceView }> {
    let sourceAbs = sourceZipAbsOverride ?? null;
    if (!sourceAbs) {
      if (!this.pickBackupOpenPath) {
        throw new Error('当前环境未配置系统备份文件选择对话框。');
      }
      sourceAbs = await this.pickBackupOpenPath();
    }
    if (!sourceAbs) {
      return {
        cancelled: true,
        restoredItemCount: 0,
        restoredAssetCount: 0,
        workspace: await this.getWorkspace(now),
      };
    }

    const st = await fs.lstat(sourceAbs);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 60 * 1024 * 1024) {
      throw new Error('备份文件不是普通文件或超出 60 MB 安全上限。');
    }
    const zipBuf = await fs.readFile(sourceAbs);
    const entries = inspectDeterministicZip(zipBuf);
    const manifestEntry = entries.find((e) => e.relativePath === 'aiss-backup-v3.json');
    if (!manifestEntry) {
      throw new Error('备份包缺少 aiss-backup-v3.json 清单，无法恢复。');
    }

    const parsedJson = JSON.parse(manifestEntry.content.toString('utf8')) as {
      backupFormat?: string;
      siteContent?: unknown;
    };
    if (parsedJson.backupFormat !== 'aiss-sanitized-project-backup-v3') {
      throw new Error('不支持的备份包格式版本。');
    }
    const validatedContent = SiteContentRecordSchema.parse(parsedJson.siteContent);

    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const isNonBlankTarget =
        cur.enabled || cur.items.length > 0 || cur.assets.length > 0 || Boolean(cur.brief.siteTitle.trim());
      if (isNonBlankTarget && opts.allowOverwriteExisting !== true) {
        throw new Error(
          '当前项目已包含经营资料或照片素材。为防止误覆盖既有项目，请先新建一个空白网站项目后再恢复备份包（或显式确认覆盖）。',
        );
      }

      // 第一阶段：先完整校验全部引用素材原件齐备且 SHA-256 一致，杜绝半截恢复或悬空引用
      const verifiedAssetsToPersist: Array<{ assetId: string; ext: MediaAssetRecord['ext']; buffer: Buffer }> = [];
      for (const asset of validatedContent.assets) {
        const expectedRel = `originals/${asset.id}${asset.ext}`;
        const assetEntry = entries.find((e) => e.relativePath === expectedRel);
        if (!assetEntry) {
          throw new Error(
            `备份包不完整：缺少已登记素材原件 ${expectedRel}（${asset.originalFilename}），已拒绝恢复，目标项目未做任何改动。`,
          );
        }
        const inspected = inspectImageBuffer(assetEntry.content);
        if (inspected.sha256 !== asset.originalSha256) {
          throw new Error(`备份包中的素材 ${asset.id} SHA-256 校验不一致，已拒绝恢复。`);
        }
        verifiedAssetsToPersist.push({
          assetId: asset.id,
          ext: asset.ext,
          buffer: assetEntry.content,
        });
      }

      // 第二阶段：全部校验通过后再落盘原件与状态记录
      const iso = now.toISOString();
      for (const item of verifiedAssetsToPersist) {
        await persistOriginalAssetFile({
          projectRoot: this.projectRoot,
          assetId: item.assetId,
          ext: item.ext,
          buffer: item.buffer,
        });
      }
      const restoredAssetCount = verifiedAssetsToPersist.length;

      const prevSnap = makeSnapshotFromRecord(stored.value, '导入私有备份副本前', iso);
      const restoredRecord: SiteContentRecord = {
        ...validatedContent,
        enabled: true,
        contentVersion: Math.max(stored.value.contentVersion + 1, validatedContent.contentVersion),
        historySnapshots: pushSnapshot(validatedContent.historySnapshots, prevSnap),
        updatedAt: iso,
      };
      const saved = await this.commitLocked(
        store,
        stored.revision,
        restoredRecord,
        'site_content_restore_backup',
      );
      await this.notifyKeyFactChanged('从私有备份恢复了项目内容', {
        ...(restoredRecord.brief.siteTitle ? { siteName: restoredRecord.brief.siteTitle } : {}),
        ...(restoredRecord.brief.whatWeDo ? { whatWeDo: restoredRecord.brief.whatWeDo } : {}),
        ...(restoredRecord.brief.whoReads ? { whoReads: restoredRecord.brief.whoReads } : {}),
        ...(restoredRecord.brief.desiredVisitorAction
          ? { desiredVisitorAction: restoredRecord.brief.desiredVisitorAction }
          : {}),
      });
      return {
        cancelled: false,
        restoredItemCount: restoredRecord.items.length,
        restoredAssetCount,
        workspace: await this.toWorkspaceView(saved),
      };
    });
  }

  /**
   * 统一零路径渲染层动作分发入口（供 TaskController.siteMutateContent 调用，严格校验未知输入）。
   */
  async executeMutation(rawInput: unknown, now: Date = new Date()): Promise<SiteContentMutationOutcome> {
    if (!rawInput || typeof rawInput !== 'object') {
      throw new Error('无效的内容变更指令。');
    }
    const obj = rawInput as Record<string, unknown>;
    const action = typeof obj.action === 'string' ? obj.action : '';

    const toActionButton = (raw: unknown): SiteActionButton | null | undefined => {
      if (raw === undefined) return undefined;
      if (raw === null) return null;
      if (typeof raw !== 'object') throw new Error('无效的按钮配置。');
      const b = raw as Record<string, unknown>;
      if (b.target && typeof b.target === 'object') {
        return SiteActionButtonSchema.parse({
          id: typeof b.id === 'string' && b.id.trim() ? b.id.trim() : createContentEntityId('cta'),
          label: String(b.label ?? ''),
          target: b.target,
        });
      }
      const targetKind = String(b.targetKind ?? '');
      let target: SiteActionButton['target'];
      if (targetKind === 'section') {
        target = {
          kind: 'section',
          sectionId: (b.sectionId as 'content_list' | 'hotspot_showcase' | 'pricing' | 'arrival_copy') ?? 'content_list',
        };
      } else if (targetKind === 'detail_page') {
        target = { kind: 'detail_page', itemId: String(b.targetItemId ?? '') };
      } else if (targetKind === 'copy_text') {
        target = {
          kind: 'copy_text',
          payload: String(b.copyValue ?? ''),
          toastLabel: typeof b.successHint === 'string' && b.successHint.trim() ? b.successHint.trim() : '已复制',
        };
      } else if (targetKind === 'map_search') {
        target = { kind: 'map_search', query: String(b.mapQuery ?? '') };
      } else if (targetKind === 'contact') {
        target = { kind: 'contact' };
      } else {
        throw new Error(`不支持的按钮目标类型：${targetKind}`);
      }
      return SiteActionButtonSchema.parse({
        id: typeof b.id === 'string' && b.id.trim() ? b.id.trim() : createContentEntityId('cta'),
        label: String(b.label ?? ''),
        target,
      });
    };

    switch (action) {
      case 'save_brief': {
        const workspace = await this.saveBriefQuestions(
          {
            ...(typeof obj.siteTitle === 'string' ? { siteTitle: obj.siteTitle } : {}),
            ...(typeof obj.whatWeDo === 'string' ? { whatWeDo: obj.whatWeDo } : {}),
            ...(typeof obj.whoReads === 'string' ? { whoReads: obj.whoReads } : {}),
            ...(typeof obj.desiredVisitorAction === 'string'
              ? { desiredVisitorAction: obj.desiredVisitorAction }
              : {}),
            ...(typeof obj.showPublicContactSection === 'boolean'
              ? { showPublicContactSection: obj.showPublicContactSection }
              : {}),
            ...(typeof obj.publicContactNotice === 'string'
              ? { publicContactNotice: obj.publicContactNotice }
              : {}),
            ...(typeof obj.arrivalCopyNote === 'string' ? { arrivalCopyNote: obj.arrivalCopyNote } : {}),
            ...(Array.isArray(obj.unconfirmedFacts)
              ? {
                  unconfirmedFacts: obj.unconfirmedFacts.map((f) => {
                    const rec = (f ?? {}) as Record<string, unknown>;
                    return {
                      id: String(rec.id ?? createContentEntityId('fact')),
                      label: String(rec.label ?? ''),
                      draftNote: String(rec.draftNote ?? ''),
                      confirmed: Boolean(rec.confirmed),
                    };
                  }),
                }
              : {}),
          },
          now,
        );
        return { workspace };
      }
      case 'upsert_item': {
        let price: ItemPrice | undefined;
        if (typeof obj.priceKind === 'string') {
          if (obj.priceKind === 'free') price = { kind: 'free' };
          else if (obj.priceKind === 'unconfirmed') {
            price = {
              kind: 'unconfirmed',
              ...(typeof obj.priceNote === 'string' && obj.priceNote.trim() ? { note: obj.priceNote.trim() } : {}),
            };
          } else if (obj.priceKind === 'amount') {
            price = {
              kind: 'amount',
              currency: obj.currency === 'USD' ? 'USD' : 'CNY',
              amountMinor: Number(obj.amountMinor ?? 0),
              ...(typeof obj.priceNote === 'string' && obj.priceNote.trim() ? { unitLabel: obj.priceNote.trim() } : {}),
            };
          } else {
            price = { kind: 'unset' };
          }
        }
        const workspace = await this.upsertItem(
          {
            ...(typeof obj.itemId === 'string' && obj.itemId.trim() ? { id: obj.itemId.trim() } : {}),
            ...(typeof obj.itemKind === 'string' ? { kind: obj.itemKind as ContentItemKind } : {}),
            ...(typeof obj.group === 'string' ? { group: obj.group } : {}),
            title: String(obj.title ?? ''),
            ...(typeof obj.summary === 'string' ? { summary: obj.summary } : {}),
            ...(typeof obj.body === 'string' ? { body: obj.body } : {}),
            ...(Array.isArray(obj.tags) ? { tags: obj.tags.map(String) } : {}),
            ...(price ? { price } : {}),
            ...(Array.isArray(obj.assetIds) ? { assetIds: obj.assetIds.map(String) } : {}),
            ...(typeof obj.hasDetailPage === 'boolean' ? { hasDetailPage: obj.hasDetailPage } : {}),
            ...(obj.copySnippet !== undefined
              ? { copySnippet: obj.copySnippet === null ? null : String(obj.copySnippet) }
              : {}),
            ...(obj.mapSearchQuery !== undefined
              ? { mapSearchQuery: obj.mapSearchQuery === null ? null : String(obj.mapSearchQuery) }
              : {}),
            ...(typeof obj.confirmationStatus === 'string'
              ? { confirmationStatus: obj.confirmationStatus as ConfirmationStatus }
              : {}),
            ...(typeof obj.visibility === 'string'
              ? { visibility: obj.visibility as ContentVisibility }
              : {}),
            ...(typeof obj.hidden === 'boolean' ? { hidden: obj.hidden } : {}),
          },
          now,
        );
        return { workspace };
      }
      case 'delete_item': {
        const workspace = await this.deleteItem(String(obj.itemId ?? ''), now);
        return { workspace };
      }
      case 'reorder_items': {
        const ordered = Array.isArray(obj.orderedIds) ? obj.orderedIds.map(String) : [];
        const workspace = await this.reorderItems(ordered, now);
        return { workspace };
      }
      case 'pick_and_import_images': {
        const res = await this.importImagesFromDialog(
          {
            ...(typeof obj.publicApproved === 'boolean' ? { publicApproved: obj.publicApproved } : {}),
            ...(typeof obj.usageRole === 'string'
              ? { usageRole: obj.usageRole as MediaAssetRecord['usageRole'] }
              : {}),
          },
          now,
        );
        return {
          workspace: res.workspace,
          cancelled: res.cancelled,
          imageImport: { importedCount: res.imported.length, errors: res.errors },
        };
      }
      case 'replace_asset_via_dialog': {
        const res = await this.replaceAssetFromDialog(String(obj.assetId ?? ''), now);
        return { workspace: res.workspace, cancelled: res.cancelled };
      }
      case 'update_asset_meta': {
        const workspace = await this.updateAssetMeta(
          {
            assetId: String(obj.assetId ?? ''),
            ...(typeof obj.altText === 'string' ? { altText: obj.altText } : {}),
            ...(typeof obj.publicApproved === 'boolean' ? { publicApproved: obj.publicApproved } : {}),
            ...(typeof obj.usageRole === 'string'
              ? { usageRole: obj.usageRole as MediaAssetRecord['usageRole'] }
              : {}),
            ...(typeof obj.setAsHotspotShowcase === 'boolean'
              ? { setAsHotspotShowcase: obj.setAsHotspotShowcase }
              : {}),
          },
          now,
        );
        return { workspace };
      }
      case 'set_asset_hotspots': {
        const rawSpots = Array.isArray(obj.hotspots) ? obj.hotspots : [];
        const hotspots = rawSpots.map((s) => {
          const h = (s ?? {}) as Record<string, unknown>;
          return ImageHotspotSchema.parse({
            id: typeof h.id === 'string' && h.id.trim() ? h.id.trim() : createContentEntityId('spot'),
            label: String(h.label ?? ''),
            xRatio: Number(h.xRatio ?? 0.5),
            yRatio: Number(h.yRatio ?? 0.5),
            description:
              typeof h.description === 'string'
                ? h.description
                : typeof h.shortDescription === 'string'
                  ? h.shortDescription
                  : '',
            linkedItemId:
              typeof h.linkedItemId === 'string' && h.linkedItemId.trim() ? h.linkedItemId.trim() : null,
            needsReviewAfterReplace: Boolean(h.needsReviewAfterReplace),
          });
        });
        const workspace = await this.setAssetHotspots(
          {
            assetId: String(obj.assetId ?? ''),
            hotspots,
            ...(typeof obj.setAsHotspotShowcase === 'boolean'
              ? { setAsHotspotShowcase: obj.setAsHotspotShowcase }
              : {}),
          },
          now,
        );
        return { workspace };
      }
      case 'delete_asset': {
        const workspace = await this.deleteAsset(
          String(obj.assetId ?? ''),
          { confirmReferencedDelete: obj.confirmReferencedDelete === true },
          now,
        );
        return { workspace };
      }
      case 'preview_csv': {
        const csvRawText = String(obj.rawCsvText ?? '');
        const csvReport = await this.previewCsvImport(csvRawText, now);
        return { workspace: await this.getWorkspace(now), csvRawText, csvReport };
      }
      case 'pick_and_preview_csv': {
        const res = await this.pickAndPreviewCsvFile(now);
        return {
          workspace: await this.getWorkspace(now),
          cancelled: res.cancelled,
          csvRawText: res.rawText,
          csvReport: res.report,
        };
      }
      case 'commit_csv': {
        const res = await this.commitCsvImport(
          {
            rawCsvText: String(obj.rawCsvText ?? ''),
            validRowsOnly: obj.validRowsOnly === true,
            ...(typeof obj.visibility === 'string'
              ? { visibility: obj.visibility as ContentVisibility }
              : {}),
          },
          now,
        );
        return {
          workspace: res.workspace,
          csvReport: res.report,
          importedCount: res.importedCount,
        };
      }
      case 'set_layout_and_actions': {
        const workspace = await this.setLayoutAndActions(
          {
            ...(typeof obj.layoutVariant === 'string'
              ? { layoutVariant: obj.layoutVariant as LayoutVariant }
              : {}),
            ...(Array.isArray(obj.sectionOrder)
              ? {
                  sectionOrder: obj.sectionOrder as SiteContentRecord['sectionOrder'],
                }
              : {}),
            ...(obj.primaryAction !== undefined ? { primaryAction: toActionButton(obj.primaryAction) ?? null } : {}),
            ...(obj.secondaryAction !== undefined
              ? { secondaryAction: toActionButton(obj.secondaryAction) ?? null }
              : {}),
            ...(obj.styleOverrides && typeof obj.styleOverrides === 'object'
              ? { styleOverrides: obj.styleOverrides as Partial<SiteStyleOverrides> }
              : {}),
            ...(typeof obj.expectedRevision === 'number' && Number.isInteger(obj.expectedRevision)
              ? { expectedRevision: obj.expectedRevision }
              : {}),
          },
          now,
        );
        return { workspace };
      }
      case 'create_proposal': {
        const sourceKind: ProposalSourceKind =
          obj.sourceKind === 'real_model' ? 'real_model' : 'template_rule';
        const allowedFields = Array.isArray(obj.allowedFields)
          ? (obj.allowedFields.map(String) as AllowedProposalField[])
          : (['summary'] as AllowedProposalField[]);
        const res = await this.createContentProposal(
          {
            sourceKind,
            targetItemId: String(obj.itemId ?? ''),
            allowedFields,
            ...(typeof obj.instruction === 'string' ? { instruction: obj.instruction } : {}),
          },
          now,
        );
        return { workspace: res.workspace, proposal: res.proposal };
      }
      case 'decide_proposal': {
        const decision = obj.decision === 'apply' || obj.decision === 'undo' ? obj.decision : 'reject';
        const workspace = await this.decideContentProposal(
          { proposalId: String(obj.proposalId ?? ''), decision },
          now,
        );
        return { workspace };
      }
      case 'generate_promo_drafts': {
        const workspace = await this.generatePromotionDrafts(
          { preserveUserEdited: obj.preserveUserEdited !== false },
          now,
        );
        return { workspace };
      }
      case 'save_promo_draft': {
        const channel: PromotionChannel =
          obj.channel === 'wechat_article_lead' ? 'wechat_article_lead' : 'xiaohongshu_note';
        const workspace = await this.savePromotionDraft(
          {
            channel,
            headline: String(obj.headline ?? ''),
            body: String(obj.body ?? ''),
            ...(Array.isArray(obj.referencedAssetIds)
              ? { referencedAssetIds: obj.referencedAssetIds.map(String) }
              : {}),
            markReadyToCopy: obj.markReadyToCopy === true,
          },
          now,
        );
        return { workspace };
      }
      case 'restore_by_scope': {
        const scope: RestoreScopeKind =
          obj.restoreScope === 'restore_layout_only' || obj.restoreScope === 'restore_full_version'
            ? obj.restoreScope
            : 'undo_last_edit';
        const res = await this.restoreByScope(
          {
            scope,
            ...(typeof obj.snapshotId === 'string' && obj.snapshotId.trim()
              ? { snapshotId: obj.snapshotId.trim() }
              : {}),
          },
          now,
        );
        return { workspace: res.workspace, appliedDiff: res.appliedDiff };
      }
      case 'resolve_manual_conflict': {
        const resolution = obj.resolution === 'accept_suggested' ? 'accept_suggested' : 'keep_manual';
        const workspace = await this.resolveManualConflict(
          { slotKey: String(obj.slotKey ?? ''), resolution },
          now,
        );
        return { workspace };
      }
      case 'export_sanitized_backup': {
        const res = await this.exportSanitizedBackup(undefined, now);
        return {
          workspace: await this.getWorkspace(now),
          cancelled: res.cancelled,
          backupSummary: {
            archiveName: res.archiveName,
            entryCount: res.entryCount,
            sha256: res.sha256,
          },
        };
      }
      case 'restore_sanitized_backup': {
        const res = await this.restoreSanitizedBackup(undefined, now, {
          allowOverwriteExisting: obj.allowOverwriteExisting === true,
        });
        return {
          workspace: res.workspace,
          cancelled: res.cancelled,
          restoredSummary: {
            restoredItemCount: res.restoredItemCount,
            restoredAssetCount: res.restoredAssetCount,
          },
        };
      }
      case 'extract_vision_candidates': {
        const res = await this.extractVisionCandidatesFromAsset(
          {
            assetId: String(obj.assetId ?? ''),
            ...(typeof obj.instruction === 'string' ? { instruction: obj.instruction } : {}),
          },
          now,
        );
        return { workspace: res.workspace, visionBatch: res.batch };
      }
      case 'commit_vision_proofread': {
        const rawRows = Array.isArray(obj.verifiedRows) ? obj.verifiedRows : [];
        const verifiedRows = rawRows.map((r) => {
          const rec = (r ?? {}) as Record<string, unknown>;
          const decision: 'accept' | 'discard' | 'added_missed' =
            rec.decision === 'discard' || rec.decision === 'added_missed' ? rec.decision : 'accept';
          return {
            ...(typeof rec.rowId === 'string' && rec.rowId.trim() ? { rowId: rec.rowId.trim() } : {}),
            decision,
            title: String(rec.title ?? ''),
            ...(typeof rec.group === 'string' ? { group: rec.group } : {}),
            ...(typeof rec.rawPriceYuan === 'string' ? { rawPriceYuan: rec.rawPriceYuan } : {}),
            ...(typeof rec.summary === 'string' ? { summary: rec.summary } : {}),
          };
        });
        const res = await this.commitVisionProofread(
          {
            batchId: String(obj.batchId ?? ''),
            verifiedRows,
            ...(typeof obj.visibility === 'string'
              ? { visibility: obj.visibility as ContentVisibility }
              : {}),
          },
          now,
        );
        return {
          workspace: res.workspace,
          visionReport: res.report,
          importedCount: res.report.committedItemIds.length,
        };
      }
      case 'cancel_vision_batch': {
        const workspace = await this.cancelVisionBatch(String(obj.batchId ?? ''), now);
        return { workspace };
      }
      default:
        throw new Error(`不支持的内容操作类型：${action}`);
    }
  }
}
