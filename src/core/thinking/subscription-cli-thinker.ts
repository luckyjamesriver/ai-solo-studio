import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import { resolveCapabilities } from '../capabilities/model.js';
import { hostEnv } from '../env/host-env.js';
import {
  acpExecArgs,
  buildPermissionReply,
  type AcpCliId,
} from '../executor/adapters/acp.js';
import { redactApiSecrets } from '../executor/api/client.js';
import {
  findSubscriptionCliSpec,
  requireRiskAcknowledged,
  type SubscriptionCliId,
  type SubscriptionRiskGate,
} from '../executor/cli/subscriptions.js';
import { run } from '../proc/run.js';
import { classifyServiceError } from './errors.js';
import { buildThinkPrompt, parseStructured } from './prompt.js';
import type { ThinkRequest, ThinkResult, Thinker, ThinkerDetect } from './types.js';

const DEFAULT_TIMEOUT_MS = 180_000;
const KILL_GRACE_MS = 1_500;
const STRIPPED_KEYS = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'DEEPSEEK_API_KEY',
  'OPENROUTER_API_KEY',
  'CURSOR_API_KEY',
] as const;

export interface SubscriptionCliThinkerOptions {
  cliId: SubscriptionCliId;
  command?: string;
  prefixArgs?: string[];
  model?: string;
  displayName?: string;
  env?: NodeJS.ProcessEnv;
  riskGate?: SubscriptionRiskGate;
  timeoutMs?: number;
}

function sanitizeSubEnv(base: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...hostEnv(), ...base };
  for (const k of STRIPPED_KEYS) delete out[k];
  return out;
}

function isAcpCliId(cliId: SubscriptionCliId): cliId is AcpCliId {
  return cliId === 'agy' || cliId === 'cursor';
}

/** 如实记录各订阅 CLI 思考模式的实际隔离机制（严禁对未禁用工具的 CLI 虚报 tools=0）。 */
export function subscriptionCliIsolationEvidence(cliId: SubscriptionCliId): string {
  if (cliId === 'claude_cli') return 'sub-cli:claude_cli:tools=0';
  if (cliId === 'agy') return 'sub-cli:agy:acp-deny-all-tools';
  if (cliId === 'cursor') return 'sub-cli:cursor:acp-deny-all-tools';
  return 'sub-cli:gemini_cli:sandbox-only';
}

/** 构造本机订阅 CLI 思考模式参数（绝不使用任何跳过权限或免确认参数）。 */
export function subscriptionCliThinkArgs(cliId: SubscriptionCliId, model?: string, cwd = os.tmpdir()): string[] {
  const m = model?.trim();
  if (cliId === 'claude_cli') {
    return [
      '-p',
      '--output-format',
      'json',
      '--tools',
      '',
      '--strict-mcp-config',
      '--disable-slash-commands',
      '--no-session-persistence',
      '--permission-mode',
      'plan',
      ...(m ? ['--model', m] : []),
    ];
  }
  if (cliId === 'gemini_cli') {
    return ['--output-format', 'json', '--sandbox', ...(m ? ['-m', m] : [])];
  }
  // agy / cursor：严格复用 acpExecArgs，走真实 ACP stdio JSON-RPC
  return acpExecArgs(
    cliId,
    cwd,
    resolveCapabilities({ fileAccess: 'worktree_read_only', externalNetwork: 'off', grantedMcp: [] }),
    { ...(m ? { model: m } : {}) },
  );
}

interface ParsedCliOutput {
  isError: boolean;
  errorMessage?: string;
  text: string;
  model?: string;
}

function extractTextFromCliOutput(stdout: string): ParsedCliOutput {
  const trimmed = stdout.trim();
  if (!trimmed) return { isError: false, text: '' };
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const model = typeof parsed.model === 'string' && parsed.model ? parsed.model : undefined;
    if (parsed.is_error === true) {
      const errMsg =
        typeof parsed.result === 'string' && parsed.result.trim()
          ? parsed.result.trim()
          : typeof parsed.error === 'string' && parsed.error.trim()
            ? parsed.error.trim()
            : typeof parsed.message === 'string' && parsed.message.trim()
              ? parsed.message.trim()
              : 'CLI 返回执行错误（is_error=true）';
      return { isError: true, errorMessage: errMsg, text: errMsg, ...(model ? { model } : {}) };
    }
    if (typeof parsed.result === 'string') return { isError: false, text: parsed.result, ...(model ? { model } : {}) };
    if (typeof parsed.response === 'string') return { isError: false, text: parsed.response, ...(model ? { model } : {}) };
    if (typeof parsed.text === 'string') return { isError: false, text: parsed.text, ...(model ? { model } : {}) };
    if (typeof parsed.content === 'string') return { isError: false, text: parsed.content, ...(model ? { model } : {}) };
    // 若本身就是满足目标 schema 的 JSON 对象，原样返回
    return { isError: false, text: trimmed, ...(model ? { model } : {}) };
  } catch {
    return { isError: false, text: trimmed };
  }
}

