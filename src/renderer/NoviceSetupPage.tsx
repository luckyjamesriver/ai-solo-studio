import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type {
  BudgetGuardPatch,
  BudgetGuardStatus,
  CheckState,
  GlobalAiSettingsView,
  NoviceEnvSummary,
  ProviderProfileView,
  SaveProviderProfileResult,
  TypeAToolSource,
} from './api.js';
import { BudgetGuardCard } from './BudgetGuardCard.js';
import {
  DEEPSEEK_API_ENDPOINT,
  DEEPSEEK_PLATFORM_URL,
  validateApprovedExternalUrl,
} from './externalServices.js';

const platformCheck = validateApprovedExternalUrl(DEEPSEEK_PLATFORM_URL);
if (!platformCheck.ok) {
  throw new Error(`DeepSeek 开放平台地址校验失败：${platformCheck.reason}`);
}
const endpointCheck = validateApprovedExternalUrl(DEEPSEEK_API_ENDPOINT);
if (!endpointCheck.ok) {
  throw new Error(`DeepSeek 接口地址校验失败：${endpointCheck.reason}`);
}

export interface NoviceSetupPageProps {
  summary: NoviceEnvSummary | null;
  aiSettings: GlobalAiSettingsView | null;
  budget: BudgetGuardStatus | null;
  refreshing?: boolean;
  error?: string | null;
  notice?: string | null;
  onRefresh: () => Promise<void> | void;
  onStartWizard?: () => void;
  onCreateBlankSite?: () => void;
  onSwitchToPro: () => void;
  onOpenAdvancedSettings: () => void;
  onSaveAndTestProvider: (input: {
    id?: string;
    presetId: string;
    label?: string;
    endpoint: string;
    model: string;
    secret?: string;
  }) => Promise<SaveProviderProfileResult>;
  onSaveDefaultExecutor: (id: string) => Promise<GlobalAiSettingsView>;
  onSaveBudget: (patch: BudgetGuardPatch) => Promise<BudgetGuardStatus>;
}

function sourceBadgeLabel(source: TypeAToolSource): string {
  if (source === 'bundled') return '应用内置便携';
  if (source === 'host') return '本机已安装';
  return '未找到';
}

function stateTagMeta(state: CheckState): { cls: string; label: string } {
  if (state === 'pass') return { cls: 'tag ok', label: '就绪' };
  if (state === 'fail') return { cls: 'tag warn', label: '未就绪' };
  return { cls: 'tag warn', label: '待确认' };
}

export function resolveReadyDeepSeekProfile(
  aiSettings: GlobalAiSettingsView | null,
  lastConnectedProfile: ProviderProfileView | null,
): ProviderProfileView | null {
  const profiles = aiSettings?.providerProfiles ?? [];
  return (
    profiles.find(
      (p) => p.presetId === 'deepseek' && p.model === 'deepseek-chat' && p.configured && p.available && p.executorReady,
    ) ??
    profiles.find((p) => p.presetId === 'deepseek' && p.configured && p.available && p.executorReady) ??
    (lastConnectedProfile?.executorReady ? lastConnectedProfile : null)
  );
}

export interface NoviceDeepSeekConnectContext {
  secretDraft: string;
  existingProfileId?: string;
  connecting: boolean;
  connectingRef: { current: boolean };
  mountedRef: { current: boolean };
  onSaveAndTestProvider: NoviceSetupPageProps['onSaveAndTestProvider'];
  onSaveDefaultExecutor: NoviceSetupPageProps['onSaveDefaultExecutor'];
  onRefresh: NoviceSetupPageProps['onRefresh'];
  setConnecting: (v: boolean) => void;
  setConnectError: (v: string | null) => void;
  setConnectNotice: (v: string | null) => void;
  setSecretDraft: (v: string) => void;
  onProfileConnected: (profile: ProviderProfileView) => void;
}

