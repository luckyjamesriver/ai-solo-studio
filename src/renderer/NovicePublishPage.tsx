import { runGuardedAsyncAction } from './novice/guarded-action.js';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  studio,
  type CloudflareConfigView,
  type NovicePublishStateView,
  type OpenProjectSummary,
  type PublishDeployCloudflareResult,
  type PublishExportStaticZipResult,
  type PublishRollbackInput,
  type PublishRollbackResult,
} from './api.js';
import { DnsProbeCard } from './DnsProbeCard.js';
import { PublishPreflightCard } from './PublishPreflightCard.js';
import { RevertTaxonomyCard } from './RevertTaxonomyCard.js';
import { MaintenancePromoPanel } from './novice/MaintenancePromoPanel.js';

export type PublishActiveAction =
  | 'idle'
  | 'preflight'
  | 'save_cf_config'
  | 'clear_cf_config'
  | 'deploy_cf'
  | 'export_zip'
  | 'save_domain'
  | 'probe_dns'
  | 'rollback';

export interface GuardedPublishActionContext<T> {
  busyRef: { current: boolean };
  seqRef: { current: number };
  mountedRef: { current: boolean };
  action: PublishActiveAction;
  setActiveAction: (action: PublishActiveAction) => void;
  setError: (v: string | null) => void;
  setNotice?: (v: string | null) => void;
  run: () => Promise<T>;
  onSuccess: (result: T) => void;
  onSettled?: () => void;
}

