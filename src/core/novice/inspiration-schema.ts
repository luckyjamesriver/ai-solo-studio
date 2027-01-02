import { z } from 'zod';
import { SiteStyleOverridesSchema } from './content-schema.js';

export const INSPIRATION_ENTITY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,79}$/;

export const InspirationCategorySchema = z.enum([
  'service_pricing',
  'gallery_portfolio',
  'editorial_notes',
  'chinese_typography',
  'responsive_audit',
]);
export type InspirationCategory = z.infer<typeof InspirationCategorySchema>;

export const InspirationResourceClassSchema = z.enum([
  'design_principle',
  'compatible_component',
  'tool_candidate',
  'external_service_or_framework',
]);
export type InspirationResourceClass = z.infer<typeof InspirationResourceClassSchema>;

export const InspirationAdaptStatusSchema = z.enum([
  'inspiration_only',
  'can_trial',
  'ready_to_apply',
  'awaiting_adaptation',
  'unavailable',
]);
export type InspirationAdaptStatus = z.infer<typeof InspirationAdaptStatusSchema>;

export const ExtractionConfidenceBucketSchema = z.enum([
  'explicit',
  'ambiguous',
  'extended',
]);
export type ExtractionConfidenceBucket = z.infer<typeof ExtractionConfidenceBucketSchema>;

/**
 * APP-18 / APP-25：代码许可、资源文件授权、商用/再分发条件、服务或接口费用四项严格分列。
 * 未知绝不当免费；免费开源代码但绑定付费云服务单独标 `free_code_paid_service`。
 */
export const LicenseAndCostSplitSchema = z
  .object({
    codeLicense: z.string().min(1).max(64),
    assetLicense: z.enum(['included_open', 'separate_or_restricted', 'unverified']),
    commercialRedistributionStatus: z.enum([
      'verified_allowed',
      'personal_reference_only',
      'restricted',
      'unverified',
    ]),
    serviceCostStatus: z.enum([
      'free_local',
      'free_code_paid_service',
      'paid_subscription',
      'unknown_cost',
    ]),
    exitAndMigrationCostNote: z.string().max(300),
  })
  .strict();
export type LicenseAndCostSplit = z.infer<typeof LicenseAndCostSplitSchema>;

export const QuarantinedCommandSchema = z
  .object({
    snippet: z.string().min(1).max(240),
    reason: z.string().min(1).max(240),
  })
  .strict();
export type QuarantinedCommand = z.infer<typeof QuarantinedCommandSchema>;

export const ResourceMentionEvidenceSchema = z
  .object({
    sourceTitle: z.string().min(1).max(200),
    sourceOrigin: z.string().min(1).max(300),
    excerpt: z.string().max(300),
    recordedAt: z.string().min(1).max(64),
  })
  .strict();
export type ResourceMentionEvidence = z.infer<typeof ResourceMentionEvidenceSchema>;

export const ImageCropBoxSchema = z
  .object({
    xRatio: z.number().min(0).max(1),
    yRatio: z.number().min(0).max(1),
    widthRatio: z.number().gt(0).max(1),
    heightRatio: z.number().gt(0).max(1),
  })
  .strict();
export type ImageCropBox = z.infer<typeof ImageCropBoxSchema>;

