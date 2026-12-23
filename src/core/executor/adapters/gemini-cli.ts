import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import { resolveCapabilities, type Capabilities } from '../../capabilities/model.js';
import type { SandboxCommandRunner } from '../../checks/scripts.js';
import { hostEnv } from '../../env/host-env.js';
import { run } from '../../proc/run.js';
import { Channel } from '../channel.js';
import {
  buildFullTrustMode,
  type EffectivePermissions,
  type FullTrustRecords,
} from '../modes.js';
import {
  requireRiskAcknowledged,
  type SubscriptionRiskGate,
} from '../cli/subscriptions.js';
import type {
  DetectResult,
  Executor,
  ExecutorEvent,
  ExecutorRun,
  ExitOutcome,
  StartOptions,
} from '../types.js';

const NO_RECORDS: FullTrustRecords = { get: async () => null };
const STRIPPED_API_KEYS = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'DEEPSEEK_API_KEY',
  'OPENROUTER_API_KEY',
  'CURSOR_API_KEY',
] as const;

export interface GeminiCliExecutorOptions {
  command?: string;
  prefixArgs?: string[];
  env?: NodeJS.ProcessEnv;
  model?: string;
  riskGate?: SubscriptionRiskGate;
  sandboxRunner?: SandboxCommandRunner;
}

/** 构造安全的 Gemini CLI 参数（绝不使用免确认/跳过权限参数，提示词走 stdin）。 */
export function geminiExecArgs(
  caps: Capabilities,
  opts: { model?: string; fullTrust?: boolean } = {},
): string[] {
  const args: string[] = ['--output-format', 'json'];
  if (!opts.fullTrust) {
    args.push('--sandbox');
  }
  for (const extra of caps.extraWritableDirs) {
    args.push('--include-directories', extra);
  }
  const model = opts.model?.trim();
  if (model) {
    args.push('-m', model);
  }
  return args;
}

function sanitizeEnv(base: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...hostEnv(), ...base };
  for (const k of STRIPPED_API_KEYS) delete out[k];
  return out;
}

/**
 * Google Gemini CLI 本机订阅执行适配器（ADR 0010）：
 * - 启动前强制核验 `requireRiskAcknowledged('gemini_cli', riskGate)`；
 * - 剔除宿主环境变量中的各服务商 API Key，仅走本机官方 `gemini` 登录态；
 * - 标准模式下启用 `--sandbox`，严禁使用任何跳过确认参数。
 */
export class GeminiCliExecutor implements Executor {
  readonly id = 'sub:gemini_cli';
  readonly displayName = 'Gemini CLI（本机订阅）';
  readonly capabilities = { permissionPrompts: false, resumeAfterStop: false };
  readonly sandboxRunner?: SandboxCommandRunner;

  constructor(private readonly options: GeminiCliExecutorOptions = {}) {
    if (options.sandboxRunner) this.sandboxRunner = options.sandboxRunner;
  }

  private get command(): string {
    return this.options.command ?? 'gemini';
  }

  private get prefix(): string[] {
    return this.options.prefixArgs ?? [];
  }

  async detect(): Promise<DetectResult> {
    const cwd = os.tmpdir();
    const env = sanitizeEnv(this.options.env);
    const v = await run(this.command, [...this.prefix, '--version'], {
      cwd,
      env,
      timeoutMs: 12_000,
      killGraceMs: 500,
    });
    if (v.outcome.kind !== 'exited' || v.outcome.code !== 0) {
      return {
        installed: false,
        loggedIn: 'unknown',
        note: '未在本机找到可运行的 Gemini CLI（gemini）命令。',
      };
    }
    const version = (v.stdout || v.stderr).trim().split('\n')[0]?.trim() || '未知版本';
    return {
      installed: true,
      loggedIn: 'unknown',
      version,
      note: `已检测到 Gemini CLI（${version}），确认风险后可连接使用（登录状态由本机 CLI 维护）。`,
      isolationNotes: ['通过 Gemini CLI 内置受限参数运行，无法按条目阻断所有本机读取路径'],
    };
  }

