export interface DestroyableWindow {
  isDestroyed(): boolean;
}

export interface WillQuitEventLike {
  preventDefault(): void;
}

export type QuitCleanupState = 'idle' | 'cleaning' | 'done';

export interface WillQuitHandlerOptions {
  closeAll: () => Promise<void>;
  /** 退出前关闭所有项目级本地预览服务器端口，防止残留孤儿监听进程。 */
  stopPreviewServers?: () => Promise<void>;
  quit: () => void;
  timeoutMs?: number;
  /** 将最终退出调度到下一轮宏任务，避免 Electron 45 原生 will-quit 派发微任务期间丢失第二次 quit()。 */
  scheduleQuit?: (fn: () => void) => void;
}

export interface WillQuitController {
  handleWillQuit(event: WillQuitEventLike): void;
  getState(): QuitCleanupState;
}

const DEFAULT_QUIT_CLEANUP_TIMEOUT_MS = 5_000;

/**
 * 主进程 `will-quit` 异步清理控制器：
 * - 首次退出时阻止立即退出并异步等待 `closeAll()` 释放数据目录租约；
 * - 清理过程中重入的 `will-quit` 同样被拦截，避免并发重复关闭或提前退出；
 * - 清理或超时兜底结束后在下一轮宏任务切至 `done` 并触发 `quit()`，确保 Electron 45 稳定完成退出。
 */
export function createWillQuitHandler(opts: WillQuitHandlerOptions): WillQuitController {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_QUIT_CLEANUP_TIMEOUT_MS;
  const scheduleQuit = opts.scheduleQuit ?? ((fn: () => void) => { setTimeout(fn, 0); });
  let state: QuitCleanupState = 'idle';

  const handleWillQuit = (event: WillQuitEventLike): void => {
    if (state === 'done') return;
    event.preventDefault();
    if (state === 'cleaning') return;
    state = 'cleaning';

    let timer: ReturnType<typeof setTimeout> | undefined;
    let closePromise: Promise<void>;
    try {
      const storeClose = Promise.resolve(opts.closeAll()).catch(() => undefined);
      if (opts.stopPreviewServers) {
        const previewClose = Promise.resolve(opts.stopPreviewServers()).catch(() => undefined);
        closePromise = Promise.all([previewClose, storeClose]).then(() => undefined);
      } else {
        closePromise = storeClose;
      }
    } catch {
      closePromise = Promise.resolve();
    }
    const timeoutPromise = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.max(0, timeoutMs));
    });

    void Promise.race([closePromise, timeoutPromise]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
      scheduleQuit(() => {
        state = 'done';
        opts.quit();
      });
    });
  };

  return {
    handleWillQuit,
    getState: () => state,
  };
}

export interface MainWindowState<W extends DestroyableWindow = DestroyableWindow> {
  getWindow(): W | null;
  getActiveWindow(): W | null;
  isActiveWindow(candidate: W | null): boolean;
  setWindow(w: W | null): void;
  getPendingInit(): string | null;
  setPendingInit(p: string | null): void;
  beginPendingInitRequest(ownerWin: W | null): number | null;
  isCurrentPendingInitRequest(reqEpoch: number, ownerWin: W | null): boolean;
  commitPendingInit(epoch: number, ownerWin: W | null, targetPath: string): boolean;
  consumePendingInit(callerWin?: W | null): string | null;
  onWindowClosed(closedWin: W): void;
}

/**
 * 主窗口引用与待初始化目录状态管理器：
 * - 统一以 `win && !win.isDestroyed()` 判定存活窗口，消除非空断言；
 * - 通过首次异步前绑定的来源窗口与单调递增请求代际核验，防止旧窗口迟到返回污染新窗口的 `pendingInit`；
 * - 窗口关闭时同步清空主窗口引用与 `pendingInit`（忽略已被新窗口替换的旧窗口事件）。
 */
export function createMainWindowState<W extends DestroyableWindow = DestroyableWindow>(): MainWindowState<W> {
  let win: W | null = null;
  let pendingInit: string | null = null;
  let epoch = 0;

  const isActiveWindow = (candidate: W | null): boolean =>
    candidate !== null && win === candidate && !candidate.isDestroyed();

  return {
    getWindow: () => win,
    getActiveWindow: () => (win && !win.isDestroyed() ? win : null),
    isActiveWindow,
    setWindow: (w) => {
      win = w;
      pendingInit = null;
      epoch += 1;
    },
    getPendingInit: () => pendingInit,
    setPendingInit: (p) => {
      epoch += 1;
      pendingInit = p;
    },
    beginPendingInitRequest: (ownerWin) => {
      if (!isActiveWindow(ownerWin)) return null;
      pendingInit = null;
      epoch += 1;
      return epoch;
    },
    isCurrentPendingInitRequest: (reqEpoch, ownerWin) =>
      reqEpoch === epoch && isActiveWindow(ownerWin),
    commitPendingInit: (reqEpoch, ownerWin, targetPath) => {
      if (reqEpoch !== epoch || !isActiveWindow(ownerWin)) {
        return false;
      }
      pendingInit = targetPath;
      return true;
    },
    consumePendingInit: (callerWin) => {
      if (callerWin !== undefined) {
        if (!isActiveWindow(callerWin)) return null;
      }
      const target = pendingInit;
      pendingInit = null;
      epoch += 1;
      return target;
    },
    onWindowClosed: (closedWin) => {
      if (win === closedWin) {
        win = null;
        pendingInit = null;
        epoch += 1;
      }
    },
  };
}

export interface DialogResultLike {
  canceled: boolean;
  filePaths: string[];
}

export interface SaveDialogResultLike {
  canceled: boolean;
  filePath?: string;
}

/**
 * 安全的系统打开对话框调用器：
 * 主窗口存活时作为父窗口传入；主窗口缺失或已销毁时安全降级为取消结果。
 */
export async function showOpenDialogSafely<W extends DestroyableWindow, O, R extends DialogResultLike>(
  getActiveWin: () => W | null,
  showWithParent: (parent: W, options: O) => Promise<R>,
  options: O,
): Promise<R | { canceled: true; filePaths: [] }> {
  const parent = getActiveWin();
  if (!parent) return { canceled: true, filePaths: [] };
  return showWithParent(parent, options);
}

/**
 * 安全的系统保存对话框调用器（用于静态发布 ZIP 导出，路径仅在主进程流转）：
 * 主窗口存活时作为父窗口传入；主窗口缺失或已销毁时安全降级为取消结果。
 */
export async function showSaveDialogSafely<W extends DestroyableWindow, O, R extends SaveDialogResultLike>(
  getActiveWin: () => W | null,
  showWithParent: (parent: W, options: O) => Promise<R>,
  options: O,
): Promise<R | { canceled: true; filePath: undefined }> {
  const parent = getActiveWin();
  if (!parent) return { canceled: true, filePath: undefined };
  return showWithParent(parent, options);
}
