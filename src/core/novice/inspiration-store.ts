import fs from 'node:fs/promises';
import path from 'node:path';
import { AppStore, type AppStoreOptions } from '../app/app-store.js';
import {
  RecordStore,
  StateConflictError,
  type CollectionDef,
  type Stored,
} from '../persistence/index.js';
import {
  inspectImageBuffer,
  MAX_SITE_TEXT_FILE_BYTES,
  persistGlobalInspirationAssetFile,
  readExternalImageSafely,
  readGlobalInspirationAssetBuffer,
} from '../persistence/project-assets.js';
import { SerialGate } from '../proc/serial-gate.js';
import { SiteStyleOverridesSchema, type LayoutVariant, type SiteContentRecord, type SiteStyleOverrides } from './content-schema.js';
import type {
  ContentBudgetGuardLike,
  ModelTextGenerationInput,
  SiteContentStore,
  SiteContentWorkspaceView,
} from './content-store.js';
import {
  APPROVED_RESPONSIVE_AUDIT_TOOL_ID,
  buildJustChangeOneTrials,
  buildLocalCuratedInspirationPool,
  buildMixAndMatchTrial,
  buildPersonalizedRecommendations,
  buildPurposeDiscoveryQuery,
  digestPrincipleToTrial,
  digestReferenceImageRegionToTrial,
  discoverPublicGitHubTopN,
  evaluatePinnedResourceUpgrade,
  extractCandidatesFromPastedMaterial,
  fetchPublicInspirationPageSafely,
  isVerifiedImmutableResourceVersion,
  measureContrastRatio,
  rankInspirationLeaderboard,
  runApprovedResponsiveAuditTool,
  type PersonalizedRecommendationItem,
} from './inspiration-engine.js';
import {
  GlobalInspirationLibrarySchema,
  ImageCropBoxSchema,
  InspirationCategorySchema,
  InspirationGlobalMutationInputSchema,
  InspirationProjectMutationInputSchema,
  ProjectInspirationRecordSchema,
  ToolAuditOverflowPageSchema,
  TrialUpgradePinnedResourceOptionsSchema,
  type AestheticDimension,
  type AestheticPreferenceRule,
  type CrossProjectStylePreset,
  type DigestTrialRecord,
  type DiscoveryQuerySnapshot,
  type FieldLockConfig,
  type GlobalInspirationLibrary,
  type ImageCropBox,
  type InspirationCandidate,
  type InspirationCategory,
  type PinnedResourceBinding,
  type PreferenceScope,
  type ProjectInspirationRecord,
  type SerendipityFragment,
  type ToolAuditFinding,
  type ToolAuditOverflowPage,
} from './inspiration-schema.js';

const GLOBAL_INSPIRATION_RECORD_ID = 'global-inspiration-library-v3';
const DISCOVERY_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_REF_PREVIEW_BYTES = 256 * 1024;

export const PROJECT_INSPIRATION_COLLECTION: CollectionDef<ProjectInspirationRecord> = {
  name: 'site-inspiration',
  schemaVersion: 1,
  schema: ProjectInspirationRecordSchema,
};

export const PROJECT_INSPIRATION_AUDIT_OVERFLOW_COLLECTION: CollectionDef<ToolAuditOverflowPage> = {
  name: 'site-inspiration-audit-overflow',
  schemaVersion: 1,
  schema: ToolAuditOverflowPageSchema,
};

const MAX_INLINE_AUDIT_FINDINGS = 2000;
const MAX_OVERFLOW_AUDIT_PAGES = 250;

const DEFAULT_PROJECT_INSPIRATION_ID = 'site-inspiration';
const PROJECT_INSPIRATION_RUN_ID = 'novice-site-inspiration';

function makeInspirationId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

export function createInitialGlobalInspirationLibrary(now: Date = new Date()): GlobalInspirationLibrary {
  const iso = now.toISOString();
  return {
    schemaVersion: 1,
    topN: 10,
    // B04：新用户默认严格处于仅本地库模式（零网络外发），须经灵感库专属联网知情开启后才允许公开检索与链接读取
    onlineDiscoveryMode: 'local_only',
    inspirationOnlineConsentAt: null,
    usableOnlyFilter: false,
    learningPaused: false,
    allowExplorationDirection: true,
    candidates: buildLocalCuratedInspirationPool(iso),
    querySnapshots: [],
    crossProjectStyles: [],
    globalPreferences: [],
    updatedAt: iso,
  };
}

export function createInitialProjectInspirationRecord(now: Date = new Date()): ProjectInspirationRecord {
  return {
    schemaVersion: 1,
    fieldLocks: {
      lockTitle: true,
      lockBody: true,
      lockPhotos: true,
      lockPalette: false,
    },
    projectPreferences: [],
    trials: [],
    pinnedResources: [],
    serendipityFragments: [],
    updatedAt: now.toISOString(),
  };
}

export interface GlobalInspirationView {
  library: GlobalInspirationLibrary;
  activeCategory: InspirationCategory;
  popularLeaderboard: InspirationCandidate[];
  myBookmarks: InspirationCandidate[];
  pendingVerification: InspirationCandidate[];
  latestQuerySnapshot: DiscoveryQuerySnapshot | null;
  referenceImagePreviews: Record<string, string>;
}

export interface GlobalInspirationStoreOptions {
  dataDir: string;
  storeOptions?: AppStoreOptions;
  isDisclosureAccepted?: () => Promise<boolean>;
  pickReferenceImage?: () => Promise<string | null>;
  readApprovedClipboardLink?: () => Promise<string | null>;
  fetchFn?: typeof fetch;
  lookupFn?: (hostname: string) => Promise<string[]>;
}

export class GlobalInspirationStore {
  private readonly dataDir: string;
  private readonly app: AppStore;
  private readonly isDisclosureAccepted: (() => Promise<boolean>) | undefined;
  private readonly pickReferenceImage: (() => Promise<string | null>) | undefined;
  private readonly readApprovedClipboardLink: (() => Promise<string | null>) | undefined;
  private readonly fetchFn: typeof fetch | undefined;
  private readonly lookupFn: ((hostname: string) => Promise<string[]>) | undefined;
  private readonly gate = new SerialGate();

  constructor(opts: GlobalInspirationStoreOptions) {
    this.dataDir = opts.dataDir;
    this.app = new AppStore(opts.dataDir, opts.storeOptions ?? {});
    this.isDisclosureAccepted = opts.isDisclosureAccepted;
    this.pickReferenceImage = opts.pickReferenceImage;
    this.readApprovedClipboardLink = opts.readApprovedClipboardLink;
    this.fetchFn = opts.fetchFn;
    this.lookupFn = opts.lookupFn;
  }

  private sanitizeLibrary(raw: Record<string, unknown> | null, now: Date): GlobalInspirationLibrary {
    if (!raw) return createInitialGlobalInspirationLibrary(now);
    const parsed = GlobalInspirationLibrarySchema.safeParse(raw);
    if (parsed.success) {
      // 确保内置核准基线候选始终存在（不会覆盖用户已加的收藏态）
      const builtins = buildLocalCuratedInspirationPool(parsed.data.updatedAt);
      const existingIds = new Set(parsed.data.candidates.map((c) => c.id));
      const missingBuiltins = builtins.filter((b) => !existingIds.has(b.id));
      if (missingBuiltins.length === 0) return parsed.data;
      return {
        ...parsed.data,
        candidates: [...missingBuiltins, ...parsed.data.candidates].slice(-400),
      };
    }
    return createInitialGlobalInspirationLibrary(now);
  }

  async readLibrary(now: Date = new Date()): Promise<GlobalInspirationLibrary> {
    const raw = await this.app.read(GLOBAL_INSPIRATION_RECORD_ID);
    return this.sanitizeLibrary(raw, now);
  }

  private async updateLibrary(
    mutator: (cur: GlobalInspirationLibrary) => GlobalInspirationLibrary,
    note: string,
    now: Date = new Date(),
  ): Promise<GlobalInspirationLibrary> {
    const saved = await this.app.update(
      GLOBAL_INSPIRATION_RECORD_ID,
      createInitialGlobalInspirationLibrary(now) as unknown as Record<string, unknown>,
      (raw) => {
        const cur = this.sanitizeLibrary(raw, now);
        const next = GlobalInspirationLibrarySchema.parse(mutator(cur));
        return next as unknown as Record<string, unknown>;
      },
      note,
    );
    return this.sanitizeLibrary(saved, now);
  }

  async readReferenceImageBuffer(candidate: InspirationCandidate): Promise<Buffer | null> {
    if (!candidate.referenceAssetId || !candidate.referenceAssetExt) return null;
    return readGlobalInspirationAssetBuffer(
      this.dataDir,
      candidate.referenceAssetId,
      candidate.referenceAssetExt,
    );
  }

  async getView(
    category: InspirationCategory = 'service_pricing',
    now: Date = new Date(),
  ): Promise<GlobalInspirationView> {
    const cat = InspirationCategorySchema.parse(category);
    const lib = await this.readLibrary(now);
    const catSnap =
      [...lib.querySnapshots]
        .reverse()
        .find((s) => s.category === cat && s.usableOnly === lib.usableOnlyFilter) ?? null;

    // M06 机制级解耦：热门榜 100% 仅由当前分类与筛选条件对应的查询快照（DiscoveryQuerySnapshot）生成，
    // 彻底删除对历史候选全库 lib.candidates 重新排名的回退分支，覆盖空结果、缓存命中、分类切换与自定义 Top-N。
    let leaderboardItems: InspirationCandidate[] = [];
    let effectiveSnap: DiscoveryQuerySnapshot | null = catSnap;

    if (catSnap) {
      const snapPoolIds = catSnap.matchedCandidateIds ?? catSnap.leaderboardIds;
      if (snapPoolIds.length === 0) {
        leaderboardItems = [];
      } else {
        const byLibraryId = new Map(lib.candidates.map((c) => [c.id, c]));
        const bySnapshotId = new Map((catSnap.snapshotCandidates ?? []).map((c) => [c.id, c]));
        const resolveSnapItem = (id: string): InspirationCandidate | undefined => {
          const frozen = bySnapshotId.get(id);
          if (!frozen) {
            return undefined;
          }
          const personal = byLibraryId.get(id);
          return {
            ...structuredClone(frozen),
            bookmarked: personal ? personal.bookmarked : frozen.bookmarked,
            userNote: personal ? personal.userNote : frozen.userNote,
          };
        };
        const allPresent = snapPoolIds.every((id) => resolveSnapItem(id) !== undefined);
        if (!allPresent) {
          leaderboardItems = [];
          effectiveSnap = {
            ...catSnap,
            completeness: 'expired_cache',
            completenessPlainNote:
              '历史查询快照缺少冻结候选数据或条目已失效，已直接标记过期（禁止回退混用共享候选库）；请重新检索以刷新榜单。',
            matchedCandidateIds: [],
            snapshotCandidates: [],
            leaderboardIds: [],
          };
        } else {
          const slicedIds = snapPoolIds.slice(0, lib.topN);
          leaderboardItems = slicedIds.map((id) => resolveSnapItem(id)!);
          if (lib.topN !== catSnap.requestedTopN) {
            const isHealthySnap =
              catSnap.completeness === 'complete' || catSnap.completeness === 'shortage';
            const needsMorePages = isHealthySnap && lib.topN > snapPoolIds.length && catSnap.completeness !== 'shortage';
            const adjustedCompleteness = !isHealthySnap
              ? catSnap.completeness
              : needsMorePages
                ? 'partial_results'
                : slicedIds.length < lib.topN
                  ? 'shortage'
                  : 'complete';
            effectiveSnap = {
              ...catSnap,
              requestedTopN: lib.topN,
              completeness: adjustedCompleteness,
              completenessPlainNote: needsMorePages
                ? `当前快照仅缓存了前 ${snapPoolIds.length} 名结果（新设定 Top ${lib.topN}），未混入其他历史记录；点击检索即可分页补齐。`
                : catSnap.completenessPlainNote,
              leaderboardIds: slicedIds,
            };
          }
        }
      }
    }

    const bookmarks = lib.candidates.filter((c) => c.bookmarked);
    const pendingVerification = lib.candidates.filter(
      (c) =>
        c.extractionBucket === 'ambiguous' ||
        c.fetchStatus === 'restricted_needs_supplement' ||
        c.licenseAndCost.commercialRedistributionStatus === 'unverified',
    );

    const referenceImagePreviews: Record<string, string> = {};
    for (const c of lib.candidates) {
      if (c.referenceAssetId && c.referenceAssetExt) {
        const buf = await this.readReferenceImageBuffer(c);
        if (buf && buf.length <= MAX_REF_PREVIEW_BYTES) {
          const mime =
            c.referenceAssetExt === '.png'
              ? 'image/png'
              : c.referenceAssetExt === '.jpg'
                ? 'image/jpeg'
                : c.referenceAssetExt === '.webp'
                  ? 'image/webp'
                  : 'image/gif';
          referenceImagePreviews[c.id] = `data:${mime};base64,${buf.toString('base64')}`;
        }
      }
    }

    return {
      library: lib,
      activeCategory: cat,
      popularLeaderboard: leaderboardItems,
      myBookmarks: bookmarks,
      pendingVerification,
      latestQuerySnapshot: effectiveSnap,
      referenceImagePreviews,
    };
  }

  async updateSettings(
    patch: {
      topN?: number;
      onlineDiscoveryMode?: 'local_only' | 'consented_online';
      usableOnlyFilter?: boolean;
      learningPaused?: boolean;
      allowExplorationDirection?: boolean;
    },
    category: InspirationCategory = 'service_pricing',
    now: Date = new Date(),
  ): Promise<GlobalInspirationView> {
    await this.gate.run(async () => {
      await this.updateLibrary(
        (cur) => ({
          ...cur,
          ...(patch.topN !== undefined
            ? { topN: Math.max(1, Math.min(100, Math.floor(patch.topN))) }
            : {}),
          ...(patch.onlineDiscoveryMode !== undefined
            ? {
                onlineDiscoveryMode: patch.onlineDiscoveryMode,
                inspirationOnlineConsentAt:
                  patch.onlineDiscoveryMode === 'consented_online'
                    ? cur.inspirationOnlineConsentAt ?? now.toISOString()
                    : cur.inspirationOnlineConsentAt ?? null,
              }
            : {}),
          ...(patch.usableOnlyFilter !== undefined
            ? { usableOnlyFilter: Boolean(patch.usableOnlyFilter) }
            : {}),
          ...(patch.learningPaused !== undefined
            ? { learningPaused: Boolean(patch.learningPaused) }
            : {}),
          ...(patch.allowExplorationDirection !== undefined
            ? { allowExplorationDirection: Boolean(patch.allowExplorationDirection) }
            : {}),
          updatedAt: now.toISOString(),
        }),
        'inspiration_update_settings',
        now,
      );
    });
    return this.getView(category, now);
  }

