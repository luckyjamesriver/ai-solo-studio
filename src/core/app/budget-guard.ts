import { AppStore, type AppStoreOptions } from './app-store.js';
import type { BudgetCheckResult, BudgetGuardHook } from '../executor/api/client.js';

const BUDGET_RECORD_ID = 'budget-guard';
const DEFAULT_MONTHLY_LIMIT_CNY = 30;
const MIN_MONTHLY_LIMIT_CNY = 0.01;
const MAX_MONTHLY_LIMIT_CNY = 100_000;
const MAX_MONTHLY_REQUEST_LIMIT = 1_000_000;
const DEFAULT_WARN_THRESHOLD_RATIO = 0.8;
const MONTH_KEY_RE = /^\d{4}-\d{2}$/;
const ALLOWED_PATCH_KEYS = new Set(['enabled', 'monthlyLimitCny', 'monthlyRequestLimit', 'warnThresholdRatio']);

/**
 * 强制诚实边界声明（PRD v0.2 §2.1 & §3.1）：
 * 本地预算阀仅约束 Studio 客户端自身请求发出，绝不假冒控制第三方平台最终账单。
 */
export const BUDGET_HONESTY_DISCLOSURE =
  '该限额仅为 Studio 本地客户端的请求拦截保护阀；达到阈值后 Studio 会停止继续发出新的 API 调用，但无法控制或代表第三方 AI 平台官方最终账单（如平台重试、计费延迟或同一 Key 在其他工具中的消耗）。';

export interface BudgetGuardState {
  enabled: boolean;
  monthlyLimitCny: number;
  monthlyRequestLimit: number | null;
  warnThresholdRatio: number;
  monthKey: string;
  spentEstimateCny: number;
  requestCount: number;
  updatedAt: string;
}

export interface BudgetGuardStatus extends BudgetGuardState {
  disclosure: string;
  limitReached: boolean;
  warningActive: boolean;
  warningMessage: string | null;
}

export interface BudgetGuardPatch {
  enabled?: boolean;
  monthlyLimitCny?: number;
  monthlyRequestLimit?: number | null;
  warnThresholdRatio?: number;
}

export interface BudgetUsageRecord {
  estimatedCostCny?: number;
  requests?: number;
}

export type { BudgetCheckResult };

