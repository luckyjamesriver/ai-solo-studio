import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const MAX_SYMLINK_DEPTH = 40;

export interface PathCompareOptions {
  /**
   * 仅 Windows 默认按大小写不敏感比较；POSIX（含 macOS 与 Linux）的 ALLOW 检查默认精确匹配，
   * 依赖原生 realpath 取得磁盘真实规范路径，防止大小写敏感 APFS / Linux 误把不同目录合并。
   * DENY 检查（isSensitiveReadPath / containsDotGit）全平台默认忽略大小写（fail-closed）。
   */
  caseInsensitive?: boolean;
}

export function isCaseInsensitivePlatform(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32';
}

export function normalizePathForCompare(targetPath: string, opts?: PathCompareOptions): string {
  const caseInsensitive = opts?.caseInsensitive ?? isCaseInsensitivePlatform();
  const resolved = path.resolve(targetPath);
  return caseInsensitive ? resolved.normalize('NFC').toLowerCase() : resolved;
}

/** 路径中任意一段是否为 `.git`（全平台统一忽略大小写，按 / 与 \ 保守切分，防止 APFS `.GIT` / `.Git` 绕过）。 */
export function containsDotGit(targetPath: string): boolean {
  return targetPath.split(/[\\/]/).some((seg) => seg.normalize('NFC').toLowerCase() === '.git');
}

/**
 * 判断目标路径是否落在指定根目录之内（含根目录本身）。
 * 使用规范化路径 + 分隔符边界比较，防止同前缀兄弟目录（如 `wt-evil`）绕过。
 * ALLOW 判定在 POSIX 默认精确大小写（配合原生 realpath 兼容大小写不敏感 APFS 且不误放行大小写敏感卷）。
 */
export function isInsideRoot(targetPath: string, rootPath: string, opts?: PathCompareOptions): boolean {
  const target = normalizePathForCompare(targetPath, opts);
  const root = normalizePathForCompare(rootPath, opts);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  return target === root || target.startsWith(prefix);
}

/**
 * 判断目标路径是否命中敏感读取拒绝清单。
 * 拒绝清单默认全平台强制大小写不敏感 + NFC 规范化（fail-closed，宁可多拒绝）。
 */
export function isSensitiveReadPath(
  targetPath: string,
  denyRoots: readonly string[],
  opts?: PathCompareOptions,
): boolean {
  const compareOpts: PathCompareOptions = { caseInsensitive: opts?.caseInsensitive ?? true };
  return denyRoots.some((d) => isInsideRoot(targetPath, d, compareOpts));
}

function isEnoent(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as NodeJS.ErrnoException).code === 'ENOENT';
}

/** 按实际平台语义切分路径段：POSIX 仅按 `/` 切分，不将 `\` 视为目录分隔符。 */
function splitRawSegments(raw: string, platform: NodeJS.Platform = process.platform): string[] {
  const sepRe = platform === 'win32' ? /[\\/]+/ : /\/+/;
  return raw.split(sepRe).filter((seg) => seg !== '' && seg !== '.');
}

function assertValidTargetPath(target: string): void {
  if (!target || target.includes('\0')) {
    throw new Error(`非法路径：${JSON.stringify(target)}`);
  }
}

function makeEnotdirError(target: string): NodeJS.ErrnoException {
  const err = new Error(`路径段不是目录，拒绝解析：${target}`) as NodeJS.ErrnoException;
  err.code = 'ENOTDIR';
  return err;
}

interface WalkState {
  current: string;
  currentIsDir: boolean;
  missingSuffix: string[];
}