  /**
   * APP-12 / APP-13 / APP-14：触发分类发现。
   * - 未同意联网说明或设为 `local_only` 时严格零网络请求，只用本地库；
   * - 同一查询命中未过期缓存时直接复用，不反复请求；缓存已过期且离线时如实标明 `expired_cache`。
   */
  async discoverCategory(
    opts: {
      category: InspirationCategory;
      topN?: number;
      usableOnly?: boolean;
      language?: string | null;
      forceRefresh?: boolean;
    },
    now: Date = new Date(),
  ): Promise<GlobalInspirationView> {
    const cat = InspirationCategorySchema.parse(opts.category);
    return this.gate.run(async () => {
      const curLib = await this.readLibrary(now);
      const effectiveTopN =
        opts.topN !== undefined ? Math.max(1, Math.min(100, Math.floor(opts.topN))) : curLib.topN;
      const effectiveUsableOnly =
        opts.usableOnly !== undefined ? Boolean(opts.usableOnly) : curLib.usableOnlyFilter;
      const lang = opts.language?.trim() || null;
      const queryKey = `${cat}|usable:${effectiveUsableOnly ? '1' : '0'}|lang:${(lang ?? 'all').toLowerCase()}`;
      const purpose = buildPurposeDiscoveryQuery(cat);
      const iso = now.toISOString();

      const disclosureOk = this.isDisclosureAccepted ? await this.isDisclosureAccepted() : true;
      const dedicatedInspirationConsentOk =
        curLib.onlineDiscoveryMode === 'consented_online' &&
        Boolean(curLib.inspirationOnlineConsentAt);
      if (!disclosureOk || !dedicatedInspirationConsentOk) {
        const offlinePool = curLib.candidates.filter(
          (c) => c.originKind === 'local_curated' || c.originKind === 'test_fixture',
        );
        const localRanked = rankInspirationLeaderboard(offlinePool, {
          category: cat,
          topN: effectiveTopN,
          usableOnly: effectiveUsableOnly,
          language: lang,
        });
        const localById = new Map(offlinePool.map((c) => [c.id, c]));
        const snap: DiscoveryQuerySnapshot = {
          queryKey,
          category: cat,
          purposeKeywords: purpose.purposeKeywords,
          requestedTopN: effectiveTopN,
          usableOnly: effectiveUsableOnly,
          languageFilter: lang,
          completeness: 'local_only',
          completenessPlainNote: !dedicatedInspirationConsentOk
            ? '当前处于「仅本地库模式」（尚未开启灵感库公开检索授权），未发出任何外部网络请求，仅从本地核准库匹配。'
            : '当前尚未确认应用外发告知，未发出任何外部请求，仅从本地核准库检索。',
          originKind: 'local_curated',
          pagesFetched: 0,
          totalMatchedCount: localRanked.totalMatchedUniqueRepos,
          matchedCandidateIds: localRanked.allDedupedIds,
          snapshotCandidates: localRanked.allDedupedIds
            .map((id) => localById.get(id))
            .filter((x): x is InspirationCandidate => x !== undefined)
            .map((x) => structuredClone(x)),
          leaderboardIds: localRanked.ranked.map((c) => c.id),
          fetchedAt: iso,
          expiresAt: new Date(now.getTime() + DISCOVERY_CACHE_TTL_MS).toISOString(),
        };
        await this.updateLibrary(
          (c) => ({
            ...c,
            topN: effectiveTopN,
            usableOnlyFilter: effectiveUsableOnly,
            querySnapshots: [...c.querySnapshots.filter((s) => s.queryKey !== queryKey), snap].slice(-40),
            updatedAt: iso,
          }),
          'inspiration_discover_local_only',
          now,
        );
        return this.getView(cat, now);
      }

      const existingSnap = [...curLib.querySnapshots].reverse().find((s) => s.queryKey === queryKey);
      const existingSnapById = new Map(
        (existingSnap?.snapshotCandidates ?? []).map((c) => [c.id, c]),
      );
      const existingPoolIds = existingSnap
        ? existingSnap.matchedCandidateIds ?? existingSnap.leaderboardIds
        : [];
      const isReusableCacheStatus =
        existingSnap !== undefined &&
        (existingSnap.completeness === 'complete' ||
          existingSnap.completeness === 'shortage' ||
          existingSnap.completeness === 'partial_results');
      const existingCoversTopN =
        existingSnap !== undefined &&
        (existingPoolIds.length >= effectiveTopN ||
          effectiveTopN <= existingSnap.requestedTopN ||
          existingSnap.completeness === 'shortage' ||
          existingSnap.totalMatchedCount === 0);
      const cacheFresh =
        existingSnap !== undefined &&
        isReusableCacheStatus &&
        existingSnap.originKind !== 'local_curated' &&
        Date.parse(existingSnap.expiresAt) > now.getTime() &&
        existingPoolIds.every((id) => existingSnapById.has(id)) &&
        existingCoversTopN;

      if (cacheFresh && !opts.forceRefresh) {
        // M06：缓存复用严格仅从该次查询快照自身的 matchedCandidateIds 与固化候选切片，且严格保留 partial_results 等原始完整性状态！
        const slicedIds = existingPoolIds.slice(0, effectiveTopN);
        const preservedPartial = existingSnap!.completeness === 'partial_results';
        const completeness: DiscoveryQuerySnapshot['completeness'] = preservedPartial
          ? 'partial_results'
          : slicedIds.length < effectiveTopN
            ? 'shortage'
            : 'complete';
        const completenessPlainNote = preservedPartial
          ? existingSnap!.completenessPlainNote
          : `复用本地有效查询缓存（上次核查 ${existingSnap!.fetchedAt}，未重复发起网络请求，共命中 ${existingSnap!.totalMatchedCount} 项）。`;
        const reusedSnap: DiscoveryQuerySnapshot = {
          ...existingSnap!,
          requestedTopN: effectiveTopN,
          completeness,
          completenessPlainNote,
          originKind:
            existingSnap!.originKind === 'test_fixture' ? 'test_fixture' : 'cached_github_rest',
          matchedCandidateIds: existingPoolIds,
          leaderboardIds: slicedIds,
        };
        await this.updateLibrary(
          (c) => ({
            ...c,
            topN: effectiveTopN,
            usableOnlyFilter: effectiveUsableOnly,
            querySnapshots: [...c.querySnapshots.filter((s) => s.queryKey !== queryKey), reusedSnap].slice(-40),
            updatedAt: iso,
          }),
          'inspiration_discover_cache_hit',
          now,
        );
        return this.getView(cat, now);
      }

      const live = await discoverPublicGitHubTopN({
        category: cat,
        topN: effectiveTopN,
        usableOnly: effectiveUsableOnly,
        language: lang,
        ...(this.fetchFn ? { fetchFn: this.fetchFn } : {}),
        now,
      });

      const fellBackToExpiredCache =
        (live.completeness === 'offline' || live.completeness === 'rate_limited') &&
        live.candidates.length === 0 &&
        Boolean(
          existingSnap &&
            existingSnap.originKind !== 'local_curated' &&
            (existingSnap.completeness === 'complete' ||
              existingSnap.completeness === 'shortage' ||
              existingSnap.completeness === 'partial_results' ||
              existingSnap.completeness === 'expired_cache') &&
            existingPoolIds.every((id) => existingSnapById.has(id)),
        );

      await this.updateLibrary(
        (c) => {
          const map = new Map(c.candidates.map((item) => [item.id, item]));
          for (const incoming of live.candidates) {
            const prev = map.get(incoming.id);
            map.set(
              incoming.id,
              prev
                ? {
                    ...incoming,
                    bookmarked: prev.bookmarked,
                    userNote: prev.userNote || incoming.userNote,
                  }
                : incoming,
            );
          }
          const mergedList = [...map.values()].slice(-400);

          // M06 核心不变量：在线查询快照严格只对本次真实返回的 live.candidates 排名并固化查询时点候选详情（空结果即为 []），
          // 离线/限流失败回退旧快照时严禁刷新 expiresAt 或篡改原始查询时点！
          const liveById = new Map(live.candidates.map((item) => [item.id, item]));
          const liveRanked = rankInspirationLeaderboard(live.candidates, {
            category: cat,
            topN: effectiveTopN,
            usableOnly: effectiveUsableOnly,
            language: lang,
          });
          const snapPoolIds = fellBackToExpiredCache ? existingPoolIds : liveRanked.allDedupedIds;
          const snapCandidates = fellBackToExpiredCache
            ? existingPoolIds
                .map((id) => existingSnapById.get(id))
                .filter((x): x is InspirationCandidate => x !== undefined)
                .map((x) => structuredClone(x))
            : liveRanked.allDedupedIds
                .map((id) => liveById.get(id))
                .filter((x): x is InspirationCandidate => x !== undefined)
                .map((x) => structuredClone(x));
          const snapLeaderboardIds = fellBackToExpiredCache
            ? existingPoolIds.slice(0, effectiveTopN)
            : liveRanked.ranked.map((x) => x.id);
          const isFailedAttempt =
            fellBackToExpiredCache ||
            live.completeness === 'offline' ||
            live.completeness === 'rate_limited';

          const snap: DiscoveryQuerySnapshot = {
            queryKey,
            category: cat,
            purposeKeywords: purpose.purposeKeywords,
            requestedTopN: effectiveTopN,
            usableOnly: effectiveUsableOnly,
            languageFilter: lang,
            completeness: fellBackToExpiredCache ? 'expired_cache' : live.completeness,
            completenessPlainNote: fellBackToExpiredCache
              ? `当前离线或接口限流，展示的是上次同条件查询缓存结果（获取于 ${existingSnap!.fetchedAt}），仅供临时参考。`
              : live.completenessPlainNote,
            originKind: fellBackToExpiredCache ? 'cached_github_rest' : 'live_github_rest',
            pagesFetched: live.pagesFetched,
            totalMatchedCount: fellBackToExpiredCache
              ? existingSnap!.totalMatchedCount
              : liveRanked.totalMatchedUniqueRepos,
            matchedCandidateIds: snapPoolIds,
            snapshotCandidates: snapCandidates,
            leaderboardIds: snapLeaderboardIds,
            fetchedAt: fellBackToExpiredCache ? existingSnap!.fetchedAt : iso,
            expiresAt: fellBackToExpiredCache
              ? existingSnap!.expiresAt
              : isFailedAttempt
                ? iso
                : new Date(now.getTime() + DISCOVERY_CACHE_TTL_MS).toISOString(),
          };
          return {
            ...c,
            topN: effectiveTopN,
            usableOnlyFilter: effectiveUsableOnly,
            candidates: mergedList,
            querySnapshots: [...c.querySnapshots.filter((s) => s.queryKey !== queryKey), snap].slice(-40),
            updatedAt: iso,
          };
        },
        'inspiration_discover_online',
        now,
      );
      return this.getView(cat, now);
    });
  }

  /**
   * 仅供主进程验证或导入固定盲测样本集（严格标记 `originKind: 'test_fixture'`，仅依据本次传入样本生成对应快照，绝不混入其他历史缓存）。
   */
  async seedCandidatesForVerification(
    items: readonly InspirationCandidate[],
    category: InspirationCategory = 'service_pricing',
    now: Date = new Date(),
  ): Promise<GlobalInspirationView> {
    const iso = now.toISOString();
    await this.gate.run(async () => {
      await this.updateLibrary(
        (cur) => {
          const byId = new Map(cur.candidates.map((c) => [c.id, c]));
          for (const it of items) {
            byId.set(it.id, it);
          }
          const touchedCats = new Set<InspirationCategory>([
            InspirationCategorySchema.parse(category),
            ...items.map((i) => i.category),
          ]);
          const nextSnaps = [...cur.querySnapshots];
          for (const tCat of touchedCats) {
            const catSeeded = items.filter((i) => i.category === tCat);
            if (catSeeded.length === 0) continue;
            const purpose = buildPurposeDiscoveryQuery(tCat);
            for (const usableFlag of [false, true]) {
              const qKey = `${tCat}|usable:${usableFlag ? '1' : '0'}|lang:all`;
              const ranked = rankInspirationLeaderboard(catSeeded, {
                category: tCat,
                topN: cur.topN,
                usableOnly: usableFlag,
                language: null,
              });
              const seededById = new Map(catSeeded.map((c) => [c.id, c]));
              const snap: DiscoveryQuerySnapshot = {
                queryKey: qKey,
                category: tCat,
                purposeKeywords: purpose.purposeKeywords,
                requestedTopN: cur.topN,
                usableOnly: usableFlag,
                languageFilter: null,
                completeness: ranked.completeness,
                completenessPlainNote: `固定验证样本快照（${ranked.completenessPlainNote}）`,
                originKind: 'test_fixture',
                pagesFetched: 1,
                totalMatchedCount: ranked.totalMatchedUniqueRepos,
                matchedCandidateIds: ranked.allDedupedIds,
                snapshotCandidates: ranked.allDedupedIds
                  .map((id) => seededById.get(id))
                  .filter((x): x is InspirationCandidate => x !== undefined)
                  .map((x) => structuredClone(x)),
                leaderboardIds: ranked.ranked.map((c) => c.id),
                fetchedAt: iso,
                expiresAt: new Date(now.getTime() + DISCOVERY_CACHE_TTL_MS).toISOString(),
              };
              const filtered = nextSnaps.filter((s) => s.queryKey !== qKey);
              nextSnaps.length = 0;
              nextSnaps.push(...filtered, snap);
            }
          }
          return {
            ...cur,
            candidates: [...byId.values()].slice(-400),
            querySnapshots: nextSnaps.slice(-40),
            updatedAt: iso,
          };
        },
        'inspiration_seed_candidates',
        now,
      );
    });
    return this.getView(category, now);
  }

  /**
   * M01 主进程唯一可信更新登记入口（绝不暴露给 preload / 渲染层 IPC）：
   * 仅由主进程受控目录同步或主进程远端提交校验写入候选的新版本、许可证与变更说明。
   */
  async recordVerifiedCandidateUpdate(
    opts: {
      candidateId: string;
      availableUpdateVersion: string | null;
      pendingUpdateCodeLicense?: string | null;
      pendingUpdateStylePatch?: Partial<SiteStyleOverrides> | null;
      pendingUpdateBreakingNote?: string | null;
    },
    now: Date = new Date(),
  ): Promise<void> {
    if (
      opts.availableUpdateVersion !== null &&
      !isVerifiedImmutableResourceVersion(opts.availableUpdateVersion)
    ) {
      throw new Error(
        `拒绝登记不可核验的资源更新版本号（${opts.availableUpdateVersion}）；仅允许 40 位 commit:<sha> 或正式语义版本。`,
      );
    }
    await this.gate.run(async () => {
      await this.updateLibrary(
        (cur) => ({
          ...cur,
          candidates: cur.candidates.map((c) =>
            c.id === opts.candidateId
              ? {
                  ...c,
                  availableUpdateVersion: opts.availableUpdateVersion,
                  // M01：新更新目标的许可证、样式补丁与破坏性变更说明作为完整不可拆分的单一原子单元整体写入，严禁跨目标版本继承旧补丁！
                  pendingUpdateCodeLicense:
                    opts.availableUpdateVersion === null
                      ? null
                      : opts.pendingUpdateCodeLicense ?? null,
                  pendingUpdateStylePatch:
                    opts.availableUpdateVersion === null
                      ? null
                      : opts.pendingUpdateStylePatch ?? null,
                  pendingUpdateBreakingNote:
                    opts.availableUpdateVersion === null
                      ? null
                      : opts.pendingUpdateBreakingNote ?? null,
                }
              : c,
          ),
          updatedAt: now.toISOString(),
        }),
        'inspiration_record_verified_update',
        now,
      );
    });
  }

  /**
   * APP-15 / B04 / 6.1：纯本地解析用户粘贴的文章正文、设计手记或混合 GitHub 仓库提及。
   * 严格遵守 preload / IPC 零 URL 网络抓取边界：渲染层传入的 `rawText` 绝不触发任何主进程外部 HTTP 请求；
   * 若仅粘贴了单个非 GitHub 网页地址且无正文，直接零请求记录为待补正文线索（可点「补正文」或经主进程剪贴板弹窗确认读取）。
   */
  async importPastedMaterial(
    opts: {
      sourceTitle?: string;
      rawText?: string;
      category?: InspirationCategory;
    },
    now: Date = new Date(),
  ): Promise<{
    view: GlobalInspirationView;
    addedIds: string[];
    mergedDuplicateIds: string[];
    explicitIds: string[];
    ambiguousIds: string[];
    extendedIds: string[];
    restrictedCandidateId: string | null;
  }> {
    const cat = InspirationCategorySchema.parse(opts.category ?? 'service_pricing');
    const iso = now.toISOString();

    return this.gate.run(async () => {
      const effectiveRawText = opts.rawText?.trim() ?? '';
      const effectiveTitle = opts.sourceTitle?.trim() || '用户导入灵感资料';
      const effectiveOrigin = 'user-paste://manual';

      if (!effectiveRawText) {
        throw new Error('请粘贴文章段落、仓库标识或设计说明文字后再提取。');
      }

      if (
        /^https?:\/\/[^\s]+$/i.test(effectiveRawText) &&
        !/^https:\/\/github\.com\/[^/\s]+\/[^/\s]+/i.test(effectiveRawText)
      ) {
        const clueId = makeInspirationId('restricted');
        const clue: InspirationCandidate = {
          id: clueId,
          stableRepoId: null,
          repoSubpath: '',
          title: `${effectiveTitle}（待补正文）`,
          author: '待补正文线索',
          category: cat,
          resourceClass: 'design_principle',
          adaptStatus: 'inspiration_only',
          extractionBucket: 'ambiguous',
          plainImprovementSummary:
            '安全边界保护：文本粘贴框仅执行纯本地提取，不向渲染层传入的外部网址直接发起联网请求；已保留线索，请点击「补正文」粘贴文字，或使用主进程剪贴板确认读取。',
          targetSitePart: 'whole_site',
          suitableFor: '手动粘贴正文或截图说明后提取设计建议。',
          notSuitableFor: '未补充正文前不假装已读。',
          stars: null,
          language: null,
          verifiedVersion: 'clue-v1',
          availableUpdateVersion: null,
          pendingUpdateBreakingNote: null,
          licenseAndCost: {
            codeLicense: 'unverified',
            assetLicense: 'unverified',
            commercialRedistributionStatus: 'unverified',
            serviceCostStatus: 'unknown_cost',
            exitAndMigrationCostNote: '仅保存本地线索记录。',
          },
          originKind: 'user_imported',
          fetchStatus: 'restricted_needs_supplement',
          restrictedBodyNote: '未自动联网抓取该网址，请点击「补正文」粘贴关键段落。',
          supplementedBodyText: null,
          referenceAssetId: null,
          referenceAssetExt: null,
          referenceCropBox: null,
          userNote: '',
          bookmarked: true,
          isPersonalBookmarkOnly: true,
          principleRuleText: null,
          suggestedStylePatch: null,
          approvedToolAdapterId: null,
          quarantinedCommands: [],
          evidenceMentions: [
            {
              sourceTitle: effectiveTitle,
              sourceOrigin: effectiveRawText.slice(0, 280),
              excerpt: '本地粘贴框保留的待补正文线索（零外部网络请求）',
              recordedAt: iso,
            },
          ],
          reversibleScopeNote: '仅线索记录。',
          checkedAt: iso,
        };
        await this.updateLibrary(
          (c) => ({ ...c, candidates: [...c.candidates, clue].slice(-400), updatedAt: iso }),
          'inspiration_save_local_link_clue',
          now,
        );
        return {
          view: await this.getView(cat, now),
          addedIds: [clueId],
          mergedDuplicateIds: [],
          explicitIds: [],
          ambiguousIds: [clueId],
          extendedIds: [],
          restrictedCandidateId: clueId,
        };
      }

      let extractedSummary!: ReturnType<typeof extractCandidatesFromPastedMaterial>;
      await this.updateLibrary(
        (c) => {
          extractedSummary = extractCandidatesFromPastedMaterial({
            sourceTitle: effectiveTitle,
            sourceOrigin: effectiveOrigin,
            rawText: effectiveRawText,
            category: cat,
            existingCandidates: c.candidates,
            now,
          });
          return {
            ...c,
            candidates: extractedSummary.mergedCandidates.slice(-400),
            updatedAt: iso,
          };
        },
        'inspiration_extract_material',
        now,
      );

      return {
        view: await this.getView(cat, now),
        addedIds: extractedSummary.addedIds,
        mergedDuplicateIds: extractedSummary.mergedDuplicateIds,
        explicitIds: extractedSummary.explicitIds,
        ambiguousIds: extractedSummary.ambiguousIds,
        extendedIds: extractedSummary.extendedIds,
        restrictedCandidateId: null,
      };
    });
  }

  /**
   * APP-16 / B04：仅限主进程内部调用（如系统剪贴板读取 + 主进程原生确认框，零渲染层 URL 参数穿越 preload）的受控公开网页读取。
   */
  async importPublicLinkFromMainProcess(
    opts: {
      linkUrl: string;
      sourceTitle?: string;
      category?: InspirationCategory;
    },
    now: Date = new Date(),
  ): Promise<{
    view: GlobalInspirationView;
    addedIds: string[];
    mergedDuplicateIds: string[];
    explicitIds: string[];
    ambiguousIds: string[];
    extendedIds: string[];
    restrictedCandidateId: string | null;
  }> {
    const cat = InspirationCategorySchema.parse(opts.category ?? 'service_pricing');
    const iso = now.toISOString();
    const linkCandidate = opts.linkUrl.trim();
    if (!linkCandidate) {
      throw new Error('未提供有效的公开网页链接。');
    }

    return this.gate.run(async () => {
      const curLib = await this.readLibrary(now);
      let effectiveTitle = opts.sourceTitle?.trim() || '主进程受控读取资料';
      const disclosureOk = this.isDisclosureAccepted ? await this.isDisclosureAccepted() : true;
      const dedicatedInspirationConsentOk =
        curLib.onlineDiscoveryMode === 'consented_online' &&
        Boolean(curLib.inspirationOnlineConsentAt);

      if (!disclosureOk || !dedicatedInspirationConsentOk) {
        const clueId = makeInspirationId('restricted');
        const clue: InspirationCandidate = {
          id: clueId,
          stableRepoId: null,
          repoSubpath: '',
          title: `${effectiveTitle}（待补正文）`,
          author: '受限/离线线索',
          category: cat,
          resourceClass: 'design_principle',
          adaptStatus: 'inspiration_only',
          extractionBucket: 'ambiguous',
          plainImprovementSummary:
            '当前处于仅本地模式或尚未开启灵感库专属联网授权，未发出任何外部请求；已保留来源线索，可随时粘贴正文补充分析。',
          targetSitePart: 'whole_site',
          suitableFor: '手动粘贴正文或截图说明后提取设计建议。',
          notSuitableFor: '未补充正文前不假装已读。',
          stars: null,
          language: null,
          verifiedVersion: 'clue-v1',
          availableUpdateVersion: null,
          pendingUpdateBreakingNote: null,
          licenseAndCost: {
            codeLicense: 'unverified',
            assetLicense: 'unverified',
            commercialRedistributionStatus: 'unverified',
            serviceCostStatus: 'unknown_cost',
            exitAndMigrationCostNote: '仅保存线索记录。',
          },
          originKind: 'user_imported',
          fetchStatus: 'restricted_needs_supplement',
          restrictedBodyNote: '未联网抓取页面原文，请点击「补正文」粘贴关键内容。',
          supplementedBodyText: null,
          referenceAssetId: null,
          referenceAssetExt: null,
          referenceCropBox: null,
          userNote: '',
          bookmarked: true,
          isPersonalBookmarkOnly: true,
          principleRuleText: null,
          suggestedStylePatch: null,
          approvedToolAdapterId: null,
          quarantinedCommands: [],
          evidenceMentions: [
            {
              sourceTitle: effectiveTitle,
              sourceOrigin: linkCandidate.slice(0, 280),
              excerpt: '离线或未开启灵感库联网授权时保留的来源线索',
              recordedAt: iso,
            },
          ],
          reversibleScopeNote: '仅线索记录。',
          checkedAt: iso,
        };
        await this.updateLibrary(
          (c) => ({ ...c, candidates: [...c.candidates, clue].slice(-400), updatedAt: iso }),
          'inspiration_save_offline_clue',
          now,
        );
        return {
          view: await this.getView(cat, now),
          addedIds: [clueId],
          mergedDuplicateIds: [],
          explicitIds: [],
          ambiguousIds: [clueId],
          extendedIds: [],
          restrictedCandidateId: clueId,
        };
      }

      const fetched = await fetchPublicInspirationPageSafely(linkCandidate, {
        ...(this.fetchFn ? { fetchFn: this.fetchFn } : {}),
        ...(this.lookupFn ? { lookupFn: this.lookupFn } : {}),
      });
      if (!fetched.ok) {
        const clueId = makeInspirationId('restricted');
        const clue: InspirationCandidate = {
          id: clueId,
          stableRepoId: null,
          repoSubpath: '',
          title: `${effectiveTitle}（访问受限，可补正文）`,
          author: '受限外部页面',
          category: cat,
          resourceClass: 'design_principle',
          adaptStatus: 'inspiration_only',
          extractionBucket: 'ambiguous',
          plainImprovementSummary: fetched.restrictedReason,
          targetSitePart: 'whole_site',
          suitableFor: '点击「补正文」粘贴你看到的文字或上传截图备注，即可继续提取建议。',
          notSuitableFor: '绝不读取本机浏览器 Cookie，也绝不假装已读受限正文。',
          stars: null,
          language: null,
          verifiedVersion: 'clue-v1',
          availableUpdateVersion: null,
          pendingUpdateBreakingNote: null,
          licenseAndCost: {
            codeLicense: 'unverified',
            assetLicense: 'unverified',
            commercialRedistributionStatus: 'unverified',
            serviceCostStatus: 'unknown_cost',
            exitAndMigrationCostNote: '仅保留来源线索。',
          },
          originKind: 'user_imported',
          fetchStatus: 'restricted_needs_supplement',
          restrictedBodyNote: fetched.restrictedReason,
          supplementedBodyText: null,
          referenceAssetId: null,
          referenceAssetExt: null,
          referenceCropBox: null,
          userNote: '',
          bookmarked: true,
          isPersonalBookmarkOnly: true,
          principleRuleText: null,
          suggestedStylePatch: null,
          approvedToolAdapterId: null,
          quarantinedCommands: [],
          evidenceMentions: [
            {
              sourceTitle: effectiveTitle,
              sourceOrigin: fetched.finalOrigin.slice(0, 280),
              excerpt: fetched.restrictedReason.slice(0, 240),
              recordedAt: iso,
            },
          ],
          reversibleScopeNote: '仅保留线索记录。',
          checkedAt: iso,
        };
        await this.updateLibrary(
          (c) => ({ ...c, candidates: [...c.candidates, clue].slice(-400), updatedAt: iso }),
          'inspiration_save_restricted_clue',
          now,
        );
        return {
          view: await this.getView(cat, now),
          addedIds: [clueId],
          mergedDuplicateIds: [],
          explicitIds: [],
          ambiguousIds: [clueId],
          extendedIds: [],
          restrictedCandidateId: clueId,
        };
      }

      effectiveTitle = opts.sourceTitle?.trim() || fetched.title;
      let extractedSummary!: ReturnType<typeof extractCandidatesFromPastedMaterial>;
      await this.updateLibrary(
        (c) => {
          extractedSummary = extractCandidatesFromPastedMaterial({
            sourceTitle: effectiveTitle,
            sourceOrigin: fetched.finalOrigin,
            rawText: fetched.extractedText,
            category: cat,
            existingCandidates: c.candidates,
            now,
          });
          return {
            ...c,
            candidates: extractedSummary.mergedCandidates.slice(-400),
            updatedAt: iso,
          };
        },
        'inspiration_extract_public_link',
        now,
      );
      return {
        view: await this.getView(cat, now),
        addedIds: extractedSummary.addedIds,
        mergedDuplicateIds: extractedSummary.mergedDuplicateIds,
        explicitIds: extractedSummary.explicitIds,
        ambiguousIds: extractedSummary.ambiguousIds,
        extendedIds: extractedSummary.extendedIds,
        restrictedCandidateId: null,
      };
    });
  }