/** 生成本地日历月份键（YYYY-MM），跨月自动触发当月计数归零。 */
export function monthKeyOf(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function roundCny(val: number): number {
  return Math.round(val * 10_000) / 10_000;
}

function defaultState(now: Date): BudgetGuardState {
  return {
    enabled: false,
    monthlyLimitCny: DEFAULT_MONTHLY_LIMIT_CNY,
    monthlyRequestLimit: null,
    warnThresholdRatio: DEFAULT_WARN_THRESHOLD_RATIO,
    monthKey: monthKeyOf(now),
    spentEstimateCny: 0,
    requestCount: 0,
    updatedAt: now.toISOString(),
  };
}

function sanitizeStoredState(raw: Record<string, unknown> | null, now: Date): { state: BudgetGuardState; rolledOver: boolean } {
  const base = defaultState(now);
  if (!raw) return { state: base, rolledOver: false };

  const enabled = raw.enabled === true;
  const monthlyLimitCny =
    typeof raw.monthlyLimitCny === 'number' &&
    Number.isFinite(raw.monthlyLimitCny) &&
    raw.monthlyLimitCny >= MIN_MONTHLY_LIMIT_CNY &&
    raw.monthlyLimitCny <= MAX_MONTHLY_LIMIT_CNY
      ? roundCny(raw.monthlyLimitCny)
      : base.monthlyLimitCny;
  const monthlyRequestLimit =
    raw.monthlyRequestLimit === null
      ? null
      : typeof raw.monthlyRequestLimit === 'number' &&
          Number.isInteger(raw.monthlyRequestLimit) &&
          raw.monthlyRequestLimit >= 1 &&
          raw.monthlyRequestLimit <= MAX_MONTHLY_REQUEST_LIMIT
        ? raw.monthlyRequestLimit
        : null;
  const warnThresholdRatio =
    typeof raw.warnThresholdRatio === 'number' && Number.isFinite(raw.warnThresholdRatio) && raw.warnThresholdRatio > 0 && raw.warnThresholdRatio <= 1
      ? raw.warnThresholdRatio
      : base.warnThresholdRatio;
  const storedMonthKey = typeof raw.monthKey === 'string' && MONTH_KEY_RE.test(raw.monthKey) ? raw.monthKey : '';
  const currentMonth = monthKeyOf(now);
  const rolledOver = storedMonthKey !== '' && storedMonthKey !== currentMonth;

  const spentEstimateCny =
    !rolledOver && typeof raw.spentEstimateCny === 'number' && Number.isFinite(raw.spentEstimateCny) && raw.spentEstimateCny >= 0
      ? roundCny(raw.spentEstimateCny)
      : 0;
  const requestCount =
    !rolledOver && typeof raw.requestCount === 'number' && Number.isInteger(raw.requestCount) && raw.requestCount >= 0
      ? raw.requestCount
      : 0;
  const updatedAt = typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : base.updatedAt;

  return {
    state: {
      enabled,
      monthlyLimitCny,
      monthlyRequestLimit,
      warnThresholdRatio,
      monthKey: currentMonth,
      spentEstimateCny,
      requestCount,
      updatedAt,
    },
    rolledOver,
  };
}

/** 严格校验来自 IPC 或调用方的预算配置更新入参，拒绝 NaN / Infinity / 负数 / 越界值 / 未知键 / 空补丁。 */
export function validateBudgetGuardPatch(raw: unknown): BudgetGuardPatch {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('预算设置参数格式无效。');
  }
  const obj = raw as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length === 0) {
    throw new Error('预算设置不能为空，请至少提供一项要修改的配置。');
  }
  for (const key of keys) {
    if (!ALLOWED_PATCH_KEYS.has(key)) {
      throw new Error(`预算设置包含不支持的参数字段：${key}`);
    }
  }
  const patch: BudgetGuardPatch = {};

  if ('enabled' in obj && obj.enabled !== undefined) {
    if (typeof obj.enabled !== 'boolean') {
      throw new Error('预算开关（enabled）必须是布尔值。');
    }
    patch.enabled = obj.enabled;
  }

  if ('monthlyLimitCny' in obj && obj.monthlyLimitCny !== undefined) {
    if (
      typeof obj.monthlyLimitCny !== 'number' ||
      !Number.isFinite(obj.monthlyLimitCny) ||
      obj.monthlyLimitCny < MIN_MONTHLY_LIMIT_CNY ||
      obj.monthlyLimitCny > MAX_MONTHLY_LIMIT_CNY
    ) {
      throw new Error(`月度预算上限必须为 ${MIN_MONTHLY_LIMIT_CNY} 到 ${MAX_MONTHLY_LIMIT_CNY} 元之间的有效数字。`);
    }
    patch.monthlyLimitCny = roundCny(obj.monthlyLimitCny);
  }

  if ('monthlyRequestLimit' in obj && obj.monthlyRequestLimit !== undefined) {
    if (obj.monthlyRequestLimit === null) {
      patch.monthlyRequestLimit = null;
    } else if (
      typeof obj.monthlyRequestLimit !== 'number' ||
      !Number.isFinite(obj.monthlyRequestLimit) ||
      !Number.isInteger(obj.monthlyRequestLimit) ||
      obj.monthlyRequestLimit < 1 ||
      obj.monthlyRequestLimit > MAX_MONTHLY_REQUEST_LIMIT
    ) {
      throw new Error(`月度请求次数上限必须为 null 或 1 到 ${MAX_MONTHLY_REQUEST_LIMIT} 之间的整数。`);
    } else {
      patch.monthlyRequestLimit = obj.monthlyRequestLimit;
    }
  }

  if ('warnThresholdRatio' in obj && obj.warnThresholdRatio !== undefined) {
    if (
      typeof obj.warnThresholdRatio !== 'number' ||
      !Number.isFinite(obj.warnThresholdRatio) ||
      obj.warnThresholdRatio <= 0 ||
      obj.warnThresholdRatio > 1
    ) {
      throw new Error('告警阈值比例必须为 (0, 1] 之间的有效数字。');
    }
    patch.warnThresholdRatio = obj.warnThresholdRatio;
  }

  if (Object.keys(patch).length === 0) {
    throw new Error('预算设置不能为空，请至少提供一项要修改的配置。');
  }
  return patch;
}

