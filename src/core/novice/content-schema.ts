import crypto from 'node:crypto';
import { z } from 'zod';

export const STABLE_ENTITY_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const CurrencyCodeSchema = z.enum(['CNY', 'USD', 'HKD', 'EUR', 'JPY']);
export type CurrencyCode = z.infer<typeof CurrencyCodeSchema>;

/**
 * A2 价格契约（APP-09）：
 * - 按货币和整数最小单位（如人民币“分”）存储；
 * - 严格分开：`unset`（无价格/不售卖，如纯文章）、`free`（明确免费 0）、`unconfirmed`（待确认/未定价，不对外公开承诺）、`amount`（已定价正整数最小单位）。
 */
export const ItemPriceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('unset') }).strict(),
  z.object({ kind: z.literal('free'), label: z.string().max(40).optional() }).strict(),
  z.object({ kind: z.literal('unconfirmed'), note: z.string().max(120).optional() }).strict(),
  z
    .object({
      kind: z.literal('amount'),
      currency: CurrencyCodeSchema,
      amountMinor: z.number().int().min(1).max(1_000_000_000),
      unitLabel: z.string().max(24).optional(),
    })
    .strict(),
]);
export type ItemPrice = z.infer<typeof ItemPriceSchema>;

export function formatItemPriceDisplay(price: ItemPrice): string | null {
  switch (price.kind) {
    case 'unset':
      return null;
    case 'free':
      return price.label?.trim() || '免费';
    case 'unconfirmed':
      return price.note?.trim() ? `价格待确认（${price.note.trim()}）` : '价格待确认';
    case 'amount': {
      const unit = price.unitLabel?.trim() ? ` / ${price.unitLabel.trim()}` : '';
      if (price.currency === 'JPY') {
        return `¥${price.amountMinor}${unit}`;
      }
      const major = price.amountMinor / 100;
      const formatted = Number.isInteger(major) ? `${major}` : major.toFixed(2);
      if (price.currency === 'CNY') {
        return `${formatted} 元${unit}`;
      }
      const sym: Record<CurrencyCode, string> = {
        CNY: '¥',
        USD: 'US$',
        HKD: 'HK$',
        EUR: '€',
        JPY: '¥',
      };
      return `${sym[price.currency]}${formatted}${unit}`;
    }
  }
}

export const ContentItemKindSchema = z.enum([
  'service_item',
  'article',
  'gallery_example',
  'faq_note',
  'arrival_guide',
]);
export type ContentItemKind = z.infer<typeof ContentItemKindSchema>;

export const ContentSourceKindSchema = z.enum([
  'manual',
  'csv_import',
  'ai_candidate',
  'vision_candidate',
]);
export type ContentSourceKind = z.infer<typeof ContentSourceKindSchema>;

export const ConfirmationStatusSchema = z.enum(['confirmed', 'unconfirmed']);
export type ConfirmationStatus = z.infer<typeof ConfirmationStatusSchema>;

export const ContentVisibilitySchema = z.enum(['public', 'private_draft']);
export type ContentVisibility = z.infer<typeof ContentVisibilitySchema>;

/**
 * A3 有类型的稳定动作目标（APP-29）：
 * 改按钮文字绝不改变动作目标；目标缺失时显式报错阻断，绝不静默跳到联系区。
 */
export const SiteActionTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('section'), sectionId: z.enum(['pricing', 'content_list', 'hotspot_showcase', 'arrival_copy']) }).strict(),
  z.object({ kind: z.literal('detail_page'), itemId: z.string().regex(STABLE_ENTITY_ID_RE) }).strict(),
  z.object({ kind: z.literal('copy_text'), payload: z.string().min(1).max(400), toastLabel: z.string().max(80).optional() }).strict(),
  z.object({ kind: z.literal('map_search'), query: z.string().min(1).max(200) }).strict(),
  z.object({ kind: z.literal('contact') }).strict(),
]);
export type SiteActionTarget = z.infer<typeof SiteActionTargetSchema>;

export const SiteActionButtonSchema = z
  .object({
    id: z.string().regex(STABLE_ENTITY_ID_RE),
    label: z.string().min(1).max(60),
    target: SiteActionTargetSchema,
  })
  .strict();
export type SiteActionButton = z.infer<typeof SiteActionButtonSchema>;

