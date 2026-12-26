import { useState } from 'react';
import type {
  GlobalAiSettingsView,
  SubscriptionCliView,
  SubscriptionEnableInput,
  SubscriptionEnableResult,
} from '../api.js';

export interface SubscriptionClisSectionProps {
  uid: string;
  aiSettings: GlobalAiSettingsView | null;
  codex: { ok: boolean; label: string; detail: string };
  roleBusy: boolean;
  canAssignRoles: boolean;
  canAssignExecutor: boolean;
  onQuickAssignRole: (role: 'chief' | 'reviewer' | 'executor', channelId: string, label: string) => Promise<void>;
  onAfterDisableCli: (updated: GlobalAiSettingsView) => void;
  onEnableSubscriptionCli?: (input: SubscriptionEnableInput) => Promise<SubscriptionEnableResult>;
  onDisableSubscriptionCli?: (id: string) => Promise<GlobalAiSettingsView>;
}

export function SubscriptionClisSection({
  uid,
  aiSettings,
  codex,
  roleBusy,
  canAssignRoles,
  canAssignExecutor,
  onQuickAssignRole,
  onAfterDisableCli,
  onEnableSubscriptionCli,
  onDisableSubscriptionCli,
}: SubscriptionClisSectionProps) {
  const [subModels, setSubModels] = useState<Record<string, string>>({});
  const [subModalItem, setSubModalItem] = useState<SubscriptionCliView | null>(null);
  const [subRiskChecked, setSubRiskChecked] = useState(false);
  const [subBusyId, setSubBusyId] = useState<string | null>(null);
  const [subError, setSubError] = useState<string | null>(null);
  const [subNotice, setSubNotice] = useState<string | null>(null);

  return (
    <>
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
                {canAssignRoles && (
                  <>
                    <button
                      type="button"
                      className="secondary"
                      disabled={roleBusy || aiSettings?.roles.chief === 'codex'}
                      data-testid="codex-set-chief"
                      onClick={() => {
                        setSubError(null);
                        void onQuickAssignRole('chief', 'codex', 'Codex（本机）');
                      }}
                    >
                      {aiSettings?.roles.chief === 'codex' ? '当前首席' : '设为首席'}
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={roleBusy || aiSettings?.roles.reviewer === 'codex'}
                      data-testid="codex-set-reviewer"
                      onClick={() => {
                        setSubError(null);
                        void onQuickAssignRole('reviewer', 'codex', 'Codex（本机）');
                      }}
                    >
                      {aiSettings?.roles.reviewer === 'codex' ? '当前复核' : '设为复核'}
                    </button>
                  </>
                )}
                {canAssignExecutor && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={roleBusy || aiSettings?.defaultExecutor === 'codex'}
                    data-testid="codex-set-exec"
                    onClick={() => {
                      setSubError(null);
                      void onQuickAssignRole('executor', 'codex', 'Codex（本机）');
                    }}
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
                          {s.executorReady && canAssignRoles && (
                            <>
                              <button
                                type="button"
                                className="secondary"
                                data-testid={`sub-cli-set-chief-${s.id}`}
                                disabled={aiSettings?.roles.chief === chId || roleBusy}
                                onClick={() => {
                                  setSubError(null);
                                  void onQuickAssignRole('chief', chId, displayLabel);
                                }}
                              >
                                {aiSettings?.roles.chief === chId ? '当前首席' : '设为首席'}
                              </button>
                              <button
                                type="button"
                                className="secondary"
                                data-testid={`sub-cli-set-reviewer-${s.id}`}
                                disabled={aiSettings?.roles.reviewer === chId || roleBusy}
                                onClick={() => {
                                  setSubError(null);
                                  void onQuickAssignRole('reviewer', chId, displayLabel);
                                }}
                              >
                                {aiSettings?.roles.reviewer === chId ? '当前复核' : '设为复核'}
                              </button>
                            </>
                          )}
                          {canAssignExecutor && s.executorReady && (
                            <button
                              type="button"
                              className="secondary"
                              data-testid={`sub-cli-set-default-${s.id}`}
                              disabled={aiSettings?.defaultExecutor === chId || roleBusy}
                              onClick={() => {
                                setSubError(null);
                                void onQuickAssignRole('executor', chId, displayLabel);
                              }}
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
                              setSubBusyId(s.id);
                              setSubError(null);
                              setSubNotice(null);
                              try {
                                const updated = await onDisableSubscriptionCli(s.id);
                                onAfterDisableCli(updated);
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
    </>
  );
}
