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

let tmpFileSeq = 0;

interface TargetInventory {
  dev: number;
  ino: number;
  mode: number;
}

async function inspectTargetReadOnly(
  safeTarget: string,
  expectedIdentity?: FileIdentity,
): Promise<TargetInventory | null> {
  let targetFh: fs.FileHandle;
  try {
    targetFh = await fs.open(
      safeTarget,
      fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0),
    );
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ELOOP' || code === 'EMLINK') {
      throw new WorktreeSecurityError('SYMLINK_REJECTED', '拒绝写入符号链接目标。');
    }
    if (code === 'EISDIR' || code === 'ENXIO') {
      throw new WorktreeSecurityError('NON_REGULAR_FILE', '拒绝写入非普通文件目标。');
    }
    if (code === 'ENOENT') {
      if (expectedIdentity) {
        throw new WorktreeSecurityError('IDENTITY_MISMATCH', '目标文件在读取与写入之间已消失，已拒绝写入。');
      }
      return null;
    }
    throw err;
  }
  try {
    const st = await targetFh.stat();
    if (!st.isFile()) {
      throw new WorktreeSecurityError('NON_REGULAR_FILE', '拒绝写入非普通文件目标。');
    }
    if (st.nlink > 1) {
      throw new WorktreeSecurityError('HARDLINK_REJECTED', '拒绝写入硬链接目标（可能影响任务副本外文件）。');
    }
    if (expectedIdentity && (st.dev !== expectedIdentity.dev || st.ino !== expectedIdentity.ino)) {
      throw new WorktreeSecurityError('IDENTITY_MISMATCH', '目标文件在读取与写入之间发生身份变化，已拒绝写入。');
    }
    return {
      dev: st.dev,
      ino: st.ino,
      mode: typeof st.mode === 'number' ? st.mode & 0o777 : 0o666,
    };
  } finally {
    await targetFh.close().catch(() => undefined);
  }
}

