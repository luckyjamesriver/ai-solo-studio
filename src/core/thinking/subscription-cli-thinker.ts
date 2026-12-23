import os from 'node:os';
import { hostEnv } from '../env/host-env.js';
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

/** 构造无工具/只读纯问答模式的本机订阅 CLI 参数（绝不使用任何跳过权限或免确认参数）。 */
export function subscriptionCliThinkArgs(cliId: SubscriptionCliId, model?: string): string[] {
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
  if (cliId === 'agy') {
    return [
      '-p',
      '--output-format',
      'json',
      '--include-default-customizations=false',
      '--sandbox',
      ...(m ? ['--model', m] : []),
    ];
  }
  // cursor
  return ['-p', '--output-format', 'json', '--sandbox', 'enabled', ...(m ? ['--model', m] : [])];
}

function extractTextFromCliOutput(stdout: string): { text: string; model?: string } {
  const trimmed = stdout.trim();
  if (!trimmed) return { text: '' };
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const model = typeof parsed.model === 'string' && parsed.model ? parsed.model : undefined;
    if (typeof parsed.result === 'string') return { text: parsed.result, ...(model ? { model } : {}) };
    if (typeof parsed.response === 'string') return { text: parsed.response, ...(model ? { model } : {}) };
    if (typeof parsed.text === 'string') return { text: parsed.text, ...(model ? { model } : {}) };
    if (typeof parsed.content === 'string') return { text: parsed.content, ...(model ? { model } : {}) };
    // 若本身就是满足目标 schema 的 JSON 对象，原样返回
    return { text: trimmed, ...(model ? { model } : {}) };
  } catch {
    return { text: trimmed };
  }
}

/**
 * 本机订阅 CLI 通用思考者适配器（支持 agy / claude_cli / cursor / gemini_cli）：
 * - 启动子进程前强制走 `requireRiskAcknowledged(cliId, riskGate)`；
 * - 剔除宿主其他服务商 API Key 环境变量；
 * - 以无工具/只读纯问答模式运行，解析校验结构化 JSON 输出。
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
        error: e instanceof Error ? e.message : String(e),
      };
    }

    const args = subscriptionCliThinkArgs(this.options.cliId, this.options.model);
    const timeoutMs = request.timeoutMs ?? this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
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
      };
    }
    if (res.outcome.kind !== 'exited' || res.outcome.code !== 0) {
      const diag = (res.stderr || res.stdout || '').trim().slice(0, 400);
      const status = classifyServiceError(diag) ?? 'failed';
      return {
        status,
        rawText: diag,
        sent,
        service: this.service,
        error: diag || `${this.displayName} 进程非零退出。`,
      };
    }

    const extracted = extractTextFromCliOutput(res.stdout);
    const isolationEvidence = `sub-cli:${this.options.cliId}:tools=0`;
    const structured = parseStructured(extracted.text, request.output);
    if (!structured.ok) {
      return {
        status: 'incomplete',
        rawText: extracted.text,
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
      rawText: extracted.text,
      ...(extracted.model || this.options.model ? { model: extracted.model ?? this.options.model } : {}),
      sent,
      service: this.service,
      isolationEvidence,
    };
  }
}
