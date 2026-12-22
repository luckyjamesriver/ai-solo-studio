import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { BudgetGuardPatch, BudgetGuardStatus } from './api.js';

const MIN_MONTHLY_LIMIT_CNY = 0.01;
const MAX_MONTHLY_LIMIT_CNY = 100_000;
const MAX_MONTHLY_REQUEST_LIMIT = 1_000_000;

const FALLBACK_BUDGET_DISCLOSURE =
  '该限额仅为 Studio 本地客户端的请求拦截保护阀；达到阈值后 Studio 会停止继续发出新的 API 调用，但无法控制或代表第三方 AI 平台官方最终账单（如平台重试、计费延迟或同一 Key 在其他工具中的消耗）。';

export type BudgetValidationResult =
  | { ok: true; patch: BudgetGuardPatch }
  | { ok: false; field: 'cny' | 'requests'; message: string };

/** 前端预算输入校验：保留用户输入不被清空，拒绝 NaN、0、负数、小数请求数与越界值。 */
export function validateBudgetDraft(
  enabled: boolean,
  limitCnyRaw: string,
  limitRequestsRaw: string,
): BudgetValidationResult {
  const trimmedCny = limitCnyRaw.trim();
  if (!trimmedCny) {
    return {
      ok: false,
      field: 'cny',
      message: '请填写月度金额上限（最小 0.01 元，最大 100000 元）。',
    };
  }
  const cny = Number(trimmedCny);
  if (!Number.isFinite(cny) || cny < MIN_MONTHLY_LIMIT_CNY || cny > MAX_MONTHLY_LIMIT_CNY) {
    return {
      ok: false,
      field: 'cny',
      message: `月度金额上限请填写 ${MIN_MONTHLY_LIMIT_CNY} 到 ${MAX_MONTHLY_LIMIT_CNY} 之间的有效数字（单位：元）。`,
    };
  }

  const trimmedReq = limitRequestsRaw.trim();
  let monthlyRequestLimit: number | null = null;
  if (trimmedReq !== '') {
    if (!/^[1-9]\d*$/.test(trimmedReq)) {
      return {
        ok: false,
        field: 'requests',
        message: `月度请求次数上限请留空（不限次数），或填写 1 到 ${MAX_MONTHLY_REQUEST_LIMIT} 之间的正整数。`,
      };
    }
    const reqNum = Number(trimmedReq);
    if (!Number.isSafeInteger(reqNum) || reqNum < 1 || reqNum > MAX_MONTHLY_REQUEST_LIMIT) {
      return {
        ok: false,
        field: 'requests',
        message: `月度请求次数上限请留空（不限次数），或填写 1 到 ${MAX_MONTHLY_REQUEST_LIMIT} 之间的正整数。`,
      };
    }
    monthlyRequestLimit = reqNum;
  }

  return {
    ok: true,
    patch: {
      enabled,
      monthlyLimitCny: Math.round(cny * 10_000) / 10_000,
      monthlyRequestLimit,
    },
  };
}

export interface SubmitBudgetGuardContext {
  budget: BudgetGuardStatus | null;
  onSave: ((patch: BudgetGuardPatch) => Promise<BudgetGuardStatus>) | undefined;
  saving: boolean;
  savingRef: { current: boolean };
  dirtyRef: { current: boolean };
  enabledDraft: boolean;
  limitCnyDraft: string;
  limitRequestsDraft: string;
  setSaving: (v: boolean) => void;
  setErrorField: (v: 'cny' | 'requests' | null) => void;
  setErrorMsg: (v: string | null) => void;
  setSavedMsg: (v: string | null) => void;
  setEnabledDraft: (v: boolean) => void;
  setLimitCnyDraft: (v: string) => void;
  setLimitRequestsDraft: (v: string) => void;
  focusInvalidField?: (field: 'cny' | 'requests') => void;
}

