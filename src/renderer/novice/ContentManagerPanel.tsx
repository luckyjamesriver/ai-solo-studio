import { useCallback, useEffect, useRef, useState } from 'react';
import { studio, type SiteContentWorkspaceView } from '../api.js';
import type {
  AiContentProposal,
  AllowedProposalField,
  ContentItem,
  ContentItemKind,
  ContentVisibility,
  CsvProofreadReport,
  ItemPrice,
  MediaAssetRecord,
  VisionExtractionBatch,
} from '../../core/novice/content-schema.js';

export type ContentManagerTab = 'brief' | 'items' | 'assets' | 'csv';

export interface ContentManagerPanelProps {
  projectId: string;
  defaultOpen?: boolean;
  defaultTab?: ContentManagerTab;
  aiTextAvailable?: boolean;
  /** 三问或关键事实保存后触发，便于上层向导刷新六步方案卡 */
  onBriefSynced?: () => void;
  /** 内容或素材变更后触发，便于上层 Demo 提示一键同步预览 */
  onContentChanged?: (workspace: SiteContentWorkspaceView) => void;
  /** 可选：打开 A2.1 灵感库抽屉 */
  onOpenInspiration?: () => void;
}

function formatPriceBadge(price: ItemPrice): string {
  if (price.kind === 'unset') return '无价格';
  if (price.kind === 'free') return '免费';
  if (price.kind === 'unconfirmed') return price.note ? `待确认（${price.note}）` : '价格待确认';
  const sym = price.currency === 'USD' ? '$' : '¥';
  const yuan = (price.amountMinor / 100).toFixed(price.amountMinor % 100 === 0 ? 0 : 2);
  return `${sym}${yuan}${price.unitLabel ? `/${price.unitLabel}` : ''}`;
}

