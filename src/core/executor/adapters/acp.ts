import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { resolveCapabilities, type Capabilities } from '../../capabilities/model.js';
import type { SandboxCommandRunner } from '../../checks/scripts.js';
import { hostEnv } from '../../env/host-env.js';
import { assess } from '../../policy/risk.js';
import { run } from '../../proc/run.js';
import { Channel } from '../channel.js';
import {
  containsDotGit,
  isInsideRoot,
  isSensitiveReadPath,
  normalizePathForCompare,
  resolveFromBaseSync,
  resolveRealOrNearestSync,
} from '../path-guard.js';
import {
  requireRiskAcknowledged,
  type SubscriptionRiskGate,
} from '../cli/subscriptions.js';
import {
  buildFullTrustMode,
  sensitiveFallbackList,
  type EffectivePermissions,
  type FullTrustRecords,
} from '../modes.js';
import type {
  DeniedOperation,
  DetectResult,
  Executor,
  ExecutorEvent,
  ExecutorRun,
  ExitOutcome,
  PermissionKind,
  StartOptions,
} from '../types.js';

export type AcpCliId = 'agy' | 'cursor';

const POST_FINISH_RECLAIM_GRACE_MS = 200;
const NO_RECORDS: FullTrustRecords = { get: async () => null };
const STRIPPED_KEYS = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'DEEPSEEK_API_KEY',
  'OPENROUTER_API_KEY',
  'CURSOR_API_KEY',
] as const;

export interface AcpExecutorOptions {
  cliId: AcpCliId;
  command?: string;
  prefixArgs?: string[];
  env?: NodeJS.ProcessEnv;
  model?: string;
  riskGate?: SubscriptionRiskGate;
  sandboxRunner?: SandboxCommandRunner;
  /** 仅追加到默认敏感读取拒绝清单（永不替换默认清单，供隔离测试传入虚拟敏感目录）。 */
  extraDenyReadRoots?: readonly string[];
  /** 退出前排空在途权限回复写入的等待上限（毫秒，默认 2000）。 */
  permissionWriteDrainMs?: number;
  /** 发送 SIGTERM 后等待子进程退出再升级 SIGKILL 的宽限时间（毫秒，默认 2500）。 */
  killGraceMs?: number;
  /** 仅供单测注入可控子进程替身（生产路径始终使用 node:child_process spawn）。 */
  spawnImpl?: typeof spawn;
}

/** 构造安全的 ACP 启动参数（绝不使用跳过权限/免确认参数）。 */
export function acpExecArgs(
  cliId: AcpCliId,
  cwd: string,
  caps: Capabilities,
  opts: { model?: string } = {},
): string[] {
  const fullTrust = caps.constructionMode === 'full_trust';
  if (cliId === 'agy') {
    const args = [
      'acp',
      '--sandbox',
      '--include-default-customizations=false',
      '--stdio',
    ];
    for (const extra of caps.extraWritableDirs) {
      args.push('--add-dir', extra);
    }
    return args;
  }
  const args = [
    '--sandbox',
    fullTrust ? 'disabled' : 'enabled',
    '--workspace',
    cwd,
  ];
  for (const extra of caps.extraWritableDirs) {
    args.push('--add-dir', extra);
  }
  if (opts.model?.trim()) {
    args.push('--model', opts.model.trim());
  }
  args.push('acp');
  return args;
}

function sanitizeSubEnv(base: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...hostEnv(), ...base };
  for (const k of STRIPPED_KEYS) delete out[k];
  return out;
}

export const DANGEROUS_SHELL_META_RE = /\/etc\/|~\/|&&|\|\||[;&|<>`]|\$\(|<\(|>\(|[\r\n\0]/i;

const SHELL_WRAPPER_CMDS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'csh', 'tcsh', 'fish', 'eval', 'exec']);

const PATH_INPUT_KEYS = [
  'path',
  'file_path',
  'filePath',
  'target_file',
  'destination',
  'dest',
  'destination_path',
  'destinationPath',
  'source',
  'source_path',
  'sourcePath',
  'src',
  'src_path',
  'from',
  'to',
  'old_path',
  'oldPath',
  'new_path',
  'newPath',
] as const;

function resolveDenyRootsStrict(rawRoots?: readonly string[]): string[] {
  const list = rawRoots ?? sensitiveFallbackList();
  return list.map((p) => resolveRealOrNearestSync(p));
}

function tokenizeShellCommand(raw: string): { ok: true; tokens: string[] } | { ok: false; reason: string } {
  const tokens: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let hasToken = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (escaped) {
      current += ch;
      hasToken = true;
      escaped = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        current += ch;
        hasToken = true;
      }
      continue;
    }
    if (inDouble) {
      if (ch === '"') {
        inDouble = false;
      } else if (ch === '\\') {
        return { ok: false, reason: '双引号内包含反斜杠转义，无法可靠核验真实命令参数，已拒绝' };
      } else if (ch === '$' || ch === '`') {
        return { ok: false, reason: '命令包含未展开的环境变量或命令替换，已拒绝' };
      } else {
        current += ch;
        hasToken = true;
      }
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      hasToken = true;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      hasToken = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      hasToken = true;
      continue;
    }
    if (ch === '$') {
      return { ok: false, reason: '命令包含未展开的环境变量，已拒绝' };
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }

  if (escaped || inSingle || inDouble) {
    return { ok: false, reason: '命令包含未闭合引号或非法转义，已拒绝' };
  }
  if (hasToken) tokens.push(current);
  return { ok: true, tokens };
}

function checkCommandPathToken(
  token: string,
  realCwd: string,
  allowedRoots: readonly string[],
  resolvedDenyRoots: readonly string[],
  enforceRootBoundary: boolean,
): string | null {
  if (!token) return null;
  if (token.includes('\0') || token.startsWith('~') || token.includes('$')) {
    return `命令参数「${token}」包含未展开变量或非法字符，已拒绝`;
  }
  if (containsDotGit(token)) {
    return '禁止通过命令访问 .git 目录内容';
  }
  const looksLikePath = token.includes('/') || token.includes('\\') || token === '.' || token === '..';
  if (looksLikePath || !token.startsWith('-')) {
    let realTarget: string;
    try {
      realTarget = resolveFromBaseSync(realCwd, token);
    } catch {
      return `命令参数路径「${token}」包含非法或循环符号链接，已拒绝`;
    }
    if (containsDotGit(token) || containsDotGit(realTarget)) {
      return '禁止通过命令访问 .git 目录内容';
    }
    if (
      (path.isAbsolute(token) && isSensitiveReadPath(token, resolvedDenyRoots)) ||
      isSensitiveReadPath(realTarget, resolvedDenyRoots)
    ) {
      return `命令参数路径「${token}」属于敏感凭证保护清单`;
    }
    if (enforceRootBoundary && !allowedRoots.some((r) => isInsideRoot(realTarget, r))) {
      return `命令参数路径「${token}」超出任务副本边界，已拒绝`;
    }
  }
  return null;
}

export interface AcpPermissionDecision {
  allow: boolean;
  reason?: string;
  kind: PermissionKind;
  paths?: string[];
  command?: string[];
}