/**
 * A3 图片比例定位点（APP-30）：
 * `xRatio`、`yRatio` 按图像自身宽高比例（0..1）保存；缩放与留白后仍对齐；替换图片时置位 `needsReviewAfterReplace: true`。
 */
export const ImageHotspotSchema = z
  .object({
    id: z.string().regex(STABLE_ENTITY_ID_RE),
    xRatio: z.number().min(0).max(1),
    yRatio: z.number().min(0).max(1),
    label: z.string().min(1).max(60),
    description: z.string().max(300),
    linkedItemId: z.string().regex(STABLE_ENTITY_ID_RE).nullable(),
    needsReviewAfterReplace: z.boolean(),
  })
  .strict();
export type ImageHotspot = z.infer<typeof ImageHotspotSchema>;

export const MediaAssetRecordSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{2,63}$/),
    originalFilename: z.string().min(1).max(200),
    format: z.enum(['png', 'jpeg', 'webp', 'gif']),
    ext: z.enum(['.png', '.jpg', '.webp', '.gif']),
    mimeType: z.string().min(5).max(64),
    width: z.number().int().min(1).max(20000),
    height: z.number().int().min(1).max(20000),
    byteSize: z.number().int().min(1),
    originalSha256: z.string().regex(/^[a-f0-9]{64}$/),
    publicSha256: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
    altText: z.string().min(1).max(200),
    usageRole: z.enum(['item_photo', 'hotspot_diagram', 'gallery_photo', 'private_reference']),
    publicApproved: z.boolean(),
    sameNameNotice: z.string().max(200).nullable(),
    duplicateOfAssetId: z.string().max(64).nullable(),
    hotspots: z.array(ImageHotspotSchema).max(24),
    createdAt: z.string().min(1).max(64),
  })
  .strict();
export type MediaAssetRecord = z.infer<typeof MediaAssetRecordSchema>;

export const ContentItemSchema = z
  .object({
    id: z.string().regex(STABLE_ENTITY_ID_RE),
    kind: ContentItemKindSchema,
    group: z.string().max(60),
    title: z.string().min(1).max(120),
    summary: z.string().max(400),
    body: z.string().max(8000),
    tags: z.array(z.string().min(1).max(40)).max(12),
    price: ItemPriceSchema,
    assetIds: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{2,63}$/)).max(12),
    hasDetailPage: z.boolean(),
    copySnippet: z.string().max(400).nullable(),
    mapSearchQuery: z.string().max(200).nullable(),
    source: ContentSourceKindSchema,
    confirmationStatus: ConfirmationStatusSchema,
    visibility: ContentVisibilitySchema,
    hidden: z.boolean(),
    sortOrder: z.number().int().min(0).max(10000),
    updatedAt: z.string().min(1).max(64),
  })
  .strict();
export type ContentItem = z.infer<typeof ContentItemSchema>;

export const ThreeQuestionsBriefSchema = z
  .object({
    siteTitle: z.string().max(120),
    whatWeDo: z.string().max(500),
    whoReads: z.string().max(500),
    desiredVisitorAction: z.string().max(500),
    showPublicContactSection: z.boolean(),
    publicContactNotice: z.string().max(400),
    arrivalCopyNote: z.string().max(400),
    unconfirmedFacts: z
      .array(
        z
          .object({
            id: z.string().regex(STABLE_ENTITY_ID_RE),
            label: z.string().min(1).max(120),
            draftNote: z.string().max(300),
            confirmed: z.boolean(),
          })
          .strict(),
      )
      .max(20),
  })
  .strict();
export type ThreeQuestionsBrief = z.infer<typeof ThreeQuestionsBriefSchema>;

export const LayoutVariantSchema = z.enum(['content_first', 'action_first']);
export type LayoutVariant = z.infer<typeof LayoutVariantSchema>;

export const SiteStyleOverridesSchema = z
  .object({
    spacingScale: z.enum(['compact', 'balanced', 'airy']),
    headingHierarchy: z.enum(['calm', 'editorial', 'bold_contrast']),
    cardImageRatio: z.enum(['16:10', '4:3', '1:1', '3:4']),
    motionIntensity: z.enum(['none', 'subtle']),
    customPalette: z
      .object({
        background: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
        surface: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
        accent: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
        text: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
      })
      .strict()
      .nullable(),
    appliedInspirationIds: z.array(z.string().max(80)).max(30),
  })
  .strict();
