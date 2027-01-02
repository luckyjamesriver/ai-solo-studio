import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { studio, type SiteContentWorkspaceView } from '../api.js';
import type {
  ImageHotspot,
  LayoutVariant,
  ManualEditConflict,
  SiteActionButton,
} from '../../core/novice/content-schema.js';

export interface VisualSiteEditorPanelProps {
  projectId: string;
  refreshKey?: string;
  onChangedAndNeedsPreviewRefresh?: () => void;
}

type ActionTargetKindOption = 'section' | 'detail_page' | 'copy_text' | 'map_search' | 'contact';

export function VisualSiteEditorPanel({
  projectId,
  refreshKey,
  onChangedAndNeedsPreviewRefresh,
}: VisualSiteEditorPanelProps) {
  const canUseApi =
    typeof window !== 'undefined' &&
    Boolean(window.studio) &&
    typeof studio().siteGetWorkspace === 'function' &&
    typeof studio().siteMutateContent === 'function';

  const [expanded, setExpanded] = useState(false);
  const [workspace, setWorkspace] = useState<SiteContentWorkspaceView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 主行动按钮编辑态
  const [ctaEnabled, setCtaEnabled] = useState(false);
  const [ctaId, setCtaId] = useState('cta-primary');
  const [ctaLabel, setCtaLabel] = useState('查看核心内容');
  const [ctaTargetKind, setCtaTargetKind] = useState<ActionTargetKindOption>('section');
  const [ctaSectionId, setCtaSectionId] = useState<'content_list' | 'hotspot_showcase' | 'pricing' | 'arrival_copy'>('content_list');
  const [ctaTargetItemId, setCtaTargetItemId] = useState('');
  const [ctaCopyValue, setCtaCopyValue] = useState('');
  const [ctaMapQuery, setCtaMapQuery] = useState('');

  // 图片比例定位编辑器态
  const [selectedHotspotAssetId, setSelectedHotspotAssetId] = useState('');
  const [draftHotspots, setDraftHotspots] = useState<ImageHotspot[]>([]);
  const [newPinLabel, setNewPinLabel] = useState('');
  const [newPinDesc, setNewPinDesc] = useState('');
  const [newPinLinkedItem, setNewPinLinkedItem] = useState('');

  const reqSeqRef = useRef(0);

  const syncFromButton = useCallback((btn: SiteActionButton | null) => {
    if (!btn) {
      setCtaEnabled(false);
      return;
    }
    setCtaEnabled(true);
    setCtaId(btn.id);
    setCtaLabel(btn.label);
    setCtaTargetKind(btn.target.kind);
    if (btn.target.kind === 'section') setCtaSectionId(btn.target.sectionId);
    else if (btn.target.kind === 'detail_page') setCtaTargetItemId(btn.target.itemId);
    else if (btn.target.kind === 'copy_text') setCtaCopyValue(btn.target.payload);
    else if (btn.target.kind === 'map_search') setCtaMapQuery(btn.target.query);
  }, []);

  const loadWorkspace = useCallback(async () => {
    if (!canUseApi || !projectId) return;
    const seq = ++reqSeqRef.current;
    setError(null);
    try {
      const ws = await studio().siteGetWorkspace(projectId);
      if (reqSeqRef.current !== seq) return;
      setWorkspace(ws);
      syncFromButton(ws.record.primaryAction);
      const defaultAssetId =
        ws.record.hotspotShowcaseAssetId ?? ws.record.assets[0]?.id ?? '';
      setSelectedHotspotAssetId((prev) => {
        const chosen = prev && ws.record.assets.some((a) => a.id === prev) ? prev : defaultAssetId;
        const found = ws.record.assets.find((a) => a.id === chosen);
        setDraftHotspots(found ? found.hotspots.map((h) => ({ ...h })) : []);
        return chosen;
      });
    } catch (e) {
      if (reqSeqRef.current === seq) setError(e instanceof Error ? e.message : String(e));
    }
  }, [canUseApi, projectId, syncFromButton]);

  useEffect(() => {
    if (expanded) {
      void loadWorkspace();
    }
  }, [expanded, projectId, refreshKey, loadWorkspace]);

  if (!canUseApi) {
    return null;
  }

  const runMutation = async (payload: Record<string, unknown>, okMsg: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const out = await studio().siteMutateContent(projectId, payload);
      setWorkspace(out.workspace);
      syncFromButton(out.workspace.record.primaryAction);
      const curAsset = out.workspace.record.assets.find((a) => a.id === selectedHotspotAssetId);
      if (curAsset) {
        setDraftHotspots(curAsset.hotspots.map((h) => ({ ...h })));
      }
      setNotice(okMsg);
      onChangedAndNeedsPreviewRefresh?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleSwitchLayout = async (variant: LayoutVariant) => {
    await runMutation(
      { action: 'set_layout_and_actions', layoutVariant: variant },
      `已切换为「${variant === 'content_first' ? '先看内容' : '先看行动'}」布局结构（全部条目、照片与标记完整保留）。`,
    );
  };

  const handleSavePrimaryAction = async () => {
    if (!ctaEnabled) {
      await runMutation(
        { action: 'set_layout_and_actions', primaryAction: null },
        '已移除首屏主按钮。',
      );
      return;
    }
    await runMutation(
      {
        action: 'set_layout_and_actions',
        primaryAction: {
          id: ctaId,
          label: ctaLabel,
          targetKind: ctaTargetKind,
          sectionId: ctaSectionId,
          targetItemId: ctaTargetItemId,
          copyValue: ctaCopyValue,
          mapQuery: ctaMapQuery,
        },
      },
      `已保存主行动按钮「${ctaLabel}」（绑定目标类型：${ctaTargetKind}；仅改文字不会改变落点）。`,
    );
  };

  const handleSelectHotspotAsset = (assetId: string) => {
    setSelectedHotspotAssetId(assetId);
    const hit = workspace?.record.assets.find((a) => a.id === assetId);
    setDraftHotspots(hit ? hit.hotspots.map((h) => ({ ...h })) : []);
  };

  const handleImageCanvasClick = (ev: MouseEvent<HTMLDivElement>) => {
    if (busy || !selectedHotspotAssetId) return;
    const rect = ev.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const xRatio = Number(Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)).toFixed(4));
    const yRatio = Number(Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height)).toFixed(4));
    const nextIdx = draftHotspots.length + 1;
    const spot: ImageHotspot = {
      id: `spot-${Date.now().toString(36)}-${nextIdx}`,
      xRatio,
      yRatio,
      label: newPinLabel.trim() || `部位标记 ${nextIdx}`,
      description: newPinDesc.trim(),
      linkedItemId: newPinLinkedItem.trim() || null,
      needsReviewAfterReplace: false,
    };
    setDraftHotspots((prev) => [...prev, spot]);
    setNewPinLabel('');
    setNewPinDesc('');
  };

  const rec = workspace?.record;
  const activeAsset = rec?.assets.find((a) => a.id === selectedHotspotAssetId) ?? null;
  const activeAssetPreview = activeAsset ? workspace?.assetPreviews[activeAsset.id] : null;
  const publicItems = rec?.items.filter((i) => i.visibility === 'public' && !i.hidden) ?? [];
  const unresolvedConflicts = rec?.manualConflicts.filter((c) => c.resolution === 'pending') ?? [];

  return (
    <section
      className="box stack-tight"
      data-testid="visual-site-editor-panel"
      style={{ background: 'var(--color-bg)', borderColor: 'var(--color-border-strong)' }}
    >
      <div className="row sb" style={{ flexWrap: 'wrap' }}>
        <div>
          <div className="row">
            <strong>版式结构对比、按钮目标与图片定位点编辑</strong>
            {rec && (
              <span className="tag" data-testid="visual-editor-layout-badge">
                当前结构：{rec.layoutVariant === 'content_first' ? '先看内容' : '先看行动'}
              </span>
            )}
            {unresolvedConflicts.length > 0 && (
              <span className="tag warn" data-testid="visual-editor-conflict-badge">
                发现 {unresolvedConflicts.length} 处手改与重生成冲突待决定
              </span>
            )}
          </div>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            同一份资料可随时比较「先看内容」与「先看行动」两版结构、配置有类型的按钮目标，或在照片上点击添加等比定位标记。
          </p>
        </div>
        <button
          type="button"
          className="secondary"
          data-testid="visual-site-editor-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? '收起可视化编辑' : '展开版式 / 按钮 / 图片标记编辑'}
        </button>
      </div>

      {expanded && (
        <div className="stack-tight" style={{ marginTop: '8px' }}>
          {error && (
            <p role="alert" className="error" data-testid="visual-editor-error">
              {error}
            </p>
          )}
          {notice && (
            <p role="status" className="notice" data-testid="visual-editor-notice">
              {notice}
            </p>
          )}

          {/* 0. 三方手改冲突裁决面板（APP-34） */}
          {rec && rec.manualConflicts.length > 0 && (
            <div
              className="box stack-tight"
              data-testid="manual-conflicts-panel"
              style={{ background: 'var(--color-warn-bg)', borderColor: 'var(--color-warn)' }}
            >
              <strong>发现人工手改与新生成内容存在差异（默认已保留你的手改，不会静默覆盖）：</strong>
              {rec.manualConflicts.map((conf: ManualEditConflict) => (
                <div
                  key={conf.slotKey}
                  className="box stack-tight"
                  data-testid={`conflict-row-${conf.slotKey}`}
                  style={{ background: 'var(--color-bg)' }}
                >
                  <div className="row sb" style={{ flexWrap: 'wrap' }}>
                    <strong>{conf.label}（当前选择：{conf.resolution === 'accept_suggested' ? '采用新建议' : '保留人工编辑'}）</strong>
                    <div className="row">
                      <button
                        type="button"
                        className={conf.resolution === 'keep_manual' ? '' : 'secondary'}
                        data-testid={`conflict-keep-manual-${conf.slotKey}`}
                        disabled={busy}
                        onClick={() =>
                          void runMutation(
                            {
                              action: 'resolve_manual_conflict',
                              slotKey: conf.slotKey,
                              resolution: 'keep_manual',
                            },
                            `已确认保留槽位 ${conf.slotKey} 的人工手改内容。`,
                          )
                        }
                      >
                        保留人工编辑
                      </button>
                      <button
                        type="button"
                        className={conf.resolution === 'accept_suggested' ? '' : 'secondary'}
                        data-testid={`conflict-accept-suggested-${conf.slotKey}`}
                        disabled={busy}
                        onClick={() =>
                          void runMutation(
                            {
                              action: 'resolve_manual_conflict',
                              slotKey: conf.slotKey,
                              resolution: 'accept_suggested',
                            },
                            `已切换槽位 ${conf.slotKey} 采用最新内容库值，请点击刷新站点预览生效。`,
                          )
                        }
                      >
                        采用最新生成值
                      </button>
                    </div>
                  </div>
                  <div className="muted">原生成基线：{conf.baseValue}</div>
                  <div style={{ padding: '4px 8px', background: 'var(--color-selected-bg)', borderRadius: 'var(--radius-sm)' }}>
                    你的人工修改值：{conf.manualValue}
                  </div>
                  <div style={{ padding: '4px 8px', background: 'var(--color-surface-subtle)', borderRadius: 'var(--radius-sm)' }}>
                    新生成建议值：{conf.suggestedValue}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* 1. 双版式切换（APP-28） */}
          <div className="box stack-tight" style={{ background: 'var(--color-surface-subtle)' }}>
            <strong>1. 比较两种页面信息结构（切换后不丢任何内容与标记）</strong>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <button
                type="button"
                className={rec?.layoutVariant === 'content_first' ? '' : 'secondary'}
                data-testid="layout-switch-content-first"
                disabled={busy}
                onClick={() => void handleSwitchLayout('content_first')}
              >
                先看内容（首屏直接展示作品/服务清单，按钮后置）
              </button>
              <button
                type="button"
                className={rec?.layoutVariant === 'action_first' ? '' : 'secondary'}
                data-testid="layout-switch-action-first"
                disabled={busy}
                onClick={() => void handleSwitchLayout('action_first')}
              >
                先看行动（首屏分栏突出主按钮，优先呈现价目与行动）
              </button>
            </div>
          </div>

          {/* 2. 有类型的主行动按钮配置（APP-29） */}
          <div className="box stack-tight" style={{ background: 'var(--color-surface-subtle)' }}>
            <div className="row sb" style={{ flexWrap: 'wrap' }}>
              <strong>2. 主行动按钮文字与明确目标（改按钮文字不改行为，目标缺失显式报错不乱跳联系区）</strong>
              <label className="row" style={{ cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  data-testid="cta-primary-enable-toggle"
                  checked={ctaEnabled}
                  disabled={busy}
                  onChange={(e) => setCtaEnabled(e.target.checked)}
                />
                <span>显示主行动按钮</span>
              </label>
            </div>

            {ctaEnabled && (
              <div style={{ display: 'grid', gap: '8px', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
                <label className="stack-tight">
                  <span>按钮文字（自由修改，不影响目标）</span>
                  <input
                    type="text"
                    data-testid="cta-primary-label-input"
                    value={ctaLabel}
                    disabled={busy}
                    onChange={(e) => setCtaLabel(e.target.value)}
                  />
                </label>
                <label className="stack-tight">
                  <span>动作类型</span>
                  <select
                    data-testid="cta-primary-kind-select"
                    value={ctaTargetKind}
                    disabled={busy}
                    onChange={(e) => setCtaTargetKind(e.target.value as ActionTargetKindOption)}
                  >
                    <option value="section">页内区块定位</option>
                    <option value="detail_page">打开指定独立详情页</option>
                    <option value="copy_text">一键复制文字短语</option>
                    <option value="map_search">访客主动地图搜索</option>
                    <option value="contact">跳至已启用的联系说明区</option>
                  </select>
                </label>

                {ctaTargetKind === 'section' && (
                  <label className="stack-tight">
                    <span>目标页内区块</span>
                    <select
                      data-testid="cta-primary-section-select"
                      value={ctaSectionId}
                      disabled={busy}
                      onChange={(e) =>
                        setCtaSectionId(
                          e.target.value as 'content_list' | 'hotspot_showcase' | 'pricing' | 'arrival_copy',
                        )
                      }
                    >
                      <option value="content_list">内容与作品清单</option>
                      <option value="pricing">价目参考区</option>
                      <option value="hotspot_showcase">图片部位导览区</option>
                      <option value="arrival_copy">到访与使用提示区</option>
                    </select>
                  </label>
                )}

                {ctaTargetKind === 'detail_page' && (
                  <label className="stack-tight">
                    <span>目标公开详情条目</span>
                    <select
                      data-testid="cta-primary-detail-item-select"
                      value={ctaTargetItemId}
                      disabled={busy}
                      onChange={(e) => setCtaTargetItemId(e.target.value)}
                    >
                      <option value="">请选择一个公开条目…</option>
                      {publicItems.map((it) => (
                        <option key={it.id} value={it.id}>
                          {it.title}（{it.id}）
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {ctaTargetKind === 'copy_text' && (
                  <label className="stack-tight">
                    <span>点击后复制的内容</span>
                    <input
                      type="text"
                      data-testid="cta-primary-copy-input"
                      value={ctaCopyValue}
                      disabled={busy}
                      placeholder="例如：河岸工坊周六下午开放"
                      onChange={(e) => setCtaCopyValue(e.target.value)}
                    />
                  </label>
                )}

                {ctaTargetKind === 'map_search' && (
                  <label className="stack-tight">
                    <span>地图搜索关键词</span>
                    <input
                      type="text"
                      data-testid="cta-primary-map-input"
                      value={ctaMapQuery}
                      disabled={busy}
                      placeholder="例如：南山创意园 B 座 204"
                      onChange={(e) => setCtaMapQuery(e.target.value)}
                    />
                  </label>
                )}
              </div>
            )}

            <div className="row">
              <button
                type="button"
                data-testid="cta-primary-save-btn"
                disabled={busy}
                onClick={() => void handleSavePrimaryAction()}
              >
                保存主行动按钮设置
              </button>
            </div>
          </div>

          {/* 3. 可点图片比例定位标记编辑器（APP-30） */}
          <div className="box stack-tight" style={{ background: 'var(--color-surface-subtle)' }}>
            <strong>3. 图片比例定位标记（点击下方照片任意位置即可添加标记，按图片自身比例保存，缩放后仍对齐）</strong>
            {!rec || rec.assets.length === 0 ? (
              <p className="muted">请先在上方「经营资料 → 照片素材库」导入至少一张图片，再来添加部位标记。</p>
            ) : (
              <>
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  <label className="row">
                    <span>选择要标注的照片：</span>
                    <select
                      data-testid="hotspot-editor-asset-select"
                      value={selectedHotspotAssetId}
                      onChange={(e) => handleSelectHotspotAsset(e.target.value)}
                    >
                      {rec.assets.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.originalFilename}（标记 {a.hotspots.length} 个）
                        </option>
                      ))}
                    </select>
                  </label>
                  <input
                    type="text"
                    data-testid="hotspot-new-label-input"
                    value={newPinLabel}
                    placeholder="下一次点选的部位名称（如：重点细节说明位）"
                    onChange={(e) => setNewPinLabel(e.target.value)}
                  />
                  <input
                    type="text"
                    data-testid="hotspot-new-desc-input"
                    value={newPinDesc}
                    placeholder="选填说明"
                    onChange={(e) => setNewPinDesc(e.target.value)}
                  />
                  <select
                    data-testid="hotspot-new-link-select"
                    value={newPinLinkedItem}
                    onChange={(e) => setNewPinLinkedItem(e.target.value)}
                  >
                    <option value="">不关联具体条目</option>
                    {publicItems.map((it) => (
                      <option key={it.id} value={it.id}>
                        关联：{it.title}
                      </option>
                    ))}
                  </select>
                </div>

                {activeAsset && activeAssetPreview?.previewDataUri && (
                  <div
                    data-testid="hotspot-editor-canvas"
                    onClick={handleImageCanvasClick}
                    style={{
                      position: 'relative',
                      display: 'inline-block',
                      maxWidth: '480px',
                      width: '100%',
                      cursor: 'crosshair',
                      border: '1px solid var(--color-border-strong)',
                      borderRadius: 'var(--radius-sm)',
                      overflow: 'hidden',
                    }}
                  >
                    <img
                      src={activeAssetPreview.previewDataUri}
                      alt={activeAsset.altText}
                      style={{ width: '100%', height: 'auto', display: 'block' }}
                    />
                    {draftHotspots.map((h, idx) => (
                      <span
                        key={h.id}
                        data-testid={`hotspot-draft-pin-${idx + 1}`}
                        title={`${h.label} (${Math.round(h.xRatio * 100)}%, ${Math.round(h.yRatio * 100)}%)`}
                        style={{
                          position: 'absolute',
                          left: `${(h.xRatio * 100).toFixed(2)}%`,
                          top: `${(h.yRatio * 100).toFixed(2)}%`,
                          transform: 'translate(-50%, -50%)',
                          width: '26px',
                          height: '26px',
                          borderRadius: '50%',
                          background: 'var(--color-primary)',
                          color: 'var(--color-on-primary)',
                          border: '2px solid var(--color-bg)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontWeight: 700,
                          fontSize: '12px',
                          pointerEvents: 'none',
                        }}
                      >
                        {idx + 1}
                      </span>
                    ))}
                  </div>
                )}

                {draftHotspots.length > 0 && (
                  <div className="stack-tight" data-testid="hotspot-draft-list">
                    {draftHotspots.map((h, idx) => (
                      <div key={h.id} className="row sb" style={{ flexWrap: 'wrap' }}>
                        <div className="row" style={{ flexWrap: 'wrap' }}>
                          <span className="tag">#{idx + 1}</span>
                          <input
                            type="text"
                            value={h.label}
                            aria-label={`标记 ${idx + 1} 名称`}
                            onChange={(e) => {
                              const val = e.target.value;
                              setDraftHotspots((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, label: val } : x)),
                              );
                            }}
                          />
                          <span className="muted">
                            比例坐标 ({(h.xRatio * 100).toFixed(1)}%, {(h.yRatio * 100).toFixed(1)}%)
                          </span>
                          {h.needsReviewAfterReplace && (
                            <span className="tag warn">换图后待确认位置</span>
                          )}
                        </div>
                        <div className="row">
                          {h.needsReviewAfterReplace && (
                            <button
                              type="button"
                              className="secondary"
                              data-testid={`hotspot-confirm-review-${idx + 1}`}
                              onClick={() =>
                                setDraftHotspots((prev) =>
                                  prev.map((x, i) =>
                                    i === idx ? { ...x, needsReviewAfterReplace: false } : x,
                                  ),
                                )
                              }
                            >
                              位置无误，确认重核
                            </button>
                          )}
                          <button
                            type="button"
                            className="secondary"
                            data-testid={`hotspot-remove-pin-${idx + 1}`}
                            onClick={() =>
                              setDraftHotspots((prev) => prev.filter((_, i) => i !== idx))
                            }
                          >
                            删除此标记
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="row" style={{ flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    data-testid="hotspot-save-all-btn"
                    disabled={busy || !selectedHotspotAssetId}
                    onClick={() =>
                      void runMutation(
                        {
                          action: 'set_asset_hotspots',
                          assetId: selectedHotspotAssetId,
                          setAsHotspotShowcase: draftHotspots.length > 0,
                          hotspots: draftHotspots,
                        },
                        draftHotspots.length > 0
                          ? `已保存 ${draftHotspots.length} 个比例定位标记并同步生成文字备用导览。`
                          : '已清空该图片的定位标记（页面将不生成任何空定位控件）。',
                      )
                    }
                  >
                    保存定位标记（{draftHotspots.length} 个）
                  </button>
                  {draftHotspots.some((h) => h.needsReviewAfterReplace) && (
                    <button
                      type="button"
                      className="secondary"
                      data-testid="hotspot-confirm-all-reviews-btn"
                      disabled={busy}
                      onClick={() => {
                        const cleared = draftHotspots.map((h) => ({
                          ...h,
                          needsReviewAfterReplace: false,
                        }));
                        setDraftHotspots(cleared);
                        void runMutation(
                          {
                            action: 'set_asset_hotspots',
                            assetId: selectedHotspotAssetId,
                            hotspots: cleared,
                          },
                          '已完成替换图片后的全部定位点复核确认。',
                        );
                      }}
                    >
                      确认全部定位点已对齐新图片
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