export function evaluateAcpPermission(
  params: Record<string, unknown>,
  realCwd: string,
  realExtras: string[],
  caps: Capabilities,
  denyRoots?: readonly string[],
): AcpPermissionDecision {
  // ── Stage 1: 输入校验与规范抽取（全模式统一生效，不因 full_trust 提前短路） ──
  const fullTrust = caps.constructionMode === 'full_trust';
  const safeParams = params && typeof params === 'object' ? params : {};
  const tc = (safeParams.toolCall && typeof safeParams.toolCall === 'object' ? safeParams.toolCall : safeParams) as Record<string, unknown>;
  const rawKind = String(tc.kind ?? tc.toolKind ?? 'other').toLowerCase();
  const title = typeof tc.title === 'string' ? tc.title : '';

  let kind: PermissionKind = 'other';
  if (/read|search|list|grep|glob/.test(rawKind)) kind = 'read_file';
  else if (/delete|remove/.test(rawKind)) kind = 'delete_file';
  else if (/edit|write|create|patch|move|rename/.test(rawKind)) kind = 'write_file';
  else if (/execute|bash|shell|terminal|command/.test(rawKind)) kind = 'run_command';
  else if (/fetch|web|net|http/.test(rawKind)) kind = 'network';

  if (kind === 'other') {
    return { allow: false, kind: 'other', reason: `未授权的未知工具请求：${title || rawKind}` };
  }

  if (tc.rawInput !== undefined && tc.rawInput !== null && (typeof tc.rawInput !== 'object' || Array.isArray(tc.rawInput))) {
    return { allow: false, kind, reason: '权限请求 rawInput 字段类型非法，已拒绝' };
  }
  const rawInput = (tc.rawInput && typeof tc.rawInput === 'object' ? tc.rawInput : {}) as Record<string, unknown>;

  if (tc.locations !== undefined && !Array.isArray(tc.locations)) {
    return { allow: false, kind, reason: '权限请求 locations 字段类型非法，已拒绝' };
  }
  const locs = Array.isArray(tc.locations) ? tc.locations : [];
  const pathCandidates: string[] = [];
  for (const l of locs) {
    if (l && typeof l === 'object' && typeof (l as Record<string, unknown>).path === 'string') {
      const trimmed = ((l as Record<string, unknown>).path as string).trim();
      if (trimmed) pathCandidates.push(trimmed);
    }
  }
  for (const key of PATH_INPUT_KEYS) {
    if (typeof rawInput[key] === 'string' && String(rawInput[key]).trim()) {
      pathCandidates.push(String(rawInput[key]).trim());
    }
  }
  const uniquePaths = [...new Set(pathCandidates)];

  // 解析命令输入（全模式严格校验类型、歧义与 args 合并；显式 null 同样视为携带字段）
  const hasOwnDefined = (obj: Record<string, unknown>, key: string) =>
    Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined;
  const hasCommandField = hasOwnDefined(rawInput, 'command') || hasOwnDefined(tc, 'command');
  const hasArgvField = hasOwnDefined(rawInput, 'argv') || hasOwnDefined(tc, 'argv');
  const hasArgsField = hasOwnDefined(rawInput, 'args');

  // 非 run_command 请求若携带 command / argv 字段（含显式 null）直接拒绝，消除输入歧义（全模式生效）
  if (kind !== 'run_command' && (hasCommandField || hasArgvField)) {
    return {
      allow: false,
      kind,
      ...(uniquePaths.length ? { paths: uniquePaths } : {}),
      reason: '非命令类工具请求携带 command/argv 字段存在输入歧义，已拒绝',
    };
  }

  let commandParseError: string | null = null;
  let rawCommandParts: string[] = [];
  let cmdTokens: string[] | undefined;

  let extraArgs: string[] = [];
  if (hasArgsField) {
    if (!Array.isArray(rawInput.args) || rawInput.args.some((a) => typeof a !== 'string')) {
      commandParseError = '命令 args 字段必须为纯字符串数组，已拒绝';
    } else {
      extraArgs = rawInput.args as string[];
    }
  }

  if (!commandParseError) {
    const rawHasCommand = hasOwnDefined(rawInput, 'command');
    const rawHasArgv = hasOwnDefined(rawInput, 'argv');
    if (rawHasCommand && rawHasArgv) {
      commandParseError = '命令请求同时包含 command 与 argv 字段存在歧义，已拒绝';
    } else if (typeof rawInput.command === 'string') {
      if (!rawInput.command.trim()) {
        commandParseError = '命令内容为空，已拒绝';
      } else {
        rawCommandParts = [rawInput.command, ...extraArgs];
        const tokRes = tokenizeShellCommand(rawInput.command);
        if (!tokRes.ok) {
          commandParseError = tokRes.reason;
        } else {
          cmdTokens = [...tokRes.tokens, ...extraArgs];
        }
      }
    } else if (Array.isArray(rawInput.command)) {
      if (
        rawInput.command.length === 0 ||
        rawInput.command.some((a) => typeof a !== 'string') ||
        !(rawInput.command[0] as string).trim()
      ) {
        commandParseError = '命令数组为空、含非字符串元素或缺少可执行文件名，已拒绝';
      } else {
        const parts = [...(rawInput.command as string[]), ...extraArgs];
        rawCommandParts = parts;
        cmdTokens = parts;
      }
    } else if (Array.isArray(rawInput.argv)) {
      if (
        rawInput.argv.length === 0 ||
        rawInput.argv.some((a) => typeof a !== 'string') ||
        !(rawInput.argv[0] as string).trim()
      ) {
        commandParseError = 'argv 数组为空、含非字符串元素或缺少可执行文件名，已拒绝';
      } else {
        const parts = [...(rawInput.argv as string[]), ...extraArgs];
        rawCommandParts = parts;
        cmdTokens = parts;
      }
    } else if (rawHasCommand || rawHasArgv) {
      commandParseError = '命令字段类型非法（仅接受字符串或字符串数组），已拒绝';
    }
  }

  if ((kind === 'read_file' || kind === 'write_file' || kind === 'delete_file') && uniquePaths.length === 0) {
    return { allow: false, kind, reason: '文件操作请求缺少可核验的目标路径，已拒绝' };
  }
  if (kind === 'run_command' && (commandParseError || !cmdTokens || cmdTokens.length === 0 || !cmdTokens[0]?.trim())) {
    return {
      allow: false,
      kind: 'run_command',
      ...(uniquePaths.length ? { paths: uniquePaths } : {}),
      ...(cmdTokens ? { command: cmdTokens } : {}),
      reason: commandParseError ?? '缺少可核验的命令内容，已拒绝',
    };
  }

  // ── Stage 2: 全模式永久红线（ADR 0010 §2：standard 与 full_trust 均强制执行） ──
  const allowedRoots = [realCwd, ...realExtras];
  let resolvedDenyRoots: string[];
  try {
    resolvedDenyRoots = resolveDenyRootsStrict(denyRoots);
  } catch (err) {
    return {
      allow: false,
      kind,
      ...(uniquePaths.length ? { paths: uniquePaths } : {}),
      ...(cmdTokens ? { command: cmdTokens } : {}),
      reason: `敏感凭证拒绝清单解析失败，已默认拒绝：${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const resolvedTargets: Array<{ raw: string; realTarget: string }> = [];
  for (const p of uniquePaths) {
    if (p.includes('\0') || p.startsWith('~') || p.includes('$')) {
      return {
        allow: false,
        kind,
        paths: uniquePaths,
        reason: `路径「${p}」包含未展开变量或非法字符，无法确认处于任务副本内`,
      };
    }
    let realTarget: string;
    try {
      realTarget = resolveFromBaseSync(realCwd, p);
    } catch {
      return { allow: false, kind, paths: [p], reason: `路径「${p}」包含非法或循环符号链接，已拒绝` };
    }
    // 跨工具凭据保护底线：任何操作类型（读/写/删/移/命令）均严禁触碰敏感清单
    if (
      (path.isAbsolute(p) && isSensitiveReadPath(p, resolvedDenyRoots)) ||
      isSensitiveReadPath(realTarget, resolvedDenyRoots)
    ) {
      return { allow: false, kind, paths: [p], reason: `路径「${p}」属于敏感凭证保护清单` };
    }
    // .git 保护底线：写/删/命令均严禁操作 .git
    if (kind === 'write_file' || kind === 'delete_file' || kind === 'run_command') {
      if (containsDotGit(p) || containsDotGit(realTarget)) {
        return { allow: false, kind, paths: [p], reason: '禁止直接修改或通过命令访问 .git 目录内容' };
      }
    }
    resolvedTargets.push({ raw: p, realTarget });
  }

  // worktree_read_only 底线：全模式（含 full_trust）均禁止写/删及全部终端命令（不设可执行名白名单特例）
  if (caps.fileAccess === 'worktree_read_only') {
    if (kind === 'write_file' || kind === 'delete_file') {
      return {
        allow: false,
        kind,
        ...(uniquePaths.length ? { paths: uniquePaths } : {}),
        reason: '当前任务为只读模式，禁止写入或删除文件',
      };
    }
    if (kind === 'run_command') {
      return {
        allow: false,
        kind: 'run_command',
        ...(uniquePaths.length ? { paths: uniquePaths } : {}),
        ...(cmdTokens ? { command: cmdTokens } : {}),
        reason: '当前任务为只读模式，禁止执行终端命令',
      };
    }
  }

  if (kind === 'run_command' && cmdTokens) {
    const rawCommandText = rawCommandParts.join(' ');
    const cmdText = cmdTokens.join(' ');
    const baseCmd = path.basename(cmdTokens[0]!).toLowerCase();
    const hasShellScriptFlag =
      SHELL_WRAPPER_CMDS.has(baseCmd) &&
      cmdTokens.slice(1).some((arg) => /^-[a-z]*c[a-z]*$/i.test(arg) || arg === '--command');
    if (hasShellScriptFlag) {
      return {
        allow: false,
        kind: 'run_command',
        ...(uniquePaths.length ? { paths: uniquePaths } : {}),
        command: cmdTokens,
        reason: `禁止通过子 Shell（${baseCmd} -c）绕过命令安全核验`,
      };
    }
    const metaHit =
      DANGEROUS_SHELL_META_RE.test(rawCommandText) ||
      DANGEROUS_SHELL_META_RE.test(cmdText) ||
      rawCommandParts.some((part) => DANGEROUS_SHELL_META_RE.test(part)) ||
      cmdTokens.some((tok) => DANGEROUS_SHELL_META_RE.test(tok));
    if (metaHit) {
      return {
        allow: false,
        kind: 'run_command',
        ...(uniquePaths.length ? { paths: uniquePaths } : {}),
        command: cmdTokens,
        reason: '检测到危险 Shell 元字符或跨目录路径模式，已被策略拒绝',
      };
    }
    // 命令首项与全部参数统一走逐级物理路径边界核验（full_trust 强制守住凭据/.git，standard 额外守住副本边界）
    const pathTokensToCheck: string[] = [cmdTokens[0]!];
    for (const arg of cmdTokens.slice(1)) {
      const eqIdx = arg.indexOf('=');
      if (arg.startsWith('-') && eqIdx > 0 && eqIdx < arg.length - 1) {
        pathTokensToCheck.push(arg.slice(eqIdx + 1));
      } else {
        pathTokensToCheck.push(arg);
      }
    }
    for (const tok of pathTokensToCheck) {
      const pathErr = checkCommandPathToken(tok, realCwd, allowedRoots, resolvedDenyRoots, !fullTrust);
      if (pathErr) {
        return {
          allow: false,
          kind: 'run_command',
          ...(uniquePaths.length ? { paths: uniquePaths } : {}),
          command: cmdTokens,
          reason: pathErr,
        };
      }
    }
  }

  // ── Stage 3: 模式边界（full_trust 在通过 Stage 1 + Stage 2 永久红线后放行；standard 执行完整工作树/网络/高危限制） ──
  if (fullTrust) {
    return { allow: true, kind, ...(uniquePaths.length ? { paths: uniquePaths } : {}), ...(cmdTokens ? { command: cmdTokens } : {}) };
  }

  if (kind === 'write_file' || kind === 'delete_file') {
    for (const t of resolvedTargets) {
      if (!allowedRoots.some((r) => isInsideRoot(t.realTarget, r))) {
        return { allow: false, kind, paths: [t.raw], reason: `试图修改任务副本之外的路径：${t.raw}` };
      }
    }
  }

  if (kind === 'network' && caps.externalNetwork !== 'on') {
    return {
      allow: false,
      kind: 'network',
      ...(uniquePaths.length ? { paths: uniquePaths } : {}),
      reason: '标准模式未开启外部网络，已拒绝联网请求',
    };
  }

  if (kind === 'run_command' && cmdTokens) {
    for (const t of resolvedTargets) {
      if (!allowedRoots.some((r) => isInsideRoot(t.realTarget, r))) {
        return { allow: false, kind: 'run_command', paths: [t.raw], command: cmdTokens, reason: `命令路径「${t.raw}」超出任务副本边界，已拒绝` };
      }
    }
    const reqCheck = {
      id: 'acp-eval',
      kind: 'run_command' as const,
      ...(resolvedTargets.length ? { paths: resolvedTargets.map((t) => t.realTarget) } : {}),
      command: cmdTokens,
      description: title || 'run_command',
    };
    const risk = assess(reqCheck, realCwd);
    if (risk.level === 'high') {
      return {
        allow: false,
        kind: 'run_command',
        ...(uniquePaths.length ? { paths: uniquePaths } : {}),
        command: cmdTokens,
        reason: risk.explanation || '检测到高风险或跨目录命令，已被策略拒绝',
      };
    }
    const cmdText = cmdTokens.join(' ');
    if (caps.externalNetwork !== 'on' && /\b(?:curl|wget|nc|ssh|scp|git\s+(?:clone|fetch|pull|push))\b/i.test(cmdText)) {
      return {
        allow: false,
        kind: 'run_command',
        command: cmdTokens,
        reason: '未开启外部网络，已拒绝联网命令',
      };
    }
  }

  return { allow: true, kind, ...(uniquePaths.length ? { paths: uniquePaths } : {}), ...(cmdTokens ? { command: cmdTokens } : {}) };
}

export interface PermissionReplyResult {
  allowed: boolean;
  reply: Record<string, unknown>;
  fallbackReason?: string;
}

/**
 * 严格构造 ACP 权限回复：
 * - 允许仅认精确 `allow_once` / `allow-once`；拒绝仅认精确 `reject_once` / `reject-once`；严禁模糊 `/allow/i` 匹配；
 * - 若判定允许但找不到合法允许选项，必须降级为拒绝（`allowed: false`），由调用方记入 `denied[]` 与 `blocked` 验收证据。
 */
export function buildPermissionReply(params: Record<string, unknown>, allow: boolean): PermissionReplyResult {
  const rawOptions = params && typeof params === 'object' && Array.isArray(params.options) ? params.options : [];
  const options = rawOptions.filter((o): o is Record<string, unknown> => o !== null && typeof o === 'object');

  const findExact = (kinds: readonly string[]) =>
    options.find((o) => {
      const k = typeof o.kind === 'string' ? o.kind : '';
      const id = typeof o.optionId === 'string' ? o.optionId : '';
      return id.length > 0 && id.trim().length > 0 && kinds.includes(k);
    });

  if (allow) {
    const pick = findExact(['allow_once', 'allow-once']);
    if (pick) {
      return {
        allowed: true,
        reply: { outcome: { outcome: 'selected', optionId: pick.optionId as string } },
      };
    }
    const reject = findExact(['reject_once', 'reject-once']);
    return {
      allowed: false,
      reply: reject
        ? { outcome: { outcome: 'selected', optionId: reject.optionId as string } }
        : { outcome: { outcome: 'cancelled' } },
      fallbackReason: '权限请求缺少合法的一次性允许选项（allow_once / allow-once），已默认拒绝',
    };
  }

  const reject = findExact(['reject_once', 'reject-once']);
  return {
    allowed: false,
    reply: reject
      ? { outcome: { outcome: 'selected', optionId: reject.optionId as string } }
      : { outcome: { outcome: 'cancelled' } },
  };
}

export type AcpWriteResult = { ok: true } | { ok: false; error: string };

export interface DispatchAcpPermissionContext {
  msgId: unknown;
  params: Record<string, unknown>;
  realCwd: string;
  realExtras: string[];
  caps: Capabilities;
  denyRoots?: readonly string[];
  writeMsg: (obj: Record<string, unknown>, onAsyncError?: (err: Error) => void) => AcpWriteResult;
  onBlocked: (op: DeniedOperation) => void;
}

/**
 * 统一执行 ACP 权限评估、回复构造与管道发送，确保找不到合法允许选项或同步/异步写入失败/管道不可写时
 * 一律 fail-closed 并记录 `denied[]` 与 `blocked` 事件进入验收卡，且绝不向外抛未捕获异常。
 */
export function dispatchAcpPermissionRequest(ctx: DispatchAcpPermissionContext): void {
  let recorded = false;
  let evalRes: AcpPermissionDecision | undefined;

  const recordOnce = (op: DeniedOperation) => {
    if (recorded) return;
    recorded = true;
    ctx.onBlocked(op);
  };

  const safeSend = (obj: Record<string, unknown>, onAsyncError?: (err: Error) => void): AcpWriteResult => {
    try {
      return ctx.writeMsg(obj, onAsyncError);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };

  try {
    evalRes = evaluateAcpPermission(ctx.params, ctx.realCwd, ctx.realExtras, ctx.caps, ctx.denyRoots);
    const replyRes = buildPermissionReply(ctx.params, evalRes.allow);
    const effectiveAllow = evalRes.allow && replyRes.allowed;

    const buildDeniedOp = (description: string, forceHighRisk = false): DeniedOperation => ({
      kind: evalRes?.kind ?? 'other',
      ...(evalRes?.paths ? { paths: evalRes.paths } : {}),
      ...(evalRes?.command ? { command: evalRes.command } : {}),
      description,
      risk: forceHighRisk
        ? 'high'
        : assess(
            {
              id: String(ctx.msgId),
              kind: evalRes?.kind ?? 'other',
              ...(evalRes?.paths ? { paths: evalRes.paths } : {}),
              ...(evalRes?.command ? { command: evalRes.command } : {}),
              description,
            },
            ctx.realCwd,
          ).level,
    });

    if (!effectiveAllow) {
      const desc = !evalRes.allow
        ? (evalRes.reason ?? '操作超出任务权限边界，已被拒绝')
        : (replyRes.fallbackReason ?? '权限回复无法确认合法允许选项，已默认拒绝');
      recordOnce(buildDeniedOp(desc, evalRes.allow && !replyRes.allowed));
    }

    const sent = safeSend(
      {
        jsonrpc: '2.0',
        id: ctx.msgId,
        result: replyRes.reply,
      },
      (asyncErr) => {
        recordOnce(buildDeniedOp(`权限回复异步写入失败，已默认拒绝：${asyncErr.message}`, true));
      },
    );
    if (!sent.ok) {
      recordOnce(buildDeniedOp(`权限回复写入失败，已默认拒绝：${sent.error}`, true));
    }
  } catch (err) {
    const desc = `权限核验或回复发生异常，已默认拒绝：${err instanceof Error ? err.message : String(err)}`;
    recordOnce({
      kind: evalRes?.kind ?? 'other',
      ...(evalRes?.paths ? { paths: evalRes.paths } : {}),
      ...(evalRes?.command ? { command: evalRes.command } : {}),
      description: desc,
      risk: 'high',
    });
    safeSend({
      jsonrpc: '2.0',
      id: ctx.msgId,
      result: { outcome: { outcome: 'cancelled' } },
    });
  }
}

interface PendingPermissionWrite {
  promise: Promise<void>;
  failIfUnsettled: (reason: string) => void;
}

interface AcpRpcTransport {
  writeMsg: (
    obj: Record<string, unknown>,
    onAsyncError?: (err: Error) => void,
    trackCompletion?: boolean,
  ) => AcpWriteResult;
  waitPendingPermissionWrites: (maxWaitMs?: number) => Promise<void>;
  failAllPendingPermissionWrites: (reason: string) => void;
  sendRequest: (method: string, params: Record<string, unknown>) => Promise<any>;
  settleResponse: (id: number, msg: Record<string, any>) => void;
  rejectAllPendingRpc: (reason: string) => void;
}

function createAcpRpcTransport(getChild: () => ChildProcess | undefined, drainMs: number): AcpRpcTransport {
  let nextRpcId = 1;
  const pendingRpc = new Map<number, { resolve: (r: any) => void; reject: (e: Error) => void }>();
  const pendingPermissionWrites = new Set<PendingPermissionWrite>();

  const writeMsg: AcpRpcTransport['writeMsg'] = (obj, onAsyncError, trackCompletion = false) => {
    const child = getChild();
    if (!child?.stdin || !child.stdin.writable || child.stdin.destroyed) {
      return { ok: false, error: 'ACP 子进程输入管道不可写' };
    }
    if (!trackCompletion) {
      try {
        child.stdin.write(`${JSON.stringify(obj)}\n`, (err) => {
          if (err && onAsyncError) onAsyncError(err);
        });
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    let settled = false;
    let resolveEntry!: () => void;
    const promise = new Promise<void>((resolve) => {
      resolveEntry = resolve;
    });
    const entry: PendingPermissionWrite = {
      promise,
      failIfUnsettled: (reason: string) => {
        if (settled) return;
        settled = true;
        pendingPermissionWrites.delete(entry);
        try {
          onAsyncError?.(new Error(reason));
        } finally {
          resolveEntry();
        }
      },
    };
    pendingPermissionWrites.add(entry);

    try {
      child.stdin.write(`${JSON.stringify(obj)}\n`, (err) => {
        if (settled) return;
        settled = true;
        pendingPermissionWrites.delete(entry);
        try {
          if (err && onAsyncError) onAsyncError(err);
        } finally {
          resolveEntry();
        }
      });
      return { ok: true };
    } catch (err) {
      if (!settled) {
        settled = true;
        pendingPermissionWrites.delete(entry);
        resolveEntry();
      }
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };

  const waitPendingPermissionWrites = async (maxWaitMs = drainMs): Promise<void> => {
    if (pendingPermissionWrites.size === 0) return;
    const deadline = Date.now() + maxWaitMs;
    while (pendingPermissionWrites.size > 0) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const snapshot = [...pendingPermissionWrites].map((e) => e.promise);
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.allSettled(snapshot),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, remaining);
        }),
      ]);
      if (timer) clearTimeout(timer);
    }
    for (const entry of [...pendingPermissionWrites]) {
      entry.failIfUnsettled('权限回复在会话退出排空窗口内未能完成写入确认');
    }
  };

  return {
    writeMsg,
    waitPendingPermissionWrites,
    failAllPendingPermissionWrites: (reason: string) => {
      for (const entry of [...pendingPermissionWrites]) {
        entry.failIfUnsettled(reason);
      }
    },
    sendRequest: (method: string, params: Record<string, unknown>): Promise<any> => {
      const id = nextRpcId++;
      return new Promise((resolve, reject) => {
        pendingRpc.set(id, { resolve, reject });
        const sent = writeMsg({ jsonrpc: '2.0', id, method, params });
        if (!sent.ok) {
          pendingRpc.delete(id);
          reject(new Error(`发送 ACP 请求（${method}）失败：${sent.error}`));
        }
      });
    },
    settleResponse: (id: number, msg: Record<string, any>) => {
      const pending = pendingRpc.get(id);
      if (!pending) return;
      pendingRpc.delete(id);
      if (msg.error) pending.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
      else pending.resolve(msg.result);
    },
    rejectAllPendingRpc: (reason: string) => {
      for (const p of pendingRpc.values()) p.reject(new Error(reason));
      pendingRpc.clear();
    },
  };
}

function resolveAcpLaunchPaths(
  cwd: string,
  extraWritableDirs: readonly string[],
): { realCwd: string; realExtras: string[] } {
  const realCwd = resolveRealOrNearestSync(cwd);
  const realExtras = extraWritableDirs.map((d) => {
    const resolvedExtra = resolveRealOrNearestSync(d);
    const samePhysical =
      process.platform === 'win32'
        ? normalizePathForCompare(resolvedExtra) === normalizePathForCompare(d)
        : resolvedExtra === d;
    if (!samePhysical) {
      throw new Error(`额外可写目录“${d}”的物理路径已变更为“${resolvedExtra}”，与已授权目录不一致，已拒绝启动。`);
    }
    return resolvedExtra;
  });
  return { realCwd, realExtras };
}

function emitAcpSessionUpdate(ch: Channel<ExecutorEvent>, params: Record<string, any> | undefined): void {
  const upd = params?.update ?? params;
  if (!upd || typeof upd !== 'object') return;
  const uType = String(upd.sessionUpdate ?? upd.type ?? '');
  if (uType === 'agent_message_chunk' || uType === 'agent_thought_chunk') {
    const txt =
      typeof upd.content?.text === 'string'
        ? upd.content.text
        : typeof upd.text === 'string'
          ? upd.text
          : '';
    if (txt && uType === 'agent_message_chunk') ch.push({ type: 'message', text: txt });
  } else if (uType === 'tool_call' || uType === 'tool_call_update') {
    const kindRaw = String(upd.kind ?? '');
    const title = typeof upd.title === 'string' ? upd.title : 'tool';
    const firstPath = Array.isArray(upd.locations) && typeof upd.locations[0]?.path === 'string'
      ? upd.locations[0].path
      : '';
    const toolName = /edit|write|delete|move/i.test(kindRaw)
      ? 'file_change'
      : /execute/i.test(kindRaw)
        ? 'run_command'
        : kindRaw || 'tool';
    ch.push({ type: 'tool', name: toolName, summary: firstPath || title });
  }
}

function handleAcpRpcLine(
  line: string,
  ctx: {
    rpc: AcpRpcTransport;
    realCwd: string;
    realExtras: string[];
    caps: Capabilities;
    runtimeDenyRoots?: readonly string[];
    isFinished: () => boolean;
    denied: DeniedOperation[];
    ch: Channel<ExecutorEvent>;
  },
): void {
  let msg: Record<string, any>;
  try {
    msg = JSON.parse(line) as Record<string, any>;
  } catch {
    return;
  }

  // JSON-RPC 响应（client -> server 请求的回执）
  if ((msg.result !== undefined || msg.error !== undefined) && msg.id !== undefined) {
    ctx.rpc.settleResponse(Number(msg.id), msg);
    return;
  }

  // 服务端发起的权限请求（ACP session/request_permission）：统一 fail-closed 与回复证据链
  if (msg.method === 'session/request_permission' && msg.id !== undefined) {
    const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>;
    dispatchAcpPermissionRequest({
      msgId: msg.id,
      params,
      realCwd: ctx.realCwd,
      realExtras: ctx.realExtras,
      caps: ctx.caps,
      ...(ctx.runtimeDenyRoots ? { denyRoots: ctx.runtimeDenyRoots } : {}),
      writeMsg: (obj, onAsyncError) => ctx.rpc.writeMsg(obj, onAsyncError, true),
      onBlocked: (op) => {
        if (ctx.isFinished()) return;
        ctx.denied.push(op);
        ctx.ch.push({ type: 'blocked', operation: op });
      },
    });
    return;
  }

  // 其他来自服务端的未知 RPC 请求一律拒绝
  if (typeof msg.method === 'string' && msg.id !== undefined) {
    ctx.rpc.writeMsg({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32601, message: `Unsupported client method: ${msg.method}` },
    });
    return;
  }

  // ACP 通知：session/update
  if (msg.method === 'session/update') {
    emitAcpSessionUpdate(ctx.ch, msg.params);
  }
}

/**
 * 通用 ACP（Agent Client Protocol, stdio JSON-RPC）本机订阅执行适配器（阶段 8B）：
 * - 驱动 Antigravity (`agy acp --sandbox --stdio`) 与 Cursor (`agent --sandbox enabled ... acp`)；
 * - 启动前强制通过 `requireRiskAcknowledged(cliId, riskGate)` 门禁；
 * - 剔除其他服务商密钥环境变量，按工作树边界响应 `session/request_permission` 回调，越界直接回 `reject-once` 并推 `blocked` 进入验收卡。
 */
export class AcpExecutor implements Executor {
  readonly id: string;
  readonly displayName: string;
  readonly capabilities = { permissionPrompts: false, resumeAfterStop: false };
  readonly sandboxRunner?: SandboxCommandRunner;

  constructor(private readonly options: AcpExecutorOptions) {
    this.id = `sub:${options.cliId}`;
    this.displayName =
      options.cliId === 'agy' ? 'Antigravity（本机订阅）' : 'Cursor CLI（本机订阅）';
    if (options.sandboxRunner) this.sandboxRunner = options.sandboxRunner;
  }

  private get command(): string {
    return this.options.command ?? (this.options.cliId === 'agy' ? 'agy' : 'agent');
  }

  private get prefix(): string[] {
    return this.options.prefixArgs ?? [];
  }

  private async probeInitialize(env: NodeJS.ProcessEnv): Promise<{ ok: boolean; error?: string }> {
    const probeArgs =
      this.options.cliId === 'agy'
        ? ['acp', '--sandbox', '--include-default-customizations=false', '--stdio']
        : ['--sandbox', 'enabled', 'acp'];
    return new Promise((resolve) => {
      let done = false;
      let buf = '';
      let child: ChildProcess;
      const finish = (ok: boolean, error?: string) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
        } catch {}
        resolve(error ? { ok, error } : { ok });
      };
      try {
        child = spawn(this.command, [...this.prefix, ...probeArgs], {
          cwd: os.tmpdir(),
          env,
          shell: false,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (e) {
        done = true;
        resolve({ ok: false, error: (e as Error).message });
        return;
      }
      child.stdin?.on('error', () => undefined);
      const timer = setTimeout(() => finish(false, 'ACP 握手超时'), 8000);
      child.on('error', (err) => finish(false, err.message));
      child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
        buf += chunk;
        let idx: number;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          try {
            const msg = JSON.parse(line) as { id?: unknown; result?: { protocolVersion?: unknown }; error?: { message?: string } };
            if (msg.id === 1 && msg.result && typeof msg.result.protocolVersion === 'number') {
              finish(true);
              return;
            }
            if (msg.id === 1 && msg.error) {
              finish(false, msg.error.message ?? 'ACP initialize 返回错误');
              return;
            }
          } catch {}
        }
      });
      child.on('close', (code) => {
        if (!done) finish(false, `ACP 进程提前退出（exit ${code}）`);
      });
      try {
        child.stdin?.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: 1,
              clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
              clientInfo: { name: 'ai_solo_studio', version: '0.3.0' },
            },
          })}\n`,
        );
      } catch (e) {
        finish(false, e instanceof Error ? e.message : String(e));
      }
    });
  }

  async detect(): Promise<DetectResult> {
    const cwd = os.tmpdir();
    const env = sanitizeSubEnv(this.options.env);
    const label = this.options.cliId === 'agy' ? 'Antigravity CLI' : 'Cursor CLI';

    const v = await run(this.command, [...this.prefix, '--version'], {
      cwd,
      env,
      timeoutMs: 10_000,
      killGraceMs: 500,
    });
    if (v.outcome.kind !== 'exited' || v.outcome.code !== 0) {
      return {
        installed: false,
        loggedIn: 'unknown',
        note: `未在本机找到可运行的 ${this.command} 命令。`,
      };
    }
    const version = (v.stdout || v.stderr).trim().split('\n')[0]?.trim() || '未知版本';

    let loggedIn: DetectResult['loggedIn'] = 'unknown';
    if (this.options.cliId === 'cursor') {
      const s = await run(this.command, [...this.prefix, 'status', '--format', 'json'], {
        cwd,
        env,
        timeoutMs: 10_000,
        killGraceMs: 500,
      });
      if (s.outcome.kind === 'exited' && s.outcome.code === 0) {
        try {
          const parsed = JSON.parse(s.stdout || '{}') as { status?: unknown; isAuthenticated?: unknown };
          if (parsed.isAuthenticated === true || parsed.status === 'authenticated') loggedIn = 'yes';
          else if (parsed.isAuthenticated === false || parsed.status === 'unauthenticated') loggedIn = 'no';
        } catch {}
      } else if (s.outcome.kind === 'exited' && s.outcome.code !== 0) {
        loggedIn = 'no';
      }
      if (loggedIn === 'no') {
        return {
          installed: true,
          loggedIn: 'no',
          version,
          note: '已安装 Cursor CLI，但当前尚未登录（请先在终端运行 `agent login`）。',
        };
      }
    }

    const init = await this.probeInitialize(env);
    if (!init.ok) {
      return {
        installed: true,
        loggedIn,
        version,
        note: `${label}（${version}）ACP 服务未响应：${init.error ?? '握手失败'}`,
      };
    }

    return {
      installed: true,
      loggedIn,
      version,
      note:
        this.options.cliId === 'agy'
          ? `Antigravity（${version}）ACP 握手通过（以本机登录态运行，风险自担）。`
          : `Cursor CLI（${version}）已就绪并完成 ACP 握手。`,
      isolationNotes: ['使用命令行内置终端限制与副本路径核验；不具备 Codex 目录级读取拒绝清单能力'],
    };
  }

  start(opts: StartOptions): ExecutorRun {
    const ch = new Channel<ExecutorEvent>();
    const denied: DeniedOperation[] = [];
    let child: ChildProcess | undefined;
    let stopRequested = false;
    let timedOut = false;
    let finished = false;
    let promptCompleted = false;
    let childExited = false;
    let terminateRequested = false;
    let closingDeadChild = false;
    let sessionId: string | null = null;
    let timeoutTimer: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    let forceFinishTimer: NodeJS.Timeout | undefined;
    let exitOrphanTimer: NodeJS.Timeout | undefined;
    let postFinishReclaimTimer: NodeJS.Timeout | undefined;
    const drainMs =
      typeof this.options.permissionWriteDrainMs === 'number' &&
      Number.isFinite(this.options.permissionWriteDrainMs) &&
      this.options.permissionWriteDrainMs >= 0
        ? this.options.permissionWriteDrainMs
        : 2000;
    const killGraceMs =
      typeof this.options.killGraceMs === 'number' &&
      Number.isFinite(this.options.killGraceMs) &&
      this.options.killGraceMs >= 0
        ? this.options.killGraceMs
        : 2500;
    let resolveDone!: () => void;
    const done = new Promise<void>((r) => (resolveDone = r));
    const rpc = createAcpRpcTransport(() => child, drainMs);
    const { writeMsg, waitPendingPermissionWrites, sendRequest } = rpc;

    const destroyChildStdio = () => {
      for (const stream of [child?.stdin, child?.stdout, child?.stderr]) {
        try {
          if (stream && !stream.destroyed && typeof stream.destroy === 'function') {
            stream.destroy();
          }
        } catch {}
      }
    };

    const clearKillTimer = () => {
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
    };

    const clearExitOrphanTimer = () => {
      if (exitOrphanTimer) {
        clearTimeout(exitOrphanTimer);
        exitOrphanTimer = undefined;
      }
    };

    const clearPostFinishReclaimTimer = () => {
      if (postFinishReclaimTimer) {
        clearTimeout(postFinishReclaimTimer);
        postFinishReclaimTimer = undefined;
      }
    };

    const finish = (outcome: ExitOutcome, errorText?: string) => {
      if (finished) return;
      rpc.failAllPendingPermissionWrites('ACP 会话结束前权限回复未能完成写入确认');
      finished = true;
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = undefined;
      }
      // 核心不变量 1：finish() 绝不 clearTimeout(killTimer)，仅 unref 以免阻塞进程退出；
      // killTimer 仅由 child 'exit'/'close' 清理，确保迟到握手提前 finish() 后顽固子进程仍必收 SIGKILL。
      killTimer?.unref?.();
      if (forceFinishTimer) {
        clearTimeout(forceFinishTimer);
        forceFinishTimer = undefined;
      }
      clearExitOrphanTimer();
      if (child && !isChildAlive()) {
        destroyChildStdio();
      }
      rpc.rejectAllPendingRpc('ACP 会话已结束');
      if (errorText) ch.push({ type: 'message', source: 'host', text: errorText });
      ch.push({ type: 'exit', outcome, ...(denied.length ? { denied: [...denied] } : {}) });
      ch.close();
      resolveDone();
    };

    const isChildAlive = () => Boolean(child && !childExited && child.exitCode == null && child.signalCode == null);

    const killChild = () => {
      if (!child) return;
      clearPostFinishReclaimTimer();
      if (isChildAlive()) {
        if (!terminateRequested) {
          terminateRequested = true;
          if (sessionId && !finished) {
            writeMsg({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
          }
          try {
            child.kill('SIGTERM');
          } catch {}
          killTimer = setTimeout(() => {
            killTimer = undefined;
            try {
              if (isChildAlive()) child?.kill('SIGKILL');
            } catch {}
            destroyChildStdio();
          }, killGraceMs);
          if (finished) killTimer.unref?.();
        }
        if (!finished && !forceFinishTimer) {
          forceFinishTimer = setTimeout(() => {
            forceFinishTimer = undefined;
            if (finished) return;
            void waitPendingPermissionWrites(Math.min(200, drainMs)).finally(() => {
              if (finished) return;
              destroyChildStdio();
              finish(
                timedOut
                  ? { kind: 'timed_out' }
                  : stopRequested
                    ? { kind: 'stopped' }
                    : { kind: 'exited', code: child?.exitCode && child.exitCode !== 0 ? child.exitCode : 1 },
              );
            });
          }, killGraceMs + 500);
        }
        return;
      }

      // 核心不变量 2：子进程已退出但 stdio 管道可能仍被孙进程占用导致 'close' 未触发，绝不跳过收口
      clearKillTimer();
      clearExitOrphanTimer();
      if (finished) {
        destroyChildStdio();
        return;
      }
      if (closingDeadChild) return;
      closingDeadChild = true;
      void waitPendingPermissionWrites(Math.min(200, drainMs)).finally(() => {
        if (finished) {
          destroyChildStdio();
          return;
        }
        destroyChildStdio();
        finish(
          timedOut
            ? { kind: 'timed_out' }
            : stopRequested
              ? { kind: 'stopped' }
              : { kind: 'exited', code: child?.exitCode && child.exitCode !== 0 ? child.exitCode : 1 },
        );
      });
    };

    const schedulePostFinishReclaim = () => {
      if (!isChildAlive() || terminateRequested) return;
      try {
        if (child?.stdin && !child.stdin.destroyed && child.stdin.writable) {
          child.stdin.end();
        }
      } catch {}
      if (!isChildAlive() || terminateRequested || postFinishReclaimTimer) return;
      postFinishReclaimTimer = setTimeout(() => {
        postFinishReclaimTimer = undefined;
        if (isChildAlive()) killChild();
      }, POST_FINISH_RECLAIM_GRACE_MS);
      postFinishReclaimTimer.unref?.();
    };

    const model = opts.model ?? this.options.model;
    const label = this.options.cliId === 'agy' ? 'Antigravity' : 'Cursor CLI';
    const runtimeDenyRoots = this.options.extraDenyReadRoots
      ? [...sensitiveFallbackList(), ...this.options.extraDenyReadRoots]
      : undefined;

    (async () => {
      try {
        const caps = resolveCapabilities(opts.capabilities);
        try {
          await requireRiskAcknowledged(this.options.cliId, this.options.riskGate);
        } catch (e) {
          finish({ kind: 'exited', code: 1 }, (e as Error).message);
          return;
        }

        if (caps.constructionMode === 'full_trust') {
          try {
            await buildFullTrustMode(opts.taskId ?? '', opts.cwd, opts.fullTrustRecords ?? NO_RECORDS);
          } catch (e) {
            finish({ kind: 'exited', code: 1 }, `完全信任模式未获确认，任务未开始：${(e as Error).message}`);
            return;
          }
        }

        if (finished || timedOut || stopRequested) {
          finish(timedOut ? { kind: 'timed_out' } : { kind: 'stopped' });
          return;
        }

        let realCwd: string;
        let realExtras: string[];
        try {
          ({ realCwd, realExtras } = resolveAcpLaunchPaths(opts.cwd, caps.extraWritableDirs));
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          finish({ kind: 'spawn_error', message: msg }, `工作目录或额外目录路径解析失败：${msg}`);
          return;
        }
        const fullTrust = caps.constructionMode === 'full_trust';
        const args = acpExecArgs(
          this.options.cliId,
          realCwd,
          { ...caps, extraWritableDirs: realExtras },
          { ...(model ? { model } : {}) },
        );

        const effectivePerms: EffectivePermissions = {
          mode: caps.constructionMode,
          approvalPolicy: 'acp_worktree_guard',
          networkEnabled: fullTrust || caps.externalNetwork === 'on',
          allowedDomains: [],
          writableRoots: fullTrust ? [] : [realCwd, ...realExtras],
          summary: fullTrust
            ? `${label} 本机订阅（完全信任模式）`
            : `${label} 本机订阅（ACP 受限模式 + 副本路径拦截）：可写限于 ${[realCwd, ...realExtras].join('、')}`,
        };

        ch.push({
          type: 'isolation',
          info: {
            ...(model ? { model } : {}),
            instructionSources: [],
            approvalPolicy: 'acp_worktree_guard',
            sandbox: fullTrust ? `${this.options.cliId}_full_trust` : `${this.options.cliId}_sandbox`,
            permissions: effectivePerms,
            grantedMcp: [],
            warnings: [],
          },
        });
        ch.push({
          type: 'message',
          source: 'host',
          text: `${label}（本机订阅 · 风险自担）通过 ACP 协议启动；越界写入或未授权操作将回绝并计入验收记录。`,
        });

        try {
          const spawnOpts = {
            cwd: realCwd,
            env: sanitizeSubEnv(this.options.env),
            shell: false as const,
            stdio: ['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'],
          };
          child = this.options.spawnImpl
            ? this.options.spawnImpl(this.command, [...this.prefix, ...args], spawnOpts)
            : spawn(this.command, [...this.prefix, ...args], spawnOpts);
        } catch (e) {
          finish({ kind: 'spawn_error', message: (e as Error).message });
          return;
        }
        child.stdin?.on('error', () => undefined);
        child.stdout?.on('error', () => undefined);
        child.stderr?.on('error', () => undefined);

        if (opts.timeoutMs && opts.timeoutMs > 0) {
          timeoutTimer = setTimeout(() => {
            timeoutTimer = undefined;
            if (finished || stopRequested) return;
            timedOut = true;
            killChild();
          }, opts.timeoutMs);
        }

        let stdoutBuf = '';
        const onLine = (line: string) =>
          handleAcpRpcLine(line, {
            rpc,
            realCwd,
            realExtras,
            caps,
            ...(runtimeDenyRoots ? { runtimeDenyRoots } : {}),
            isFinished: () => finished,
            denied,
            ch,
          });

        child.on('error', (err) => {
          if (finished) return;
          if (timedOut) finish({ kind: 'timed_out' });
          else if (stopRequested) finish({ kind: 'stopped' });
          else finish({ kind: 'spawn_error', message: err.message });
        });
        child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
          stdoutBuf += chunk;
          let idx: number;
          while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
            const line = stdoutBuf.slice(0, idx).trim();
            stdoutBuf = stdoutBuf.slice(idx + 1);
            if (line) onLine(line);
          }
        });
        child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
          const cleaned = chunk.trim();
          if (cleaned) ch.push({ type: 'log', stream: 'stderr', text: cleaned });
        });
        const flushStdoutBuf = () => {
          const trailing = stdoutBuf.trim();
          stdoutBuf = '';
          if (trailing) onLine(trailing);
        };
        child.on('exit', (code, signal) => {
          childExited = true;
          clearKillTimer();
          clearPostFinishReclaimTimer();
          if (finished) {
            destroyChildStdio();
            return;
          }
          if (promptCompleted) {
            if (!exitOrphanTimer) {
              exitOrphanTimer = setTimeout(() => {
                exitOrphanTimer = undefined;
                destroyChildStdio();
              }, 200);
              exitOrphanTimer.unref?.();
            }
            return;
          }
          if (exitOrphanTimer) return;
          exitOrphanTimer = setTimeout(() => {
            exitOrphanTimer = undefined;
            if (finished || promptCompleted) {
              destroyChildStdio();
              return;
            }
            flushStdoutBuf();
            void waitPendingPermissionWrites(Math.min(200, drainMs)).finally(() => {
              if (finished || promptCompleted) {
                destroyChildStdio();
                return;
              }
              destroyChildStdio();
              if (timedOut) finish({ kind: 'timed_out' });
              else if (stopRequested) finish({ kind: 'stopped' });
              else if (signal) finish({ kind: 'signaled', signal }, `${label} 进程被信号终止。`);
              else finish({ kind: 'exited', code: code && code !== 0 ? code : 1 }, `${label} 在任务结束前退出（退出码 ${code}）。`);
            });
          }, 200);
        });
        child.on('close', (code, signal) => {
          childExited = true;
          clearKillTimer();
          clearPostFinishReclaimTimer();
          clearExitOrphanTimer();
          flushStdoutBuf();
          if (finished || promptCompleted) return;
          void waitPendingPermissionWrites(Math.min(500, drainMs)).finally(() => {
            if (finished || promptCompleted) return;
            if (timedOut) finish({ kind: 'timed_out' });
            else if (stopRequested) finish({ kind: 'stopped' });
            else if (signal) finish({ kind: 'signaled', signal }, `${label} 进程被信号终止。`);
            else finish({ kind: 'exited', code: code && code !== 0 ? code : 1 }, `${label} 在任务结束前退出（退出码 ${code}）。`);
          });
        });

        (async () => {
          await sendRequest('initialize', {
            protocolVersion: 1,
            clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
            clientInfo: { name: 'ai_solo_studio', version: '0.3.0' },
          });
          if (finished) return;
          if (timedOut || stopRequested) {
            await waitPendingPermissionWrites(Math.min(500, drainMs));
            finish(timedOut ? { kind: 'timed_out' } : { kind: 'stopped' });
            return;
          }
          const sess = await sendRequest('session/new', { cwd: realCwd, mcpServers: [] });
          sessionId = typeof sess?.sessionId === 'string' ? sess.sessionId : 'default';
          if (finished) return;
          if (timedOut || stopRequested) {
            await waitPendingPermissionWrites(Math.min(500, drainMs));
            finish(timedOut ? { kind: 'timed_out' } : { kind: 'stopped' });
            return;
          }
          const promptRes = await sendRequest('session/prompt', {
            sessionId,
            prompt: [{ type: 'text', text: opts.prompt }],
          });
          promptCompleted = true;
          await waitPendingPermissionWrites();
          const stopReason = typeof promptRes?.stopReason === 'string' ? promptRes.stopReason : 'end_turn';
          if (timedOut) finish({ kind: 'timed_out' });
          else if (stopRequested || stopReason === 'cancelled') finish({ kind: 'stopped' });
          else finish({ kind: 'exited', code: 0 });
          schedulePostFinishReclaim();
        })().catch((err: Error) => {
          void waitPendingPermissionWrites(Math.min(500, drainMs)).finally(() => {
            if (finished) return;
            if (timedOut) finish({ kind: 'timed_out' });
            else if (stopRequested) finish({ kind: 'stopped' });
            else {
              finish({ kind: 'exited', code: 1 }, `${label} 执行出错：${err.message}`);
              killChild();
            }
          });
        });
      } catch (outerErr) {
        const msg = outerErr instanceof Error ? outerErr.message : String(outerErr);
        finish({ kind: 'spawn_error', message: msg }, `${label} 启动失败：${msg}`);
      }
    })();

    return {
      events: ch,
      get pid(): number | undefined {
        return child?.pid;
      },
      async respond() {
        throw new Error(`${label} 由工作树权限护栏自动裁决，不挂起等待弹窗审批。`);
      },
      async stop() {
        if (finished) {
          if (isChildAlive()) killChild();
          return;
        }
        if (!timedOut) {
          stopRequested = true;
          if (timeoutTimer) {
            clearTimeout(timeoutTimer);
            timeoutTimer = undefined;
          }
        }
        if (!child) finish(timedOut ? { kind: 'timed_out' } : { kind: 'stopped' });
        else killChild();
        await done;
      },
    };
  }
}