export async function submitBudgetGuardForm(ctx: SubmitBudgetGuardContext): Promise<void> {
  if (!ctx.onSave || !ctx.budget || ctx.saving || ctx.savingRef.current) return;
  ctx.setErrorMsg(null);
  ctx.setErrorField(null);
  ctx.setSavedMsg(null);

  const validated = validateBudgetDraft(ctx.enabledDraft, ctx.limitCnyDraft, ctx.limitRequestsDraft);
  if (!validated.ok) {
    ctx.setErrorField(validated.field);
    ctx.setErrorMsg(validated.message);
    ctx.focusInvalidField?.(validated.field);
    return;
  }

  ctx.savingRef.current = true;
  ctx.setSaving(true);
  try {
    const updated = await ctx.onSave(validated.patch);
    ctx.dirtyRef.current = false;
    ctx.setEnabledDraft(updated.enabled);
    ctx.setLimitCnyDraft(String(updated.monthlyLimitCny));
    ctx.setLimitRequestsDraft(updated.monthlyRequestLimit != null ? String(updated.monthlyRequestLimit) : '');
    ctx.setSavedMsg(
      updated.enabled
        ? `本地月度预算保护已开启并保存（月限 ¥${updated.monthlyLimitCny.toFixed(2)}${updated.monthlyRequestLimit != null ? ` / ${updated.monthlyRequestLimit} 次` : ''}）。`
        : '本地月度预算设置已保存（当前未启用自动拦截）。',
    );
  } catch (err) {
    ctx.setErrorMsg(err instanceof Error ? err.message : '保存预算设置失败，请稍后重试。');
  } finally {
    ctx.savingRef.current = false;
    ctx.setSaving(false);
  }
}

export interface BudgetGuardCardProps {
  budget: BudgetGuardStatus | null;
  onSave?: (patch: BudgetGuardPatch) => Promise<BudgetGuardStatus>;
  compact?: boolean;
  className?: string;
}

/**
 * 可复用本地月度预算保护卡片（AISS-N1B 模块 A）。
 * 同时挂载于新手引导页（NoviceSetupPage）与设置页（SettingsPage → AI 与角色）。
 */