  async importApprovedClipboardLink(
    opts: {
      sourceTitle?: string;
      category?: InspirationCategory;
    },
    now: Date = new Date(),
  ): Promise<{
    view: GlobalInspirationView;
    cancelled: boolean;
    addedIds?: string[];
    mergedDuplicateIds?: string[];
    explicitIds?: string[];
    ambiguousIds?: string[];
    extendedIds?: string[];
    restrictedCandidateId?: string | null;
  }> {
    if (!this.readApprovedClipboardLink) {
      throw new Error('当前运行环境未启用主进程剪贴板链接确认对话框。');
    }
    const cat = InspirationCategorySchema.parse(opts.category ?? 'service_pricing');
    const approvedHref = await this.readApprovedClipboardLink();
    if (!approvedHref) {
      return { view: await this.getView(cat, now), cancelled: true };
    }
    const res = await this.importPublicLinkFromMainProcess(
      {
        linkUrl: approvedHref,
        ...(opts.sourceTitle ? { sourceTitle: opts.sourceTitle } : {}),
        category: cat,
      },
      now,
    );
    return { ...res, cancelled: false };
  }

  /**
   * APP-16：为受限链接线索补充正文文本，补正文后立即提取候选并合并重复来源。
   */
  async supplementRestrictedBody(
    opts: { candidateId: string; bodyText: string },
    now: Date = new Date(),
  ): Promise<{
    view: GlobalInspirationView;
    addedIds: string[];
    mergedDuplicateIds: string[];
  }> {
    const cleanBody = opts.bodyText.trim();
    if (!cleanBody) throw new Error('补充的正文内容不能为空。');
    const iso = now.toISOString();

    return this.gate.run(async () => {
      let targetCat: InspirationCategory = 'service_pricing';
      let addedIds: string[] = [];
      let mergedDuplicateIds: string[] = [];

      await this.updateLibrary(
        (cur) => {
          const hit = cur.candidates.find((c) => c.id === opts.candidateId);
          if (!hit) throw new Error(`找不到待补正文的线索：${opts.candidateId}`);
          targetCat = hit.category;
          const origin = hit.evidenceMentions[0]?.sourceOrigin ?? 'user-supplement://body';

          const updatedClue: InspirationCandidate = {
            ...hit,
            fetchStatus: 'ok',
            restrictedBodyNote: null,
            supplementedBodyText: cleanBody.slice(0, 8000),
            principleRuleText: cleanBody.slice(0, 900),
            adaptStatus: 'can_trial',
            plainImprovementSummary: `已补充正文并完成解析：${cleanBody.replace(/\s+/g, ' ').slice(0, 120)}`,
            checkedAt: iso,
          };

          const baseList = cur.candidates.map((c) => (c.id === opts.candidateId ? updatedClue : c));
          const extracted = extractCandidatesFromPastedMaterial({
            sourceTitle: hit.title.replace(/（.*?）$/, ''),
            sourceOrigin: origin,
            rawText: cleanBody,
            category: targetCat,
            existingCandidates: baseList,
            now,
          });
          addedIds = extracted.addedIds;
          mergedDuplicateIds = extracted.mergedDuplicateIds;
          return {
            ...cur,
            candidates: extracted.mergedCandidates.slice(-400),
            updatedAt: iso,
          };
        },
        'inspiration_supplement_restricted_body',
        now,
      );

      return {
        view: await this.getView(targetCat, now),
        addedIds,
        mergedDuplicateIds,
      };
    });
  }

  /**
   * APP-17 / APP-20：导入个人参考截图（经主进程系统对话框或受控测试路径），可附带局部裁切框与备注。
   * 个人收藏与截图不占热门榜名额（`isPersonalBookmarkOnly: true`）。
   */
  async importReferenceScreenshotFromDialog(
    opts: {
      title?: string;
      userNote?: string;
      cropBox?: ImageCropBox;
      category?: InspirationCategory;
    } = {},
    now: Date = new Date(),
  ): Promise<{ cancelled: boolean; candidate: InspirationCandidate | null; view: GlobalInspirationView }> {
    const cat = InspirationCategorySchema.parse(opts.category ?? 'gallery_portfolio');
    if (!this.pickReferenceImage) {
      throw new Error('当前环境未提供系统参考图选择对话框。');
    }
    const picked = await this.pickReferenceImage();
    if (!picked) {
      return { cancelled: true, candidate: null, view: await this.getView(cat, now) };
    }
    return this.importReferenceScreenshotFromPath(picked, opts, now);
  }

  async importReferenceScreenshotFromPath(
    sourcePath: string,
    opts: {
      title?: string;
      userNote?: string;
      cropBox?: ImageCropBox;
      category?: InspirationCategory;
    } = {},
    now: Date = new Date(),
  ): Promise<{ cancelled: boolean; candidate: InspirationCandidate | null; view: GlobalInspirationView }> {
    const cat = InspirationCategorySchema.parse(opts.category ?? 'gallery_portfolio');
    const readRes = await readExternalImageSafely(sourcePath);
    const inspected = inspectImageBuffer(readRes.buffer);
    const refAssetId = `refimg-${inspected.sha256.slice(0, 12)}-${Date.now().toString(36)}`;
    await persistGlobalInspirationAssetFile({
      dataDir: this.dataDir,
      assetId: refAssetId,
      ext: inspected.ext,
      buffer: readRes.buffer,
    });

    const crop = opts.cropBox
      ? ImageCropBoxSchema.parse(opts.cropBox)
      : { xRatio: 0, yRatio: 0, widthRatio: 1, heightRatio: 0.5 };
    const iso = now.toISOString();
    const candId = makeInspirationId('refshot');
    const card: InspirationCandidate = {
      id: candId,
      stableRepoId: null,
      repoSubpath: '',
      title: opts.title?.trim() || `参考截图：${readRes.originalFilename}`,
      author: '本人收藏参考图',
      category: cat,
      resourceClass: 'design_principle',
      adaptStatus: 'ready_to_apply',
      extractionBucket: 'explicit',
      plainImprovementSummary:
        opts.userNote?.trim() ||
        `已保存参考图（${inspected.width}×${inspected.height}），可圈选上半部分或任意局部，单独提取留白构图或配色试排。`,
      targetSitePart: 'whole_site',
      suitableFor: '用你自己的真实图文和价格试排局部留白或局部色调，不复制原图素材。',
      notSuitableFor: '参考图原件本身不会进入你的公开网站导出包。',
      stars: null,
      language: null,
      verifiedVersion: 'screenshot-v1',
      availableUpdateVersion: null,
      pendingUpdateBreakingNote: null,
      licenseAndCost: {
        codeLicense: 'personal-reference',
        assetLicense: 'separate_or_restricted',
        commercialRedistributionStatus: 'personal_reference_only',
        serviceCostStatus: 'free_local',
        exitAndMigrationCostNote: '仅提取抽象间距或色彩比例，不外发参考图文件。',
      },
      originKind: 'user_imported',
      fetchStatus: 'ok',
      restrictedBodyNote: null,
      supplementedBodyText: null,
      referenceAssetId: refAssetId,
      referenceAssetExt: inspected.ext,
      referenceCropBox: crop,
      userNote: opts.userNote?.trim().slice(0, 500) || '',
      bookmarked: true,
      isPersonalBookmarkOnly: true,
      principleRuleText: opts.userNote?.trim() || '从参考截图局部提取视觉节奏',
      suggestedStylePatch: null,
      approvedToolAdapterId: null,
      quarantinedCommands: [],
      evidenceMentions: [
        {
          sourceTitle: readRes.originalFilename,
          sourceOrigin: `local-reference://${refAssetId}${inspected.ext}`,
          excerpt: opts.userNote?.trim().slice(0, 200) || '本人上传的局部审美参考截图',
          recordedAt: iso,
        },
      ],
      reversibleScopeNote: '仅试排参数，随时可撤销。',
      checkedAt: iso,
    };

    await this.gate.run(async () => {
      await this.updateLibrary(
        (cur) => ({
          ...cur,
          candidates: [...cur.candidates, card].slice(-400),
          updatedAt: iso,
        }),
        'inspiration_import_reference_screenshot',
        now,
      );
    });
    return {
      cancelled: false,
      candidate: card,
      view: await this.getView(cat, now),
    };
  }

  async toggleBookmark(
    opts: { candidateId: string; bookmarked: boolean; userNote?: string; category?: InspirationCategory },
    now: Date = new Date(),
  ): Promise<GlobalInspirationView> {
    const cat = InspirationCategorySchema.parse(opts.category ?? 'service_pricing');
    await this.gate.run(async () => {
      await this.updateLibrary(
        (cur) => {
          const hit = cur.candidates.find((c) => c.id === opts.candidateId);
          if (!hit) throw new Error(`找不到灵感条目：${opts.candidateId}`);
          return {
            ...cur,
            candidates: cur.candidates.map((c) =>
              c.id === opts.candidateId
                ? {
                    ...c,
                    bookmarked: Boolean(opts.bookmarked),
                    ...(opts.userNote !== undefined ? { userNote: opts.userNote.trim().slice(0, 500) } : {}),
                  }
                : c,
            ),
            updatedAt: now.toISOString(),
          };
        },
        'inspiration_toggle_bookmark',
        now,
      );
    });
    return this.getView(cat, now);
  }

  /**
   * APP-24：将已验证满意的抽象版式组合主动保存为跨项目「我的样式」。
   * 严格剥离原项目的照片、站名、品牌介绍、价格与任何业务文字！
   */
  async saveCrossProjectStyle(
    opts: {
      name: string;
      tags?: string[];
      whyChosen?: string;
      notSuitableFor?: string;
      styleOverrides: SiteStyleOverrides;
      preferredLayoutVariant?: LayoutVariant | null;
      category?: InspirationCategory;
    },
    now: Date = new Date(),
  ): Promise<{ preset: CrossProjectStylePreset; view: GlobalInspirationView }> {
    const name = opts.name.trim().slice(0, 80);
    if (!name) throw new Error('请为「我的样式」填写一个便于识别的名称。');
    const cat = InspirationCategorySchema.parse(opts.category ?? 'service_pricing');
    const iso = now.toISOString();

    const preset: CrossProjectStylePreset = {
      id: makeInspirationId('mystyle'),
      name,
      tags: (opts.tags ?? []).map((t) => t.trim()).filter(Boolean).slice(0, 10),
      whyChosen: (opts.whyChosen ?? '保留已验证舒适的留白与字阶组合').trim().slice(0, 300),
      notSuitableFor: (opts.notSuitableFor ?? '高密度复杂后台表单').trim().slice(0, 300),
      // 仅保留抽象样式令牌，剔除特定项目历史 ID
      styleOverrides: {
        spacingScale: opts.styleOverrides.spacingScale,
        headingHierarchy: opts.styleOverrides.headingHierarchy,
        cardImageRatio: opts.styleOverrides.cardImageRatio,
        motionIntensity: opts.styleOverrides.motionIntensity,
        customPalette: opts.styleOverrides.customPalette
          ? { ...opts.styleOverrides.customPalette }
          : null,
        appliedInspirationIds: [],
      },
      preferredLayoutVariant: opts.preferredLayoutVariant ?? null,
      archived: false,
      createdAt: iso,
    };

    await this.gate.run(async () => {
      await this.updateLibrary(
        (cur) => ({
          ...cur,
          crossProjectStyles: [...cur.crossProjectStyles, preset].slice(-50),
          updatedAt: iso,
        }),
        'inspiration_save_cross_project_style',
        now,
      );
    });
    return { preset, view: await this.getView(cat, now) };
  }

  async deleteCrossProjectStyle(
    styleId: string,
    category: InspirationCategory = 'service_pricing',
    now: Date = new Date(),
  ): Promise<GlobalInspirationView> {
    await this.gate.run(async () => {
      await this.updateLibrary(
        (cur) => ({
          ...cur,
          crossProjectStyles: cur.crossProjectStyles.filter((s) => s.id !== styleId),
          updatedAt: now.toISOString(),
        }),
        'inspiration_delete_cross_project_style',
        now,
      );
    });
    return this.getView(category, now);
  }

  async recordGlobalPreference(rule: AestheticPreferenceRule, now: Date = new Date()): Promise<void> {
    await this.gate.run(async () => {
      await this.updateLibrary(
        (cur) => {
          if (cur.learningPaused) return cur;
          return {
            ...cur,
            globalPreferences: [...cur.globalPreferences, rule].slice(-100),
            updatedAt: now.toISOString(),
          };
        },
        'inspiration_add_global_pref',
        now,
      );
    });
  }

  async clearGlobalPreferences(now: Date = new Date()): Promise<void> {
    await this.gate.run(async () => {
      await this.updateLibrary(
        (cur) => ({ ...cur, globalPreferences: [], updatedAt: now.toISOString() }),
        'inspiration_clear_global_prefs',
        now,
      );
    });
  }

  async executeGlobalMutation(rawInput: unknown, now: Date = new Date()): Promise<{
    view: GlobalInspirationView;
    cancelled?: boolean;
    addedIds?: string[];
    mergedDuplicateIds?: string[];
    explicitIds?: string[];
    ambiguousIds?: string[];
    extendedIds?: string[];
    restrictedCandidateId?: string | null;
    savedPreset?: CrossProjectStylePreset;
  }> {
    // B04 / 6.1：运行时强制 .strict() 校验，拒绝任何未声明或已删除字段（如 publicLinkText / url / path）
    const obj = InspirationGlobalMutationInputSchema.parse(rawInput);
    const action = obj.action;
    const cat = obj.category ?? 'service_pricing';

    switch (action) {
      case 'update_settings': {
        const view = await this.updateSettings(
          {
            ...(typeof obj.topN === 'number' ? { topN: obj.topN } : {}),
            ...(obj.onlineDiscoveryMode === 'local_only' || obj.onlineDiscoveryMode === 'consented_online'
              ? { onlineDiscoveryMode: obj.onlineDiscoveryMode }
              : {}),
            ...(typeof obj.usableOnlyFilter === 'boolean' ? { usableOnlyFilter: obj.usableOnlyFilter } : {}),
            ...(typeof obj.learningPaused === 'boolean' ? { learningPaused: obj.learningPaused } : {}),
            ...(typeof obj.allowExplorationDirection === 'boolean'
              ? { allowExplorationDirection: obj.allowExplorationDirection }
              : typeof obj.allowExploration === 'boolean'
                ? { allowExplorationDirection: obj.allowExploration }
                : {}),
          },
          cat,
          now,
        );
        return { view };
      }
      case 'discover_category': {
        const view = await this.discoverCategory(
          {
            category: cat,
            ...(typeof obj.topN === 'number' ? { topN: obj.topN } : {}),
            ...(typeof obj.usableOnly === 'boolean' ? { usableOnly: obj.usableOnly } : {}),
            ...(typeof obj.language === 'string' ? { language: obj.language } : {}),
            forceRefresh: obj.forceRefresh === true,
          },
          now,
        );
        return { view };
      }
      case 'import_material': {
        const res = await this.importPastedMaterial(
          {
            category: cat,
            ...(typeof obj.sourceTitle === 'string' ? { sourceTitle: obj.sourceTitle } : {}),
            ...(typeof obj.rawText === 'string' ? { rawText: obj.rawText } : {}),
          },
          now,
        );
        return res;
      }
      case 'import_from_clipboard': {
        const res = await this.importApprovedClipboardLink(
          {
            category: cat,
            ...(typeof obj.sourceTitle === 'string' ? { sourceTitle: obj.sourceTitle } : {}),
          },
          now,
        );
        return res;
      }
      case 'supplement_restricted_body': {
        const res = await this.supplementRestrictedBody(
          {
            candidateId: String(obj.candidateId ?? ''),
            bodyText: String(obj.bodyText ?? ''),
          },
          now,
        );
        return res;
      }
      case 'pick_reference_screenshot': {
        const cropBox =
          obj.cropBox && typeof obj.cropBox === 'object'
            ? ImageCropBoxSchema.parse(obj.cropBox)
            : undefined;
        const res = await this.importReferenceScreenshotFromDialog(
          {
            category: cat,
            ...(typeof obj.sourceTitle === 'string' ? { title: obj.sourceTitle } : {}),
            ...(typeof obj.userNote === 'string' ? { userNote: obj.userNote } : {}),
            ...(cropBox ? { cropBox } : {}),
          },
          now,
        );
        return { view: res.view, cancelled: res.cancelled };
      }
      case 'toggle_bookmark': {
        const view = await this.toggleBookmark(
          {
            candidateId: String(obj.candidateId ?? ''),
            bookmarked: obj.bookmarked !== false,
            ...(typeof obj.userNote === 'string' ? { userNote: obj.userNote } : {}),
            category: cat,
          },
          now,
        );
        return { view };
      }
      case 'delete_cross_project_style': {
        const view = await this.deleteCrossProjectStyle(String(obj.styleId ?? ''), cat, now);
        return { view };
      }
      case 'clear_global_preferences': {
        await this.clearGlobalPreferences(now);
        return { view: await this.getView(cat, now) };
      }
      default:
        throw new Error(`不支持的全局灵感库操作：${action}`);
    }
  }
}

