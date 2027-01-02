import { useCallback, useEffect, useRef, useState } from 'react';
import {
  studio,
  type GlobalInspirationView,
  type InspirationCategory,
  type ProjectInspirationView,
} from '../api.js';
import type {
  AestheticDimension,
  DigestTrialRecord,
  InspirationCandidate,
  PreferenceScope,
  ToolAuditFinding,
} from '../../core/novice/inspiration-schema.js';

export type InspirationDrawerTab =
  | 'leaderboard'
  | 'recommended'
  | 'bookmarks'
  | 'pending'
  | 'trials';

export type InspirationTargetPart =
  | 'whole_site'
  | 'hero'
  | 'content_list'
  | 'pricing'
  | 'hotspot_showcase';

export interface InspirationDrawerProps {
  open: boolean;
  projectId: string | null;
  initialCategory?: InspirationCategory;
  initialTargetPart?: InspirationTargetPart;
  onClose: () => void;
  onAppliedToProject?: () => void;
}

const CATEGORY_OPTIONS: ReadonlyArray<{ id: InspirationCategory; label: string }> = [
  { id: 'service_pricing', label: '服务与价目排版' },
  { id: 'gallery_portfolio', label: '作品图集与标注' },
  { id: 'editorial_notes', label: '图文手记与阅读节奏' },
  { id: 'chinese_typography', label: '中文排版与字阶' },
  { id: 'responsive_audit', label: '小屏可读性与体检工具' },
];

function adaptBadgeLabel(status: InspirationCandidate['adaptStatus']): string {
  switch (status) {
    case 'ready_to_apply':
      return '已支持应用';
    case 'can_trial':
      return '可以试排';
    case 'awaiting_adaptation':
      return '等待适配';
    case 'unavailable':
      return '暂不可用';
    case 'inspiration_only':
    default:
      return '仅供灵感';
  }
}

function serviceCostLabel(cost: InspirationCandidate['licenseAndCost']['serviceCostStatus']): string {
  switch (cost) {
    case 'free_local':
      return '本地零费用';
    case 'free_code_paid_service':
      return '代码开源但附带外部付费服务';
    case 'paid_subscription':
      return '需外部付费订阅';
    case 'unknown_cost':
    default:
      return '费用待核实';
  }
}