export const InspirationCandidateSchema = z
  .object({
    id: z.string().regex(INSPIRATION_ENTITY_ID_RE),
    /** 稳定仓库标识（如 github:12345 或 github:owner/repo），同一仓库改名或多子目录据此合并热门榜名次 */
    stableRepoId: z.string().max(160).nullable(),
    /** 同一仓库下的不同子目录或具体文件路径（APP-16：同仓合并名次但子目录仍可区分） */
    repoSubpath: z.string().max(240),
    title: z.string().min(1).max(160),
    author: z.string().max(120),
    category: InspirationCategorySchema,
    resourceClass: InspirationResourceClassSchema,
    adaptStatus: InspirationAdaptStatusSchema,
    extractionBucket: ExtractionConfidenceBucketSchema,
    /** 日常白话说明：能改善什么、在哪个部位见效、适合与不适合情形 */
    plainImprovementSummary: z.string().min(1).max(400),
    targetSitePart: z.enum(['whole_site', 'hero', 'content_list', 'pricing', 'hotspot_showcase']),
    suitableFor: z.string().max(240),
    notSuitableFor: z.string().max(240),
    stars: z.number().int().min(0).nullable(),
    language: z.string().max(60).nullable(),
    verifiedVersion: z.string().min(1).max(64),
    availableUpdateVersion: z.string().max(64).nullable(),
    pendingUpdateCodeLicense: z.string().max(64).nullable().optional(),
    pendingUpdateStylePatch: SiteStyleOverridesSchema.partial().nullable().optional(),
    pendingUpdateBreakingNote: z.string().max(300).nullable(),
    licenseAndCost: LicenseAndCostSplitSchema,
    /** 发现或导入来源标记（严格区分实时 GitHub、缓存、本地内置核准库、用户导入、测试样本） */
    originKind: z.enum([
      'live_github_rest',
      'cached_github_rest',
      'local_curated',
      'user_imported',
      'test_fixture',
    ]),
    fetchStatus: z.enum(['ok', 'restricted_needs_supplement', 'offline_local_only']),
    restrictedBodyNote: z.string().max(300).nullable(),
    supplementedBodyText: z.string().max(8000).nullable(),
    referenceAssetId: z.string().max(80).nullable(),
    referenceAssetExt: z.enum(['.png', '.jpg', '.webp', '.gif']).nullable(),
    referenceCropBox: ImageCropBoxSchema.nullable(),
    userNote: z.string().max(500),
    /** 个人收藏标记（APP-17：收藏不占热门榜名额） */
    bookmarked: z.boolean(),
    isPersonalBookmarkOnly: z.boolean(),
    /** 可转化为受限参数的原则文本或建议样式补丁 */
    principleRuleText: z.string().max(1000).nullable(),
    suggestedStylePatch: SiteStyleOverridesSchema.partial().nullable(),
    approvedToolAdapterId: z.string().max(80).nullable(),
    quarantinedCommands: z.array(QuarantinedCommandSchema).max(20),
    evidenceMentions: z.array(ResourceMentionEvidenceSchema).min(1).max(20),
    reversibleScopeNote: z.string().max(240),
    checkedAt: z.string().min(1).max(64),
  })
  .strict();
export type InspirationCandidate = z.infer<typeof InspirationCandidateSchema>;

export const DiscoveryCompletenessSchema = z.enum([
  'complete',
  'shortage',
  'partial_results',
  'rate_limited',
  'offline',
  'expired_cache',
  'local_only',
]);
export type DiscoveryCompleteness = z.infer<typeof DiscoveryCompletenessSchema>;

export const DiscoveryQuerySnapshotSchema = z
  .object({
    queryKey: z.string().min(1).max(160),
    category: InspirationCategorySchema,
    purposeKeywords: z.string().min(1).max(160),
    requestedTopN: z.number().int().min(1).max(100),
    usableOnly: z.boolean(),
    languageFilter: z.string().max(40).nullable(),
    completeness: DiscoveryCompletenessSchema,
    completenessPlainNote: z.string().min(1).max(400),
    originKind: z.enum(['live_github_rest', 'cached_github_rest', 'local_curated', 'test_fixture']),
    pagesFetched: z.number().int().min(0).max(10),
    totalMatchedCount: z.number().int().min(0),
    matchedCandidateIds: z.array(z.string().regex(INSPIRATION_ENTITY_ID_RE)).max(100).optional(),
    snapshotCandidates: z.array(InspirationCandidateSchema).max(100).optional(),
    leaderboardIds: z.array(z.string().regex(INSPIRATION_ENTITY_ID_RE)).max(100),
    fetchedAt: z.string().min(1).max(64),
    expiresAt: z.string().min(1).max(64),
  })
  .strict();
export type DiscoveryQuerySnapshot = z.infer<typeof DiscoveryQuerySnapshotSchema>;

export const AestheticDimensionSchema = z.enum([
  'spacing',
  'palette',
  'typography',
  'layout',
  'motion',
]);
export type AestheticDimension = z.infer<typeof AestheticDimensionSchema>;

export const PreferenceScopeSchema = z.enum([
  'this_time',
  'this_project',
  'all_projects',
]);
export type PreferenceScope = z.infer<typeof PreferenceScopeSchema>;

export const AestheticPreferenceRuleSchema = z
  .object({
    id: z.string().regex(INSPIRATION_ENTITY_ID_RE),
    candidateId: z.string().regex(INSPIRATION_ENTITY_ID_RE).nullable(),
    dimension: AestheticDimensionSchema,
    polarity: z.enum(['like', 'exclude']),
    desiredValueHint: z.string().max(120),
    userQuote: z.string().min(1).max(240),
    scope: PreferenceScopeSchema,
    createdAt: z.string().min(1).max(64),
  })
  .strict();
export type AestheticPreferenceRule = z.infer<typeof AestheticPreferenceRuleSchema>;