export type SiteStyleOverrides = z.infer<typeof SiteStyleOverridesSchema>;

/**
 * A2 受控 AI 建议候选（APP-11）：
 * 明确区分真实模型、本地规则/模板建议、模拟测试记录；绑定 `baseContentVersion` 与 `allowedFields`。
 */
export const ProposalSourceKindSchema = z.enum(['real_model', 'template_rule', 'simulated_probe']);
export type ProposalSourceKind = z.infer<typeof ProposalSourceKindSchema>;

export const AllowedProposalFieldSchema = z.enum(['title', 'summary', 'body', 'tags', 'ctaLabel']);
export type AllowedProposalField = z.infer<typeof AllowedProposalFieldSchema>;

export const ProposalFieldChangeSchema = z
  .object({
    targetId: z.string().regex(STABLE_ENTITY_ID_RE),
    targetKind: z.enum(['item', 'action']),
    field: AllowedProposalFieldSchema,
    beforeValue: z.string().max(8000),
    afterValue: z.string().max(8000),
    rationale: z.string().min(1).max(400),
    unconfirmedWarning: z.string().max(300).nullable(),
  })
  .strict();
export type ProposalFieldChange = z.infer<typeof ProposalFieldChangeSchema>;

export const AiContentProposalSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{2,63}$/),
    projectId: z.string().min(1).max(64),
    sourceKind: ProposalSourceKindSchema,
    modelLabel: z.string().min(1).max(120),
    baseContentVersion: z.number().int().min(1),
    allowedFields: z.array(AllowedProposalFieldSchema).min(1).max(5),
    changes: z.array(ProposalFieldChangeSchema).min(1).max(20),
    status: z.enum(['pending', 'applied', 'rejected', 'undone', 'blocked']),
    blockReason: z.string().max(400).nullable(),
    createdAt: z.string().min(1).max(64),
    decidedAt: z.string().max(64).nullable(),
  })
  .strict();
export type AiContentProposal = z.infer<typeof AiContentProposalSchema>;

/**
 * A4 推广渠道草稿（APP-36）：小红书图文 & 公众号导读。
 * 未经外网真实发布绝不编造公开网址或宣称“已发”。
 */
export const PromotionChannelSchema = z.enum(['xiaohongshu_note', 'wechat_article_lead']);
export type PromotionChannel = z.infer<typeof PromotionChannelSchema>;

export const PromotionDraftSchema = z
  .object({
    id: z.string().regex(STABLE_ENTITY_ID_RE),
    channel: PromotionChannelSchema,
    channelLabel: z.string().min(1).max(60),
    headline: z.string().min(1).max(120),
    body: z.string().min(1).max(5000),
    referencedItemIds: z.array(z.string().regex(STABLE_ENTITY_ID_RE)).max(30),
    referencedAssetIds: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{2,63}$/)).max(12),
    sourceContentVersion: z.number().int().min(1),
    sourceReleaseTag: z.string().max(40).nullable(),
    userEdited: z.boolean(),
    staleImpactNotice: z.string().max(400).nullable(),
    status: z.enum(['internal_draft', 'ready_to_copy', 'manual_posted_logged']),
    honestLinkNote: z.string().min(1).max(240),
    updatedAt: z.string().min(1).max(64),
  })
  .strict();
export type PromotionDraft = z.infer<typeof PromotionDraftSchema>;

/**
 * A3 三方手改冲突项（APP-34）
 */
export const ManualEditConflictSchema = z
  .object({
    slotKey: z.string().min(1).max(120),
    label: z.string().min(1).max(120),
    baseValue: z.string().max(4000),
    manualValue: z.string().max(4000),
    suggestedValue: z.string().max(4000),
    resolution: z.enum(['pending', 'keep_manual', 'accept_suggested']),
  })
  .strict();
export type ManualEditConflict = z.infer<typeof ManualEditConflictSchema>;

/**
 * A4 历史版本与三档恢复快照（APP-35 / APP-37）
 */
