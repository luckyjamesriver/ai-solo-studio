import { runGuardedAsyncAction } from './novice/guarded-action.js';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import {
  studio,
  type AnnotationBoundingBox,
  type DemoAnnotationInput,
  type DemoStage,
  type NoviceDemoStateView,
  type OpenProjectSummary,
  type RevertDemoSnapshotResult,
  type TaskView,
  type UserExperienceConfirmations,
  type VisualAnnotation,
} from './api.js';
import { DemoDiffCard, formatShortSha } from './DemoDiffCard.js';
import { DualTrackAcceptanceCard } from './DualTrackAcceptanceCard.js';
import { ContentManagerPanel } from './novice/ContentManagerPanel.js';
import { DemoAnnotationSection } from './novice/DemoAnnotationSection.js';
import { InspirationDrawer, type InspirationTargetPart } from './novice/InspirationDrawer.js';
import { VisualSiteEditorPanel } from './novice/VisualSiteEditorPanel.js';

export type PreviewViewportMode = 'desktop' | 'mobile' | 'mobile_320' | 'tablet_768';

export type DemoActiveAction =
  | 'idle'
  | 'bootstrap'
  | 'start_preview'
  | 'stop_preview'
  | 'annotate'
  | 'machine_acceptance'
  | 'user_acceptance'
  | 'revert';

/**
 * 预览 iframe src 前端二次安全校验正则：
 * 严格仅允许本机回环 IPv4（127.0.0.1）与非前导零数字端口，拒绝外网域名、https、localhost、路径或查询参数。
 */
export const LOOPBACK_PREVIEW_URL_RE = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/;