/**
 * APP-24：用户主动跨项目复用的「我的样式」（严格剥离原项目照片、站名、品牌、价格与私有内容）。
 */
export const CrossProjectStylePresetSchema = z
  .object({
    id: z.string().regex(INSPIRATION_ENTITY_ID_RE),
    name: z.string().min(1).max(80),
    tags: z.array(z.string().min(1).max(30)).max(10),
    whyChosen: z.string().max(300),
    notSuitableFor: z.string().max(300),
    styleOverrides: SiteStyleOverridesSchema,
    preferredLayoutVariant: z.enum(['content_first', 'action_first']).nullable(),
    archived: z.boolean(),
    createdAt: z.string().min(1).max(64),
  })
  .strict();
export type CrossProjectStylePreset = z.infer<typeof CrossProjectStylePresetSchema>;

export const FieldLockConfigSchema = z
  .object({
    lockTitle: z.boolean(),
    lockBody: z.boolean(),
    lockPhotos: z.boolean(),
    lockPalette: z.boolean(),
  })
  .strict();
export type FieldLockConfig = z.infer<typeof FieldLockConfigSchema>;

export const ToolAuditFindingSchema = z
  .object({
    ruleId: z.string().min(1).max(80),
    severity: z.enum(['warn', 'info']),
    file: z.string().min(1).max(160),
    line: z.number().int().min(1),
    selector: z.string().min(1).max(160),
    measuredValue: z.string().min(1).max(200),
    plainExplanation: z.string().min(1).max(300),
    plainFix: z.string().min(1).max(300),
  })
  .strict();
export type ToolAuditFinding = z.infer<typeof ToolAuditFindingSchema>;

export const PinnedResourceBindingSchema = z
  .object({
    candidateId: z.string().regex(INSPIRATION_ENTITY_ID_RE),
    pinnedVersion: z.string().min(1).max(64),
    pinnedStyleSnapshot: SiteStyleOverridesSchema,
    pinnedCodeLicense: z.string().min(1).max(64),
    lastUpgradeAttemptVersion: z.string().max(64).nullable(),
    lastUpgradeStatus: z.enum([
      'none',
      'no_update_available',
      'rechecked_unchanged',
      'unverified_version',
      'update_detected_pending',
      'succeeded',
      'rolled_back_on_failure',
    ]),
    lastUpgradeFailureReason: z.string().max(300).nullable(),
    pinnedAt: z.string().min(1).max(64),
  })
  .strict();
export type PinnedResourceBinding = z.infer<typeof PinnedResourceBindingSchema>;

export const ToolAuditOverflowPageSchema = z
  .object({
    schemaVersion: z.literal(1),
    trialId: z.string().regex(INSPIRATION_ENTITY_ID_RE),
    pageIndex: z.number().int().min(1),
    totalPages: z.number().int().min(1),
    totalFindingsCount: z.number().int().min(0),
    totalWarnCount: z.number().int().min(0),
    findings: z.array(ToolAuditFindingSchema).max(2000),
    createdAt: z.string().min(1).max(64),
  })
  .strict();
export type ToolAuditOverflowPage = z.infer<typeof ToolAuditOverflowPageSchema>;

export const PinnedResourceUpgradeTargetSchema = z
  .object({
    version: z.string().min(1).max(64),
    codeLicense: z.string().min(1).max(64),
  })
  .strict();
export type PinnedResourceUpgradeTarget = z.infer<typeof PinnedResourceUpgradeTargetSchema>;