export const ContentHistorySnapshotSchema = z
  .object({
    snapshotId: z.string().regex(/^[a-z0-9][a-z0-9-]{2,63}$/),
    label: z.string().min(1).max(160),
    contentVersion: z.number().int().min(1),
    releaseTag: z.string().max(40).nullable(),
    commitSha: z.string().regex(/^[a-f0-9]{40}$/).nullable(),
    createdAt: z.string().min(1).max(64),
    brief: ThreeQuestionsBriefSchema,
    items: z.array(ContentItemSchema).max(200),
    layoutVariant: LayoutVariantSchema,
    sectionOrder: z.array(z.enum(['hotspot_showcase', 'content_list', 'pricing', 'arrival_copy'])).max(6),
    primaryAction: SiteActionButtonSchema.nullable(),
    secondaryAction: SiteActionButtonSchema.nullable(),
    styleOverrides: SiteStyleOverridesSchema,
  })
  .strict();
export type ContentHistorySnapshot = z.infer<typeof ContentHistorySnapshotSchema>;

export const ChangeImpactEntrySchema = z
  .object({
    targetKind: z.enum(['managed_page', 'detail_page', 'promotion_draft_conflict', 'published_release_immutable']),
    targetId: z.string().min(1).max(120),
    label: z.string().min(1).max(200),
    effectSummary: z.string().min(1).max(400),
  })
  .strict();
export type ChangeImpactEntry = z.infer<typeof ChangeImpactEntrySchema>;

/**
 * APP-47：多模态图片识图提取候选与人工核对差异报告（准确项 / 错项修正 / 漏项补录 / 误识剔除）。
 * 未经人工逐项核对确认前，绝不直接写入正式公开条目。
 */
export const VisionExtractedCandidateSchema = z
  .object({
    rowId: z.string().regex(STABLE_ENTITY_ID_RE),
    title: z.string().max(120),
    group: z.string().max(60),
    rawPriceYuan: z.string().max(40),
    summary: z.string().max(400),
    confidenceNote: z.string().max(240),
  })
  .strict();
export type VisionExtractedCandidate = z.infer<typeof VisionExtractedCandidateSchema>;

export const VisionExtractionBatchSchema = z
  .object({
    batchId: z.string().regex(/^[a-z0-9][a-z0-9-]{2,63}$/),
    assetId: z.string().regex(/^[a-z0-9][a-z0-9-]{2,63}$/),
    originalFilename: z.string().min(1).max(200),
    modelLabel: z.string().min(1).max(160),
    candidates: z.array(VisionExtractedCandidateSchema).max(50),
    createdAt: z.string().min(1).max(64),
  })
  .strict();
export type VisionExtractionBatch = z.infer<typeof VisionExtractionBatchSchema>;

export const VisionProofreadReportSchema = z
  .object({
    batchId: z.string().regex(/^[a-z0-9][a-z0-9-]{2,63}$/),
    assetId: z.string().regex(/^[a-z0-9][a-z0-9-]{2,63}$/),
    modelLabel: z.string().min(1).max(160),
    extractedCount: z.number().int().min(0),
    exactAcceptedCount: z.number().int().min(0),
    correctedWrongItems: z.array(z.string().max(200)).max(50),
    addedMissedItems: z.array(z.string().max(200)).max(50),
    discardedExtraItems: z.array(z.string().max(200)).max(50),
    committedItemIds: z.array(z.string().regex(STABLE_ENTITY_ID_RE)).max(50),
    committedAt: z.string().min(1).max(64),
  })
  .strict();
export type VisionProofreadReport = z.infer<typeof VisionProofreadReportSchema>;

export const SiteContentRecordSchema = z
  .object({
    schemaVersion: z.literal(1),
    enabled: z.boolean(),
    contentVersion: z.number().int().min(1),
    lastAcceptedContentVersion: z.number().int().min(1).nullable(),
    brief: ThreeQuestionsBriefSchema,
    items: z.array(ContentItemSchema).max(200),
    assets: z.array(MediaAssetRecordSchema).max(200),
    hotspotShowcaseAssetId: z.string().regex(/^[a-z0-9][a-z0-9-]{2,63}$/).nullable(),
    layoutVariant: LayoutVariantSchema,
    sectionOrder: z.array(z.enum(['hotspot_showcase', 'content_list', 'pricing', 'arrival_copy'])).min(1).max(6),
    primaryAction: SiteActionButtonSchema.nullable(),
    secondaryAction: SiteActionButtonSchema.nullable(),
    styleOverrides: SiteStyleOverridesSchema,
    proposals: z.array(AiContentProposalSchema).max(50),
    promotionDrafts: z.array(PromotionDraftSchema).max(10),
    manualConflicts: z.array(ManualEditConflictSchema).max(30),
    lastChangeImpacts: z.array(ChangeImpactEntrySchema).max(40),
    historySnapshots: z.array(ContentHistorySnapshotSchema).max(40),
    pendingVisionBatches: z.array(VisionExtractionBatchSchema).max(20).optional(),
    visionProofreadReports: z.array(VisionProofreadReportSchema).max(30).optional(),
    createdAt: z.string().min(1).max(64),
    updatedAt: z.string().min(1).max(64),
  })
  .strict();