// ───────────────────────── 项目级隔离审美偏好、试排沙盒与版本钉死存储 ─────────────────────────

export interface TrialAuditFindingsPageResult {
  trialId: string;
  pageIndex: number | null;
  totalFindingsCount: number;
  totalWarnCount: number;
  totalPages: number;
  inlineCount: number;
  overflowPageCount: number;
  unretainedCount: number;
  findings: ToolAuditFinding[];
}

export interface ProjectInspirationView {
  projectId: string;
  activeCategory: InspirationCategory;
  globalView: GlobalInspirationView;
  projectRecord: ProjectInspirationRecord;
  revision: number;
  /** 严格按星数排序、绝不被个人偏好篡改的热门榜（APP-23） */
  popularLeaderboard: InspirationCandidate[];
  /** 分列「本人选择 / 系统推断 / 实测结果」的个性化推荐（APP-23） */
  personalizedRecommendations: PersonalizedRecommendationItem[];
}

export interface ProjectInspirationStoreOptions {
  projectId?: string;
  projectRoot: string;
  getRecordStore: () => Promise<RecordStore>;
  globalStore: GlobalInspirationStore;
  siteContentStore: SiteContentStore;
  budgetGuard?: ContentBudgetGuardLike;
  requireDisclosureAccepted?: () => Promise<void>;
  invokeTextModel?: (input: ModelTextGenerationInput) => Promise<{ modelLabel: string; rawJson: string }>;
  /** M05 + M07：主进程真实 Chromium 四视口（320/390/768/1440）布局溢出与计算样式对比度核验器 */
  inspectSiteInRealBrowser?: (projectRoot: string) => Promise<ToolAuditFinding[]>;
  recordId?: string;
}

function buildTrialHtmlAndCssForAudit(rec: SiteContentRecord): Record<string, string> {
  const bg = rec.styleOverrides.customPalette?.background ?? '#FFFFFF';
  const surface = rec.styleOverrides.customPalette?.surface ?? '#F6F8FA';
  const accent = rec.styleOverrides.customPalette?.accent ?? '#3D755D';
  const text = rec.styleOverrides.customPalette?.text ?? '#1F2328';
  const pad =
    rec.styleOverrides.spacingScale === 'airy'
      ? '32px'
      : rec.styleOverrides.spacingScale === 'compact'
        ? '12px'
        : '20px';

  const stylesCss = [
    ':root {',
    `  --site-bg: ${bg};`,
    `  --site-surface: ${surface};`,
    `  --site-accent: ${accent};`,
    `  --site-text: ${text};`,
    `  --site-pad: ${pad};`,
    '}',
    'body { margin: 0; background: var(--site-bg); color: var(--site-text); }',
    '.container { width: 100%; max-width: 1080px; padding: var(--site-pad); box-sizing: border-box; }',
  ].join('\n');

  const assetById = new Map(rec.assets.map((a) => [a.id, a]));
  const itemLines = rec.items
    .filter((i) => i.visibility === 'public' && !i.hidden)
    .map((it) => {
      const firstAsset = it.assetIds[0] ? assetById.get(it.assetIds[0]) : undefined;
      const imgHtml = firstAsset
        ? `<img src="assets/published/${firstAsset.id}${firstAsset.ext}" alt="${firstAsset.altText.replace(/"/g, '&quot;')}" />`
        : '';
      return `  <article id="item-${it.id}"><h2>${it.title}</h2>${imgHtml}<p>${it.summary}</p></article>`;
    });

  const primaryCta = rec.primaryAction
    ? `  <a class="btn-primary" data-cta-role="primary" href="#main">${rec.primaryAction.label}</a>`
    : '  <a class="btn-primary" data-cta-role="primary" href="#content">查看主要内容</a>';

  const indexHtml = [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /></head>',
    '<body>',
    '<header class="container">',
    `  <h1>${rec.brief.siteTitle || '未命名站点'}</h1>`,
    primaryCta,
    '</header>',
    '<main id="content" class="container">',
    ...itemLines,
    '</main>',
    '</body>',
    '</html>',
  ].join('\n');

  return {
    'styles.css': stylesCss,
    'index.html': indexHtml,
  };
}

export class ProjectInspirationStore {
  private readonly projectId: string;
  private readonly projectRoot: string;
  private readonly getRecordStore: () => Promise<RecordStore>;
  private readonly globalStore: GlobalInspirationStore;
  private readonly siteContentStore: SiteContentStore;
  private readonly budgetGuard: ContentBudgetGuardLike | undefined;
  private readonly requireDisclosureAccepted: (() => Promise<void>) | undefined;
  private readonly invokeTextModel: ProjectInspirationStoreOptions['invokeTextModel'];
  private readonly inspectSiteInRealBrowser: ProjectInspirationStoreOptions['inspectSiteInRealBrowser'];
  private readonly recordId: string;
  private readonly gate = new SerialGate();

  constructor(opts: ProjectInspirationStoreOptions) {
    this.projectId = opts.projectId ?? path.basename(opts.projectRoot);
    this.projectRoot = opts.projectRoot;
    this.getRecordStore = opts.getRecordStore;
    this.globalStore = opts.globalStore;
    this.siteContentStore = opts.siteContentStore;
    this.budgetGuard = opts.budgetGuard;
    this.requireDisclosureAccepted = opts.requireDisclosureAccepted;
    this.invokeTextModel = opts.invokeTextModel;
    this.inspectSiteInRealBrowser = opts.inspectSiteInRealBrowser;
    this.recordId = opts.recordId ?? DEFAULT_PROJECT_INSPIRATION_ID;
  }

  hasActiveOperations(): boolean {
    return this.gate.hasActive();
  }

  private async loadOrCreateLocked(
    now: Date,
  ): Promise<{ store: RecordStore; stored: Stored<ProjectInspirationRecord> }> {
    const store = await this.getRecordStore();
    const repo = store.repo(PROJECT_INSPIRATION_COLLECTION);
    const existing = await repo.get(this.recordId);
    if (existing) return { store, stored: existing };

    const initial = createInitialProjectInspirationRecord(now);
    const committed = await repo.commit(
      this.recordId,
      {
        runId: PROJECT_INSPIRATION_RUN_ID,
        attemptId: RecordStore.newAttemptId(),
        expectedRevision: 0,
        note: 'project_inspiration_init',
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
        PROJECT_INSPIRATION_COLLECTION.name,
        this.recordId,
        committed.expected,
        committed.actual,
      );
    }
    throw new Error('初始化项目灵感记录失败：运行身份已过期。');
  }

  private async commitLocked(
    store: RecordStore,
    expectedRevision: number,
    next: ProjectInspirationRecord,
    note: string,
  ): Promise<Stored<ProjectInspirationRecord>> {
    const parsed = ProjectInspirationRecordSchema.parse(next);
    const outcome = await store.repo(PROJECT_INSPIRATION_COLLECTION).commit(
      this.recordId,
      {
        runId: PROJECT_INSPIRATION_RUN_ID,
        attemptId: RecordStore.newAttemptId(),
        expectedRevision,
        note,
      },
      parsed,
    );
    if (!outcome.ok) {
      if (outcome.reason === 'conflict') {
        throw new StateConflictError(
          PROJECT_INSPIRATION_COLLECTION.name,
          this.recordId,
          outcome.expected,
          outcome.actual,
        );
      }
      throw new Error('保存项目灵感记录失败：运行身份已过期。');
    }
    return {
      id: this.recordId,
      value: outcome.value,
      revision: outcome.revision,
    };
  }

  private async buildViewFromStored(
    stored: Stored<ProjectInspirationRecord>,
    category: InspirationCategory,
    now: Date,
    ephemeralPrefs: readonly AestheticPreferenceRule[] = [],
  ): Promise<ProjectInspirationView> {
    const [globalView, contentWs] = await Promise.all([
      this.globalStore.getView(category, now),
      this.siteContentStore.peekWorkspace(now),
    ]);
    // M03：按偏好语义键去重合并全局偏好、项目偏好与仅当次（this_time）内存偏好，杜绝 all_projects 重复加权
    const dedupMap = new Map<string, AestheticPreferenceRule>();
    for (const p of [
      ...globalView.library.globalPreferences,
      ...stored.value.projectPreferences,
      ...ephemeralPrefs,
    ]) {
      const key = `${p.polarity}|${p.dimension}|${p.candidateId ?? ''}|${p.desiredValueHint}|${p.userQuote}`;
      dedupMap.set(key, p);
    }
    const effectivePrefs = [...dedupMap.values()];
    const recommendations = buildPersonalizedRecommendations({
      candidates: globalView.library.candidates,
      preferences: effectivePrefs,
      fieldLocks: stored.value.fieldLocks,
      siteContent: contentWs.record,
      allowExploration: globalView.library.allowExplorationDirection,
    });

    return {
      projectId: this.projectId,
      activeCategory: category,
      globalView,
      projectRecord: structuredClone(stored.value),
      revision: stored.revision,
      popularLeaderboard: globalView.popularLeaderboard,
      personalizedRecommendations: recommendations,
    };
  }

  async getView(
    category: InspirationCategory = 'service_pricing',
    now: Date = new Date(),
  ): Promise<ProjectInspirationView> {
    const cat = InspirationCategorySchema.parse(category);
    return this.gate.run(async () => {
      const { stored } = await this.loadOrCreateLocked(now);
      return this.buildViewFromStored(stored, cat, now);
    });
  }