export async function runNoviceDeepSeekConnect(ctx: NoviceDeepSeekConnectContext): Promise<void> {
  if (ctx.connecting || ctx.connectingRef.current) return;
  const trimmed = ctx.secretDraft.trim();
  if (!trimmed) {
    ctx.setConnectError('请先粘贴从 DeepSeek 开放平台复制的密钥，再点击「验证并连接」。');
    ctx.setConnectNotice(null);
    return;
  }

  ctx.connectingRef.current = true;
  ctx.setConnecting(true);
  ctx.setConnectError(null);
  ctx.setConnectNotice(null);
  try {
    const res = await ctx.onSaveAndTestProvider({
      ...(ctx.existingProfileId ? { id: ctx.existingProfileId } : {}),
      presetId: 'deepseek',
      endpoint: DEEPSEEK_API_ENDPOINT,
      model: 'deepseek-chat',
      secret: trimmed,
    });
    if (!ctx.mountedRef.current) return;
    if (!res.ok) {
      ctx.setConnectError(res.message);
      return;
    }
    ctx.setSecretDraft('');
    ctx.onProfileConnected(res.profile);
    if (res.profile.executorReady) {
      let defaultExecError: string | null = null;
      try {
        await ctx.onSaveDefaultExecutor(`api:${res.profile.id}`);
      } catch (execErr) {
        const detail = execErr instanceof Error && execErr.message ? `（${execErr.message}）` : '';
        defaultExecError = `DeepSeek 已连通，但设为默认执行者失败${detail}`;
      } finally {
        await ctx.onRefresh();
      }
      if (!ctx.mountedRef.current) return;
      if (defaultExecError) {
        ctx.setConnectError(defaultExecError);
      } else {
        ctx.setConnectNotice(
          `DeepSeek（deepseek-chat）已连接并自动设为默认执行者${res.profile.last4 ? `（密钥尾号 ${res.profile.last4}）` : ''}。`,
        );
      }
    } else {
      await ctx.onRefresh();
      if (!ctx.mountedRef.current) return;
      ctx.setConnectError(res.message || '密钥已验证，但当前模型未通过自动改码能力测试，无法自动设为默认执行者。');
    }
  } catch (err) {
    if (!ctx.mountedRef.current) return;
    ctx.setConnectError(err instanceof Error ? err.message : '连接验证失败，请检查网络与密钥后重试。');
  } finally {
    ctx.connectingRef.current = false;
    if (ctx.mountedRef.current) {
      ctx.setConnecting(false);
    }
  }
}

/**
 * 新手建站模式 N1 引导页（AISS-N1B 模块 B）：
 * 面向零代码新手，全大白话呈现三类运行环境体检、DeepSeek 3 步开通向导与本地预算保护卡片。
 */