function walkQueueSync(state: WalkState, queue: string[], originalTarget: string): WalkState {
  const realpathNative = fs.realpathSync.native ?? fs.realpathSync;
  let { current, currentIsDir } = state;
  const missingSuffix = [...state.missingSuffix];
  let hops = 0;

  while (queue.length > 0) {
    const seg = queue.shift()!;
    if (seg === '..') {
      if (missingSuffix.length > 0) {
        missingSuffix.pop();
      } else {
        if (!currentIsDir) {
          throw makeEnotdirError(originalTarget);
        }
        current = path.dirname(current);
        currentIsDir = true;
      }
      continue;
    }
    if (missingSuffix.length > 0) {
      missingSuffix.push(seg);
      continue;
    }
    const candidate = path.join(current, seg);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(candidate);
    } catch (err) {
      if (!isEnoent(err)) throw err;
      current = realpathNative(current);
      missingSuffix.push(seg);
      continue;
    }
    if (st.isSymbolicLink()) {
      if (++hops > MAX_SYMLINK_DEPTH) {
        throw new Error(`符号链接层数过多，拒绝解析路径：${originalTarget}`);
      }
      const linkTarget = fs.readlinkSync(candidate);
      if (path.isAbsolute(linkTarget)) {
        current = path.parse(linkTarget).root;
        currentIsDir = true;
        queue.unshift(...splitRawSegments(linkTarget.slice(current.length)));
      } else {
        currentIsDir = true;
        queue.unshift(...splitRawSegments(linkTarget));
      }
      continue;
    }
    current = candidate;
    currentIsDir = st.isDirectory();
  }

  return { current, currentIsDir, missingSuffix };
}

function resolveStateSync(target: string): WalkState {
  assertValidTargetPath(target);
  const realpathNative = fs.realpathSync.native ?? fs.realpathSync;
  let start: WalkState;
  let queue: string[];
  if (path.isAbsolute(target)) {
    const root = path.parse(target).root;
    start = { current: root, currentIsDir: true, missingSuffix: [] };
    queue = splitRawSegments(target.slice(root.length));
  } else {
    start = { current: realpathNative(process.cwd()), currentIsDir: true, missingSuffix: [] };
    queue = splitRawSegments(target);
  }
  const result = walkQueueSync(start, queue, target);
  if (result.missingSuffix.length === 0) {
    return {
      current: realpathNative(result.current),
      currentIsDir: result.currentIsDir,
      missingSuffix: [],
    };
  }
  return result;
}

function finalizeStateSync(state: WalkState): string {
  const realpathNative = fs.realpathSync.native ?? fs.realpathSync;
  if (state.missingSuffix.length === 0) {
    return realpathNative(state.current);
  }
  return path.join(state.current, ...state.missingSuffix);
}

/**
 * 同步逐级物理路径解析（禁止 upfront `path.resolve()` 提前词法折叠 `..`）：
 * - 从根/物理 cwd 出发按路径段从左到右逐级展开符号链接，确保 `/tmp/..` 解析为 `/private`；
 * - 仅将 `ENOENT` 视为路径段尚不存在，其余错误（`EACCES`/`EPERM`/`ENOTDIR`/`ELOOP` 等）一律向上抛出（fail-closed）；
 * - 使用 `fs.realpathSync.native` 规范化已存在前缀，取得 macOS APFS 磁盘真实大小写；
 * - 限制最大符号链接展开深度以防循环。
 */
export function resolveRealOrNearestSync(target: string): string {
  return finalizeStateSync(resolveStateSync(target));
}

/**
 * 基于物理基准目录的同步逐级路径解析：
 * - 绝对路径直接从根目录逐级解析；
 * - 相对路径从 `baseRealDir` 出发按原始路径段逐级展开符号链接，杜绝调用方提前 `path.join` 折叠 `..`。
 */
export function resolveFromBaseSync(baseRealDir: string, rawInput: string): string {
  assertValidTargetPath(baseRealDir);
  if (!path.isAbsolute(baseRealDir)) {
    throw new Error(`基准目录必须是绝对路径：${baseRealDir}`);
  }
  assertValidTargetPath(rawInput);

  if (path.isAbsolute(rawInput)) {
    return resolveRealOrNearestSync(rawInput);
  }
  const baseState = resolveStateSync(baseRealDir);
  const finalState = walkQueueSync(baseState, splitRawSegments(rawInput), rawInput);
  return finalizeStateSync(finalState);
}