export type SiteContentRecord = z.infer<typeof SiteContentRecordSchema>;

export function createInitialSiteContentRecord(now: Date = new Date()): SiteContentRecord {
  const iso = now.toISOString();
  return {
    schemaVersion: 1,
    enabled: false,
    contentVersion: 1,
    lastAcceptedContentVersion: null,
    brief: {
      siteTitle: '',
      whatWeDo: '',
      whoReads: '',
      desiredVisitorAction: '',
      showPublicContactSection: false,
      publicContactNotice: '',
      arrivalCopyNote: '',
      unconfirmedFacts: [],
    },
    items: [],
    assets: [],
    hotspotShowcaseAssetId: null,
    layoutVariant: 'action_first',
    sectionOrder: ['hotspot_showcase', 'pricing', 'content_list', 'arrival_copy'],
    primaryAction: null,
    secondaryAction: null,
    styleOverrides: {
      spacingScale: 'balanced',
      headingHierarchy: 'editorial',
      cardImageRatio: '16:10',
      motionIntensity: 'subtle',
      customPalette: null,
      appliedInspirationIds: [],
    },
    proposals: [],
    promotionDrafts: [],
    manualConflicts: [],
    lastChangeImpacts: [],
    historySnapshots: [],
    createdAt: iso,
    updatedAt: iso,
  };
}

// ───────────────────────── CSV / 表格解析与逐行校对器（APP-09 · qa/alpha.csv & qa/invalid.csv） ─────────────────────────

export interface CsvRowValidationError {
  lineNumber: number;
  rawId: string;
  field: 'id' | 'name' | 'price_fen' | 'row';
  code: 'missing_id' | 'invalid_id' | 'duplicate_id_in_batch' | 'missing_name' | 'invalid_price_integer';
  message: string;
}

export interface CsvParsedRowPreview {
  lineNumber: number;
  id: string;
  group: string;
  name: string;
  rawPriceFen: string;
  note: string;
  parsedPrice: ItemPrice | null;
  confirmationStatus: ConfirmationStatus;
  existingCollision: boolean;
  errors: CsvRowValidationError[];
}

export interface CsvProofreadReport {
  totalDataRows: number;
  validRowCount: number;
  errorRowCount: number;
  canCommitAll: boolean;
  rows: CsvParsedRowPreview[];
  errors: CsvRowValidationError[];
}

function splitCsvLine(line: string, delimiter: ',' | '\t'): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

/**
 * 解析并逐行校对 CSV / TSV 表格（APP-09）：
 * - 精准定位第几行、哪个字段出错（重复标识、非法金额、缺少名称）；
 * - 严格区分 `0` → `free`（明确免费）、空字符串 `""` → `unconfirmed`（待确认/未定价）、正整数 → `amount`（人民币分）。
 */