export function NoviceSetupPage({
  summary,
  aiSettings,
  budget,
  refreshing = false,
  error = null,
  notice = null,
  onRefresh,
  onStartWizard,
  onCreateBlankSite,
  onSwitchToPro,
  onOpenAdvancedSettings,
  onSaveAndTestProvider,
  onSaveDefaultExecutor,
  onSaveBudget,
}: NoviceSetupPageProps) {
  const uid = useId();
  const tierHeadingId = `${uid}-tier-h`;
  const deepseekHeadingId = `${uid}-deepseek-h`;
  const secretInputId = `${uid}-deepseek-secret`;

  const [secretDraft, setSecretDraft] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [connectNotice, setConnectNotice] = useState<string | null>(null);
  const [lastConnected, setLastConnected] = useState<{
    profile: ProviderProfileView;
    aiSettingsSnapshot: GlobalAiSettingsView | null;
  } | null>(null);
  const mountedRef = useRef(true);
  const connectingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setLastConnected((cur) => (cur && cur.aiSettingsSnapshot !== aiSettings ? null : cur));
  }, [aiSettings]);

  const profiles = aiSettings?.providerProfiles ?? [];
  const existingDeepSeekChat = profiles.find(
    (p) => p.presetId === 'deepseek' && p.model === 'deepseek-chat',
  );
  const activeLastConnectedProfile =
    lastConnected && lastConnected.aiSettingsSnapshot === aiSettings ? lastConnected.profile : null;
  const readyDeepSeekProfile = resolveReadyDeepSeekProfile(aiSettings, activeLastConnectedProfile);

  const deepseekConnected = Boolean(readyDeepSeekProfile || summary?.primaryChannel.ready);
  const deepseekLast4 = readyDeepSeekProfile?.last4 ?? null;
  const isReady = Boolean(summary?.readyForNovice);

  const handleConnectDeepSeek = async (e: FormEvent) => {
    e.preventDefault();
    await runNoviceDeepSeekConnect({
      secretDraft,
      ...(existingDeepSeekChat ? { existingProfileId: existingDeepSeekChat.id } : {}),
      connecting,
      connectingRef,
      mountedRef,
      onSaveAndTestProvider,
      onSaveDefaultExecutor,
      onRefresh,
      setConnecting,
      setConnectError,
      setConnectNotice,
      setSecretDraft,
      onProfileConnected: (profile) => {
        setLastConnected({ profile, aiSettingsSnapshot: aiSettings });
      },
    });
  };

  return (
    <main className="main" data-testid="novice-setup-page" aria-label="新手建站准备">
      <div className="row sb">
        <div>
          <h1>新手建站准备</h1>
          <p className="lede">无需打开命令行，检查本机基础环境并连接 AI 后即可开始建站。</p>
        </div>
        <div className="row">
          <button
            type="button"
            className="secondary"
            data-testid="novice-refresh-env"
            disabled={refreshing}
            onClick={() => {
              setLastConnected(null);
              void onRefresh();
            }}
          >
            {refreshing ? '体检中…' : '重新体检'}
          </button>
          <button
            type="button"
            className="secondary"
            data-testid="novice-switch-pro"
            onClick={onSwitchToPro}
          >
            切换到专业工作台
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className="error" data-testid="app-error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="notice" data-testid="notice">
          {notice}
        </p>
      )}

      <section
        className={`box novice-banner${isReady ? ' novice-banner-ready' : ' wbox'}`}
        data-testid="novice-ready-banner"
        data-ready={String(isReady)}
      >
        <div className="row sb">
          <div className="row">
            <span className={isReady ? 'tag ok' : 'tag warn'}>
              {!summary ? '检测中' : isReady ? '已就绪' : '待准备'}
            </span>
            <strong>
              {!summary
                ? '正在检查你的电脑环境与 AI 连接状态…'
                : isReady
                  ? '环境已就绪，AI 已连接'
                  : '还需完成以下准备'}
            </strong>
          </div>
          <div className="row">
            {onCreateBlankSite && (
              <button
                type="button"
                className={isReady ? 'secondary' : ''}
                data-testid="novice-create-blank-site"
                onClick={onCreateBlankSite}
              >
                离线直接建一个新站
              </button>
            )}
            {onStartWizard && (
              <button
                type="button"
                className={!isReady && onCreateBlankSite ? 'secondary' : ''}
                data-testid="novice-start-wizard"
                onClick={onStartWizard}
              >
                下一步：开始填写建站需求
              </button>
            )}
          </div>
        </div>
        {summary?.capabilityMatrix && (
          <div className="stack-tight" data-testid="novice-capability-matrix" style={{ marginTop: '10px' }}>
            <strong>按使用阶段分开报告（无需先配齐全部服务）：</strong>
            <div className="stack-tight">
              <div className="item" data-testid="novice-cap-create">
                <div className="grow">
                  <strong>{summary.capabilityMatrix.createProject.whenNeededLabel} · {summary.capabilityMatrix.createProject.title}</strong>
                  <div className="muted">{summary.capabilityMatrix.createProject.whatWorksNow}</div>
                  {summary.capabilityMatrix.createProject.missingImpact && (
                    <div className="error">{summary.capabilityMatrix.createProject.missingImpact}</div>
                  )}
                </div>
                <span className={summary.capabilityMatrix.createProject.ready ? 'tag ok' : 'tag warn'}>
                  {summary.capabilityMatrix.createProject.statusLabel}
                </span>
              </div>
              <div className="item" data-testid="novice-cap-ai-text">
                <div className="grow">
                  <strong>{summary.capabilityMatrix.aiText.whenNeededLabel} · {summary.capabilityMatrix.aiText.title}</strong>
                  <div className="muted">{summary.capabilityMatrix.aiText.whatWorksNow}</div>
                </div>
                <span className={summary.capabilityMatrix.aiText.ready ? 'tag ok' : 'tag'}>
                  {summary.capabilityMatrix.aiText.statusLabel}
                </span>
              </div>
              <div className="item" data-testid="novice-cap-ai-vision">
                <div className="grow">
                  <strong>{summary.capabilityMatrix.aiVision.whenNeededLabel} · {summary.capabilityMatrix.aiVision.title}</strong>
                  <div className="muted">{summary.capabilityMatrix.aiVision.whatWorksNow}</div>
                </div>
                <span className={summary.capabilityMatrix.aiVision.ready ? 'tag ok' : 'tag'}>
                  {summary.capabilityMatrix.aiVision.statusLabel}
                </span>
              </div>
              <div className="item" data-testid="novice-cap-online-publish">
                <div className="grow">
                  <strong>{summary.capabilityMatrix.onlinePublish.whenNeededLabel} · {summary.capabilityMatrix.onlinePublish.title}</strong>
                  <div className="muted">{summary.capabilityMatrix.onlinePublish.whatWorksNow}</div>
                </div>
                <span className={summary.capabilityMatrix.onlinePublish.ready ? 'tag ok' : 'tag'}>
                  {summary.capabilityMatrix.onlinePublish.statusLabel}
                </span>
              </div>
            </div>
          </div>
        )}
        {summary && summary.guidance.length > 0 && (
          <ul className="novice-guidance-list">
            {summary.guidance.map((tip) => (
              <li key={tip}>{tip}</li>
            ))}
          </ul>
        )}
      </section>

      <section className="box" data-testid="novice-tier-health" aria-labelledby={tierHeadingId}>
        <h2 id={tierHeadingId}>三类运行环境体检</h2>
        {!summary ? (
          <p className="muted">正在核对基础工具、磁盘空间、本地预览端口与云端 AI 通道…</p>
        ) : (
          <div className="stack">
            <div className="novice-tier-block" data-testid="novice-tier-a">
              <div className="row sb">
                <strong>第一类：基础运行环境（自动准备，无需手动安装）</strong>
                <span className={stateTagMeta(summary.tiers.typeA.state).cls}>
                  {stateTagMeta(summary.tiers.typeA.state).label}
                </span>
              </div>

              {summary.tiers.typeA.tools.map((tool) => {
                const tag = stateTagMeta(tool.state);
                return (
                  <div className="item" key={tool.id} data-testid={`novice-tool-${tool.id}`}>
                    <div className="grow">
                      <strong>{tool.label}</strong>
                      {tool.version && <span className="muted"> · v{tool.version.replace(/^v/i, '')}</span>}
                      {tool.state !== 'pass' && tool.advice && <div className="muted">{tool.advice}</div>}
                    </div>
                    <span className="tag" data-testid={`novice-tool-source-${tool.id}`}>
                      {sourceBadgeLabel(tool.source)}
                    </span>
                    <span className={tag.cls}>{tag.label}</span>
                  </div>
                );
              })}

              <div className="item" data-testid="novice-disk-status">
                <div className="grow">
                  <strong>磁盘空间</strong>
                  <div className="muted">{summary.tiers.typeA.system.diskNote}</div>
                </div>
                <span className={stateTagMeta(summary.tiers.typeA.system.diskStatus).cls}>
                  {stateTagMeta(summary.tiers.typeA.system.diskStatus).label}
                </span>
              </div>

              <div className="item" data-testid="novice-port-status">
                <div className="grow">
                  <strong>本地预览端口</strong>
                  <div className="muted">{summary.tiers.typeA.system.previewPorts.note}</div>
                </div>
                <span className={stateTagMeta(summary.tiers.typeA.system.previewPorts.status).cls}>
                  {stateTagMeta(summary.tiers.typeA.system.previewPorts.status).label}
                </span>
              </div>
            </div>

            <div className="novice-tier-block" data-testid="novice-tier-c">
              <div className="row sb">
                <strong>第三类：云端 AI 通道（免本地配置，推荐主选）</strong>
                <span className={stateTagMeta(summary.tiers.typeC.state).cls}>
                  {summary.tiers.typeC.state === 'pass' ? '已连通' : stateTagMeta(summary.tiers.typeC.state).label}
                </span>
              </div>
              <div className="item">
                <div className="grow">
                  <strong>主选通道：{summary.tiers.typeC.primaryChannel.label}</strong>
                  <div className="muted">{summary.tiers.typeC.note}</div>
                </div>
                <span className={summary.tiers.typeC.primaryChannel.ready ? 'tag ok' : 'tag warn'}>
                  {summary.tiers.typeC.primaryChannel.ready ? '已连接' : '待连接'}
                </span>
              </div>
              <div className="muted">
                已就绪云端通道：{summary.tiers.typeC.readyChannelCount} 个
                {summary.tiers.typeC.advancedConfiguredCount > 0
                  ? `（含 ${summary.tiers.typeC.advancedConfiguredCount} 个其他云端通道）`
                  : ''}
              </div>
            </div>

            <details className="novice-fold" data-testid="novice-tier-b">
              <summary>第二类：外部 AI CLI 工具（高级可选项，默认无需安装）</summary>
              <div className="novice-fold-body">
                <div className="row sb">
                  <span>当前设备支持情况</span>
                  <span className={summary.tiers.typeB.platformSupport.supported ? 'tag ok' : 'tag warn'}>
                    {summary.tiers.typeB.platformSupport.supported ? '支持按需扩展' : '当前设备暂不开放'}
                  </span>
                </div>
                <p className="muted">{summary.tiers.typeB.platformSupport.reason}</p>
                <p className="muted">
                  外部 CLI 为高级可选项，受 SHA-256 完整性校验保护；新手直接配置下方云端 DeepSeek 即可完整体验建站流程。
                </p>
              </div>
            </details>
          </div>
        )}
      </section>

      <section className="box" data-testid="novice-deepseek-card" aria-labelledby={deepseekHeadingId}>
        <div className="row sb">
          <div>
            <h2 id={deepseekHeadingId}>默认主选 AI 接入：DeepSeek（deepseek-chat）</h2>
            <p className="muted">国内直连、按量计费成本低，完成以下 3 步即可连接 AI 开始建站。</p>
          </div>
          {deepseekConnected && (
            <span className="tag ok" data-testid="novice-deepseek-connected">
              DeepSeek（deepseek-chat）已连接{deepseekLast4 ? ` · 尾号 ${deepseekLast4}` : ''}
            </span>
          )}
        </div>

        <ol className="novice-steps">
          <li>
            前往 DeepSeek 开放平台{' '}
            <a href={DEEPSEEK_PLATFORM_URL} target="_blank" rel="noreferrer noopener">
              {DEEPSEEK_PLATFORM_URL}
            </a>{' '}
            注册账号并充值小额体验金。
          </li>
          <li>在「API Keys」页面新建一个密钥并复制。</li>
          <li>将密钥粘贴至下方输入框并点击「验证并连接」（密钥仅经系统钥匙串加密保存，不会写入你的项目代码）。</li>
        </ol>

        <form onSubmit={handleConnectDeepSeek} noValidate aria-labelledby={deepseekHeadingId} className="novice-connect-form">
          <label htmlFor={secretInputId}>
            <strong>DeepSeek 密钥</strong>
          </label>
          <div className="row novice-connect-row">
            <input
              id={secretInputId}
              name="deepseekSecret"
              type="password"
              autoComplete="off"
              spellCheck={false}
              data-testid="novice-deepseek-key"
              value={secretDraft}
              disabled={connecting}
              placeholder="粘贴从 DeepSeek 开放平台复制的密钥（sk-...）"
              onChange={(e) => {
                setSecretDraft(e.target.value);
                if (connectError) setConnectError(null);
              }}
              className="grow"
            />
            <button type="submit" disabled={connecting} data-testid="novice-deepseek-connect">
              {connecting ? '正在验证连接…' : '验证并连接'}
            </button>
          </div>

          {connectError && (
            <p role="alert" className="error" data-testid="novice-deepseek-error">
              {connectError}
            </p>
          )}
          {connectNotice && (
            <p role="status" className="muted" data-testid="novice-deepseek-notice">
              {connectNotice}
            </p>
          )}
        </form>

        <details className="novice-fold novice-advanced-fold" data-testid="novice-advanced-ai">
          <summary>其他 AI 厂商与本机订阅 CLI（高级设置）</summary>
          <div className="novice-fold-body">
            <p className="muted">
              如果你需要使用 OpenAI、Anthropic（Claude）、Google Gemini 等其他云端 AI，或启用本机已订阅的 CLI 工具，可前往高级设置统一管理。
            </p>
            <div>
              <button
                type="button"
                className="secondary"
                data-testid="novice-open-advanced-settings"
                onClick={onOpenAdvancedSettings}
              >
                前往「设置 → AI 与角色」
              </button>
            </div>
          </div>
        </details>
      </section>

      <BudgetGuardCard budget={budget} onSave={onSaveBudget} />
    </main>
  );
}