export const DigestTrialRecordSchema = z
  .object({
    id: z.string().regex(INSPIRATION_ENTITY_ID_RE),
    pipelineKind: z.enum([
      'principle_to_bounded_layout',
      'image_region_dimension',
      'approved_tool_check',
      'just_change_one',
      'mix_and_match',
      'real_model_design_digest',
    ]),
    recommendationOrigin: z.enum(['local_rule', 'real_model']),
    modelLabel: z.string().max(160).nullable().optional(),
    rebuttalOfTrialId: z.string().regex(INSPIRATION_ENTITY_ID_RE).nullable().optional(),
    userRebuttalQuote: z.string().max(300).nullable().optional(),
    sourceCandidateIds: z.array(z.string().regex(INSPIRATION_ENTITY_ID_RE)).max(10),
    targetScope: z.enum(['whole_site', 'hero', 'content_list', 'pricing', 'hotspot_showcase']),
    selectedDimension: AestheticDimensionSchema.nullable(),
    cropBox: ImageCropBoxSchema.nullable(),
    summaryTitle: z.string().min(1).max(160),
    preservedFactsNote: z.string().min(1).max(300),
    changedFactsNote: z.string().min(1).max(300),
    tradeoffCostNote: z.string().min(1).max(300),
    beforeStyle: SiteStyleOverridesSchema,
    afterStyle: SiteStyleOverridesSchema,
    beforeLayoutVariant: z.enum(['content_first', 'action_first']),
    afterLayoutVariant: z.enum(['content_first', 'action_first']),
    baseSiteRevision: z.number().int().min(0).optional(),
    upgradeTargets: z
      .record(z.string().regex(INSPIRATION_ENTITY_ID_RE), PinnedResourceUpgradeTargetSchema)
      .optional(),
    appliedSequence: z.number().int().min(1).optional(),
    appliedAfterContentVersion: z.number().int().min(0).optional(),
    appliedAfterStyle: SiteStyleOverridesSchema.optional(),
    appliedAfterLayoutVariant: z.enum(['content_first', 'action_first']).optional(),
    beforePinnedResources: z.array(PinnedResourceBindingSchema).max(40).optional(),
    appliedAfterPinnedResources: z.array(PinnedResourceBindingSchema).max(40).optional(),
    mobileCheckPassed: z.boolean(),
    contrastRatioMeasured: z.number().min(1).max(21),
    lockIntegrityPassed: z.boolean(),
    regressionBlockReason: z.string().max(300).nullable(),
    totalAuditFindingsCount: z.number().int().min(0).optional(),
    totalAuditWarnCount: z.number().int().min(0).optional(),
    overflowAuditPageIds: z.array(z.string().min(1).max(160)).max(250).optional(),
    toolFindings: z.array(ToolAuditFindingSchema).max(2000),
    status: z.enum(['preview_ready', 'applied', 'undone', 'rejected', 'blocked_regression']),
    createdAt: z.string().min(1).max(64),
    decidedAt: z.string().max(64).nullable(),
  })
  .strict();
export type DigestTrialRecord = z.infer<typeof DigestTrialRecordSchema>;

export const SerendipityFragmentSchema = z
  .object({
    id: z.string().regex(INSPIRATION_ENTITY_ID_RE),
    fromTrialId: z.string().regex(INSPIRATION_ENTITY_ID_RE),
    dimension: AestheticDimensionSchema,
    label: z.string().min(1).max(120),
    savedStylePatch: SiteStyleOverridesSchema.partial(),
    createdAt: z.string().min(1).max(64),
  })
  .strict();
export type SerendipityFragment = z.infer<typeof SerendipityFragmentSchema>;

export const GlobalInspirationLibrarySchema = z
  .object({
    schemaVersion: z.literal(1),
    topN: z.number().int().min(1).max(100),
    onlineDiscoveryMode: z.enum(['local_only', 'consented_online']),
    inspirationOnlineConsentAt: z.string().max(64).nullable().optional(),
    usableOnlyFilter: z.boolean(),
    learningPaused: z.boolean(),
    allowExplorationDirection: z.boolean(),
    candidates: z.array(InspirationCandidateSchema).max(400),
    querySnapshots: z.array(DiscoveryQuerySnapshotSchema).max(40),
    crossProjectStyles: z.array(CrossProjectStylePresetSchema).max(50),
    globalPreferences: z.array(AestheticPreferenceRuleSchema).max(100),
    updatedAt: z.string().min(1).max(64),
  })
  .strict();
export type GlobalInspirationLibrary = z.infer<typeof GlobalInspirationLibrarySchema>;

export const ProjectInspirationRecordSchema = z
  .object({
    schemaVersion: z.literal(1),
    fieldLocks: FieldLockConfigSchema,
    applySequenceCounter: z.number().int().min(0).optional(),
    projectPreferences: z.array(AestheticPreferenceRuleSchema).max(100),
    trials: z.array(DigestTrialRecordSchema).max(60),
    pinnedResources: z.array(PinnedResourceBindingSchema).max(40),
    serendipityFragments: z.array(SerendipityFragmentSchema).max(40),
    updatedAt: z.string().min(1).max(64),
  })
  .strict();
export type ProjectInspirationRecord = z.infer<typeof ProjectInspirationRecordSchema>;

/**
 * B04 / 6.1：全局与项目灵感库 IPC 运行时严格输入校验 Schema（.strict() 拒绝任何未声明或已删除字段，如 publicLinkText / simulateIncompatibleBreakingChange）。
 */