export function parseAndValidateContentCsv(
  rawText: string,
  existingIds: ReadonlySet<string> = new Set(),
): CsvProofreadReport {
  const cleaned = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rawLines = cleaned.split('\n');
  while (rawLines.length > 0 && !rawLines[rawLines.length - 1]!.trim()) {
    rawLines.pop();
  }
  if (rawLines.length === 0) {
    return { totalDataRows: 0, validRowCount: 0, errorRowCount: 0, canCommitAll: false, rows: [], errors: [] };
  }

  const headerLine = rawLines[0]!;
  const delimiter: ',' | '\t' = headerLine.includes('\t') && !headerLine.includes(',') ? '\t' : ',';
  const headers = splitCsvLine(headerLine, delimiter).map((h) => h.trim().toLowerCase());

  const findCol = (aliases: readonly string[], fallback: number): number => {
    const idx = headers.findIndex((h) => aliases.includes(h));
    return idx >= 0 ? idx : fallback;
  };

  const hasHeader =
    headers.includes('id') ||
    headers.includes('name') ||
    headers.includes('price_fen') ||
    headers.includes('编号') ||
    headers.includes('名称');

  const idIdx = hasHeader ? findCol(['id', '编号', 'item_id'], 0) : 0;
  const groupIdx = hasHeader ? findCol(['group', '分组', '分类', 'category'], 1) : 1;
  const nameIdx = hasHeader ? findCol(['name', 'title', '名称', '标题'], 2) : 2;
  const priceIdx = hasHeader ? findCol(['price_fen', '价格分', '金额分', 'price'], 3) : 3;
  const noteIdx = hasHeader ? findCol(['note', 'summary', '备注', '说明'], 4) : 4;

  const startRow = hasHeader ? 1 : 0;
  const seenBatchIds = new Map<string, number>();
  const rows: CsvParsedRowPreview[] = [];
  const allErrors: CsvRowValidationError[] = [];

  for (let i = startRow; i < rawLines.length; i++) {
    const rawLine = rawLines[i]!;
    if (!rawLine.trim()) continue;
    const lineNumber = i + 1;
    const cols = splitCsvLine(rawLine, delimiter);
    const id = (cols[idIdx] ?? '').trim();
    const group = (cols[groupIdx] ?? '').trim();
    const name = (cols[nameIdx] ?? '').trim();
    const rawPriceFen = (cols[priceIdx] ?? '').trim();
    const note = (cols[noteIdx] ?? '').trim();

    const rowErrors: CsvRowValidationError[] = [];

    if (!id) {
      rowErrors.push({
        lineNumber,
        rawId: '',
        field: 'id',
        code: 'missing_id',
        message: `第 ${lineNumber} 行：缺少条目标识（id）。`,
      });
    } else if (!STABLE_ENTITY_ID_RE.test(id)) {
      rowErrors.push({
        lineNumber,
        rawId: id,
        field: 'id',
        code: 'invalid_id',
        message: `第 ${lineNumber} 行（id="${id}"）：标识仅允许小写字母、数字、连字符或下划线。`,
      });
    } else {
      const firstLine = seenBatchIds.get(id);
      if (firstLine !== undefined) {
        rowErrors.push({
          lineNumber,
          rawId: id,
          field: 'id',
          code: 'duplicate_id_in_batch',
          message: `第 ${lineNumber} 行（id="${id}"）：与本批第 ${firstLine} 行条目标识重复。`,
        });
      } else {
        seenBatchIds.set(id, lineNumber);
      }
    }

    if (!name) {
      rowErrors.push({
        lineNumber,
        rawId: id,
        field: 'name',
        code: 'missing_name',
        message: `第 ${lineNumber} 行${id ? `（id="${id}"）` : ''}：缺少条目名称（name）。`,
      });
    }

    let parsedPrice: ItemPrice | null = null;
    let confirmationStatus: ConfirmationStatus = 'confirmed';
    if (rawPriceFen === '') {
      parsedPrice = { kind: 'unconfirmed', ...(note ? { note } : {}) };
      confirmationStatus = 'unconfirmed';
    } else if (!/^\d+$/.test(rawPriceFen)) {
      rowErrors.push({
        lineNumber,
        rawId: id,
        field: 'price_fen',
        code: 'invalid_price_integer',
        message: `第 ${lineNumber} 行${id ? `（id="${id}"）` : ''}：金额“${rawPriceFen}”非法，请填写非负整数（单位：分，0 表示免费，留空表示待确认）。`,
      });
    } else {
      const fen = Number(rawPriceFen);
      if (!Number.isSafeInteger(fen) || fen < 0 || fen > 1_000_000_000) {
        rowErrors.push({
          lineNumber,
          rawId: id,
          field: 'price_fen',
          code: 'invalid_price_integer',
          message: `第 ${lineNumber} 行${id ? `（id="${id}"）` : ''}：金额超出合理整数范围。`,
        });
      } else if (fen === 0) {
        parsedPrice = { kind: 'free' };
      } else {
        parsedPrice = { kind: 'amount', currency: 'CNY', amountMinor: fen };
      }
    }

    allErrors.push(...rowErrors);
    rows.push({
      lineNumber,
      id,
      group,
      name,
      rawPriceFen,
      note,
      parsedPrice: rowErrors.length === 0 ? parsedPrice : null,
      confirmationStatus,
      existingCollision: Boolean(id && existingIds.has(id)),
      errors: rowErrors,
    });
  }

  const validRowCount = rows.filter((r) => r.errors.length === 0).length;
  const errorRowCount = rows.length - validRowCount;

  return {
    totalDataRows: rows.length,
    validRowCount,
    errorRowCount,
    canCommitAll: rows.length > 0 && errorRowCount === 0,
    rows,
    errors: allErrors,
  };
}