interface AcpThinkRunResult {
  ok: boolean;
  timedOut?: boolean;
  text: string;
  error?: string;
  refusedToolRequests: string[];
}

/**
 * 本机订阅 CLI 通用思考者适配器（支持 agy / claude_cli / cursor / gemini_cli）：
 * - 启动子进程前强制走 `requireRiskAcknowledged(cliId, riskGate)`；
 * - 剔除宿主其他服务商 API Key 环境变量；
 * - `agy` / `cursor` 严格走 ACP stdio JSON-RPC（`initialize` → `session/new` → `session/prompt`），
 *   收到任何 `session/request_permission` 一律 100% fail-closed 拒绝；
 * - `isolationEvidence` 如实记录各 CLI 实际隔离机制。
 */
export class SubscriptionCliThinker implements Thinker {
  readonly id: string;
  readonly displayName: string;
  readonly service: string;

  constructor(private readonly options: SubscriptionCliThinkerOptions) {
    const spec = findSubscriptionCliSpec(options.cliId);
    this.id = `sub:${options.cliId}`;
    this.displayName =
      options.displayName ??
      (options.model?.trim()
        ? `${spec?.name ?? options.cliId} · ${options.model.trim()}（本机订阅）`
        : spec?.displayName ?? `${options.cliId}（本机订阅）`);
    this.service = spec?.displayName ?? this.displayName;
  }

  private get command(): string {
    const spec = findSubscriptionCliSpec(this.options.cliId);
    return this.options.command ?? spec?.binaryName ?? this.options.cliId;
  }

  private get prefix(): string[] {
    return this.options.prefixArgs ?? [];
  }

  async detect(): Promise<ThinkerDetect> {
    try {
      await requireRiskAcknowledged(this.options.cliId, this.options.riskGate);
    } catch (e) {
      return { available: false, note: e instanceof Error ? e.message : String(e) };
    }
    const v = await run(this.command, [...this.prefix, '--version'], {
      cwd: os.tmpdir(),
      env: sanitizeSubEnv(this.options.env),
      timeoutMs: 12_000,
      killGraceMs: 500,
    });
    if (v.outcome.kind !== 'exited' || v.outcome.code !== 0) {
      return { available: false, note: `未在本机找到可执行的 ${this.command} 命令。` };
    }
    return { available: true };
  }