async function walkQueueAsync(state: WalkState, queue: string[], originalTarget: string): Promise<WalkState> {
  let { current, currentIsDir } = state;
  const missingSuffix = [...state.missingSuffix];
  let hops = 0;

  while (queue.length > 0) {
    const seg = queue.shift()!;
    if (seg === '..') {
      if (missingSuffix.length > 0) {
        missingSuffix.pop();
      } else {
        if (!currentIsDir) {
          throw makeEnotdirError(originalTarget);
        }
        current = path.dirname(current);
        currentIsDir = true;
      }
      continue;
    }
    if (missingSuffix.length > 0) {
      missingSuffix.push(seg);
      continue;
    }
    const candidate = path.join(current, seg);
    let st: fs.Stats;
    try {
      st = await fsp.lstat(candidate);
    } catch (err) {
      if (!isEnoent(err)) throw err;
      current = await fsp.realpath(current);
      missingSuffix.push(seg);
      continue;
    }
    if (st.isSymbolicLink()) {
      if (++hops > MAX_SYMLINK_DEPTH) {
        throw new Error(`符号链接层数过多，拒绝解析路径：${originalTarget}`);
      }
      const linkTarget = await fsp.readlink(candidate);
      if (path.isAbsolute(linkTarget)) {
        current = path.parse(linkTarget).root;
        currentIsDir = true;
        queue.unshift(...splitRawSegments(linkTarget.slice(current.length)));
      } else {
        currentIsDir = true;
        queue.unshift(...splitRawSegments(linkTarget));
      }
      continue;
    }
    current = candidate;
    currentIsDir = st.isDirectory();
  }

  return { current, currentIsDir, missingSuffix };
}

async function resolveStateAsync(target: string): Promise<WalkState> {
  assertValidTargetPath(target);
  let start: WalkState;
  let queue: string[];
  if (path.isAbsolute(target)) {
    const root = path.parse(target).root;
    start = { current: root, currentIsDir: true, missingSuffix: [] };
    queue = splitRawSegments(target.slice(root.length));
  } else {
    start = { current: await fsp.realpath(process.cwd()), currentIsDir: true, missingSuffix: [] };
    queue = splitRawSegments(target);
  }
  const result = await walkQueueAsync(start, queue, target);
  if (result.missingSuffix.length === 0) {
    return {
      current: await fsp.realpath(result.current),
      currentIsDir: result.currentIsDir,
      missingSuffix: [],
    };
  }
  return result;
}

async function finalizeStateAsync(state: WalkState): Promise<string> {
  if (state.missingSuffix.length === 0) {
    return fsp.realpath(state.current);
  }
  return path.join(state.current, ...state.missingSuffix);
}

/**
 * 异步逐级物理路径解析，与 `resolveRealOrNearestSync` 语义完全一致。
 */
export async function resolveRealOrNearestParent(target: string): Promise<string> {
  return finalizeStateAsync(await resolveStateAsync(target));
}

/**
 * 基于物理基准目录的异步逐级路径解析，与 `resolveFromBaseSync` 语义完全一致。
 */
export async function resolveFromBase(baseRealDir: string, rawInput: string): Promise<string> {
  assertValidTargetPath(baseRealDir);
  if (!path.isAbsolute(baseRealDir)) {
    throw new Error(`基准目录必须是绝对路径：${baseRealDir}`);
  }
  assertValidTargetPath(rawInput);

  if (path.isAbsolute(rawInput)) {
    return resolveRealOrNearestParent(rawInput);
  }
  const baseState = await resolveStateAsync(baseRealDir);
  const finalState = await walkQueueAsync(baseState, splitRawSegments(rawInput), rawInput);
  return finalizeStateAsync(finalState);
}
