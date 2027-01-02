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
  createOnly?: boolean;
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
 * 任务副本（worktree）文本文件写入原语（ADR 0006）：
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
  return writeWorktreeBuffer(targetAbs, Buffer.from(content, 'utf8'), optsOrRoots);
}

/**
 * 受控二进制文件原子写入原语（ADR 0006，供静态发布 ZIP 导出等受控场景使用）：
 * 与 `writeWorktreeTextFile` 共用完全一致的 `O_NOFOLLOW`、拒符号链接/硬链接、禁 `.git` 与同目录独占临时文件原子提交流水线。
 */
export async function writeWorktreeBinaryFile(
  targetAbs: string,
  content: Uint8Array,
  optsOrRoots?: readonly string[] | WriteWorktreeOptions,
): Promise<void> {
  if (!(content instanceof Uint8Array)) {
    throw new WorktreeSecurityError('INVALID_PATH', '非法的二进制写入内容。');
  }
  const buf = Buffer.isBuffer(content)
    ? content
    : Buffer.from(content.buffer, content.byteOffset, content.byteLength);
  return writeWorktreeBuffer(targetAbs, buf, optsOrRoots);
}

async function writeWorktreeBuffer(
  targetAbs: string,
  nextBuf: Buffer,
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
  if (!opts.createOnly && typeof fs.rename !== 'function') {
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
      if (typeof fh.write === 'function') {
        let written = 0;
        while (written < nextBuf.length) {
          assertNotAborted(signal);
          const { bytesWritten } = await fh.write(nextBuf, written, nextBuf.length - written, written);
          if (bytesWritten <= 0) throw new Error('写入文件未推进任何字节。');
          written += bytesWritten;
        }
      } else {
        await fh.writeFile(nextBuf);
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
      await tmpFh.writeFile(nextBuf);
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
    if (opts.createOnly) {
      await fs.link(tmpPath, safeTarget);
      await fs.unlink(tmpPath);
      return;
    }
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
            if (isEnoent(unlinkErr)) {
              if (typeof fs.lstat === 'function') {
                let targetSt: Awaited<ReturnType<typeof fs.lstat>> | null = null;
                try {
                  targetSt = await fs.lstat(safeTarget);
                } catch (lstatErr) {
                  if (!isEnoent(lstatErr)) throw lstatErr;
                }
                if (targetSt !== null && targetSt.nlink > 1) {
                  throw unlinkErr;
                }
              }
              return;
            }
            // 绝不 rename、绝不触碰或删除 safeTarget，直接重抛原 unlinkErr（外层 catch 仅对 tmpPath 做 best-effort 清理）
            throw unlinkErr;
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

/**
 * 在受控临时试验 worktree 中安全移除已不再准许公开的旧派生文件（如改为私有草稿的详情页或取消授权的图片）。
 */
export async function removeWorktreeFileIfPresent(
  targetAbs: string,
  opts: { allowedRoots: readonly string[] },
): Promise<void> {
  if (!targetAbs || !path.isAbsolute(targetAbs) || targetAbs.includes('\0') || containsDotGit(targetAbs)) {
    throw new WorktreeSecurityError('INVALID_PATH', '非法的试验副本删除路径。');
  }
  if (!opts.allowedRoots.some((r) => isInsideRoot(targetAbs, r) && targetAbs !== r)) {
    throw new WorktreeSecurityError('BOUNDARY_VIOLATION', '目标路径超出允许的试验副本边界。');
  }
  try {
    const st = await fs.lstat(targetAbs);
    if (st.isSymbolicLink() || !st.isFile()) return;
    await fs.unlink(targetAbs);
  } catch (err) {
    if (isEnoent(err)) return;
    throw err;
  }
}