export function BudgetGuardCard({ budget, onSave, compact = false, className = '' }: BudgetGuardCardProps) {
  const uid = useId();
  const headingId = `${uid}-budget-h`;
  const toggleId = `${uid}-budget-enabled`;
  const cnyId = `${uid}-budget-cny`;
  const reqId = `${uid}-budget-req`;
  const cnyInputRef = useRef<HTMLInputElement | null>(null);
  const reqInputRef = useRef<HTMLInputElement | null>(null);

  const [enabledDraft, setEnabledDraft] = useState<boolean>(budget?.enabled ?? false);
  const [limitCnyDraft, setLimitCnyDraft] = useState<string>(budget ? String(budget.monthlyLimitCny) : '30');
  const [limitRequestsDraft, setLimitRequestsDraft] = useState<string>(
    budget?.monthlyRequestLimit != null ? String(budget.monthlyRequestLimit) : '',
  );
  const [saving, setSaving] = useState(false);
  const [errorField, setErrorField] = useState<'cny' | 'requests' | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const controlsDisabled = saving || !onSave || !budget;

  useEffect(() => {
    if (!budget || dirtyRef.current) return;
    setEnabledDraft(budget.enabled);
    setLimitCnyDraft(String(budget.monthlyLimitCny));
    setLimitRequestsDraft(budget.monthlyRequestLimit != null ? String(budget.monthlyRequestLimit) : '');
  }, [budget?.enabled, budget?.monthlyLimitCny, budget?.monthlyRequestLimit, budget?.updatedAt]);

  const statusTag = !budget
    ? { cls: 'tag', label: '读取中…' }
    : !budget.enabled
      ? { cls: 'tag', label: '未启用' }
      : budget.limitReached
        ? { cls: 'tag warn', label: '已熔断' }
        : budget.warningActive
          ? { cls: 'tag warn', label: '接近上限' }
          : { cls: 'tag ok', label: '保护中' };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!onSave || !budget || saving || savingRef.current) return;
    await submitBudgetGuardForm({
      budget,
      onSave,
      saving,
      savingRef,
      dirtyRef,
      enabledDraft,
      limitCnyDraft,
      limitRequestsDraft,
      setSaving,
      setErrorField,
      setErrorMsg,
      setSavedMsg,
      setEnabledDraft,
      setLimitCnyDraft,
      setLimitRequestsDraft,
      focusInvalidField: (field) => {
        if (field === 'cny') cnyInputRef.current?.focus();
        else reqInputRef.current?.focus();
      },
    });
  };

  const sectionClass = ['box', compact ? 'budget-card-compact' : '', className].filter(Boolean).join(' ');
  const disclosureText = budget?.disclosure || FALLBACK_BUDGET_DISCLOSURE;

  return (
    <section className={sectionClass} data-testid="budget-guard-card" aria-labelledby={headingId}>
      <div className="row sb">
        <div>
          <h2 id={headingId}>本地月度预算保护</h2>
          <p className="muted">设置本机每月的 AI 消耗上限，避免不小心超出预期费用。</p>
        </div>
        <span className={statusTag.cls} data-testid="budget-status-tag">
          {statusTag.label}
        </span>
      </div>

      <div className="budget-stats" data-testid="budget-usage-summary">
        <div className="budget-stat-item">
          <span className="muted">当月账期</span>
          <strong>{budget?.monthKey ?? '—'}</strong>
        </div>
        <div className="budget-stat-item">
          <span className="muted">本月本地估算消耗</span>
          <strong>
            ¥{(budget?.spentEstimateCny ?? 0).toFixed(2)}
            {budget ? ` / ¥${budget.monthlyLimitCny.toFixed(2)}` : ''}
          </strong>
        </div>
        <div className="budget-stat-item">
          <span className="muted">本月已发出请求</span>
          <strong>
            {budget?.requestCount ?? 0} 次
            {budget?.monthlyRequestLimit != null ? ` / ${budget.monthlyRequestLimit} 次` : ''}
          </strong>
        </div>
      </div>

      {budget && (budget.limitReached || budget.warningActive) && budget.warningMessage && (
        <p
          role={budget.limitReached ? 'alert' : 'status'}
          className={budget.limitReached ? 'notice error' : 'notice'}
          data-testid="budget-warning-banner"
        >
          {budget.warningMessage}
        </p>
      )}

      <form onSubmit={handleSubmit} noValidate aria-labelledby={headingId} className="budget-form">
        <label className="check budget-toggle-row" htmlFor={toggleId}>
          <input
            id={toggleId}
            name="budgetEnabled"
            type="checkbox"
            data-testid="budget-enabled-toggle"
            checked={enabledDraft}
            disabled={controlsDisabled}
            onChange={(e) => {
              if (!budget || !onSave || saving || savingRef.current) return;
              dirtyRef.current = true;
              setEnabledDraft(e.target.checked);
              setErrorMsg(null);
              setErrorField(null);
              setSavedMsg(null);
            }}
          />
          <span>启用本地月度预算保护（达到上限后停止发出新的云端 AI 请求）</span>
        </label>

        <div className="budget-fields">
          <div>
            <label htmlFor={cnyId}>
              <strong>月度金额上限（元）</strong> <span className="muted">· 最小 0.01</span>
            </label>
            <input
              ref={cnyInputRef}
              id={cnyId}
              name="monthlyLimitCny"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              data-testid="budget-limit-cny"
              aria-invalid={errorField === 'cny' ? 'true' : undefined}
              value={limitCnyDraft}
              disabled={controlsDisabled}
              placeholder="例如 30"
              onChange={(e) => {
                if (!budget || !onSave || saving || savingRef.current) return;
                dirtyRef.current = true;
                setLimitCnyDraft(e.target.value);
                if (errorField === 'cny') setErrorField(null);
                if (errorMsg) setErrorMsg(null);
                if (savedMsg) setSavedMsg(null);
              }}
            />
          </div>

          <div>
            <label htmlFor={reqId}>
              <strong>月度请求次数上限（可选）</strong> <span className="muted">· 留空不限，或填正整数</span>
            </label>
            <input
              ref={reqInputRef}
              id={reqId}
              name="monthlyRequestLimit"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              spellCheck={false}
              data-testid="budget-limit-requests"
              aria-invalid={errorField === 'requests' ? 'true' : undefined}
              value={limitRequestsDraft}
              disabled={controlsDisabled}
              placeholder="留空不限，例如 500"
              onChange={(e) => {
                if (!budget || !onSave || saving || savingRef.current) return;
                dirtyRef.current = true;
                setLimitRequestsDraft(e.target.value);
                if (errorField === 'requests') setErrorField(null);
                if (errorMsg) setErrorMsg(null);
                if (savedMsg) setSavedMsg(null);
              }}
            />
          </div>
        </div>

        <div className="row budget-actions">
          <button
            type="submit"
            className="secondary"
            disabled={controlsDisabled}
            data-testid="budget-save-button"
          >
            {saving ? '保存中…' : '保存预算设置'}
          </button>
        </div>

        {errorMsg && (
          <p role="alert" className="error" data-testid="budget-save-error">
            {errorMsg}
          </p>
        )}
        {savedMsg && (
          <p role="status" className="muted" data-testid="budget-save-notice">
            {savedMsg}
          </p>
        )}
      </form>

      <p className="limits budget-disclosure" data-testid="budget-honesty-disclosure">
        {disclosureText}
      </p>
    </section>
  );
}
