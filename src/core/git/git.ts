import path from 'node:path';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import os from 'node:os';
import { run, isSuccess } from '../proc/run.js';
import { hostEnv } from '../env/host-env.js';
import { atomicWrite, ensureLine, makeDir, removeFile } from '../persistence/files.js';

export class GitError extends Error {
  constructor(
    message: string,
    public readonly stderr: string,
    public readonly truncated = false,
  ) {
    // 只摘录固定诊断词，避免把路径、远端凭据或多行命令输出带入界面。
    const reasons = stderr.match(/config\.lock|index\.lock|unable to create|cannot lock ref|could not lock config file|already exists|file exists|permission denied|no space left on device|not a git repository|invalid reference|already checked out|is already used by worktree|no such file or directory|read-only file system|operation not permitted/gi);
    super(reasons ? `${message}（${[...new Set(reasons)].slice(0, 4).join(' / ')}）` : message);
  }
}

/**
 * 受控 Git 执行层（B4-plan 第 1 节）：宿主所有 git 调用都只经过 git() 这一个函数。
 * 固定附加的 -c 参数让项目配置里的钩子、fsmonitor、签名程序、外部 diff、分页器全部失效；
 * 这些是“关闭会执行项目自带程序的入口”，不改变文件内容语义。
 * 做不到“关闭后内容语义不变”的入口（filter / merge / diff 驱动、git-lfs）不在这里关闭，而是由 detectExternalDrivers 检测后停止。
 * GIT_CONFIG_NOSYSTEM 不设置（会改变用户语义）。
 */
export const SAFE_GIT_CONFIG: readonly string[] = [
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false',
  '-c', 'commit.gpgsign=false',
  '-c', 'tag.gpgsign=false',
  '-c', 'diff.external=',
  '-c', 'core.pager=cat',
];

const hostGitEnv = (extra?: Record<string, string>): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...hostEnv(), GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' };
  // 继承来的这些变量会让 git 操作落到别的仓库或索引上；外部 diff 程序一律清空
  for (const k of ['GIT_EXTERNAL_DIFF', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PAGER']) delete env[k];
  return { ...env, ...(extra ?? {}) };
};

/** 按子命令补充固定参数：diff 类不调用外部 diff 与 textconv；提交与合并不运行钩子。 */
function decorate(args: string[]): string[] {
  const [cmd, ...rest] = args;
  if (cmd === 'diff' || cmd === 'log' || cmd === 'show') return [cmd, '--no-ext-diff', '--no-textconv', ...rest];
  if (cmd === 'commit') return [cmd, '--no-verify', ...rest];
  if (cmd === 'merge' && !rest.some((a) => a === '--abort' || a === '--quit' || a === '--continue')) return [cmd, '--no-verify', ...rest];
  return args;
}

/**
 * 内部目录：应用元数据（.studio）与依赖/工具缓存（node_modules）。
 * R1 数据完整性规则：
 *  - **已跟踪文件绝不因目录名称被剔除**：HEAD 里已存在的路径永远保留其修改/删除；
 *  - 只有「未被 HEAD 跟踪」的内部目录内容才从内容 tree / 改动清单中剔除（例如 Vitest 写的 node_modules/.vite）；
 *  - 全程只用临时索引，不触碰工作树自己的索引，因此不会污染用户 Git 索引。
 */
const INTERNAL_DIRS = ['.studio', 'node_modules'] as const;

async function headTrackedPaths(dir: string, env: Record<string, string>): Promise<Set<string>> {
  const out = await git(dir, ['ls-tree', '-r', '-z', '--name-only', 'HEAD'], { env });
  return new Set(out.split('\0').filter(Boolean));
}

async function stagedPathsUnderInternalDirs(dir: string, env: Record<string, string>): Promise<string[]> {
  const out = await git(dir, ['ls-files', '-z', '--cached', '--', ...INTERNAL_DIRS], { env });
  return out.split('\0').filter(Boolean);
}

/** 从（临时）索引里只剔除「内部目录下、且未被 HEAD 跟踪」的条目；已跟踪文件一律保留。 */
async function stripUntrackedInternal(dir: string, env: Record<string, string>): Promise<void> {
  const staged = await stagedPathsUnderInternalDirs(dir, env);
  if (staged.length === 0) return;
  const tracked = await headTrackedPaths(dir, env);
  const toRemove = staged.filter((p) => !tracked.has(p));
  if (toRemove.length === 0) return;
  // -z + --stdin：文件名里的空格/引号不会被误解析
  await git(dir, ['update-index', '--force-remove', '-z', '--stdin'], { env, stdin: toRemove.join('\0') + '\0' });
}

function tempIndexPath(): string {
  return path.join(os.tmpdir(), `studio-tree-index-${crypto.randomBytes(8).toString('hex')}`);
}

export interface GitOptions {
  /** 追加的环境变量（例如 GIT_INDEX_FILE 指向临时索引） */
  env?: Record<string, string>;
  stdin?: string;
  /** 允许覆盖默认输出字节上限（默认 16MB，防止大型仓库文件清单静默截断） */
  maxOutputBytes?: number;
  /** 仅人类预览类文本 diff 可显式允许截断；默认 false（截断即 fail-closed 报错，防止机器解析漏文件） */
  allowTruncated?: boolean;
}

const DEFAULT_GIT_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export async function git(cwd: string, args: string[], opts: GitOptions = {}): Promise<string> {
  // R3-04：宿主传入的路径一律按**字面路径**解释。默认 pathspec 会把 `*`/`?` 当通配、
  // 把根目录下以 `:` 开头的文件名当 magic —— 前者会把别的文件算进来（假阳性），后者会静默漏检（假阴性）。
  const r = await run('git', ['--literal-pathspecs', ...SAFE_GIT_CONFIG, ...decorate(args)], {
    cwd,
    env: hostGitEnv(opts.env),
    timeoutMs: 60_000,
    maxOutputBytes: opts.maxOutputBytes ?? DEFAULT_GIT_MAX_OUTPUT_BYTES,
    ...(opts.stdin !== undefined ? { stdin: opts.stdin } : {}),
  });
  if (!isSuccess(r)) throw new GitError(`git ${args[0]} 失败`, r.stderr || r.stdout);
  if (r.stdoutTruncated && !opts.allowTruncated) {
    throw new GitError(
      `git ${args[0]} 输出超出上限被截断，已中止操作以防止文件清单或差异核对不完整`,
      r.stderr,
      true,
    );
  }
  return r.stdout;
}

async function gitBuffer(cwd: string, args: string[], opts: GitOptions = {}): Promise<Buffer> {
  const r = await run('git', ['--literal-pathspecs', ...SAFE_GIT_CONFIG, ...decorate(args)], {
    cwd,
    env: hostGitEnv(opts.env),
    timeoutMs: 60_000,
    maxOutputBytes: opts.maxOutputBytes ?? DEFAULT_GIT_MAX_OUTPUT_BYTES,
    captureStdoutBuffer: true,
    ...(opts.stdin !== undefined ? { stdin: opts.stdin } : {}),
  });
  if (!isSuccess(r)) throw new GitError(`git ${args[0]} 失败`, r.stderr);
  if (r.stdoutTruncated && !opts.allowTruncated) {
    throw new GitError(
      `git ${args[0]} 输出超出上限被截断，已中止操作以防止二进制数据不完整`,
      r.stderr,
      true,
    );
  }
  return r.stdoutBuffer ?? Buffer.alloc(0);
}

async function gitOk(cwd: string, args: string[]): Promise<boolean> {
  try {
    await git(cwd, args);
    return true;
  } catch {
    return false;
  }
}

export async function isRepo(dir: string): Promise<boolean> {
  try {
    const out = await git(dir, ['rev-parse', '--is-inside-work-tree']);
    return out.trim() === 'true';
  } catch {
    return false;
  }
}

/** 初始化仓库并创建第一个保存点。只应在用户同意后调用。 */
export async function initRepo(dir: string): Promise<void> {
  await git(dir, ['init', '-b', 'main']);
  await ensureIdentity(dir);
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '--allow-empty', '-m', 'studio: 初始保存点']);
}