export async function runGuardedPublishAction<T>(
  ctx: GuardedPublishActionContext<T>,
): Promise<T | null> {
  return runGuardedAsyncAction({
    ...ctx,
    setBusy: (busy) => ctx.setActiveAction(busy ? ctx.action : 'idle'),
  });
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export interface NovicePublishPageProps {
  projectId: string | null;
  projects: OpenProjectSummary[];
  disclosureAccepted: boolean;
  initialState?: NovicePublishStateView | null;
  onSelectProject: (projectId: string) => void;
  onChooseProject: () => void;
  onBackToDemo: (projectId: string) => void;
  onOpenDisclosure: () => void;
  onOpenProjectBoard?: (projectId: string) => void;
}

/**
 * 新手发布网站（AISS-N4B）：
 * 独立于本地代码保存与双轨验收，统一串联 发布前体检 检查、地区合规分流指引、
 * Cloudflare Pages 加密凭证与二次确认部署、导出 ZIP保底、真实三态 DNS 探测与四维回退。
 */
export function NovicePublishPage({
  projectId,
  projects,
  disclosureAccepted,
  initialState = null,
  onSelectProject,
  onChooseProject,
  onBackToDemo,
  onOpenDisclosure,
  onOpenProjectBoard,
}: NovicePublishPageProps) {
  const effectiveProjectId = projectId ?? projects[0]?.id ?? null;

  const [state, setState] = useState<NovicePublishStateView | null>(initialState);
  const [loading, setLoading] = useState<boolean>(Boolean(effectiveProjectId) && initialState === null);
  const [activeAction, setActiveAction] = useState<PublishActiveAction>('idle');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Cloudflare Pages 凭证表单态（严禁使用敏感保留标识符）
  const [cfAccountInput, setCfAccountInput] = useState<string>(
    initialState?.cloudflareConfig.accountId ?? '',
  );
  const [cfProjectInput, setCfProjectInput] = useState<string>(
    initialState?.cloudflareProjectName ?? initialState?.cloudflareConfig.projectName ?? '',
  );
  const [cfTokenInput, setCfTokenInput] = useState<string>('');

  // Cloudflare Pages 二次确认部署面板态
  const [cfConfirmation, setCfConfirmation] = useState<{
    expectedAccountId: string;
    expectedProjectName: string;
    expectedCommitSha: string;
  } | null>(null);
  const [cfConfirmChecked, setCfConfirmChecked] = useState(false);
  const [lastDeployResult, setLastDeployResult] = useState<PublishDeployCloudflareResult | null>(
    null,
  );

  // 静态 ZIP 导出结果态
  const [lastZipResult, setLastZipResult] = useState<PublishExportStaticZipResult | null>(null);

  // 回退结果态
  const [lastRollbackResult, setLastRollbackResult] = useState<PublishRollbackResult | null>(null);

  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  const seqRef = useRef(0);

  const busy = activeAction !== 'idle';

  const applyLoadedState = useCallback((next: NovicePublishStateView) => {
    setState(next);
    setCfAccountInput((cur) => cur || next.cloudflareConfig.accountId);
    setCfProjectInput((cur) => cur || next.cloudflareProjectName || next.cloudflareConfig.projectName);
  }, []);

  const refreshState = useCallback(async () => {
    if (!effectiveProjectId) {
      seqRef.current += 1;
      setState(null);
      setLoading(false);
      return;
    }
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    try {
      const next = await studio().publishGetState(effectiveProjectId);
      if (!mountedRef.current || seqRef.current !== seq) return;
      applyLoadedState(next);
    } catch (err) {
      if (mountedRef.current && seqRef.current === seq) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current && seqRef.current === seq) {
        setLoading(false);
      }
    }
  }, [effectiveProjectId, applyLoadedState]);

  const gateUnlocked = Boolean(
    state && !state.specSyncRequired && state.publishUnlocked && state.demoStage === 'demo_3_candidate',
  );
  const preflightReady = state?.lastPreflight?.status === 'ready';
  const canExportZip = gateUnlocked && preflightReady && !busy;
  /** 单一规范解析部署目标项目名：输入框非空时优先，否则回落后端已解析的本项目目标（与后端 PublishStore 口径完全一致） */
  const resolvedDeployProjectName = (
    cfProjectInput.trim() ||
    state?.cloudflareProjectName ||
    state?.cloudflareConfig.projectName ||
    ''
  ).toLowerCase();
  const accountId = state?.cloudflareConfig.accountId;
  const checkedCommitSha = state?.lastPreflight?.checkedCommitSha;
  const showCfConfirm = cfConfirmation !== null &&
    cfConfirmation.expectedAccountId === accountId &&
    cfConfirmation.expectedProjectName === resolvedDeployProjectName &&
    cfConfirmation.expectedCommitSha === checkedCommitSha;
  const cfDeployEligible =
    gateUnlocked &&
    preflightReady &&
    Boolean(state?.cloudflareConfig.available && checkedCommitSha && accountId) &&
    cfAccountInput.trim().toLowerCase() === accountId && !cfTokenInput.trim() &&
    Boolean(resolvedDeployProjectName) &&
    disclosureAccepted;
  const canDeployCloudflare = cfDeployEligible && !busy;

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!cfDeployEligible || !showCfConfirm) {
      setCfConfirmation(null);
      setCfConfirmChecked(false);
    }
  }, [cfDeployEligible, showCfConfirm]);

  useLayoutEffect(() => {
    seqRef.current += 1;
    busyRef.current = false;
    setActiveAction('idle');
    setError(null);
    setNotice(null);
    setCfTokenInput('');
    setCfConfirmation(null);
    setCfConfirmChecked(false);
    setLastDeployResult(null);
    setLastZipResult(null);
    setLastRollbackResult(null);
    if (initialState !== null) {
      setCfAccountInput(initialState.cloudflareConfig.accountId);
      setCfProjectInput(
        initialState.cloudflareProjectName ?? initialState.cloudflareConfig.projectName,
      );
      applyLoadedState(initialState);
      setLoading(false);
      return;
    }
    setState(null);
    setCfAccountInput('');
    setCfProjectInput('');
    void refreshState();
  }, [effectiveProjectId, initialState, applyLoadedState, refreshState]);

  const handleRunPreflight = async () => {
    if (!effectiveProjectId) return;
    setCfConfirmation(null);
    setCfConfirmChecked(false);
    await runGuardedPublishAction({
      busyRef,
      seqRef,
      mountedRef,
      action: 'preflight',
      setActiveAction,
      setError,
      setNotice,
      run: () => studio().publishRunPreflight(effectiveProjectId),
      onSuccess: (res) => {
        setState(res.state);
        setNotice(
          res.preflight.status === 'ready'
            ? '8 项检查全部通过。可以选择在线发布或导出网站压缩包。'
            : `发布前体检发现 ${res.preflight.blockingReasons.length} 项待解决的问题，请按下方建议处理后重试。`,
        );
      },
    });
  };

  const handleSaveCloudflareConfig = async (verify: boolean) => {
    if (!effectiveProjectId) return;
    setCfConfirmation(null);
    setCfConfirmChecked(false);
    await runGuardedPublishAction({
      busyRef,
      seqRef,
      mountedRef,
      action: 'save_cf_config',
      setActiveAction,
      setError,
      setNotice,
      run: async () => {
        const res = await studio().publishSaveCloudflareConfig({
          accountId: cfAccountInput.trim(),
          projectName: cfProjectInput.trim(),
          ...(cfTokenInput.trim() ? { token: cfTokenInput.trim() } : {}),
          verify,
        });
        if (!res.ok) {
          throw new Error(res.message);
        }
        const refreshed = await studio().publishGetState(effectiveProjectId);
        return { message: res.message, state: refreshed, config: res.config };
      },
      onSuccess: (res) => {
        setState(res.state);
        setCfAccountInput(res.config.accountId);
        setCfProjectInput(res.config.projectName);
        setCfTokenInput('');
        setNotice(res.message);
      },
    });
  };

  const handleClearCloudflareConfig = async () => {
    if (!effectiveProjectId) return;
    setCfConfirmation(null);
    setCfConfirmChecked(false);
    await runGuardedPublishAction({
      busyRef,
      seqRef,
      mountedRef,
      action: 'clear_cf_config',
      setActiveAction,
      setError,
      setNotice,
      run: async (): Promise<{ cfg: CloudflareConfigView; state: NovicePublishStateView }> => {
        const cfg = await studio().publishClearCloudflareConfig();
        const refreshed = await studio().publishGetState(effectiveProjectId);
        return { cfg, state: refreshed };
      },
      onSuccess: (res) => {
        setState(res.state);
        setCfAccountInput('');
        setCfProjectInput('');
        setCfTokenInput('');
        setCfConfirmation(null);
        setCfConfirmChecked(false);
        setNotice('已清除本地加密保存的 Cloudflare Pages 凭证。');
      },
    });
  };

  const handleConfirmDeployCloudflare = async () => {
    if (!effectiveProjectId || !cfConfirmChecked || !cfDeployEligible || !showCfConfirm) return;
    await runGuardedPublishAction({
      busyRef,
      seqRef,
      mountedRef,
      action: 'deploy_cf',
      setActiveAction,
      setError,
      setNotice,
      run: () =>
        studio().publishDeployCloudflare(effectiveProjectId, {
          confirmDeploy: true,
          ...cfConfirmation,
          projectName: cfConfirmation.expectedProjectName,
        }),
      onSuccess: (res) => {
        setState(res.state);
        setLastDeployResult(res);
        setCfConfirmation(null);
        setCfConfirmChecked(false);
        setNotice(`网站已发布到 Cloudflare Pages，版本号为 ${res.release.releaseTag}。`);
      },
    });
  };

  const handleExportStaticZip = async () => {
    if (!effectiveProjectId) return;
    await runGuardedPublishAction({
      busyRef,
      seqRef,
      mountedRef,
      action: 'export_zip',
      setActiveAction,
      setError,
      setNotice,
      run: () => studio().publishExportStaticZip(effectiveProjectId),
      onSuccess: (res) => {
        setState(res.state);
        setLastZipResult(res);
        if (res.cancelled) {
          setNotice('你取消了 ZIP 导出，未写入文件，也未创建发布版本号。');
        } else if (res.archive && res.release) {
          setNotice(
            `已安全导出网站压缩包 ${res.archive.archiveName}，版本号为 ${res.release.releaseTag}。`,
          );
        }
      },
    });
  };

  const handleSaveDomain = async (customDomain: string | null) => {
    if (!effectiveProjectId) return;
    await runGuardedPublishAction({
      busyRef,
      seqRef,
      mountedRef,
      action: 'save_domain',
      setActiveAction,
      setError,
      setNotice,
      run: () =>
        studio().publishSaveDomain(effectiveProjectId, {
          customDomain,
          ...(cfProjectInput.trim() ? { projectName: cfProjectInput.trim() } : {}),
        }),
      onSuccess: (res) => {
        setState(res.state);
        setNotice(
          customDomain
            ? `已保存自定义域名 ${res.state.customDomain ?? customDomain} 并生成解析指引表。`
            : '已清除自定义域名绑定。',
        );
      },
    });
  };

  const handleProbeDns = async (opts: { customDomain?: string; checkHttps: boolean }) => {
    if (!effectiveProjectId) return;
    const targetProjectName = resolvedDeployProjectName || undefined;
    await runGuardedPublishAction({
      busyRef,
      seqRef,
      mountedRef,
      action: 'probe_dns',
      setActiveAction,
      setError,
      setNotice,
      run: () =>
        studio().publishProbeDns(effectiveProjectId, {
          ...(opts.customDomain ? { customDomain: opts.customDomain } : {}),
          ...(targetProjectName ? { projectName: targetProjectName } : {}),
          checkHttps: opts.checkHttps,
        }),
      onSuccess: (res) => {
        setState(res.state);
        setNotice(`域名检查完成：${res.probe.stateBadge}`);
      },
    });
  };

  const handleRollback = async (input: PublishRollbackInput): Promise<boolean> => {
    if (!effectiveProjectId) return false;
    const res = await runGuardedPublishAction({
      busyRef,
      seqRef,
      mountedRef,
      action: 'rollback',
      setActiveAction,
      setError,
      setNotice,
      run: () => studio().publishRollback(effectiveProjectId, input),
      onSuccess: (okRes) => {
        setState(okRes.state);
        setLastRollbackResult(okRes);
        setCfConfirmation(null);
        setCfConfirmChecked(false);
        setNotice(
          okRes.kind === 'code_tag'
            ? `已无损回退本地代码至 ${okRes.releaseTag}，机器验收已自动重置。`
            : `已回滚 Cloudflare Pages 线上部署至 ${okRes.deploymentId}。`,
        );
      },
    });
    return res !== null;
  };

  // 空态：未打开项目（严格零手填路径输入框）
  if (!effectiveProjectId) {
    return (
      <main className="main" data-testid="publish-no-project" aria-label="发布网站">
        <h1>发布网站与设置域名</h1>
        <section className="box stack">
          <strong>请先选择一个已通过自动检查和人工确认的建站项目</strong>
          <p className="muted">
            请用系统窗口选择网站所在的文件夹。
          </p>
          <div className="row">
            <button
              type="button"
              data-testid="publish-choose-project"
              onClick={onChooseProject}
            >
              选择项目文件夹
            </button>
          </div>
        </section>
      </main>
    );
  }

  const cfSaveCredentialsReady = Boolean(
    cfAccountInput.trim() &&
      cfProjectInput.trim() &&
      (state?.cloudflareConfig.hasToken || cfTokenInput.trim()),
  );

  return (
    <main className="main" data-testid="novice-publish-page" aria-label="发布网站">
      <div className="row sb">
        <div>
          <h1>发布网站与设置域名</h1>
          <p className="muted">
            保存在电脑上不会让网站上线。先完成验收和发布前体检，再阅读外发说明，最后确认上传。
          </p>
        </div>
        <div className="row">
          {projects.length > 1 && (
            <select
              className="filter-select"
              aria-label="切换项目"
              data-testid="publish-project-select"
              value={effectiveProjectId}
              disabled={busy}
              onChange={(e) => onSelectProject(e.target.value)}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="secondary"
            data-testid="publish-back-to-demo"
            onClick={() => onBackToDemo(effectiveProjectId)}
          >
            返回站点 Demo 工作台
          </button>
          {onOpenProjectBoard && (
            <button
              type="button"
              className="secondary"
              data-testid="publish-open-project-board"
              onClick={() => onOpenProjectBoard(effectiveProjectId)}
            >
              专业项目看板
            </button>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="error" data-testid="publish-error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="notice" data-testid="publish-notice">
          {notice}
        </p>
      )}

      {loading && !state && (
        <section className="box" data-testid="publish-loading">
          <p className="muted">正在查看发布条件…</p>
        </section>
      )}

      {state && (
        <div className="stack">
          {/* 前置强门禁提示横幅 */}
          {!gateUnlocked ? (
            <section className="box wbox stack" data-testid="publish-gate-locked">
              <div className="row sb">
                <div className="grow">
                  <strong>暂时不能上线或导出</strong>
                  <p className="muted">
                    {state.specSyncRequired
                      ? '需求已更新。请返回 Demo 工作台更新网站，再重新验收。'
                      : state.demoStage !== 'demo_3_candidate'
                      ? '请先在 Demo 工作台完成第 3 版网站。'
                      : '请先通过自动检查，并亲自确认 4 项使用体验。'}
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="publish-locked-back-to-demo"
                  onClick={() => onBackToDemo(effectiveProjectId)}
                >
                  返回站点 Demo 工作台完成验收
                </button>
              </div>
            </section>
          ) : (
            <section className="box novice-banner-ready" data-testid="publish-gate-unlocked">
              <div className="row sb">
                <div>
                  <strong>第 3 版网站已通过验收</strong>
                  <p className="muted">
                    请先做发布前体检。8 项都通过后，可选择在线发布或下载网站压缩包。
                  </p>
                </div>
                <span className="tag ok">验收通过</span>
              </div>
            </section>
          )}

          {/* 外发告知未确认提示 */}
          {!disclosureAccepted && (
            <section className="box wbox" data-testid="publish-disclosure-required">
              <div className="row sb">
                <div className="grow">
                  <strong>在线操作前，请确认外发说明</strong>
                  <p className="muted">
                    上传网站、在线验证账号和检查域名都会连接外网。你仍可在本机导出 ZIP 压缩包。
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="publish-open-disclosure-btn"
                  onClick={onOpenDisclosure}
                >
                  先阅读并确认外发说明
                </button>
              </div>
            </section>
          )}

          {/* 1. 发布前体检 与地区合规分流 */}
          <PublishPreflightCard
            preflight={state.lastPreflight}
            complianceGuide={state.complianceGuide}
            busy={busy}
            runningPreflight={activeAction === 'preflight'}
            onRunPreflight={handleRunPreflight}
          />

          {/* 2. 发布方式卡：Cloudflare Pages + 导出 ZIP保底 */}
          <section className="box stack" data-testid="publish-channels-card">
            <div>
              <h2>选择发布方式</h2>
              <p className="muted">
                Cloudflare 的访问令牌只在本机加密保存，不会写入项目文件或版本历史。
              </p>
            </div>

            <div className="publish-channels-grid">
              {/* 左侧：Cloudflare Pages 凭证配置与受控部署 */}
              <article className="publish-channel-panel stack" data-testid="publish-cf-config-section">
                <div className="row sb">
                  <h3>方案 A：用 Cloudflare Pages 在线发布</h3>
                  <span
                    className={state.cloudflareConfig.available ? 'tag ok' : 'tag'}
                    data-testid="publish-cf-config-status"
                  >
                    {state.cloudflareConfig.available
                      ? `凭证就绪（尾号 ${state.cloudflareConfig.tokenLast4 ?? '****'}）`
                      : '未配置凭证'}
                  </span>
                </div>

                {state.cloudflareConfig.unavailableReason && (
                  <p className="muted" data-testid="publish-cf-unavailable">
                    {state.cloudflareConfig.unavailableReason}
                  </p>
                )}

                {state.cloudflareConfig.verifiedAt && (
                  <p className="muted" data-testid="publish-cf-verified-at">
                    最近在线校验通过：{state.cloudflareConfig.verifiedAt}
                  </p>
                )}

                <div className="stack">
                  <div>
                    <label htmlFor="publish-cf-account">Cloudflare Account ID（32 位十六进制）</label>
                    <input
                      id="publish-cf-account"
                      type="text"
                      data-testid="publish-cf-account-input"
                      placeholder="例如：0123456789abcdef0123456789abcdef"
                      value={cfAccountInput}
                      disabled={busy}
                      onChange={(e) => {
                        setCfAccountInput(e.target.value);
                        setCfConfirmation(null);
                        setCfConfirmChecked(false);
                      }}
                    />
                  </div>
                  <div>
                    <label htmlFor="publish-cf-project">Pages 项目名（小写字母、数字与连字符）</label>
                    <input
                      id="publish-cf-project"
                      type="text"
                      data-testid="publish-cf-project-input"
                      placeholder="例如：my-photo-studio"
                      value={cfProjectInput}
                      disabled={busy}
                      onChange={(e) => {
                        setCfProjectInput(e.target.value);
                        setCfConfirmation(null);
                        setCfConfirmChecked(false);
                      }}
                    />
                  </div>
                  <div>
                    <label htmlFor="publish-cf-token">
                      Cloudflare Pages API Token
                      {state.cloudflareConfig.hasToken
                        ? `（已加密保存尾号 ${state.cloudflareConfig.tokenLast4 ?? '****'}，留空则沿用已存凭证）`
                        : '（仅保存于系统加密钥匙串）'}
                    </label>
                    <input
                      id="publish-cf-token"
                      type="password"
                      autoComplete="off"
                      data-testid="publish-cf-token-input"
                      placeholder="粘贴具备 Cloudflare Pages 编辑权限的 API Token"
                      value={cfTokenInput}
                      disabled={busy}
                      onChange={(e) => {
                        setCfTokenInput(e.target.value);
                        setCfConfirmation(null);
                        setCfConfirmChecked(false);
                      }}
                    />
                  </div>
                </div>

                <div className="row">
                  <button
                    type="button"
                    className="secondary"
                    data-testid="publish-cf-save-verify-btn"
                    disabled={busy || !disclosureAccepted || !cfSaveCredentialsReady}
                    onClick={() => void handleSaveCloudflareConfig(true)}
                  >
                    {activeAction === 'save_cf_config' ? '处理中…' : '加密保存并在线校验'}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    data-testid="publish-cf-save-only-btn"
                    disabled={busy || !cfSaveCredentialsReady}
                    onClick={() => void handleSaveCloudflareConfig(false)}
                  >
                    仅加密保存
                  </button>
                  {state.cloudflareConfig.hasToken && (
                    <button
                      type="button"
                      className="secondary"
                      data-testid="publish-cf-clear-btn"
                      disabled={busy}
                      onClick={() => void handleClearCloudflareConfig()}
                    >
                      清除已存凭证
                    </button>
                  )}
                </div>

                {/* 二次确认部署区 */}
                <div className="publish-deploy-box stack" data-testid="publish-cf-deploy-section">
                  <button
                    type="button"
                    data-testid="publish-cf-deploy-trigger"
                    disabled={!canDeployCloudflare}
                    onClick={() => {
                      if (!accountId || !checkedCommitSha) return;
                      setCfConfirmation({
                        expectedAccountId: accountId,
                        expectedProjectName: resolvedDeployProjectName,
                        expectedCommitSha: checkedCommitSha,
                      });
                      setCfConfirmChecked(false);
                    }}
                  >
                    {activeAction === 'deploy_cf'
                      ? '正在上传并部署至 Cloudflare Pages…'
                      : '准备发布至 Cloudflare Pages'}
                  </button>
                  {!canDeployCloudflare && (
                    <p className="muted">
                      请先通过 Demo 3 验收和发布前检查，确认外发说明，并保存可用的 Cloudflare 凭证。
                    </p>
                  )}

                  {showCfConfirm && cfDeployEligible && (
                    <div className="box wbox stack" data-testid="publish-cf-confirm-panel">
                      <strong>二次确认：即将向公网 Cloudflare Pages 上传网站文件</strong>
                      <p className="muted">
                        账户 ID <code data-testid="publish-cf-confirm-account">{cfConfirmation.expectedAccountId}</code>
                        {' · '}目标项目 <code data-testid="publish-cf-confirm-target">{cfConfirmation.expectedProjectName}</code>
                        {' · '}待发布版本 <code data-testid="publish-cf-confirm-version">{cfConfirmation.expectedCommitSha.slice(0, 7)}</code>
                        。发布后会自动记下版本号，方便以后恢复。
                      </p>
                      <label className="row" htmlFor="publish-cf-confirm-checkbox" style={{ marginTop: 0 }}>
                        <input
                          id="publish-cf-confirm-checkbox"
                          type="checkbox"
                          data-testid="publish-cf-confirm-checkbox"
                          checked={cfConfirmChecked}
                          disabled={busy}
                          onChange={(e) => setCfConfirmChecked(e.target.checked)}
                        />
                        <span>我已核对发布前体检结果与合规说明，确认立即发布上线</span>
                      </label>
                      <div className="row">
                        <button
                          type="button"
                          data-testid="publish-cf-confirm-btn"
                          disabled={!cfConfirmChecked || busy}
                          onClick={() => void handleConfirmDeployCloudflare()}
                        >
                          {activeAction === 'deploy_cf' ? '正在发布…' : '确认发布至 Cloudflare Pages'}
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          disabled={busy}
                          onClick={() => {
                            setCfConfirmation(null);
                            setCfConfirmChecked(false);
                          }}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  )}

                  {lastDeployResult && (
                    <div className="box novice-banner-ready stack" data-testid="publish-cf-deploy-result">
                      <strong>Cloudflare Pages 部署成功</strong>
                      <div className="publish-dns-facts">
                        <div>
                          发布版本号：<code>{lastDeployResult.release.releaseTag}</code>
                        </div>
                        <div>
                          提交版本：<code>{lastDeployResult.release.commitSha.slice(0, 7)}</code>
                        </div>
                        {lastDeployResult.release.cloudflareDeploymentId && (
                          <div>
                            部署编号：<code>{lastDeployResult.release.cloudflareDeploymentId}</code>
                          </div>
                        )}
                        {lastDeployResult.release.deploymentDomain && (
                          <div>
                            分配域名：<code>{lastDeployResult.release.deploymentDomain}</code>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </article>

              {/* 右侧：导出 ZIP保底方案 */}
              <article className="publish-channel-panel stack" data-testid="publish-zip-section">
                <div className="row sb">
                  <h3>方案 B：导出网站压缩包（ZIP）</h3>
                  <span className="tag ok">免外部账号</span>
                </div>
                <p className="muted">
                  压缩包会去掉预览横幅，并带上找不到页面时的提示页（404.html）。请保存到项目文件夹外，再自行上传到国内已备案服务器或其他网站空间。
                </p>
                <div>
                  <button
                    type="button"
                    className="secondary"
                    data-testid="publish-export-zip-btn"
                    disabled={!canExportZip}
                    onClick={() => void handleExportStaticZip()}
                  >
                    {activeAction === 'export_zip' ? '正在打包网站文件…' : '导出网站压缩包（ZIP）'}
                  </button>
                  {!canExportZip && (
                    <p className="muted">
                      请先完成 Demo 3 验收和全部 8 项发布前检查。
                    </p>
                  )}
                </div>

                {lastZipResult?.cancelled && (
                  <p className="muted" data-testid="publish-zip-cancelled">
                    已取消导出：未向磁盘写入压缩包，也未新增发布版本号。
                  </p>
                )}

                {lastZipResult && !lastZipResult.cancelled && lastZipResult.archive && lastZipResult.release && (
                  <div className="box novice-banner-ready stack" data-testid="publish-zip-result">
                    <strong>网站压缩包已导出</strong>
                    <div className="publish-dns-facts">
                      <div>
                        压缩包文件名：<code data-testid="publish-zip-archive-name">{lastZipResult.archive.archiveName}</code>
                      </div>
                      <div>
                        发布版本号：<code data-testid="publish-zip-release-tag">{lastZipResult.release.releaseTag}</code>
                      </div>
                      <div>
                        压缩包内容：{lastZipResult.archive.entryCount} 个文件（{formatByteSize(lastZipResult.archive.byteSize)}）
                      </div>
                      <div>
                        文件校验码（前 16 位）：<code>{lastZipResult.archive.sha256.slice(0, 16)}</code>
                      </div>
                      <div>
                        找不到页面时的提示页：{lastZipResult.archive.generated404Page ? '已自动生成提示页（404.html）' : '已打包项目现有 404.html'}
                      </div>
                    </div>
                  </div>
                )}
              </article>
            </div>
          </section>

          {/* 3. 域名绑定、解析指引表与真实三态 DNS 探测 */}
          <DnsProbeCard
            customDomain={state.customDomain}
            cloudflareProjectName={state.cloudflareProjectName}
            recordsGuide={state.dnsRecordsGuide}
            lastProbe={state.lastDnsProbe}
            disclosureAccepted={disclosureAccepted}
            busy={busy}
            savingDomain={activeAction === 'save_domain'}
            probingDns={activeAction === 'probe_dns'}
            onSaveDomain={handleSaveDomain}
            onProbeDns={handleProbeDns}
            onOpenDisclosure={onOpenDisclosure}
          />

          {/* 4. 撤回说明与历史发布回滚 */}
          <RevertTaxonomyCard
            revertTaxonomy={state.revertTaxonomy}
            releases={state.releases}
            latestDeploymentId={state.latestDeploymentId}
            checkedCommitSha={checkedCommitSha}
            disclosureAccepted={disclosureAccepted}
            cloudflareAvailable={state.cloudflareConfig.available}
            busy={busy}
            rollingBack={activeAction === 'rollback'}
            lastRollbackResult={lastRollbackResult}
            onRollback={handleRollback}
          />

          {/* 5. V3 A4：公开资源清单、影响追踪、双渠道推广草稿、三档恢复与私有备份演练 */}
          <MaintenancePromoPanel
            projectId={effectiveProjectId}
            onRestoredOrChanged={() => {
              void refreshState();
            }}
          />
        </div>
      )}
    </main>
  );
}
