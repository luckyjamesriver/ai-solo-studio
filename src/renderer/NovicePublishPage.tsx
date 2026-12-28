import { useCallback, useEffect, useRef, useState } from 'react';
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

/**
 * 同步防连点锁（busyRef）+ 单调序列防跨项目异步竞态（seqRef）+ 卸载保护（mountedRef）。
 * 仅在 finally 中精确匹配 `seqRef.current === seq` 时才释放锁与复位 UI 状态，
 * 确保切项目后旧异步请求结算不会误清当前项目的运行态。
 */
export async function runGuardedPublishAction<T>(
  ctx: GuardedPublishActionContext<T>,
): Promise<T | null> {
  if (ctx.busyRef.current) return null;
  ctx.busyRef.current = true;
  const seq = ++ctx.seqRef.current;
  ctx.setActiveAction(ctx.action);
  ctx.setError(null);
  ctx.setNotice?.(null);
  try {
    const res = await ctx.run();
    if (!ctx.mountedRef.current || ctx.seqRef.current !== seq) return null;
    ctx.onSuccess(res);
    return res;
  } catch (err) {
    if (ctx.mountedRef.current && ctx.seqRef.current === seq) {
      ctx.setError(err instanceof Error ? err.message : String(err));
    }
    return null;
  } finally {
    if (ctx.seqRef.current === seq) {
      ctx.busyRef.current = false;
      if (ctx.mountedRef.current) {
        ctx.setActiveAction('idle');
        ctx.onSettled?.();
      }
    }
  }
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
 * 新手受控发布工作台（AISS-N4B）：
 * 严格正交于本地代码保存与双轨验收，统一串联 Pre-flight 检查、地区合规分流指引、
 * Cloudflare Pages 加密凭证与二次确认部署、纯静态 ZIP 导出保底、真实三态 DNS 探测与四维回退。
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

  useEffect(() => {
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

  useEffect(() => {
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
            ? 'Pre-flight 8 项检查全部通过，现在可以安全执行受控发布或静态 ZIP 导出。'
            : `Pre-flight 检出 ${res.preflight.blockingReasons.length} 项阻断问题，请按下方建议处理后重试。`,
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
        setNotice(`已受控部署至 Cloudflare Pages 并打标 ${res.release.releaseTag}。`);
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
          setNotice('你取消了静态 ZIP 导出，未写入文件，也未创建发布 Tag。');
        } else if (res.archive && res.release) {
          setNotice(
            `已安全导出纯静态站点压缩包 ${res.archive.archiveName} 并打标 ${res.release.releaseTag}。`,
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
        setNotice(`DNS 真实探测完成：${res.probe.stateBadge}`);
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
      <main className="main" data-testid="publish-no-project" aria-label="受控发布工作台">
        <h1>受控发布与域名上线（N4）</h1>
        <section className="box stack">
          <strong>请先选择一个已完成双轨验收的建站项目</strong>
          <p className="muted">
            为保障电脑安全，工作台不提供手动输入本地路径的输入框；请通过系统文件夹选择框打开你的项目。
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
    <main className="main" data-testid="novice-publish-page" aria-label="受控发布工作台">
      <div className="row sb">
        <div>
          <h1>受控发布与域名上线（N4）</h1>
          <p className="muted">
            生产发布与本地保存严格正交：所有外网部署均需先通过双轨验收、Pre-flight 检查、外发说明与显式二次确认。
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
          <p className="muted">正在加载项目发布状态与门禁信息…</p>
        </section>
      )}

      {state && (
        <div className="stack">
          {/* 前置强门禁提示横幅 */}
          {!gateUnlocked ? (
            <section className="box wbox stack" data-testid="publish-gate-locked">
              <div className="row sb">
                <div className="grow">
                  <strong>发布门禁当前处于锁定状态</strong>
                  <p className="muted">
                    {state.specSyncRequired
                      ? '冻结需求规格已更新，请先返回站点 Demo 工作台按最新规格同步并重新完成双轨验收。'
                      : state.demoStage !== 'demo_3_candidate'
                      ? '当前站点尚未进入「Demo 3：全功能发布候选稿」阶段，不能执行正式上线或静态发布包导出。'
                      : '当前项目的双轨阶段验收（机器自动检查 + 4 项业务体验确认）尚未全部解锁，系统已强制锁定部署与导出按钮。'}
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="publish-locked-back-to-demo"
                  onClick={() => onBackToDemo(effectiveProjectId)}
                >
                  返回站点 Demo 工作台完成双轨验收
                </button>
              </div>
            </section>
          ) : (
            <section className="box novice-banner-ready" data-testid="publish-gate-unlocked">
              <div className="row sb">
                <div>
                  <strong>双轨验收已解锁（Demo 3 候选稿就绪）</strong>
                  <p className="muted">
                    请先运行下方 Pre-flight 发布前检查，确认 8 项检查全绿后再选择 Cloudflare Pages 边缘部署或纯静态 ZIP 导出。
                  </p>
                </div>
                <span className="tag ok">双轨门禁已通过</span>
              </div>
            </section>
          )}

          {/* 外发告知未确认提示 */}
          {!disclosureAccepted && (
            <section className="box wbox" data-testid="publish-disclosure-required">
              <div className="row sb">
                <div className="grow">
                  <strong>尚未确认外发说明，外网部署与在线探测已暂停</strong>
                  <p className="muted">
                    向 Cloudflare Pages 上传站点静态产物、校验远端凭证或发起公网 DNS/HTTPS 探测前，请先阅读并确认外发说明。本地纯静态 ZIP 导出不受影响。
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

          {/* 1. Pre-flight 与地区合规分流 */}
          <PublishPreflightCard
            preflight={state.lastPreflight}
            complianceGuide={state.complianceGuide}
            busy={busy}
            runningPreflight={activeAction === 'preflight'}
            onRunPreflight={handleRunPreflight}
          />

          {/* 2. 双通道受控发布卡：Cloudflare Pages + 纯静态 ZIP 导出保底 */}
          <section className="box stack" data-testid="publish-channels-card">
            <div>
              <h2>双通道受控发布：Cloudflare Pages 边缘托管 与 纯静态 ZIP 保底导出</h2>
              <p className="muted">
                Cloudflare Pages 凭证仅经系统安全钥匙串加密保存在本机应用数据目录，绝不写入项目文件夹或 Git 历史；也可随时导出零外链纯静态 ZIP 包自行托管。
              </p>
            </div>

            <div className="publish-channels-grid">
              {/* 左侧：Cloudflare Pages 凭证配置与受控部署 */}
              <article className="publish-channel-panel stack" data-testid="publish-cf-config-section">
                <div className="row sb">
                  <h3>方案 A：Cloudflare Pages 边缘托管（默认）</h3>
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
                      请先通过 Demo 3 双轨验收和发布前检查，确认外发说明，并保存可用的 Cloudflare 凭证。
                    </p>
                  )}

                  {showCfConfirm && cfDeployEligible && (
                    <div className="box wbox stack" data-testid="publish-cf-confirm-panel">
                      <strong>二次确认：即将向公网 Cloudflare Pages 上传站点静态产物</strong>
                      <p className="muted">
                        账户 ID <code data-testid="publish-cf-confirm-account">{cfConfirmation.expectedAccountId}</code>
                        {' · '}目标项目 <code data-testid="publish-cf-confirm-target">{cfConfirmation.expectedProjectName}</code>
                        {' · '}待发布版本 <code data-testid="publish-cf-confirm-version">{cfConfirmation.expectedCommitSha.slice(0, 7)}</code>
                        。发布完成后会自动在当前干净版本创建递增 <code>release-v*</code> Git 保存点。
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
                        <span>我已核对 Pre-flight 检查结果与合规说明，确认立即发布上线</span>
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
                          发布 Tag：<code>{lastDeployResult.release.releaseTag}</code>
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

              {/* 右侧：纯静态 ZIP 导出保底方案 */}
              <article className="publish-channel-panel stack" data-testid="publish-zip-section">
                <div className="row sb">
                  <h3>方案 B：纯静态网站 ZIP 包导出（离线保底）</h3>
                  <span className="tag ok">免外部账号</span>
                </div>
                <p className="muted">
                  从当前干净版本确定性打包全部静态网页资源（自动收敛本地预览横幅并补齐离线 404.html），由系统保存对话框选择项目外保存位置，可直接上传至任意对象存储或已备案境内主机。
                </p>
                <div>
                  <button
                    type="button"
                    className="secondary"
                    data-testid="publish-export-zip-btn"
                    disabled={!canExportZip}
                    onClick={() => void handleExportStaticZip()}
                  >
                    {activeAction === 'export_zip' ? '正在打包导出静态 ZIP…' : '导出纯静态网站 ZIP 包'}
                  </button>
                  {!canExportZip && (
                    <p className="muted">
                      需先满足 Demo 3 双轨验收已解锁且 Pre-flight 8 项检查全部通过。
                    </p>
                  )}
                </div>

                {lastZipResult?.cancelled && (
                  <p className="muted" data-testid="publish-zip-cancelled">
                    已取消导出：未向磁盘写入压缩包，也未新增 Git 发布 Tag。
                  </p>
                )}

                {lastZipResult && !lastZipResult.cancelled && lastZipResult.archive && lastZipResult.release && (
                  <div className="box novice-banner-ready stack" data-testid="publish-zip-result">
                    <strong>静态发布包导出成功</strong>
                    <div className="publish-dns-facts">
                      <div>
                        压缩包文件名：<code data-testid="publish-zip-archive-name">{lastZipResult.archive.archiveName}</code>
                      </div>
                      <div>
                        发布 Tag：<code data-testid="publish-zip-release-tag">{lastZipResult.release.releaseTag}</code>
                      </div>
                      <div>
                        打包条目：{lastZipResult.archive.entryCount} 个文件（{formatByteSize(lastZipResult.archive.byteSize)}）
                      </div>
                      <div>
                        整包 SHA-256 前缀：<code>{lastZipResult.archive.sha256.slice(0, 16)}</code>
                      </div>
                      <div>
                        404 兜底页：{lastZipResult.archive.generated404Page ? '已自动生成零外链离线 404.html' : '已打包项目现有 404.html'}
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

          {/* 4. 四维回退分类说明与历史发布回滚 */}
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
        </div>
      )}
    </main>
  );
}
