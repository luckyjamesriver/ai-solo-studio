import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type {
  BudgetGuardPatch,
  BudgetGuardStatus,
  ChiefRoleChoice,
  DisclosureState,
  GlobalAiSettingsView,
  HealthReport,
  ReviewerRoleChoice,
  SaveProviderProfileResult,
  SubscriptionEnableInput,
  SubscriptionEnableResult,
  VerifiedAiChannel,
} from './api.js';
import { BudgetGuardCard } from './BudgetGuardCard.js';
import { HealthList } from './HealthList.js';
import { COPY } from './copy.js';
import { ApiProvidersSection } from './settings/ApiProvidersSection.js';
import { SubscriptionClisSection } from './settings/SubscriptionClisSection.js';

export type SettingsTab = 'ai' | 'disclosure' | 'health';

export function Disclosure({ state, onAccept, onClose }: { state: DisclosureState; onAccept?: () => void; onClose: () => void }) {
  const c = state.content;
  return (
    <div className="overlay">
      <div role="dialog" aria-modal="true" aria-labelledby="disc-h" className="dialog" data-testid="disclosure">
        <h2 id="disc-h">使用前请了解：资料会发给谁</h2>
        <h3>会发送给这些 AI 服务</h3>
        {c.services.length ? (
          <ul>{c.services.map((s) => <li key={s.name}><strong>{s.name}</strong>：{s.role}</li>)}</ul>
        ) : <p className="muted">目前没有检测到可用的 AI 服务。安装并登录后，这里会列出它们的名字。</p>}
        <h3>什么时候发送</h3>
        <ul>{c.when.map((w) => <li key={w}>{w}</li>)}</ul>
        <h3>不会发送什么</h3>
        <ul>{c.never.map((w) => <li key={w}>{w}</li>)}</ul>
        {state.accepted && <p className="muted">你已于 {new Date(state.accepted.acceptedAt).toLocaleString()} 确认。</p>}
        <div className="row">
          {onAccept && <button onClick={onAccept}>我了解了，同意</button>}
          <button className={onAccept ? 'secondary' : ''} onClick={onClose}>{onAccept ? '暂不同意，先看看' : '关闭'}</button>
        </div>
        {onAccept && <p className="muted">不同意也可以浏览环境检查；涉及发送资料的功能会保持关闭。</p>}
      </div>
    </div>
  );
}

function codexSummaryTag(env: HealthReport | null): { ok: boolean; label: string; detail: string } {
  const item = env?.items.find((i) => i.id === 'codex');
  if (!item) {
    return { ok: false, label: '未知', detail: '正在读取本机 Codex 登录与环境状态' };
  }
  if (item.overall === 'pass') {
    return { ok: true, label: '可用', detail: '本机 Codex CLI 已登录就绪' };
  }
  if (item.layers.installed.state === 'fail') {
    return { ok: false, label: '未安装', detail: item.layers.installed.note ?? '本机尚未检测到 Codex' };
  }
  if (item.layers.loggedIn.state === 'fail') {
    return { ok: false, label: '未登录', detail: item.layers.loggedIn.note ?? '请在终端完成 Codex 登录' };
  }
  return {
    ok: false,
    label: item.overall === 'unknown' ? '未知' : '不可用',
    detail: item.advice ?? item.layers.loggedIn.note ?? '请前往「环境体检」查看详情',
  };
}

function channelLabelOf(choice: string, channels: readonly VerifiedAiChannel[]): string {
  if (choice === 'none') return '不复核';
  if (choice === 'unset') return '未设置';
  const hit = channels.find((c) => c.id === choice);
  if (hit) return hit.label;
  if (choice === 'codex') return 'Codex（本机）';
  return choice;
}

