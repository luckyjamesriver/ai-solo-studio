import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  containsDotGit,
  isInsideRoot,
  resolveRealOrNearestParent,
} from '../executor/path-guard.js';

export type WorktreeSecurityErrorCode =
  | 'INVALID_PATH'
  | 'BOUNDARY_VIOLATION'
  | 'SYMLINK_REJECTED'
  | 'HARDLINK_REJECTED'
  | 'NON_REGULAR_FILE'
  | 'IDENTITY_MISMATCH';

export class WorktreeSecurityError extends Error {
  constructor(
    readonly code: WorktreeSecurityErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'WorktreeSecurityError';
  }
}

export interface FileIdentity {
  dev: number;
  ino: number;
}

export interface WriteWorktreeOptions {
  allowedRoots?: readonly string[];
  expectedIdentity?: FileIdentity;
  signal?: AbortSignal;
}

function isEnoent(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as NodeJS.ErrnoException).code === 'ENOENT';
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('写入操作已中止。') as NodeJS.ErrnoException;
    err.name = 'AbortError';
    err.code = 'ABORT_ERR';
    throw err;
  }
}

/**
 * 任务副本（worktree）代码文件写入原语（ADR 0006）：
 * - 复用 `path-guard.ts` 统一路径规则，在 `fs.mkdir` 之前逐级核验父目录物理边界，禁止在越界路径上建目录；
 * - 当传入 `expectedIdentity`（编辑已有文件）时，禁止 `fs.mkdir` 且打开标志严禁包含 `O_CREAT`，
 *   原文件或父目录消失时直接抛 `WorktreeSecurityError('IDENTITY_MISMATCH')` 且零空文件/目录副作用；
 * - 以 `O_NOFOLLOW`（不含 `O_TRUNC`）打开目标，在截断前核验普通文件、非硬链接（`nlink <= 1`）及 `expectedIdentity`（`dev`/`ino`）；
 * - 任何安全拒绝均抛出 `WorktreeSecurityError`，供调用方转换为结构化 `blocked` 验收证据。
 */