export const InspirationGlobalMutationInputSchema = z
  .object({
    action: z.enum([
      'update_settings',
      'discover_category',
      'import_material',
      'import_from_clipboard',
      'supplement_restricted_body',
      'pick_reference_screenshot',
      'toggle_bookmark',
      'delete_cross_project_style',
      'clear_global_preferences',
    ]),
    category: InspirationCategorySchema.optional(),
    topN: z.number().optional(),
    onlineDiscoveryMode: z.enum(['local_only', 'consented_online']).optional(),
    usableOnlyFilter: z.boolean().optional(),
    usableOnly: z.boolean().optional(),
    language: z.string().max(64).optional(),
    forceRefresh: z.boolean().optional(),
    learningPaused: z.boolean().optional(),
    allowExploration: z.boolean().optional(),
    allowExplorationDirection: z.boolean().optional(),
    sourceTitle: z.string().max(240).optional(),
    rawText: z.string().max(120_000).optional(),
    candidateId: z.string().max(120).optional(),
    bodyText: z.string().max(60_000).optional(),
    userNote: z.string().max(1000).optional(),
    cropBox: ImageCropBoxSchema.optional(),
    bookmarked: z.boolean().optional(),
    styleId: z.string().max(120).optional(),
  })
  .strict();
export type InspirationGlobalMutationInputParsed = z.infer<typeof InspirationGlobalMutationInputSchema>;

export const InspirationProjectMutationInputSchema = z
  .object({
    action: z.enum([
      'set_field_locks',
      'save_preference',
      'delete_preference',
      'reset_preferences',
      'run_principle_digest',
      'run_model_design_digest',
      'run_image_region_digest',
      'run_approved_tool_audit',
      'read_trial_audit_findings',
      'generate_just_change_one',
      'run_mix_and_match',
      'apply_trial',
      'undo_trial',
      'save_serendipity_fragment',
      'promote_style_to_global',
      'apply_cross_project_style',
      'trial_upgrade_pinned_resource',
    ]),
    category: InspirationCategorySchema.optional(),
    lockTitle: z.boolean().optional(),
    lockBody: z.boolean().optional(),
    lockPhotos: z.boolean().optional(),
    lockPalette: z.boolean().optional(),
    candidateId: z.string().max(120).nullable().optional(),
    dimension: AestheticDimensionSchema.optional(),
    polarity: z.enum(['like', 'exclude']).optional(),
    desiredValueHint: z.string().max(200).optional(),
    userQuote: z.string().max(500).optional(),
    scope: PreferenceScopeSchema.optional(),
    preferenceId: z.string().max(120).optional(),
    alsoClearGlobal: z.boolean().optional(),
    principleText: z.string().max(8000).optional(),
    designMaterialText: z.string().max(20_000).optional(),
    rebuttalOfTrialId: z.string().max(120).nullable().optional(),
    userRebuttal: z.string().max(2000).optional(),
    targetScope: z.enum(['whole_site', 'hero', 'content_list', 'pricing', 'hotspot_showcase']).optional(),
    cropBox: ImageCropBoxSchema.optional(),
    selectedDimension: z.enum(['spacing', 'palette']).optional(),
    spacingCandidateId: z.string().max(120).nullable().optional(),
    paletteCandidateId: z.string().max(120).nullable().optional(),
    layoutVariantOverride: z.enum(['content_first', 'action_first']).optional(),
    trialId: z.string().max(120).optional(),
    auditPageIndex: z.number().int().min(0).max(250).optional(),
    label: z.string().max(200).optional(),
    styleName: z.string().max(120).optional(),
    tags: z.array(z.string().max(40)).max(20).optional(),
    whyChosen: z.string().max(400).optional(),
    notSuitableFor: z.string().max(400).optional(),
    styleId: z.string().max(120).optional(),
    upgradeCheckMode: z.enum(['upgrade_if_available', 'detect_only', 'recheck_only']).optional(),
  })
  .strict();
export type InspirationProjectMutationInputParsed = z.infer<typeof InspirationProjectMutationInputSchema>;

/**
 * M01：试升级主进程方法级严格参数校验（禁止调用方自报 newVersion / newCodeLicense / newStylePatch / breakingChangeNote 决定升级结果）。
 */
export const TrialUpgradePinnedResourceOptionsSchema = z
  .object({
    candidateId: z.string().min(1).max(120),
    mode: z.enum(['upgrade_if_available', 'detect_only', 'recheck_only']).optional(),
    category: InspirationCategorySchema.optional(),
  })
  .strict();
export type TrialUpgradePinnedResourceOptions = z.infer<typeof TrialUpgradePinnedResourceOptionsSchema>;