export function InspirationDrawer({
  open,
  projectId,
  initialCategory = 'service_pricing',
  initialTargetPart = 'whole_site',
  onClose,
  onAppliedToProject,
}: InspirationDrawerProps) {
  const canUseApi =
    typeof window !== 'undefined' &&
    Boolean(window.studio) &&
    typeof studio().inspirationGetGlobal === 'function';

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [activeTab, setActiveTab] = useState<InspirationDrawerTab>('leaderboard');
  const [category, setCategory] = useState<InspirationCategory>(initialCategory);
  const [targetPart, setTargetPart] = useState<InspirationTargetPart>(initialTargetPart);
  const [globalView, setGlobalView] = useState<GlobalInspirationView | null>(null);
  const [projectView, setProjectView] = useState<ProjectInspirationView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 热门榜与检索配置
  const [customTopNText, setCustomTopNText] = useState('10');
  const [languageFilter, setLanguageFilter] = useState('');

  // 导入文章/混合链接/截图（渲染层零 URL 字段输入）
  const [importTitle, setImportTitle] = useState('');
  const [importRawText, setImportRawText] = useState('');
  const [cropDragOrigin, setCropDragOrigin] = useState<{ x: number; y: number } | null>(null);
  const [lastExtractionSummary, setLastExtractionSummary] = useState<{
    explicitCount: number;
    ambiguousCount: number;
    extendedCount: number;
  } | null>(null);

  // 受限链接补正文
  const [supplementTargetId, setSupplementTargetId] = useState<string | null>(null);
  const [supplementBodyText, setSupplementBodyText] = useState('');

  // 试排与三条消化链路输入
  const [principleInput, setPrincipleInput] = useState('');
  const [selectedRefImageId, setSelectedRefImageId] = useState('');
  const [cropPreset, setCropPreset] = useState<'top_half' | 'bottom_half' | 'center' | 'custom'>('top_half');
  const [customCrop, setCustomCrop] = useState({ xRatio: 0.1, yRatio: 0.1, widthRatio: 0.8, heightRatio: 0.6 });
  const [cropDimension, setCropDimension] = useState<'spacing' | 'palette'>('spacing');
  const [mixSpacingId, setMixSpacingId] = useState('');
  const [mixPaletteId, setMixPaletteId] = useState('');
  const [mixLayout, setMixLayout] = useState<'content_first' | 'action_first'>('content_first');
  const [stylePresetName, setStylePresetName] = useState('');
  const [prefScope, setPrefScope] = useState<PreferenceScope>('this_project');
  const [expandedWhyId, setExpandedWhyId] = useState<string | null>(null);
  const [modelMaterialInput, setModelMaterialInput] = useState('');
  const [rebuttalTexts, setRebuttalTexts] = useState<Record<string, string>>({});
  // R7-02：独立只读分页状态（绝不走 runProjectAction，翻页绝不触发全局 busy / setProjectView，确保用户当前编辑草稿零覆盖）
  const [auditPageStates, setAuditPageStates] = useState<
    Record<
      string,
      {
        activePageIndex: number;
        pages: Record<number, ToolAuditFinding[]>;
        totalFindingsCount: number;
        totalWarnCount: number;
        totalPages: number;
        overflowPageCount: number;
        unretainedCount: number;
        loading: boolean;
        error: string | null;
      }
    >
  >({});

  useEffect(() => {
    setCategory(initialCategory);
  }, [initialCategory]);

  useEffect(() => {
    setTargetPart(initialTargetPart);
  }, [initialTargetPart]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      if (typeof dlg.showModal === 'function') {
        dlg.showModal();
      } else {
        dlg.setAttribute('open', '');
      }
    } else if (!open && dlg.open) {
      if (typeof dlg.close === 'function') {
        dlg.close();
      } else {
        dlg.removeAttribute('open');
      }
    }
  }, [open]);

  const reloadViews = useCallback(
    async (cat: InspirationCategory = category) => {
      if (!canUseApi) return;
      setBusy(true);
      setError(null);
      try {
        if (projectId && typeof studio().inspirationGetProject === 'function') {
          const pv = await studio().inspirationGetProject(projectId, cat);
          setProjectView(pv);
          setGlobalView(pv.globalView);
          setCustomTopNText(String(pv.globalView.library.topN));
        } else {
          const gv = await studio().inspirationGetGlobal(cat);
          setGlobalView(gv);
          setProjectView(null);
          setCustomTopNText(String(gv.library.topN));
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [canUseApi, category, projectId],
  );

  useEffect(() => {
    if (open) {
      void reloadViews(category);
    }
  }, [open, category, projectId, reloadViews]);

  if (!canUseApi || !open) {
    return null;
  }

  const runGlobalAction = async (payload: Record<string, unknown>, okMsg?: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await studio().inspirationMutateGlobal({ category, ...payload });
      setGlobalView(res.view);
      setCustomTopNText(String(res.view.library.topN));
      if (projectId && typeof studio().inspirationGetProject === 'function') {
        const pv = await studio().inspirationGetProject(projectId, category);
        setProjectView(pv);
      }
      if (res.explicitIds || res.ambiguousIds || res.extendedIds) {
        setLastExtractionSummary({
          explicitCount: res.explicitIds?.length ?? 0,
          ambiguousCount: res.ambiguousIds?.length ?? 0,
          extendedCount: res.extendedIds?.length ?? 0,
        });
      }
      if (okMsg && !res.cancelled) setNotice(okMsg);
      return res;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const runProjectAction = async (payload: Record<string, unknown>, okMsg?: string) => {
    if (!projectId) {
      setError('当前未打开任何项目。你可以先将喜欢的资源存入「我的灵感库」，打开项目后再试排应用。');
      return null;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await studio().inspirationMutateProject(projectId, { category, ...payload });
      if (res.view) {
        setProjectView(res.view);
        setGlobalView(res.view.globalView);
      }
      if (okMsg) setNotice(okMsg);
      if (res.contentWorkspace) {
        onAppliedToProject?.();
      }
      return res;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setBusy(false);
    }
  };

  // R7-02：复用既有 inspirationMutateProject 通道执行严格只读分页查询，零改动全局状态与用户正在编辑的输入草稿
  const loadTrialAuditPage = async (tr: DigestTrialRecord, targetPageIndex: number) => {
    if (!projectId) return;
    const inlineTotal = tr.totalAuditFindingsCount ?? tr.toolFindings.length;
    const inlineWarns =
      tr.totalAuditWarnCount ?? tr.toolFindings.filter((f) => f.severity === 'warn').length;
    const overflowCount = tr.overflowAuditPageIds?.length ?? 0;
    const totalPages = 1 + overflowCount;

    if (targetPageIndex === 0) {
      setAuditPageStates((prev) => {
        const cur = prev[tr.id];
        return {
          ...prev,
          [tr.id]: {
            activePageIndex: 0,
            pages: { ...(cur?.pages ?? {}), 0: tr.toolFindings },
            totalFindingsCount: cur?.totalFindingsCount ?? inlineTotal,
            totalWarnCount: cur?.totalWarnCount ?? inlineWarns,
            totalPages: cur?.totalPages ?? totalPages,
            overflowPageCount: cur?.overflowPageCount ?? overflowCount,
            unretainedCount: cur?.unretainedCount ?? 0,
            loading: false,
            error: null,
          },
        };
      });
      return;
    }

    setAuditPageStates((prev) => {
      const cur = prev[tr.id];
      return {
        ...prev,
        [tr.id]: {
          activePageIndex: cur?.activePageIndex ?? 0,
          pages: cur?.pages ?? { 0: tr.toolFindings },
          totalFindingsCount: cur?.totalFindingsCount ?? inlineTotal,
          totalWarnCount: cur?.totalWarnCount ?? inlineWarns,
          totalPages: cur?.totalPages ?? totalPages,
          overflowPageCount: cur?.overflowPageCount ?? overflowCount,
          unretainedCount: cur?.unretainedCount ?? 0,
          loading: true,
          error: null,
        },
      };
    });

    try {
      const res = await studio().inspirationMutateProject(projectId, {
        action: 'read_trial_audit_findings',
        trialId: tr.id,
        auditPageIndex: targetPageIndex,
      });
      const pageRes = res.auditFindingsPage;
      if (!pageRes) {
        throw new Error('分页读取未返回有效检查记录。');
      }
      setAuditPageStates((prev) => {
        const cur = prev[tr.id];
        return {
          ...prev,
          [tr.id]: {
            activePageIndex: targetPageIndex,
            pages: { ...(cur?.pages ?? { 0: tr.toolFindings }), [targetPageIndex]: pageRes.findings },
            totalFindingsCount: pageRes.totalFindingsCount,
            totalWarnCount: pageRes.totalWarnCount,
            totalPages: pageRes.totalPages,
            overflowPageCount: pageRes.overflowPageCount,
            unretainedCount: pageRes.unretainedCount,
            loading: false,
            error: null,
          },
        };
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setAuditPageStates((prev) => {
        const cur = prev[tr.id];
        return {
          ...prev,
          [tr.id]: {
            activePageIndex: cur?.activePageIndex ?? 0,
            pages: cur?.pages ?? { 0: tr.toolFindings },
            totalFindingsCount: cur?.totalFindingsCount ?? inlineTotal,
            totalWarnCount: cur?.totalWarnCount ?? inlineWarns,
            totalPages: cur?.totalPages ?? totalPages,
            overflowPageCount: cur?.overflowPageCount ?? overflowCount,
            unretainedCount: cur?.unretainedCount ?? 0,
            loading: false,
            error: msg,
          },
        };
      });
    }
  };

  const lib = globalView?.library;
  const locks = projectView?.projectRecord.fieldLocks;
  const refShotCandidates = (lib?.candidates ?? []).filter((c) => Boolean(c.referenceAssetId));
  const leaderboard = projectView ? projectView.popularLeaderboard : globalView?.popularLeaderboard ?? [];

  const cropBoxFromPreset = (() => {
    if (cropPreset === 'top_half') return { xRatio: 0, yRatio: 0, widthRatio: 1, heightRatio: 0.5 };
    if (cropPreset === 'bottom_half') return { xRatio: 0, yRatio: 0.5, widthRatio: 1, heightRatio: 0.5 };
    if (cropPreset === 'center') return { xRatio: 0.15, yRatio: 0.15, widthRatio: 0.7, heightRatio: 0.7 };
    const x0 = Math.max(0, Math.min(0.99, Number.isFinite(Number(customCrop.xRatio)) ? Number(customCrop.xRatio) : 0));
    const y0 = Math.max(0, Math.min(0.99, Number.isFinite(Number(customCrop.yRatio)) ? Number(customCrop.yRatio) : 0));
    const wR = Math.max(
      0.01,
      Math.min(1 - x0, Number.isFinite(Number(customCrop.widthRatio)) ? Number(customCrop.widthRatio) : 0.5),
    );
    const hR = Math.max(
      0.01,
      Math.min(1 - y0, Number.isFinite(Number(customCrop.heightRatio)) ? Number(customCrop.heightRatio) : 0.5),
    );
    return { xRatio: x0, yRatio: y0, widthRatio: wR, heightRatio: hR };
  })();

  const renderCandidateCard = (cand: InspirationCandidate, mode: 'leaderboard' | 'bookmark' | 'pending') => {
    const previewImg = globalView?.referenceImagePreviews[cand.id];
    return (
      <div
        key={cand.id}
        className="box stack-tight"
        data-testid={`inspiration-card-${cand.id}`}
        style={{ background: 'var(--color-bg)' }}
      >
        <div className="row sb" style={{ flexWrap: 'wrap' }}>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <strong>{cand.title}</strong>
            {cand.stars !== null && (
              <span className="tag" data-testid={`inspiration-stars-${cand.id}`}>
                所属仓库星数 ★ {cand.stars}
              </span>
            )}
            <span className={cand.adaptStatus === 'ready_to_apply' ? 'tag ok' : 'tag'}>
              {adaptBadgeLabel(cand.adaptStatus)}
            </span>
            <span className="tag">许可：{cand.licenseAndCost.codeLicense}</span>
            <span
              className={
                cand.licenseAndCost.serviceCostStatus === 'free_local' ? 'tag ok' : 'tag warn'
              }
            >
              {serviceCostLabel(cand.licenseAndCost.serviceCostStatus)}
            </span>
            {cand.isPersonalBookmarkOnly && mode !== 'leaderboard' && (
              <span className="tag">个人收藏（不占榜单名额）</span>
            )}
          </div>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <button
              type="button"
              className="secondary"
              data-testid={`insp-bookmark-btn-${cand.id}`}
              disabled={busy}
              onClick={() =>
                void runGlobalAction(
                  {
                    action: 'toggle_bookmark',
                    candidateId: cand.id,
                    bookmarked: !cand.bookmarked,
                  },
                  cand.bookmarked ? '已移出收藏夹。' : '已存入个人灵感库（不影响热门榜名额）。',
                )
              }
            >
              {cand.bookmarked ? '已收藏' : '收藏'}
            </button>
            {projectId && cand.extractionBucket !== 'ambiguous' && (
              <>
                <button
                  type="button"
                  className="secondary"
                  data-testid={`insp-like-spacing-${cand.id}`}
                  disabled={busy}
                  onClick={() =>
                    void runProjectAction(
                      {
                        action: 'save_preference',
                        candidateId: cand.id,
                        dimension: 'spacing',
                        polarity: 'like',
                        userQuote: `喜欢 ${cand.title} 的留白节奏`,
                        scope: prefScope,
                      },
                      `已记录偏好：喜欢「${cand.title}」的留白（作用范围：${prefScope === 'this_project' ? '仅本项目' : prefScope === 'all_projects' ? '跨项目' : '仅本次'}）。`,
                    )
                  }
                >
                  只喜欢留白
                </button>
                <button
                  type="button"
                  className="secondary"
                  data-testid={`insp-exclude-palette-${cand.id}`}
                  disabled={busy}
                  onClick={() =>
                    void runProjectAction(
                      {
                        action: 'save_preference',
                        candidateId: cand.id,
                        dimension: 'palette',
                        polarity: 'exclude',
                        userQuote: `排除 ${cand.title} 的配色`,
                        scope: prefScope,
                      },
                      `已记录排除项：不使用「${cand.title}」的色调。`,
                    )
                  }
                >
                  不要它的色调
                </button>
                <button
                  type="button"
                  data-testid={`insp-trial-btn-${cand.id}`}
                  disabled={busy}
                  onClick={async () => {
                    if (cand.approvedToolAdapterId) {
                      const out = await runProjectAction(
                        { action: 'run_approved_tool_audit', candidateId: cand.id },
                        '已完成测试副本真机检查，请查看试排页的精确行号报告。',
                      );
                      if (out) setActiveTab('trials');
                    } else if (cand.referenceAssetId) {
                      setSelectedRefImageId(cand.id);
                      setActiveTab('trials');
                    } else {
                      const out = await runProjectAction(
                        {
                          action: 'run_principle_digest',
                          candidateId: cand.id,
                          targetScope: targetPart,
                        },
                        `已用你的真实内容完成「${cand.title}」试排，请在试排面板确认前后差异。`,
                      );
                      if (out) setActiveTab('trials');
                    }
                  }}
                >
                  用我的内容试排
                </button>
              </>
            )}
          </div>
        </div>

        {previewImg && (
          <img
            src={previewImg}
            alt={cand.title}
            style={{
              maxHeight: '130px',
              objectFit: 'contain',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--color-border)',
            }}
          />
        )}

        <p style={{ margin: '2px 0' }}>{cand.plainImprovementSummary}</p>
        <div className="muted">
          见效部位：{cand.targetSitePart} · 适合：{cand.suitableFor} · 注意：{cand.notSuitableFor}
        </div>
        <div className="muted">
          版本：<code>{cand.verifiedVersion}</code> · 商用/再分发：{cand.licenseAndCost.commercialRedistributionStatus} · 迁出成本：{cand.licenseAndCost.exitAndMigrationCostNote} · 可撤销：{cand.reversibleScopeNote}
        </div>

        {cand.quarantinedCommands.length > 0 && (
          <div
            className="box stack-tight"
            data-testid={`insp-quarantine-${cand.id}`}
            style={{ background: 'var(--color-warn-bg)', borderColor: 'var(--color-warn)' }}
          >
            <strong>安全隔离：已拦截外来命令指示（仅保留文字说明，绝不执行）</strong>
            {cand.quarantinedCommands.map((q, qi) => (
              <div key={qi} className="muted">
                <code>{q.snippet}</code> — {q.reason}
              </div>
            ))}
          </div>
        )}

        {cand.fetchStatus === 'restricted_needs_supplement' && (
          <div className="box stack-tight" style={{ background: 'var(--color-surface-subtle)' }}>
            <div className="row sb">
              <span className="tag warn">页面读取受限 · 可手动补正文</span>
              <button
                type="button"
                className="secondary"
                data-testid={`insp-open-supplement-${cand.id}`}
                onClick={() => {
                  setSupplementTargetId(cand.id);
                  setSupplementBodyText('');
                }}
              >
                补正文继续解析
              </button>
            </div>
            {supplementTargetId === cand.id && (
              <div className="stack-tight">
                <textarea
                  rows={3}
                  data-testid={`insp-supplement-textarea-${cand.id}`}
                  value={supplementBodyText}
                  placeholder="将你看到的文章关键段落或推荐列表粘贴到这里…"
                  onChange={(e) => setSupplementBodyText(e.target.value)}
                />
                <div className="row">
                  <button
                    type="button"
                    data-testid={`insp-submit-supplement-${cand.id}`}
                    disabled={busy || !supplementBodyText.trim()}
                    onClick={async () => {
                      const out = await runGlobalAction(
                        {
                          action: 'supplement_restricted_body',
                          candidateId: cand.id,
                          bodyText: supplementBodyText,
                        },
                        '已补充正文并完成候选提取与重复合并。',
                      );
                      if (out) {
                        setSupplementTargetId(null);
                        setSupplementBodyText('');
                      }
                    }}
                  >
                    确认补充并提取建议
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <dialog
      ref={dialogRef}
      data-testid="inspiration-drawer-dialog"
      onClose={onClose}
      style={{
        width: 'min(980px, 94vw)',
        maxHeight: '88vh',
        overflowY: 'auto',
        overscrollBehavior: 'contain',
        border: '1px solid var(--color-border-strong)',
        borderRadius: 'var(--radius-md)',
        padding: '18px',
        background: 'var(--color-bg)',
        color: 'var(--color-ink)',
      }}
    >
      <div className="stack-tight">
        <div className="row sb" style={{ flexWrap: 'wrap' }}>
          <div>
            <div className="row">
              <h2 style={{ margin: 0 }}>我的灵感库与审美试排</h2>
              <span className="tag">
                {projectId ? `当前项目作用部位：${targetPart}` : '无项目独立收藏模式'}
              </span>
              <span className={lib?.onlineDiscoveryMode === 'local_only' ? 'tag warn' : 'tag ok'}>
                {lib?.onlineDiscoveryMode === 'local_only' ? '仅本地库模式' : '允许按用途公开检索'}
              </span>
            </div>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              先把喜欢的网页、文章或截图收进来，用你自己的真实内容先试再选；热门榜保持星数原序，偏好默认只影响当前项目。
            </p>
          </div>
          <button
            type="button"
            className="secondary"
            data-testid="inspiration-drawer-close"
            onClick={onClose}
          >
            关闭灵感库
          </button>
        </div>

        {/* 顶部分类与模式控制条 */}
        <div
          className="box row sb"
          style={{ background: 'var(--color-surface-subtle)', flexWrap: 'wrap', gap: '8px' }}
        >
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <label className="row">
              <span>用途分类：</span>
              <select
                data-testid="insp-category-select"
                value={category}
                disabled={busy}
                onChange={(e) => setCategory(e.target.value as InspirationCategory)}
              >
                {CATEGORY_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="row">
              <span>榜单数量 Top-N：</span>
              <select
                data-testid="insp-topn-preset"
                value={['5', '10', '20'].includes(customTopNText) ? customTopNText : 'custom'}
                disabled={busy}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v !== 'custom') {
                    setCustomTopNText(v);
                    void runGlobalAction(
                      { action: 'update_settings', topN: Number(v) },
                      `已记住热门榜数量前 ${v} 名。`,
                    );
                  }
                }}
              >
                <option value="5">前 5 名</option>
                <option value="10">默认前 10 名</option>
                <option value="20">前 20 名</option>
                <option value="custom">自定义</option>
              </select>
              <input
                type="number"
                min={1}
                max={100}
                style={{ width: '64px' }}
                data-testid="insp-topn-custom-input"
                value={customTopNText}
                onChange={(e) => setCustomTopNText(e.target.value)}
                onBlur={() => {
                  const parsed = Number.parseInt(customTopNText, 10);
                  if (Number.isFinite(parsed) && parsed >= 1) {
                    void runGlobalAction({ action: 'update_settings', topN: parsed });
                  }
                }}
              />
            </label>

            <label className="row" style={{ cursor: 'pointer' }}>
              <input
                type="checkbox"
                data-testid="insp-usable-only-toggle"
                checked={Boolean(lib?.usableOnlyFilter)}
                disabled={busy}
                onChange={(e) =>
                  void runGlobalAction({
                    action: 'update_settings',
                    usableOnlyFilter: e.target.checked,
                  })
                }
              />
              <span>仅免费且许可已核实</span>
            </label>

            <label
              className="row"
              style={{ cursor: 'pointer' }}
              title="默认开启仅本地库模式（零网络请求）；取消勾选即单独授权灵感库向 GitHub 官方公开接口或你主动粘贴的公开 HTTPS 页面读取参考资料（不附带项目私有内容与浏览器 Cookie）"
            >
              <input
                type="checkbox"
                data-testid="insp-local-only-toggle"
                checked={lib?.onlineDiscoveryMode !== 'consented_online'}
                disabled={busy}
                onChange={(e) =>
                  void runGlobalAction(
                    {
                      action: 'update_settings',
                      onlineDiscoveryMode: e.target.checked ? 'local_only' : 'consented_online',
                    },
                    e.target.checked
                      ? '已切换回「仅本地库模式」，不再发起任何公开检索或网页读取请求。'
                      : '已开启灵感库公开检索授权：仅在你点击检索或导入公开 HTTPS 页面时向 GitHub 官方接口或该公开页面发起只读请求，不发送项目私有草稿或任何 Cookie。',
                  )
                }
              />
              <span>仅使用本地库（默认开启；取消勾选即授权公开检索与公开页只读提取）</span>
            </label>
          </div>

          <div className="row">
            <input
              type="text"
              style={{ width: '96px' }}
              placeholder="语言筛选"
              value={languageFilter}
              onChange={(e) => setLanguageFilter(e.target.value)}
            />
            <button
              type="button"
              data-testid="insp-discover-btn"
              disabled={busy}
              onClick={() =>
                void runGlobalAction({
                  action: 'discover_category',
                  topN: Number.parseInt(customTopNText, 10) || 10,
                  usableOnly: Boolean(lib?.usableOnlyFilter),
                  language: languageFilter,
                  forceRefresh: true,
                })
              }
            >
              {busy ? '检索中…' : '按用途检索热门资源'}
            </button>
          </div>
        </div>

        {/* 四个核心视图 + 试排沙盒标签页 */}
        <div
          role="tablist"
          aria-label="灵感库视图"
          className="row"
          style={{ borderBottom: '1px solid var(--color-border)', paddingBottom: '8px', flexWrap: 'wrap' }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'leaderboard'}
            className={activeTab === 'leaderboard' ? '' : 'secondary'}
            data-testid="insp-tab-leaderboard"
            onClick={() => setActiveTab('leaderboard')}
          >
            热门（{leaderboard.length}）
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'bookmarks'}
            className={activeTab === 'bookmarks' ? '' : 'secondary'}
            data-testid="insp-tab-bookmarks"
            onClick={() => setActiveTab('bookmarks')}
          >
            我的收藏与添加（{globalView?.myBookmarks.length ?? 0}）
          </button>
          {projectId && (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'recommended'}
              className={activeTab === 'recommended' ? '' : 'secondary'}
              data-testid="insp-tab-recommended"
              onClick={() => setActiveTab('recommended')}
            >
              为我推荐（{projectView?.personalizedRecommendations.length ?? 0}）
            </button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'pending'}
            className={activeTab === 'pending' ? '' : 'secondary'}
            data-testid="insp-tab-pending"
            onClick={() => setActiveTab('pending')}
          >
            待核实（{globalView?.pendingVerification.length ?? 0}）
          </button>
          {projectId && (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'trials'}
              className={activeTab === 'trials' ? '' : 'secondary'}
              data-testid="insp-tab-trials"
              onClick={() => setActiveTab('trials')}
            >
              试排与消化（{projectView?.projectRecord.trials.length ?? 0}）
            </button>
          )}
        </div>

        {error && (
          <p role="alert" className="error" data-testid="inspiration-error">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="notice" data-testid="inspiration-notice">
            {notice}
          </p>
        )}

        {/* 1. 热门榜视图 */}
        {activeTab === 'leaderboard' && (
          <div role="tabpanel" className="stack-tight" data-testid="insp-panel-leaderboard">
            {globalView?.latestQuerySnapshot && (
              <div
                className="box stack-tight"
                data-testid="insp-query-snapshot-banner"
                style={{ background: 'var(--color-surface-subtle)' }}
              >
                <div className="row sb" style={{ flexWrap: 'wrap' }}>
                  <strong>
                    检索状态：{globalView.latestQuerySnapshot.completeness}（来源：{globalView.latestQuerySnapshot.originKind}）
                  </strong>
                  <span className="muted">
                    用途关键词：「{globalView.latestQuerySnapshot.purposeKeywords}」 · 时间：{globalView.latestQuerySnapshot.fetchedAt}
                  </span>
                </div>
                <p className="muted" style={{ margin: 0 }}>
                  {globalView.latestQuerySnapshot.completenessPlainNote}
                </p>
              </div>
            )}

            <div className="stack-tight">
              <strong>内置已核准本地资源与公开仓库热门榜（按星数原序排列，不受个人偏好篡改）</strong>
              {leaderboard.length === 0 ? (
                <p className="muted">
                  当前分类尚未拉取公开仓库星数榜，可点击右上角「按用途检索热门资源」，或直接在下方使用本地内置已核准规范。
                </p>
              ) : (
                leaderboard.map((c) => renderCandidateCard(c, 'leaderboard'))
              )}

              {(lib?.candidates ?? [])
                .filter((c) => c.originKind === 'local_curated' && c.category === category)
                .map((c) => renderCandidateCard(c, 'leaderboard'))}
            </div>
          </div>
        )}

        {/* 2. 我的收藏与主动导入（支持粘贴文章正文、主进程剪贴板受控读取、上传参考截图） */}
        {activeTab === 'bookmarks' && (
          <div role="tabpanel" className="stack-tight" data-testid="insp-panel-bookmarks">
            <div className="box stack-tight" style={{ background: 'var(--color-surface-subtle)' }}>
              <strong>把文章正文、仓库说明或参考截图收进来（不止收藏，自动分栏提取设计建议）</strong>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <input
                  type="text"
                  style={{ flex: 1, minWidth: '220px' }}
                  data-testid="insp-import-title"
                  value={importTitle}
                  placeholder="给这份资料起个好记的名字（选填）"
                  onChange={(e) => setImportTitle(e.target.value)}
                />
                <button
                  type="button"
                  className="secondary"
                  data-testid="insp-import-clipboard-btn"
                  disabled={busy}
                  onClick={() =>
                    void runGlobalAction(
                      {
                        action: 'import_from_clipboard',
                        sourceTitle: importTitle,
                      },
                      '已完成主进程剪贴板公开页面受控读取与入库。',
                    )
                  }
                >
                  从系统剪贴板读取公开网页（主进程确认）
                </button>
              </div>
              <textarea
                rows={4}
                data-testid="insp-import-rawtext"
                value={importRawText}
                placeholder="粘贴推荐文章正文、多个仓库与子目录标识，或你自己的设计备注（附带的安装运行命令将被自动隔离不执行）…"
                onChange={(e) => setImportRawText(e.target.value)}
              />
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <button
                  type="button"
                  data-testid="insp-import-submit-btn"
                  disabled={busy || !importRawText.trim()}
                  onClick={async () => {
                    const out = await runGlobalAction(
                      {
                        action: 'import_material',
                        sourceTitle: importTitle,
                        rawText: importRawText.trim(),
                      },
                      '已完成资料解析与去重入库。',
                    );
                    if (out) {
                      setImportRawText('');
                    }
                  }}
                >
                  提取建议并存入灵感库
                </button>
                <button
                  type="button"
                  className="secondary"
                  data-testid="insp-pick-screenshot-btn"
                  disabled={busy}
                  onClick={() =>
                    void runGlobalAction(
                      {
                        action: 'pick_reference_screenshot',
                        sourceTitle: importTitle,
                        userNote: importRawText,
                      },
                      '已保存参考截图至个人灵感库（可在试排面板圈选上半部或局部提取留白/色调）。',
                    )
                  }
                >
                  上传本地参考截图
                </button>
              </div>

              {lastExtractionSummary && (
                <div className="row" data-testid="insp-extraction-columns-summary">
                  <span className="tag ok">文章明确推荐 {lastExtractionSummary.explicitCount} 条</span>
                  <span className="tag warn">同名待核实歧义项 {lastExtractionSummary.ambiguousCount} 条</span>
                  <span className="tag">主题延伸方向 {lastExtractionSummary.extendedCount} 条</span>
                </div>
              )}
            </div>

            <strong>已收藏的资源与截图（不占热门榜名额）</strong>
            {(globalView?.myBookmarks ?? []).length === 0 ? (
              <p className="muted">还没有收藏项，可在热门榜点「收藏」或在上方导入截图与文章。</p>
            ) : (
              globalView!.myBookmarks.map((c) => renderCandidateCard(c, 'bookmark'))
            )}
          </div>
        )}

        {/* 3. 为我推荐与偏好管理（APP-23 / APP-24） */}
        {activeTab === 'recommended' && projectId && projectView && (
          <div role="tabpanel" className="stack-tight" data-testid="insp-panel-recommended">
            <div className="box stack-tight" style={{ background: 'var(--color-surface-subtle)' }}>
              <div className="row sb" style={{ flexWrap: 'wrap' }}>
                <strong>审美偏好与跨项目「我的样式」管理</strong>
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  <label className="row">
                    <span>新偏好默认作用范围：</span>
                    <select
                      data-testid="insp-pref-scope-select"
                      value={prefScope}
                      onChange={(e) => setPrefScope(e.target.value as PreferenceScope)}
                    >
                      <option value="this_project">仅当前项目生效（默认隔离）</option>
                      <option value="this_time">仅本次试用</option>
                      <option value="all_projects">跨所有项目记住</option>
                    </select>
                  </label>
                  <label className="row" style={{ cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      data-testid="insp-pause-learning-toggle"
                      checked={Boolean(lib?.learningPaused)}
                      onChange={(e) =>
                        void runGlobalAction({
                          action: 'update_settings',
                          learningPaused: e.target.checked,
                        })
                      }
                    />
                    <span>暂停记录新偏好</span>
                  </label>
                  <button
                    type="button"
                    className="secondary"
                    data-testid="insp-reset-project-prefs-btn"
                    disabled={busy}
                    onClick={() =>
                      void runProjectAction(
                        { action: 'reset_preferences', alsoClearGlobal: false },
                        '已清空当前项目的审美偏好记录。',
                      )
                    }
                  >
                    清空本项目偏好
                  </button>
                </div>
              </div>

              {projectView.projectRecord.projectPreferences.length > 0 && (
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  {projectView.projectRecord.projectPreferences.map((p) => (
                    <span key={p.id} className="tag" data-testid={`project-pref-chip-${p.id}`}>
                      {p.polarity === 'like' ? '喜欢' : '排除'}：{p.userQuote}（{p.scope}）{' '}
                      <button
                        type="button"
                        className="secondary"
                        style={{ padding: '1px 6px', marginLeft: '4px' }}
                        onClick={() =>
                          void runProjectAction(
                            { action: 'delete_preference', preferenceId: p.id },
                            '已撤回该条偏好。',
                          )
                        }
                      >
                        撤回
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <div className="row" style={{ flexWrap: 'wrap' }}>
                <input
                  type="text"
                  data-testid="insp-save-style-name"
                  value={stylePresetName}
                  placeholder="将当前满意的排版存为「我的样式」（不含照片和价格）"
                  onChange={(e) => setStylePresetName(e.target.value)}
                />
                <button
                  type="button"
                  className="secondary"
                  data-testid="insp-save-style-btn"
                  disabled={busy || !stylePresetName.trim()}
                  onClick={async () => {
                    const out = await runProjectAction(
                      { action: 'promote_style_to_global', styleName: stylePresetName },
                      `已保存跨项目样式「${stylePresetName}」（已自动剥离本项目照片、站名与价格）。`,
                    );
                    if (out) setStylePresetName('');
                  }}
                >
                  保存为跨项目「我的样式」
                </button>
              </div>

              {(lib?.crossProjectStyles ?? []).length > 0 && (
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  <span className="muted">已存「我的样式」：</span>
                  {lib!.crossProjectStyles.map((st) => (
                    <div key={st.id} className="row">
                      <button
                        type="button"
                        className="secondary"
                        data-testid={`apply-cross-style-${st.id}`}
                        disabled={busy}
                        onClick={() =>
                          void runProjectAction(
                            { action: 'apply_cross_project_style', styleId: st.id },
                            `已套用「${st.name}」的版式规则。`,
                          )
                        }
                      >
                        套用「{st.name}」
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <strong>适合本项目的推荐（点击「为什么推荐给我」查看三分依据）</strong>
            {projectView.personalizedRecommendations.map((recItem) => (
              <div
                key={recItem.candidate.id}
                className="box stack-tight"
                data-testid={`recommended-card-${recItem.candidate.id}`}
              >
                <div className="row sb" style={{ flexWrap: 'wrap' }}>
                  <div className="row" style={{ flexWrap: 'wrap' }}>
                    <strong>{recItem.candidate.title}</strong>
                    {recItem.candidate.stars !== null && (
                      <span className="tag">仓库 ★ {recItem.candidate.stars}</span>
                    )}
                    <span className="tag ok">匹配分 {recItem.score}</span>
                  </div>
                  <div className="row">
                    <button
                      type="button"
                      className="secondary"
                      data-testid={`why-recommended-btn-${recItem.candidate.id}`}
                      onClick={() =>
                        setExpandedWhyId((cur) =>
                          cur === recItem.candidate.id ? null : recItem.candidate.id,
                        )
                      }
                    >
                      为什么推荐给我
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        const out = await runProjectAction({
                          action: 'run_principle_digest',
                          candidateId: recItem.candidate.id,
                          targetScope: targetPart,
                        });
                        if (out) setActiveTab('trials');
                      }}
                    >
                      试排对比
                    </button>
                  </div>
                </div>
                <p className="muted" style={{ margin: 0 }}>{recItem.candidate.plainImprovementSummary}</p>
                {expandedWhyId === recItem.candidate.id && (
                  <div
                    className="box stack-tight"
                    data-testid={`why-recommended-detail-${recItem.candidate.id}`}
                    style={{ background: 'var(--color-surface-subtle)' }}
                  >
                    <div><strong>① 本人明确选择：</strong>{recItem.explanation.userChoiceBasis}</div>
                    <div><strong>② 系统任务推断：</strong>{recItem.explanation.systemInferenceBasis}</div>
                    <div><strong>③ 实测可读与授权核验：</strong>{recItem.explanation.measuredCheckBasis}</div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* 4. 待核实与补正文视图 */}
        {activeTab === 'pending' && (
          <div role="tabpanel" className="stack-tight" data-testid="insp-panel-pending">
            <p className="muted" style={{ margin: 0 }}>
              这里集中展示「文章提及但缺少确定链接的同名歧义项」「访问受限需手动补正文的页面」以及「许可证待核实的条目」；核实前不会直接混入可用清单。
            </p>
            {(globalView?.pendingVerification ?? []).length === 0 ? (
              <p className="muted">当前没有待核实或受限线索。</p>
            ) : (
              globalView!.pendingVerification.map((c) => renderCandidateCard(c, 'pending'))
            )}
          </div>
        )}

        {/* 5. 试排沙盒与三条消化链路（APP-19 / APP-20 / APP-21 / APP-22 / A2.1e） */}
        {activeTab === 'trials' && projectId && projectView && (
          <div role="tabpanel" className="stack-tight" data-testid="insp-panel-trials">
            {/* 字段锁定栏 */}
            <div
              className="box row sb"
              data-testid="insp-field-locks-bar"
              style={{ background: 'var(--color-surface-subtle)', flexWrap: 'wrap' }}
            >
              <strong>试排保护锁（勾选项在任何灵感试排与混搭中禁止被改动）：</strong>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                {(
                  [
                    ['lockTitle', '锁定站点标题', locks?.lockTitle ?? true],
                    ['lockBody', '锁定正文与价格', locks?.lockBody ?? true],
                    ['lockPhotos', '锁定本人照片与顺序', locks?.lockPhotos ?? true],
                    ['lockPalette', '锁定当前用色', locks?.lockPalette ?? false],
                  ] as const
                ).map(([key, label, checked]) => (
                  <label key={key} className="row" style={{ cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      data-testid={`insp-lock-${key}`}
                      checked={checked}
                      disabled={busy}
                      onChange={(e) =>
                        void runProjectAction({
                          action: 'set_field_locks',
                          [key]: e.target.checked,
                        })
                      }
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* 三条消化链路 + 只改一点 + 局部混搭 */}
            <div style={{ display: 'grid', gap: '10px', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' }}>
              {/* 消化链路 1 */}
              <div className="box stack-tight">
                <strong>链路 ①：设计原则转受限版式调整</strong>
                <input
                  type="text"
                  data-testid="insp-principle-input"
                  value={principleInput}
                  placeholder="例如：增加呼吸留白，减少争抢的主按钮"
                  onChange={(e) => setPrincipleInput(e.target.value)}
                />
                <button
                  type="button"
                  data-testid="insp-run-principle-btn"
                  disabled={busy || !principleInput.trim()}
                  onClick={() =>
                    void runProjectAction(
                      {
                        action: 'run_principle_digest',
                        principleText: principleInput,
                        targetScope: targetPart,
                      },
                      '已根据你的原则生成本人内容试排预览。',
                    )
                  }
                >
                  生成原则试排预览
                </button>
              </div>

              {/* 消化链路 2 */}
              <div className="box stack-tight">
                <strong>链路 ②：参考截图圈选局部单维度试排</strong>
                <select
                  data-testid="insp-refimage-select"
                  value={selectedRefImageId}
                  onChange={(e) => setSelectedRefImageId(e.target.value)}
                >
                  <option value="">选择已上传的参考截图…</option>
                  {refShotCandidates.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  <select
                    data-testid="insp-crop-preset"
                    value={cropPreset}
                    onChange={(e) =>
                      setCropPreset(e.target.value as 'top_half' | 'bottom_half' | 'center' | 'custom')
                    }
                  >
                    <option value="top_half">只圈选上半部分</option>
                    <option value="bottom_half">只圈选下半部分</option>
                    <option value="center">只圈选中心主体区</option>
                    <option value="custom">自由指定任意矩形比例（0..1）</option>
                  </select>
                  <select
                    data-testid="insp-crop-dimension"
                    value={cropDimension}
                    onChange={(e) => setCropDimension(e.target.value as 'spacing' | 'palette')}
                  >
                    <option value="spacing">只借鉴留白与构图</option>
                    <option value="palette">只借鉴局部配色</option>
                  </select>
                </div>
                {cropPreset === 'custom' && (
                  <div className="stack-tight">
                    {selectedRefImageId && globalView?.referenceImagePreviews[selectedRefImageId] && (
                      <div
                        data-testid="insp-crop-drag-canvas"
                        style={{
                          position: 'relative',
                          display: 'inline-block',
                          maxWidth: '280px',
                          cursor: 'crosshair',
                          userSelect: 'none',
                          border: '1px solid var(--color-border)',
                        }}
                        onMouseDown={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          if (rect.width <= 0 || rect.height <= 0) return;
                          const rx = Math.max(0, Math.min(0.99, Number(((e.clientX - rect.left) / rect.width).toFixed(2))));
                          const ry = Math.max(0, Math.min(0.99, Number(((e.clientY - rect.top) / rect.height).toFixed(2))));
                          setCropDragOrigin({ x: rx, y: ry });
                          setCustomCrop({ xRatio: rx, yRatio: ry, widthRatio: 0.01, heightRatio: 0.01 });
                        }}
                        onMouseMove={(e) => {
                          if (!cropDragOrigin) return;
                          const rect = e.currentTarget.getBoundingClientRect();
                          if (rect.width <= 0 || rect.height <= 0) return;
                          const curX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                          const curY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
                          const x0 = Math.min(0.99, Number(Math.min(cropDragOrigin.x, curX).toFixed(2)));
                          const y0 = Math.min(0.99, Number(Math.min(cropDragOrigin.y, curY).toFixed(2)));
                          const w0 = Math.max(0.01, Math.min(1 - x0, Number(Math.abs(curX - cropDragOrigin.x).toFixed(2))));
                          const h0 = Math.max(0.01, Math.min(1 - y0, Number(Math.abs(curY - cropDragOrigin.y).toFixed(2))));
                          setCustomCrop({ xRatio: x0, yRatio: y0, widthRatio: w0, heightRatio: h0 });
                        }}
                        onMouseUp={() => setCropDragOrigin(null)}
                        onMouseLeave={() => setCropDragOrigin(null)}
                      >
                        <img
                          src={globalView.referenceImagePreviews[selectedRefImageId]}
                          alt="自由拖拽圈选参考截图区域"
                          style={{ display: 'block', width: '100%', height: 'auto' }}
                          draggable={false}
                        />
                        <div
                          aria-hidden="true"
                          style={{
                            position: 'absolute',
                            left: `${cropBoxFromPreset.xRatio * 100}%`,
                            top: `${cropBoxFromPreset.yRatio * 100}%`,
                            width: `${cropBoxFromPreset.widthRatio * 100}%`,
                            height: `${cropBoxFromPreset.heightRatio * 100}%`,
                            border: '2px solid var(--color-accent, #2f5c49)',
                            background: 'rgba(47, 92, 73, 0.18)',
                            pointerEvents: 'none',
                          }}
                        />
                      </div>
                    )}
                    <div className="row" style={{ flexWrap: 'wrap' }} data-testid="insp-custom-crop-inputs">
                      {(
                        [
                          ['xRatio', '起点 X'],
                          ['yRatio', '起点 Y'],
                          ['widthRatio', '宽度 W'],
                          ['heightRatio', '高度 H'],
                        ] as const
                      ).map(([field, labelText]) => (
                        <label key={field} className="row" style={{ fontSize: '12px' }}>
                          <span>{labelText}</span>
                          <input
                            type="number"
                            min={field.startsWith('x') || field.startsWith('y') ? 0 : 0.01}
                            max={field.startsWith('x') || field.startsWith('y') ? 0.99 : 1}
                            step={0.01}
                            style={{ width: '72px' }}
                            data-testid={`insp-crop-${field}`}
                            value={customCrop[field]}
                            onChange={(e) => {
                              const num = Number(e.target.value);
                              setCustomCrop((prev) => ({
                                ...prev,
                                [field]: Number.isFinite(num) ? num : prev[field],
                              }));
                            }}
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                )}
                <button
                  type="button"
                  data-testid="insp-run-image-digest-btn"
                  disabled={busy || !selectedRefImageId}
                  onClick={() =>
                    void runProjectAction(
                      {
                        action: 'run_image_region_digest',
                        candidateId: selectedRefImageId,
                        cropBox: cropBoxFromPreset,
                        selectedDimension: cropDimension,
                      },
                      '已从参考图圈选区域提取指定维度并完成试排。',
                    )
                  }
                >
                  提取圈选局部并试排
                </button>
              </div>

              {/* 消化链路 3 & 只改一点 */}
              <div className="box stack-tight">
                <strong>链路 ③：受控工具体检 & 只改一点</strong>
                <button
                  type="button"
                  className="secondary"
                  data-testid="insp-run-tool-audit-btn"
                  disabled={busy}
                  onClick={() =>
                    void runProjectAction(
                      { action: 'run_approved_tool_audit' },
                      '已在站点测试副本实跑 320px 窄屏与对比度检查，返回具体文件与行号。',
                    )
                  }
                >
                  运行小屏溢出与可读性检查工具
                </button>
                <button
                  type="button"
                  className="secondary"
                  data-testid="insp-just-change-one-btn"
                  disabled={busy}
                  onClick={() =>
                    void runProjectAction(
                      { action: 'generate_just_change_one' },
                      '已生成只改留白、只改字阶、只改图幅的三个单变量对照小样。',
                    )
                  }
                >
                  觉得不对劲？生成「只改一点」三小样
                </button>
              </div>
            </div>

            {/* 局部混搭组合器 */}
            <div className="box stack-tight" style={{ background: 'var(--color-surface-subtle)' }}>
              <strong>局部混搭组合（例如：留白用第一版 + 列表结构用另一版，严格保护已锁定文案和用色）</strong>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <select
                  data-testid="insp-mix-spacing-select"
                  value={mixSpacingId}
                  onChange={(e) => setMixSpacingId(e.target.value)}
                >
                  <option value="">留白参考来源（默认保持现状）</option>
                  {(lib?.candidates ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
                <select
                  data-testid="insp-mix-palette-select"
                  value={mixPaletteId}
                  onChange={(e) => setMixPaletteId(e.target.value)}
                >
                  <option value="">色调参考来源（默认保持现状）</option>
                  {(lib?.candidates ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
                <select
                  data-testid="insp-mix-layout-select"
                  value={mixLayout}
                  onChange={(e) => setMixLayout(e.target.value as 'content_first' | 'action_first')}
                >
                  <option value="content_first">结构：先看内容列表</option>
                  <option value="action_first">结构：先看主行动与价目</option>
                </select>
                <button
                  type="button"
                  data-testid="insp-run-mix-btn"
                  disabled={busy}
                  onClick={() =>
                    void runProjectAction(
                      {
                        action: 'run_mix_and_match',
                        spacingCandidateId: mixSpacingId || null,
                        paletteCandidateId: mixPaletteId || null,
                        layoutVariantOverride: mixLayout,
                      },
                      '已完成局部混搭与手机端可读性检查。',
                    )
                  }
                >
                  生成混搭对照试样
                </button>
              </div>
            </div>

            {/* APP-50：真实云端模型消化新设计资料与反驳重排（与本地规则试排独立标识与记录） */}
            <div
              className="box stack-tight"
              data-testid="insp-model-digest-box"
              style={{ background: 'var(--color-surface-subtle)' }}
            >
              <div className="row sb" style={{ flexWrap: 'wrap' }}>
                <strong>云端模型消化新设计资料 & 反驳重排（与本地规则推荐独立标识）</strong>
                <span className="tag">来源标识：云端模型实测</span>
              </div>
              <p className="muted" style={{ margin: 0 }}>
                粘贴一段从未预设过的设计笔记或排版评论，由已连接的云端模型转化为受限版式建议；若你不喜欢某条模型建议，可直接在试排卡上输入反驳理由让模型重新调整。
              </p>
              <textarea
                rows={3}
                aria-label="新设计资料原文"
                data-testid="insp-model-material-input"
                value={modelMaterialInput}
                disabled={busy}
                placeholder="粘贴任意新设计资料或排版观察（例如：手艺人小站应像器物展签，标题不抢戏，首屏先把代表作和修补说明摆在视线中央…）"
                onChange={(e) => setModelMaterialInput(e.target.value)}
              />
              <div className="row">
                <button
                  type="button"
                  data-testid="insp-run-model-digest-btn"
                  disabled={busy || !modelMaterialInput.trim()}
                  onClick={() =>
                    void runProjectAction(
                      {
                        action: 'run_model_design_digest',
                        designMaterialText: modelMaterialInput,
                        targetScope: targetPart,
                      },
                      '已由云端模型消化该设计资料并生成可应用试排建议（独立标记为「云端模型实测」）。',
                    )
                  }
                >
                  请云端模型转化设计建议
                </button>
              </div>
            </div>

            {/* M01 / APP-26：已固定灵感版本清单与纯 GUI 受控试升级 */}
            {projectView.projectRecord.pinnedResources.length > 0 && (
              <div
                className="box stack-tight"
                data-testid="insp-pinned-resources-panel"
                style={{ background: 'var(--color-surface-subtle)' }}
              >
                <strong>本项目已固定版本的灵感资源（不自动改写样式；点击检查更新后生成新旧对比试排预览，失败保留旧版）</strong>
                {projectView.projectRecord.pinnedResources.map((pin) => (
                  <div
                    key={pin.candidateId}
                    className="row sb"
                    style={{ flexWrap: 'wrap' }}
                    data-testid={`pinned-resource-row-${pin.candidateId}`}
                  >
                    <div className="row" style={{ flexWrap: 'wrap' }}>
                      <code>{pin.candidateId}</code>
                      <span className="tag ok">固定版本 {pin.pinnedVersion}</span>
                      <span className="tag">许可 {pin.pinnedCodeLicense}</span>
                      {pin.lastUpgradeStatus === 'rolled_back_on_failure' && (
                        <span className="tag warn">上次试升级已安全回退</span>
                      )}
                      {pin.lastUpgradeStatus === 'succeeded' && (
                        <span className="tag ok">已升级至新版本</span>
                      )}
                      {pin.lastUpgradeStatus === 'no_update_available' && (
                        <span className="tag">当前无新版本</span>
                      )}
                      {pin.lastUpgradeStatus === 'rechecked_unchanged' && (
                        <span className="tag">已重新核验（版本未变）</span>
                      )}
                      {pin.lastUpgradeStatus === 'unverified_version' && (
                        <span className="tag warn">无可信版本标识（未升级）</span>
                      )}
                      {pin.lastUpgradeStatus === 'update_detected_pending' && (
                        <span className="tag warn">
                          发现新版本 {pin.lastUpgradeAttemptVersion ?? ''} 待试排
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      className="secondary"
                      data-testid={`insp-trial-upgrade-btn-${pin.candidateId}`}
                      disabled={busy}
                      onClick={async () => {
                        const res = await runProjectAction({
                          action: 'trial_upgrade_pinned_resource',
                          candidateId: pin.candidateId,
                        });
                        const status = res?.upgradeOutcome?.checkStatus;
                        if (status === 'no_update_available') {
                          setNotice(`「${pin.candidateId}」当前无可用新版本，继续保持固定版本 ${pin.pinnedVersion}。`);
                        } else if (status === 'rechecked_unchanged') {
                          setNotice(`「${pin.candidateId}」已重新核验通过，固定版本 ${pin.pinnedVersion} 保持不变。`);
                        } else if (status === 'unverified_version') {
                          setNotice(`「${pin.candidateId}」尚未获得主进程可信不可变版本号，已拒绝升级并继续保持当前版本 ${pin.pinnedVersion}。`);
                        } else if (status === 'update_detected_pending') {
                          setNotice(
                            `「${pin.candidateId}」已发现新版本并生成新旧比较试排预览（尚未自动覆盖当前站点样式；请在下方试排卡点击「确认应用到本项目」生效，或保持当前版本 ${pin.pinnedVersion}）。`,
                          );
                        } else if (status === 'succeeded') {
                          setNotice(`「${pin.candidateId}」已主动确认切换至新版本。`);
                        } else if (status === 'rolled_back_on_failure') {
                          setNotice(`「${pin.candidateId}」新版本不满足兼容或许可可读性要求，已拒绝升级并保留原版本 ${pin.pinnedVersion}。`);
                        }
                      }}
                    >
                      检查更新并生成试排对比
                    </button>
                    {pin.lastUpgradeFailureReason && (
                      <p className="muted" style={{ margin: 0, width: '100%' }}>
                        {pin.lastUpgradeFailureReason}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* 试排结果列表：前后差异、代价说明、工具行号结果、确认应用、撤销、保留意外收获 */}
            {[...projectView.projectRecord.trials]
              .slice(-8)
              .reverse()
              .map((tr: DigestTrialRecord) => (
                <div
                  key={tr.id}
                  className="box stack-tight"
                  data-testid={`trial-card-${tr.id}`}
                >
                  <div className="row sb" style={{ flexWrap: 'wrap' }}>
                    <div className="row" style={{ flexWrap: 'wrap' }}>
                      <strong>{tr.summaryTitle}</strong>
                      <span
                        className={tr.recommendationOrigin === 'real_model' ? 'tag ok' : 'tag'}
                        data-testid={`trial-origin-badge-${tr.id}`}
                      >
                        {tr.recommendationOrigin === 'real_model'
                          ? `云端模型实测${tr.modelLabel ? ` · ${tr.modelLabel}` : ''}`
                          : '本地确定性规则'}
                      </span>
                      <span className="tag">对比度 {tr.contrastRatioMeasured}:1</span>
                      <span
                        className={
                          tr.status === 'applied'
                            ? 'tag ok'
                            : tr.status === 'blocked_regression'
                              ? 'tag warn'
                              : 'tag'
                        }
                      >
                        {tr.status === 'preview_ready'
                          ? '试排就绪（待确认）'
                          : tr.status === 'applied'
                            ? '已应用到本项目'
                            : tr.status === 'undone'
                              ? '已一键撤销还原'
                              : '锁定/小屏保护已拦截'}
                      </span>
                    </div>
                    <div className="row" style={{ flexWrap: 'wrap' }}>
                      {tr.status === 'preview_ready' && tr.pipelineKind !== 'approved_tool_check' && (
                        <button
                          type="button"
                          data-testid={`trial-apply-btn-${tr.id}`}
                          disabled={busy}
                          onClick={() =>
                            void runProjectAction(
                              { action: 'apply_trial', trialId: tr.id },
                              '已将试排方案应用到本项目（版本已固定，随时可点击撤销还原）。',
                            )
                          }
                        >
                          确认应用到本项目
                        </button>
                      )}
                      {tr.status === 'applied' && (
                        <button
                          type="button"
                          className="secondary"
                          data-testid={`trial-undo-btn-${tr.id}`}
                          disabled={busy}
                          onClick={() =>
                            void runProjectAction(
                              { action: 'undo_trial', trialId: tr.id },
                              '已撤销该次设计应用并恢复至应用前原版参数。',
                            )
                          }
                        >
                          一键撤销还原原版
                        </button>
                      )}
                      {tr.pipelineKind !== 'approved_tool_check' && (
                        <button
                          type="button"
                          className="secondary"
                          data-testid={`trial-save-spark-${tr.id}`}
                          disabled={busy}
                          onClick={() =>
                            void runProjectAction(
                              {
                                action: 'save_serendipity_fragment',
                                trialId: tr.id,
                                dimension: tr.selectedDimension ?? ('spacing' as AestheticDimension),
                              },
                              '已将该方案中的局部好点子存入「上回没采用的意外收获」。',
                            )
                          }
                        >
                          保留这一处意外收获
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="muted">{tr.preservedFactsNote}</div>
                  {tr.userRebuttalQuote && (
                    <div className="muted" data-testid={`trial-rebuttal-note-${tr.id}`}>
                      回应你的反驳：「{tr.userRebuttalQuote}」
                      {tr.rebuttalOfTrialId ? `（基于上一版 ${tr.rebuttalOfTrialId} 重排）` : ''}
                    </div>
                  )}
                  <div><strong>变化：</strong>{tr.changedFactsNote}</div>
                  <div className="muted"><strong>取舍与代价：</strong>{tr.tradeoffCostNote}</div>
                  {tr.regressionBlockReason && (
                    <p className="error" style={{ margin: 0 }}>{tr.regressionBlockReason}</p>
                  )}

                  {tr.recommendationOrigin === 'real_model' && (
                    <div className="row" style={{ flexWrap: 'wrap' }} data-testid={`trial-rebuttal-row-${tr.id}`}>
                      <input
                        type="text"
                        aria-label="对模型设计建议提出反驳"
                        data-testid={`trial-rebuttal-input-${tr.id}`}
                        style={{ flex: '1 1 260px' }}
                        value={rebuttalTexts[tr.id] ?? ''}
                        disabled={busy}
                        placeholder="不认同这个方向？输入反驳（如：太像促销海报，不要高对比标题，改成安静舒展留白）"
                        onChange={(e) => {
                          const val = e.target.value;
                          setRebuttalTexts((prev) => ({ ...prev, [tr.id]: val }));
                        }}
                      />
                      <button
                        type="button"
                        className="secondary"
                        data-testid={`trial-rebuttal-btn-${tr.id}`}
                        disabled={busy || !(rebuttalTexts[tr.id] ?? '').trim()}
                        onClick={() =>
                          void runProjectAction(
                            {
                              action: 'run_model_design_digest',
                              rebuttalOfTrialId: tr.id,
                              userRebuttal: rebuttalTexts[tr.id] ?? '',
                              targetScope: tr.targetScope,
                            },
                            '云端模型已理解你的反驳意见并生成重排方案（同时已记入本项目排除偏好）。',
                          )
                        }
                      >
                        反驳并让模型重排
                      </button>
                    </div>
                  )}

                  {tr.toolFindings.length > 0 && (() => {
                    const pageState = auditPageStates[tr.id];
                    const totalFindingsCount =
                      pageState?.totalFindingsCount ?? tr.totalAuditFindingsCount ?? tr.toolFindings.length;
                    const totalWarnCount =
                      pageState?.totalWarnCount ??
                      tr.totalAuditWarnCount ??
                      tr.toolFindings.filter((f) => f.severity === 'warn').length;
                    const overflowPageCount =
                      pageState?.overflowPageCount ?? tr.overflowAuditPageIds?.length ?? 0;
                    const totalPages = pageState?.totalPages ?? 1 + overflowPageCount;
                    const activePageIndex = pageState?.activePageIndex ?? 0;
                    const activePageFindings =
                      activePageIndex === 0
                        ? tr.toolFindings
                        : pageState?.pages[activePageIndex] ?? [];
                    const maxArchivableCount = 2000 * (1 + 250);
                    const archivedOverflowFindingsCount = Math.max(
                      0,
                      Math.min(totalFindingsCount, maxArchivableCount) - tr.toolFindings.length,
                    );
                    const unretainedCount =
                      pageState?.unretainedCount ?? Math.max(0, totalFindingsCount - maxArchivableCount);
                    const topActionableWarns = tr.toolFindings
                      .filter((f) => f.severity === 'warn')
                      .slice(0, 3);
                    const affectedFiles = Array.from(
                      new Set(tr.toolFindings.map((f) => f.file)),
                    ).join('、');
                    const scopeLabelMap: Record<DigestTrialRecord['targetScope'], string> = {
                      whole_site: '整站页面与样式',
                      hero: '首屏与主标题',
                      content_list: '内容列表区',
                      pricing: '服务价目区',
                      hotspot_showcase: '图集热点区',
                    };
                    return (
                      <div
                        className="box stack-tight"
                        data-testid={`trial-tool-findings-${tr.id}`}
                        style={{ background: 'var(--color-surface-subtle)' }}
                      >
                        <div className="stack-tight" data-testid={`trial-audit-summary-${tr.id}`}>
                          <strong>
                            受控工具检查摘要（{tr.mobileCheckPassed ? '检查通过' : `发现 ${totalWarnCount} 项需关注问题`}）
                          </strong>
                          <div className="muted" data-testid={`trial-audit-counts-${tr.id}`}>
                            全部记录：{totalFindingsCount} 条 ｜ 当前页展示：{activePageFindings.length} 条（内联摘要 {tr.toolFindings.length} 条） ｜ 归档分页：{overflowPageCount} 页（共 {archivedOverflowFindingsCount} 条{unretainedCount > 0 ? `，另有 ${unretainedCount} 条超限未保留` : ''}）
                          </div>
                          <div className="muted">
                            影响范围：{scopeLabelMap[tr.targetScope]}（{overflowPageCount > 0 ? '内联摘要涉及 ' : '涉及 '}{affectedFiles}）
                          </div>
                          {topActionableWarns.length > 0 ? (
                            <ul style={{ margin: '4px 0', paddingLeft: '18px' }}>
                              {topActionableWarns.map((f, fi) => (
                                <li key={`sum-${fi}`}>
                                  <strong>定位：</strong>
                                  <code>{f.file}:{f.line}</code> · <code>{f.selector}</code> — {f.plainExplanation} <strong>修复建议：</strong>{f.plainFix}
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <div className="muted">
                              定位与结果：<code>{tr.toolFindings[0]?.file}:{tr.toolFindings[0]?.line}</code> — {tr.toolFindings[0]?.plainExplanation}
                            </div>
                          )}
                        </div>

                        <details data-testid={`trial-audit-details-${tr.id}`}>
                          <summary style={{ cursor: 'pointer' }}>
                            展开完整技术检查记录与只读分页明细（全部 {totalFindingsCount} 条 · 当前第 {activePageIndex + 1}/{totalPages} 页展示 {activePageFindings.length} 条{overflowPageCount > 0 ? ` · 含 ${overflowPageCount} 个归档分页` : ''}）
                          </summary>
                          <div className="stack-tight" style={{ marginTop: '8px' }}>
                            {totalPages > 1 && (
                              <div
                                className="row"
                                style={{ flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}
                                data-testid={`trial-audit-pagination-${tr.id}`}
                              >
                                <button
                                  type="button"
                                  className="secondary"
                                  data-testid={`trial-audit-prev-${tr.id}`}
                                  disabled={Boolean(pageState?.loading) || activePageIndex <= 0}
                                  onClick={() => void loadTrialAuditPage(tr, activePageIndex - 1)}
                                >
                                  上一页
                                </button>
                                <span className="muted" data-testid={`trial-audit-page-indicator-${tr.id}`}>
                                  第 {activePageIndex + 1} / {totalPages} 页（当前展示 {activePageFindings.length} 条 / 全部 {totalFindingsCount} 条 / 归档分页 {overflowPageCount} 页）
                                </span>
                                <button
                                  type="button"
                                  className="secondary"
                                  data-testid={`trial-audit-next-${tr.id}`}
                                  disabled={
                                    Boolean(pageState?.loading) || activePageIndex >= totalPages - 1
                                  }
                                  onClick={() => void loadTrialAuditPage(tr, activePageIndex + 1)}
                                >
                                  下一页
                                </button>
                                {Array.from({ length: Math.min(totalPages, 5) }, (_, pIdx) => (
                                  <button
                                    key={pIdx}
                                    type="button"
                                    className={activePageIndex === pIdx ? 'primary' : 'secondary'}
                                    data-testid={`trial-audit-page-btn-${tr.id}-${pIdx}`}
                                    disabled={Boolean(pageState?.loading)}
                                    onClick={() => void loadTrialAuditPage(tr, pIdx)}
                                  >
                                    {pIdx === 0
                                      ? `第 1 页（内联 ${tr.toolFindings.length} 条）`
                                      : `第 ${pIdx + 1} 页（归档分页 ${pIdx}）`}
                                  </button>
                                ))}
                              </div>
                            )}

                            {pageState?.loading && (
                              <div className="muted">正在只读加载该分页完整检查记录…</div>
                            )}
                            {pageState?.error && (
                              <p
                                className="error"
                                data-testid={`trial-audit-error-${tr.id}`}
                                style={{ margin: 0 }}
                              >
                                {pageState.error}
                              </p>
                            )}

                            <ul
                              style={{ margin: '4px 0', paddingLeft: '18px' }}
                              data-testid={`trial-audit-page-list-${tr.id}`}
                            >
                              {activePageFindings.slice(0, 50).map((f, fi) => (
                                <li key={`p${activePageIndex}-${fi}`}>
                                  <code>{f.file}:{f.line}</code> · <code>{f.selector}</code> — 实测值：{f.measuredValue}。{f.plainExplanation} 建议：{f.plainFix}
                                </li>
                              ))}
                            </ul>

                            {activePageFindings.length > 50 && (
                              <details data-testid={`trial-audit-page-more-${tr.id}`}>
                                <summary style={{ cursor: 'pointer' }}>
                                  展开本页剩余 {activePageFindings.length - 50} 条技术明细
                                </summary>
                                <ul style={{ margin: '4px 0', paddingLeft: '18px' }}>
                                  {activePageFindings.slice(50).map((f, fi) => (
                                    <li key={`p${activePageIndex}-more-${fi}`}>
                                      <code>{f.file}:{f.line}</code> · <code>{f.selector}</code> — 实测值：{f.measuredValue}。{f.plainExplanation} 建议：{f.plainFix}
                                    </li>
                                  ))}
                                </ul>
                              </details>
                            )}
                          </div>
                        </details>
                      </div>
                    );
                  })()}
                </div>
              ))}
          </div>
        )}
      </div>
    </dialog>
  );
}