  async setFieldLocks(
    locks: Partial<FieldLockConfig>,
    category: InspirationCategory = 'service_pricing',
    now: Date = new Date(),
  ): Promise<ProjectInspirationView> {
    const cat = InspirationCategorySchema.parse(category);
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const next: ProjectInspirationRecord = {
        ...stored.value,
        fieldLocks: {
          ...stored.value.fieldLocks,
          ...(locks.lockTitle !== undefined ? { lockTitle: Boolean(locks.lockTitle) } : {}),
          ...(locks.lockBody !== undefined ? { lockBody: Boolean(locks.lockBody) } : {}),
          ...(locks.lockPhotos !== undefined ? { lockPhotos: Boolean(locks.lockPhotos) } : {}),
          ...(locks.lockPalette !== undefined ? { lockPalette: Boolean(locks.lockPalette) } : {}),
        },
        updatedAt: now.toISOString(),
      };
      const saved = await this.commitLocked(store, stored.revision, next, 'project_inspiration_locks');
      return this.buildViewFromStored(saved, cat, now);
    });
  }

  /**
   * APP-24：记录审美偏好（默认 `this_project` 仅对当前项目生效，绝不污染其他项目；
   * 仅当用户显式指定 `all_projects` 且未暂停学习时才写入全局偏好）。
   */
  async savePreference(
    opts: {
      candidateId?: string | null;
      dimension: AestheticDimension;
      polarity: 'like' | 'exclude';
      desiredValueHint?: string;
      userQuote: string;
      scope?: PreferenceScope;
      category?: InspirationCategory;
    },
    now: Date = new Date(),
  ): Promise<ProjectInspirationView> {
    const cat = InspirationCategorySchema.parse(opts.category ?? 'service_pricing');
    const globalLib = await this.globalStore.readLibrary(now);
    const scope: PreferenceScope = opts.scope ?? 'this_project';
    if (globalLib.learningPaused && scope !== 'this_time') {
      throw new Error('当前已开启「暂停偏好学习」，如需持久化记录新偏好请先恢复偏好记录开关。');
    }

    const rule: AestheticPreferenceRule = {
      id: makeInspirationId('pref'),
      candidateId: opts.candidateId?.trim() || null,
      dimension: opts.dimension,
      polarity: opts.polarity,
      desiredValueHint: (opts.desiredValueHint ?? '').trim().slice(0, 120),
      userQuote: opts.userQuote.trim().slice(0, 240) || `${opts.polarity === 'like' ? '喜欢' : '排除'} ${opts.dimension}`,
      scope,
      createdAt: now.toISOString(),
    };

    // M03：this_time 仅在当次推荐视图计算中即时生效，绝不持久化写入磁盘
    if (scope === 'this_time') {
      return this.gate.run(async () => {
        const { stored } = await this.loadOrCreateLocked(now);
        return this.buildViewFromStored(stored, cat, now, [rule]);
      });
    }

    // M03：all_projects 仅持久化写入全局偏好库（不在当前项目重复存一份，避免双倍加权与清理残留）
    if (scope === 'all_projects') {
      await this.globalStore.recordGlobalPreference(rule, now);
      return this.gate.run(async () => {
        const { stored } = await this.loadOrCreateLocked(now);
        return this.buildViewFromStored(stored, cat, now);
      });
    }

    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const saved = await this.commitLocked(
        store,
        stored.revision,
        {
          ...stored.value,
          projectPreferences: [...stored.value.projectPreferences, rule].slice(-100),
          updatedAt: now.toISOString(),
        },
        'project_inspiration_add_pref',
      );
      return this.buildViewFromStored(saved, cat, now);
    });
  }

  async deletePreference(
    preferenceId: string,
    category: InspirationCategory = 'service_pricing',
    now: Date = new Date(),
  ): Promise<ProjectInspirationView> {
    const cat = InspirationCategorySchema.parse(category);
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const saved = await this.commitLocked(
        store,
        stored.revision,
        {
          ...stored.value,
          projectPreferences: stored.value.projectPreferences.filter((p) => p.id !== preferenceId),
          updatedAt: now.toISOString(),
        },
        'project_inspiration_delete_pref',
      );
      return this.buildViewFromStored(saved, cat, now);
    });
  }

  async resetProjectPreferences(
    opts: { alsoClearGlobal?: boolean; category?: InspirationCategory } = {},
    now: Date = new Date(),
  ): Promise<ProjectInspirationView> {
    const cat = InspirationCategorySchema.parse(opts.category ?? 'service_pricing');
    if (opts.alsoClearGlobal) {
      await this.globalStore.clearGlobalPreferences(now);
    }
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const saved = await this.commitLocked(
        store,
        stored.revision,
        {
          ...stored.value,
          projectPreferences: [],
          updatedAt: now.toISOString(),
        },
        'project_inspiration_reset_prefs',
      );
      return this.buildViewFromStored(saved, cat, now);
    });
  }

  /** 消化链路 1（APP-19）：设计原则转受限版式试排 */
  async runPrincipleDigest(
    opts: {
      candidateId?: string | null;
      principleText?: string;
      targetScope?: DigestTrialRecord['targetScope'];
      category?: InspirationCategory;
    },
    now: Date = new Date(),
  ): Promise<{ trial: DigestTrialRecord; view: ProjectInspirationView }> {
    const cat = InspirationCategorySchema.parse(opts.category ?? 'service_pricing');
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const [globalLib, contentWs] = await Promise.all([
        this.globalStore.readLibrary(now),
        this.siteContentStore.peekWorkspace(now),
      ]);
      const cand = opts.candidateId
        ? globalLib.candidates.find((c) => c.id === opts.candidateId) ?? null
        : null;
      const text =
        opts.principleText?.trim() ||
        cand?.principleRuleText ||
        cand?.plainImprovementSummary ||
        '';
      if (!text) {
        throw new Error('请先输入一条设计原则或选择一张包含设计说明的灵感卡。');
      }

      const trial: DigestTrialRecord = {
        ...digestPrincipleToTrial({
          trialId: makeInspirationId('trial-p1'),
          sourceCandidateId: cand?.id ?? null,
          principleText: text,
          targetScope: opts.targetScope ?? cand?.targetSitePart ?? 'whole_site',
          siteContent: contentWs.record,
          fieldLocks: stored.value.fieldLocks,
          now,
        }),
        baseSiteRevision: contentWs.revision,
      };

      const saved = await this.commitLocked(
        store,
        stored.revision,
        {
          ...stored.value,
          trials: [...stored.value.trials, trial].slice(-60),
          updatedAt: now.toISOString(),
        },
        'project_inspiration_trial_principle',
      );
      return {
        trial,
        view: await this.buildViewFromStored(saved, cat, now),
      };
    });
  }

  /**
   * APP-50：真实云端模型消化从未见过的设计资料并提出受限可应用版式建议，支持用户反驳后理解并重排。
   * 强制标记 `recommendationOrigin: 'real_model'`，与本地规则推荐及试排严格分列记录。
   */
  async runRealModelDesignDigest(
    opts: {
      candidateId?: string | null;
      designMaterialText?: string;
      rebuttalOfTrialId?: string | null;
      userRebuttal?: string;
      targetScope?: DigestTrialRecord['targetScope'];
      category?: InspirationCategory;
    },
    now: Date = new Date(),
  ): Promise<{ trial: DigestTrialRecord; view: ProjectInspirationView }> {
    const cat = InspirationCategorySchema.parse(opts.category ?? 'service_pricing');
    let releaseBudget: (() => void) | undefined;
    if (this.budgetGuard) {
      const budgetCheck = await this.budgetGuard.checkBeforeRequest();
      if (!budgetCheck.allowed) {
        throw new Error(budgetCheck.reason ?? '已触达本地月度预算上限，已停止发出云端设计建议请求。');
      }
      releaseBudget = budgetCheck.release;
    }
    try {
      if (this.requireDisclosureAccepted) {
        await this.requireDisclosureAccepted();
      }
      if (!this.invokeTextModel) {
        throw new Error(
          '当前尚未连接可用的云端文字模型通道，请在「设置 → AI 与角色」连接模型后再运行真实模型设计建议（离线时可继续使用本地规则试排）。',
        );
      }

      return await this.gate.runTracked(async () => {
        const { store, stored } = await this.loadOrCreateLocked(now);
        const [globalLib, contentWs] = await Promise.all([
          this.globalStore.readLibrary(now),
          this.siteContentStore.peekWorkspace(now),
        ]);
        const cur = stored.value;
        const cand = opts.candidateId
          ? globalLib.candidates.find((c) => c.id === opts.candidateId) ?? null
          : null;
        const prevTrial = opts.rebuttalOfTrialId
          ? cur.trials.find((t) => t.id === opts.rebuttalOfTrialId) ?? null
          : null;
        const cleanRebuttal = (opts.userRebuttal ?? '').trim().slice(0, 300);
        const materialText = (
          opts.designMaterialText?.trim() ||
          cand?.supplementedBodyText ||
          cand?.principleRuleText ||
          cand?.plainImprovementSummary ||
          prevTrial?.summaryTitle ||
          ''
        ).slice(0, 3000);

        if (!materialText && !cleanRebuttal) {
          throw new Error('请提供要让模型消化的新设计资料文本，或对已有模型试排输入你的反驳意见。');
        }

        const beforeStyle = structuredClone(contentWs.record.styleOverrides);
        const beforeLayout = contentWs.record.layoutVariant;

        const res = await this.invokeTextModel!({
          systemPrompt: [
            '你是受限建站版式与视觉层级顾问。请阅读用户给出的新设计资料（及可选的用户反驳意见），将其转化为受限、安全、可撤销的站点样式参数建议。',
            '严格只输出一个 JSON 对象，格式如下：',
            '{"summaryTitle":"简短白话标题","spacingScale":"compact|balanced|airy","headingHierarchy":"calm|editorial|bold_contrast","cardImageRatio":"16:10|4:3|1:1|3:4","motionIntensity":"none|subtle","layoutVariant":"content_first|action_first","customPalette":null,"changedFactsNote":"说明具体调整了哪些视觉层级以及为何回应了资料或反驳","tradeoffCostNote":"诚实说明该版式的阅读取舍代价"}',
            '铁律：1. 若用户开启了 lockPalette 或未要求换色，customPalette 必须输出 null；若允许换色，background/surface/accent/text 必须是 #RRGGBB 且正文对比度 >= 4.5:1。2. 若存在 userRebuttal（例如嫌弃太像促销海报、高对比刺眼、太挤等），必须实质调整对应枚举参数（如从 bold_contrast 改为 calm/editorial、从 compact 改为 airy 等），绝不可原样重复上一版参数！',
          ].join('\n'),
          userPrompt: JSON.stringify({
            siteBrief: {
              siteTitle: contentWs.record.brief.siteTitle,
              whatWeDo: contentWs.record.brief.whatWeDo,
              publicItemCount: contentWs.publicManifestSummary.publicItemCount,
            },
            fieldLocks: cur.fieldLocks,
            currentStyle: {
              layoutVariant: beforeLayout,
              spacingScale: beforeStyle.spacingScale,
              headingHierarchy: beforeStyle.headingHierarchy,
              cardImageRatio: beforeStyle.cardImageRatio,
              motionIntensity: beforeStyle.motionIntensity,
            },
            projectPreferences: cur.projectPreferences.slice(-8).map((p) => ({
              polarity: p.polarity,
              dimension: p.dimension,
              quote: p.userQuote,
            })),
            unseenDesignMaterial: materialText,
            ...(prevTrial
              ? {
                  previousModelProposal: {
                    trialId: prevTrial.id,
                    summaryTitle: prevTrial.summaryTitle,
                    afterLayoutVariant: prevTrial.afterLayoutVariant,
                    afterStyle: prevTrial.afterStyle,
                  },
                }
              : {}),
            ...(cleanRebuttal ? { userRebuttal: cleanRebuttal } : {}),
          }),
        });
        if (this.budgetGuard) {
          await this.budgetGuard.recordUsage({ estimatedCostCny: 0.01, requests: 1 });
        }

        const parsed = JSON.parse(res.rawJson) as Record<string, unknown>;
        const validSpacing =
          parsed.spacingScale === 'compact' || parsed.spacingScale === 'balanced' || parsed.spacingScale === 'airy'
            ? parsed.spacingScale
            : beforeStyle.spacingScale;
        const validHeading =
          parsed.headingHierarchy === 'calm' ||
          parsed.headingHierarchy === 'editorial' ||
          parsed.headingHierarchy === 'bold_contrast'
            ? parsed.headingHierarchy
            : beforeStyle.headingHierarchy;
        const validRatio =
          parsed.cardImageRatio === '16:10' ||
          parsed.cardImageRatio === '4:3' ||
          parsed.cardImageRatio === '1:1' ||
          parsed.cardImageRatio === '3:4'
            ? parsed.cardImageRatio
            : beforeStyle.cardImageRatio;
        const validMotion =
          parsed.motionIntensity === 'none' || parsed.motionIntensity === 'subtle'
            ? parsed.motionIntensity
            : beforeStyle.motionIntensity;
        const afterLayout: LayoutVariant =
          parsed.layoutVariant === 'content_first' || parsed.layoutVariant === 'action_first'
            ? parsed.layoutVariant
            : beforeLayout;

        let nextPalette = beforeStyle.customPalette;
        let paletteLockNote = '';
        if (parsed.customPalette && typeof parsed.customPalette === 'object') {
          if (cur.fieldLocks.lockPalette) {
            paletteLockNote = '（模型建议的配色已被「锁定当前用色」自动拦截，保留你锁定的原配色）';
          } else {
            const palCheck = SiteStyleOverridesSchema.shape.customPalette.safeParse(parsed.customPalette);
            if (palCheck.success) {
              nextPalette = palCheck.data;
            }
          }
        }

        const sourceIds = cand
          ? [cand.id]
          : prevTrial
            ? [...prevTrial.sourceCandidateIds]
            : [];
        const afterStyle: SiteStyleOverrides = {
          spacingScale: validSpacing,
          headingHierarchy: validHeading,
          cardImageRatio: validRatio,
          motionIntensity: validMotion,
          customPalette: nextPalette,
          appliedInspirationIds:
            sourceIds.length > 0
              ? [...new Set([...beforeStyle.appliedInspirationIds, ...sourceIds])].slice(-30)
              : [...beforeStyle.appliedInspirationIds],
        };

        // M04：反驳重排强制核验模型输出参数确实相对被反驳方案发生了实质变化，拒绝原样复读冒充重排成功
        if (prevTrial && cleanRebuttal) {
          const sameLayout = afterLayout === prevTrial.afterLayoutVariant;
          const sameTokens =
            afterStyle.spacingScale === prevTrial.afterStyle.spacingScale &&
            afterStyle.headingHierarchy === prevTrial.afterStyle.headingHierarchy &&
            afterStyle.cardImageRatio === prevTrial.afterStyle.cardImageRatio &&
            afterStyle.motionIntensity === prevTrial.afterStyle.motionIntensity &&
            JSON.stringify(afterStyle.customPalette) ===
              JSON.stringify(prevTrial.afterStyle.customPalette);
          if (sameLayout && sameTokens) {
            throw new Error(
              '云端模型返回的参数与上一版方案完全相同，未能针对你的反驳意见做出实质版式重排；原试排未受影响，请补充更明确的方向（如指定更宽松留白或温和字阶）后重试。',
            );
          }
        }

        const activeBg = afterStyle.customPalette?.background ?? '#FFFFFF';
        const activeText = afterStyle.customPalette?.text ?? '#1F2328';
        const contrast = measureContrastRatio(activeBg, activeText);

        const preservedParts = ['全部真实条目价格', '联系方式与公开范围'];
        if (cur.fieldLocks.lockTitle) preservedParts.unshift('已锁定标题');
        if (cur.fieldLocks.lockBody) preservedParts.unshift('已锁定正文文案');
        if (cur.fieldLocks.lockPhotos) preservedParts.unshift('已锁定本人照片及顺序');
        if (cur.fieldLocks.lockPalette) preservedParts.unshift('已锁定既有配色');

        const iso = now.toISOString();
        const rawSummary =
          typeof parsed.summaryTitle === 'string' && parsed.summaryTitle.trim()
            ? parsed.summaryTitle.trim()
            : cleanRebuttal
              ? `按反驳意见重排：${cleanRebuttal.slice(0, 28)}`
              : `模型消化新资料建议：${materialText.slice(0, 28)}`;

        const trial: DigestTrialRecord = {
          id: makeInspirationId('trial-llm'),
          pipelineKind: 'real_model_design_digest',
          recommendationOrigin: 'real_model',
          modelLabel: res.modelLabel.slice(0, 160),
          rebuttalOfTrialId: prevTrial?.id ?? null,
          userRebuttalQuote: cleanRebuttal || null,
          sourceCandidateIds: sourceIds,
          targetScope: opts.targetScope ?? cand?.targetSitePart ?? 'whole_site',
          selectedDimension: 'layout',
          cropBox: null,
          summaryTitle: `[云端模型建议] ${rawSummary}`.slice(0, 160),
          preservedFactsNote: `严格保留：${preservedParts.join('、')}（未改动任何业务文字与金额）${paletteLockNote}。`.slice(0, 300),
          changedFactsNote: (
            typeof parsed.changedFactsNote === 'string' && parsed.changedFactsNote.trim()
              ? `${parsed.changedFactsNote.trim()}（参数：留白=${afterStyle.spacingScale}，字阶=${afterStyle.headingHierarchy}，结构=${afterLayout}）`
              : `模型建议调整为：留白=${afterStyle.spacingScale}，字阶=${afterStyle.headingHierarchy}，图幅=${afterStyle.cardImageRatio}，结构=${afterLayout}`
          ).slice(0, 300),
          tradeoffCostNote: (
            typeof parsed.tradeoffCostNote === 'string' && parsed.tradeoffCostNote.trim()
              ? parsed.tradeoffCostNote.trim()
              : '仅变更受限版式令牌，随时可一键撤销还原。'
          ).slice(0, 300),
          beforeStyle,
          afterStyle,
          beforeLayoutVariant: beforeLayout,
          afterLayoutVariant: afterLayout,
          baseSiteRevision: contentWs.revision,
          mobileCheckPassed: contrast >= 4.5,
          contrastRatioMeasured: contrast,
          lockIntegrityPassed: true,
          regressionBlockReason:
            contrast < 4.5 ? `模型建议配色对比度仅 ${contrast}:1，低于手机可读标准 4.5:1，已自动拦截` : null,
          toolFindings: [],
          status: contrast >= 4.5 ? 'preview_ready' : 'blocked_regression',
          createdAt: iso,
          decidedAt: null,
        };

        let nextPrefs = cur.projectPreferences;
        if (cleanRebuttal && !globalLib.learningPaused) {
          const inferredDim: AestheticDimension =
            prevTrial && prevTrial.afterStyle.headingHierarchy !== afterStyle.headingHierarchy
              ? 'typography'
              : prevTrial && prevTrial.afterStyle.spacingScale !== afterStyle.spacingScale
                ? 'spacing'
                : 'layout';
          const rebuttalPref: AestheticPreferenceRule = {
            id: makeInspirationId('pref'),
            candidateId: cand?.id ?? prevTrial?.sourceCandidateIds[0] ?? null,
            dimension: inferredDim,
            polarity: 'exclude',
            desiredValueHint: `${afterStyle.spacingScale}/${afterStyle.headingHierarchy}`,
            userQuote: cleanRebuttal.slice(0, 240),
            scope: 'this_project',
            createdAt: iso,
          };
          nextPrefs = [...nextPrefs, rebuttalPref].slice(-100);
        }

        const saved = await this.commitLocked(
          store,
          stored.revision,
          {
            ...cur,
            projectPreferences: nextPrefs,
            trials: [...cur.trials, trial].slice(-60),
            updatedAt: iso,
          },
          cleanRebuttal ? 'project_inspiration_model_rebuttal' : 'project_inspiration_model_digest',
        );
        return {
          trial,
          view: await this.buildViewFromStored(saved, cat, now),
        };
      });
    } finally {
      releaseBudget?.();
    }
  }

  /** 消化链路 2（APP-20）：参考截图圈选局部 + 单一指定维度试排 */
  async runImageRegionDigest(
    opts: {
      candidateId: string;
      cropBox?: ImageCropBox;
      selectedDimension: 'spacing' | 'palette';
      targetScope?: DigestTrialRecord['targetScope'];
      category?: InspirationCategory;
    },
    now: Date = new Date(),
  ): Promise<{ trial: DigestTrialRecord; view: ProjectInspirationView }> {
    const cat = InspirationCategorySchema.parse(opts.category ?? 'gallery_portfolio');
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const [globalLib, contentWs] = await Promise.all([
        this.globalStore.readLibrary(now),
        this.siteContentStore.peekWorkspace(now),
      ]);
      const cand = globalLib.candidates.find((c) => c.id === opts.candidateId);
      if (!cand) throw new Error(`找不到参考截图条目：${opts.candidateId}`);
      const imgBuf = await this.globalStore.readReferenceImageBuffer(cand);
      if (!imgBuf) {
        throw new Error('该条目没有可用的本地参考图文件，请先上传参考截图。');
      }
      const crop = opts.cropBox
        ? ImageCropBoxSchema.parse(opts.cropBox)
        : cand.referenceCropBox ?? { xRatio: 0, yRatio: 0, widthRatio: 1, heightRatio: 0.5 };

      const trial: DigestTrialRecord = {
        ...digestReferenceImageRegionToTrial({
          trialId: makeInspirationId('trial-p2'),
          sourceCandidateId: cand.id,
          imageBuffer: imgBuf,
          cropBox: crop,
          selectedDimension: opts.selectedDimension,
          targetScope: opts.targetScope ?? 'whole_site',
          siteContent: contentWs.record,
          fieldLocks: stored.value.fieldLocks,
          now,
        }),
        baseSiteRevision: contentWs.revision,
      };

      const saved = await this.commitLocked(
        store,
        stored.revision,
        {
          ...stored.value,
          trials: [...stored.value.trials, trial].slice(-60),
          updatedAt: now.toISOString(),
        },
        'project_inspiration_trial_image_region',
      );
      return {
        trial,
        view: await this.buildViewFromStored(saved, cat, now),
      };
    });
  }

  /** 消化链路 3（APP-21）：经已核准且版本固定的工具适配器在站点测试副本上执行真实检查，输出可定位行号结果 */
  async runApprovedToolAudit(
    opts: {
      candidateId?: string | null;
      category?: InspirationCategory;
    } = {},
    now: Date = new Date(),
  ): Promise<{ trial: DigestTrialRecord; view: ProjectInspirationView }> {
    const cat = InspirationCategorySchema.parse(opts.category ?? 'responsive_audit');
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const [globalLib, contentWs] = await Promise.all([
        this.globalStore.readLibrary(now),
        this.siteContentStore.peekWorkspace(now),
      ]);

      if (opts.candidateId) {
        const cand = globalLib.candidates.find((c) => c.id === opts.candidateId);
        if (!cand) throw new Error(`找不到工具条目：${opts.candidateId}`);
        if (cand.approvedToolAdapterId !== APPROVED_RESPONSIVE_AUDIT_TOOL_ID) {
          throw new Error(
            `工具「${cand.title}」处于「等待适配」或非白名单状态，AISS 禁止在项目内运行未经审查与版本固定的外部脚本。`,
          );
        }
      }

      // M05 / R02：严格遵循 R02 4MiB 文本上限与非符号链接/无硬链接保护读取项目磁盘已生成的真实站点文件；仅在尚未生成站点文件时扫描预览草稿副本
      const realRoot = await fs.realpath(this.projectRoot).catch(() => null);
      const readAuditDiskText = async (rel: string): Promise<string | null> => {
        if (!realRoot) return null;
        const abs = path.join(realRoot, ...rel.split('/'));
        const lst = await fs.lstat(abs).catch((err: NodeJS.ErrnoException) => {
          if (err?.code === 'ENOENT') return null;
          throw new Error(`无法安全检查站点文件状态：${rel}`);
        });
        if (!lst) return null;
        if (lst.isSymbolicLink() || !lst.isFile() || lst.nlink !== 1) {
          throw new Error(`拒绝审查符号链接、硬链接或非普通站点文件：${rel}`);
        }
        if (lst.size > MAX_SITE_TEXT_FILE_BYTES) {
          throw new Error(`站点网页文本文件超出 4MiB 安全上限：${rel}`);
        }
        const resolved = await fs.realpath(abs);
        if (resolved !== abs) {
          throw new Error(`站点文件真实路径越出预期位置：${rel}`);
        }
        return fs.readFile(abs, 'utf8');
      };

      const trialFiles: Record<string, string> = {};
      let sawAnyDiskSiteFile = false;
      const diskIndexRaw = await readAuditDiskText('index.html');
      const diskCssRaw = await readAuditDiskText('styles.css');
      if (diskIndexRaw !== null) {
        sawAnyDiskSiteFile = true;
        if (diskIndexRaw.trim()) {
          trialFiles['index.html'] = diskIndexRaw;
        }
      }
      if (diskCssRaw !== null) {
        sawAnyDiskSiteFile = true;
        if (diskCssRaw.trim()) {
          trialFiles['styles.css'] = diskCssRaw;
        }
      }
      const detailsDir = realRoot ? path.join(realRoot, 'details') : null;
      const detailsLst = detailsDir ? await fs.lstat(detailsDir).catch(() => null) : null;
      if (detailsDir && detailsLst && detailsLst.isDirectory() && !detailsLst.isSymbolicLink()) {
        const detailEntries = await fs.readdir(detailsDir).catch(() => [] as string[]);
        for (const name of detailEntries.filter((n) => n.endsWith('.html')).sort().slice(0, 10)) {
          const txt = await readAuditDiskText(`details/${name}`);
          if (txt !== null) {
            sawAnyDiskSiteFile = true;
            if (txt.trim()) {
              trialFiles[`details/${name}`] = txt;
            }
          }
        }
      }

      if (!sawAnyDiskSiteFile) {
        const draftFiles = buildTrialHtmlAndCssForAudit(contentWs.record);
        for (const [k, v] of Object.entries(draftFiles)) {
          trialFiles[k] = v;
        }
      }

      const hasDiskIndexHtml = sawAnyDiskSiteFile && Boolean(trialFiles['index.html']);
      const preAuditWarns: ToolAuditFinding[] = [];
      if (sawAnyDiskSiteFile && !hasDiskIndexHtml) {
        preAuditWarns.push({
          ruleId: 'audit-empty-or-missing-index',
          severity: 'warn',
          file: 'index.html',
          line: 1,
          selector: 'html',
          measuredValue: diskIndexRaw === null ? '磁盘缺失 index.html' : 'index.html 为空或无有效文档内容',
          plainExplanation:
            '站点首页 index.html 为空或缺失，无法执行有效的窄屏布局与可读对比度核验，不能判定为已通过。',
          plainFix: '请先生成或补全包含可见标题与正文内容的 index.html 首页文件后再运行排版检查。',
        });
      }

      const staticFindings = runApprovedResponsiveAuditTool(trialFiles);
      let browserFindings: ToolAuditFinding[] = [];
      if (hasDiskIndexHtml && this.inspectSiteInRealBrowser) {
        try {
          browserFindings = await this.inspectSiteInRealBrowser(this.projectRoot);
        } catch (err) {
          browserFindings = [
            {
              ruleId: 'browser-audit-failed',
              severity: 'warn',
              file: 'index.html',
              line: 1,
              selector: 'window',
              measuredValue: err instanceof Error ? err.message.slice(0, 160) : '浏览器渲染检查异常',
              plainExplanation: '真实浏览器四视口渲染检查未能正常完成，缺少浏览器检查证据，不能判定为通过。',
              plainFix: '请检查本地预览端口与页面资源状态后重新运行检查。',
            },
          ];
        }
        if (
          !browserFindings.some((f) => f.severity === 'warn') &&
          !browserFindings.some((f) => f.ruleId === 'browser-4vp-verified')
        ) {
          browserFindings = [
            ...browserFindings,
            {
              ruleId: 'browser-evidence-missing',
              severity: 'warn',
              file: 'index.html',
              line: 1,
              selector: 'window @320/390/768/1440px',
              measuredValue: '未取得四视口通过确认与有效对比度样本证据',
              plainExplanation: '浏览器检查未返回有效的四档视口与可读对比度样本证据，不能判定为已通过。',
              plainFix: '请确认页面包含真实可见的标题与正文文本后重试。',
            },
          ];
        }
      }

      const hasNonEmptyHtml = Boolean(trialFiles['index.html']?.trim());
      const hasBrowserPositiveEvidence = browserFindings.some((f) => f.ruleId === 'browser-4vp-verified');
      const hasStaticPositiveContrast = staticFindings.some(
        (f) => f.ruleId === 'wcag-body-contrast' && f.severity === 'info',
      );
      const hasSufficientEvidence =
        hasNonEmptyHtml &&
        (sawAnyDiskSiteFile && this.inspectSiteInRealBrowser
          ? hasBrowserPositiveEvidence
          : hasBrowserPositiveEvidence || hasStaticPositiveContrast);

      if (
        !hasSufficientEvidence &&
        preAuditWarns.length === 0 &&
        !browserFindings.some((f) => f.severity === 'warn') &&
        !staticFindings.some((f) => f.severity === 'warn')
      ) {
        preAuditWarns.push({
          ruleId: 'audit-insufficient-evidence',
          severity: 'warn',
          file: hasNonEmptyHtml ? 'styles.css' : 'index.html',
          line: 1,
          selector: 'body',
          measuredValue: '有效对比度规则与真实视口样本数为 0',
          plainExplanation:
            '当前页面或样式缺少可核验的正文对比度规则及有效渲染样本，检查证据不足，不能判定为已通过。',
          plainFix: '请为页面正文与背景设置明确的颜色对比并保留真实可见文本后再运行检查。',
        });
      }

      const browserWarns = browserFindings.filter((f) => f.severity === 'warn');
      const browserInfos = browserFindings.filter((f) => f.severity !== 'warn');
      const staticWarns = staticFindings.filter((f) => f.severity === 'warn');
      const staticInfos = staticFindings.filter((f) => f.severity !== 'warn');
      const allWarnFindings = [...preAuditWarns, ...browserWarns, ...staticWarns];
      const allInfoFindings = [...browserInfos, ...staticInfos];
      const allOrderedFindings = [...allWarnFindings, ...allInfoFindings];
      const allFindingsCount = allOrderedFindings.length;
      const totalWarnCount = allWarnFindings.length;
      const trialId = makeInspirationId('trial-p3');
      const iso = now.toISOString();

      // R6-02：完整结果与试排内联摘要分离——内联保留前 2000 条，超出部分按每页 2000 条完整持久化至独立溢出集合供按需分页读取，绝不虚报完整性或静默丢失第 2001+ 条告警！
      const findings = allOrderedFindings.slice(0, MAX_INLINE_AUDIT_FINDINGS);
      const overflowAuditPageIds: string[] = [];
      let unarchivedCount = 0;
      if (allFindingsCount > MAX_INLINE_AUDIT_FINDINGS) {
        const remaining = allOrderedFindings.slice(MAX_INLINE_AUDIT_FINDINGS);
        const neededPages = Math.ceil(remaining.length / MAX_INLINE_AUDIT_FINDINGS);
        const persistedPages = Math.min(neededPages, MAX_OVERFLOW_AUDIT_PAGES);
        const overflowRepo = store.repo(PROJECT_INSPIRATION_AUDIT_OVERFLOW_COLLECTION);
        for (let pIdx = 0; pIdx < persistedPages; pIdx++) {
          const chunk = remaining.slice(
            pIdx * MAX_INLINE_AUDIT_FINDINGS,
            (pIdx + 1) * MAX_INLINE_AUDIT_FINDINGS,
          );
          const pageId = `${trialId}-page-${pIdx + 1}`;
          const committedPage = await overflowRepo.commit(
            pageId,
            {
              runId: PROJECT_INSPIRATION_RUN_ID,
              attemptId: RecordStore.newAttemptId(),
              expectedRevision: 0,
              note: 'project_inspiration_audit_overflow_page',
            },
            {
              schemaVersion: 1,
              trialId,
              pageIndex: pIdx + 1,
              totalPages: persistedPages,
              totalFindingsCount: allFindingsCount,
              totalWarnCount,
              findings: chunk,
              createdAt: iso,
            },
          );
          if (!committedPage.ok) {
            throw new Error(`持久化完整审查溢出页失败：${pageId}`);
          }
          overflowAuditPageIds.push(pageId);
        }
        const archivedTotal = MAX_INLINE_AUDIT_FINDINGS + persistedPages * MAX_INLINE_AUDIT_FINDINGS;
        unarchivedCount = Math.max(0, allFindingsCount - archivedTotal);
      }

      const paginationNote =
        unarchivedCount > 0
          ? `（超出归档容量上限，内联与分页共保存 ${allFindingsCount - unarchivedCount} 项，尚有 ${unarchivedCount} 项未保留，按未完成降级，请分段修复后重检）`
          : overflowAuditPageIds.length > 0
            ? `（内联摘要展示前 ${findings.length} 项，其余 ${allFindingsCount - findings.length} 项已完整分页归档至 ${overflowAuditPageIds.length} 个溢出页，零告警丢失）`
            : '';
      const baseStyle = structuredClone(contentWs.record.styleOverrides);
      const contrast = measureContrastRatio(
        baseStyle.customPalette?.background ?? '#FFFFFF',
        baseStyle.customPalette?.text ?? '#1F2328',
      );
      const modeDesc =
        hasDiskIndexHtml && this.inspectSiteInRealBrowser
          ? '确定性静态规则 + Chromium 真实浏览器 320/390/768/1440 四视口渲染核验'
          : '确定性静态规则扫描';
      const auditPassed = totalWarnCount === 0 && hasSufficientEvidence && unarchivedCount === 0;

      const trial: DigestTrialRecord = {
        id: trialId,
        pipelineKind: 'approved_tool_check',
        recommendationOrigin: 'local_rule',
        sourceCandidateIds: opts.candidateId ? [opts.candidateId] : ['local-tool-responsive-readability'],
        targetScope: 'whole_site',
        selectedDimension: null,
        cropBox: null,
        summaryTitle: `受控工具实测（${APPROVED_RESPONSIVE_AUDIT_TOOL_ID}）：${modeDesc}，共核验 ${allFindingsCount} 项（告警 ${totalWarnCount} 项）`,
        preservedFactsNote: '只读测试副本体检，对正式站点文件与经营内容零修改。',
        changedFactsNote: !auditPassed
          ? `发现 ${totalWarnCount} 项窄屏溢出、可读对比度或检查证据不足问题${paginationNote}`.slice(0, 300)
          : `全部 ${allFindingsCount} 项有效检查均符合窄屏与可读对比度要求${paginationNote}`.slice(0, 300),
        tradeoffCostNote: '本机受控只读执行，零外部命令、零网络外发。',
        beforeStyle: baseStyle,
        afterStyle: baseStyle,
        beforeLayoutVariant: contentWs.record.layoutVariant,
        afterLayoutVariant: contentWs.record.layoutVariant,
        baseSiteRevision: contentWs.revision,
        mobileCheckPassed: auditPassed,
        contrastRatioMeasured: contrast,
        lockIntegrityPassed: true,
        regressionBlockReason:
          unarchivedCount > 0
            ? `检查结果超出容量上限，尚有 ${unarchivedCount} 项未保留，按检查未完成阻断。`
            : null,
        totalAuditFindingsCount: allFindingsCount,
        totalAuditWarnCount: totalWarnCount,
        ...(overflowAuditPageIds.length > 0 ? { overflowAuditPageIds } : {}),
        toolFindings: findings,
        status: 'preview_ready',
        createdAt: iso,
        decidedAt: null,
      };

      const saved = await this.commitLocked(
        store,
        stored.revision,
        {
          ...stored.value,
          trials: [...stored.value.trials, trial].slice(-60),
          updatedAt: iso,
        },
        'project_inspiration_trial_tool_audit',
      );
      return {
        trial,
        view: await this.buildViewFromStored(saved, cat, now),
      };
    });
  }

  private validateTrialAuditHeader(trial: DigestTrialRecord): {
    pageIds: string[];
    totalPages: number;
    inlineCount: number;
    inlineWarnCount: number;
    totalFindingsCount: number;
    totalWarnCount: number;
    expectedArchivedTotal: number;
    expectedUnretainedCount: number;
  } {
    const pageIds = trial.overflowAuditPageIds ?? [];
    if (pageIds.length > MAX_OVERFLOW_AUDIT_PAGES) {
      throw new Error(
        `审查溢出页数量（${pageIds.length}）超过容量上限（${MAX_OVERFLOW_AUDIT_PAGES}），拒绝返回损坏的分页记录。`,
      );
    }
    if (new Set(pageIds).size !== pageIds.length) {
      throw new Error(`审查溢出页索引存在重复项（trialId=${trial.id}），拒绝返回损坏的分页记录。`);
    }

    const inlineCount = trial.toolFindings.length;
    const inlineWarnCount = trial.toolFindings.filter((f) => f.severity === 'warn').length;
    const totalFindingsCount = trial.totalAuditFindingsCount ?? inlineCount;
    const totalWarnCount = trial.totalAuditWarnCount ?? inlineWarnCount;

    if (totalWarnCount > totalFindingsCount) {
      throw new Error(
        `审查统计异常：总告警数（${totalWarnCount}）大于总记录数（${totalFindingsCount}），拒绝返回不完整集合。`,
      );
    }

    if (pageIds.length === 0) {
      if (trial.totalAuditFindingsCount !== undefined && inlineCount !== totalFindingsCount) {
        throw new Error(
          `内联审查记录数（${inlineCount}）与登记总记录数（${totalFindingsCount}）不一致，拒绝返回不完整的告警集合。`,
        );
      }
      if (trial.totalAuditWarnCount !== undefined && inlineWarnCount !== totalWarnCount) {
        throw new Error(
          `内联告警数（${inlineWarnCount}）与登记总告警数（${totalWarnCount}）不一致，拒绝返回不完整的告警集合。`,
        );
      }
      return {
        pageIds,
        totalPages: 1,
        inlineCount,
        inlineWarnCount,
        totalFindingsCount,
        totalWarnCount,
        expectedArchivedTotal: inlineCount,
        expectedUnretainedCount: 0,
      };
    }

    if (inlineCount !== MAX_INLINE_AUDIT_FINDINGS) {
      throw new Error(
        `含溢出分页的审查记录内联摘要不完整（期望 ${MAX_INLINE_AUDIT_FINDINGS} 条，实际 ${inlineCount} 条），拒绝返回不完整的告警集合。`,
      );
    }
    if (totalFindingsCount <= MAX_INLINE_AUDIT_FINDINGS) {
      throw new Error(
        `含溢出分页的审查记录总条数（${totalFindingsCount}）异常，与溢出页数量（${pageIds.length}）矛盾。`,
      );
    }

    const maxArchivable = MAX_INLINE_AUDIT_FINDINGS * (1 + MAX_OVERFLOW_AUDIT_PAGES);
    const expectedArchivedTotal = Math.min(totalFindingsCount, maxArchivable);
    const expectedOverflowPages = Math.ceil(
      (expectedArchivedTotal - MAX_INLINE_AUDIT_FINDINGS) / MAX_INLINE_AUDIT_FINDINGS,
    );
    if (pageIds.length !== expectedOverflowPages) {
      throw new Error(
        `审查溢出页索引数量（${pageIds.length}）与总记录数（${totalFindingsCount}）期望页数（${expectedOverflowPages}）不一致，拒绝返回不完整的告警集合。`,
      );
    }
    return {
      pageIds,
      totalPages: 1 + pageIds.length,
      inlineCount,
      inlineWarnCount,
      totalFindingsCount,
      totalWarnCount,
      expectedArchivedTotal,
      expectedUnretainedCount: Math.max(0, totalFindingsCount - expectedArchivedTotal),
    };
  }

  private validatePageWarnOrderingAndCount(
    pageFindings: ToolAuditFinding[],
    pageIndex: number,
    expectedPageCount: number,
    totalWarnCount: number,
  ): void {
    const startIdx = pageIndex * MAX_INLINE_AUDIT_FINDINGS;
    const endIdx = startIdx + expectedPageCount;
    const expectedPageWarnCount = Math.max(0, Math.min(endIdx, totalWarnCount) - startIdx);
    let actualPageWarnCount = 0;
    let sawInfo = false;
    for (const f of pageFindings) {
      if (f.severity === 'warn') {
        if (sawInfo) {
          throw new Error(
            `审查分页排序完整性异常（pageIndex=${pageIndex} 出现位于信息项之后的告警），拒绝返回损坏的分页数据。`,
          );
        }
        actualPageWarnCount += 1;
      } else {
        sawInfo = true;
      }
    }
    if (actualPageWarnCount !== expectedPageWarnCount) {
      throw new Error(
        `审查分页告警数与主记录不一致（pageIndex=${pageIndex}，期望 ${expectedPageWarnCount} 项告警，实际 ${actualPageWarnCount} 项），拒绝返回损坏或不完整的告警集合。`,
      );
    }
  }

  private async loadAndValidateOverflowPage(
    overflowRepo: { get(id: string): Promise<{ value: ToolAuditOverflowPage } | null> },
    trialId: string,
    header: ReturnType<ProjectInspirationStore['validateTrialAuditHeader']>,
    overflowPageNumber: number,
  ): Promise<ToolAuditFinding[]> {
    const pageId = header.pageIds[overflowPageNumber - 1]!;
    const storedPage = await overflowRepo.get(pageId);
    if (!storedPage) {
      throw new Error(
        `审查溢出页缺失（trialId=${trialId}, pageIndex=${overflowPageNumber}, pageId=${pageId}），拒绝返回不完整的告警集合。`,
      );
    }
    const page = storedPage.value;
    if (page.trialId !== trialId) {
      throw new Error(
        `审查溢出页归属错位（期望 trialId=${trialId}，实际 ${page.trialId}），拒绝返回错误分页数据。`,
      );
    }
    if (page.pageIndex !== overflowPageNumber) {
      throw new Error(
        `审查溢出页页码错位（期望 pageIndex=${overflowPageNumber}，实际 ${page.pageIndex}），拒绝返回错误分页数据。`,
      );
    }
    if (page.totalPages !== header.pageIds.length) {
      throw new Error(
        `审查溢出页总页数不一致（期望 ${header.pageIds.length}，实际 ${page.totalPages}），拒绝返回不完整的告警集合。`,
      );
    }
    if (
      page.totalFindingsCount !== header.totalFindingsCount ||
      page.totalWarnCount !== header.totalWarnCount
    ) {
      throw new Error(
        `审查溢出页统计总数与主记录不一致（期望 ${header.totalFindingsCount}/${header.totalWarnCount}，实际 ${page.totalFindingsCount}/${page.totalWarnCount}），拒绝返回错误分页数据。`,
      );
    }
    const expectedCount =
      overflowPageNumber < header.pageIds.length
        ? MAX_INLINE_AUDIT_FINDINGS
        : header.expectedArchivedTotal - MAX_INLINE_AUDIT_FINDINGS * header.pageIds.length;
    if (page.findings.length === 0 || page.findings.length !== expectedCount) {
      throw new Error(
        `审查溢出页记录不完整（pageIndex=${overflowPageNumber}，期望 ${expectedCount} 条，实际 ${page.findings.length} 条），拒绝返回不完整的告警集合。`,
      );
    }
    // R8-02：取消 pageIds.length === 1 特例，对任意 1..250 个溢出页统一按「告警在前、信息在后」合同逐页校验精确告警数与排序一致性
    this.validatePageWarnOrderingAndCount(
      page.findings,
      overflowPageNumber,
      expectedCount,
      header.totalWarnCount,
    );
    return structuredClone(page.findings);
  }

  private async loadVerifiedAuditPages(
    trial: DigestTrialRecord,
    overflowRepo: { get(id: string): Promise<{ value: ToolAuditOverflowPage } | null> },
  ): Promise<{
    header: ReturnType<ProjectInspirationStore['validateTrialAuditHeader']>;
    pages: ToolAuditFinding[][];
    combined: ToolAuditFinding[];
  }> {
    const header = this.validateTrialAuditHeader(trial);
    const inlineFindings = structuredClone(trial.toolFindings);
    if (header.pageIds.length > 0) {
      this.validatePageWarnOrderingAndCount(
        inlineFindings,
        0,
        MAX_INLINE_AUDIT_FINDINGS,
        header.totalWarnCount,
      );
    }
    const pages: ToolAuditFinding[][] = [inlineFindings];
    const combined: ToolAuditFinding[] = [...inlineFindings];
    for (let p = 1; p <= header.pageIds.length; p++) {
      const chunk = await this.loadAndValidateOverflowPage(overflowRepo, trial.id, header, p);
      pages.push(chunk);
      combined.push(...chunk);
    }
    if (combined.length !== header.expectedArchivedTotal) {
      throw new Error(
        `完整审查记录合并长度不一致（期望 ${header.expectedArchivedTotal} 条，实际 ${combined.length} 条），拒绝返回不完整的告警集合。`,
      );
    }
    const combinedWarnCount = combined.filter((f) => f.severity === 'warn').length;
    if (header.expectedUnretainedCount === 0 && combinedWarnCount !== header.totalWarnCount) {
      throw new Error(
        `完整审查告警数与主记录不一致（期望 ${header.totalWarnCount} 项，实际 ${combinedWarnCount} 项），拒绝返回不完整的告警集合。`,
      );
    }
    if (header.expectedUnretainedCount > 0 && combinedWarnCount > header.totalWarnCount) {
      throw new Error(
        `已归档审查告警数（${combinedWarnCount}）大于登记总告警数（${header.totalWarnCount}），数据一致性校验失败。`,
      );
    }
    return { header, pages, combined };
  }

  /**
   * R6-02 / R7-02 / R8-02：按需分页或全量读取指定工具审查试排的完整检查记录（全量、第 0 页与任意第 1..250 溢出页严格共用同一完整归档与逐页告警一致性校验，缺页/错页/末页不完整/告警篡改在所有读取入口一致抛错，绝不返回空数组或谎报零缺失）。
   */
  async readFullTrialAuditFindings(
    trialId: string,
    opts: { pageIndex?: number } = {},
  ): Promise<TrialAuditFindingsPageResult> {
    return this.gate.run(async () => {
      if (!trialId || typeof trialId !== 'string') {
        throw new Error('缺少有效的工具审查试排编号（trialId）。');
      }
      const store = await this.getRecordStore();
      const existing = await store.repo(PROJECT_INSPIRATION_COLLECTION).get(this.recordId);
      const trial = existing?.value.trials.find((t) => t.id === trialId);
      if (!trial) {
        throw new Error(`找不到工具审查试排记录：${trialId}`);
      }

      const overflowRepo = store.repo(PROJECT_INSPIRATION_AUDIT_OVERFLOW_COLLECTION);
      const verified = await this.loadVerifiedAuditPages(trial, overflowRepo);
      const { header } = verified;

      if (opts.pageIndex !== undefined) {
        if (!Number.isInteger(opts.pageIndex) || opts.pageIndex < 0 || opts.pageIndex >= header.totalPages) {
          throw new Error(`请求的分页索引超出范围：${String(opts.pageIndex)}（有效范围 0..${header.totalPages - 1}）`);
        }
        return {
          trialId,
          pageIndex: opts.pageIndex,
          totalFindingsCount: header.totalFindingsCount,
          totalWarnCount: header.totalWarnCount,
          totalPages: header.totalPages,
          inlineCount: header.inlineCount,
          overflowPageCount: header.pageIds.length,
          unretainedCount: header.expectedUnretainedCount,
          findings: verified.pages[opts.pageIndex]!,
        };
      }

      return {
        trialId,
        pageIndex: null,
        totalFindingsCount: header.totalFindingsCount,
        totalWarnCount: header.totalWarnCount,
        totalPages: header.totalPages,
        inlineCount: header.inlineCount,
        overflowPageCount: header.pageIds.length,
        unretainedCount: header.expectedUnretainedCount,
        findings: verified.combined,
      };
    });
  }

  /** A2.1e「只改一点」：一次生成 3 个单变量对照小样 */
  async generateJustChangeOneVariants(
    category: InspirationCategory = 'service_pricing',
    now: Date = new Date(),
  ): Promise<{ trials: DigestTrialRecord[]; view: ProjectInspirationView }> {
    const cat = InspirationCategorySchema.parse(category);
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const contentWs = await this.siteContentStore.peekWorkspace(now);
      const trials = buildJustChangeOneTrials({
        idPrefix: makeInspirationId('onevar'),
        siteContent: contentWs.record,
        fieldLocks: stored.value.fieldLocks,
        now,
      }).map((t) => ({ ...t, baseSiteRevision: contentWs.revision }));
      const saved = await this.commitLocked(
        store,
        stored.revision,
        {
          ...stored.value,
          trials: [...stored.value.trials, ...trials].slice(-60),
          updatedAt: now.toISOString(),
        },
        'project_inspiration_just_change_one',
      );
      return {
        trials,
        view: await this.buildViewFromStored(saved, cat, now),
      };
    });
  }

  /** APP-22：局部混搭试排（支持组合一版的留白 + 另一版的色调/锁定原色 + 另一版的布局，校验锁定与小屏） */
  async runMixAndMatchTrial(
    opts: {
      spacingCandidateId?: string | null;
      paletteCandidateId?: string | null;
      explicitCustomPalette?: SiteStyleOverrides['customPalette'];
      layoutVariantOverride?: LayoutVariant;
      category?: InspirationCategory;
    },
    now: Date = new Date(),
  ): Promise<{ trial: DigestTrialRecord; view: ProjectInspirationView }> {
    const cat = InspirationCategorySchema.parse(opts.category ?? 'service_pricing');
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const [globalLib, contentWs] = await Promise.all([
        this.globalStore.readLibrary(now),
        this.siteContentStore.peekWorkspace(now),
      ]);
      const spacingCand = opts.spacingCandidateId
        ? globalLib.candidates.find((c) => c.id === opts.spacingCandidateId) ?? null
        : null;
      const paletteCand = opts.paletteCandidateId
        ? globalLib.candidates.find((c) => c.id === opts.paletteCandidateId) ?? null
        : null;

      const trial: DigestTrialRecord = {
        ...buildMixAndMatchTrial({
          trialId: makeInspirationId('mix'),
          spacingFromCandidate: spacingCand,
          paletteFromCandidate: paletteCand,
          ...(opts.explicitCustomPalette !== undefined
            ? { explicitCustomPalette: opts.explicitCustomPalette }
            : {}),
          ...(opts.layoutVariantOverride ? { layoutVariantOverride: opts.layoutVariantOverride } : {}),
          siteContent: contentWs.record,
          fieldLocks: stored.value.fieldLocks,
          now,
        }),
        baseSiteRevision: contentWs.revision,
      };

      const saved = await this.commitLocked(
        store,
        stored.revision,
        {
          ...stored.value,
          trials: [...stored.value.trials, trial].slice(-60),
          updatedAt: now.toISOString(),
        },
        'project_inspiration_mix_and_match',
      );
      return {
        trial,
        view: await this.buildViewFromStored(saved, cat, now),
      };
    });
  }

  /**
   * APP-19 / APP-20 / APP-22 / APP-26：确认应用试排结果到项目，二次核验锁定字段零篡改并固定所引用资源的版本号。
   */
  async applyTrialToSite(
    trialId: string,
    category: InspirationCategory = 'service_pricing',
    now: Date = new Date(),
  ): Promise<{ view: ProjectInspirationView; contentWorkspace: SiteContentWorkspaceView }> {
    const cat = InspirationCategorySchema.parse(category);
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const trial = cur.trials.find((t) => t.id === trialId);
      if (!trial) throw new Error(`找不到试排记录：${trialId}`);
      if (trial.status === 'blocked_regression' || !trial.lockIntegrityPassed || !trial.mobileCheckPassed) {
        throw new Error(
          trial.regressionBlockReason ?? '该试排未通过锁定字段保护或手机端可读性检查，已退回试排，未污染正式版本。',
        );
      }

      const beforeWs = await this.siteContentStore.peekWorkspace(now);
      // R6-03：缺少 baseSiteRevision 的历史试排无法证明生成时的站点内容版本，严禁直接应用绕过文案变更检查，要求重新生成试排预览
      if (trial.baseSiteRevision === undefined) {
        throw new Error(
          '该历史试排记录缺少生成时的页面版本基线证明，无法确认此后文案或页面是否已发生变更；已保留当前页面内容，请重新生成试排预览后再应用。',
        );
      }
      if (beforeWs.revision !== trial.baseSiteRevision) {
        throw new Error(
          '试排生成后站点页面内容或样式已发生新的修改，当前试排已过期；已保留你的最新修改，请重新生成试排预览后再应用。',
          {
            cause: new StateConflictError(
              'site-content',
              beforeWs.projectId,
              trial.baseSiteRevision,
              beforeWs.revision,
            ),
          },
        );
      }
      const expectedSiteRevision = trial.baseSiteRevision;
      const beforeRec = beforeWs.record;
      const actualBeforeStyle = structuredClone(beforeRec.styleOverrides);
      const actualBeforeLayout = beforeRec.layoutVariant;
      const beforePinnedSnapshot = structuredClone(cur.pinnedResources);

      // 应用前复核用色锁
      if (
        cur.fieldLocks.lockPalette &&
        JSON.stringify(beforeRec.styleOverrides.customPalette) !==
          JSON.stringify(trial.afterStyle.customPalette)
      ) {
        throw new Error('当前已开启「锁定用色」，禁止应用会改变配色的试排方案。');
      }

      const afterWs = await this.siteContentStore.setLayoutAndActions(
        {
          layoutVariant: trial.afterLayoutVariant,
          styleOverrides: trial.afterStyle,
          expectedRevision: expectedSiteRevision,
          conflictHintMessage:
            '应用试排期间站点内容或样式已发生新的修改；已保留你的最新修改，请重新生成试排预览后再应用。',
        },
        now,
      );

      // 二次校验锁定字段（标题、正文、照片列表）在应用前后 100% 字节一致
      if (cur.fieldLocks.lockTitle && afterWs.record.brief.siteTitle !== beforeRec.brief.siteTitle) {
        throw new Error('锁定校验异常：站点标题发生意外偏移。');
      }
      if (
        cur.fieldLocks.lockBody &&
        JSON.stringify(afterWs.record.items.map((i) => [i.id, i.title, i.summary, i.body])) !==
          JSON.stringify(beforeRec.items.map((i) => [i.id, i.title, i.summary, i.body]))
      ) {
        throw new Error('锁定校验异常：条目正文发生意外偏移。');
      }
      if (
        cur.fieldLocks.lockPhotos &&
        JSON.stringify(afterWs.record.items.map((i) => i.assetIds)) !==
          JSON.stringify(beforeRec.items.map((i) => i.assetIds))
      ) {
        throw new Error('锁定校验异常：照片关联顺序发生意外偏移。');
      }

      const globalLib = await this.globalStore.readLibrary(now);
      const iso = now.toISOString();
      const pinnedMap = new Map(cur.pinnedResources.map((p) => [p.candidateId, p]));
      for (const cid of trial.sourceCandidateIds) {
        const upgradeTarget = trial.upgradeTargets?.[cid];
        const existingPin = pinnedMap.get(cid);
        const cand = globalLib.candidates.find((c) => c.id === cid);
        if (upgradeTarget && existingPin) {
          pinnedMap.set(cid, {
            ...existingPin,
            pinnedVersion: upgradeTarget.version,
            pinnedCodeLicense: upgradeTarget.codeLicense,
            pinnedStyleSnapshot: structuredClone(afterWs.record.styleOverrides),
            lastUpgradeAttemptVersion: upgradeTarget.version,
            lastUpgradeStatus: 'succeeded',
            lastUpgradeFailureReason: null,
            pinnedAt: iso,
          });
        } else if (cand) {
          pinnedMap.set(cid, {
            candidateId: cid,
            pinnedVersion: cand.verifiedVersion,
            pinnedStyleSnapshot: structuredClone(afterWs.record.styleOverrides),
            pinnedCodeLicense: cand.licenseAndCost.codeLicense,
            lastUpgradeAttemptVersion: null,
            lastUpgradeStatus: 'none',
            lastUpgradeFailureReason: null,
            pinnedAt: iso,
          });
        }
      }

      const nextPinnedResources = [...pinnedMap.values()].slice(-40);
      const maxExistingSeq = cur.trials.reduce((acc, t) => Math.max(acc, t.appliedSequence ?? 0), 0);
      const nextApplySeq = Math.max(cur.applySequenceCounter ?? 0, maxExistingSeq) + 1;

      const nextTrials = cur.trials.map((t) =>
        t.id === trialId
          ? {
              ...t,
              beforeStyle: actualBeforeStyle,
              beforeLayoutVariant: actualBeforeLayout,
              appliedSequence: nextApplySeq,
              appliedAfterContentVersion: afterWs.record.contentVersion,
              appliedAfterStyle: structuredClone(afterWs.record.styleOverrides),
              appliedAfterLayoutVariant: afterWs.record.layoutVariant,
              beforePinnedResources: beforePinnedSnapshot,
              appliedAfterPinnedResources: structuredClone(nextPinnedResources),
              status: 'applied' as const,
              decidedAt: iso,
            }
          : t,
      );
      const saved = await this.commitLocked(
        store,
        stored.revision,
        {
          ...cur,
          applySequenceCounter: nextApplySeq,
          trials: nextTrials,
          pinnedResources: nextPinnedResources,
          updatedAt: iso,
        },
        'project_inspiration_apply_trial',
      );
      return {
        view: await this.buildViewFromStored(saved, cat, now),
        contentWorkspace: afterWs,
      };
    });
  }

  /** APP-19 / APP-20 / APP-22 / APP-27：一键撤销已应用的灵感试排，严格校验 LIFO 应用顺序、版式、样式与资源绑定 */
  async undoAppliedTrial(
    trialId: string,
    category: InspirationCategory = 'service_pricing',
    now: Date = new Date(),
  ): Promise<{ view: ProjectInspirationView; contentWorkspace: SiteContentWorkspaceView }> {
    const cat = InspirationCategorySchema.parse(category);
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const trial = cur.trials.find((t) => t.id === trialId);
      if (!trial) throw new Error(`找不到试排记录：${trialId}`);
      if (trial.status !== 'applied') {
        throw new Error('只有已应用的试排方案才能执行撤销还原。');
      }

      // M02（机制级修复）：
      // 1) 必须按实际应用顺序严格倒序撤销（trialId 必须是当前所有 status === 'applied' 方案中最后一次应用的方案）；
      // 2) 必须同时校验当前版式、样式与已固定资源绑定集合（相同样式但绑定不同资源同样禁止乱序撤销）。
      const activeApplied = cur.trials.filter((t) => t.status === 'applied');
      const latestApplied = [...activeApplied].sort(
        (a, b) => (a.appliedSequence ?? 0) - (b.appliedSequence ?? 0),
      )[activeApplied.length - 1];
      if (!latestApplied || latestApplied.id !== trialId) {
        throw new Error(
          '该次灵感应用之后又应用了新的试排方案；为防止误覆盖后续样式或丢失新固定的资源绑定，请先按倒序撤销最新一次应用。',
        );
      }

      const canonicalPins = (pins: readonly PinnedResourceBinding[]) =>
        JSON.stringify(
          pins.map((p) => [p.candidateId, p.pinnedVersion, p.pinnedCodeLicense]),
        );

      const currentWs = await this.siteContentStore.peekWorkspace(now);
      if (
        (trial.appliedAfterLayoutVariant !== undefined &&
          currentWs.record.layoutVariant !== trial.appliedAfterLayoutVariant) ||
        (trial.appliedAfterStyle !== undefined &&
          JSON.stringify(currentWs.record.styleOverrides) !==
            JSON.stringify(trial.appliedAfterStyle)) ||
        (trial.appliedAfterPinnedResources !== undefined &&
          canonicalPins(cur.pinnedResources) !== canonicalPins(trial.appliedAfterPinnedResources))
      ) {
        throw new Error(
          '该次灵感应用之后站点版式、样式或固定资源绑定又发生了新的调整；为防止误覆盖你后续的修改，请先按倒序撤销最新一次应用，或在恢复面板按范围选择历史版本恢复。',
        );
      }

      const restoredWs = await this.siteContentStore.setLayoutAndActions(
        {
          layoutVariant: trial.beforeLayoutVariant,
          styleOverrides: trial.beforeStyle,
          expectedRevision: currentWs.revision,
          conflictHintMessage:
            '撤销试排期间站点内容或样式已发生新的修改；已保留你的最新修改，请重新预览当前页面后再决定是否恢复。',
        },
        now,
      );

      const iso = now.toISOString();
      const saved = await this.commitLocked(
        store,
        stored.revision,
        {
          ...cur,
          pinnedResources: trial.beforePinnedResources
            ? structuredClone(trial.beforePinnedResources)
            : cur.pinnedResources,
          trials: cur.trials.map((t) =>
            t.id === trialId ? { ...t, status: 'undone' as const, decidedAt: iso } : t,
          ),
          updatedAt: iso,
        },
        'project_inspiration_undo_trial',
      );
      return {
        view: await this.buildViewFromStored(saved, cat, now),
        contentWorkspace: restoredWs,
      };
    });
  }

  /** A2.1e「保留意外收获」：从未采用的试排方案中单独保存喜欢的一个局部参数，供后续继续使用 */
  async saveSerendipityFragment(
    opts: {
      trialId: string;
      dimension: AestheticDimension;
      label?: string;
      category?: InspirationCategory;
    },
    now: Date = new Date(),
  ): Promise<{ fragment: SerendipityFragment; view: ProjectInspirationView }> {
    const cat = InspirationCategorySchema.parse(opts.category ?? 'service_pricing');
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const trial = stored.value.trials.find((t) => t.id === opts.trialId);
      if (!trial) throw new Error(`找不到试排方案：${opts.trialId}`);

      const patch: Partial<SiteStyleOverrides> = {};
      if (opts.dimension === 'spacing') patch.spacingScale = trial.afterStyle.spacingScale;
      else if (opts.dimension === 'typography') patch.headingHierarchy = trial.afterStyle.headingHierarchy;
      else if (opts.dimension === 'palette') patch.customPalette = trial.afterStyle.customPalette;
      else if (opts.dimension === 'motion') patch.motionIntensity = trial.afterStyle.motionIntensity;
      else patch.cardImageRatio = trial.afterStyle.cardImageRatio;

      const fragment: SerendipityFragment = {
        id: makeInspirationId('spark'),
        fromTrialId: trial.id,
        dimension: opts.dimension,
        label: opts.label?.trim().slice(0, 120) || `来自「${trial.summaryTitle}」的局部好点子`,
        savedStylePatch: patch,
        createdAt: now.toISOString(),
      };

      const saved = await this.commitLocked(
        store,
        stored.revision,
        {
          ...stored.value,
          serendipityFragments: [...stored.value.serendipityFragments, fragment].slice(-40),
          updatedAt: now.toISOString(),
        },
        'project_inspiration_save_fragment',
      );
      return {
        fragment,
        view: await this.buildViewFromStored(saved, cat, now),
      };
    });
  }

  /** APP-24：把当前项目已验证的抽象样式保存进跨项目「我的样式」（零照片、零站名、零价格残留） */
  async promoteCurrentStyleToGlobal(
    opts: {
      name: string;
      tags?: string[];
      whyChosen?: string;
      notSuitableFor?: string;
      category?: InspirationCategory;
    },
    now: Date = new Date(),
  ): Promise<{ preset: CrossProjectStylePreset; view: ProjectInspirationView }> {
    const cat = InspirationCategorySchema.parse(opts.category ?? 'service_pricing');
    const contentWs = await this.siteContentStore.peekWorkspace(now);
    const savedGlobal = await this.globalStore.saveCrossProjectStyle(
      {
        name: opts.name,
        tags: opts.tags,
        whyChosen: opts.whyChosen,
        notSuitableFor: opts.notSuitableFor,
        styleOverrides: contentWs.record.styleOverrides,
        preferredLayoutVariant: contentWs.record.layoutVariant,
        category: cat,
      },
      now,
    );
    return {
      preset: savedGlobal.preset,
      view: await this.getView(cat, now),
    };
  }

  /** APP-24：在新项目应用跨项目「我的样式」（仅带入抽象样式令牌，遵守本项目锁定开关） */
  async applyCrossProjectStyleToProject(
    styleId: string,
    category: InspirationCategory = 'service_pricing',
    now: Date = new Date(),
  ): Promise<{ view: ProjectInspirationView; contentWorkspace: SiteContentWorkspaceView }> {
    const cat = InspirationCategorySchema.parse(category);
    const globalLib = await this.globalStore.readLibrary(now);
    const preset = globalLib.crossProjectStyles.find((s) => s.id === styleId);
    if (!preset) throw new Error(`找不到跨项目样式：${styleId}`);

    return this.gate.runTracked(async () => {
      const { stored } = await this.loadOrCreateLocked(now);
      const curContentWs = await this.siteContentStore.peekWorkspace(now);
      const curContent = curContentWs.record;
      const mergedStyle: SiteStyleOverrides = {
        ...preset.styleOverrides,
        // 若本项目锁定了用色，保留本项目现有配色
        customPalette: stored.value.fieldLocks.lockPalette
          ? curContent.styleOverrides.customPalette
          : preset.styleOverrides.customPalette,
      };
      const contentWorkspace = await this.siteContentStore.setLayoutAndActions(
        {
          ...(preset.preferredLayoutVariant ? { layoutVariant: preset.preferredLayoutVariant } : {}),
          styleOverrides: mergedStyle,
          expectedRevision: curContentWs.revision,
          conflictHintMessage:
            '应用跨项目样式期间站点内容或样式已发生新的修改；已保留你的最新修改，请重新预览确认后再应用。',
        },
        now,
      );
      return {
        view: await this.buildViewFromStored(stored, cat, now),
        contentWorkspace,
      };
    });
  }

  /**
   * APP-26 / M01（修订版方案 B）：
   * - 取消 `trialUpgradePinnedResource` 自动写入站点样式（在任何分支对 `SiteContentStore` 均严格零写入）；
   * - 保留版本固定、更新发现、新旧比较、试排预览、用户主动确认应用（`applyTrialToSite`）、失败保留旧版与一键撤销恢复（`undoAppliedTrial`）完整能力；
   * - 目标版本许可缺失或为 `unverified` 时明确标记 `unverified_version`（严禁从旧版本许可继承推断）。
   */
  async trialUpgradePinnedResource(
    rawOpts: {
      candidateId: string;
      mode?: 'upgrade_if_available' | 'detect_only' | 'recheck_only';
      category?: InspirationCategory;
    },
    now: Date = new Date(),
  ): Promise<{
    upgraded: boolean;
    checkStatus:
      | 'no_update_available'
      | 'rechecked_unchanged'
      | 'unverified_version'
      | 'update_detected_pending'
      | 'succeeded'
      | 'rolled_back_on_failure';
    failureReason: string | null;
    binding: PinnedResourceBinding;
    trial?: DigestTrialRecord;
    view: ProjectInspirationView;
    contentWorkspace: SiteContentWorkspaceView;
  }> {
    const opts = TrialUpgradePinnedResourceOptionsSchema.parse(rawOpts);
    const cat = opts.category ?? 'service_pricing';
    const mode = opts.mode ?? 'upgrade_if_available';
    return this.gate.runTracked(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      const existing = cur.pinnedResources.find((p) => p.candidateId === opts.candidateId);
      if (!existing) {
        throw new Error(`当前项目尚未固定采用资源：${opts.candidateId}`);
      }
      const [globalLib, curWorkspace] = await Promise.all([
        this.globalStore.readLibrary(now),
        this.siteContentStore.peekWorkspace(now),
      ]);
      const cand = globalLib.candidates.find((c) => c.id === opts.candidateId) ?? null;

      const pinnedIsVerified = isVerifiedImmutableResourceVersion(existing.pinnedVersion);
      const candUpdateRaw = cand?.availableUpdateVersion?.trim() || null;

      // 1) 当前已固定绑定本身未经不可变版本核实（如 unverified-head / clue-v1）→ 一律拒绝报告升级成功，且对当前站点内容零写入
      if (!pinnedIsVerified) {
        const reason =
          '该资源绑定时尚未取得不可变 40 位提交 SHA 或正式语义发布版（unverified-head），不能执行版本升级；请手动重新试排新方案或一键撤销恢复。';
        const unverifiedBinding: PinnedResourceBinding = {
          ...existing,
          lastUpgradeAttemptVersion: null,
          lastUpgradeStatus: 'unverified_version',
          lastUpgradeFailureReason: reason,
        };
        const saved = await this.commitLocked(
          store,
          stored.revision,
          {
            ...cur,
            pinnedResources: cur.pinnedResources.map((p) =>
              p.candidateId === opts.candidateId ? unverifiedBinding : p,
            ),
            updatedAt: now.toISOString(),
          },
          'project_inspiration_unverified_version',
        );
        return {
          upgraded: false,
          checkStatus: 'unverified_version',
          failureReason: reason,
          binding: unverifiedBinding,
          view: await this.buildViewFromStored(saved, cat, now),
          contentWorkspace: curWorkspace,
        };
      }

      // 2) 仅重新核验当前已固定版本，或主进程记录中无可用更新（对站点内容零写入）
      if (mode === 'recheck_only' || candUpdateRaw === null || candUpdateRaw === existing.pinnedVersion) {
        const statusTag = mode === 'recheck_only' ? 'rechecked_unchanged' : 'no_update_available';
        const unchangedBinding: PinnedResourceBinding = {
          ...existing,
          lastUpgradeAttemptVersion: null,
          lastUpgradeStatus: statusTag,
          lastUpgradeFailureReason: null,
        };
        const saved = await this.commitLocked(
          store,
          stored.revision,
          {
            ...cur,
            pinnedResources: cur.pinnedResources.map((p) =>
              p.candidateId === opts.candidateId ? unchangedBinding : p,
            ),
            updatedAt: now.toISOString(),
          },
          `project_inspiration_${statusTag}`,
        );
        return {
          upgraded: false,
          checkStatus: statusTag,
          failureReason: null,
          binding: unchangedBinding,
          view: await this.buildViewFromStored(saved, cat, now),
          contentWorkspace: curWorkspace,
        };
      }

      // 3) 若主进程候选上挂接的待升级版本本身未通过不可变格式校验，拒绝升级且零写入站点内容
      if (!isVerifiedImmutableResourceVersion(candUpdateRaw)) {
        const reason = `待核验更新标识（${candUpdateRaw}）不是不可变提交 SHA 或正式语义版本号，已拒绝升级并保留版本 ${existing.pinnedVersion}。`;
        const rejectedBinding: PinnedResourceBinding = {
          ...existing,
          lastUpgradeAttemptVersion: candUpdateRaw,
          lastUpgradeStatus: 'unverified_version',
          lastUpgradeFailureReason: reason,
        };
        const saved = await this.commitLocked(
          store,
          stored.revision,
          {
            ...cur,
            pinnedResources: cur.pinnedResources.map((p) =>
              p.candidateId === opts.candidateId ? rejectedBinding : p,
            ),
            updatedAt: now.toISOString(),
          },
          'project_inspiration_reject_unverified_target',
        );
        return {
          upgraded: false,
          checkStatus: 'unverified_version',
          failureReason: reason,
          binding: rejectedBinding,
          view: await this.buildViewFromStored(saved, cat, now),
          contentWorkspace: curWorkspace,
        };
      }

      // 4) M01 要求 7：目标版本许可缺失或为 unverified 时明确标记未核实（严禁继承旧版本许可证）
      const targetLicenseRaw = cand?.pendingUpdateCodeLicense?.trim() || '';
      if (!targetLicenseRaw || targetLicenseRaw.toLowerCase() === 'unverified') {
        const reason = `待升级新版本（${candUpdateRaw}）缺少已核实的许可证信息（未核实），系统禁止沿用旧版许可推断；已保留当前固定版本 ${existing.pinnedVersion}。`;
        const unverifiedLicenseBinding: PinnedResourceBinding = {
          ...existing,
          lastUpgradeAttemptVersion: candUpdateRaw,
          lastUpgradeStatus: 'unverified_version',
          lastUpgradeFailureReason: reason,
        };
        const saved = await this.commitLocked(
          store,
          stored.revision,
          {
            ...cur,
            pinnedResources: cur.pinnedResources.map((p) =>
              p.candidateId === opts.candidateId ? unverifiedLicenseBinding : p,
            ),
            updatedAt: now.toISOString(),
          },
          'project_inspiration_unverified_target_license',
        );
        return {
          upgraded: false,
          checkStatus: 'unverified_version',
          failureReason: reason,
          binding: unverifiedLicenseBinding,
          view: await this.buildViewFromStored(saved, cat, now),
          contentWorkspace: curWorkspace,
        };
      }

      // 5) 评估目标新版本的许可证合规性、破坏性变更、用色保护锁与对比度（对 SiteContentStore 始终严格零写入！）
      const resolvedStylePatch = cand?.pendingUpdateStylePatch ?? undefined;
      const resolvedBreakingNote = cand?.pendingUpdateBreakingNote ?? null;

      const evaluated = evaluatePinnedResourceUpgrade({
        binding: existing,
        currentSiteStyle: curWorkspace.record.styleOverrides,
        newVersion: candUpdateRaw,
        newCodeLicense: targetLicenseRaw,
        ...(resolvedStylePatch ? { newStylePatch: resolvedStylePatch } : {}),
        breakingChangeNote: resolvedBreakingNote,
        lockPalette: cur.fieldLocks.lockPalette,
      });

      if (!evaluated.ok) {
        const saved = await this.commitLocked(
          store,
          stored.revision,
          {
            ...cur,
            pinnedResources: cur.pinnedResources.map((p) =>
              p.candidateId === opts.candidateId ? evaluated.updatedBinding : p,
            ),
            updatedAt: now.toISOString(),
          },
          'project_inspiration_upgrade_rollback',
        );
        return {
          upgraded: false,
          checkStatus: 'rolled_back_on_failure',
          failureReason: evaluated.failureReason,
          binding: evaluated.updatedBinding,
          view: await this.buildViewFromStored(saved, cat, now),
          contentWorkspace: curWorkspace,
        };
      }

      const pendingBinding: PinnedResourceBinding = {
        ...existing,
        lastUpgradeAttemptVersion: candUpdateRaw,
        lastUpgradeStatus: 'update_detected_pending',
        lastUpgradeFailureReason: null,
      };

      if (mode === 'detect_only') {
        const saved = await this.commitLocked(
          store,
          stored.revision,
          {
            ...cur,
            pinnedResources: cur.pinnedResources.map((p) =>
              p.candidateId === opts.candidateId ? pendingBinding : p,
            ),
            updatedAt: now.toISOString(),
          },
          'project_inspiration_update_detected',
        );
        return {
          upgraded: false,
          checkStatus: 'update_detected_pending',
          failureReason: null,
          binding: pendingBinding,
          view: await this.buildViewFromStored(saved, cat, now),
          contentWorkspace: curWorkspace,
        };
      }

      // 生成新旧比较试排预览卡（status: 'preview_ready'，携带 baseSiteRevision 与 upgradeTargets），由用户主动确认应用并随时可一键撤销恢复旧版
      const iso = now.toISOString();
      const beforeStyle = structuredClone(curWorkspace.record.styleOverrides);
      const afterStyle = structuredClone(evaluated.effectiveStyle);
      const contrast = measureContrastRatio(
        afterStyle.customPalette?.background ?? '#FFFFFF',
        afterStyle.customPalette?.text ?? '#1F2328',
      );
      const styleDiffParts: string[] = [];
      if (beforeStyle.spacingScale !== afterStyle.spacingScale) {
        styleDiffParts.push(`留白 ${beforeStyle.spacingScale} → ${afterStyle.spacingScale}`);
      }
      if (beforeStyle.headingHierarchy !== afterStyle.headingHierarchy) {
        styleDiffParts.push(`标题字阶 ${beforeStyle.headingHierarchy} → ${afterStyle.headingHierarchy}`);
      }
      if (beforeStyle.cardImageRatio !== afterStyle.cardImageRatio) {
        styleDiffParts.push(`图幅 ${beforeStyle.cardImageRatio} → ${afterStyle.cardImageRatio}`);
      }
      if (beforeStyle.motionIntensity !== afterStyle.motionIntensity) {
        styleDiffParts.push(`动效 ${beforeStyle.motionIntensity} → ${afterStyle.motionIntensity}`);
      }
      if (JSON.stringify(beforeStyle.customPalette) !== JSON.stringify(afterStyle.customPalette)) {
        styleDiffParts.push('配色方案更新');
      }
      const styleDiffSummary =
        styleDiffParts.length > 0 ? styleDiffParts.join('、') : '保持你现有的自定义样式参数不变';

      const upgradeTrial: DigestTrialRecord = {
        id: makeInspirationId('trial-upg'),
        pipelineKind: 'principle_to_bounded_layout',
        recommendationOrigin: 'local_rule',
        sourceCandidateIds: [opts.candidateId],
        targetScope: cand?.targetSitePart ?? 'whole_site',
        selectedDimension: null,
        cropBox: null,
        summaryTitle: `资源版本升级试排预览（${opts.candidateId}：${existing.pinnedVersion} → ${candUpdateRaw}）`.slice(
          0,
          160,
        ),
        preservedFactsNote: `尚未自动改写当前站点样式；你现有的文案、价格、照片及已锁定项 100% 保持原样（当前固定版本仍为 ${existing.pinnedVersion}）。`.slice(
          0,
          300,
        ),
        changedFactsNote: `新旧版本比较：版本 ${existing.pinnedVersion}（${existing.pinnedCodeLicense}） → ${candUpdateRaw}（${targetLicenseRaw}）；样式变化：${styleDiffSummary}。`.slice(
          0,
          300,
        ),
        tradeoffCostNote: `手机端可读对比度 ${contrast}:1；点击「确认应用到本项目」后才正式切换至 ${candUpdateRaw}，应用后仍可随时一键撤销恢复旧版 ${existing.pinnedVersion}。`.slice(
          0,
          300,
        ),
        beforeStyle,
        afterStyle,
        beforeLayoutVariant: curWorkspace.record.layoutVariant,
        afterLayoutVariant: curWorkspace.record.layoutVariant,
        baseSiteRevision: curWorkspace.revision,
        upgradeTargets: {
          [opts.candidateId]: {
            version: candUpdateRaw,
            codeLicense: targetLicenseRaw,
          },
        },
        mobileCheckPassed: true,
        contrastRatioMeasured: contrast,
        lockIntegrityPassed: true,
        regressionBlockReason: null,
        toolFindings: [],
        status: 'preview_ready',
        createdAt: iso,
        decidedAt: null,
      };

      const saved = await this.commitLocked(
        store,
        stored.revision,
        {
          ...cur,
          pinnedResources: cur.pinnedResources.map((p) =>
            p.candidateId === opts.candidateId ? pendingBinding : p,
          ),
          trials: [...cur.trials, upgradeTrial].slice(-60),
          updatedAt: iso,
        },
        'project_inspiration_upgrade_preview_ready',
      );
      return {
        upgraded: false,
        checkStatus: 'update_detected_pending',
        failureReason: null,
        binding: pendingBinding,
        trial: upgradeTrial,
        view: await this.buildViewFromStored(saved, cat, now),
        contentWorkspace: curWorkspace,
      };
    });
  }

  async executeProjectMutation(
    rawInput: unknown,
    now: Date = new Date(),
  ): Promise<{
    view?: ProjectInspirationView;
    trial?: DigestTrialRecord;
    trials?: DigestTrialRecord[];
    auditFindingsPage?: TrialAuditFindingsPageResult;
    fragment?: SerendipityFragment;
    savedPreset?: CrossProjectStylePreset;
    upgradeOutcome?: {
      upgraded: boolean;
      checkStatus:
        | 'no_update_available'
        | 'rechecked_unchanged'
        | 'unverified_version'
        | 'update_detected_pending'
        | 'succeeded'
        | 'rolled_back_on_failure';
      failureReason: string | null;
    };
    contentWorkspace?: SiteContentWorkspaceView;
  }> {
    // B04 / 6.1 / M01：运行时强制 .strict() 校验，拒绝任何未声明或已删除字段（如 newVersion / newCodeLicense / simulateIncompatibleBreakingChange）
    const obj = InspirationProjectMutationInputSchema.parse(rawInput);
    const action = obj.action;
    const cat = obj.category ?? 'service_pricing';

    switch (action) {
      case 'set_field_locks': {
        const view = await this.setFieldLocks(
          {
            ...(typeof obj.lockTitle === 'boolean' ? { lockTitle: obj.lockTitle } : {}),
            ...(typeof obj.lockBody === 'boolean' ? { lockBody: obj.lockBody } : {}),
            ...(typeof obj.lockPhotos === 'boolean' ? { lockPhotos: obj.lockPhotos } : {}),
            ...(typeof obj.lockPalette === 'boolean' ? { lockPalette: obj.lockPalette } : {}),
          },
          cat,
          now,
        );
        return { view };
      }
      case 'save_preference': {
        const dimension: AestheticDimension =
          obj.dimension === 'palette' ||
          obj.dimension === 'typography' ||
          obj.dimension === 'layout' ||
          obj.dimension === 'motion'
            ? obj.dimension
            : 'spacing';
        const polarity = obj.polarity === 'exclude' ? 'exclude' : 'like';
        const scope: PreferenceScope =
          obj.scope === 'this_time' || obj.scope === 'all_projects' ? obj.scope : 'this_project';
        const view = await this.savePreference(
          {
            candidateId: typeof obj.candidateId === 'string' ? obj.candidateId : null,
            dimension,
            polarity,
            desiredValueHint: typeof obj.desiredValueHint === 'string' ? obj.desiredValueHint : '',
            userQuote: String(obj.userQuote ?? ''),
            scope,
            category: cat,
          },
          now,
        );
        return { view };
      }
      case 'delete_preference': {
        const view = await this.deletePreference(String(obj.preferenceId ?? ''), cat, now);
        return { view };
      }
      case 'reset_preferences': {
        const view = await this.resetProjectPreferences(
          { alsoClearGlobal: obj.alsoClearGlobal === true, category: cat },
          now,
        );
        return { view };
      }
      case 'run_principle_digest': {
        const res = await this.runPrincipleDigest(
          {
            candidateId: typeof obj.candidateId === 'string' ? obj.candidateId : null,
            principleText: typeof obj.principleText === 'string' ? obj.principleText : undefined,
            targetScope:
              obj.targetScope === 'hero' ||
              obj.targetScope === 'content_list' ||
              obj.targetScope === 'pricing' ||
              obj.targetScope === 'hotspot_showcase'
                ? obj.targetScope
                : 'whole_site',
            category: cat,
          },
          now,
        );
        return { view: res.view, trial: res.trial };
      }
      case 'run_model_design_digest': {
        const res = await this.runRealModelDesignDigest(
          {
            candidateId: typeof obj.candidateId === 'string' && obj.candidateId.trim() ? obj.candidateId.trim() : null,
            ...(typeof obj.designMaterialText === 'string' ? { designMaterialText: obj.designMaterialText } : {}),
            rebuttalOfTrialId:
              typeof obj.rebuttalOfTrialId === 'string' && obj.rebuttalOfTrialId.trim()
                ? obj.rebuttalOfTrialId.trim()
                : null,
            ...(typeof obj.userRebuttal === 'string' ? { userRebuttal: obj.userRebuttal } : {}),
            targetScope:
              obj.targetScope === 'hero' ||
              obj.targetScope === 'content_list' ||
              obj.targetScope === 'pricing' ||
              obj.targetScope === 'hotspot_showcase'
                ? obj.targetScope
                : 'whole_site',
            category: cat,
          },
          now,
        );
        return { view: res.view, trial: res.trial };
      }
      case 'run_image_region_digest': {
        const cropBox =
          obj.cropBox && typeof obj.cropBox === 'object'
            ? ImageCropBoxSchema.parse(obj.cropBox)
            : undefined;
        const selectedDimension = obj.selectedDimension === 'palette' ? 'palette' : 'spacing';
        const res = await this.runImageRegionDigest(
          {
            candidateId: String(obj.candidateId ?? ''),
            ...(cropBox ? { cropBox } : {}),
            selectedDimension,
            category: cat,
          },
          now,
        );
        return { view: res.view, trial: res.trial };
      }
      case 'run_approved_tool_audit': {
        const res = await this.runApprovedToolAudit(
          {
            candidateId: typeof obj.candidateId === 'string' ? obj.candidateId : null,
            category: cat,
          },
          now,
        );
        return { view: res.view, trial: res.trial };
      }
      case 'read_trial_audit_findings': {
        // R7-02：复用既有 inspirationMutateProject 通道执行严格只读分页查询——零写入 site-content / site-inspiration、不改版本号、收藏或灵感状态
        const auditFindingsPage = await this.readFullTrialAuditFindings(
          String(obj.trialId ?? ''),
          typeof obj.auditPageIndex === 'number' ? { pageIndex: obj.auditPageIndex } : {},
        );
        return { auditFindingsPage };
      }
      case 'generate_just_change_one': {
        const res = await this.generateJustChangeOneVariants(cat, now);
        return { view: res.view, trials: res.trials };
      }
      case 'run_mix_and_match': {
        const res = await this.runMixAndMatchTrial(
          {
            spacingCandidateId:
              typeof obj.spacingCandidateId === 'string' ? obj.spacingCandidateId : null,
            paletteCandidateId:
              typeof obj.paletteCandidateId === 'string' ? obj.paletteCandidateId : null,
            ...(obj.layoutVariantOverride === 'content_first' ||
            obj.layoutVariantOverride === 'action_first'
              ? { layoutVariantOverride: obj.layoutVariantOverride }
              : {}),
            category: cat,
          },
          now,
        );
        return { view: res.view, trial: res.trial };
      }
      case 'apply_trial': {
        const res = await this.applyTrialToSite(String(obj.trialId ?? ''), cat, now);
        return { view: res.view, contentWorkspace: res.contentWorkspace };
      }
      case 'undo_trial': {
        const res = await this.undoAppliedTrial(String(obj.trialId ?? ''), cat, now);
        return { view: res.view, contentWorkspace: res.contentWorkspace };
      }
      case 'save_serendipity_fragment': {
        const dimension: AestheticDimension =
          obj.dimension === 'palette' ||
          obj.dimension === 'typography' ||
          obj.dimension === 'layout' ||
          obj.dimension === 'motion'
            ? obj.dimension
            : 'spacing';
        const res = await this.saveSerendipityFragment(
          {
            trialId: String(obj.trialId ?? ''),
            dimension,
            ...(typeof obj.label === 'string' ? { label: obj.label } : {}),
            category: cat,
          },
          now,
        );
        return { view: res.view, fragment: res.fragment };
      }
      case 'promote_style_to_global': {
        const res = await this.promoteCurrentStyleToGlobal(
          {
            name: String(obj.styleName ?? ''),
            ...(Array.isArray(obj.tags) ? { tags: obj.tags.map(String) } : {}),
            ...(typeof obj.whyChosen === 'string' ? { whyChosen: obj.whyChosen } : {}),
            ...(typeof obj.notSuitableFor === 'string' ? { notSuitableFor: obj.notSuitableFor } : {}),
            category: cat,
          },
          now,
        );
        return { view: res.view, savedPreset: res.preset };
      }
      case 'apply_cross_project_style': {
        const res = await this.applyCrossProjectStyleToProject(String(obj.styleId ?? ''), cat, now);
        return { view: res.view, contentWorkspace: res.contentWorkspace };
      }
      case 'trial_upgrade_pinned_resource': {
        const res = await this.trialUpgradePinnedResource(
          {
            candidateId: String(obj.candidateId ?? ''),
            ...(obj.upgradeCheckMode ? { mode: obj.upgradeCheckMode } : {}),
            category: cat,
          },
          now,
        );
        return {
          view: res.view,
          ...(res.trial ? { trial: res.trial } : {}),
          contentWorkspace: res.contentWorkspace,
          upgradeOutcome: {
            upgraded: res.upgraded,
            checkStatus: res.checkStatus,
            failureReason: res.failureReason,
          },
        };
      }
      default:
        throw new Error(`不支持的项目灵感操作：${action}`);
    }
  }
}
