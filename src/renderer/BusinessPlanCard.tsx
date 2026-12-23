import { useEffect, useRef, useState } from 'react';
import type {
  BusinessPlanCard as BusinessPlanCardModel,
  FreezeRequirementResult,
  RequirementAssumption,
  RequirementDraft,
  RequirementOpenQuestion,
} from './api.js';

export interface BusinessPlanCardProps {
  draft: RequirementDraft;
  card: BusinessPlanCardModel;
  frozenResult?: FreezeRequirementResult | null;
  busy?: boolean;
  freezing?: boolean;
  error?: string | null;
  notice?: string | null;
  onUpdateStep6: (patch: {
    openQuestions?: RequirementOpenQuestion[];
    assumptions?: RequirementAssumption[];
  }) => Promise<void> | void;
  onFreeze: () => Promise<void> | void;
  onReopenForRevision: (reason: string) => Promise<void> | void;
  onOpenDemoStudio?: () => void;
}

export interface SafeFreezeContext {
  canFreeze: boolean;
  isFrozen: boolean;
  busy: boolean;
  freezing: boolean;
  freezingRef: { current: boolean };
  mountedRef: { current: boolean };
  onFreeze: () => Promise<void> | void;
}

/**
 * 同步防连点与状态门禁封装（供组件与单测共用）：
 * 仅在未冻结、canFreeze === true 且无在途保存/冻结请求时触发冻结。
 */
export async function runSafeFreezeAction(ctx: SafeFreezeContext): Promise<boolean> {
  if (!ctx.canFreeze || ctx.isFrozen || ctx.busy || ctx.freezing || ctx.freezingRef.current) {
    return false;
  }
  ctx.freezingRef.current = true;
  try {
    await ctx.onFreeze();
    return true;
  } finally {
    ctx.freezingRef.current = false;
  }
}

const DOMAIN_PLAN_LABELS: Record<BusinessPlanCardModel['deploySummary']['customDomainPlan'], string> = {
  have_domain: '已有独立域名，计划绑定',
  buy_later: '先用免费子域名验证，后续再购独立域名',
  subdomain_only: '仅使用托管平台免费子域名',
};

/**
 * 业务方案卡与规格冻结交互（AISS-N2B 模块 2）：
 * 面向零代码新手用大白话展示页面、必做功能、排除项、风险边界、通用验收清单、
 * 可编辑待确认问题与关键假设，并在阻断项清零后解锁冻结及支持显式修订模式。
 */