/** 仓库若无提交者身份则设置一个仅限本仓库的默认身份，避免提交失败。 */
export async function ensureIdentity(dir: string): Promise<void> {
  const has = async (k: string) => {
    try {
      return (await git(dir, ['config', k])).trim().length > 0;
    } catch {
      return false;
    }
  };
  if (!(await has('user.name'))) await git(dir, ['config', 'user.name', 'AI Solo Studio']);
  if (!(await has('user.email'))) await git(dir, ['config', 'user.email', 'studio@localhost']);
}

export async function currentBranch(dir: string): Promise<string> {
  return (await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
}

export async function headSha(dir: string): Promise<string> {
  return (await git(dir, ['rev-parse', 'HEAD'])).trim();
}

/**
 * 未提交改动的文件（含未跟踪文件；忽略 .studio/ 内部目录）。
 * 使用 -z 输出，文件名里有空格或中文也不会被转义。
 */
export async function dirtyFiles(dir: string): Promise<string[]> {
  const out = await git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const parts = out.split('\0');
  const files: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (!e) continue;
    const xy = e.slice(0, 2);
    const p = e.slice(3);
    if (/[RC]/.test(xy)) i++; // 重命名/复制后面跟着原路径
    if (p === '.studio' || p.startsWith('.studio/')) continue;
    files.push(p);
  }
  return files;
}

/** 列出指定已提交版本（40 位 SHA 或 HEAD）中全部已跟踪的相对 POSIX 文件路径（零未跟踪、零 .gitignore 文件）。 */
export async function listTrackedPathsAtCommit(dir: string, rev: string): Promise<string[]> {
  if (rev !== 'HEAD' && !/^[0-9a-f]{40}$/.test(rev)) {
    throw new Error(`非法的 Git 提交版本：${rev}`);
  }
  const out = await git(dir, ['ls-tree', '-r', '-z', '--name-only', rev]);
  return out.split('\0').filter(Boolean);
}

export async function isClean(dir: string): Promise<boolean> {
  return (await dirtyFiles(dir)).length === 0;
}

/** 仓库根目录的真实路径；dir 不在任何仓库内则返回 null。 */
export async function repoRoot(dir: string): Promise<string | null> {
  try {
    const out = (await git(dir, ['rev-parse', '--show-toplevel'])).trim();
    return out ? await fs.realpath(out) : null;
  } catch {
    return null;
  }
}

/** 未提交改动的文件数（含未跟踪文件；忽略 .studio/ 内部目录）。 */
export async function uncommittedCount(dir: string): Promise<number> {
  return (await dirtyFiles(dir)).length;
}

export async function refExists(dir: string, ref: string): Promise<boolean> {
  return gitOk(dir, ['rev-parse', '--verify', '--quiet', ref]);
}