export function ContentManagerPanel({
  projectId,
  defaultOpen = false,
  defaultTab = 'brief',
  aiTextAvailable = false,
  onBriefSynced,
  onContentChanged,
  onOpenInspiration,
}: ContentManagerPanelProps) {
  const canUseContentApi =
    typeof window !== 'undefined' &&
    Boolean(window.studio) &&
    typeof studio().siteGetWorkspace === 'function' &&
    typeof studio().siteMutateContent === 'function';

  const [expanded, setExpanded] = useState(defaultOpen);
  const [activeTab, setActiveTab] = useState<ContentManagerTab>(defaultTab);
  const [workspace, setWorkspace] = useState<SiteContentWorkspaceView | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Tab 1: 三问开场
  const [siteTitle, setSiteTitle] = useState('');
  const [whatWeDo, setWhatWeDo] = useState('');
  const [whoReads, setWhoReads] = useState('');
  const [desiredAction, setDesiredAction] = useState('');
  const [showContactSection, setShowContactSection] = useState(false);
  const [publicContactNotice, setPublicContactNotice] = useState('');
  const [arrivalCopyNote, setArrivalCopyNote] = useState('');
  const [unconfirmedFactLabel, setUnconfirmedFactLabel] = useState('');
  const [unconfirmedFactNote, setUnconfirmedFactNote] = useState('');

  // Tab 2: 条目表单
  const [groupFilter, setGroupFilter] = useState<string>('__all__');
  const [editingItemId, setEditingItemId] = useState<string>('');
  const [itemKind, setItemKind] = useState<ContentItemKind>('service_item');
  const [itemGroup, setItemGroup] = useState('');
  const [itemTitle, setItemTitle] = useState('');
  const [itemSummary, setItemSummary] = useState('');
  const [itemBody, setItemBody] = useState('');
  const [itemTagsText, setItemTagsText] = useState('');
  const [priceKind, setPriceKind] = useState<'unset' | 'free' | 'unconfirmed' | 'amount'>('unset');
  const [priceYuanText, setPriceYuanText] = useState('');
  const [priceNote, setPriceNote] = useState('');
  const [itemVisibility, setItemVisibility] = useState<ContentVisibility>('public');
  const [itemHidden, setItemHidden] = useState(false);
  const [itemHasDetail, setItemHasDetail] = useState(false);
  const [itemAssetIds, setItemAssetIds] = useState<string[]>([]);
  const [itemCopySnippet, setItemCopySnippet] = useState('');
  const [itemMapQuery, setItemMapQuery] = useState('');

  // 建议与校对
  const [proposalField, setProposalField] = useState<AllowedProposalField>('summary');
  const [proposalInstruction, setProposalInstruction] = useState('');
  const [csvText, setCsvText] = useState('');
  const [csvReport, setCsvReport] = useState<CsvProofreadReport | null>(null);
  const [csvValidOnly, setCsvValidOnly] = useState(false);
  const [pendingDeleteAssetId, setPendingDeleteAssetId] = useState<string | null>(null);
  const [detectedAiAvailable, setDetectedAiAvailable] = useState(false);
  const [visionDraftBatchId, setVisionDraftBatchId] = useState<string | null>(null);
  const [visionRowsDraft, setVisionRowsDraft] = useState<
    Array<{
      rowId?: string;
      decision: 'accept' | 'discard' | 'added_missed';
      title: string;
      group: string;
      rawPriceYuan: string;
      summary: string;
    }>
  >([]);

  const effectiveAiAvailable = aiTextAvailable || detectedAiAvailable;

  const syncVisionDraftFromBatch = useCallback((batch: VisionExtractionBatch | undefined) => {
    if (!batch) {
      setVisionDraftBatchId(null);
      setVisionRowsDraft([]);
      return;
    }
    setVisionDraftBatchId(batch.batchId);
    setVisionRowsDraft(
      batch.candidates.map((c) => ({
        rowId: c.rowId,
        decision: 'accept',
        title: c.title,
        group: c.group,
        rawPriceYuan: c.rawPriceYuan,
        summary: c.summary,
      })),
    );
  }, []);

  const reqSeqRef = useRef(0);

  const syncBriefInputs = useCallback((ws: SiteContentWorkspaceView) => {
    const b = ws.record.brief;
    setSiteTitle(b.siteTitle);
    setWhatWeDo(b.whatWeDo);
    setWhoReads(b.whoReads);
    setDesiredAction(b.desiredVisitorAction);
    setShowContactSection(b.showPublicContactSection);
    setPublicContactNotice(b.publicContactNotice);
    setArrivalCopyNote(b.arrivalCopyNote);
  }, []);

  const loadWorkspace = useCallback(async () => {
    if (!canUseContentApi || !projectId) return;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const [ws] = await Promise.all([
        studio().siteGetWorkspace(projectId),
        typeof studio().listProviderProfiles === 'function'
          ? studio()
              .listProviderProfiles()
              .then((profiles) => {
                if (reqSeqRef.current === seq) {
                  setDetectedAiAvailable(profiles.some((p) => p.available));
                }
              })
              .catch(() => undefined)
          : Promise.resolve(),
      ]);
      if (reqSeqRef.current !== seq) return;
      setWorkspace(ws);
      syncBriefInputs(ws);
      const latestVision = ws.record.pendingVisionBatches?.[ws.record.pendingVisionBatches.length - 1];
      syncVisionDraftFromBatch(latestVision);
    } catch (e) {
      if (reqSeqRef.current === seq) {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      if (reqSeqRef.current === seq) setLoading(false);
    }
  }, [canUseContentApi, projectId, syncBriefInputs, syncVisionDraftFromBatch]);

  useEffect(() => {
    setWorkspace(null);
    setCsvReport(null);
    setError(null);
    setNotice(null);
    if (expanded) {
      void loadWorkspace();
    }
  }, [projectId, expanded, loadWorkspace]);

  if (!canUseContentApi) {
    return null;
  }

  const resetItemForm = () => {
    setEditingItemId('');
    setItemKind('service_item');
    setItemGroup('');
    setItemTitle('');
    setItemSummary('');
    setItemBody('');
    setItemTagsText('');
    setPriceKind('unset');
    setPriceYuanText('');
    setPriceNote('');
    setItemVisibility('public');
    setItemHidden(false);
    setItemHasDetail(false);
    setItemAssetIds([]);
    setItemCopySnippet('');
    setItemMapQuery('');
  };

  const populateItemForm = (it: ContentItem) => {
    setEditingItemId(it.id);
    setItemKind(it.kind);
    setItemGroup(it.group);
    setItemTitle(it.title);
    setItemSummary(it.summary);
    setItemBody(it.body);
    setItemTagsText(it.tags.join(', '));
    setPriceKind(it.price.kind);
    if (it.price.kind === 'amount') {
      setPriceYuanText((it.price.amountMinor / 100).toString());
      setPriceNote(it.price.unitLabel ?? '');
    } else if (it.price.kind === 'unconfirmed') {
      setPriceYuanText('');
      setPriceNote(it.price.note ?? '');
    } else {
      setPriceYuanText('');
      setPriceNote('');
    }
    setItemVisibility(it.visibility);
    setItemHidden(it.hidden);
    setItemHasDetail(it.hasDetailPage);
    setItemAssetIds([...it.assetIds]);
    setItemCopySnippet(it.copySnippet ?? '');
    setItemMapQuery(it.mapSearchQuery ?? '');
  };

  const runMutation = async (
    payload: Record<string, unknown>,
    successMsg?: string,
    opts: { syncBrief?: boolean; resetItem?: boolean } = {},
  ) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const out = await studio().siteMutateContent(projectId, payload);
      setWorkspace(out.workspace);
      if (opts.syncBrief) {
        syncBriefInputs(out.workspace);
        onBriefSynced?.();
      }
      if (opts.resetItem) {
        resetItemForm();
      }
      if (out.csvRawText !== undefined) {
        setCsvText(out.csvRawText);
      }
      if (out.csvReport !== undefined) {
        setCsvReport(out.csvReport);
      }
      if (out.visionBatch) {
        syncVisionDraftFromBatch(out.visionBatch);
      } else if (
        payload.action === 'commit_vision_proofread' ||
        payload.action === 'cancel_vision_batch'
      ) {
        const nextPending =
          out.workspace.record.pendingVisionBatches?.[
            out.workspace.record.pendingVisionBatches.length - 1
          ];
        syncVisionDraftFromBatch(nextPending);
      }
      if (out.imageImport) {
        const errPart =
          out.imageImport.errors.length > 0
            ? `；${out.imageImport.errors.length} 张未通过校验（${out.imageImport.errors.map((x) => `${x.filename}：${x.reason}`).join('；')}）`
            : '';
        if (!out.cancelled) {
          setNotice(`已导入 ${out.imageImport.importedCount} 张照片至项目独立素材目录${errPart}。`);
        }
      } else if (successMsg && !out.cancelled) {
        setNotice(successMsg);
      }
      onContentChanged?.(out.workspace);
      return out;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleSaveBrief = async () => {
    const existingFacts = workspace?.record.brief.unconfirmedFacts ?? [];
    const nextFacts =
      unconfirmedFactLabel.trim()
        ? [
            ...existingFacts,
            {
              id: `fact-${Date.now().toString(36)}`,
              label: unconfirmedFactLabel.trim(),
              draftNote: unconfirmedFactNote.trim() || '待补充核实，暂不对外公开承诺',
              confirmed: false,
            },
          ]
        : existingFacts;
    const res = await runMutation(
      {
        action: 'save_brief',
        siteTitle,
        whatWeDo,
        whoReads,
        desiredVisitorAction: desiredAction,
        showPublicContactSection: showContactSection,
        publicContactNotice,
        arrivalCopyNote,
        unconfirmedFacts: nextFacts,
      },
      '已保存三问经营资料并同步至业务方案卡（若此前已冻结旧方案，已自动转为待重新确认状态）。',
      { syncBrief: true },
    );
    if (res) {
      setUnconfirmedFactLabel('');
      setUnconfirmedFactNote('');
    }
  };

  const handleSaveItem = async () => {
    let amountMinor = 0;
    if (priceKind === 'amount') {
      const num = Number(priceYuanText.trim());
      if (!Number.isFinite(num) || num <= 0) {
        setError('填写具体金额时请输入大于 0 的数字（例如 48 或 36.5）；若免费或待定请切换价格状态。');
        return;
      }
      amountMinor = Math.round(num * 100);
    }
    await runMutation(
      {
        action: 'upsert_item',
        ...(editingItemId.trim() ? { itemId: editingItemId.trim() } : {}),
        itemKind,
        group: itemGroup,
        title: itemTitle,
        summary: itemSummary,
        body: itemBody,
        tags: itemTagsText
          .split(/[,，]/)
          .map((t) => t.trim())
          .filter(Boolean),
        priceKind,
        currency: 'CNY',
        amountMinor,
        priceNote,
        visibility: itemVisibility,
        hidden: itemHidden,
        hasDetailPage: itemHasDetail,
        assetIds: itemAssetIds,
        copySnippet: itemCopySnippet.trim() || null,
        mapSearchQuery: itemMapQuery.trim() || null,
      },
      editingItemId ? `已更新条目「${itemTitle}」（引用标识 ${editingItemId} 保持不变）。` : `已新增条目「${itemTitle}」。`,
      { resetItem: true },
    );
  };

  const handleReorderItem = async (itemId: string, delta: -1 | 1) => {
    if (!workspace) return;
    const ordered = [...workspace.record.items]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((i) => i.id);
    const idx = ordered.indexOf(itemId);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= ordered.length) return;
    const swapped = [...ordered];
    const tmp = swapped[idx]!;
    swapped[idx] = swapped[nextIdx]!;
    swapped[nextIdx] = tmp;
    await runMutation({ action: 'reorder_items', orderedIds: swapped }, '已调整条目展示顺序。');
  };

  const rec = workspace?.record;
  const groups = rec
    ? [...new Set(rec.items.map((i) => i.group).filter(Boolean))]
    : [];
  const visibleItems = rec
    ? [...rec.items]
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .filter((i) => groupFilter === '__all__' || i.group === groupFilter)
    : [];

  return (
    <section
      className="box stack-tight"
      data-testid="content-manager-panel"
      style={{
        borderColor: 'var(--color-border-strong)',
        background: 'var(--color-bg)',
      }}
    >
      <div className="row sb">
        <div>
          <div className="row">
            <strong>经营资料、真实照片与价目管理</strong>
            {rec && (
              <span className="tag" data-testid="content-version-badge">
                内容版本 v{rec.contentVersion}
              </span>
            )}
            {workspace && (
              <span className="tag ok" data-testid="content-public-summary-badge">
                准许公开 {workspace.publicManifestSummary.publicItemCount} 项 / {workspace.publicManifestSummary.publicAssetCount} 图
              </span>
            )}
            {workspace && workspace.publicManifestSummary.privateDraftCount > 0 && (
              <span className="tag warn" data-testid="content-private-draft-badge">
                私有草稿 {workspace.publicManifestSummary.privateDraftCount} 项（导出自动剔除）
              </span>
            )}
          </div>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            支持「三问」简明开场、多类型条目与整数分金额、项目内持久图片素材库、CSV 逐行校对及受控文案建议。
          </p>
        </div>
        <div className="row">
          {onOpenInspiration && (
            <button
              type="button"
              className="secondary"
              data-testid="content-open-inspiration-btn"
              onClick={onOpenInspiration}
            >
              找灵感
            </button>
          )}
          <button
            type="button"
            className="secondary"
            data-testid="content-manager-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? '收起资料面板' : '展开编辑经营资料与照片'}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="stack-tight" style={{ marginTop: '8px' }}>
          <div
            role="tablist"
            aria-label="经营资料分类"
            className="row"
            style={{
              borderBottom: '1px solid var(--color-border)',
              paddingBottom: '8px',
              flexWrap: 'wrap',
            }}
          >
            {(
              [
                ['brief', '1. 理清想法（三问）'],
                ['items', `2. 内容与价目（${rec?.items.length ?? 0}）`],
                ['assets', `3. 照片素材库（${rec?.assets.length ?? 0}）`],
                ['csv', '4. 表格粘贴 / CSV 校对'],
              ] as const
            ).map(([tabKey, label]) => (
              <button
                key={tabKey}
                type="button"
                role="tab"
                aria-selected={activeTab === tabKey}
                className={activeTab === tabKey ? '' : 'secondary'}
                data-testid={`content-tab-${tabKey}`}
                disabled={busy}
                onClick={() => setActiveTab(tabKey)}
              >
                {label}
              </button>
            ))}
          </div>

          {error && (
            <p role="alert" className="error" data-testid="content-manager-error">
              {error}
            </p>
          )}
          {notice && (
            <p role="status" className="notice" data-testid="content-manager-notice">
              {notice}
            </p>
          )}

          {!workspace && !error ? (
            <p className="muted">正在加载本项目经营资料…</p>
          ) : (
            <>
              {/* Tab 1: 三问开场 */}
              {activeTab === 'brief' && (
                <div role="tabpanel" className="stack-tight" data-testid="content-tabpanel-brief">
                  <div className="grid-2" style={{ display: 'grid', gap: '10px', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
                    <label className="stack-tight">
                      <span>站点或工作室名称</span>
                      <input
                        type="text"
                        data-testid="brief-site-title"
                        value={siteTitle}
                        disabled={busy}
                        placeholder="例如：社区烘焙工坊 / 独立摄影作品集 / 读书手记"
                        onChange={(e) => setSiteTitle(e.target.value)}
                      />
                    </label>
                    <label className="stack-tight">
                      <span>第一问：我们做什么？</span>
                      <input
                        type="text"
                        data-testid="brief-what-we-do"
                        value={whatWeDo}
                        disabled={busy}
                        placeholder="用一句话告诉访客你提供的服务或作品内容"
                        onChange={(e) => setWhatWeDo(e.target.value)}
                      />
                    </label>
                    <label className="stack-tight">
                      <span>第二问：主要给谁看？</span>
                      <input
                        type="text"
                        data-testid="brief-who-reads"
                        value={whoReads}
                        disabled={busy}
                        placeholder="例如：附近街坊顾客、合作客户或读者朋友"
                        onChange={(e) => setWhoReads(e.target.value)}
                      />
                    </label>
                    <label className="stack-tight">
                      <span>第三问：希望对方看完做什么？</span>
                      <input
                        type="text"
                        data-testid="brief-desired-action"
                        value={desiredAction}
                        disabled={busy}
                        placeholder="例如：先看维修项目详情或复制地址到地图搜索"
                        onChange={(e) => setDesiredAction(e.target.value)}
                      />
                    </label>
                  </div>

                  <label className="stack-tight">
                    <span>到访、预约或引用说明（无地址/无电话时可只写线上作品说明）</span>
                    <input
                      type="text"
                      data-testid="brief-arrival-note"
                      value={arrivalCopyNote}
                      disabled={busy}
                      placeholder="例如：河岸工坊周六开放，可复制门牌词在地图搜索"
                      onChange={(e) => setArrivalCopyNote(e.target.value)}
                    />
                  </label>

                  <div className="row" style={{ flexWrap: 'wrap' }}>
                    <label className="row" style={{ cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        data-testid="brief-show-contact-toggle"
                        checked={showContactSection}
                        disabled={busy}
                        onChange={(e) => setShowContactSection(e.target.checked)}
                      />
                      <span>在公开页面底部启用联系说明区块</span>
                    </label>
                    {showContactSection && (
                      <input
                        type="text"
                        style={{ flex: 1, minWidth: '220px' }}
                        data-testid="brief-contact-notice"
                        value={publicContactNotice}
                        disabled={busy}
                        placeholder="填写已核实的公开联系说明（未核实前请勿开启公开联系区）"
                        onChange={(e) => setPublicContactNotice(e.target.value)}
                      />
                    )}
                  </div>

                  <div
                    className="box stack-tight"
                    style={{ background: 'var(--color-surface-subtle)' }}
                  >
                    <strong>暂未确定的事项（仅保存在本机草稿，绝不杜撰进公开页面）</strong>
                    {rec && rec.brief.unconfirmedFacts.length > 0 && (
                      <ul style={{ margin: '4px 0', paddingLeft: '18px' }}>
                        {rec.brief.unconfirmedFacts.map((f) => (
                          <li key={f.id}>
                            <strong>{f.label}</strong>：{f.draftNote}{' '}
                            <span className="tag warn">{f.confirmed ? '已核实' : '待确认草稿'}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    <div className="row" style={{ flexWrap: 'wrap' }}>
                      <input
                        type="text"
                        data-testid="brief-unconfirmed-label"
                        value={unconfirmedFactLabel}
                        disabled={busy}
                        placeholder="未确定项（如：冬季营业时间 / 新课程定价）"
                        onChange={(e) => setUnconfirmedFactLabel(e.target.value)}
                      />
                      <input
                        type="text"
                        data-testid="brief-unconfirmed-note"
                        value={unconfirmedFactNote}
                        disabled={busy}
                        placeholder="草稿备注"
                        onChange={(e) => setUnconfirmedFactNote(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="row">
                    <button
                      type="button"
                      data-testid="brief-save-btn"
                      disabled={busy}
                      onClick={() => void handleSaveBrief()}
                    >
                      {busy ? '保存中…' : '保存三问并同步方案卡'}
                    </button>
                  </div>
                </div>
              )}

              {/* Tab 2: 内容与价目条目 */}
              {activeTab === 'items' && (
                <div role="tabpanel" className="stack-tight" data-testid="content-tabpanel-items">
                  {rec && rec.lastChangeImpacts.length > 0 && (
                    <div
                      className="box stack-tight"
                      data-testid="content-change-impact-card"
                      style={{ background: 'var(--color-warn-bg)', borderColor: 'var(--color-warn)' }}
                    >
                      <strong>最近一次资料变更影响清单（改一处、看影响）</strong>
                      <ul style={{ margin: '4px 0', paddingLeft: '18px' }}>
                        {rec.lastChangeImpacts.map((imp, idx) => (
                          <li key={`${imp.targetId}-${idx}`}>
                            <strong>{imp.label}</strong>：{imp.effectSummary}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div
                    className="box stack-tight"
                    style={{ background: 'var(--color-surface-subtle)' }}
                  >
                    <div className="row sb">
                      <strong>{editingItemId ? `编辑条目（稳定 ID：${editingItemId}）` : '新增内容或价目条目'}</strong>
                      {editingItemId && (
                        <button type="button" className="secondary" onClick={resetItemForm}>
                          取消编辑，改为新增
                        </button>
                      )}
                    </div>
                    <div style={{ display: 'grid', gap: '8px', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
                      <label className="stack-tight">
                        <span>条目标识 ID（选填，留空自动生成）</span>
                        <input
                          type="text"
                          data-testid="item-form-id"
                          value={editingItemId}
                          disabled={busy}
                          placeholder="如 item-01（留空自动生成）"
                          onChange={(e) => setEditingItemId(e.target.value)}
                        />
                      </label>
                      <label className="stack-tight">
                        <span>内容类型</span>
                        <select
                          data-testid="item-form-kind"
                          value={itemKind}
                          disabled={busy}
                          onChange={(e) => setItemKind(e.target.value as ContentItemKind)}
                        >
                          <option value="service_item">服务 / 价目条目</option>
                          <option value="article_note">文章 / 手记长文</option>
                          <option value="gallery_piece">摄影 / 作品图集</option>
                          <option value="faq_note">常见问答 / 到访提示</option>
                        </select>
                      </label>
                      <label className="stack-tight">
                        <span>分组名称</span>
                        <input
                          type="text"
                          data-testid="item-form-group"
                          value={itemGroup}
                          disabled={busy}
                          placeholder="如：骨架维修 / 观察手记"
                          onChange={(e) => setItemGroup(e.target.value)}
                        />
                      </label>
                      <label className="stack-tight">
                        <span>条目名称（必填）</span>
                        <input
                          type="text"
                          data-testid="item-form-title"
                          value={itemTitle}
                          disabled={busy}
                          placeholder="条目名称"
                          onChange={(e) => setItemTitle(e.target.value)}
                        />
                      </label>
                    </div>

                    <div style={{ display: 'grid', gap: '8px', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
                      <label className="stack-tight">
                        <span>价格状态（空值 / 免费 / 待确认 / 具体金额分开）</span>
                        <select
                          data-testid="item-form-price-kind"
                          value={priceKind}
                          disabled={busy}
                          onChange={(e) =>
                            setPriceKind(e.target.value as 'unset' | 'free' | 'unconfirmed' | 'amount')
                          }
                        >
                          <option value="unset">不设价格（适合图文/作品）</option>
                          <option value="amount">具体金额（按整数分存储）</option>
                          <option value="free">免费（¥0）</option>
                          <option value="unconfirmed">价格待确认（不对外虚报）</option>
                        </select>
                      </label>
                      {priceKind === 'amount' && (
                        <label className="stack-tight">
                          <span>金额（人民币元）</span>
                          <input
                            type="text"
                            data-testid="item-form-price-yuan"
                            value={priceYuanText}
                            disabled={busy}
                            placeholder="如 48"
                            onChange={(e) => setPriceYuanText(e.target.value)}
                          />
                        </label>
                      )}
                      {(priceKind === 'amount' || priceKind === 'unconfirmed') && (
                        <label className="stack-tight">
                          <span>{priceKind === 'amount' ? '计价单位（如：次 / 件）' : '待确认说明'}</span>
                          <input
                            type="text"
                            data-testid="item-form-price-note"
                            value={priceNote}
                            disabled={busy}
                            placeholder={priceKind === 'amount' ? '如：次' : '如：视破损程度面议'}
                            onChange={(e) => setPriceNote(e.target.value)}
                          />
                        </label>
                      )}
                      <label className="stack-tight">
                        <span>公开范围</span>
                        <select
                          data-testid="item-form-visibility"
                          value={itemVisibility}
                          disabled={busy}
                          onChange={(e) => setItemVisibility(e.target.value as ContentVisibility)}
                        >
                          <option value="public">允许公开展示与导出</option>
                          <option value="private_draft">私有草稿（仅本地保存，严禁进公开包）</option>
                        </select>
                      </label>
                    </div>

                    <label className="stack-tight">
                      <span>列表摘要</span>
                      <input
                        type="text"
                        data-testid="item-form-summary"
                        value={itemSummary}
                        disabled={busy}
                        placeholder="在首页卡片展示的一句话重点"
                        onChange={(e) => setItemSummary(e.target.value)}
                      />
                    </label>
                    <label className="stack-tight">
                      <span>独立详情正文 / 完整说明</span>
                      <textarea
                        rows={3}
                        data-testid="item-form-body"
                        value={itemBody}
                        disabled={busy}
                        placeholder="开启独立详情页后将生成专属页面 details/<id>.html"
                        onChange={(e) => setItemBody(e.target.value)}
                      />
                    </label>

                    <div style={{ display: 'grid', gap: '8px', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
                      <label className="stack-tight">
                        <span>标签（逗号分隔）</span>
                        <input
                          type="text"
                          value={itemTagsText}
                          disabled={busy}
                          placeholder="如：手工制作, 预约优先"
                          onChange={(e) => setItemTagsText(e.target.value)}
                        />
                      </label>
                      <label className="stack-tight">
                        <span>可一键复制短语（选填）</span>
                        <input
                          type="text"
                          value={itemCopySnippet}
                          disabled={busy}
                          placeholder="如：河岸工坊 3 号木门"
                          onChange={(e) => setItemCopySnippet(e.target.value)}
                        />
                      </label>
                      <label className="stack-tight">
                        <span>主动地图搜索词（选填）</span>
                        <input
                          type="text"
                          value={itemMapQuery}
                          disabled={busy}
                          placeholder="如：南山创意园 B 座 204"
                          onChange={(e) => setItemMapQuery(e.target.value)}
                        />
                      </label>
                    </div>

                    {rec && rec.assets.length > 0 && (
                      <div className="stack-tight">
                        <span>关联照片素材（勾选绑定到该条目）：</span>
                        <div className="row" style={{ flexWrap: 'wrap' }}>
                          {rec.assets.map((asset) => {
                            const checked = itemAssetIds.includes(asset.id);
                            return (
                              <label
                                key={asset.id}
                                className="tag"
                                style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(e) =>
                                    setItemAssetIds((prev) =>
                                      e.target.checked
                                        ? [...prev, asset.id]
                                        : prev.filter((id) => id !== asset.id),
                                    )
                                  }
                                />
                                <span>
                                  {asset.originalFilename}
                                  {!asset.publicApproved ? '（未授权公开）' : ''}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <div className="row" style={{ flexWrap: 'wrap' }}>
                      <label className="row" style={{ cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          data-testid="item-form-detail-page"
                          checked={itemHasDetail}
                          disabled={busy}
                          onChange={(e) => setItemHasDetail(e.target.checked)}
                        />
                        <span>为该条目生成独立详情页</span>
                      </label>
                      <label className="row" style={{ cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          data-testid="item-form-hidden"
                          checked={itemHidden}
                          disabled={busy}
                          onChange={(e) => setItemHidden(e.target.checked)}
                        />
                        <span>暂时隐藏（不显示在公开页）</span>
                      </label>
                      <button
                        type="button"
                        data-testid="item-form-save-btn"
                        disabled={busy || !itemTitle.trim()}
                        onClick={() => void handleSaveItem()}
                      >
                        {editingItemId ? '保存条目修改' : '添加条目'}
                      </button>
                    </div>
                  </div>

                  {/* 分组筛选与条目列表 */}
                  <div className="row sb" style={{ flexWrap: 'wrap' }}>
                    <div className="row" style={{ flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className={groupFilter === '__all__' ? '' : 'secondary'}
                        onClick={() => setGroupFilter('__all__')}
                      >
                        全部分组（{rec?.items.length ?? 0}）
                      </button>
                      {groups.map((g) => (
                        <button
                          key={g}
                          type="button"
                          className={groupFilter === g ? '' : 'secondary'}
                          onClick={() => setGroupFilter(g)}
                        >
                          {g}
                        </button>
                      ))}
                    </div>
                    <div className="row">
                      <select
                        aria-label="建议润色字段"
                        value={proposalField}
                        onChange={(e) => setProposalField(e.target.value as AllowedProposalField)}
                      >
                        <option value="summary">润色摘要字段</option>
                        <option value="title">润色标题字段</option>
                        <option value="body">润色正文字段</option>
                      </select>
                      <input
                        type="text"
                        value={proposalInstruction}
                        placeholder="选填润色偏好（如：更简洁自然）"
                        onChange={(e) => setProposalInstruction(e.target.value)}
                      />
                    </div>
                  </div>

                  {visibleItems.length === 0 ? (
                    <p className="muted">当前还没有条目，可在上方手动添加，或切换到「表格粘贴 / CSV 校对」批量导入。</p>
                  ) : (
                    <div className="stack-tight" data-testid="content-items-list">
                      {visibleItems.map((it, idx) => (
                        <div
                          key={it.id}
                          className="box stack-tight"
                          data-testid={`content-item-row-${it.id}`}
                        >
                          <div className="row sb" style={{ flexWrap: 'wrap' }}>
                            <div className="row" style={{ flexWrap: 'wrap' }}>
                              <strong>{it.title}</strong>
                              <code>{it.id}</code>
                              {it.group && <span className="tag">{it.group}</span>}
                              <span className="tag">{formatPriceBadge(it.price)}</span>
                              {it.visibility === 'private_draft' ? (
                                <span className="tag warn">私有草稿</span>
                              ) : it.hidden ? (
                                <span className="tag warn">已隐藏</span>
                              ) : (
                                <span className="tag ok">公开</span>
                              )}
                              {it.hasDetailPage && <span className="tag">含独立详情页</span>}
                            </div>
                            <div className="row" style={{ flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="secondary"
                                disabled={busy || idx === 0}
                                onClick={() => void handleReorderItem(it.id, -1)}
                              >
                                上移
                              </button>
                              <button
                                type="button"
                                className="secondary"
                                disabled={busy || idx === visibleItems.length - 1}
                                onClick={() => void handleReorderItem(it.id, 1)}
                              >
                                下移
                              </button>
                              <button
                                type="button"
                                className="secondary"
                                data-testid={`item-edit-btn-${it.id}`}
                                disabled={busy}
                                onClick={() => populateItemForm(it)}
                              >
                                编辑
                              </button>
                              <button
                                type="button"
                                className="secondary"
                                data-testid={`item-rule-proposal-btn-${it.id}`}
                                disabled={busy || it.visibility === 'private_draft'}
                                onClick={() =>
                                  void runMutation(
                                    {
                                      action: 'create_proposal',
                                      sourceKind: 'template_rule',
                                      itemId: it.id,
                                      allowedFields: [proposalField],
                                      instruction: proposalInstruction,
                                    },
                                    `已为「${it.title}」生成本地规则候选建议（未改动原稿，请在下方审阅采纳或拒绝）。`,
                                  )
                                }
                              >
                                本地规则建议
                              </button>
                              {effectiveAiAvailable && (
                                <button
                                  type="button"
                                  className="secondary"
                                  data-testid={`item-ai-proposal-btn-${it.id}`}
                                  disabled={busy || it.visibility === 'private_draft'}
                                  onClick={() =>
                                    void runMutation(
                                      {
                                        action: 'create_proposal',
                                        sourceKind: 'real_model',
                                        itemId: it.id,
                                        allowedFields: [proposalField],
                                        instruction: proposalInstruction,
                                      },
                                      `已向已连接文字模型请求「${it.title}」候选建议（需人工核对后采纳）。`,
                                    )
                                  }
                                >
                                  云端模型建议
                                </button>
                              )}
                              <button
                                type="button"
                                className="secondary"
                                data-testid={`item-delete-btn-${it.id}`}
                                disabled={busy}
                                onClick={() =>
                                  void runMutation(
                                    { action: 'delete_item', itemId: it.id },
                                    `已删除条目「${it.title}」（可通过撤销恢复）。`,
                                  )
                                }
                              >
                                删除
                              </button>
                            </div>
                          </div>
                          {it.summary && <p className="muted" style={{ margin: 0 }}>{it.summary}</p>}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* 受控建议审阅列表（分开标明本地模板规则 vs 云端模型） */}
                  {rec && rec.proposals.length > 0 && (
                    <div className="box stack-tight" data-testid="content-proposals-panel">
                      <strong>候选文案建议审阅（先比对修改前后，再决定采纳、拒绝或撤销）</strong>
                      {[...rec.proposals]
                        .slice(-5)
                        .reverse()
                        .map((prop: AiContentProposal) => (
                          <div
                            key={prop.id}
                            className="box stack-tight"
                            data-testid={`proposal-card-${prop.id}`}
                            style={{ background: 'var(--color-surface-subtle)' }}
                          >
                            <div className="row sb" style={{ flexWrap: 'wrap' }}>
                              <div className="row" style={{ flexWrap: 'wrap' }}>
                                <span className="tag">
                                  {prop.sourceKind === 'template_rule' ? '本地规则建议' : '云端模型建议'}
                                </span>
                                <span className="muted">{prop.modelLabel}</span>
                                <span className="tag">基准 v{prop.baseContentVersion}</span>
                                <span
                                  className={
                                    prop.status === 'applied'
                                      ? 'tag ok'
                                      : prop.status === 'blocked'
                                        ? 'tag warn'
                                        : 'tag'
                                  }
                                >
                                  {prop.status === 'pending'
                                    ? '待你决定'
                                    : prop.status === 'applied'
                                      ? '已应用'
                                      : prop.status === 'undone'
                                        ? '已撤销还原'
                                        : prop.status === 'rejected'
                                          ? '已拒绝'
                                          : '越界/过期已拦截'}
                                </span>
                              </div>
                              <div className="row">
                                {prop.status === 'pending' && (
                                  <>
                                    <button
                                      type="button"
                                      data-testid={`proposal-apply-${prop.id}`}
                                      disabled={busy}
                                      onClick={() =>
                                        void runMutation(
                                          { action: 'decide_proposal', proposalId: prop.id, decision: 'apply' },
                                          '已采纳候选建议（随时可点击撤销还原原稿）。',
                                        )
                                      }
                                    >
                                      采纳此建议
                                    </button>
                                    <button
                                      type="button"
                                      className="secondary"
                                      data-testid={`proposal-reject-${prop.id}`}
                                      disabled={busy}
                                      onClick={() =>
                                        void runMutation(
                                          { action: 'decide_proposal', proposalId: prop.id, decision: 'reject' },
                                          '已拒绝该候选建议，原稿保持不变。',
                                        )
                                      }
                                    >
                                      拒绝
                                    </button>
                                  </>
                                )}
                                {prop.status === 'applied' && (
                                  <button
                                    type="button"
                                    className="secondary"
                                    data-testid={`proposal-undo-${prop.id}`}
                                    disabled={busy}
                                    onClick={() =>
                                      void runMutation(
                                        { action: 'decide_proposal', proposalId: prop.id, decision: 'undo' },
                                        '已撤销建议并精确恢复应用前文字。',
                                      )
                                    }
                                  >
                                    撤销并还原原文
                                  </button>
                                )}
                              </div>
                            </div>
                            {prop.blockReason && <p className="error" style={{ margin: 0 }}>{prop.blockReason}</p>}
                            {prop.changes.map((ch, cIdx) => (
                              <div key={`${prop.id}-${cIdx}`} className="stack-tight">
                                <div className="muted">
                                  目标 <code>{ch.targetId}</code> · 字段 <code>{ch.field}</code> · 依据：{ch.rationale}
                                </div>
                                <div
                                  style={{
                                    padding: '6px 8px',
                                    borderRadius: 'var(--radius-sm)',
                                    background: 'var(--color-diff-del-bg)',
                                  }}
                                >
                                  原文字：{ch.beforeValue || '（空）'}
                                </div>
                                <div
                                  style={{
                                    padding: '6px 8px',
                                    borderRadius: 'var(--radius-sm)',
                                    background: 'var(--color-diff-add-bg)',
                                  }}
                                >
                                  建议改为：{ch.afterValue}
                                </div>
                                {ch.unconfirmedWarning && (
                                  <p className="muted" style={{ margin: 0, color: 'var(--color-warn-ink)' }}>
                                    提醒：{ch.unconfirmedWarning}
                                  </p>
                                )}
                              </div>
                            ))}
                          </div>
                        ))}
                    </div>
                  )}
                </div>
              )}

              {/* Tab 3: 照片素材库 */}
              {activeTab === 'assets' && (
                <div role="tabpanel" className="stack-tight" data-testid="content-tabpanel-assets">
                  <div className="row sb" style={{ flexWrap: 'wrap' }}>
                    <p className="muted" style={{ margin: 0 }}>
                      导入的照片会独立拷贝到当前项目持久素材库，原下载目录删除后也不丢图；公开导出时自动清洗原图元数据。
                    </p>
                    <button
                      type="button"
                      data-testid="asset-import-btn"
                      disabled={busy}
                      onClick={() => void runMutation({ action: 'pick_and_import_images', publicApproved: true })}
                    >
                      {busy ? '导入中…' : '批量选择图片导入'}
                    </button>
                  </div>

                  {!rec || rec.assets.length === 0 ? (
                    <p className="muted">当前项目尚未导入照片（站点支持无图纯文字排版，也可随时补图）。</p>
                  ) : (
                    <div
                      style={{
                        display: 'grid',
                        gap: '10px',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                      }}
                      data-testid="content-assets-grid"
                    >
                      {rec.assets.map((asset: MediaAssetRecord) => {
                        const preview = workspace?.assetPreviews[asset.id];
                        const refCount =
                          (preview?.referencedByItemIds.length ?? 0) +
                          (preview?.referencedByDraftIds.length ?? 0);
                        const isShowcase = rec.hotspotShowcaseAssetId === asset.id;
                        return (
                          <div
                            key={asset.id}
                            className="box stack-tight"
                            data-testid={`asset-card-${asset.id}`}
                          >
                            {preview?.previewDataUri && (
                              <img
                                src={preview.previewDataUri}
                                alt={asset.altText}
                                style={{
                                  width: '100%',
                                  maxHeight: '140px',
                                  objectFit: 'cover',
                                  borderRadius: 'var(--radius-sm)',
                                  border: '1px solid var(--color-border)',
                                }}
                              />
                            )}
                            <div className="row sb">
                              <strong>{asset.originalFilename}</strong>
                              <span className="tag">
                                {asset.width}×{asset.height} · {asset.format.toUpperCase()}
                              </span>
                            </div>
                            <div className="row" style={{ flexWrap: 'wrap' }}>
                              <span className={asset.publicApproved ? 'tag ok' : 'tag warn'}>
                                {asset.publicApproved ? '已授权公开' : '仅本地参考（禁外发）'}
                              </span>
                              {isShowcase && <span className="tag ok">可点定位主图</span>}
                              {asset.hotspots.length > 0 && (
                                <span className="tag">定位点 {asset.hotspots.length} 个</span>
                              )}
                              {asset.hotspots.some((h) => h.needsReviewAfterReplace) && (
                                <span className="tag warn">换图后定位点待重核</span>
                              )}
                            </div>
                            {asset.sameNameNotice && <p className="muted" style={{ margin: 0 }}>{asset.sameNameNotice}</p>}
                            {asset.duplicateOfAssetId && (
                              <p className="muted" style={{ margin: 0 }}>
                                内容与已有素材 <code>{asset.duplicateOfAssetId}</code> 完全相同。
                              </p>
                            )}
                            <div className="muted">
                              引用位置：
                              {refCount > 0
                                ? `${preview?.referencedByItemIds.join('、') || ''} ${preview?.referencedByDraftIds.join('、') || ''}`
                                : '暂未绑定到具体条目'}
                            </div>
                            <label className="stack-tight">
                              <span className="muted">图片无障碍说明（alt）</span>
                              <input
                                type="text"
                                defaultValue={asset.altText}
                                onBlur={(e) => {
                                  const val = e.target.value.trim();
                                  if (val && val !== asset.altText) {
                                    void runMutation(
                                      { action: 'update_asset_meta', assetId: asset.id, altText: val },
                                      '已更新图片无障碍描述。',
                                    );
                                  }
                                }}
                              />
                            </label>
                            <div className="row" style={{ flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="secondary"
                                disabled={busy}
                                onClick={() =>
                                  void runMutation(
                                    {
                                      action: 'update_asset_meta',
                                      assetId: asset.id,
                                      publicApproved: !asset.publicApproved,
                                    },
                                    asset.publicApproved
                                      ? '已设为仅本地参考，公开导出时将自动排除。'
                                      : '已授权该照片用于公开页面。',
                                  )
                                }
                              >
                                {asset.publicApproved ? '改为仅本地草稿' : '允许公开使用'}
                              </button>
                              <button
                                type="button"
                                className="secondary"
                                data-testid={`asset-showcase-btn-${asset.id}`}
                                disabled={busy}
                                onClick={() =>
                                  void runMutation(
                                    {
                                      action: 'update_asset_meta',
                                      assetId: asset.id,
                                      setAsHotspotShowcase: !isShowcase,
                                    },
                                    !isShowcase ? '已设为首页可点定位展示图。' : '已取消可点定位展示图。',
                                  )
                                }
                              >
                                {isShowcase ? '取消定位展示图' : '设为可点定位图'}
                              </button>
                              <button
                                type="button"
                                className="secondary"
                                data-testid={`asset-replace-btn-${asset.id}`}
                                disabled={busy}
                                onClick={() =>
                                  void runMutation(
                                    { action: 'replace_asset_via_dialog', assetId: asset.id },
                                    '已替换照片并保持条目引用不断裂；若含定位点已标记待重新核对。',
                                  )
                                }
                              >
                                替换图片
                              </button>
                              <button
                                type="button"
                                className="secondary"
                                data-testid={`asset-vision-extract-btn-${asset.id}`}
                                disabled={busy || !asset.publicApproved}
                                title={
                                  asset.publicApproved
                                    ? '调用已连接多模态模型提取图片文字并进入人工核对表'
                                    : '当前照片设为「仅本地参考（禁外发）」，已禁止向外部模型发送'
                                }
                                onClick={() =>
                                  void runMutation(
                                    { action: 'extract_vision_candidates', assetId: asset.id },
                                    '已从图片提取候选资料（未改动正式条目，请在下方核对表修正错项、补录漏项后确认入库）。',
                                  )
                                }
                              >
                                {asset.publicApproved ? 'AI 识图提取并核对' : '仅本地草稿（禁外发识图）'}
                              </button>
                              {pendingDeleteAssetId === asset.id ? (
                                <button
                                  type="button"
                                  data-testid={`asset-confirm-delete-${asset.id}`}
                                  disabled={busy}
                                  onClick={async () => {
                                    await runMutation(
                                      {
                                        action: 'delete_asset',
                                        assetId: asset.id,
                                        confirmReferencedDelete: true,
                                      },
                                      '已解除引用并删除照片素材。',
                                    );
                                    setPendingDeleteAssetId(null);
                                  }}
                                >
                                  确认解除引用并删除
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="secondary"
                                  data-testid={`asset-delete-btn-${asset.id}`}
                                  disabled={busy}
                                  onClick={async () => {
                                    if (refCount > 0) {
                                      setPendingDeleteAssetId(asset.id);
                                      setError(
                                        `照片「${asset.originalFilename}」正被 ${refCount} 处内容引用，请先替换图片或再次点击「确认解除引用并删除」。`,
                                      );
                                      return;
                                    }
                                    await runMutation(
                                      { action: 'delete_asset', assetId: asset.id },
                                      `已删除照片「${asset.originalFilename}」。`,
                                    );
                                  }}
                                >
                                  删除
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* APP-47：多模态图片识别人工核对表（核对错项、补录漏项、剔除误识项） */}
                  {rec && (rec.pendingVisionBatches ?? []).length > 0 && visionDraftBatchId && (
                    <div className="box stack-tight" data-testid="vision-proofread-panel">
                      <div className="row sb" style={{ flexWrap: 'wrap' }}>
                        <strong>
                          图片识别人工核对表（来源照片：
                          {rec.pendingVisionBatches?.find((b) => b.batchId === visionDraftBatchId)?.originalFilename ?? visionDraftBatchId}
                          ）
                        </strong>
                        <span className="tag">
                          {rec.pendingVisionBatches?.find((b) => b.batchId === visionDraftBatchId)?.modelLabel ?? '多模态模型'}
                        </span>
                      </div>
                      <p className="muted" style={{ margin: 0 }}>
                        AI 识图结果绝不自动入库：请逐行人工核对——不改动直接保留计入「原样采用」、编辑字段计入「人工修改」、剔除不导入行计入「人工剔除」，或点击下方「+ 人工补录条目」计入「人工补录」（此处记录你的人工核对操作，模型客观识别准确率须另按独立标准答案核算）。
                      </p>
                      <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                          <thead>
                            <tr style={{ borderBottom: '1px solid var(--color-border)' }}>
                              <th style={{ padding: '6px' }}>处理方式</th>
                              <th style={{ padding: '6px' }}>条目名称</th>
                              <th style={{ padding: '6px' }}>分组</th>
                              <th style={{ padding: '6px' }}>价格（元，空=待确认，0=免费）</th>
                              <th style={{ padding: '6px' }}>简短说明</th>
                            </tr>
                          </thead>
                          <tbody>
                            {visionRowsDraft.map((vr, idx) => (
                              <tr
                                key={vr.rowId ?? `added-${idx}`}
                                data-testid={`vision-proofread-row-${idx}`}
                                style={{ borderBottom: '1px solid var(--color-row-divider)' }}
                              >
                                <td style={{ padding: '6px' }}>
                                  <select
                                    aria-label={`第 ${idx + 1} 行处理方式`}
                                    data-testid={`vision-row-decision-${idx}`}
                                    value={vr.decision}
                                    disabled={busy}
                                    onChange={(e) => {
                                      const val = e.target.value as 'accept' | 'discard' | 'added_missed';
                                      setVisionRowsDraft((prev) =>
                                        prev.map((item, i) => (i === idx ? { ...item, decision: val } : item)),
                                      );
                                    }}
                                  >
                                    {vr.rowId ? (
                                      <>
                                        <option value="accept">确认采用</option>
                                        <option value="discard">人工剔除</option>
                                      </>
                                    ) : (
                                      <>
                                        <option value="added_missed">人工补录</option>
                                        <option value="discard">取消此补录行</option>
                                      </>
                                    )}
                                  </select>
                                </td>
                                <td style={{ padding: '6px' }}>
                                  <input
                                    type="text"
                                    aria-label={`第 ${idx + 1} 行名称`}
                                    data-testid={`vision-row-title-${idx}`}
                                    value={vr.title}
                                    disabled={busy || vr.decision === 'discard'}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setVisionRowsDraft((prev) =>
                                        prev.map((item, i) => (i === idx ? { ...item, title: val } : item)),
                                      );
                                    }}
                                  />
                                </td>
                                <td style={{ padding: '6px' }}>
                                  <input
                                    type="text"
                                    aria-label={`第 ${idx + 1} 行分组`}
                                    value={vr.group}
                                    disabled={busy || vr.decision === 'discard'}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setVisionRowsDraft((prev) =>
                                        prev.map((item, i) => (i === idx ? { ...item, group: val } : item)),
                                      );
                                    }}
                                  />
                                </td>
                                <td style={{ padding: '6px' }}>
                                  <input
                                    type="text"
                                    aria-label={`第 ${idx + 1} 行价格`}
                                    data-testid={`vision-row-price-${idx}`}
                                    value={vr.rawPriceYuan}
                                    disabled={busy || vr.decision === 'discard'}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setVisionRowsDraft((prev) =>
                                        prev.map((item, i) => (i === idx ? { ...item, rawPriceYuan: val } : item)),
                                      );
                                    }}
                                  />
                                </td>
                                <td style={{ padding: '6px' }}>
                                  <input
                                    type="text"
                                    aria-label={`第 ${idx + 1} 行说明`}
                                    value={vr.summary}
                                    disabled={busy || vr.decision === 'discard'}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setVisionRowsDraft((prev) =>
                                        prev.map((item, i) => (i === idx ? { ...item, summary: val } : item)),
                                      );
                                    }}
                                  />
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <div className="row" style={{ flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="secondary"
                          data-testid="vision-add-missed-btn"
                          disabled={busy}
                          onClick={() =>
                            setVisionRowsDraft((prev) => [
                              ...prev,
                              {
                                decision: 'added_missed',
                                title: '',
                                group: '',
                                rawPriceYuan: '',
                                summary: '',
                              },
                            ])
                          }
                        >
                          + 人工补录条目
                        </button>
                        <button
                          type="button"
                          data-testid="vision-commit-btn"
                          disabled={busy}
                          onClick={() =>
                            void runMutation(
                              {
                                action: 'commit_vision_proofread',
                                batchId: visionDraftBatchId,
                                verifiedRows: visionRowsDraft,
                              },
                              '已完成人工核对并生成漏项/错项核对报告，核实无误的条目已入库。',
                            )
                          }
                        >
                          确认核对结果并入库
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          data-testid="vision-cancel-btn"
                          disabled={busy}
                          onClick={() =>
                            void runMutation(
                              { action: 'cancel_vision_batch', batchId: visionDraftBatchId },
                              '已放弃本次识图候选，原稿未做任何改动。',
                            )
                          }
                        >
                          取消本次识图（保留原稿）
                        </button>
                      </div>
                    </div>
                  )}

                  {rec && (rec.visionProofreadReports ?? []).length > 0 && (
                    <div className="box stack-tight" data-testid="vision-proofread-summary">
                      <strong>最近一次图片识别人工核对操作记录（人工操作统计，非客观准确率结论）</strong>
                      {(() => {
                        const rep = rec.visionProofreadReports![rec.visionProofreadReports!.length - 1]!;
                        return (
                          <div className="stack-tight">
                            <div className="row" style={{ flexWrap: 'wrap' }}>
                              <span className="tag">{rep.modelLabel}</span>
                              <span className="tag ok">原样采用 {rep.exactAcceptedCount} 项</span>
                              <span className="tag warn">人工修改 {rep.correctedWrongItems.length} 项</span>
                              <span className="tag warn">人工补录 {rep.addedMissedItems.length} 项</span>
                              <span className="tag">人工剔除 {rep.discardedExtraItems.length} 项</span>
                            </div>
                            {rep.correctedWrongItems.length > 0 && (
                              <div className="muted">人工修改明细：{rep.correctedWrongItems.join('；')}</div>
                            )}
                            {rep.addedMissedItems.length > 0 && (
                              <div className="muted">人工补录明细：{rep.addedMissedItems.join('；')}</div>
                            )}
                            {rep.discardedExtraItems.length > 0 && (
                              <div className="muted">人工剔除明细：{rep.discardedExtraItems.join('；')}</div>
                            )}
                            <div className="muted">
                              说明：以上四项仅记录入库前的人工采用与增删改动作；模型识别准确率须对照独立标准答案单独核算。
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </div>
              )}

              {/* Tab 4: CSV 逐行校对导入 */}
              {activeTab === 'csv' && (
                <div role="tabpanel" className="stack-tight" data-testid="content-tabpanel-csv">
                  <div className="row sb" style={{ flexWrap: 'wrap' }}>
                    <span className="muted">
                      表头支持 <code>id,group,name,price,note</code>（或中文「编号,分组,名称,价格,说明」）；金额留空计为「价格待确认」，0 计为「免费」。
                    </span>
                    <button
                      type="button"
                      className="secondary"
                      data-testid="csv-pick-btn"
                      disabled={busy}
                      onClick={() =>
                        void runMutation({ action: 'pick_and_preview_csv' }, '已读取 CSV 文件并完成逐行校对预览（尚未改写原稿）。')
                      }
                    >
                      从系统选择 CSV 文件预览
                    </button>
                  </div>

                  <textarea
                    rows={5}
                    data-testid="csv-textarea"
                    value={csvText}
                    disabled={busy}
                    placeholder={'id,group,name,price,note\nitem-01,主营服务,标准项目套餐,4800,含基础说明'}
                    onChange={(e) => setCsvText(e.target.value)}
                  />

                  <div className="row" style={{ flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="secondary"
                      data-testid="csv-preview-btn"
                      disabled={busy || !csvText.trim()}
                      onClick={() =>
                        void runMutation(
                          { action: 'preview_csv', rawCsvText: csvText },
                          '已完成逐行校对预览，请核对下方结果后再确认导入。',
                        )
                      }
                    >
                      逐行校对预览
                    </button>
                    {csvReport && (
                      <>
                        {csvReport.errorRowCount > 0 && (
                          <label className="row" style={{ cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              data-testid="csv-valid-only-toggle"
                              checked={csvValidOnly}
                              onChange={(e) => setCsvValidOnly(e.target.checked)}
                            />
                            <span>跳过错误行，仅导入校验通过的 {csvReport.validRowCount} 行</span>
                          </label>
                        )}
                        <button
                          type="button"
                          data-testid="csv-commit-btn"
                          disabled={
                            busy ||
                            csvReport.validRowCount === 0 ||
                            (csvReport.errorRowCount > 0 && !csvValidOnly)
                          }
                          onClick={() =>
                            void runMutation(
                              {
                                action: 'commit_csv',
                                rawCsvText: csvText,
                                validRowsOnly: csvValidOnly,
                              },
                              `已按校对结果导入条目。`,
                            )
                          }
                        >
                          确认导入已核对行
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          data-testid="csv-cancel-btn"
                          disabled={busy}
                          onClick={() => {
                            setCsvReport(null);
                            setNotice('已取消本次表格导入，既有原稿未做任何修改。');
                          }}
                        >
                          取消导入（保留原稿）
                        </button>
                      </>
                    )}
                  </div>

                  {csvReport && (
                    <div className="box stack-tight" data-testid="csv-proofread-report">
                      <div className="row" style={{ flexWrap: 'wrap' }}>
                        <strong>逐行校对报告</strong>
                        <span className="tag ok">有效 {csvReport.validRowCount} 行</span>
                        {csvReport.errorRowCount > 0 && (
                          <span className="tag warn">错误 {csvReport.errorRowCount} 行</span>
                        )}
                      </div>
                      <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                          <thead>
                            <tr style={{ borderBottom: '1px solid var(--color-border)' }}>
                              <th style={{ padding: '6px' }}>行号</th>
                              <th style={{ padding: '6px' }}>稳定 ID</th>
                              <th style={{ padding: '6px' }}>分组</th>
                              <th style={{ padding: '6px' }}>名称</th>
                              <th style={{ padding: '6px' }}>解析价格与确认态</th>
                              <th style={{ padding: '6px' }}>校对结果</th>
                            </tr>
                          </thead>
                          <tbody>
                            {csvReport.rows.map((r) => (
                              <tr
                                key={`row-${r.lineNumber}`}
                                data-testid={`csv-row-${r.lineNumber}`}
                                style={{ borderBottom: '1px solid var(--color-row-divider)' }}
                              >
                                <td style={{ padding: '6px' }}>第 {r.lineNumber} 行</td>
                                <td style={{ padding: '6px' }}><code>{r.id || '—'}</code></td>
                                <td style={{ padding: '6px' }}>{r.group || '—'}</td>
                                <td style={{ padding: '6px' }}>{r.name || '（缺名称）'}</td>
                                <td style={{ padding: '6px' }}>
                                  {r.parsedPrice ? formatPriceBadge(r.parsedPrice) : r.rawPriceFen || '—'}
                                </td>
                                <td style={{ padding: '6px' }}>
                                  {r.errors.length === 0 ? (
                                    <span className="tag ok">
                                      {r.existingCollision ? '更新既有 ID' : '可导入'}
                                    </span>
                                  ) : (
                                    <span className="tag warn">
                                      {r.errors.map((e) => e.message).join('；')}
                                    </span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