function renderGroupedChannelOptions(channels: readonly VerifiedAiChannel[]) {
  const apiChannels = channels.filter((c) => c.kind === 'api');
  const cliChannels = channels.filter((c) => c.kind !== 'api');
  return (
    <>
      {apiChannels.length > 0 && (
        <optgroup label="云端与本地 API">
          {apiChannels.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </optgroup>
      )}
      {cliChannels.length > 0 && (
        <optgroup label="本机 CLI 工具">
          {cliChannels.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </optgroup>
      )}
    </>
  );
}

/**
 * 全局设置（13-settings，UI v2.1 第 2/9 节）：
 * AI 与角色（两段式：默认角色分配 + 我的 AI 通道池）、资料外发 与 环境体检。
 */
export function SettingsPage({
  tab,
  disc,
  env,
  aiSettings = null,
  budgetGuard = null,
  error,
  onTabChange,
  onShowDisclosure,
  onRefreshEnv,
  onSaveAiRoles,
  onSaveAndTestProvider,
  onDeleteProviderProfile,
  onSaveDefaultExecutor,
  onFetchProviderModels,
  onEnableSubscriptionCli,
  onDisableSubscriptionCli,
  onSaveBudgetGuard,
}: {
  tab: SettingsTab;
  disc: DisclosureState | null;
  env: HealthReport | null;
  aiSettings?: GlobalAiSettingsView | null;
  budgetGuard?: BudgetGuardStatus | null;
  error: string | null;
  onTabChange: (tab: SettingsTab) => void;
  onShowDisclosure: () => void;
  onRefreshEnv: () => void;
  onSaveAiRoles?: (chief: string, reviewer: string) => Promise<GlobalAiSettingsView>;
  onSaveAndTestProvider?: (input: {
    id?: string;
    presetId: string;
    label?: string;
    endpoint: string;
    model: string;
    secret?: string;
  }) => Promise<SaveProviderProfileResult>;
  onDeleteProviderProfile?: (id: string) => Promise<GlobalAiSettingsView>;
  onSaveDefaultExecutor?: (id: string) => Promise<GlobalAiSettingsView>;
  onFetchProviderModels?: (input: {
    presetId: string;
    endpoint: string;
    secret?: string;
    savedId?: string;
  }) => Promise<{ ok: boolean; models?: string[]; message?: string }>;
  onEnableSubscriptionCli?: (input: SubscriptionEnableInput) => Promise<SubscriptionEnableResult>;
  onDisableSubscriptionCli?: (id: string) => Promise<GlobalAiSettingsView>;
  onSaveBudgetGuard?: (patch: BudgetGuardPatch) => Promise<BudgetGuardStatus>;
}) {
  const uid = useId();

  const [chiefDraft, setChiefDraft] = useState<ChiefRoleChoice>(aiSettings?.roles.chief ?? 'codex');
  const [reviewerDraft, setReviewerDraft] = useState<ReviewerRoleChoice>(aiSettings?.roles.reviewer ?? 'none');
  const [executorDraft, setExecutorDraft] = useState<string>(aiSettings?.defaultExecutor ?? 'codex');
  const [roleBusy, setRoleBusy] = useState(false);
  const [roleError, setRoleError] = useState<string | null>(null);
  const [roleNotice, setRoleNotice] = useState<string | null>(null);
  const rolesDirtyRef = useRef(false);

  useEffect(() => {
    if (!aiSettings || rolesDirtyRef.current) return;
    setChiefDraft(aiSettings.roles.chief);
    setReviewerDraft(aiSettings.roles.reviewer);
    if (aiSettings.defaultExecutor) setExecutorDraft(aiSettings.defaultExecutor);
  }, [aiSettings?.roles.chief, aiSettings?.roles.reviewer, aiSettings?.defaultExecutor]);

  const codexFromEnv = codexSummaryTag(env);
  const codex = aiSettings
    ? { ok: aiSettings.codex.available, label: aiSettings.codex.statusLabel, detail: aiSettings.codex.detail }
    : codexFromEnv;

  const allChannels: readonly VerifiedAiChannel[] =
    aiSettings?.verifiedChannels ??
    aiSettings?.verifiedExecutors ??
    (codex.ok
      ? [{ id: 'codex', label: 'Codex（本机）', kind: 'codex', canThink: true, canExecute: true, officialEndpoint: true }]
      : []);
  const thinkChannels = allChannels.filter((c) => c.canThink !== false);
  const execChannels = (aiSettings?.verifiedExecutors ?? allChannels).filter((c) => c.canExecute !== false);

  const sameAiNotice =
    chiefDraft !== 'unset' && reviewerDraft !== 'none' && reviewerDraft !== 'unset' && chiefDraft === reviewerDraft
      ? `「首席」与「复核」都选择了 ${channelLabelOf(chiefDraft, allChannels)}：由于不是两个独立的 AI，讨论将按单思考者模式运行，并标记「未经独立评审」。`
      : null;

  const unconnectedWarn = (() => {
    if (chiefDraft === 'unset' || reviewerDraft === 'unset') {
      return '存在「未设置」的角色（可能因原 AI 通道已删除或停用），请重新选择已接入的 AI（复核可选「不复核」）后再保存。';
    }
    if (!thinkChannels.some((c) => c.id === chiefDraft)) {
      return `已选「首席」（${channelLabelOf(chiefDraft, allChannels)}）尚未就绪，请先在下方「我的 AI 通道池」完成接入后再保存。`;
    }
    if (reviewerDraft !== 'none' && !thinkChannels.some((c) => c.id === reviewerDraft)) {
      return `已选「复核」（${channelLabelOf(reviewerDraft, allChannels)}）尚未就绪，请先在下方通道池接入或改为「不复核」。`;
    }
    return null;
  })();

  const handleSaveRoles = async (e: FormEvent) => {
    e.preventDefault();
    if (!onSaveAiRoles || roleBusy || unconnectedWarn) return;
    setRoleBusy(true);
    setRoleError(null);
    setRoleNotice(null);
    try {
      rolesDirtyRef.current = false;
      await onSaveAiRoles(chiefDraft, reviewerDraft);
      if (onSaveDefaultExecutor && execChannels.some((v) => v.id === executorDraft)) {
        await onSaveDefaultExecutor(executorDraft);
      }
      setRoleNotice('默认角色与执行者设置已保存（已开始中的任务不受影响）。');
    } catch (err) {
      setRoleError(err instanceof Error ? err.message : '保存失败，请重试。');
    } finally {
      setRoleBusy(false);
    }
  };

  const quickAssignRole = async (role: 'chief' | 'reviewer' | 'executor', channelId: string, label: string) => {
    setRoleError(null);
    setRoleNotice(null);
    rolesDirtyRef.current = false;
    setRoleBusy(true);
    try {
      if (role === 'executor') {
        if (!onSaveDefaultExecutor) return;
        const updated = await onSaveDefaultExecutor(channelId);
        setExecutorDraft(updated.defaultExecutor ?? channelId);
        setRoleNotice(`已将默认「执行」设为 ${label}。`);
      } else if (role === 'chief') {
        if (!onSaveAiRoles) return;
        const nextReviewer =
          reviewerDraft !== 'none' && reviewerDraft !== 'unset' && thinkChannels.some((c) => c.id === reviewerDraft)
            ? reviewerDraft
            : 'none';
        const updated = await onSaveAiRoles(channelId, nextReviewer);
        setChiefDraft(updated.roles.chief);
        setReviewerDraft(updated.roles.reviewer);
        setRoleNotice(`已将默认「首席」设为 ${label}。`);
      } else {
        if (!onSaveAiRoles) return;
        const nextChief =
          chiefDraft !== 'unset' && thinkChannels.some((c) => c.id === chiefDraft) ? chiefDraft : channelId;
        const updated = await onSaveAiRoles(nextChief, channelId);
        setChiefDraft(updated.roles.chief);
        setReviewerDraft(updated.roles.reviewer);
        setRoleNotice(`已将默认「复核」设为 ${label}。`);
      }
    } catch (err) {
      setRoleError(err instanceof Error ? err.message : '更新角色失败。');
    } finally {
      setRoleBusy(false);
    }
  };

  return (
    <main className="main" data-testid="settings-page" aria-label={COPY.settingsTitle}>
      <div>
        <h1>{COPY.settingsTitle}</h1>
        <p className="lede">{COPY.settingsSubtitle}</p>
      </div>
      {error && <p role="alert" className="error" data-testid="app-error">{error}</p>}

      <div className="tabs" role="tablist" aria-label={COPY.settingsTitle}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'ai'}
          className={tab === 'ai' ? 'tc' : ''}
          data-testid="tab-settings-ai"
          onClick={() => onTabChange('ai')}
        >
          {COPY.settingsTabAi}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'disclosure'}
          className={tab === 'disclosure' ? 'tc' : ''}
          data-testid="tab-settings-disclosure"
          onClick={() => onTabChange('disclosure')}
        >
          {COPY.settingsTabDisclosure}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'health'}
          className={tab === 'health' ? 'tc' : ''}
          data-testid="tab-settings-health"
          onClick={() => onTabChange('health')}
        >
          {COPY.settingsTabHealth}
        </button>
      </div>

      {tab === 'ai' ? (
        <div className="settings-grid">
          {/* 卡片一：默认角色分配（首席 / 复核 / 执行） */}
          <section
            className="box settings-span-all"
            aria-labelledby="ai-roles-h"
            data-testid="settings-default-roles"
          >
            <h2 id="ai-roles-h">默认角色分配</h2>
            <p className="muted" style={{ marginTop: '4px' }}>
              已接入通道池的任意 AI 都可自由担任首席、复核或执行（单个项目可在「项目设置」覆盖；修改仅影响尚未开始的任务）。
            </p>
            <form onSubmit={handleSaveRoles} noValidate style={{ marginTop: '10px' }}>
              <div className="item" style={{ flexWrap: 'wrap', gap: '8px' }}>
                <div className="grow" style={{ minWidth: '160px' }}>
                  <label htmlFor={`${uid}-chief`}>
                    <strong>默认首席</strong> <span className="muted">· 拆解需求、起草方案</span>
                  </label>
                </div>
                <select
                  id={`${uid}-chief`}
                  aria-label="默认首席"
                  data-testid="global-role-chief"
                  value={chiefDraft}
                  style={{ maxWidth: '100%', minWidth: 0 }}
                  onChange={(e) => {
                    rolesDirtyRef.current = true;
                    setChiefDraft(e.target.value as ChiefRoleChoice);
                    setRoleError(null);
                    setRoleNotice(null);
                  }}
                >
                  {chiefDraft === 'unset' && (
                    <option value="unset" disabled>
                      未设置（请从下方通道池选择或先接入 AI）
                    </option>
                  )}
                  {chiefDraft !== 'unset' && !thinkChannels.some((c) => c.id === chiefDraft) && (
                    <option value={chiefDraft} disabled>
                      {channelLabelOf(chiefDraft, allChannels)}（当前未就绪）
                    </option>
                  )}
                  {renderGroupedChannelOptions(thinkChannels)}
                </select>
              </div>

              <div className="item" style={{ flexWrap: 'wrap', gap: '8px' }}>
                <div className="grow" style={{ minWidth: '160px' }}>
                  <label htmlFor={`${uid}-reviewer`}>
                    <strong>默认复核</strong> <span className="muted">· 独立评审找错</span>
                  </label>
                </div>
                <select
                  id={`${uid}-reviewer`}
                  aria-label="默认复核"
                  data-testid="global-role-reviewer"
                  value={reviewerDraft}
                  style={{ maxWidth: '100%', minWidth: 0 }}
                  onChange={(e) => {
                    rolesDirtyRef.current = true;
                    setReviewerDraft(e.target.value as ReviewerRoleChoice);
                    setRoleError(null);
                    setRoleNotice(null);
                  }}
                >
                  {reviewerDraft === 'unset' && (
                    <option value="unset" disabled>
                      未设置（请重新选择或改为「不复核」）
                    </option>
                  )}
                  <option value="none">不复核</option>
                  {reviewerDraft !== 'none' &&
                    reviewerDraft !== 'unset' &&
                    !thinkChannels.some((c) => c.id === reviewerDraft) && (
                      <option value={reviewerDraft} disabled>
                        {channelLabelOf(reviewerDraft, allChannels)}（当前未就绪）
                      </option>
                    )}
                  {renderGroupedChannelOptions(thinkChannels)}
                </select>
              </div>

              <div className="item" style={{ flexWrap: 'wrap', gap: '8px' }}>
                <div className="grow" style={{ minWidth: '160px' }}>
                  <label htmlFor={`${uid}-executor`}>
                    <strong>默认执行者</strong> <span className="muted">· 动手写代码（仅可选通过工具调用测试的通道）</span>
                  </label>
                </div>
                <div className="row" style={{ gap: '8px', alignItems: 'center', flexWrap: 'wrap', maxWidth: '100%', minWidth: 0 }}>
                  <select
                    id={`${uid}-executor`}
                    aria-label="默认执行者"
                    data-testid="global-role-executor"
                    value={executorDraft}
                    style={{ maxWidth: '100%', minWidth: 0 }}
                    onChange={(e) => {
                      rolesDirtyRef.current = true;
                      setExecutorDraft(e.target.value);
                      setRoleError(null);
                      setRoleNotice(null);
                    }}
                  >
                    {executorDraft === 'unset' && (
                      <option value="unset" disabled>
                        未设置（请重新选择）
                      </option>
                    )}
                    {execChannels.length === 0 && executorDraft === 'codex' && (
                      <option value="codex">Codex（本机）</option>
                    )}
                    {executorDraft !== 'unset' &&
                      execChannels.length > 0 &&
                      !execChannels.some((v) => v.id === executorDraft) && (
                        <option value={executorDraft} disabled>
                          {executorDraft === 'codex' ? 'Codex（当前未就绪）' : `${channelLabelOf(executorDraft, allChannels)}（当前不可用）`}
                        </option>
                      )}
                    {renderGroupedChannelOptions(execChannels)}
                  </select>
                  {onSaveDefaultExecutor &&
                    executorDraft !== aiSettings?.defaultExecutor &&
                    execChannels.some((v) => v.id === executorDraft) && (
                      <button
                        type="button"
                        className="btn secondary"
                        disabled={roleBusy}
                        data-testid="global-executor-apply"
                        onClick={async () => {
                          rolesDirtyRef.current = false;
                          setRoleBusy(true);
                          setRoleError(null);
                          setRoleNotice(null);
                          try {
                            await onSaveDefaultExecutor(executorDraft);
                            setRoleNotice('默认执行者已保存（已开始中的任务不受影响）。');
                          } catch (err) {
                            setRoleError(err instanceof Error ? err.message : '保存默认执行者失败。');
                          } finally {
                            setRoleBusy(false);
                          }
                        }}
                      >
                        应用执行者
                      </button>
                    )}
                </div>
              </div>

              {aiSettings?.executorProblem && (
                <p role="alert" className="error" style={{ marginTop: '6px' }} data-testid="global-executor-problem">
                  {aiSettings.executorProblem}
                </p>
              )}

              {sameAiNotice && (
                <p className="notice" style={{ marginTop: '10px' }} data-testid="global-same-ai-notice">
                  {sameAiNotice}
                </p>
              )}

              {unconnectedWarn && (
                <p role="alert" className="error" style={{ marginTop: '10px' }} data-testid="global-role-unconnected-warn">
                  {unconnectedWarn}
                </p>
              )}

              {roleError && (
                <p role="alert" className="error" style={{ marginTop: '10px' }} data-testid="global-roles-error">
                  {roleError}
                </p>
              )}

              {roleNotice && (
                <p role="status" className="muted" style={{ marginTop: '10px' }} data-testid="global-roles-notice">
                  {roleNotice}
                </p>
              )}

              <div className="row sb" style={{ marginTop: '12px', flexWrap: 'wrap', gap: '8px' }}>
                <button
                  type="submit"
                  className="btn pri"
                  disabled={roleBusy || !!unconnectedWarn}
                  data-testid="global-roles-save"
                >
                  {roleBusy ? '保存中…' : '保存默认角色'}
                </button>
                {aiSettings?.standaloneSandbox && (
                  <div className="row" style={{ gap: '6px', alignItems: 'center' }} data-testid="ai-status-check-runner">
                    <span className="muted" style={{ fontSize: '12px' }}>
                      独立受限检查环境：{aiSettings.standaloneSandbox.detail}
                    </span>
                    <span
                      className={aiSettings.standaloneSandbox.available ? 'tag ok' : 'tag warn'}
                      data-testid="check-runner-tag"
                    >
                      {aiSettings.standaloneSandbox.label}
                    </span>
                  </div>
                )}
              </div>
            </form>
          </section>

          {/* 卡片二：我的 AI 通道池 */}
          <div className="settings-span-all stack" style={{ gap: '16px' }} data-testid="settings-channel-pool">
            <ApiProvidersSection
              uid={uid}
              aiSettings={aiSettings}
              roleBusy={roleBusy}
              canAssignRoles={Boolean(onSaveAiRoles)}
              canAssignExecutor={Boolean(onSaveDefaultExecutor)}
              onQuickAssignRole={quickAssignRole}
              onResetRolesDirty={() => {
                rolesDirtyRef.current = false;
              }}
              {...(onSaveAndTestProvider ? { onSaveAndTestProvider } : {})}
              {...(onDeleteProviderProfile ? { onDeleteProviderProfile } : {})}
              {...(onFetchProviderModels ? { onFetchProviderModels } : {})}
            />
            <SubscriptionClisSection
              uid={uid}
              aiSettings={aiSettings}
              codex={codex}
              roleBusy={roleBusy}
              canAssignRoles={Boolean(onSaveAiRoles)}
              canAssignExecutor={Boolean(onSaveDefaultExecutor)}
              onQuickAssignRole={quickAssignRole}
              onAfterDisableCli={(updated) => {
                rolesDirtyRef.current = false;
                setExecutorDraft(updated.defaultExecutor ?? 'unset');
                setChiefDraft(updated.roles.chief);
                setReviewerDraft(updated.roles.reviewer);
              }}
              {...(onEnableSubscriptionCli ? { onEnableSubscriptionCli } : {})}
              {...(onDisableSubscriptionCli ? { onDisableSubscriptionCli } : {})}
            />
          </div>

          <BudgetGuardCard
            budget={budgetGuard}
            {...(onSaveBudgetGuard ? { onSave: onSaveBudgetGuard } : {})}
            compact
            className="settings-span-all"
          />
        </div>
      ) : tab === 'disclosure' ? (
        <section className="box" aria-labelledby="out-h">
          <h2 id="out-h">{COPY.settingsTabDisclosure}</h2>
          <p data-testid="outbound-status">
            {disc?.accepted ? '已确认外发说明：涉及发送资料的功能可用（每次发送前仍会让你确认清单）。' : '尚未确认外发说明：涉及发送资料的功能已关闭。'}
          </p>
          <div className="row" style={{ marginTop: '10px' }}>
            <button type="button" className={disc?.accepted ? 'secondary' : ''} onClick={onShowDisclosure}>
              查看外发说明
            </button>
          </div>
        </section>
      ) : (
        <section className="box" aria-labelledby="env-h">
          <h2 id="env-h">{COPY.onboardingTitle}</h2>
          <HealthList env={env} primaryRefresh={true} onRefresh={onRefreshEnv} />
        </section>
      )}
    </main>
  );
}