export async function writeWorktreeTextFile(
  targetAbs: string,
  content: string,
  optsOrRoots?: readonly string[] | WriteWorktreeOptions,
): Promise<void> {
  const opts: WriteWorktreeOptions = Array.isArray(optsOrRoots)
    ? { allowedRoots: optsOrRoots }
    : ((optsOrRoots ?? {}) as WriteWorktreeOptions);
  const allowedRoots = opts.allowedRoots;
  const expectedIdentity = opts.expectedIdentity;
  const signal = opts.signal;

  assertNotAborted(signal);

  if (!targetAbs || !path.isAbsolute(targetAbs) || targetAbs.includes('\0')) {
    throw new WorktreeSecurityError('INVALID_PATH', '非法的任务副本写入路径。');
  }
  if (containsDotGit(targetAbs)) {
    throw new WorktreeSecurityError('BOUNDARY_VIOLATION', '禁止写入 .git 目录内容。');
  }
  const parentDir = path.dirname(targetAbs);
  const baseName = path.basename(targetAbs);
  if (!baseName || baseName === '.' || baseName === '..' || baseName.normalize('NFC').toLowerCase() === '.git') {
    throw new WorktreeSecurityError('INVALID_PATH', '非法的目标文件名。');
  }

  // 直接将传入的 allowedRoots 视为启动时已钉死的物理规范根，严禁在写入期重新 realpath（防目录改向 TOCTOU 越权写入）
  let pinnedAllowedRoots: string[] | undefined;
  if (allowedRoots && allowedRoots.length > 0) {
    pinnedAllowedRoots = allowedRoots.map((r) => {
      if (!r || !path.isAbsolute(r) || r.includes('\0')) {
        throw new WorktreeSecurityError('BOUNDARY_VIOLATION', '非法的允许写入根目录，已拒绝写入。');
      }
      if (containsDotGit(r)) {
        throw new WorktreeSecurityError('BOUNDARY_VIOLATION', '允许写入根目录包含 .git，已拒绝写入。');
      }
      return r;
    });
  }

  // 1. 建目录/打开前逐级核验父目录物理路径边界
  let resolvedParent: string;
  try {
    resolvedParent = await resolveRealOrNearestParent(parentDir);
  } catch (err) {
    throw new WorktreeSecurityError(
      'BOUNDARY_VIOLATION',
      `无法核验父目录物理身份（${(err as NodeJS.ErrnoException).code ?? 'ERROR'}），已拒绝写入。`,
    );
  }
  if (containsDotGit(resolvedParent)) {
    throw new WorktreeSecurityError('BOUNDARY_VIOLATION', '目标祖先目录包含 .git，已拒绝写入。');
  }
  if (pinnedAllowedRoots && !pinnedAllowedRoots.some((r) => isInsideRoot(resolvedParent, r))) {
    throw new WorktreeSecurityError('BOUNDARY_VIOLATION', '目标祖先目录超出允许的可写范围，已拒绝创建目录或写入。');
  }

  // 2. 编辑已有文件（expectedIdentity）严禁创建父目录；新建/覆盖文件建目录前校验取消并复核真实父目录边界
  assertNotAborted(signal);
  let realParent: string;
  if (expectedIdentity) {
    try {
      realParent = await fs.realpath(resolvedParent);
    } catch (err) {
      if (isEnoent(err)) {
        throw new WorktreeSecurityError('IDENTITY_MISMATCH', '目标文件所在目录在读取与写入之间已消失，已拒绝写入。');
      }
      throw new WorktreeSecurityError(
        'BOUNDARY_VIOLATION',
        `无法核验真实父目录（${(err as NodeJS.ErrnoException).code ?? 'ERROR'}），已拒绝写入。`,
      );
    }
  } else {
    await fs.mkdir(resolvedParent, { recursive: true });
    realParent = await fs.realpath(resolvedParent);
  }
  if (containsDotGit(realParent)) {
    throw new WorktreeSecurityError('BOUNDARY_VIOLATION', '目标真实父目录包含 .git，已拒绝写入。');
  }
  if (pinnedAllowedRoots && !pinnedAllowedRoots.some((r) => isInsideRoot(realParent, r))) {
    throw new WorktreeSecurityError('BOUNDARY_VIOLATION', '目标真实父目录超出允许的可写范围，已拒绝写入。');
  }

  // 3. 打开前校验取消；以 O_NOFOLLOW 打开（不先截断；expectedIdentity 时禁止 O_CREAT），核验普通文件、非硬链接与文件身份后再截断写入
  assertNotAborted(signal);
  const safeTarget = path.join(realParent, baseName);
  const flags = expectedIdentity
    ? fsConstants.O_WRONLY | (fsConstants.O_NOFOLLOW ?? 0)
    : fsConstants.O_WRONLY | fsConstants.O_CREAT | (fsConstants.O_NOFOLLOW ?? 0);
  let fh: fs.FileHandle;
  try {
    fh = await fs.open(safeTarget, flags, 0o666);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ELOOP' || code === 'EMLINK') {
      throw new WorktreeSecurityError('SYMLINK_REJECTED', '拒绝写入符号链接目标。');
    }
    if (code === 'EISDIR') {
      throw new WorktreeSecurityError('NON_REGULAR_FILE', '拒绝写入非普通文件目标。');
    }
    if (expectedIdentity && code === 'ENOENT') {
      throw new WorktreeSecurityError('IDENTITY_MISMATCH', '目标文件在读取与写入之间已消失，已拒绝写入。');
    }
    throw err;
  }
  try {
    const st = await fh.stat();
    if (!st.isFile()) {
      throw new WorktreeSecurityError('NON_REGULAR_FILE', '拒绝写入非普通文件目标。');
    }
    if (st.nlink > 1) {
      throw new WorktreeSecurityError('HARDLINK_REJECTED', '拒绝写入硬链接目标（可能影响任务副本外文件）。');
    }
    if (expectedIdentity && (st.dev !== expectedIdentity.dev || st.ino !== expectedIdentity.ino)) {
      throw new WorktreeSecurityError('IDENTITY_MISMATCH', '目标文件在读取与写入之间发生身份变化，已拒绝写入。');
    }
    // 截断与写盘前最后一道取消检查：一旦进入 truncate(0) 即完整落盘，绝不留下半截断空文件
    assertNotAborted(signal);
    await fh.truncate(0);
    await fh.writeFile(content, 'utf8');
  } finally {
    await fh.close();
  }
}
