import { makeTempDir, removeTree } from '../persistence/files.js';
import { CodexExecutor, type CodexOptions } from '../executor/adapters/codex.js';
import { resolveCapabilities } from '../capabilities/model.js';
import { classifyServiceError } from './errors.js';
import { buildThinkPrompt, parseStructured } from './prompt.js';
import type { ThinkRequest, ThinkResult, Thinker, ThinkerDetect } from './types.js';

/**
 * CodexThinker（ChatGPT）：复用 Codex app-server 与已有隔离。
 * - 能力：文件只读（沙箱 read-only）、命令每次询问（untrusted）、网络关闭、不授予凭证、不授予任何 MCP；
 *   全部用户扩展关闭、启动前自检与启动后核验照常执行（任何一项无法确认 → 不开始，返回 failed）；
 * - 工作目录：一个全新的空临时目录，用完即删；
 * - 思考者不该请求工具：收到任何审批请求一律拒绝并记录，工具调用事件也记录（refusedToolRequests）。
 */
export class CodexThinker implements Thinker {
  readonly id = 'codex';
  readonly displayName = 'Codex（本机）';
  readonly service = 'OpenAI（ChatGPT / Codex）';
  private readonly executor: CodexExecutor;

  constructor(private readonly options: CodexOptions & { model?: string } = {}) {
    this.executor = new CodexExecutor(options);
  }

  async detect(): Promise<ThinkerDetect> {
    const d = await this.executor.detect();
    if (!d.installed) return { available: false, note: d.note ?? '没有找到 Codex。' };
    if (d.loggedIn === 'no') return { available: false, note: '尚未登录 Codex。' };
    return {
      available: true,
      ...(d.note || d.isolationNotes?.length ? { note: [d.note, ...(d.isolationNotes ?? [])].filter(Boolean).join(' ') } : {}),
      ...(d.isolationNotes?.length ? { unconfirmed: d.isolationNotes } : {}),
    };
  }

  async think(req: ThinkRequest): Promise<ThinkResult> {
    const { prompt, sent } = buildThinkPrompt(req);
    const base = { sent, service: this.service };
    const cwd = await makeTempDir('studio-think-');
    try {
      const run = this.executor.start({
        cwd,
        prompt,
        ...(this.options.model ? { model: this.options.model } : {}),
        ...(req.timeoutMs ? { timeoutMs: req.timeoutMs } : {}),
        capabilities: resolveCapabilities({ fileAccess: 'worktree_read_only', externalNetwork: 'off', grantedMcp: [] }),
      });
      const messages: string[] = []; // AI 的话
      const hostNotes: string[] = []; // 适配器的说明（如隔离失败原因）
      const logs: string[] = [];
      const refused: string[] = [];
      let exit: import('../executor/types.js').ExitOutcome | undefined;
      let model: string | undefined;
      for await (const e of run.events) {
        if (e.type === 'message') (e.source === 'host' ? hostNotes : messages).push(e.text);
        else if (e.type === 'log') logs.push(e.text);
        else if (e.type === 'tool') refused.push(`${e.name}: ${e.summary}`);
        else if (e.type === 'isolation') model = e.info.model;
        else if (e.type === 'permission_request') {
          refused.push(`${e.request.kind}: ${e.request.description.split('\n').at(-1)}`);
          await run.respond(e.request.id, 'deny');
        } else if (e.type === 'exit') exit = e.outcome;
      }
      const rawText = messages.at(-1) ?? '';
      const diag = [...messages, ...hostNotes, ...logs].join('\n');
      const extra = refused.length ? { refusedToolRequests: refused } : {};
      const common = { ...base, rawText, ...(model ? { model } : {}), ...extra };
      if (exit?.kind === 'timed_out') return { ...common, status: 'timeout', error: '思考超时' };
      if (exit?.kind !== 'exited' || exit.code !== 0) {
        const cls = classifyServiceError(diag);
        return { ...common, status: cls ?? 'failed', error: hostNotes.at(-1) ?? messages.at(-1) ?? (exit ? `执行体结束方式：${exit.kind}` : '没有结束事件') };
      }
      const parsed = parseStructured(rawText, req.output);
      if (!parsed.ok) return { ...common, status: 'incomplete', error: parsed.error };
      return { ...common, status: 'complete', content: parsed.content };
    } finally {
      await removeTree(cwd);
    }
  }

  /**
   * APP-47：复用内置 Codex app-server 的既有只读隔离与零工具/零扩展/零网络/零 MCP 门禁执行脱敏图片候选提取。
   * 绝不读取任何外部凭证文件，收到任何意外工具审批请求一律拒绝并终止。
   */
  async extractVisionJson(opts: {
    systemPrompt: string;
    userPrompt: string;
    image: { mimeType: string; base64Data: string };
    timeoutMs?: number;
  }): Promise<{ modelLabel: string; rawJson: string }> {
    const cwd = await makeTempDir('studio-vision-');
    try {
      const combinedPrompt = `${opts.systemPrompt}\n\n用户输入与要求：\n${opts.userPrompt}\n\n注意：不要调用任何命令或文件工具，直接查看随附图片并只输出上述要求的单个 JSON 对象。`;
      const run = this.executor.start({
        cwd,
        prompt: combinedPrompt,
        images: [opts.image],
        ...(this.options.model ? { model: this.options.model } : {}),
        timeoutMs: opts.timeoutMs ?? 75_000,
        capabilities: resolveCapabilities({
          fileAccess: 'worktree_read_only',
          externalNetwork: 'off',
          grantedMcp: [],
        }),
      });
      const messages: string[] = [];
      const hostNotes: string[] = [];
      let exit: import('../executor/types.js').ExitOutcome | undefined;
      let resolvedModel: string | undefined;
      for await (const e of run.events) {
        if (e.type === 'message') {
          (e.source === 'host' ? hostNotes : messages).push(e.text);
        } else if (e.type === 'isolation') {
          resolvedModel = e.info.model;
        } else if (e.type === 'permission_request') {
          await run.respond(e.request.id, 'deny');
        } else if (e.type === 'exit') {
          exit = e.outcome;
        }
      }
      if (exit?.kind !== 'exited' || exit.code !== 0) {
        throw new Error(
          hostNotes.at(-1) ?? messages.at(-1) ?? `内置多模态识图会话未正常完成（${exit?.kind ?? 'no_exit'}）。`,
        );
      }
      const rawText = messages.at(-1) ?? '';
      const firstBrace = rawText.indexOf('{');
      const lastBrace = rawText.lastIndexOf('}');
      if (firstBrace < 0 || lastBrace <= firstBrace) {
        throw new Error('多模态模型返回格式无法解析为结构化候选列表，原稿未做任何改动。');
      }
      return {
        modelLabel: `${this.displayName}${resolvedModel ? `（${resolvedModel}）` : ''}`,
        rawJson: rawText.slice(firstBrace, lastBrace + 1),
      };
    } finally {
      await removeTree(cwd);
    }
  }
}