  start(opts: StartOptions): ExecutorRun {
    const ch = new Channel<ExecutorEvent>();
    const caps = resolveCapabilities(opts.capabilities);
    let child: ChildProcess | undefined;
    let stopRequested = false;
    let timedOut = false;
    let finished = false;
    let timeoutTimer: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    let resolveDone!: () => void;
    const done = new Promise<void>((r) => (resolveDone = r));

    const finish = (outcome: ExitOutcome, errorText?: string) => {
      if (finished) return;
      finished = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      if (errorText) ch.push({ type: 'message', source: 'host', text: errorText });
      ch.push({ type: 'exit', outcome });
      ch.close();
      resolveDone();
    };

    const killChild = () => {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      try {
        child.kill('SIGTERM');
      } catch {
        return;
      }
      killTimer = setTimeout(() => {
        try {
          if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        } catch {}
      }, 2500);
    };

    const model = opts.model ?? this.options.model;

    (async () => {
      try {
        await requireRiskAcknowledged('gemini_cli', this.options.riskGate);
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

      if (stopRequested) {
        finish({ kind: 'stopped' });
        return;
      }

      const fullTrust = caps.constructionMode === 'full_trust';
      const args = geminiExecArgs(caps, { ...(model ? { model } : {}), fullTrust });

      const effectivePerms: EffectivePermissions = {
        mode: caps.constructionMode,
        approvalPolicy: 'gemini_cli_restricted',
        networkEnabled: fullTrust || caps.externalNetwork === 'on',
        allowedDomains: [],
        writableRoots: fullTrust ? [] : [opts.cwd, ...caps.extraWritableDirs],
        summary: fullTrust
          ? 'Gemini CLI 本机订阅（完全信任模式）'
          : `Gemini CLI 本机订阅（受限模式）：任务副本限于 ${[opts.cwd, ...caps.extraWritableDirs].join('、')}`,
      };

      ch.push({
        type: 'isolation',
        info: {
          ...(model ? { model } : {}),
          instructionSources: [],
          approvalPolicy: 'gemini_cli_restricted',
          sandbox: fullTrust ? 'gemini_full_trust' : 'gemini_restricted',
          permissions: effectivePerms,
          grantedMcp: [],
          warnings: [],
        },
      });
      ch.push({
        type: 'message',
        source: 'host',
        text: fullTrust
          ? '已按你的完全信任确认启动 Gemini CLI（本机订阅 · 风险自担）。'
          : '已通过受限参数启动 Gemini CLI（本机订阅 · 风险自担），操作限定在当前任务副本内。',
      });

      try {
        child = spawn(this.command, [...this.prefix, ...args], {
          cwd: opts.cwd,
          env: sanitizeEnv(this.options.env),
          shell: false,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (e) {
        finish({ kind: 'spawn_error', message: (e as Error).message });
        return;
      }

      if (opts.timeoutMs && opts.timeoutMs > 0) {
        timeoutTimer = setTimeout(() => {
          if (finished) return;
          timedOut = true;
          killChild();
        }, opts.timeoutMs);
      }

      let stdoutText = '';
      child.on('error', (err) => finish({ kind: 'spawn_error', message: err.message }));
      child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
        stdoutText += chunk;
      });
      child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
        const cleaned = chunk.trim();
        if (cleaned) ch.push({ type: 'log', stream: 'stderr', text: cleaned });
      });
      child.on('close', (code, signal) => {
        if (finished) return;
        const trimmed = stdoutText.trim();
        if (trimmed) {
          let emitted = false;
          try {
            const parsed = JSON.parse(trimmed) as { response?: unknown; text?: unknown; result?: unknown };
            const msg =
              typeof parsed.response === 'string'
                ? parsed.response
                : typeof parsed.text === 'string'
                  ? parsed.text
                  : typeof parsed.result === 'string'
                    ? parsed.result
                    : '';
            if (msg.trim()) {
              ch.push({ type: 'message', text: msg.trim() });
              emitted = true;
            }
          } catch {
            // 非 JSON 输出直接展示原文
          }
          if (!emitted) ch.push({ type: 'message', text: trimmed });
        }
        if (timedOut) {
          finish({ kind: 'timed_out' });
        } else if (stopRequested) {
          finish({ kind: 'stopped' });
        } else if (signal) {
          finish({ kind: 'signaled', signal }, 'Gemini CLI 进程被信号终止。');
        } else {
          finish({ kind: 'exited', code: code ?? 0 });
        }
      });

      child.stdin?.write(opts.prompt);
      child.stdin?.end();
    })();

    return {
      events: ch,
      get pid(): number | undefined {
        return child?.pid;
      },
      async respond() {
        throw new Error('Gemini CLI 以非交互受限参数运行，不挂起等待审批。');
      },
      async stop() {
        if (finished) return;
        stopRequested = true;
        if (!child) finish({ kind: 'stopped' });
        else killChild();
        await done;
      },
    };
  }
}
