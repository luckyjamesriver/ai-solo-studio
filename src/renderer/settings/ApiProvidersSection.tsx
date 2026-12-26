import { useEffect, useState, type FormEvent } from 'react';
import type {
  ApiProviderPreset,
  GlobalAiSettingsView,
  ProviderProfileView,
  SaveProviderProfileResult,
} from '../api.js';

export interface ApiProvidersSectionProps {
  uid: string;
  aiSettings: GlobalAiSettingsView | null;
  roleBusy: boolean;
  onQuickAssignRole: (role: 'chief' | 'reviewer' | 'executor', channelId: string, label: string) => Promise<void>;
  onResetRolesDirty: () => void;
  onSaveAndTestProvider?: (input: {
    id?: string;
    presetId: string;
    label?: string;
    endpoint: string;
    model: string;
    secret?: string;
  }) => Promise<SaveProviderProfileResult>;
  onDeleteProviderProfile?: (id: string) => Promise<GlobalAiSettingsView>;
  onFetchProviderModels?: (input: {
    presetId: string;
    endpoint: string;
    secret?: string;
    savedId?: string;
  }) => Promise<{ ok: boolean; models?: string[]; message?: string }>;
  canAssignRoles: boolean;
  canAssignExecutor: boolean;
}

export function ApiProvidersSection({
  uid,
  aiSettings,
  roleBusy,
  onQuickAssignRole,
  onResetRolesDirty,
  onSaveAndTestProvider,
  onDeleteProviderProfile,
  onFetchProviderModels,
  canAssignRoles,
  canAssignExecutor,
}: ApiProvidersSectionProps) {
  const providerModelListId = `${uid}-provider-models`;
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

  useEffect(() => {
    if (!providerEndpoint && selectedPreset?.defaultEndpoint) {
      setProviderEndpoint(selectedPreset.defaultEndpoint);
    }
  }, [providerEndpoint, selectedPreset?.defaultEndpoint]);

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

  return (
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
                  {p.available && canAssignRoles && (
                    <>
                      <button
                        type="button"
                        className="btn secondary"
                        disabled={roleBusy || aiSettings?.roles.chief === chId}
                        data-testid={`provider-set-chief-${p.id}`}
                        onClick={() => {
                          setProviderError(null);
                          void onQuickAssignRole('chief', chId, displayLabel);
                        }}
                      >
                        {aiSettings?.roles.chief === chId ? '当前首席' : '设为首席'}
                      </button>
                      <button
                        type="button"
                        className="btn secondary"
                        disabled={roleBusy || aiSettings?.roles.reviewer === chId}
                        data-testid={`provider-set-reviewer-${p.id}`}
                        onClick={() => {
                          setProviderError(null);
                          void onQuickAssignRole('reviewer', chId, displayLabel);
                        }}
                      >
                        {aiSettings?.roles.reviewer === chId ? '当前复核' : '设为复核'}
                      </button>
                    </>
                  )}
                  {p.executorReady && canAssignExecutor && (
                    <button
                      type="button"
                      className="btn secondary"
                      disabled={roleBusy || aiSettings?.defaultExecutor === chId}
                      data-testid={`provider-use-exec-${p.id}`}
                      onClick={() => {
                        setProviderError(null);
                        void onQuickAssignRole('executor', chId, displayLabel);
                      }}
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
                        onResetRolesDirty();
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
  );
}