function evaluateState(state: BudgetGuardState): {
  limitReached: boolean;
  limitReason: string | null;
  warningActive: boolean;
  warningMessage: string | null;
} {
  if (!state.enabled) {
    return { limitReached: false, limitReason: null, warningActive: false, warningMessage: null };
  }
  const cnyReached = state.spentEstimateCny >= state.monthlyLimitCny;
  const reqReached = state.monthlyRequestLimit !== null && state.requestCount >= state.monthlyRequestLimit;
  if (cnyReached || reqReached) {
    const reasons: string[] = [];
    if (cnyReached) {
      reasons.push(`本月本地估算消耗已达 ¥${state.spentEstimateCny.toFixed(2)}（上限 ¥${state.monthlyLimitCny.toFixed(2)}）`);
    }
    if (reqReached && state.monthlyRequestLimit !== null) {
      reasons.push(`本月请求次数已达 ${state.requestCount} 次（上限 ${state.monthlyRequestLimit} 次）`);
    }
    return {
      limitReached: true,
      limitReason: `已触发本地月度预算熔断：${reasons.join('；')}，已停止继续发出新的云端 AI 请求。`,
      warningActive: true,
      warningMessage: `已触达本月预算上限（${reasons.join('；')}）。`,
    };
  }

  const cnyRatio = state.monthlyLimitCny > 0 ? state.spentEstimateCny / state.monthlyLimitCny : 0;
  const reqRatio =
    state.monthlyRequestLimit !== null && state.monthlyRequestLimit > 0
      ? state.requestCount / state.monthlyRequestLimit
      : 0;
  const maxRatio = Math.max(cnyRatio, reqRatio);
  if (maxRatio >= state.warnThresholdRatio) {
    const pct = Math.min(99, Math.round(maxRatio * 100));
    return {
      limitReached: false,
      limitReason: null,
      warningActive: true,
      warningMessage: `本月本地预算已使用约 ${pct}%（估算 ¥${state.spentEstimateCny.toFixed(2)} / ¥${state.monthlyLimitCny.toFixed(2)}，已请求 ${state.requestCount} 次）。`,
    };
  }
  return { limitReached: false, limitReason: null, warningActive: false, warningMessage: null };
}

function toStatus(state: BudgetGuardState): BudgetGuardStatus {
  const ev = evaluateState(state);
  return {
    ...state,
    disclosure: BUDGET_HONESTY_DISCLOSURE,
    limitReached: ev.limitReached,
    warningActive: ev.warningActive,
    warningMessage: ev.warningMessage,
  };
}

/**
 * 本地月度预算熔断阀（AISS-N1A）：
 * - 统一经 AppStore（RecordStore CAS + 原子写 + 租约锁）落盘于 userData 目录，绝不写入项目仓库；
 * - 默认 enabled: false，不影响既有测试与未开启预算的用户；
 * - 跨月（YYYY-MM 变更）自动归零当月统计。
 */
export class BudgetGuard implements BudgetGuardHook {
  private readonly app: AppStore;
  private gate: Promise<void> = Promise.resolve();
  private inFlightRequests = 0;
  /** 记账落盘失败时的同月 fail-closed 内存缓冲，防止持久化异常导致计数丢失或绕过熔断。 */
  private unpersisted: { monthKey: string; requests: number; costCny: number } = {
    monthKey: '',
    requests: 0,
    costCny: 0,
  };

  constructor(dataDir: string, storeOpts: AppStoreOptions = {}) {
    this.app = new AppStore(dataDir, storeOpts);
  }

  private withGate<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.gate.then(fn, fn);
    this.gate = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private syncUnpersistedMonth(currentMonth: string): void {
    if (this.unpersisted.monthKey !== currentMonth) {
      this.unpersisted = { monthKey: currentMonth, requests: 0, costCny: 0 };
    }
  }

  private applyUnpersisted(state: BudgetGuardState): BudgetGuardState {
    this.syncUnpersistedMonth(state.monthKey);
    if (this.unpersisted.requests === 0 && this.unpersisted.costCny === 0) return state;
    return {
      ...state,
      requestCount: state.requestCount + this.unpersisted.requests,
      spentEstimateCny: roundCny(state.spentEstimateCny + this.unpersisted.costCny),
    };
  }

  async getStatus(now: Date = new Date()): Promise<BudgetGuardStatus> {
    const raw = await this.app.read(BUDGET_RECORD_ID);
    const { state } = sanitizeStoredState(raw, now);
    return toStatus(this.applyUnpersisted(state));
  }

