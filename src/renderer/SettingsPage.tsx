import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type {
  ApiProviderPreset,
  BudgetGuardPatch,
  BudgetGuardStatus,
  ChiefRoleChoice,
  DisclosureState,
  GlobalAiSettingsView,
  HealthReport,
  ProviderProfileView,
  ReviewerRoleChoice,
  SaveProviderProfileResult,
  SubscriptionCliView,
  SubscriptionEnableInput,
  SubscriptionEnableResult,
  VerifiedAiChannel,
} from './api.js';
import { BudgetGuardCard } from './BudgetGuardCard.js';
import { HealthList } from './HealthList.js';
import { COPY } from './copy.js';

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
  const providerModelListId = `${uid}-provider-models`;

  const [chiefDraft, setChiefDraft] = useState<ChiefRoleChoice>(aiSettings?.roles.chief ?? 'codex');
  const [reviewerDraft, setReviewerDraft] = useState<ReviewerRoleChoice>(aiSettings?.roles.reviewer ?? 'none');
  const [executorDraft, setExecutorDraft] = useState<string>(aiSettings?.defaultExecutor ?? 'codex');
  const [roleBusy, setRoleBusy] = useState(false);
  const [roleError, setRoleError] = useState<string | null>(null);
  const [roleNotice, setRoleNotice] = useState<string | null>(null);
  const rolesDirtyRef = useRef(false);

  const presets: readonly ApiProviderPreset[] = aiSettings?.executorPresets ?? [];
  const [presetId, setPresetId] = useState<string>('deepseek');
  const selectedPreset = presets.find((p) => p.id === presetId) ?? presets[0];
  const [providerEndpoint, setProviderEndpoint] = useState<string>(() => selectedPreset?.defaultEndpoint ?? '');
  const [providerModel, setProviderModel] = useState<string>(() => selectedPreset?.suggestedModels[0] ?? 'deepseek-chat');
  const [providerSecret, setProviderSecret] = useState<string>('');
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [providerBusy, setProviderBusy] = useState(false);
  const [modelsBusy, setModelsBusy] = useState(false);
  const [providerError, setProviderError] = useState<string | null>(null);
  const [providerNotice, setProviderNotice] = useState<string | null>(null);

  const [subModels, setSubModels] = useState<Record<string, string>>({});
  const [subModalItem, setSubModalItem] = useState<SubscriptionCliView | null>(null);
  const [subRiskChecked, setSubRiskChecked] = useState(false);
  const [subBusyId, setSubBusyId] = useState<string | null>(null);
  const [subError, setSubError] = useState<string | null>(null);
  const [subNotice, setSubNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!providerEndpoint && selectedPreset?.defaultEndpoint) {
      setProviderEndpoint(selectedPreset.defaultEndpoint);
    }
  }, [providerEndpoint, selectedPreset?.defaultEndpoint]);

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

  const handleSelectPreset = (nextId: string) => {
    setPresetId(nextId);
    const p = presets.find((x) => x.id === nextId);
    if (p) {
      setProviderEndpoint(p.defaultEndpoint);
      setProviderModel(p.suggestedModels[0] ?? '');
      setFetchedModels([]);
      setProviderError(null);
      setProviderNotice(null);
    }
  };

  const handleFetchModels = async () => {
    if (!onFetchProviderModels || modelsBusy) return;
    setModelsBusy(true);
    setProviderError(null);
    setProviderNotice(null);
    try {
      const r = await onFetchProviderModels({
        presetId: selectedPreset?.id ?? presetId,
        endpoint: providerEndpoint,
        ...(providerSecret.trim() ? { secret: providerSecret.trim() } : {}),
      });
      if (r.ok && r.models?.length) {
        setFetchedModels(r.models);
        if (!providerModel.trim()) setProviderModel(r.models[0]!);
        setProviderNotice(`已拉取 ${r.models.length} 个可用模型，可在模型框中选择或手填。`);
      } else if (r.ok) {
        setProviderNotice('服务端未返回模型列表，请手动输入模型 ID。');
      } else {
        setProviderError(r.message ?? '拉取模型列表失败，请检查地址和密钥。');
      }
    } catch (err) {
      setProviderError(err instanceof Error ? err.message : '拉取模型列表失败。');
    } finally {
      setModelsBusy(false);
    }
  };

  const handleSaveAndTestProvider = async (e: FormEvent) => {
    e.preventDefault();
    if (!onSaveAndTestProvider || providerBusy) return;
    setProviderBusy(true);
    setProviderError(null);
    setProviderNotice(null);
    try {
      const res = await onSaveAndTestProvider({
        presetId: selectedPreset?.id ?? presetId,
        endpoint: providerEndpoint,
        model: providerModel,
        ...(providerSecret.trim() ? { secret: providerSecret.trim() } : {}),
      });
      if (res.ok) {
        setProviderSecret('');
        setProviderNotice(res.message);
      } else {
        setProviderError(res.message);
      }
    } catch (err) {
      setProviderError(err instanceof Error ? err.message : '连接测试失败，请重试。');
    } finally {
      setProviderBusy(false);
    }
  };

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
    setProviderError(null);
    setSubError(null);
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
            {/* A. 云端与本地 API 通道 */}
            <section
              className="box"
              aria-labelledby="api-providers-h"
              data-testid="settings-api-providers"
            >
              <h2 id="api-providers-h">我的 AI 通道池 · 云端与本地 API</h2>
              <p className="muted" style={{ marginTop: '4px' }}>
                接入 DeepSeek、Google Gemini、OpenAI、Anthropic（Claude）、阿里百炼、智谱、Kimi、MiniMax、xAI、OpenRouter、Ollama 或自定义兼容接口；验证通过后可自由分配给首席、复核或执行。
              </p>

              {presets.length > 0 && (
                <form onSubmit={handleSaveAndTestProvider} noValidate style={{ marginTop: '12px' }} data-testid="provider-connect-form">
                  <div className="row" style={{ gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                    <label htmlFor={`${uid}-preset`} className="muted">服务商</label>
                    <select
                      id={`${uid}-preset`}
                      aria-label="API 服务商"
                      data-testid="provider-preset-select"
                      value={selectedPreset?.id ?? presetId}
                      disabled={providerBusy}
                      onChange={(e) => handleSelectPreset(e.target.value)}
                    >
                      {presets.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>

                    {selectedPreset?.regionOptions && selectedPreset.regionOptions.length > 0 && (
                      <div className="row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                        {selectedPreset.regionOptions.map((r) => (
                          <button
                            key={r.endpoint}
                            type="button"
                            className={providerEndpoint === r.endpoint ? 'btn secondary' : 'link'}
                            style={{ fontSize: '12px' }}
                            onClick={() => setProviderEndpoint(r.endpoint)}
                          >
                            {r.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {selectedPreset?.note && (
                    <p className="muted" style={{ marginTop: '6px', fontSize: '13px' }}>
                      {selectedPreset.note}
                    </p>
                  )}

                  <div className="row" style={{ marginTop: '10px', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                    <input
                      type="text"
                      aria-label="接口地址"
                      data-testid="provider-endpoint-input"
                      value={providerEndpoint}
                      disabled={providerBusy}
                      placeholder={selectedPreset?.defaultEndpoint || '填写服务商接口地址'}
                      onChange={(e) => {
                        setProviderEndpoint(e.target.value);
                        setProviderError(null);
                      }}
                      style={{ flex: '1 1 240px', minWidth: 0 }}
                    />
                    <input
                      type="text"
                      list={providerModelListId}
                      aria-label="模型"
                      data-testid="provider-model-input"
                      value={providerModel}
                      disabled={providerBusy}
                      placeholder="选择或输入模型 ID（如 deepseek-chat）"
                      onChange={(e) => {
                        setProviderModel(e.target.value);
                        setProviderError(null);
                      }}
                      style={{ flex: '1 1 200px', minWidth: 0 }}
                    />
                    <datalist id={providerModelListId}>
                      {[...new Set([...(selectedPreset?.suggestedModels ?? []), ...fetchedModels])].map((m) => (
                        <option key={m} value={m} />
                      ))}
                    </datalist>
                    {selectedPreset?.supportsModelListing && onFetchProviderModels && (
                      <button
                        type="button"
                        className="btn secondary"
                        disabled={modelsBusy || providerBusy}
                        data-testid="provider-fetch-models"
                        onClick={handleFetchModels}
                      >
                        {modelsBusy ? '拉取中…' : '拉取模型'}
                      </button>
                    )}
                  </div>

                  <div className="row" style={{ marginTop: '8px', gap: '8px', alignItems: 'center' }}>
                    <input
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      aria-label="服务商密钥"
                      data-testid="provider-secret-input"
                      value={providerSecret}
                      disabled={providerBusy}
                      placeholder={selectedPreset?.keyPlaceholder ?? '填写密钥'}
                      onChange={(e) => {
                        setProviderSecret(e.target.value);
                        setProviderError(null);
                      }}
                      style={{ flex: '1 1 200px', minWidth: 0 }}
                    />
                    <button
                      type="submit"
                      className="btn pri"
                      disabled={providerBusy}
                      data-testid="provider-save-test"
                    >
                      {providerBusy ? '连接测试中…' : '连接测试并保存'}
                    </button>
                  </div>

                  {providerError && (
                    <p role="alert" className="error" style={{ marginTop: '8px' }} data-testid="provider-form-error">
                      {providerError}
                    </p>
                  )}
                  {providerNotice && (
                    <p role="status" className="muted" style={{ marginTop: '8px' }} data-testid="provider-form-notice">
                      {providerNotice}
                    </p>
                  )}
                </form>
              )}

              <div style={{ marginTop: '14px' }} data-testid="provider-profiles-list">
                {(aiSettings?.providerProfiles ?? []).length === 0 ? (
                  <p className="muted">还没有保存任何云端或本地 API 通道。</p>
                ) : (
                  (aiSettings?.providerProfiles ?? []).map((p: ProviderProfileView) => {
                    const chId = `api:${p.id}`;
                    const displayLabel = `${p.label}（API）`;
                    return (
                      <div className="item" key={p.id} data-testid={`provider-profile-${p.id}`} style={{ flexWrap: 'wrap', gap: '8px' }}>
                        <div className="grow" style={{ minWidth: '200px' }}>
                          <div className="row" style={{ gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                            <strong>{p.label}</strong>
                            {p.available && <span className="tag ok">可思考</span>}
                            {p.executorReady ? (
                              <span className="tag ok">可执行</span>
                            ) : p.available ? (
                              <span className="tag warn">仅可思考</span>
                            ) : (
                              <span className="tag warn">不可用</span>
                            )}
                          </div>
                          <div className="muted" style={{ fontSize: '13px', marginTop: '2px' }}>
                            {p.endpointOrigin}
                            {p.last4 ? ` · 尾号 ${p.last4}` : p.requiresKey ? '' : ' · 本地免密钥'}
                            {!p.officialEndpoint ? ' · 非官方/自定义地址' : ''}
                          </div>
                          {p.toolWarning && (
                            <div className="muted" style={{ fontSize: '12px', marginTop: '2px' }}>
                              {p.toolWarning}
                            </div>
                          )}
                          {p.unavailableReason && (
                            <div className="error" style={{ fontSize: '12px', marginTop: '2px' }}>
                              {p.unavailableReason}
                            </div>
                          )}
                        </div>
                        <div className="row" style={{ gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                          {p.available && onSaveAiRoles && (
                            <>
                              <button
                                type="button"
                                className="btn secondary"
                                disabled={roleBusy || aiSettings?.roles.chief === chId}
                                data-testid={`provider-set-chief-${p.id}`}
                                onClick={() => quickAssignRole('chief', chId, displayLabel)}
                              >
                                {aiSettings?.roles.chief === chId ? '当前首席' : '设为首席'}
                              </button>
                              <button
                                type="button"
                                className="btn secondary"
                                disabled={roleBusy || aiSettings?.roles.reviewer === chId}
                                data-testid={`provider-set-reviewer-${p.id}`}
                                onClick={() => quickAssignRole('reviewer', chId, displayLabel)}
                              >
                                {aiSettings?.roles.reviewer === chId ? '当前复核' : '设为复核'}
                              </button>
                            </>
                          )}
                          {p.executorReady && onSaveDefaultExecutor && (
                            <button
                              type="button"
                              className="btn secondary"
                              disabled={roleBusy || aiSettings?.defaultExecutor === chId}
                              data-testid={`provider-use-exec-${p.id}`}
                              onClick={() => quickAssignRole('executor', chId, displayLabel)}
                            >
                              {aiSettings?.defaultExecutor === chId ? '当前执行' : '设为执行'}
                            </button>
                          )}
                          {onDeleteProviderProfile && (
                            <button
                              type="button"
                              className="link"
                              data-testid={`provider-delete-${p.id}`}
                              onClick={async () => {
                                rolesDirtyRef.current = false;
                                setProviderError(null);
                                try {
                                  await onDeleteProviderProfile(p.id);
                                  setProviderNotice(`已删除「${p.label}」；相关角色若引用该通道已自动回退为「未设置」。`);
                                } catch (err) {
                                  setProviderError(err instanceof Error ? err.message : '删除失败');
                                }
                              }}
                            >
                              删除
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </section>

            {/* B. 本机 CLI 工具 */}
            <section
              className="box"
              aria-labelledby="sub-cli-h"
              data-testid="settings-subscription-clis"
            >
              <h2 id="sub-cli-h">我的 AI 通道池 · 本机 CLI 工具</h2>
              <p className="muted" style={{ marginTop: 0 }}>
                统一管理 Codex 与本机已安装的订阅 CLI（Antigravity、Claude Code、Gemini CLI、Cursor）。订阅 CLI 须阅读并确认服务条款与隔离边界后启用，绝不读取外部工具账号凭证。
              </p>

              {/* Codex 本机卡片 */}
              <div
                className="box"
                style={{ padding: '10px 12px', marginTop: '10px' }}
                data-testid="ai-status-codex"
              >
                <div className="row sb" style={{ gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <div className="row" style={{ gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                    <strong>Codex（本机）</strong>
                    <span className={codex.ok ? 'tag ok' : 'tag warn'}>{codex.label}</span>
                    {codex.ok && <span className="tag ok">可思考</span>}
                    {codex.ok && <span className="tag ok">可执行</span>}
                  </div>
                  {codex.ok && (
                    <div className="row" style={{ gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                      {onSaveAiRoles && (
                        <>
                          <button
                            type="button"
                            className="secondary"
                            disabled={roleBusy || aiSettings?.roles.chief === 'codex'}
                            data-testid="codex-set-chief"
                            onClick={() => quickAssignRole('chief', 'codex', 'Codex（本机）')}
                          >
                            {aiSettings?.roles.chief === 'codex' ? '当前首席' : '设为首席'}
                          </button>
                          <button
                            type="button"
                            className="secondary"
                            disabled={roleBusy || aiSettings?.roles.reviewer === 'codex'}
                            data-testid="codex-set-reviewer"
                            onClick={() => quickAssignRole('reviewer', 'codex', 'Codex（本机）')}
                          >
                            {aiSettings?.roles.reviewer === 'codex' ? '当前复核' : '设为复核'}
                          </button>
                        </>
                      )}
                      {onSaveDefaultExecutor && (
                        <button
                          type="button"
                          className="secondary"
                          disabled={roleBusy || aiSettings?.defaultExecutor === 'codex'}
                          data-testid="codex-set-exec"
                          onClick={() => quickAssignRole('executor', 'codex', 'Codex（本机）')}
                        >
                          {aiSettings?.defaultExecutor === 'codex' ? '当前执行' : '设为执行'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <p className="muted" style={{ margin: '6px 0 0' }}>{codex.detail}</p>
              </div>

              <div className="stack" style={{ gap: '10px', marginTop: '10px' }}>
                {(aiSettings?.subscriptionClis ?? []).length === 0 ? (
                  <p className="muted">{!aiSettings ? '正在检测本机订阅 CLI 状态…' : '暂未载入本机订阅 CLI 目录。'}</p>
                ) : (
                  (aiSettings?.subscriptionClis ?? []).map((s: SubscriptionCliView) => {
                    const chId = `sub:${s.id}`;
                    const displayLabel = s.model ? `${s.name} · ${s.model}（本机订阅）` : s.displayName;
                    return (
                      <div
                        key={s.id}
                        className="box"
                        style={{ padding: '10px 12px' }}
                        data-testid={`sub-cli-card-${s.id}`}
                      >
                        <div className="row sb" style={{ gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                          <div className="row" style={{ gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                            <strong>{s.name}</strong>
                            <span className={s.executorReady ? 'tag ok' : 'tag warn'}>{s.statusLabel}</span>
                            {s.executorReady && <span className="tag ok">可思考</span>}
                            {s.executorReady && <span className="tag ok">可执行</span>}
                            {s.version && <span className="muted">v{s.version.replace(/^v/i, '')}</span>}
                            {s.enabled && s.riskAcknowledgedAt && (
                              <span className="muted">
                                风险确认于 {new Date(s.riskAcknowledgedAt).toLocaleString()}
                              </span>
                            )}
                          </div>
                          <div className="row" style={{ gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                            {!s.enabled ? (
                              <button
                                type="button"
                                className="secondary"
                                data-testid={`sub-cli-open-${s.id}`}
                                disabled={subBusyId === s.id || !onEnableSubscriptionCli}
                                onClick={() => {
                                  setSubError(null);
                                  setSubNotice(null);
                                  setSubRiskChecked(false);
                                  setSubModalItem(s);
                                }}
                              >
                                阅读风险并启用…
                              </button>
                            ) : (
                              <>
                                {s.executorReady && onSaveAiRoles && (
                                  <>
                                    <button
                                      type="button"
                                      className="secondary"
                                      data-testid={`sub-cli-set-chief-${s.id}`}
                                      disabled={aiSettings?.roles.chief === chId || roleBusy}
                                      onClick={() => quickAssignRole('chief', chId, displayLabel)}
                                    >
                                      {aiSettings?.roles.chief === chId ? '当前首席' : '设为首席'}
                                    </button>
                                    <button
                                      type="button"
                                      className="secondary"
                                      data-testid={`sub-cli-set-reviewer-${s.id}`}
                                      disabled={aiSettings?.roles.reviewer === chId || roleBusy}
                                      onClick={() => quickAssignRole('reviewer', chId, displayLabel)}
                                    >
                                      {aiSettings?.roles.reviewer === chId ? '当前复核' : '设为复核'}
                                    </button>
                                  </>
                                )}
                                {onSaveDefaultExecutor && s.executorReady && (
                                  <button
                                    type="button"
                                    className="secondary"
                                    data-testid={`sub-cli-set-default-${s.id}`}
                                    disabled={aiSettings?.defaultExecutor === chId || roleBusy}
                                    onClick={() => quickAssignRole('executor', chId, displayLabel)}
                                  >
                                    {aiSettings?.defaultExecutor === chId ? '当前执行' : '设为执行'}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="secondary"
                                  data-testid={`sub-cli-retest-${s.id}`}
                                  disabled={subBusyId === s.id || !onEnableSubscriptionCli}
                                  onClick={async () => {
                                    if (!onEnableSubscriptionCli) return;
                                    setSubBusyId(s.id);
                                    setSubError(null);
                                    setSubNotice(null);
                                    try {
                                      const res = await onEnableSubscriptionCli({
                                        cliId: s.id,
                                        riskAck: true,
                                        model: (subModels[s.id] ?? s.model).trim() || undefined,
                                      });
                                      if (!res.ok) setSubError(res.message);
                                      else setSubNotice(res.message);
                                    } catch (err) {
                                      setSubError(err instanceof Error ? err.message : '检测失败');
                                    } finally {
                                      setSubBusyId(null);
                                    }
                                  }}
                                >
                                  {subBusyId === s.id ? '检测中…' : '重新检测'}
                                </button>
                                <button
                                  type="button"
                                  className="link"
                                  data-testid={`sub-cli-disable-${s.id}`}
                                  disabled={subBusyId === s.id || !onDisableSubscriptionCli}
                                  onClick={async () => {
                                    if (!onDisableSubscriptionCli) return;
                                    rolesDirtyRef.current = false;
                                    setSubBusyId(s.id);
                                    setSubError(null);
                                    setSubNotice(null);
                                    try {
                                      const updated = await onDisableSubscriptionCli(s.id);
                                      setExecutorDraft(updated.defaultExecutor ?? 'unset');
                                      setChiefDraft(updated.roles.chief);
                                      setReviewerDraft(updated.roles.reviewer);
                                      setSubNotice(`已停用「${s.name}」；引用该通道的首席、复核与执行已回退为「未设置」。`);
                                    } catch (err) {
                                      setSubError(err instanceof Error ? err.message : '停用失败');
                                    } finally {
                                      setSubBusyId(null);
                                    }
                                  }}
                                >
                                  停用
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                        <p className="muted" style={{ margin: '6px 0 0' }}>
                          {s.detail}
                        </p>
                        <p className="muted" style={{ margin: '4px 0 0' }}>
                          {s.isolationHonesty}
                        </p>
                        <div className="row" style={{ gap: '8px', alignItems: 'center', marginTop: '8px', flexWrap: 'wrap' }}>
                          <label htmlFor={`${uid}-sub-model-${s.id}`} className="muted">
                            模型（选填）
                          </label>
                          <input
                            id={`${uid}-sub-model-${s.id}`}
                            type="text"
                            data-testid={`sub-cli-model-${s.id}`}
                            style={{ flex: '0 1 280px', minWidth: 0, maxWidth: '100%' }}
                            value={subModels[s.id] ?? s.model}
                            placeholder={s.suggestedModels.length ? s.suggestedModels.join(' / ') : '默认使用本机配置'}
                            onChange={(e) => setSubModels((prev) => ({ ...prev, [s.id]: e.target.value }))}
                          />
                        </div>
                      </div>
                    );
                  })
                )}
                {subError && !subModalItem && (
                  <p className="error" data-testid="subscription-cli-error">
                    {subError}
                  </p>
                )}
                {subNotice && (
                  <p className="muted" data-testid="subscription-cli-notice">
                    {subNotice}
                  </p>
                )}
              </div>
            </section>
          </div>

          <BudgetGuardCard
            budget={budgetGuard}
            {...(onSaveBudgetGuard ? { onSave: onSaveBudgetGuard } : {})}
            compact
            className="settings-span-all"
          />

          {subModalItem && (
            <div className="overlay">
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="sub-risk-h"
                className="dialog"
                data-testid="subscription-risk-dialog"
              >
                <h2 id="sub-risk-h">{subModalItem.riskTitle}</h2>
                <p className="notice">{subModalItem.officialAlternative}</p>
                <ul>
                  {subModalItem.riskBullets.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
                <p className="muted" style={{ marginTop: '8px' }}>
                  <strong>隔离边界：</strong>
                  {subModalItem.isolationHonesty}
                </p>
                <label
                  className="row"
                  style={{ marginTop: '12px', gap: '8px', alignItems: 'flex-start', flexWrap: 'nowrap', cursor: 'pointer' }}
                >
                  <input
                    type="checkbox"
                    data-testid="subscription-risk-ack"
                    style={{ width: 'auto', flex: '0 0 auto', marginTop: '4px' }}
                    checked={subRiskChecked}
                    onChange={(e) => setSubRiskChecked(e.target.checked)}
                  />
                  <span>我已阅读并理解上述条款冲突与隔离边界，自愿启用「{subModalItem.name}」并自行承担账号与额度风险</span>
                </label>
                {subError && (
                  <p className="error" style={{ marginTop: '8px' }} data-testid="subscription-risk-error">
                    {subError}
                  </p>
                )}
                <div className="row" style={{ marginTop: '12px', gap: '8px' }}>
                  <button
                    type="button"
                    data-testid="subscription-risk-confirm"
                    disabled={!subRiskChecked || subBusyId === subModalItem.id}
                    onClick={async () => {
                      if (!onEnableSubscriptionCli) return;
                      setSubBusyId(subModalItem.id);
                      setSubError(null);
                      setSubNotice(null);
                      try {
                        const res = await onEnableSubscriptionCli({
                          cliId: subModalItem.id,
                          riskAck: subRiskChecked,
                          model: (subModels[subModalItem.id] ?? subModalItem.model).trim() || undefined,
                        });
                        if (!res.ok) {
                          setSubError(res.message);
                          return;
                        }
                        setSubModalItem(null);
                        setSubRiskChecked(false);
                        setSubNotice(res.message);
                      } catch (err) {
                        setSubError(err instanceof Error ? err.message : '启用失败');
                      } finally {
                        setSubBusyId(null);
                      }
                    }}
                  >
                    {subBusyId === subModalItem.id ? '检测并启用中…' : '确认风险，检测并启用'}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    data-testid="subscription-risk-cancel"
                    onClick={() => {
                      setSubModalItem(null);
                      setSubRiskChecked(false);
                      setSubError(null);
                    }}
                  >
                    取消
                  </button>
                </div>
              </div>
            </div>
          )}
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