export function BusinessPlanCard({
  draft,
  card,
  frozenResult = null,
  busy = false,
  freezing = false,
  error = null,
  notice = null,
  onUpdateStep6,
  onFreeze,
  onReopenForRevision,
  onOpenDemoStudio,
}: BusinessPlanCardProps) {
  const isFrozen = draft.step6.status === 'approved';
  const locked = isFrozen || busy || freezing;

  const [questionsDraft, setQuestionsDraft] = useState<RequirementOpenQuestion[]>(draft.step6.openQuestions);
  const [assumptionsDraft, setAssumptionsDraft] = useState<RequirementAssumption[]>(draft.step6.assumptions);
  const [newQuestionText, setNewQuestionText] = useState('');
  const [newQuestionBlocking, setNewQuestionBlocking] = useState(true);
  const [reopenReason, setReopenReason] = useState('');

  const freezingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setQuestionsDraft(draft.step6.openQuestions);
  }, [draft.step6.openQuestions]);

  useEffect(() => {
    if (!busy && !freezing) {
      setAssumptionsDraft(draft.step6.assumptions);
    }
  }, [draft.step6.assumptions, busy, freezing]);

  const frozenVersion = frozenResult?.frozenVersion ?? draft.step6.frozenVersion ?? 'v1.0';
  const frozenAt = frozenResult?.frozenAt ?? draft.step6.frozenAt ?? '';
  const specJsonRel = frozenResult?.specJsonRelativePath ?? `docs/requirements/spec.${frozenVersion}.json`;
  const specMdRel = frozenResult?.specMdRelativePath ?? `docs/requirements/spec.${frozenVersion}.md`;
  const specJsonSha = frozenResult?.specJsonSha256 ?? draft.step6.specJsonSha256 ?? '';
  const specMdSha = frozenResult?.specMdSha256 ?? draft.step6.specMdSha256 ?? '';

  const handleToggleAssumption = (id: string, confirmed: boolean) => {
    if (locked) return;
    const next = assumptionsDraft.map((a) => (a.id === id ? { ...a, confirmed } : a));
    setAssumptionsDraft(next);
    void onUpdateStep6({ assumptions: next });
  };

  const handleSaveQuestions = (nextList: RequirementOpenQuestion[]) => {
    if (locked) return;
    setQuestionsDraft(nextList);
    void onUpdateStep6({ openQuestions: nextList });
  };

  const handleAddQuestion = () => {
    const trimmed = newQuestionText.trim();
    if (!trimmed || locked) return;
    let idx = questionsDraft.length + 1;
    const existingIds = new Set(questionsDraft.map((q) => q.id));
    while (existingIds.has(`Q${idx}`)) idx += 1;
    const nextList: RequirementOpenQuestion[] = [
      ...questionsDraft,
      { id: `Q${idx}`, question: trimmed, blocking: newQuestionBlocking },
    ];
    setNewQuestionText('');
    handleSaveQuestions(nextList);
  };

  const handleRemoveQuestion = (id: string) => {
    if (locked) return;
    handleSaveQuestions(questionsDraft.filter((q) => q.id !== id));
  };

  const handleFreezeClick = () => {
    void runSafeFreezeAction({
      canFreeze: card.canFreeze,
      isFrozen,
      busy,
      freezing,
      freezingRef,
      mountedRef,
      onFreeze,
    });
  };

  return (
    <div className="stack" data-testid="business-plan-card" data-status={draft.step6.status}>
      <section className="box">
        <div className="row sb">
          <div>
            <h2>业务方案卡：{card.siteName}</h2>
            <p className="muted">
              {card.siteTypeLabel}
              {card.oneLinePositioning ? ` · ${card.oneLinePositioning}` : ' · 尚未填写一句话定位'}
            </p>
          </div>
          <span
            className={isFrozen ? 'tag ok' : card.canFreeze ? 'tag ok' : 'tag warn'}
            data-testid="plan-status-badge"
          >
            {isFrozen ? `已冻结 ${frozenVersion}` : card.canFreeze ? '可确认冻结' : `待解决 ${card.blockingIssues.length} 项阻断`}
          </span>
        </div>

        <div className="plan-summary-grid">
          <div className="plan-summary-block">
            <strong>所选开源模板与署名</strong>
            {card.templateSummary ? (
              <div className="stack-tight">
                <div>
                  {card.templateSummary.name}{' '}
                  <span className="tag ok">{card.templateSummary.license}</span>
                </div>
                <div className="muted">技术栈：{card.templateSummary.stack}</div>
                <div className="muted">
                  原作者：{card.templateSummary.author} · {card.templateSummary.copyrightNotice}
                </div>
              </div>
            ) : (
              <p className="error">尚未在 Step 4 选用合规开源模板。</p>
            )}
          </div>

          <div className="plan-summary-block">
            <strong>上线与保底策略</strong>
            <div className="stack-tight">
              <div>主托管：{card.deploySummary.primaryPlatformLabel}</div>
              <div className="muted">
                纯静态 ZIP 保底导出：{card.deploySummary.staticZipFallback ? '已开启' : '未开启'}
              </div>
              <div className="muted">域名计划：{DOMAIN_PLAN_LABELS[card.deploySummary.customDomainPlan]}</div>
            </div>
          </div>

          <div className="plan-summary-block">
            <strong>页面清单（{card.pages.length}）</strong>
            {card.pages.length > 0 ? (
              <ul className="novice-guidance-list">
                {card.pages.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            ) : (
              <p className="muted">尚未确认页面。</p>
            )}
          </div>

          <div className="plan-summary-block">
            <strong>第一版必做功能（P0 · {card.mustHaveFeatures.length}）</strong>
            {card.mustHaveFeatures.length > 0 ? (
              <ul className="novice-guidance-list">
                {card.mustHaveFeatures.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            ) : (
              <p className="muted">尚未填写必做功能。</p>
            )}
            {card.niceToHaveFeatures.length > 0 && (
              <div className="muted" style={{ marginTop: '6px' }}>
                后续可选（P1）：{card.niceToHaveFeatures.join('、')}
              </div>
            )}
          </div>

          <div className="plan-summary-block">
            <strong>明确不做 / 排除项（{card.outOfScope.length}）</strong>
            {card.outOfScope.length > 0 ? (
              <ul className="novice-guidance-list">
                {card.outOfScope.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            ) : (
              <p className="muted">尚未明确排除项。</p>
            )}
          </div>

          <div className="plan-summary-block">
            <strong>通用验收清单（{card.acceptanceChecklist.length}）</strong>
            {card.acceptanceChecklist.length > 0 ? (
              <ul className="novice-guidance-list">
                {card.acceptanceChecklist.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            ) : (
              <p className="muted">尚未填写通用验收清单。</p>
            )}
          </div>
        </div>
      </section>

      {card.risksAndBoundaries.length > 0 && (
        <section className="box wbox" data-testid="plan-risks-boundaries">
          <h2>范围与合规边界提醒</h2>
          <ul className="novice-guidance-list">
            {card.risksAndBoundaries.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </section>
      )}

      <section className="box" data-testid="plan-open-questions">
        <div className="row sb">
          <h2>待确认问题清单</h2>
          <span className="muted">
            共 {questionsDraft.length} 项 · 未回答阻断项 {card.openQuestionsSummary.blockingUnresolved} 项
          </span>
        </div>

        {questionsDraft.length === 0 ? (
          <p className="muted">当前没有待确认问题；如有尚未拍板的细节，可在下方补充记录。</p>
        ) : (
          <div className="stack-tight">
            {questionsDraft.map((q) => (
              <div className="plan-question-row" key={q.id} data-testid={`open-question-${q.id}`}>
                <div className="row sb">
                  <div className="row">
                    <span className={q.blocking ? 'tag warn' : 'tag'}>
                      {q.blocking ? '阻断项' : '参考项'}
                    </span>
                    <strong>
                      {q.id}：{q.question}
                    </strong>
                  </div>
                  <div className="row">
                    <label className="check" style={{ marginTop: 0 }}>
                      <input
                        type="checkbox"
                        checked={q.blocking}
                        disabled={locked}
                        data-testid={`open-question-blocking-${q.id}`}
                        onChange={(e) => {
                          const next = questionsDraft.map((item) =>
                            item.id === q.id ? { ...item, blocking: e.target.checked } : item,
                          );
                          handleSaveQuestions(next);
                        }}
                      />
                      <span className="muted">阻断冻结</span>
                    </label>
                    <button
                      type="button"
                      className="secondary"
                      disabled={locked}
                      data-testid={`open-question-remove-${q.id}`}
                      onClick={() => handleRemoveQuestion(q.id)}
                    >
                      移除
                    </button>
                  </div>
                </div>
                <div className="row">
                  <input
                    type="text"
                    className="grow"
                    disabled={locked}
                    data-testid={`open-question-answer-${q.id}`}
                    value={q.answer ?? ''}
                    placeholder="填写确认后的结论（阻断项必须填写后才能冻结）"
                    onChange={(e) => {
                      const val = e.target.value;
                      setQuestionsDraft((prev) =>
                        prev.map((item) => (item.id === q.id ? { ...item, answer: val } : item)),
                      );
                    }}
                    onBlur={() => handleSaveQuestions(questionsDraft)}
                  />
                  <button
                    type="button"
                    className="secondary"
                    disabled={locked}
                    data-testid={`open-question-save-${q.id}`}
                    onClick={() => handleSaveQuestions(questionsDraft)}
                  >
                    保存答复
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {!isFrozen && (
          <div className="plan-add-question">
            <div className="row">
              <input
                type="text"
                className="grow"
                disabled={locked}
                data-testid="add-question-input"
                value={newQuestionText}
                placeholder="新增一个待确认问题（例如：预约表单使用哪个接收邮箱？）"
                onChange={(e) => setNewQuestionText(e.target.value)}
              />
              <label className="check" style={{ marginTop: 0 }}>
                <input
                  type="checkbox"
                  checked={newQuestionBlocking}
                  disabled={locked}
                  data-testid="add-question-blocking"
                  onChange={(e) => setNewQuestionBlocking(e.target.checked)}
                />
                <span>设为阻断项</span>
              </label>
              <button
                type="button"
                className="secondary"
                disabled={locked || !newQuestionText.trim()}
                data-testid="add-question-btn"
                onClick={handleAddQuestion}
              >
                添加问题
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="box" data-testid="plan-assumptions">
        <div className="row sb">
          <h2>关键假设确认清单</h2>
          <span className="muted">
            共 {draft.step6.assumptions.length} 项 · 待确认 {card.assumptionsSummary.unconfirmed} 项
          </span>
        </div>
        {assumptionsDraft.length === 0 ? (
          <p className="muted">当前无待确认假设。</p>
        ) : (
          <div className="stack-tight">
            {assumptionsDraft.map((a) => (
              <label className="check plan-assumption-row" key={a.id} data-testid={`assumption-${a.id}`}>
                <input
                  type="checkbox"
                  checked={a.confirmed}
                  disabled={locked}
                  data-testid={`assumption-check-${a.id}`}
                  onChange={(e) => handleToggleAssumption(a.id, e.target.checked)}
                />
                <span>
                  <strong>{a.id}：</strong>
                  {a.statement}
                </span>
              </label>
            ))}
          </div>
        )}
      </section>

      <section className="box" data-testid="plan-freeze-section">
        <h2>方案确认与规格冻结</h2>

        {error && (
          <p role="alert" className="error" data-testid="plan-freeze-error">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="notice" data-testid="plan-freeze-notice">
            {notice}
          </p>
        )}

        {isFrozen ? (
          <div className="box novice-banner novice-banner-ready" data-testid="plan-frozen-summary">
            <div className="row sb">
              <strong>
                方案已正式冻结（版本 <span data-testid="frozen-version">{frozenVersion}</span>）
              </strong>
              <span className="tag ok">已冻结（只读保护）</span>
            </div>
            <div className="kv plan-frozen-kv">
              <span className="muted">冻结时间</span>
              <span data-testid="frozen-at">{frozenAt}</span>
              <span className="muted">JSON 规格</span>
              <code data-testid="frozen-json-rel">{specJsonRel}</code>
              <span className="muted">JSON SHA-256</span>
              <code className="plan-sha" data-testid="frozen-json-sha">{specJsonSha}</code>
              <span className="muted">Markdown 规格</span>
              <code data-testid="frozen-md-rel">{specMdRel}</code>
              <span className="muted">MD SHA-256</span>
              <code className="plan-sha" data-testid="frozen-md-sha">{specMdSha}</code>
            </div>
            <p className="muted">
              已冻结的规格文件受只读保护，不会被静默覆盖；如需修改需求，请点击下方按钮显式开启修订模式，再次冻结将生成新版本（如 v1.1）。
            </p>
            {onOpenDemoStudio && (
              <div className="row">
                <button
                  type="button"
                  disabled={busy || freezing}
                  data-testid="plan-open-demo-studio"
                  onClick={onOpenDemoStudio}
                >
                  下一步：进入站点 Demo 工作台
                </button>
              </div>
            )}
            <div className="row">
              <input
                type="text"
                className="grow"
                disabled={busy || freezing}
                data-testid="reopen-reason-input"
                value={reopenReason}
                placeholder="可选：填写本次修订原因（例如：补充关于页文案要求）"
                onChange={(e) => setReopenReason(e.target.value)}
              />
              <button
                type="button"
                className="secondary"
                disabled={busy || freezing}
                data-testid="reopen-revision-button"
                onClick={() => {
                  const reason = reopenReason.trim();
                  setReopenReason('');
                  void onReopenForRevision(reason);
                }}
              >
                开启修订模式
              </button>
            </div>
          </div>
        ) : (
          <div className="stack-tight">
            {!card.canFreeze && (
              <div className="box wbox" data-testid="plan-blocking-issues">
                <strong>还有 {card.blockingIssues.length} 项阻断问题未解决，暂不可冻结：</strong>
                <ul className="novice-guidance-list">
                  {card.blockingIssues.map((issue) => (
                    <li key={issue}>{issue}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="row sb">
              <p className="muted">
                确认冻结后，系统将在项目的 <code>docs/requirements/</code> 目录原子生成结构化 JSON 与 Markdown 规格文档并记录 SHA-256 指纹。
              </p>
              <button
                type="button"
                data-testid="freeze-spec-button"
                disabled={!card.canFreeze || busy || freezing}
                onClick={handleFreezeClick}
              >
                {freezing ? '正在冻结规格…' : '确认方案，冻结规格'}
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