/**
 * A4 由已验收版本的准许公开内容生成正向资源白名单（APP-38 / APP-39）：
 * - 只有 `visibility === 'public' && !hidden && confirmationStatus === 'confirmed'` 的条目才允许公开；
 * - 只有 `publicApproved === true` 且被公开条目或公开热点图引用的素材才允许进入 `assets/published/`；
 * - 同时汇总所有禁止出现在公开包中的私有短语与原图 SHA-256 指纹，用于打包后反向零泄漏校验。
 */
export interface ApprovedPublicManifest {
  allowedRelativePaths: Set<string>;
  publicItems: ContentItem[];
  publicAssets: MediaAssetRecord[];
  forbiddenPrivatePhrases: string[];
  forbiddenOriginalAssetSha256s: Set<string>;
}

export function computeApprovedPublicManifest(record: SiteContentRecord): ApprovedPublicManifest {
  const allowedRelativePaths = new Set<string>([
    'index.html',
    'styles.css',
    'app.js',
    'LICENSE',
    '404.html',
  ]);

  const publicItems = record.items
    .filter((item) => item.visibility === 'public' && !item.hidden && item.confirmationStatus === 'confirmed')
    .sort((a, b) => a.sortOrder - b.sortOrder || (a.id < b.id ? -1 : 1));
  const publicItemsById = new Map(publicItems.map((i) => [i.id, i]));

  const referencedAssetIds = new Set<string>();
  for (const item of publicItems) {
    if (item.hasDetailPage) {
      allowedRelativePaths.add(`details/${item.id}.html`);
    }
    for (const aid of item.assetIds) {
      referencedAssetIds.add(aid);
    }
  }
  for (const act of [record.primaryAction, record.secondaryAction]) {
    if (act?.target.kind === 'detail_page' && publicItemsById.has(act.target.itemId)) {
      allowedRelativePaths.add(`details/${act.target.itemId}.html`);
    }
  }
  if (record.hotspotShowcaseAssetId) {
    referencedAssetIds.add(record.hotspotShowcaseAssetId);
  }

  const publicAssets: MediaAssetRecord[] = [];
  const forbiddenOriginalAssetSha256s = new Set<string>();

  for (const asset of record.assets) {
    if (asset.publicApproved && referencedAssetIds.has(asset.id)) {
      publicAssets.push(asset);
      allowedRelativePaths.add(`assets/published/${asset.id}${asset.ext}`);
      for (const h of asset.hotspots) {
        if (h.linkedItemId && publicItemsById.has(h.linkedItemId) && publicItemsById.get(h.linkedItemId)!.body.trim()) {
          allowedRelativePaths.add(`details/${h.linkedItemId}.html`);
        }
      }
      // PNG / JPEG 公开派生始终带有独立标记且剥离隐私块，原图指纹绝对不得出现在公开包中
      if (asset.format === 'png' || asset.format === 'jpeg') {
        forbiddenOriginalAssetSha256s.add(asset.originalSha256);
      }
    } else {
      // 未授权公开或仅被私有草稿引用的照片：任何格式的原图指纹均严禁出现在公开包中
      forbiddenOriginalAssetSha256s.add(asset.originalSha256);
    }
  }

  const forbiddenPrivatePhrases: string[] = [];
  for (const item of record.items) {
    if (item.visibility === 'private_draft' || item.confirmationStatus === 'unconfirmed') {
      for (const candidate of [item.title.trim(), item.summary.trim(), item.body.trim()]) {
        if (candidate.length >= 4) {
          forbiddenPrivatePhrases.push(candidate);
        }
      }
    }
  }
  for (const fact of record.brief.unconfirmedFacts) {
    if (!fact.confirmed && fact.draftNote.trim().length >= 4) {
      forbiddenPrivatePhrases.push(fact.draftNote.trim());
    }
  }

  return {
    allowedRelativePaths,
    publicItems,
    publicAssets,
    forbiddenPrivatePhrases,
    forbiddenOriginalAssetSha256s,
  };
}

export function createContentEntityId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}
