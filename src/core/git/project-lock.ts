import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * 项目级主仓写入互斥锁（ADR 0005 §2.8）：
 * - 按规范化后的项目真实根目录路径串行化所有写入主仓 Git 分支/工作区的操作
 *   （任务保存、任务撤销、Demo 脚手架初始化/升级、快照回滚、发布 Tag 代码回退等）；
 * - 使用 AsyncLocalStorage 支持同一异步调用链安全重入（如 DemoStore.bootstrap -> scaffoldNoviceSite），
 *   同时严格串行化同一项目的并发写入请求，防止后保存成果被并发撤销或脚手架覆盖。
 */

interface LockState {
  tail: Promise<void>;
  active: number;
}

const repoLocks = new Map<string, LockState>();
const heldRepos = new AsyncLocalStorage<Map<string, { released: boolean }>>();

async function normalizeRepoKey(repo: string): Promise<string> {
  try {
    return await fs.realpath(repo);
  } catch {
    return path.resolve(repo);
  }
}

export async function withProjectWriteLock<T>(repo: string, fn: () => Promise<T>): Promise<T> {
  const key = await normalizeRepoKey(repo);
  const currentHeld = heldRepos.getStore();
  const held = currentHeld?.get(key);
  if (held && !held.released) {
    return fn();
  }

  let state = repoLocks.get(key);
  if (!state) {
    state = { tail: Promise.resolve(), active: 0 };
    repoLocks.set(key, state);
  }

  const prev = state.tail;
  let releaseLock!: () => void;
  const currentDone = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });
  state.tail = currentDone;
  state.active += 1;

  await prev.catch(() => undefined);

  const token = { released: false };
  const nextHeld = new Map(currentHeld);
  nextHeld.set(key, token);

  try {
    return await heldRepos.run(nextHeld, fn);
  } finally {
    token.released = true;
    releaseLock();
    const latest = repoLocks.get(key);
    if (latest) {
      latest.active -= 1;
      if (latest.active <= 0 && latest.tail === currentDone) {
        repoLocks.delete(key);
      }
    }
  }
}

export async function isProjectWriteLocked(repo: string): Promise<boolean> {
  const key = await normalizeRepoKey(repo);
  const state = repoLocks.get(key);
  return !!state && state.active > 0;
}