  private async runAcpThink(
    cliId: AcpCliId,
    prompt: string,
    timeoutMs: number,
  ): Promise<AcpThinkRunResult> {
    const cwd = os.tmpdir();
    const args = subscriptionCliThinkArgs(cliId, this.options.model, cwd);
    const env = sanitizeSubEnv(this.options.env);
    const textChunks: string[] = [];
    const stderrLines: string[] = [];
    const refusedToolRequests: string[] = [];

    return await new Promise<AcpThinkRunResult>((resolve) => {
        let settled = false;
        let timedOut = false;
        let nextRpcId = 1;
        let sessionId: string | null = null;
        let child: ChildProcess | undefined;
        let timeoutTimer: NodeJS.Timeout | undefined;
        let killTimer: NodeJS.Timeout | undefined;
        const pendingRpc = new Map<number, { resolve: (r: any) => void; reject: (e: Error) => void }>();

        const cleanupChild = () => {
          if (!child) return;
          if (child.exitCode === null && child.signalCode === null) {
            if (sessionId) {
              try {
                child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } })}\n`);
              } catch {}
            }
            try {
              child.kill('SIGTERM');
            } catch {}
            killTimer = setTimeout(() => {
              try {
                if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
              } catch {}
            }, KILL_GRACE_MS);
            killTimer.unref?.();
          }
          try {
            child.stdin?.end();
          } catch {}
        };

        const done = (res: AcpThinkRunResult) => {
          if (settled) return;
          settled = true;
          if (timeoutTimer) clearTimeout(timeoutTimer);
          for (const p of pendingRpc.values()) p.reject(new Error('ACP 思考会话已结束'));
          pendingRpc.clear();
          cleanupChild();
          resolve(res);
        };

        const writeMsg = (obj: Record<string, unknown>): boolean => {
          if (!child?.stdin || !child.stdin.writable || child.stdin.destroyed) return false;
          try {
            child.stdin.write(`${JSON.stringify(obj)}\n`);
            return true;
          } catch {
            return false;
          }
        };

        const sendRequest = (method: string, params: Record<string, unknown>): Promise<any> => {
          const id = nextRpcId++;
          return new Promise((res, rej) => {
            pendingRpc.set(id, { resolve: res, reject: rej });
            if (!writeMsg({ jsonrpc: '2.0', id, method, params })) {
              pendingRpc.delete(id);
              rej(new Error(`发送 ACP 请求（${method}）失败`));
            }
          });
        };

        try {
          child = spawn(this.command, [...this.prefix, ...args], {
            cwd,
            env,
            shell: false,
            stdio: ['pipe', 'pipe', 'pipe'],
          });
        } catch (e) {
          done({
            ok: false,
            text: '',
            error: redactApiSecrets(e instanceof Error ? e.message : String(e)),
            refusedToolRequests,
          });
          return;
        }

        child.stdin?.on('error', () => undefined);
        child.stdout?.on('error', () => undefined);
        child.stderr?.on('error', () => undefined);

        timeoutTimer = setTimeout(() => {
          timedOut = true;
          done({
            ok: false,
            timedOut: true,
            text: textChunks.join(''),
            error: `调用 ${this.displayName} 超时，请稍后重试。`,
            refusedToolRequests,
          });
        }, timeoutMs);

        let stdoutBuf = '';
        const onLine = (line: string) => {
          let msg: Record<string, any>;
          try {
            msg = JSON.parse(line) as Record<string, any>;
          } catch {
            return;
          }

          if ((msg.result !== undefined || msg.error !== undefined) && msg.id !== undefined) {
            const id = Number(msg.id);
            const pending = pendingRpc.get(id);
            if (pending) {
              pendingRpc.delete(id);
              if (msg.error) pending.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
              else pending.resolve(msg.result);
            }
            return;
          }

          // 思考模式 100% fail-closed：拒绝服务端发起的任何工具/读写/命令权限请求
          if (msg.method === 'session/request_permission' && msg.id !== undefined) {
            const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>;
            const tc = (params.toolCall && typeof params.toolCall === 'object' ? params.toolCall : params) as Record<string, unknown>;
            const label = String(tc.title ?? tc.kind ?? tc.toolKind ?? 'tool_request');
            refusedToolRequests.push(label);
            const replyRes = buildPermissionReply(params, false);
            writeMsg({ jsonrpc: '2.0', id: msg.id, result: replyRes.reply });
            return;
          }

          if (typeof msg.method === 'string' && msg.id !== undefined) {
            writeMsg({
              jsonrpc: '2.0',
              id: msg.id,
              error: { code: -32601, message: `Unsupported client method: ${msg.method}` },
            });
            return;
          }

          if (msg.method === 'session/update') {
            const upd = msg.params?.update ?? msg.params;
            if (!upd || typeof upd !== 'object') return;
            const uType = String(upd.sessionUpdate ?? upd.type ?? '');
            if (uType === 'agent_message_chunk') {
              const txt =
                typeof upd.content?.text === 'string'
                  ? upd.content.text
                  : typeof upd.text === 'string'
                    ? upd.text
                    : '';
              if (txt) textChunks.push(txt);
            } else if (uType === 'tool_call') {
              const title = typeof upd.title === 'string' ? upd.title : String(upd.kind ?? 'tool');
              refusedToolRequests.push(title);
            }
          }
        };

        child.on('error', (err) => {
          done({
            ok: false,
            text: textChunks.join(''),
            error: redactApiSecrets(err.message),
            refusedToolRequests,
          });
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
          if (cleaned) stderrLines.push(cleaned);
        });
        child.on('close', (code) => {
          if (killTimer) {
            clearTimeout(killTimer);
            killTimer = undefined;
          }
          if (stdoutBuf.trim()) onLine(stdoutBuf.trim());
          if (!settled) {
            const diag = redactApiSecrets(stderrLines.join('\n') || `ACP 进程提前退出（exit ${code}）`);
            done({
              ok: false,
              ...(timedOut ? { timedOut: true } : {}),
              text: textChunks.join(''),
              error: diag,
              refusedToolRequests,
            });
          }
        });

        (async () => {
          await sendRequest('initialize', {
            protocolVersion: 1,
            clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
            clientInfo: { name: 'ai_solo_studio', version: '0.3.0' },
          });
          if (settled) return;
          const sess = await sendRequest('session/new', { cwd, mcpServers: [] });
          sessionId = typeof sess?.sessionId === 'string' ? sess.sessionId : 'default';
          if (settled) return;
          await sendRequest('session/prompt', {
            sessionId,
            prompt: [{ type: 'text', text: prompt }],
          });
          done({
            ok: true,
            text: textChunks.join('').trim(),
            refusedToolRequests,
          });
        })().catch((err: Error) => {
          const diag = redactApiSecrets(err.message || stderrLines.join('\n') || `${this.displayName} ACP 思考调用失败`);
          done({
            ok: false,
            ...(timedOut ? { timedOut: true } : {}),
            text: textChunks.join(''),
            error: diag,
            refusedToolRequests,
          });
        });
      });
  }

  async think(request: ThinkRequest): Promise<ThinkResult> {
    const { prompt, sent } = buildThinkPrompt(request);
    try {
      await requireRiskAcknowledged(this.options.cliId, this.options.riskGate);
    } catch (e) {
      return {
        status: 'auth_error',
        rawText: '',
        sent,
        service: this.service,
        error: redactApiSecrets(e instanceof Error ? e.message : String(e)),
      };
    }

    const timeoutMs = request.timeoutMs ?? this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const isolationEvidence = subscriptionCliIsolationEvidence(this.options.cliId);

    // 1. ACP 协议通道（agy / cursor）：通过真实 ACP stdio JSON-RPC 并 100% 拒绝工具权限请求
    if (isAcpCliId(this.options.cliId)) {
      const acpRes = await this.runAcpThink(this.options.cliId, prompt, timeoutMs);
      const extraRefused = acpRes.refusedToolRequests.length > 0 ? { refusedToolRequests: acpRes.refusedToolRequests } : {};
      if (acpRes.timedOut) {
        return {
          status: 'timeout',
          rawText: redactApiSecrets(acpRes.text),
          sent,
          service: this.service,
          error: acpRes.error ?? `调用 ${this.displayName} 超时，请稍后重试。`,
          isolationEvidence,
          ...extraRefused,
        };
      }
      if (!acpRes.ok) {
        const safeErr = redactApiSecrets(acpRes.error ?? `${this.displayName} ACP 思考失败`);
        const status = classifyServiceError(safeErr) ?? 'failed';
        return {
          status,
          rawText: redactApiSecrets(acpRes.text || safeErr),
          sent,
          service: this.service,
          error: safeErr,
          isolationEvidence,
          ...extraRefused,
        };
      }
      const rawText = redactApiSecrets(acpRes.text);
      const structured = parseStructured(rawText, request.output);
      if (!structured.ok) {
        return {
          status: 'incomplete',
          rawText,
          ...(this.options.model ? { model: this.options.model } : {}),
          sent,
          service: this.service,
          error: structured.error,
          isolationEvidence,
          ...extraRefused,
        };
      }
      return {
        status: 'complete',
        content: structured.content,
        rawText,
        ...(this.options.model ? { model: this.options.model } : {}),
        sent,
        service: this.service,
        isolationEvidence,
        ...extraRefused,
      };
    }

    // 2. 非 ACP 通道（claude_cli / gemini_cli）
    const args = subscriptionCliThinkArgs(this.options.cliId, this.options.model);
    const res = await run(this.command, [...this.prefix, ...args], {
      cwd: os.tmpdir(),
      env: sanitizeSubEnv(this.options.env),
      stdin: prompt,
      timeoutMs,
      killGraceMs: 1000,
    });

    if (res.outcome.kind === 'timed_out') {
      return {
        status: 'timeout',
        rawText: '',
        sent,
        service: this.service,
        error: `调用 ${this.displayName} 超时，请稍后重试。`,
        isolationEvidence,
      };
    }
    if (res.outcome.kind !== 'exited' || res.outcome.code !== 0) {
      const diag = redactApiSecrets((res.stderr || res.stdout || '').trim().slice(0, 400));
      const status = classifyServiceError(diag) ?? 'failed';
      return {
        status,
        rawText: diag,
        sent,
        service: this.service,
        error: diag || `${this.displayName} 进程非零退出。`,
        isolationEvidence,
      };
    }

    const extracted = extractTextFromCliOutput(res.stdout);
    if (extracted.isError) {
      const safeErr = redactApiSecrets(extracted.errorMessage ?? `${this.displayName} 返回执行错误。`);
      const status = classifyServiceError(safeErr) ?? 'failed';
      return {
        status,
        rawText: safeErr,
        ...(extracted.model || this.options.model ? { model: extracted.model ?? this.options.model } : {}),
        sent,
        service: this.service,
        error: safeErr,
        isolationEvidence,
      };
    }

    const safeText = redactApiSecrets(extracted.text);
    const structured = parseStructured(safeText, request.output);
    if (!structured.ok) {
      return {
        status: 'incomplete',
        rawText: safeText,
        ...(extracted.model || this.options.model ? { model: extracted.model ?? this.options.model } : {}),
        sent,
        service: this.service,
        error: structured.error,
        isolationEvidence,
      };
    }

    return {
      status: 'complete',
      content: structured.content,
      rawText: safeText,
      ...(extracted.model || this.options.model ? { model: extracted.model ?? this.options.model } : {}),
      sent,
      service: this.service,
      isolationEvidence,
    };
  }
}