  async updateConfig(rawPatch: unknown, now: Date = new Date()): Promise<BudgetGuardStatus> {
    const patch = validateBudgetGuardPatch(rawPatch);
    return this.withGate(async () => {
      const saved = await this.app.update(
        BUDGET_RECORD_ID,
        defaultState(now) as unknown as Record<string, unknown>,
        (cur) => {
          const { state } = sanitizeStoredState(cur, now);
          const next: BudgetGuardState = {
            ...state,
            ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
            ...(patch.monthlyLimitCny !== undefined ? { monthlyLimitCny: patch.monthlyLimitCny } : {}),
            ...(patch.monthlyRequestLimit !== undefined ? { monthlyRequestLimit: patch.monthlyRequestLimit } : {}),
            ...(patch.warnThresholdRatio !== undefined ? { warnThresholdRatio: patch.warnThresholdRatio } : {}),
            updatedAt: now.toISOString(),
          };
          return next as unknown as Record<string, unknown>;
        },
        'budget-guard-update',
      );
      return toStatus(this.applyUnpersisted(sanitizeStoredState(saved, now).state));
    });
  }

  async checkBeforeRequest(now: Date = new Date()): Promise<BudgetCheckResult> {
    return this.withGate(async () => {
      const raw = await this.app.read(BUDGET_RECORD_ID);
      let { state, rolledOver } = sanitizeStoredState(raw, now);
      if (rolledOver) {
        const saved = await this.app.update(
          BUDGET_RECORD_ID,
          defaultState(now) as unknown as Record<string, unknown>,
          (cur) => {
            const sanitized = sanitizeStoredState(cur, now).state;
            return { ...sanitized, updatedAt: now.toISOString() } as unknown as Record<string, unknown>;
          },
          'budget-guard-month-rollover',
        );
        state = sanitizeStoredState(saved, now).state;
      }
      const merged = this.applyUnpersisted(state);
      const reserve = () => {
        this.inFlightRequests += 1;
        let released = false;
        return () => {
          if (released) return;
          released = true;
          this.inFlightRequests = Math.max(0, this.inFlightRequests - 1);
        };
      };
      if (!merged.enabled) {
        return { allowed: true, release: reserve() };
      }
      const effectiveState: BudgetGuardState = {
        ...merged,
        requestCount: merged.requestCount + this.inFlightRequests,
      };
      const ev = evaluateState(effectiveState);
      if (ev.limitReached) {
        return {
          allowed: false,
          reason: ev.limitReason ?? '已触发本地月度预算熔断，已停止继续发出云端 AI 请求。',
          disclosure: BUDGET_HONESTY_DISCLOSURE,
        };
      }
      const release = reserve();
      if (ev.warningActive && ev.warningMessage) {
        return { allowed: true, warning: ev.warningMessage, release };
      }
      return { allowed: true, release };
    });
  }

  async recordUsage(usage: BudgetUsageRecord, now: Date = new Date()): Promise<BudgetGuardStatus> {
    const addCost = usage.estimatedCostCny ?? 0;
    const addRequests = usage.requests ?? 1;
    if (typeof addCost !== 'number' || !Number.isFinite(addCost) || addCost < 0) {
      throw new Error('消耗估算金额必须为非负有限数字。');
    }
    if (typeof addRequests !== 'number' || !Number.isInteger(addRequests) || addRequests < 0) {
      throw new Error('请求计数增量必须为非负整数。');
    }
    return this.withGate(async () => {
      const currentMonth = monthKeyOf(now);
      this.syncUnpersistedMonth(currentMonth);
      const totalAddCost = roundCny(addCost + this.unpersisted.costCny);
      const totalAddRequests = addRequests + this.unpersisted.requests;
      try {
        const saved = await this.app.update(
          BUDGET_RECORD_ID,
          defaultState(now) as unknown as Record<string, unknown>,
          (cur) => {
            const { state } = sanitizeStoredState(cur, now);
            const next: BudgetGuardState = {
              ...state,
              spentEstimateCny: roundCny(state.spentEstimateCny + totalAddCost),
              requestCount: state.requestCount + totalAddRequests,
              updatedAt: now.toISOString(),
            };
            return next as unknown as Record<string, unknown>;
          },
          'budget-guard-record-usage',
        );
        this.unpersisted = { monthKey: currentMonth, requests: 0, costCny: 0 };
        return toStatus(sanitizeStoredState(saved, now).state);
      } catch (err) {
        this.unpersisted = {
          monthKey: currentMonth,
          requests: totalAddRequests,
          costCny: totalAddCost,
        };
        throw err;
      }
    });
  }
}