/**
 * 任务副本（worktree）代码文件写入原语（ADR 0006）：
 * - 复用 `path-guard.ts` 统一路径规则，在 `fs.mkdir` 之前逐级核验父目录物理边界，禁止在越界路径上建目录；
 * - 当传入 `expectedIdentity`（编辑已有文件）时，禁止 `fs.mkdir`，原文件或父目录消失时直接抛 `WorktreeSecurityError('IDENTITY_MISMATCH')` 且零空文件/目录副作用；
 * - 标准文件系统采用三步原子提交流水线：只读 `O_NOFOLLOW` 身份校验 → 同目录短名 `O_CREAT | O_EXCL | O_NOFOLLOW` 独占暂存文件完整写盘 → 原子 `link`（新建）或 `lstat` 复核后 `rename`（覆盖/编辑）；
 * - 任何写入/关闭/提交异常仅清理自身暂存文件、绝不触碰或删除 `safeTarget` 并原样保留首错引用；任何安全拒绝抛出 `WorktreeSecurityError` 供调用方记入 `blocked` 验收证据。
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

  // 3. 三步原子提交流水线：目标只读身份校验 → 同目录 O_EXCL 临时文件暂存 → 原子 link / rename 提交
  assertNotAborted(signal);
  const safeTarget = path.join(realParent, baseName);

  // 极简测试替身未实现 fs.rename 时保留最小兼容路径（标准 node:fs/promises 一律走下方原子暂存）
  if (typeof fs.rename !== 'function') {
    if (typeof fs.lstat === 'function') {
      try {
        const preSt = await fs.lstat(safeTarget);
        if (preSt.isSymbolicLink()) {
          throw new WorktreeSecurityError('SYMLINK_REJECTED', '拒绝写入符号链接目标。');
        }
        if (!preSt.isFile()) {
          throw new WorktreeSecurityError('NON_REGULAR_FILE', '拒绝写入非普通文件目标。');
        }
        if (preSt.nlink > 1) {
          throw new WorktreeSecurityError('HARDLINK_REJECTED', '拒绝写入硬链接目标（可能影响任务副本外文件）。');
        }
      } catch (lstatErr) {
        if (isEnoent(lstatErr)) {
          if (expectedIdentity) {
            throw new WorktreeSecurityError('IDENTITY_MISMATCH', '目标文件在读取与写入之间已消失，已拒绝写入。');
          }
        } else {
          throw lstatErr;
        }
      }
    }
    const fallbackFlags = expectedIdentity
      ? fsConstants.O_WRONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0)
      : fsConstants.O_WRONLY | fsConstants.O_CREAT | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);
    let fh: fs.FileHandle;
    try {
      fh = await fs.open(safeTarget, fallbackFlags, 0o666);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ELOOP' || code === 'EMLINK') {
        throw new WorktreeSecurityError('SYMLINK_REJECTED', '拒绝写入符号链接目标。');
      }
      if (code === 'EISDIR' || code === 'ENXIO') {
        throw new WorktreeSecurityError('NON_REGULAR_FILE', '拒绝写入非普通文件目标。');
      }
      if (expectedIdentity && code === 'ENOENT') {
        throw new WorktreeSecurityError('IDENTITY_MISMATCH', '目标文件在读取与写入之间已消失，已拒绝写入。');
      }
      throw err;
    }
    let hasErr = false;
    let firstErr: unknown;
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
      assertNotAborted(signal);
      const nextBuf = Buffer.from(content, 'utf8');
      if (typeof fh.write === 'function') {
        let written = 0;
        while (written < nextBuf.length) {
          assertNotAborted(signal);
          const { bytesWritten } = await fh.write(nextBuf, written, nextBuf.length - written, written);
          if (bytesWritten <= 0) throw new Error('写入文件未推进任何字节。');
          written += bytesWritten;
        }
      } else {
        await fh.writeFile(content, 'utf8');
      }
      if (st.size > nextBuf.length) {
        await fh.truncate(nextBuf.length);
      }
    } catch (err) {
      hasErr = true;
      firstErr = err;
    }
    try {
      await fh.close();
    } catch (closeErr) {
      if (!hasErr) {
        hasErr = true;
        firstErr = closeErr;
      }
    }
    if (hasErr) throw firstErr;
    return;
  }

  // 3.1 目标只读身份校验（零目标修改）
  const targetInventory = await inspectTargetReadOnly(safeTarget, expectedIdentity);
  assertNotAborted(signal);

  // 3.2 同目录短名独占临时文件完整写盘（失败仅清理 tmpPath，绝不触碰 safeTarget）
  let tmpPath = '';
  let tmpFh: fs.FileHandle | undefined;
  const stageFlags =
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0);
  const stageMode = targetInventory ? targetInventory.mode : 0o666;
  for (let attempt = 0; attempt < 16; attempt++) {
    assertNotAborted(signal);
    const candidate = path.join(
      realParent,
      `.studio-wt-tmp-${process.pid}-${Date.now().toString(36)}-${(++tmpFileSeq).toString(36)}`,
    );
    try {
      tmpFh = await fs.open(candidate, stageFlags, stageMode);
      tmpPath = candidate;
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST' && attempt < 15) {
        continue;
      }
      throw err;
    }
  }
  if (!tmpFh || !tmpPath) {
    throw new Error('无法在目标目录创建唯一暂存文件。');
  }

  const nextBuf = Buffer.from(content, 'utf8');
  let hasStageErr = false;
  let stageErr: unknown;
  try {
    assertNotAborted(signal);
    if (typeof tmpFh.write === 'function') {
      let written = 0;
      while (written < nextBuf.length) {
        assertNotAborted(signal);
        const { bytesWritten } = await tmpFh.write(nextBuf, written, nextBuf.length - written, written);
        if (bytesWritten <= 0) {
          throw new Error('写入暂存文件未推进任何字节。');
        }
        written += bytesWritten;
      }
    } else {
      await tmpFh.writeFile(content, 'utf8');
    }
  } catch (err) {
    hasStageErr = true;
    stageErr = err;
  }
  try {
    await tmpFh.close();
  } catch (closeErr) {
    if (!hasStageErr) {
      hasStageErr = true;
      stageErr = closeErr;
    }
  }
  if (hasStageErr) {
    if (typeof fs.unlink === 'function') {
      await fs.unlink(tmpPath).catch(() => undefined);
    }
    throw stageErr;
  }

  // 3.3 原子提交（新建走 link，覆盖/编辑走 lstat 复核 + rename；任何异常仅清理 tmpPath）
  try {
    assertNotAborted(signal);
    if (targetInventory === null) {
      if (typeof fs.link === 'function' && typeof fs.unlink === 'function') {
        let linked = false;
        try {
          await fs.link(tmpPath, safeTarget);
          linked = true;
        } catch (linkErr) {
          const code = (linkErr as NodeJS.ErrnoException).code;
          if (code === 'EEXIST') {
            await inspectTargetReadOnly(safeTarget);
            assertNotAborted(signal);
            await fs.rename(tmpPath, safeTarget);
            return;
          }
          if (code === 'ENOSYS' || code === 'EPERM' || code === 'EXDEV') {
            if (typeof fs.lstat === 'function') {
              try {
                const curSt = await fs.lstat(safeTarget);
                if (curSt.isSymbolicLink()) {
                  throw new WorktreeSecurityError('SYMLINK_REJECTED', '拒绝写入符号链接目标。');
                }
                if (!curSt.isFile()) {
                  throw new WorktreeSecurityError('NON_REGULAR_FILE', '拒绝写入非普通文件目标。');
                }
                if (curSt.nlink > 1) {
                  throw new WorktreeSecurityError('HARDLINK_REJECTED', '拒绝写入硬链接目标（可能影响任务副本外文件）。');
                }
              } catch (lstatErr) {
                if (!isEnoent(lstatErr)) throw lstatErr;
              }
            }
            assertNotAborted(signal);
            await fs.rename(tmpPath, safeTarget);
            return;
          }
          throw linkErr;
        }
        if (linked) {
          try {
            await fs.unlink(tmpPath);
            return;
          } catch (unlinkErr) {
            if (isEnoent(unlinkErr)) return;
            let tmpSt: Awaited<ReturnType<typeof fs.lstat>> | null = null;
            let targetSt: Awaited<ReturnType<typeof fs.lstat>> | null = null;
            if (typeof fs.lstat === 'function') {
              try {
                tmpSt = await fs.lstat(tmpPath);
              } catch (e) {
                if (isEnoent(e)) return;
                throw unlinkErr;
              }
              try {
                targetSt = await fs.lstat(safeTarget);
              } catch {
                throw unlinkErr;
              }
            }
            const isSameInode =
              tmpSt !== null && targetSt !== null && tmpSt.dev === targetSt.dev && tmpSt.ino === targetSt.ino;
            // 若目标文件已被并发进程替换为新 inode，绝不 rename 覆盖他方内容，直接重抛原 unlink 错误
            if (typeof fs.lstat === 'function' && !isSameInode) {
              throw unlinkErr;
            }
            try {
              await fs.rename(tmpPath, safeTarget);
              // POSIX rename(a, b) 对指向同一 inode 的硬链接是空操作（仍残留 nlink === 2）：
              // 严格核查是否真实收敛为 nlink === 1；lstat 异常绝不静默放行。
              if (typeof fs.lstat === 'function') {
                const afterTargetSt = await fs.lstat(safeTarget);
                let afterTmpSt: Awaited<ReturnType<typeof fs.lstat>> | null = null;
                try {
                  afterTmpSt = await fs.lstat(tmpPath);
                } catch (e) {
                  if (!isEnoent(e)) throw e;
                }
                if (
                  afterTmpSt !== null &&
                  afterTargetSt.dev === afterTmpSt.dev &&
                  afterTargetSt.ino === afterTmpSt.ino &&
                  afterTargetSt.nlink > 1
                ) {
                  await fs.unlink(safeTarget);
                  await fs.rename(tmpPath, safeTarget);
                }
                const finalSt = await fs.lstat(safeTarget);
                if (finalSt.nlink > 1) {
                  throw new Error('目标文件仍残留多重硬链接。');
                }
              }
              return;
            } catch {
              if (isSameInode && tmpSt !== null && typeof fs.lstat === 'function') {
                const rollbackSt = await fs.lstat(safeTarget).catch(() => null);
                if (rollbackSt !== null && rollbackSt.dev === tmpSt.dev && rollbackSt.ino === tmpSt.ino) {
                  await fs.unlink(safeTarget).catch(() => undefined);
                }
              }
              throw unlinkErr;
            }
          }
        }
      } else {
        await inspectTargetReadOnly(safeTarget);
        assertNotAborted(signal);
        await fs.rename(tmpPath, safeTarget);
        return;
      }
    }

    if (typeof fs.lstat === 'function') {
      let curSt: Awaited<ReturnType<typeof fs.lstat>> | null = null;
      try {
        curSt = await fs.lstat(safeTarget);
      } catch (err) {
        if (isEnoent(err)) {
          if (expectedIdentity) {
            throw new WorktreeSecurityError('IDENTITY_MISMATCH', '目标文件在读取与写入之间已消失，已拒绝写入。');
          }
          curSt = null;
        } else {
          throw err;
        }
      }
      if (curSt !== null) {
        if (curSt.isSymbolicLink()) {
          throw new WorktreeSecurityError('SYMLINK_REJECTED', '拒绝写入符号链接目标。');
        }
        if (!curSt.isFile()) {
          throw new WorktreeSecurityError('NON_REGULAR_FILE', '拒绝写入非普通文件目标。');
        }
        if (curSt.nlink > 1) {
          throw new WorktreeSecurityError('HARDLINK_REJECTED', '拒绝写入硬链接目标（可能影响任务副本外文件）。');
        }
        if (expectedIdentity && (curSt.dev !== expectedIdentity.dev || curSt.ino !== expectedIdentity.ino)) {
          throw new WorktreeSecurityError('IDENTITY_MISMATCH', '目标文件在读取与写入之间发生身份变化，已拒绝写入。');
        }
      }
    }
    assertNotAborted(signal);
    await fs.rename(tmpPath, safeTarget);
  } catch (commitErr) {
    if (typeof fs.unlink === 'function') {
      await fs.unlink(tmpPath).catch(() => undefined);
    }
    throw commitErr;
  }
}