/** 解析任意修订名到完整的 40 位提交哈希；不存在返回 null。 */
export async function resolveCommit(dir: string, rev: string): Promise<string | null> {
  if (!rev || rev.startsWith('-')) return null;
  try {
    const out = (await git(dir, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`])).trim();
    return /^[0-9a-f]{40}$/.test(out) ? out : null;
  } catch {
    return null;
  }
}

/** a 是否是 b 的祖先（含相同提交） */
export async function isAncestor(dir: string, a: string, b: string): Promise<boolean> {
  return gitOk(dir, ['merge-base', '--is-ancestor', a, b]);
}

export async function mergeInProgress(dir: string): Promise<boolean> {
  return refExists(dir, 'MERGE_HEAD');
}

export interface Worktree {
  path: string;
  branch: string;
  baseSha: string;
}

export function taskBranch(taskId: string): string {
  if (!/^[a-z0-9-]{1,64}$/.test(taskId)) throw new Error(`非法任务 ID：${taskId}`);
  return `studio/task-${taskId}`;
}

/** 各轮代码保留的 Git 引用名（refs/studio/rounds/<taskId>/<n>，防止被 Git GC 清理）。 */
export function roundRefName(taskId: string, round: number): string {
  taskBranch(taskId);
  if (!Number.isInteger(round) || round < 1) throw new Error(`非法的轮次编号：${round}`);
  return `refs/studio/rounds/${taskId}/${round}`;
}

/**
 * 为某一轮的验收快照创建孤立提交并挂载引用 refs/studio/rounds/<taskId>/<n>：
 * 提交父节点为该轮基线 parent（roundBaseSha），确保该轮代码与基线均不被 git gc 清理，同时不触碰主分支与工作区。
 */
export async function saveRoundRef(
  repo: string,
  opts: { taskId: string; round: number; tree: string; parent: string },
): Promise<{ ref: string; commit: string }> {
  const ref = roundRefName(opts.taskId, opts.round);
  const commit = await commitTree(repo, opts.tree, opts.parent, `studio: preserve task ${opts.taskId} round ${opts.round}`);
  await git(repo, ['update-ref', ref, commit]);
  return { ref, commit };
}

/** 列出指定任务目前保留在仓库中的全部轮次 Git 引用。 */
export async function listRoundRefs(repo: string, taskId: string): Promise<string[]> {
  taskBranch(taskId);
  const prefix = `refs/studio/rounds/${taskId}/`;
  const out = await git(repo, ['for-each-ref', '--format=%(refname)', prefix]).catch(() => '');
  return out
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith(prefix));
}

/** 删除指定任务保留的全部轮次 Git 引用（仅在放弃超过保留期时清理）。 */
export async function deleteRoundRefs(repo: string, taskId: string): Promise<number> {
  const refs = await listRoundRefs(repo, taskId);
  for (const ref of refs) {
    await git(repo, ['update-ref', '-d', ref]);
  }
  return refs.length;
}

const RELEASE_TAG_NAME_RE = /^release-v(\d+)\.(\d+)(?:-(\d+))?$/;

function compareReleaseTags(a: string, b: string): number {
  const ma = a.match(RELEASE_TAG_NAME_RE);
  const mb = b.match(RELEASE_TAG_NAME_RE);
  if (!ma || !mb) return a < b ? -1 : a > b ? 1 : 0;
  const majDiff = Number(ma[1]) - Number(mb[1]);
  if (majDiff !== 0) return majDiff;
  const minDiff = Number(ma[2]) - Number(mb[2]);
  if (minDiff !== 0) return minDiff;
  const seqA = ma[3] !== undefined ? Number(ma[3]) : -1;
  const seqB = mb[3] !== undefined ? Number(mb[3]) : -1;
  return seqA - seqB;
}

/** 列出当前仓库所有符合 `release-v*` 受控命名规范的发布 Tag（按版本号数值自然递增排序）。 */
export async function listReleaseTags(repo: string): Promise<string[]> {
  const out = await git(repo, ['tag', '--list', 'release-v*']).catch(() => '');
  return out
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => RELEASE_TAG_NAME_RE.test(l))
    .sort(compareReleaseTags);
}

/** 解析指定受控发布 Tag 对应的 40 位提交哈希；名称非法或不存在返回 null。 */
export async function resolveReleaseTagCommit(repo: string, tag: string): Promise<string | null> {
  const clean = tag.trim();
  if (!RELEASE_TAG_NAME_RE.test(clean)) return null;
  try {
    const out = (await git(repo, ['rev-parse', '--verify', '--quiet', `refs/tags/${clean}^{commit}`])).trim();
    return /^[0-9a-f]{40}$/.test(out) ? out : null;
  } catch {
    return null;
  }
}

/**
 * 在指定 40 位提交上创建轻量、无签名的受控发布 Tag（`release-v*`）：
 * 经统一 `git()` 入口执行，自动继承 `SAFE_GIT_CONFIG`（禁用 hooks/fsmonitor/gpgsign），
 * 且拒绝覆盖已存在的同名 Tag。
 */
export async function createReleaseTag(
  repo: string,
  tag: string,
  commitSha: string,
): Promise<{ tag: string; commitSha: string }> {
  const cleanTag = tag.trim();
  const cleanSha = commitSha.trim().toLowerCase();
  if (!RELEASE_TAG_NAME_RE.test(cleanTag)) {
    throw new Error(`非法的发布 Tag 名称：${tag}`);
  }
  if (!/^[0-9a-f]{40}$/.test(cleanSha)) {
    throw new Error(`非法的提交哈希：${commitSha}`);
  }
  const resolved = await resolveCommit(repo, cleanSha);
  if (!resolved || resolved !== cleanSha) {
    throw new Error(`无法创建发布 Tag：提交 ${cleanSha} 在当前仓库中不存在。`);
  }
  if (await refExists(repo, `refs/tags/${cleanTag}`)) {
    throw new Error(`发布 Tag ${cleanTag} 已存在，拒绝覆盖历史发布标记。`);
  }
  await git(repo, ['tag', '--', cleanTag, cleanSha]);
  return { tag: cleanTag, commitSha: cleanSha };
}

/** 为任务创建隔离 worktree，位于 <repo>/.studio/worktrees/<id>。 */
export async function createWorktree(repo: string, taskId: string): Promise<Worktree> {
  const branch = taskBranch(taskId);
  const baseSha = await headSha(repo);
  const wtRoot = path.join(repo, '.studio', 'worktrees');
  await makeDir(wtRoot);
  await ensureStudioIgnored(repo);
  const wtPath = path.join(wtRoot, taskId);
  await git(repo, ['worktree', 'add', '-b', branch, wtPath, baseSha]);
  return { path: wtPath, branch, baseSha };
}

/** 通过 .git/info/exclude 忽略 .studio/，不修改用户的 .gitignore。 */
export async function ensureStudioIgnored(repo: string): Promise<void> {
  const gitDir = (await git(repo, ['rev-parse', '--git-common-dir'])).trim();
  const exclude = path.resolve(repo, gitDir, 'info', 'exclude');
  await makeDir(path.dirname(exclude));
  await ensureLine(exclude, '.studio/'); // 读后判断、已有则不动、否则原子写（经持久化层的原语）
}

/** 把 worktree 中所有改动（含新文件）提交为一个提交；无改动时返回 null。保存流程不使用它（保存用 commitTree 冻结的验收内容）。 */
export async function commitWorktree(wt: Worktree, message: string): Promise<string | null> {
  await ensureIdentity(wt.path);
  await git(wt.path, ['add', '-A']);
  if (await isClean(wt.path)) {
    const ahead = (await git(wt.path, ['rev-list', '--count', `${wt.baseSha}..HEAD`])).trim();
    return ahead === '0' ? null : headSha(wt.path);
  }
  await git(wt.path, ['commit', '-m', message]);
  return headSha(wt.path);
}

/**
 * 验收内容冻结（B4-plan 第 2 节）：用临时索引（放在 <主仓库>/.studio/ 内，用后删除）把副本当前的全部内容写成一个 tree。
 * 临时索引从副本 HEAD 读起再 add -A：这样“已跟踪但被忽略”的文件也不会被丢掉。不触碰副本自己的索引与任何用户文件。
 */
export async function computeTree(repo: string, worktreePath: string): Promise<string> {
  await makeDir(path.join(repo, '.studio'));
  // 临时索引放在 <主仓库>/.studio/ 内，用后删除；不触碰副本自己的索引与任何用户文件。
  // 已跟踪文件（即使位于 node_modules/.studio 下）的修改与删除都会保留，只剔除未跟踪的内部缓存。
  const idx = path.join(repo, '.studio', `tree-index-${crypto.randomBytes(6).toString('hex')}`);
  const env = { GIT_INDEX_FILE: idx };
  try {
    await git(worktreePath, ['read-tree', 'HEAD'], { env });
    await git(worktreePath, ['add', '-A'], { env });
    await stripUntrackedInternal(worktreePath, env);
    return (await git(worktreePath, ['write-tree'], { env })).trim();
  } finally {
    await removeFile(idx);
    await removeFile(`${idx}.lock`);
  }
}

/** 以给定 tree 生成提交（不改动任何分支、索引或工作区）。 */
export async function commitTree(dir: string, tree: string, parent: string, message: string): Promise<string> {
  await ensureIdentity(dir);
  return (await git(dir, ['commit-tree', tree, '-p', parent, '-m', message])).trim();
}

/**
 * 外部导入报告后将任务副本中尚未提交的改动（含未跟踪文件）固化为副本分支的一个提交：
 * 先核验无外部驱动，再经临时索引 computeTree + commitTree + reset --hard，绝不触碰主项目。
 */
export async function snapshotWorktreePending(repo: string, wt: Worktree, message: string): Promise<string> {
  const d = await detectExternalDrivers(wt.path);
  if (!d.supported) throw new Error(`${EXTERNAL_DRIVER_MESSAGE}（${d.drivers.join('；')}）`);
  const tree = await computeTree(repo, wt.path);
  const parent = await headSha(wt.path);
  const sha = await commitTree(repo, tree, parent, message);
  await git(wt.path, ['reset', '--hard', sha]);
  return sha;
}

export async function treeOf(dir: string, rev: string): Promise<string> {
  return (await git(dir, ['rev-parse', `${rev}^{tree}`])).trim();
}

export interface FileChange {
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'other';
  path: string;
  additions: number | null;
  deletions: number | null;
  /** 改名时的原路径 */
  oldPath?: string;
}

/** 读取某个 tree / 提交里的一个文件（成果展示用，只读）。不存在返回 null；超过 maxBytes 只返回大小。 */
export type BlobRead = { kind: 'missing' } | { kind: 'too_large'; size: number } | { kind: 'ok'; size: number; text: string };
export async function readBlob(dir: string, rev: string, filePath: string, maxBytes: number): Promise<BlobRead> {
  // rev 必须是 40 位十六进制（tree 或提交）；文件路径只作为 <rev>:<path> 的一部分，不会被当成选项
  if (!/^[0-9a-f]{40}$/.test(rev)) throw new Error('无效的版本。');
  const spec = `${rev}:${filePath}`;
  let size: number;
  try {
    size = Number((await git(dir, ['cat-file', '-s', spec])).trim());
  } catch {
    return { kind: 'missing' };
  }
  if (!Number.isFinite(size)) return { kind: 'missing' };
  if (size > maxBytes) return { kind: 'too_large', size };
  return { kind: 'ok', size, text: await git(dir, ['cat-file', '-p', spec]) };
}


/**
 * `diff --name-status -z` 的解析：状态码、路径各占一段（NUL 分隔）；改名/复制（R、C）后面跟两段路径（旧、新）。
 * 中文与带空格的文件名不会被 Git 转义。
 */
export function parseNameStatusZ(out: string): { code: string; path: string; oldPath?: string }[] {
  const parts = out.split('\0');
  const res: { code: string; path: string; oldPath?: string }[] = [];
  for (let i = 0; i < parts.length; i++) {
    const status = parts[i];
    if (!status) continue;
    const code = status[0] ?? '?';
    if (code === 'R' || code === 'C') {
      res.push({ code, oldPath: parts[i + 1] ?? '', path: parts[i + 2] ?? '' });
      i += 2;
    } else {
      res.push({ code, path: parts[i + 1] ?? '' });
      i += 1;
    }
  }
  return res;
}

/**
 * `diff --numstat -z` 的解析：普通文件是 “增\t删\t路径\0”；改名/复制是 “增\t删\t\0旧路径\0新路径\0”。
 * 结果以（新）路径为键；二进制文件（“-”）的行数为 null。
 */
export function parseNumstatZ(out: string): Map<string, [number | null, number | null]> {
  const parts = out.split('\0');
  const counts = new Map<string, [number | null, number | null]>();
  for (let i = 0; i < parts.length; i++) {
    const head = parts[i];
    if (!head) continue;
    const m = head.match(/^(-|\d+)\t(-|\d+)\t(.*)$/s);
    if (!m) continue;
    const pair: [number | null, number | null] = [m[1] === '-' ? null : Number(m[1]), m[2] === '-' ? null : Number(m[2])];
    if (m[3] === '') {
      counts.set(parts[i + 2] ?? '', pair); // 改名：head 后面是旧路径、新路径
      i += 2;
    } else counts.set(m[3]!, pair);
  }
  return counts;
}

/** 相对基线的改动清单（包含未提交与未跟踪文件）。文件名一律按 -z（NUL 分隔）解析。 */
export async function diffSummary(wt: Worktree): Promise<FileChange[]> {
  // 用「任务内容 tree」与基线提交做 diff：与 computeTree 完全同一套内容定义。
  // 已跟踪文件的修改/删除不会被目录名过滤掉；未跟踪的内部缓存不进入清单；不写工作树索引。
  const idx = tempIndexPath();
  const env = { GIT_INDEX_FILE: idx };
  let tree: string;
  try {
    await git(wt.path, ['read-tree', 'HEAD'], { env });
    await git(wt.path, ['add', '-A'], { env });
    await stripUntrackedInternal(wt.path, env);
    tree = (await git(wt.path, ['write-tree'], { env })).trim();
  } finally {
    await removeFile(idx);
    await removeFile(`${idx}.lock`);
  }
  const nameStatus = await git(wt.path, ['diff-tree', '-r', '--no-commit-id', '--name-status', '-z', '-M', wt.baseSha, tree]);
  const numstat = await git(wt.path, ['diff-tree', '-r', '--no-commit-id', '--numstat', '-z', '-M', wt.baseSha, tree]);
  const counts = parseNumstatZ(numstat);
  const map: Record<string, FileChange['status']> = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed' };
  return parseNameStatusZ(nameStatus).map((e) => {
    const [additions, deletions] = counts.get(e.path) ?? [null, null];
    const change: FileChange = { status: map[e.code] ?? 'other', path: e.path, additions, deletions };
    if (e.code === 'R' && e.oldPath) change.oldPath = e.oldPath;
    return change;
  });
}

/** 两个 tree / 提交之间的路径差异（保存后核对任务内容是否被完整应用）。 */
export async function diffTreePaths(dir: string, fromRev: string, toRev: string, paths: string[] = []): Promise<string[]> {
  const args = ['diff-tree', '-r', '--no-commit-id', '--name-only', '-z', '--no-renames', fromRev, toRev];
  if (paths.length) args.push('--', ...paths);
  const out = await git(dir, args);
  return out.split('\0').filter(Boolean);
}

/** 二进制安全读取某个提交/tree 里的普通文件 blob：先核验 ls-tree mode 严格为 100644/100755，拒绝 120000 符号链接与 040000 目录，并按原始 Buffer 返回，不经过 UTF-8 解码。 */
export type RegularBlobBufferRead =
  | { kind: 'missing' }
  | { kind: 'forbidden_entry'; mode: string }
  | { kind: 'too_large'; size: number }
  | { kind: 'ok'; size: number; data: Buffer };

export async function readRegularBlobBuffer(
  dir: string,
  rev: string,
  filePath: string,
  maxBytes: number,
): Promise<RegularBlobBufferRead> {
  if (!/^[0-9a-f]{40}$/.test(rev)) throw new Error('无效的版本。');
  const norm = filePath.split(path.sep).join('/');
  if (!norm || norm.includes('\0') || norm.startsWith('/') || norm.split('/').includes('..')) {
    return { kind: 'missing' };
  }

  const listed = await git(dir, ['ls-tree', '-z', rev, '--', norm]).catch((err) => {
    if (err instanceof GitError && err.truncated) throw err;
    return '';
  });
  const entries = listed.split('\0').filter(Boolean);
  let matchedMode: string | null = null;
  let matchedType: string | null = null;
  let matchedObject: string | null = null;

  for (const entry of entries) {
    const tabIdx = entry.indexOf('\t');
    if (tabIdx === -1) continue;
    const entryPath = entry.slice(tabIdx + 1);
    if (entryPath !== norm) continue;
    const [mode, type, objectSha] = entry.slice(0, tabIdx).split(' ');
    if (mode && type && objectSha) {
      matchedMode = mode;
      matchedType = type;
      matchedObject = objectSha;
      break;
    }
  }

  if (!matchedMode || !matchedType || !matchedObject) {
    return { kind: 'missing' };
  }
  if (matchedType !== 'blob' || (matchedMode !== '100644' && matchedMode !== '100755')) {
    return { kind: 'forbidden_entry', mode: matchedMode };
  }
  if (!/^[0-9a-f]{40}$/.test(matchedObject)) {
    return { kind: 'missing' };
  }

  let size: number;
  try {
    size = Number((await git(dir, ['cat-file', '-s', matchedObject])).trim());
  } catch {
    return { kind: 'missing' };
  }
  if (!Number.isFinite(size) || size < 0) return { kind: 'missing' };
  if (size > maxBytes) return { kind: 'too_large', size };

  try {
    const data = await gitBuffer(dir, ['cat-file', 'blob', matchedObject], {
      maxOutputBytes: maxBytes,
    });
    if (data.byteLength > maxBytes) {
      return { kind: 'too_large', size: data.byteLength };
    }
    return { kind: 'ok', size: data.byteLength, data };
  } catch (err) {
    if (err instanceof GitError && err.truncated) {
      return { kind: 'too_large', size };
    }
    throw err;
  }
}

export async function diffText(wt: Worktree, maxBytes = 200_000): Promise<string> {
  await git(wt.path, ['add', '-A', '--intent-to-add']).catch(() => undefined);
  const out = await git(wt.path, ['diff', '-M', wt.baseSha], { allowTruncated: true });
  return out.length > maxBytes ? out.slice(0, maxBytes) + '\n…（差异过长，已截断）' : out;
}

export type MergeResult = { ok: true; sha: string } | { ok: false; reason: 'conflict' | 'dirty_main'; detail: string };

/**
 * 把一个提交（或分支）以 --no-ff 合并进当前分支。
 * 发生冲突时中止合并；调用方必须再核验主项目状态（见 TaskRunner.save）。
 */
export async function mergeNoFf(repo: string, rev: string, message: string): Promise<MergeResult> {
  if (!(await isClean(repo))) {
    return { ok: false, reason: 'dirty_main', detail: '主项目中有未保存的改动，请先处理后再保存任务。' };
  }
  await ensureIdentity(repo);
  try {
    await git(repo, ['merge', '--no-ff', '-m', message, rev]);
    return { ok: true, sha: await headSha(repo) };
  } catch (e) {
    await git(repo, ['merge', '--abort']).catch(() => undefined);
    return { ok: false, reason: 'conflict', detail: (e as GitError).stderr ?? String(e) };
  }
}

/** 将任务分支合并回主线（保留给简单场景与测试；任务保存走 TaskRunner.save 的完整流程）。 */
export function mergeTask(repo: string, wt: Worktree, message: string): Promise<MergeResult> {
  return mergeNoFf(repo, wt.branch, message);
}

/** 在 preHead..HEAD 的第一父线上找到“第二个父提交是 secondParent”的合并提交（用于中断后核对）。 */
export async function findMergeCommit(repo: string, preHead: string, secondParent: string): Promise<string | null> {
  const out = await git(repo, ['rev-list', '--first-parent', '--parents', `${preHead}..HEAD`]);
  for (const line of out.split('\n').filter(Boolean)) {
    const [commit, ...parents] = line.split(' ');
    if (commit && parents[1] === secondParent) return commit;
  }
  return null;
}

export interface CleanupStep {
  step: 'check' | 'worktree_remove' | 'worktree_prune' | 'branch_delete';
  ok: boolean;
  error?: string;
}
export interface CleanupResult {
  ok: boolean;
  steps: CleanupStep[];
}

/** 清理只针对本任务：路径必须是 <repo>/.studio/worktrees/<id>，分支必须是 studio/task-<id>，两者不符一律不动手。 */
function checkOwnWorktree(repo: string, wt: Worktree): string | null {
  const prefix = 'studio/task-';
  if (!wt.branch.startsWith(prefix)) return `分支 ${wt.branch} 不是任务分支，已拒绝清理。`;
  const id = wt.branch.slice(prefix.length);
  try {
    taskBranch(id);
  } catch {
    return `分支 ${wt.branch} 的任务编号不合法，已拒绝清理。`;
  }
  const expected = path.resolve(repo, '.studio', 'worktrees', id);
  if (path.resolve(wt.path) !== expected) return `目录 ${wt.path} 不是这个任务的副本目录，已拒绝清理。`;
  return null;
}

/** 任务归属核实（启动核对用）：副本必须正是这个任务编号对应的分支与目录。返回问题说明，null 表示没问题。 */
export function worktreeOwnershipProblem(repo: string, wt: Worktree, taskId: string): string | null {
  let expectedBranch: string;
  try {
    expectedBranch = taskBranch(taskId);
  } catch {
    return '任务编号不合法。';
  }
  if (wt.branch !== expectedBranch) return '任务副本的分支与任务编号不一致。';
  return checkOwnWorktree(repo, wt);
}

/**
 * 删除任务副本与任务分支。每一步的结果都如实返回，不吞错；已经不存在的东西视为该步成功（可重复调用）。
 * 主线不受影响。
 */
export async function removeWorktree(repo: string, wt: Worktree): Promise<CleanupResult> {
  const steps: CleanupStep[] = [];
  const bad = checkOwnWorktree(repo, wt);
  if (bad) return { ok: false, steps: [{ step: 'check', ok: false, error: bad }] };
  const attempt = async (step: CleanupStep['step'], fn: () => Promise<void>) => {
    try {
      await fn();
      steps.push({ step, ok: true });
    } catch (e) {
      steps.push({ step, ok: false, error: e instanceof GitError ? `${e.message}：${e.stderr.trim()}` : String(e) });
    }
  };
  await attempt('worktree_remove', async () => {
    const exists = await fs.stat(wt.path).then(() => true, () => false);
    if (exists) await git(repo, ['worktree', 'remove', '--force', wt.path]);
  });
  await attempt('worktree_prune', async () => void (await git(repo, ['worktree', 'prune'])));
  await attempt('branch_delete', async () => {
    if (await refExists(repo, `refs/heads/${wt.branch}`)) await git(repo, ['branch', '-D', wt.branch]);
  });
  return { ok: steps.every((s) => s.ok), steps };
}

/** 副本目录与任务分支是否都已不存在（用于重试清理与启动核对）。 */
export async function worktreeGone(repo: string, wt: Worktree): Promise<boolean> {
  const dirGone = await fs.stat(wt.path).then(() => false, () => true);
  const branchGone = !(await refExists(repo, `refs/heads/${wt.branch}`));
  return dirGone && branchGone;
}

/** 生成保存试合并用的临时 worktree 路径（位于 <repo>/.studio/trials/<taskId>-<随机>）。 */
export function trialWorktreePath(repo: string, taskId: string): string {
  taskBranch(taskId); // 复用合法任务 ID 校验，防止路径穿越
  return path.join(repo, '.studio', 'trials', `${taskId}-${crypto.randomBytes(4).toString('hex')}`);
}

/**
 * 基于给定提交创建分离头指针（--detach）的临时 worktree，专用于保存前的试合并与试检查。
 * 主项目的 HEAD、分支、索引与工作区均不会被触碰。
 */
export async function createTrialWorktree(repo: string, trialPath: string, baseSha: string): Promise<string> {
  const trialsRoot = path.resolve(repo, '.studio', 'trials');
  const resolved = path.resolve(trialPath);
  if (path.dirname(resolved) !== trialsRoot) throw new Error('非法的临时副本路径。');
  await makeDir(trialsRoot);
  await ensureStudioIgnored(repo);
  await git(repo, ['worktree', 'add', '--detach', resolved, baseSha]);
  return resolved;
}

/**
 * 清理保存试合并用的临时 worktree。只允许删除 <repo>/.studio/trials/ 下的直接子目录；
 * 失败时如实返回错误，不吞错也不影响主流程的结果判断。
 */
export async function removeTrialWorktree(repo: string, trialPath: string): Promise<{ ok: boolean; error?: string }> {
  const trialsRoot = path.resolve(repo, '.studio', 'trials');
  const resolved = path.resolve(trialPath);
  if (path.dirname(resolved) !== trialsRoot) {
    return { ok: false, error: `目录 ${trialPath} 不是临时副本目录，已拒绝清理。` };
  }
  const errors: string[] = [];
  try {
    const exists = await fs.stat(resolved).then(() => true, () => false);
    if (exists) await git(repo, ['worktree', 'remove', '--force', resolved]);
  } catch (e) {
    errors.push(e instanceof GitError ? `${e.message}：${e.stderr.trim()}` : String(e));
  }
  try {
    await git(repo, ['worktree', 'prune']);
  } catch (e) {
    errors.push(e instanceof GitError ? `${e.message}：${e.stderr.trim()}` : String(e));
  }
  return errors.length ? { ok: false, error: errors.join('；') } : { ok: true };
}

export interface SavePoint {
  sha: string;
  message: string;
  date: string;
}

export async function savePoints(repo: string, limit = 50): Promise<SavePoint[]> {
  const out = await git(repo, ['log', '--first-parent', `-n${limit}`, '--format=%H%x1f%s%x1f%cI']);
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [sha = '', message = '', date = ''] = l.split('\x1f');
      return { sha, message, date };
    });
}

/**
 * 沿当前 HEAD 的第一父链列出 `fromSha..HEAD` 之间的提交（不含 fromSha，从最新到最旧）。
 * 若 fromSha 不是 HEAD 的祖先（或不存在），返回 null。
 */
export async function firstParentCommitsAfter(repo: string, fromSha: string): Promise<SavePoint[] | null> {
  if (!(await isAncestor(repo, fromSha, 'HEAD'))) return null;
  const out = await git(repo, ['log', '--first-parent', '--format=%H%x1f%s%x1f%cI', `${fromSha}..HEAD`]);
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [sha = '', message = '', date = ''] = l.split('\x1f');
      return { sha, message, date };
    });
}

export interface CommitPoint {
  sha: string;
  parents: string[];
  message: string;
  date: string;
}

/** 沿第一父链读取时间线提交（含父提交哈希，供区分根提交与项目外提交）。 */
export async function savePointsWithParents(dir: string, limit = 100): Promise<CommitPoint[]> {
  try {
    const out = await git(dir, ['log', '--first-parent', `-n${limit}`, '--format=%H%x1f%P%x1f%s%x1f%cI']);
    return out
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [sha = '', p = '', message = '', date = ''] = l.split('\x1f');
        return {
          sha,
          parents: p.trim() ? p.trim().split(' ') : [],
          message,
          date,
        };
      });
  } catch {
    return [];
  }
}

export interface RestoreExpectedState {
  branch?: string;
  headSha?: string;
}

/**
 * 回到某个保存点：以一个新提交恢复该保存点的文件内容，不改写历史。
 * 写入前核对主项目干净、以及（若提供）当前分支与预期 HEAD，防并发或外部变更造成成果丢失。
 * 中途失败时把工作区与索引恢复到调用前的 HEAD（调用前已核验工作区干净，所以其中的改动都是本函数造成的）。
 */
export async function restoreTo(
  repo: string,
  sha: string,
  message?: string,
  expected?: RestoreExpectedState,
): Promise<string> {
  if (expected?.branch !== undefined) {
    const curBranch = await currentBranch(repo);
    if (curBranch !== expected.branch) {
      throw new Error(`主项目分支已变更（当前 ${curBranch}，预期 ${expected.branch}），已拒绝回退以保护项目内容。`);
    }
  }
  if (expected?.headSha !== undefined) {
    const curHead = await headSha(repo);
    if (curHead !== expected.headSha) {
      throw new Error(`主项目版本已推进（当前 ${curHead.slice(0, 7)}，预期 ${expected.headSha.slice(0, 7)}），已拒绝回退以防止覆盖后续保存成果。`);
    }
  }
  if (!(await isClean(repo))) throw new Error('主项目中有未保存的改动，无法回退。');
  await ensureIdentity(repo);
  await git(repo, ['rev-parse', '--verify', `${sha}^{commit}`]);
  try {
    await git(repo, ['read-tree', '-u', '--reset', sha]);
    if (await isClean(repo)) return headSha(repo);
    await git(repo, ['commit', '-m', message ?? `studio: 回到保存点 ${sha.slice(0, 7)}`]);
    return headSha(repo);
  } catch (e) {
    await git(repo, ['read-tree', '-u', '--reset', 'HEAD']).catch(() => undefined);
    throw e;
  }
}

export interface IdenticalDirtyFile {
  relPath: string;
  content: string;
}

/**
 * 将独立临时工作副本生成并验证通过的候选提交（父提交必须严格为 expectedHead）原子快进应用到主项目。
 * 若主项目存在预先核准且与候选提交内容逐字节一致的未提交规格文件，会在受保护恢复窗口内切换并快进；
 * 任一步骤校验不通过或失败时原样保留/恢复主项目文件，绝不覆盖用户未保存工作。
 */
export async function applyCandidateCommit(
  repo: string,
  candidateSha: string,
  opts: {
    expectedBranch: string;
    expectedHead: string;
    identicalDirtyFiles?: readonly IdenticalDirtyFile[];
  },
): Promise<string> {
  if (!/^[0-9a-f]{40}$/i.test(candidateSha)) {
    throw new Error('无效的候选提交版本号。');
  }
  const curBranch = await currentBranch(repo);
  if (curBranch !== opts.expectedBranch) {
    throw new Error(`主项目分支已变更（当前 ${curBranch}，预期 ${opts.expectedBranch}），已取消应用候选提交。`);
  }
  const curHead = await headSha(repo);
  if (curHead !== opts.expectedHead) {
    throw new Error(`主项目版本已变化（当前 ${curHead.slice(0, 7)}，预期 ${opts.expectedHead.slice(0, 7)}），已取消应用候选提交。`);
  }
  if (await mergeInProgress(repo)) {
    throw new Error('主项目存在未完成的合并状态，已取消应用候选提交。');
  }

  const parentLine = (await git(repo, ['rev-list', '--parents', '-n', '1', candidateSha])).trim();
  const [, firstParent] = parentLine.split(' ');
  if (firstParent !== opts.expectedHead) {
    throw new Error('候选提交父版本与主项目当前 HEAD 不一致，已取消应用。');
  }

  const allowedMap = new Map<string, string>();
  for (const item of opts.identicalDirtyFiles ?? []) {
    const norm = item.relPath.split(path.sep).join('/');
    if (!norm || path.isAbsolute(norm) || norm.startsWith('-') || norm.split('/').includes('..')) {
      throw new Error(`非法的待核对文件路径：${item.relPath}`);
    }
    allowedMap.set(norm, item.content);
  }

  const curDirty = await dirtyFiles(repo);
  const unexpectedDirty = curDirty.filter((p) => !allowedMap.has(p));
  if (unexpectedDirty.length > 0) {
    throw new Error(`应用前检测到主项目存在未保存改动（${unexpectedDirty.slice(0, 5).join('、')}），已取消写入。`);
  }

  // 逐文件复核：主工作区里待切换的规格文件必须与内存快照及候选提交完全一致
  for (const rel of curDirty) {
    const expectedText = allowedMap.get(rel)!;
    const diskText = await fs.readFile(path.join(repo, rel), 'utf8');
    if (diskText !== expectedText) {
      throw new Error(`文件 ${rel} 在生成期间发生了变化，已取消写入以保护最新内容。`);
    }
    const blob = await readBlob(repo, candidateSha, rel, Buffer.byteLength(expectedText, 'utf8') + 1024);
    if (blob.kind !== 'ok' || blob.text !== expectedText) {
      throw new Error(`候选提交中的 ${rel} 与主工作区文件不一致，已取消写入。`);
    }
  }

  const tracked = curDirty.length > 0 ? await headTrackedPaths(repo, {}) : new Set<string>();
  const movedDirty: IdenticalDirtyFile[] = [];

  try {
    for (const rel of curDirty) {
      const content = allowedMap.get(rel)!;
      movedDirty.push({ relPath: rel, content });
      if (tracked.has(rel)) {
        await git(repo, ['checkout', 'HEAD', '--', rel]);
      } else {
        await removeFile(path.join(repo, rel));
      }
    }
    await git(repo, ['merge', '--ff-only', candidateSha]);
    const afterHead = await headSha(repo);
    if (afterHead !== candidateSha) {
      throw new Error(`快进应用后 HEAD（${afterHead}）与候选提交（${candidateSha}）不一致。`);
    }
    return afterHead;
  } catch (err) {
    await git(repo, ['merge', '--abort']).catch(() => undefined);
    for (const item of movedDirty) {
      await atomicWrite(path.join(repo, item.relPath), item.content).catch(() => undefined);
    }
    throw err;
  }
}

// ───────────────────────── 外部驱动检测与自定义提交检查 ─────────────────────────

export const EXTERNAL_DRIVER_MESSAGE = '这个项目使用了需要外部程序处理的文件类型，工作台暂不支持自动保存';

export interface DriverCheck {
  supported: boolean;
  /** 命中的驱动（人类可读，例如 filter=lfs（logo.png）） */
  drivers: string[];
  /** 不支持时的中文原因（EXTERNAL_DRIVER_MESSAGE），支持时为空 */
  reason: string;
}

interface ConfigEntry {
  origin: string;
  key: string;
  value: string;
}

/** 生效配置（系统、全局、仓库、worktree），排除我们自己用 -c 附加的命令行参数。 */
async function effectiveConfig(dir: string): Promise<ConfigEntry[]> {
  const out = await git(dir, ['config', '-z', '--list', '--show-origin']);
  const parts = out.split('\0');
  const entries: ConfigEntry[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const origin = parts[i] ?? '';
    const kv = parts[i + 1] ?? '';
    const nl = kv.indexOf('\n');
    const key = nl === -1 ? kv : kv.slice(0, nl);
    const value = nl === -1 ? '' : kv.slice(nl + 1);
    if (origin.startsWith('command line:')) continue;
    entries.push({ origin, key, value });
  }
  return entries;
}

/**
 * 外部驱动检测（B4-plan 第 1 节）：读取目录里所有会被 git 处理的文件（已跟踪 + 未跟踪未忽略）的 filter / diff / merge 属性
 * （git check-attr，已包含各级 .gitattributes、.git/info/attributes 与全局属性文件），
 * 若某个驱动名在生效配置里定义了外部程序 → 不支持。git-lfs（filter=lfs）无论配置是否存在都归入不支持。
 * 不会关闭驱动后继续；调用本函数不会运行任何驱动（只读取属性与配置）。
 */
export async function detectExternalDrivers(dir: string): Promise<DriverCheck> {
  const files = (await git(dir, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])).split('\0').filter(Boolean);
  const config = await effectiveConfig(dir);
  const defined = { filter: new Set<string>(), diff: new Set<string>(), merge: new Set<string>() };
  for (const { key, value } of config) {
    let m = key.match(/^filter\.(.+)\.(clean|smudge|process)$/);
    if (m && value.trim()) defined.filter.add(m[1]!);
    m = key.match(/^diff\.(.+)\.(command|textconv)$/);
    if (m && value.trim()) defined.diff.add(m[1]!);
    m = key.match(/^merge\.(.+)\.driver$/);
    if (m && value.trim()) defined.merge.add(m[1]!);
  }
  const hits = new Map<string, string>();
  if (files.length) {
    const out = await git(dir, ['check-attr', '-z', '--stdin', 'filter', 'diff', 'merge'], { stdin: files.join('\0') + '\0' });
    const f = out.split('\0');
    for (let i = 0; i + 2 < f.length; i += 3) {
      const [file = '', attr = '', value = ''] = [f[i], f[i + 1], f[i + 2]];
      if (['unspecified', 'unset', 'set'].includes(value)) continue;
      let hit = false;
      if (attr === 'filter') hit = value === 'lfs' || defined.filter.has(value);
      else if (attr === 'diff') hit = defined.diff.has(value);
      else if (attr === 'merge') hit = !['text', 'binary', 'union'].includes(value) && defined.merge.has(value);
      const label = `${attr}=${value}`;
      if (hit && !hits.has(label)) hits.set(label, file);
    }
  }
  const drivers = [...hits].map(([label, file]) => `${label}（${file}）`);
  return { supported: drivers.length === 0, drivers, reason: drivers.length ? EXTERNAL_DRIVER_MESSAGE : '' };
}

/**
 * 项目是否有自定义的提交检查（core.hooksPath 已设置，或 .git/hooks 下有非 .sample 的可执行文件）。
 * 工作台保存时不会运行它们；为此验收卡要如实说明（B4-2 显示）。
 */
export async function hasCustomCommitChecks(dir: string): Promise<boolean> {
  try {
    const out = await git(dir, ['config', '--show-origin', '--get-all', 'core.hooksPath']);
    if (out.split('\n').some((l) => l.trim() && !l.startsWith('command line:'))) return true;
  } catch {
    // 退出码 1 = 没有设置
  }
  try {
    const common = (await git(dir, ['rev-parse', '--git-common-dir'])).trim();
    const hooks = path.resolve(dir, common, 'hooks');
    for (const name of await fs.readdir(hooks)) {
      if (name.endsWith('.sample')) continue;
      const st = await fs.stat(path.join(hooks, name)).catch(() => null);
      if (st?.isFile() && (st.mode & 0o111) !== 0) return true;
    }
  } catch {}
  return false;
}

/** 当前工作区处于未解决合并冲突（stage 1-3）的文件相对路径列表。 */
export async function conflictedFiles(dir: string): Promise<string[]> {
  const out = await git(dir, ['diff', '--name-only', '--diff-filter=U', '-z']).catch((err) => {
    if (err instanceof GitError && err.truncated) throw err;
    return '';
  });
  return [...new Set(out.split('\0').filter(Boolean))].sort();
}

/** 两个提交 / tree 之间发生变更的文件列表。 */
export async function changedFilesBetween(repo: string, fromRev: string, toRev: string): Promise<string[]> {
  const out = await git(repo, ['diff', '--name-only', '-z', fromRev, toRev]).catch((err) => {
    if (err instanceof GitError && err.truncated) throw err;
    return '';
  });
  return [...new Set(out.split('\0').filter(Boolean))];
}

/** 单个提交（含 --no-ff 合并提交，相对其第一父提交）改动过的文件列表。 */
export async function changedFilesInCommit(repo: string, sha: string): Promise<string[]> {
  const out = await git(repo, ['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', '-m', '--first-parent', sha]).catch((err) => {
    if (err instanceof GitError && err.truncated) throw err;
    return '';
  });
  return [...new Set(out.split('\0').filter(Boolean))];
}

export interface CommitPathsResult {
  committed: boolean;
  beforeSha: string;
  afterSha: string;
  changedFiles: string[];
}

/**
 * 将指定受控相对路径列表暂存并提交为新保存点（用于新手建站受控脚手架与阶段切换）：
 * 先检测外部驱动并确保 .studio/ 被忽略，仅暂存显式白名单路径，无差异时不产生空提交。
 */
export async function commitPaths(
  repo: string,
  relPaths: readonly string[],
  message: string,
): Promise<CommitPathsResult> {
  if (relPaths.length === 0) {
    const sha = await headSha(repo);
    return { committed: false, beforeSha: sha, afterSha: sha, changedFiles: [] };
  }
  for (const rel of relPaths) {
    if (!rel || path.isAbsolute(rel) || rel.startsWith('-') || rel.split(/[\\/]/).includes('..')) {
      throw new Error(`非法的受控提交相对路径：${rel}`);
    }
  }
  const drivers = await detectExternalDrivers(repo);
  if (!drivers.supported) {
    throw new Error(`${EXTERNAL_DRIVER_MESSAGE}（${drivers.drivers.join('；')}）`);
  }
  await ensureIdentity(repo);
  await ensureStudioIgnored(repo);
  const beforeSha = await headSha(repo);
  await git(repo, ['add', '-A', '--', ...relPaths]);
  const staged = (await git(repo, ['diff', '--cached', '--name-only', '-z', '--', ...relPaths]))
    .split('\0')
    .filter(Boolean);
  if (staged.length === 0) {
    return { committed: false, beforeSha, afterSha: beforeSha, changedFiles: [] };
  }
  await git(repo, ['commit', '-m', message, '--', ...relPaths]);
  const afterSha = await headSha(repo);
  const changedFiles = await changedFilesBetween(repo, beforeSha, afterSha);
  return { committed: true, beforeSha, afterSha, changedFiles };
}

export type WorktreeRedoResult =
  | { ok: true; mainHead: string }
  | { ok: false; conflictFiles: string[]; detail: string };

/**
 * 冲突重做前更新任务副本到最新主项目 HEAD：
 * 先在独立临时 worktree（位于 .studio/trials/）上验证把非冲突文件改动合并到 mainHead；
 * 若主项目在冲突后对相关文件又有新改动，或非冲突文件在合并到 mainHead 时发生任何冲突，
 * 立即中止并清理临时 worktree，绝不改动或污染任务原本的 worktree，不留下任何冲突标记。
 */
export async function prepareWorktreeRedoOnMain(
  repo: string,
  wt: Worktree,
  opts: { taskId: string; taskTree: string; mainHead: string; knownConflictFiles: string[]; againstHead: string },
): Promise<WorktreeRedoResult> {
  if (await mergeInProgress(wt.path).catch(() => true)) {
    return { ok: false, conflictFiles: [], detail: '任务副本当前处于未完成的合并状态，已停止更新，原副本保持不变。' };
  }

  const taskFiles = await changedFilesBetween(repo, wt.baseSha, opts.taskTree);
  if (opts.mainHead !== opts.againstHead) {
    const movedFiles = await changedFilesBetween(repo, opts.againstHead, opts.mainHead);
    const touched = movedFiles.filter((f) => taskFiles.includes(f));
    if (touched.length > 0) {
      return {
        ok: false,
        conflictFiles: touched,
        detail: `主项目在冲突后又改动了 ${touched.join('、')}，无法自动将任务副本同步到最新版本；副本已保持原样。`,
      };
    }
  }

  const knownSet = new Set(opts.knownConflictFiles);
  const nonConflictFiles = taskFiles.filter((f) => !knownSet.has(f));
  const trialPath = trialWorktreePath(repo, opts.taskId);
  const studioDir = path.join(repo, '.studio');
  await makeDir(studioDir);
  const tmpIdx = path.join(studioDir, `redo-index-${crypto.randomBytes(6).toString('hex')}`);

  let finalTree = '';
  try {
    await createTrialWorktree(repo, trialPath, opts.mainHead);
    if (nonConflictFiles.length > 0) {
      const idxEnv = { GIT_INDEX_FILE: tmpIdx };
      await git(repo, ['read-tree', wt.baseSha], { env: idxEnv });
      for (const file of nonConflictFiles) {
        const ls = await git(repo, ['ls-tree', '-z', opts.taskTree, '--', file]).catch(() => '');
        const rec = ls.split('\0').find(Boolean);
        if (rec) {
          const tab = rec.indexOf('\t');
          const header = tab === -1 ? rec : rec.slice(0, tab);
          const [mode = '', , sha = ''] = header.split(' ');
          if (mode && sha) {
            await git(repo, ['update-index', '--add', '--cacheinfo', `${mode},${sha},${file}`], { env: idxEnv });
          }
        } else {
          await git(repo, ['update-index', '--force-remove', '--', file], { env: idxEnv });
        }
      }
      const nonConflictTree = (await git(repo, ['write-tree'], { env: idxEnv })).trim();
      const nonConflictCommit = await commitTree(repo, nonConflictTree, wt.baseSha, 'studio: preserve non-conflict changes');
      await ensureIdentity(repo);
      try {
        await git(trialPath, ['merge', '--no-commit', '--no-ff', nonConflictCommit]);
      } catch {
        const conflicts = await conflictedFiles(trialPath);
        await git(trialPath, ['merge', '--abort']).catch(() => undefined);
        const list = conflicts.length ? conflicts : nonConflictFiles;
        return {
          ok: false,
          conflictFiles: list,
          detail: `同步任务副本到最新主项目时，${list.join('、')} 发生冲突；已中止更新，任务副本保持原样，未写入冲突标记。`,
        };
      }
      const leftover = await conflictedFiles(trialPath);
      if (leftover.length > 0) {
        await git(trialPath, ['merge', '--abort']).catch(() => undefined);
        return {
          ok: false,
          conflictFiles: leftover,
          detail: `同步任务副本到最新主项目时，${leftover.join('、')} 发生冲突；已中止更新，任务副本保持原样，未写入冲突标记。`,
        };
      }
      finalTree = (await git(trialPath, ['write-tree'])).trim();
    } else {
      finalTree = await treeOf(repo, opts.mainHead);
    }
  } finally {
    await removeFile(tmpIdx);
    await removeFile(`${tmpIdx}.lock`);
    await removeTrialWorktree(repo, trialPath).catch(() => undefined);
  }

  // 临时副本已验证无任何冲突，现在干净地把任务工作树推进到 mainHead 并还原已保留的非冲突变更
  await git(wt.path, ['checkout', '-f', '-B', wt.branch, opts.mainHead]);
  await git(wt.path, ['clean', '-fd']);
  if (nonConflictFiles.length > 0 && finalTree) {
    await git(wt.path, ['read-tree', '--reset', '-u', finalTree]);
  }
  return { ok: true, mainHead: opts.mainHead };
}