export function isSafeLoopbackPreviewUrl(url: string | null | undefined): url is string {
  if (typeof url !== 'string' || !LOOPBACK_PREVIEW_URL_RE.test(url)) {
    return false;
  }
  const portMatch = url.match(/:(\d+)\/?$/);
  if (!portMatch) return false;
  const port = Number(portMatch[1]);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

export interface SelectorPreset {
  readonly value: string;
  readonly label: string;
}

export const PIN_SELECTOR_PRESETS: readonly SelectorPreset[] = [
  { value: 'header', label: '顶部导航栏（header）' },
  { value: 'h1', label: '主标题（h1）' },
  { value: '#page-sec-1', label: '首个内容区（#page-sec-1）' },
  { value: '#studio-contact-form', label: '留言表单区（#studio-contact-form）' },
  { value: '#hero-top', label: '首屏主视觉（#hero-top）' },
  { value: '#contact-section', label: '联系区块（#contact-section）' },
  { value: 'footer', label: '页脚与署名区（footer）' },
];

export interface PinDraftPoint {
  percentX: number;
  percentY: number;
  boundingBox: AnnotationBoundingBox;
}

export function computeRelativeBoundingBox(
  offsetX: number,
  offsetY: number,
  rectWidth: number,
  rectHeight: number,
): PinDraftPoint {
  const safeW = Math.max(1, Number.isFinite(rectWidth) ? rectWidth : 1);
  const safeH = Math.max(1, Number.isFinite(rectHeight) ? rectHeight : 1);
  const clampedX = Math.max(0, Math.min(safeW, Number.isFinite(offsetX) ? offsetX : 0));
  const clampedY = Math.max(0, Math.min(safeH, Number.isFinite(offsetY) ? offsetY : 0));
  const boxW = Math.round(Math.min(160, Math.max(48, safeW * 0.18)));
  const boxH = Math.round(Math.min(72, Math.max(36, safeH * 0.1)));
  return {
    percentX: Math.round((clampedX / safeW) * 1000) / 10,
    percentY: Math.round((clampedY / safeH) * 1000) / 10,
    boundingBox: {
      x: Math.round(clampedX),
      y: Math.round(clampedY),
      width: boxW,
      height: boxH,
    },
  };
}

export interface GuardedDemoActionContext<T> {
  busyRef: { current: boolean };
  seqRef: { current: number };
  mountedRef: { current: boolean };
  setBusy: (v: boolean) => void;
  setError: (v: string | null) => void;
  run: () => Promise<T>;
  onSuccess: (result: T) => void;
  onSettled?: () => void;
}

export async function runGuardedDemoAction<T>(
  ctx: GuardedDemoActionContext<T>,
): Promise<T | null> {
  return runGuardedAsyncAction(ctx);
}

export function resolveNextAdvanceStage(currentStage: DemoStage | null): {
  targetStage: DemoStage;
  buttonLabel: string;
} | null {
  if (currentStage === null) {
    return { targetStage: 'demo_1_visual', buttonLabel: '初始化 Demo 1' };
  }
  if (currentStage === 'demo_1_visual') {
    return { targetStage: 'demo_2_interactive', buttonLabel: '推进至 Demo 2（交互流程稿）' };
  }
  if (currentStage === 'demo_2_interactive') {
    return { targetStage: 'demo_3_candidate', buttonLabel: '推进至 Demo 3（全功能候选稿）' };
  }
  return null;
}

// Electron 转发主进程异常时只保留消息，确认卡仅识别骨架冲突的固定提示。
export function DemoConflictCard({ error, busy, confirm }: {
  error: string | null; busy: boolean; confirm: (signature: string) => void;
}) {
  const files = error?.match(/主项目中已存在同名站点文件（([^）]+)）/)?.[1];
  const signature = error?.match(/确认指纹：([a-f0-9]{64})/)?.[1];
  if (!files || !signature) return null;
  return (
    <section className="box stack-tight" data-testid="demo-conflict-confirm">
      <strong>同名文件将被覆盖，请先备份</strong>
      <p>{files}</p>
      <button type="button" disabled={busy} onClick={() => confirm(signature)}>我已确认备份，允许覆盖同名骨架文件</button>
    </section>
  );
}

export interface NoviceDemoPageProps {
  projectId: string | null;
  projects: OpenProjectSummary[];
  initialState?: NoviceDemoStateView | null;
  onSelectProject: (projectId: string) => void;
  onChooseProject: () => void;
  onJumpToWizardStep6: (projectId: string) => void;
  onOpenTask: (projectId: string, taskId: string) => void;
  onOpenProjectBoard?: (projectId: string) => void;
  onOpenPublishStudio?: (projectId: string) => void;
  onTasksChanged?: (projectId: string) => void;
}

/**
 * 新手站点 Demo 工作台（AISS-N3B 模块 1）：
 * 集成了空态/未冻结引导、三级 Demo 诚实状态顶栏与阶段推进、受控 127.0.0.1 回环预览、
 * 透明点选批注（Pin & Edit）转标准 Task、前后真实对比卡无损回滚及双轨阶段验收。
 */
export function NoviceDemoPage({
  projectId,
  projects,
  initialState = null,
  onSelectProject,
  onChooseProject,
  onJumpToWizardStep6,
  onOpenTask,
  onOpenProjectBoard,
  onOpenPublishStudio,
  onTasksChanged,
}: NoviceDemoPageProps) {
  const effectiveProjectId = projectId ?? projects[0]?.id ?? null;

  const [state, setState] = useState<NoviceDemoStateView | null>(initialState);
  const [loading, setLoading] = useState<boolean>(Boolean(effectiveProjectId && !initialState));
  const [busy, setBusy] = useState(false);
  const [activeAction, setActiveAction] = useState<DemoActiveAction>('idle');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [inspOpen, setInspOpen] = useState(false);
  const [inspTargetPart, setInspTargetPart] = useState<InspirationTargetPart>('whole_site');
  const [publishNotice, setPublishNotice] = useState<string | null>(null);

  const [viewport, setViewport] = useState<PreviewViewportMode>('desktop');
  const [previewReloadKey, setPreviewReloadKey] = useState(0);
  const [iframeLoadedSeq, setIframeLoadedSeq] = useState(-1);

  // 点选批注模式（Pin & Edit）本地态
  const [pinMode, setPinMode] = useState(false);
  const [pinPoint, setPinPoint] = useState<PinDraftPoint | null>(null);
  const [pickedPagePath, setPickedPagePath] = useState('/');
  const [selectorInput, setSelectorInput] = useState('h1');
  const [elementTextInput, setElementTextInput] = useState('');
  const [commentInput, setCommentInput] = useState('');
  const previewIframeRef = useRef<HTMLIFrameElement | null>(null);
  const [createdTaskBanner, setCreatedTaskBanner] = useState<{
    annotation: VisualAnnotation;
    task: TaskView;
  } | null>(null);
  const [lastRevertNotice, setLastRevertNotice] = useState<{
    targetSnapshotId: string;
    revertedToBeforeSha: string;
    newHeadCommitSha: string;
  } | null>(null);

  const mountedRef = useRef(true);
  const seqRef = useRef(0);
  const busyRef = useRef(false);

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 监听来自当前受控预览 iframe 的真实 DOM 元素拾取回传（严格校验 event.source 与安全字段范围）
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (!previewIframeRef.current || event.source !== previewIframeRef.current.contentWindow) {
        return;
      }
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== 'object' || data.type !== 'studio:element_picked') return;
      if (typeof data.selector === 'string' && data.selector.trim() && data.selector.length <= 200) {
        setSelectorInput(data.selector.trim());
      }
      if (typeof data.elementText === 'string') {
        setElementTextInput(data.elementText.trim().slice(0, 160));
      }
      if (
        typeof data.pagePath === 'string' &&
        data.pagePath.startsWith('/') &&
        !data.pagePath.startsWith('//') &&
        !data.pagePath.includes('\\') &&
        !data.pagePath.includes('..') &&
        data.pagePath.length <= 120
      ) {
        setPickedPagePath(data.pagePath);
      }
      const box = data.boundingBox as Record<string, unknown> | undefined;
      if (
        box &&
        typeof box.x === 'number' &&
        typeof box.y === 'number' &&
        typeof box.width === 'number' &&
        typeof box.height === 'number'
      ) {
        setPinPoint((prev) =>
          prev
            ? {
                ...prev,
                boundingBox: {
                  x: Math.max(0, Math.round(box.x as number)),
                  y: Math.max(0, Math.round(box.y as number)),
                  width: Math.max(12, Math.round(box.width as number)),
                  height: Math.max(12, Math.round(box.height as number)),
                },
              }
            : prev,
        );
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const loadState = useCallback(
    async (pid: string) => {
      if (typeof window === 'undefined' || !window.studio || typeof studio().demoGetState !== 'function') {
        return;
      }
      const seq = ++seqRef.current;
      setLoading(true);
      setError(null);
      try {
        const next = await studio().demoGetState(pid);
        if (!mountedRef.current || seqRef.current !== seq) return;
        setState(next);
      } catch (err) {
        if (mountedRef.current && seqRef.current === seq) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (mountedRef.current && seqRef.current === seq) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useLayoutEffect(() => {
    seqRef.current += 1;
    if (initialState) {
      busyRef.current = false;
      setBusy(false);
      setActiveAction('idle');
      setState(initialState);
      setLoading(false);
      return;
    }
    busyRef.current = false;
    setBusy(false);
    setActiveAction('idle');
    setError(null);
    setNotice(null);
    setCreatedTaskBanner(null);
    setLastRevertNotice(null);
    setPinPoint(null);
    setPinMode(false);
    setPublishNotice(null);
    if (!effectiveProjectId) {
      setState(null);
      setLoading(false);
      return;
    }
    setState(null);
    void loadState(effectiveProjectId);
  }, [effectiveProjectId, initialState, loadState]);

  const handleBootstrapStage = async (targetStage: DemoStage, confirmedConflictSignature?: string) => {
    if (!effectiveProjectId || busyRef.current) return;
    setNotice(null);
    setPublishNotice(null);
    setActiveAction('bootstrap');
    await runGuardedDemoAction({
      busyRef,
      seqRef,
      mountedRef,
      setBusy,
      setError,
      run: () => studio().demoBootstrap(effectiveProjectId, { stage: targetStage, ...(confirmedConflictSignature ? { confirmOverwriteExisting: true, confirmedConflictSignature } : {}) }),
      onSuccess: (next) => {
        setState(next);
        setPinMode(false);
        setPinPoint(null);
        setPreviewReloadKey((k) => k + 1);
        setNotice(
          next.honestyMeta
            ? `已更新至 ${next.honestyMeta.title}（${next.honestyMeta.badge}）。`
            : '站点 Demo 阶段已更新。',
        );
      },
      onSettled: () => setActiveAction('idle'),
    });
  };

  const handleStartPreview = async () => {
    if (!effectiveProjectId || busyRef.current) return;
    setNotice(null);
    setActiveAction('start_preview');
    await runGuardedDemoAction({
      busyRef,
      seqRef,
      mountedRef,
      setBusy,
      setError,
      run: () => studio().demoStartPreview(effectiveProjectId),
      onSuccess: (preview) => {
        setState((prev) => (prev ? { ...prev, preview } : prev));
        setPreviewReloadKey((k) => k + 1);
        setNotice('本地回环预览服务已启动，可在下方切换桌面端与手机端检查效果。');
      },
      onSettled: () => setActiveAction('idle'),
    });
  };

  const handleStopPreview = async () => {
    if (!effectiveProjectId || busyRef.current) return;
    setNotice(null);
    setActiveAction('stop_preview');
    await runGuardedDemoAction({
      busyRef,
      seqRef,
      mountedRef,
      setBusy,
      setError,
      run: () => studio().demoStopPreview(effectiveProjectId),
      onSuccess: (preview) => {
        setState((prev) => (prev ? { ...prev, preview } : prev));
        setPinMode(false);
        setPinPoint(null);
        setNotice('本地回环预览服务已停止并释放端口。');
      },
      onSettled: () => setActiveAction('idle'),
    });
  };

  const handleRefreshPreview = () => {
    setPreviewReloadKey((k) => k + 1);
    setNotice('已刷新本地预览画面。');
  };

  const handleOverlayClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!pinMode || busy) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;
    const point = computeRelativeBoundingBox(localX, localY, rect.width, rect.height);
    setPinPoint(point);
    setError(null);
    // 向同源只读预览脚本请求该坐标下的真实 DOM 元素选择器、文本与当前路由
    previewIframeRef.current?.contentWindow?.postMessage(
      { type: 'studio:pick_at_point', x: localX, y: localY },
      '*',
    );
  };

  const handleSubmitAnnotation = async () => {
    if (!effectiveProjectId || !state?.currentStage || !pinPoint || busyRef.current) return;
    const selector = selectorInput.trim();
    const comment = commentInput.trim();
    if (!selector) {
      setError('请选择或填写页面区域选择器（例如 header、h1、#page-sec-1、#studio-contact-form）。');
      return;
    }
    if (!comment) {
      setError('请用大白话填写你想修改的内容。');
      return;
    }
    const payload: DemoAnnotationInput = {
      demoStage: state.currentStage,
      route: pickedPagePath || '/',
      selector,
      elementText: elementTextInput.trim(),
      boundingBox: pinPoint.boundingBox,
      comment,
    };
    setNotice(null);
    setActiveAction('annotate');
    await runGuardedDemoAction({
      busyRef,
      seqRef,
      mountedRef,
      setBusy,
      setError,
      run: () => studio().demoSubmitAnnotation(effectiveProjectId, payload),
      onSuccess: (res) => {
        setState(res.state);
        if (!res.task) return;
        setCreatedTaskBanner({ annotation: res.annotation, task: res.task });
        setCommentInput('');
        setElementTextInput('');
        setPickedPagePath('/');
        setPinPoint(null);
        setPinMode(false);
        setNotice(`批注已提交并生成标准施工任务（${res.task.id}）。`);
        onTasksChanged?.(effectiveProjectId);
      },
      onSettled: () => setActiveAction('idle'),
    });
  };

  const handleAnnotationAction = async (payload: DemoAnnotationInput) => {
    if (!effectiveProjectId || busyRef.current) return;
    setActiveAction('annotate');
    await runGuardedDemoAction({
      busyRef, seqRef, mountedRef, setBusy, setError,
      run: () => studio().demoSubmitAnnotation(effectiveProjectId, payload),
      onSuccess: ({ state: next, annotation, task }) => {
        setState(next);
        setCreatedTaskBanner(task ? { annotation, task } : null);
        setNotice(task ? '已重新生成修改任务。' : '已忽略此条批注，未应用修改。');
        onTasksChanged?.(effectiveProjectId);
      },
      onSettled: () => setActiveAction('idle'),
    });
  };

  const handleRunMachineAcceptance = async () => {
    if (!effectiveProjectId || !state || busyRef.current) return;
    setNotice(null);
    setPublishNotice(null);
    setActiveAction('machine_acceptance');
    await runGuardedDemoAction({
      busyRef,
      seqRef,
      mountedRef,
      setBusy,
      setError,
      run: () =>
        studio().demoRunAcceptance(effectiveProjectId, {
          mode: 'machine_only',
        }),
      onSuccess: (next) => {
        setState(next);
        setNotice(
          next.acceptance.machineTrack.status === 'passed'
            ? '机器自动化验收全部通过。'
            : '机器自动化验收已完成，请按下方白话诊断逐项处理。',
        );
      },
      onSettled: () => setActiveAction('idle'),
    });
  };

  const handleUpdateUserConfirmations = async (nextConfirmations: UserExperienceConfirmations) => {
    if (!effectiveProjectId || busyRef.current) return;
    const expectedCommitSha = state?.acceptance.machineTrack.checkedCommitSha ?? state?.currentCommitSha;
    const expectedStage = state?.currentStage;
    if (!expectedCommitSha || !expectedStage) {
      setError('未取得当前版本和阶段，请刷新后再确认。');
      return;
    }
    setNotice(null);
    setPublishNotice(null);
    setActiveAction('user_acceptance');
    await runGuardedDemoAction({
      busyRef,
      seqRef,
      mountedRef,
      setBusy,
      setError,
      run: () =>
        studio().demoRunAcceptance(effectiveProjectId, {
          mode: 'user_only',
          expectedCommitSha,
          expectedStage,
          userConfirmations: nextConfirmations,
        }),
      onSuccess: (next) => {
        setState(next);
      },
      onSettled: () => setActiveAction('idle'),
    });
  };

  const handleRevertSnapshot = async (snapshotId: string) => {
    const expectedCurrentHeadSha = state?.currentCommitSha;
    if (!effectiveProjectId || !expectedCurrentHeadSha || busyRef.current) return;
    setNotice(null);
    setPublishNotice(null);
    setActiveAction('revert');
    await runGuardedDemoAction<RevertDemoSnapshotResult>({
      busyRef,
      seqRef,
      mountedRef,
      setBusy,
      setError,
      run: () => studio().demoRevertSnapshot(effectiveProjectId, `${snapshotId}@${expectedCurrentHeadSha}`),
      onSuccess: (res) => {
        setState(res.state);
        setPinMode(false);
        setPinPoint(null);
        setPreviewReloadKey((k) => k + 1);
        setLastRevertNotice({
          targetSnapshotId: res.targetSnapshotId,
          revertedToBeforeSha: res.revertedToBeforeSha,
          newHeadCommitSha: res.newHeadCommitSha,
        });
        setNotice(
          `已无损恢复上一版，生成新保存点 ${formatShortSha(res.newHeadCommitSha)}。`,
        );
      },
      onSettled: () => setActiveAction('idle'),
    });
  };

  const currentProjectName =
    projects.find((p) => p.id === effectiveProjectId)?.name ?? effectiveProjectId ?? '';

  const previewOrigin = state?.preview.previewOrigin ?? null;
  const safePreviewUrl =
    state?.preview.active && isSafeLoopbackPreviewUrl(previewOrigin) ? previewOrigin : null;
  const unsafePreviewBlocked = Boolean(state?.preview.active && !safePreviewUrl);
  const targetViewportPx =
    viewport === 'mobile_320'
      ? 320
      : viewport === 'mobile'
        ? 390
        : viewport === 'tablet_768'
          ? 768
          : 1440;

  const nextAdvance = state ? resolveNextAdvanceStage(state.currentStage) : null;
  const pendingAnnotationCount =
    state?.annotations.filter((a) => a.resolvedCommitSha === null && a.status !== 'discarded').length ?? 0;
  const runningMachine = activeAction === 'machine_acceptance';
  const reverting = activeAction === 'revert';

  return (
    <main className="main" data-testid="novice-demo-page" aria-label="新手站点 Demo 工作台">
      <div className="row sb">
        <div>
          <h1>站点 Demo 工作台</h1>
          <p className="lede">
            三级渐进式 Demo 预览、画面点选批注转标准任务、真实 Git 前后对比回滚与双轨验收门禁。
          </p>
        </div>
        <div className="row">
          {projects.length > 1 && effectiveProjectId && (
            <select
              aria-label="切换当前 Demo 项目"
              data-testid="demo-project-select"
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
          {effectiveProjectId && onOpenProjectBoard && (
            <button
              type="button"
              className="secondary"
              data-testid="demo-open-project-board"
              onClick={() => onOpenProjectBoard(effectiveProjectId)}
            >
              专业项目看板（{currentProjectName}）
            </button>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="error" data-testid="demo-error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="notice" data-testid="demo-notice">
          {notice}
        </p>
      )}

      {!effectiveProjectId ? (
        <section className="box wizard-empty-card" data-testid="demo-no-project">
          <h2>先选择一个项目文件夹，再启动站点 Demo 工作台</h2>
          <p className="muted">
            请通过系统文件夹选择器打开你的建站项目（项目内需先在「建站需求向导」冻结 <code>spec.v1.0.json</code>）。
          </p>
          <div className="row" style={{ marginTop: '12px' }}>
            <button
              type="button"
              data-testid="demo-choose-project"
              onClick={onChooseProject}
            >
              选择项目文件夹
            </button>
          </div>
        </section>
      ) : loading || !state ? (
        <section className="box" data-testid="demo-loading">
          <p className="muted">正在读取项目「{currentProjectName}」的站点 Demo 状态…</p>
        </section>
      ) : !state.specFrozen ? (
        <section className="box wbox stack-tight" data-testid="demo-spec-unfrozen">
          <div className="row sb">
            <h2>需求规格尚未冻结，暂不可初始化站点 Demo</h2>
            <span className="tag warn">等待冻结 spec.v1.0.json</span>
          </div>
          <p>
            为确保站点排版、开源模板署名与功能范围有据可依，请先在「建站需求向导」第 6 步清零阻断项并确认冻结 <code>docs/requirements/spec.v1.0.json</code>。
          </p>
          <div className="row">
            <button
              type="button"
              data-testid="demo-jump-wizard-step6"
              onClick={() => onJumpToWizardStep6(effectiveProjectId)}
            >
              前往建站需求向导第 6 步冻结方案
            </button>
          </div>
        </section>
      ) : (
        <div className="stack">
          {/* 1. 三级 Demo 诚实状态顶栏与阶段推进 */}
          <section
            className="box stack-tight"
            data-testid="demo-honesty-header"
            data-stage={state.currentStage ?? 'uninitialized'}
          >
            <div className="row sb">
              <div>
                <div className="row">
                  <h2 data-testid="demo-stage-title">
                    {state.honestyMeta ? state.honestyMeta.title : '尚未初始化站点 Demo'}
                  </h2>
                  {state.honestyMeta ? (
                    <span
                      className={state.honestyMeta.allowsPublishAttempt ? 'tag ok' : 'tag warn'}
                      data-testid="demo-honesty-badge"
                    >
                      {state.honestyMeta.badge}
                    </span>
                  ) : (
                    <span className="tag">待初始化</span>
                  )}
                </div>
                <p className="muted" data-testid="demo-honesty-label">
                  {state.honestyMeta
                    ? state.honestyMeta.honestyLabel
                    : '方案规格已冻结，点击右侧按钮生成「Demo 1：框架与视觉稿」并建立首个受控版本快照。'}
                </p>
              </div>
              <div className="row">
                {state.specSyncRequired && state.currentStage && (
                  <button type="button" disabled={busy} data-testid="demo-sync-spec"
                    onClick={() => void handleBootstrapStage(state.currentStage!)}>
                    按最新冻结规格同步更新 Demo
                  </button>
                )}
                {state.initialized && state.currentStage && (
                  <button
                    type="button"
                    className="secondary"
                    data-testid="demo-refresh-content-btn"
                    disabled={busy}
                    onClick={() => void handleBootstrapStage(state.currentStage!)}
                  >
                    刷新站点内容预览
                  </button>
                )}
                {!state.initialized ? (
                  <button
                    type="button"
                    data-testid="demo-bootstrap-btn"
                    disabled={busy}
                    onClick={() => void handleBootstrapStage('demo_1_visual')}
                  >
                    {activeAction === 'bootstrap' ? '正在初始化 Demo 1…' : '初始化 Demo 1'}
                  </button>
                ) : nextAdvance ? (
                  <button
                    type="button"
                    data-testid="demo-advance-stage-btn"
                    disabled={busy}
                    onClick={() => void handleBootstrapStage(nextAdvance.targetStage)}
                  >
                    {activeAction === 'bootstrap' ? '正在切换阶段…' : nextAdvance.buttonLabel}
                  </button>
                ) : (
                  <span className="tag ok" data-testid="demo-stage-max-badge">
                    已到达 Demo 3 发布候选阶段
                  </span>
                )}
              </div>
            </div>

            {!state.initialized && <DemoConflictCard error={error} busy={busy}
              confirm={signature => void handleBootstrapStage('demo_1_visual', signature)} />}

            {/* 三级阶段进度条：直接渲染后端下发 allStagesMeta，绝不前端改写承诺 */}
            <div className="demo-stage-stepper" data-testid="demo-stage-stepper">
              {state.allStagesMeta.map((meta) => {
                const isCurrent = state.currentStage === meta.stage;
                const currentStepNum = state.honestyMeta?.stepNumber ?? 0;
                const isPassed = currentStepNum > meta.stepNumber;
                return (
                  <div
                    key={meta.stage}
                    className={`demo-stage-pill${isCurrent ? ' is-cur' : isPassed ? ' is-done' : ''}`}
                    data-testid={`demo-stage-pill-${meta.stage}`}
                    data-active={isCurrent}
                  >
                    <div className="row sb">
                      <strong>{meta.title}</strong>
                      <span className="tag">{meta.badge}</span>
                    </div>
                    <p className="muted">{meta.honestyLabel}</p>
                    <div className="muted">
                      能力边界：{meta.allowsPublishAttempt ? '通过双轨验收后可解锁发布' : '仅用于阶段演示与修改确认，不可直接发布'}
                    </div>
                  </div>
                );
              })}
            </div>

            {state.initialized && (
              <div className="demo-meta-strip muted">
                <span>站点：{state.siteName || currentProjectName}</span>
                {state.specVersion && <span>规格版本：{state.specVersion}</span>}
                {state.templateId && <span>模板：{state.templateId}</span>}
                {state.currentCommitSha && (
                  <span>
                    当前版本：<code>{formatShortSha(state.currentCommitSha)}</code>
                  </span>
                )}
              </div>
            )}
          </section>

          <ContentManagerPanel
            projectId={effectiveProjectId}
            defaultTab="items"
            onOpenInspiration={() => {
              setInspTargetPart('whole_site');
              setInspOpen(true);
            }}
            onContentChanged={() => {
              setNotice('经营资料已保存。点击上方「刷新站点内容预览」即可将最新图文与价格写入页面并更新预览。');
            }}
          />

          <VisualSiteEditorPanel
            projectId={effectiveProjectId}
            refreshKey={`${state?.currentCommitSha ?? ''}:${previewReloadKey}`}
            onChangedAndNeedsPreviewRefresh={() => {
              setNotice('版式、按钮目标或图片定位标记已保存。点击上方「刷新站点内容预览」即可立即生成最新页面。');
            }}
          />

          <section
            className="box row sb"
            data-testid="demo-block-feel-bar"
            style={{ background: 'var(--color-surface-subtle)', flexWrap: 'wrap', gap: '8px' }}
          >
            <div>
              <strong>想给某个区块「换个感觉」？</strong>
              <span className="muted" style={{ marginLeft: '8px' }}>
                直接以所选部位为范围打开灵感试排，不动你的标题、正文和照片。
              </span>
            </div>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              {(
                [
                  ['hero', '首屏换个感觉'],
                  ['content_list', '图文列表换个感觉'],
                  ['pricing', '价目区换个感觉'],
                  ['whole_site', '整站换个感觉'],
                ] as const
              ).map(([part, btnText]) => (
                <button
                  key={part}
                  type="button"
                  className="secondary"
                  data-testid={`demo-feel-btn-${part}`}
                  disabled={busy}
                  onClick={() => {
                    setInspTargetPart(part);
                    setInspOpen(true);
                  }}
                >
                  {btnText}
                </button>
              ))}
            </div>
          </section>

          {/* 2. 受控回环预览与点选批注（Pin & Edit） */}
          {state.initialized && (
            <section className="box stack-tight" data-testid="demo-preview-section">
              <div className="row sb">
                <div>
                  <h2>本地受控预览与点选批注（Pin &amp; Edit）</h2>
                  <p className="muted">
                    仅通过本机回环地址提供只读预览；开启批注模式后点击画面任意位置，即可直接生成标准修改任务。
                  </p>
                </div>
                <div className="row">
                  {!state.preview.active ? (
                    <button
                      type="button"
                      data-testid="demo-start-preview"
                      disabled={busy}
                      onClick={() => void handleStartPreview()}
                    >
                      {activeAction === 'start_preview' ? '正在启动预览…' : '启动本地预览'}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="secondary"
                        data-testid="demo-refresh-preview"
                        disabled={busy}
                        onClick={handleRefreshPreview}
                      >
                        刷新预览
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        data-testid="demo-stop-preview"
                        disabled={busy}
                        onClick={() => void handleStopPreview()}
                      >
                        停止预览
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="row sb demo-preview-toolbar" style={{ flexWrap: 'wrap', gap: '8px' }}>
                <div className="row" role="group" aria-label="切换预览视口宽度" style={{ flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className={viewport === 'mobile_320' ? '' : 'secondary'}
                    data-testid="demo-viewport-320"
                    aria-pressed={viewport === 'mobile_320'}
                    onClick={() => setViewport('mobile_320')}
                  >
                    320px 窄屏
                  </button>
                  <button
                    type="button"
                    className={viewport === 'mobile' ? '' : 'secondary'}
                    data-testid="demo-viewport-mobile"
                    aria-pressed={viewport === 'mobile'}
                    onClick={() => setViewport('mobile')}
                  >
                    手机端视口（390px）
                  </button>
                  <button
                    type="button"
                    className={viewport === 'tablet_768' ? '' : 'secondary'}
                    data-testid="demo-viewport-768"
                    aria-pressed={viewport === 'tablet_768'}
                    onClick={() => setViewport('tablet_768')}
                  >
                    768px 平板
                  </button>
                  <button
                    type="button"
                    className={viewport === 'desktop' ? '' : 'secondary'}
                    data-testid="demo-viewport-desktop"
                    aria-pressed={viewport === 'desktop'}
                    onClick={() => setViewport('desktop')}
                  >
                    桌面端视口（1440px）
                  </button>
                </div>

                <div className="row">
                  {safePreviewUrl && (
                    <span className="tag ok" data-testid="demo-preview-origin">
                      回环预览运行中（端口 {state.preview.port}）
                    </span>
                  )}
                  <button
                    type="button"
                    className={pinMode ? '' : 'secondary'}
                    data-testid="demo-pin-mode-toggle"
                    aria-pressed={pinMode}
                    disabled={!safePreviewUrl || busy}
                    onClick={() => {
                      setPinMode((prev) => {
                        const next = !prev;
                        if (!next) setPinPoint(null);
                        return next;
                      });
                    }}
                  >
                    {pinMode ? '退出点选批注模式' : '开启点选批注模式'}
                  </button>
                </div>
              </div>

              {unsafePreviewBlocked && (
                <p role="alert" className="error" data-testid="demo-preview-url-blocked">
                  已拦截非本机回环地址的预览源，仅允许受控的 127.0.0.1 本地端口。
                </p>
              )}

              <div
                className="demo-preview-stage"
                data-testid="demo-preview-stage"
                data-viewport={viewport}
                data-refresh-seq={previewReloadKey}
                data-loaded-seq={iframeLoadedSeq}
              >
                <div
                  className={`demo-preview-frame ${viewport === 'desktop' ? 'is-desktop' : 'is-mobile'}`}
                >
                  {safePreviewUrl ? (
                    <div
                      className="demo-iframe-shell"
                      style={{
                        width: `${targetViewportPx}px`,
                        minWidth: `${targetViewportPx}px`,
                      }}
                    >
                      <iframe
                        ref={previewIframeRef}
                        key={`${safePreviewUrl}-${previewReloadKey}`}
                        title="站点本地受控预览"
                        src={safePreviewUrl}
                        sandbox="allow-scripts allow-forms"
                        className="demo-preview-iframe"
                        data-testid="demo-preview-iframe"
                        data-loaded-seq={iframeLoadedSeq}
                        data-target-width={targetViewportPx}
                        style={{
                          width: `${targetViewportPx}px`,
                          minWidth: `${targetViewportPx}px`,
                        }}
                        onLoad={() => setIframeLoadedSeq(previewReloadKey)}
                      />

                      {pinMode && (
                        <div
                          className="demo-pin-overlay"
                          data-testid="demo-pin-overlay"
                          role="button"
                          tabIndex={0}
                          aria-label="在预览画面任意位置点击放置批注图钉"
                          onClick={handleOverlayClick}
                          onKeyDown={(e) => {
                            if (busy) return;
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              const rect = e.currentTarget.getBoundingClientRect();
                              setPinPoint(
                                computeRelativeBoundingBox(
                                  rect.width * 0.5,
                                  rect.height * 0.35,
                                  rect.width,
                                  rect.height,
                                ),
                              );
                            }
                          }}
                        >
                          <div className="demo-pin-hint">
                            点选批注模式已开启：点击画面任意位置放钉并填写修改意见
                          </div>
                          {pinPoint && (
                            <span
                              className="demo-pin-marker"
                              data-testid="demo-pin-marker"
                              style={{
                                left: `${pinPoint.percentX}%`,
                                top: `${pinPoint.percentY}%`,
                              }}
                              aria-hidden="true"
                            >
                              ●
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="demo-preview-placeholder" data-testid="demo-preview-stopped">
                      <p className="muted">本地预览尚未启动，点击上方「启动本地预览」即可在应用内安全浏览当前 Demo。</p>
                    </div>
                  )}
                </div>
              </div>

              <DemoAnnotationSection
                projectId={effectiveProjectId}
                pinMode={pinMode}
                pinPoint={pinPoint}
                selectorPresets={state.currentStage === 'demo_3_candidate' && !state.contactFormEnabled
                  ? PIN_SELECTOR_PRESETS.filter(p => p.value !== '#studio-contact-form') : PIN_SELECTOR_PRESETS}
                recoverableIds={state.recoverableAnnotationIds ?? []}
                linkedIds={state.linkedAnnotationIds ?? []}
                unknownIds={state.unknownTaskAnnotationIds ?? []}
                onRetry={id => void handleAnnotationAction({ replaceAnnotationId: id })}
                onDismiss={id => void handleAnnotationAction({ dismissAnnotationId: id })}
                selectorInput={selectorInput}
                elementTextInput={elementTextInput}
                commentInput={commentInput}
                busy={busy}
                annotating={activeAction === 'annotate'}
                createdTaskBanner={createdTaskBanner}
                annotations={state.annotations}
                pendingAnnotationCount={pendingAnnotationCount}
                onSelectorChange={setSelectorInput}
                onElementTextChange={setElementTextInput}
                onCommentChange={setCommentInput}
                onSubmitAnnotation={() => void handleSubmitAnnotation()}
                onCancelPin={() => setPinPoint(null)}
                onOpenTask={onOpenTask}
              />
            </section>
          )}

          {/* 3. 前后真实对比卡与无损回滚 */}
          {state.initialized && (
            <DemoDiffCard
              key={`${effectiveProjectId}:${state.currentCommitSha}`}
              snapshots={state.snapshots}
              allStagesMeta={state.allStagesMeta}
              currentCommitSha={state.currentCommitSha}
              safePreviewOrigin={safePreviewUrl}
              busy={busy}
              reverting={reverting}
              lastRevertNotice={lastRevertNotice}
              onRevertSnapshot={handleRevertSnapshot}
            />
          )}

          {/* 4. 双轨阶段验收卡 */}
          {state.initialized && (
            <DualTrackAcceptanceCard
              key={`${effectiveProjectId}:${state.currentStage}:${state.currentCommitSha}`}
              acceptance={state.acceptance}
              pendingAnnotationCount={pendingAnnotationCount}
              allowsPublishAttempt={Boolean(state.honestyMeta?.allowsPublishAttempt)}
              busy={busy}
              runningMachine={runningMachine}
              publishNotice={publishNotice}
              onRunMachineAcceptance={handleRunMachineAcceptance}
              onUpdateUserConfirmations={handleUpdateUserConfirmations}
              onProceedToPublish={() => {
                if (onOpenPublishStudio) {
                  onOpenPublishStudio(effectiveProjectId);
                } else {
                  setPublishNotice('双轨验收已通过并解锁！请前往「受控发布上线」页面完成上线准备。');
                }
              }}
            />
          )}
        </div>
      )}

      <InspirationDrawer
        open={inspOpen}
        projectId={effectiveProjectId}
        initialTargetPart={inspTargetPart}
        onClose={() => setInspOpen(false)}
        onAppliedToProject={() => {
          setNotice('已应用灵感试排效果。点击「刷新站点内容预览」即可在画布中查看更新后的页面。');
        }}
      />
    </main>
  );
}
