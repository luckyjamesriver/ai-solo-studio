import type { ApiProtocol } from '../executor/api/catalog.js';
import {
  callProviderModel,
  redactApiSecrets,
  type BudgetGuardHook,
} from '../executor/api/client.js';
import { classifyServiceError } from './errors.js';
import { buildThinkPromptParts, parseStructured } from './prompt.js';
import type { ThinkRequest, ThinkResult, ThinkStatus, Thinker, ThinkerDetect } from './types.js';

const DEFAULT_MAX_TOKENS = 8192;
const DEFAULT_TIMEOUT_MS = 180_000;

export interface ApiThinkerOptions {
  id: string;
  displayName: string;
  service: string;
  protocol: ApiProtocol;
  endpoint: string;
  model: string;
  requiresKey?: boolean;
  getSecret: () => Promise<string | null>;
  budgetGuard?: BudgetGuardHook;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxTokens?: number;
}

/**
 * 通用 API 思考者适配器：
 * - 复用 `client.ts` 三大协议（openai_compat / anthropic / gemini）与 `BudgetGuard`；
 * - 严禁向模型提供任何 Tool 定义（`tools` 恒不传），确保思考者只“想”不“做”；
 * - 按 `request.output` JSON Schema 解析校验结构化输出，返回真实 `usage`、`model`、`sent`、`service`。
 */
export class ApiThinker implements Thinker {
  readonly id: string;
  readonly displayName: string;
  readonly service: string;

  constructor(private readonly options: ApiThinkerOptions) {
    this.id = options.id;
    this.displayName = options.displayName;
    this.service = options.service;
  }

  async detect(): Promise<ThinkerDetect> {
    if (this.options.requiresKey === false) {
      return { available: true };
    }
    let secret: string | null = null;
    try {
      secret = await this.options.getSecret();
    } catch (e) {
      return {
        available: false,
        note: redactApiSecrets(e instanceof Error ? e.message : String(e)),
      };
    }
    if (!secret || !secret.trim()) {
      return {
        available: false,
        note: `「${this.displayName}」尚未配置可用 API Key，请在「设置 → AI 与角色」中检查。`,
      };
    }
    return { available: true };
  }

  async think(request: ThinkRequest): Promise<ThinkResult> {
    const parts = buildThinkPromptParts(request);
    let secret: string | null = null;
    if (this.options.requiresKey !== false) {
      try {
        secret = await this.options.getSecret();
      } catch (e) {
        return {
          status: 'auth_error',
          rawText: '',
          sent: parts.sent,
          service: this.service,
          error: redactApiSecrets(e instanceof Error ? e.message : String(e)),
        };
      }
      if (!secret || !secret.trim()) {
        return {
          status: 'auth_error',
          rawText: '',
          sent: parts.sent,
          service: this.service,
          error: `「${this.displayName}」缺少可用 API Key，请前往「设置 → AI 与角色」检查后再试。`,
        };
      }
    }

    const res = await callProviderModel({
      protocol: this.options.protocol,
      endpoint: this.options.endpoint,
      model: this.options.model,
      secret,
      system: parts.system,
      messages: [{ role: 'user', content: parts.user }],
      // 严禁向思考者提供任何工具定义（只“想”不“做”）
      maxTokens: this.options.maxTokens ?? DEFAULT_MAX_TOKENS,
      timeoutMs: request.timeoutMs ?? this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      ...(this.options.budgetGuard ? { budgetGuard: this.options.budgetGuard } : {}),
      ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}),
    });

    if (!res.ok) {
      let status: ThinkStatus = 'failed';
      if (res.category === 'invalid_key') {
        status = 'auth_error';
      } else if (res.category === 'budget_exceeded') {
        status = 'failed';
      } else {
        const classified = classifyServiceError(`${res.status ?? ''} ${res.message}`);
        if (classified) status = classified;
      }
      const safeErr = redactApiSecrets(res.message, secret);
      return {
        status,
        rawText: safeErr,
        sent: parts.sent,
        service: this.service,
        error: safeErr,
      };
    }

    const rawText = redactApiSecrets(res.text.trim(), secret);
    const refusedToolRequests = res.toolCalls.map((c) => c.name);
    const respModel = res.model || this.options.model;
    const isolationEvidence = `api:${this.options.protocol}:tools=0`;

    const structured = parseStructured(rawText, request.output);
    if (!structured.ok) {
      const truncateHint =
        res.stopReason === 'max_tokens' || res.stopReason === 'length' || res.stopReason === 'MAX_TOKENS'
          ? '模型达到输出长度上限，'
          : '';
      return {
        status: 'incomplete',
        rawText,
        ...(res.usage ? { usage: res.usage } : {}),
        model: respModel,
        sent: parts.sent,
        service: this.service,
        error: `${truncateHint}${structured.error}`,
        isolationEvidence,
        ...(refusedToolRequests.length > 0 ? { refusedToolRequests } : {}),
      };
    }

    return {
      status: 'complete',
      content: structured.content,
      rawText,
      ...(res.usage ? { usage: res.usage } : {}),
      model: respModel,
      sent: parts.sent,
      service: this.service,
      isolationEvidence,
      ...(refusedToolRequests.length > 0 ? { refusedToolRequests } : {}),
    };
  }
}
