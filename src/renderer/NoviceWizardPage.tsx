import { useCallback, useEffect, useRef, useState } from 'react';
import {
  studio,
  type AssetReadiness,
  type ColorTone,
  type CustomDomainPlan,
  type DeviceType,
  type FreezeRequirementResult,
  type NoviceTemplate,
  type OpenProjectSummary,
  type RequirementDraft,
  type RequirementDraftPatch,
  type RequirementDraftView,
  type SiteType,
} from './api.js';
import { BusinessPlanCard } from './BusinessPlanCard.js';
import { TemplateGallery } from './TemplateGallery.js';

export type WizardStepNumber = 1 | 2 | 3 | 4 | 5 | 6;

export interface WizardStepMeta {
  step: WizardStepNumber;
  title: string;
  subtitle: string;
}

export const WIZARD_STEPS: readonly WizardStepMeta[] = [
  { step: 1, title: '初衷与定位', subtitle: '站点名称、类型、一句话定位与目标访客' },
  { step: 2, title: '角色与流程', subtitle: '访客设备、核心路径与留言表单设置' },
  { step: 3, title: '页面与边界', subtitle: '页面清单、必做功能、排除项与验收清单' },
  { step: 4, title: '视觉与模板', subtitle: '视觉基调、素材状态与合规开源模板挑选' },
  { step: 5, title: '上线偏好', subtitle: 'Cloudflare Pages、静态保底与域名备案说明' },
  { step: 6, title: '方案汇总与冻结', subtitle: '审阅业务方案卡、清零阻断项并冻结规格' },
];

export interface NoviceWizardPageProps {
  projectId: string | null;
  projects: OpenProjectSummary[];
  initialStep?: WizardStepNumber;
  initialView?: RequirementDraftView | null;
  initialTemplates?: readonly NoviceTemplate[];
  onSelectProject: (projectId: string) => void;
  onChooseProject: () => void;
  onOpenProjectBoard?: (projectId: string) => void;
  onOpenDemoStudio?: (projectId: string) => void;
  onBackToSetup?: () => void;
}

export function parseMultilineList(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function formatMultilineList(items: readonly string[]): string {
  return items.join('\n');
}

export interface GuardedWizardSaveContext {
  projectId: string | null;
  hasLoadedDraft: boolean;
  savingRef: { current: boolean };
  freezingRef: { current: boolean };
  seqRef: { current: number };
  mountedRef: { current: boolean };
  patch: RequirementDraftPatch;
  invokeSave: (projectId: string, patch: RequirementDraftPatch) => Promise<RequirementDraftView>;
  setSaving: (v: boolean) => void;
  setError: (v: string | null) => void;
  setNotice: (v: string | null) => void;
  onSuccess: (view: RequirementDraftView) => void;
}

/**
 * 同步防重入与序列号防乱序的草稿保存执行器（供组件与单测共用）。
 */
export async function runGuardedWizardSave(ctx: GuardedWizardSaveContext): Promise<RequirementDraftView | null> {
  if (!ctx.projectId || !ctx.hasLoadedDraft || ctx.savingRef.current || ctx.freezingRef.current) {
    return null;
  }
  ctx.savingRef.current = true;
  const seq = ++ctx.seqRef.current;
  ctx.setSaving(true);
  ctx.setError(null);
  ctx.setNotice(null);
  try {
    const updated = await ctx.invokeSave(ctx.projectId, ctx.patch);
    if (!ctx.mountedRef.current || ctx.seqRef.current !== seq) return null;
    ctx.onSuccess(updated);
    return updated;
  } catch (err) {
    if (ctx.mountedRef.current && ctx.seqRef.current === seq) {
      ctx.setError(err instanceof Error ? err.message : String(err));
    }
    return null;
  } finally {
    ctx.savingRef.current = false;
    if (ctx.mountedRef.current && ctx.seqRef.current === seq) {
      ctx.setSaving(false);
    }
  }
}

export interface GuardedWizardFreezeContext {
  projectId: string | null;
  hasLoadedDraft: boolean;
  canFreeze: boolean;
  savingRef: { current: boolean };
  freezingRef: { current: boolean };
  seqRef: { current: number };
  mountedRef: { current: boolean };
  invokeFreeze: (projectId: string) => Promise<FreezeRequirementResult>;
  setFreezing: (v: boolean) => void;
  setError: (v: string | null) => void;
  setNotice: (v: string | null) => void;
  onSuccess: (res: FreezeRequirementResult) => void;
}

/**
 * 同步防连点与序列号防乱序的冻结执行器（供组件与单测共用）。
 */
export async function runGuardedWizardFreeze(
  ctx: GuardedWizardFreezeContext,
): Promise<FreezeRequirementResult | null> {
  if (!ctx.projectId || !ctx.hasLoadedDraft || !ctx.canFreeze || ctx.savingRef.current || ctx.freezingRef.current) {
    return null;
  }
  ctx.freezingRef.current = true;
  const seq = ++ctx.seqRef.current;
  ctx.setFreezing(true);
  ctx.setError(null);
  ctx.setNotice(null);
  try {
    const res = await ctx.invokeFreeze(ctx.projectId);
    if (!ctx.mountedRef.current || ctx.seqRef.current !== seq) return null;
    ctx.onSuccess(res);
    return res;
  } catch (err) {
    if (ctx.mountedRef.current && ctx.seqRef.current === seq) {
      ctx.setError(err instanceof Error ? err.message : String(err));
    }
    return null;
  } finally {
    ctx.freezingRef.current = false;
    if (ctx.mountedRef.current && ctx.seqRef.current === seq) {
      ctx.setFreezing(false);
    }
  }
}

function clampStep(n: number): WizardStepNumber {
  if (n <= 1) return 1;
  if (n >= 6) return 6;
  return n as WizardStepNumber;
}

/**
 * 六步交互式建站需求向导（AISS-N2B 模块 3）：
 * 面向非技术新手收集并冻结网站需求，不出现底层技术术语，不提供手填路径输入框。
 */
export function NoviceWizardPage({
  projectId,
  projects,
  initialStep,
  initialView = null,
  initialTemplates,
  onSelectProject,
  onChooseProject,
  onOpenProjectBoard,
  onOpenDemoStudio,
  onBackToSetup,
}: NoviceWizardPageProps) {
  const effectiveProjectId = projectId ?? projects[0]?.id ?? null;

  const [templates, setTemplates] = useState<NoviceTemplate[]>(
    initialTemplates ? [...initialTemplates] : [],
  );
  const [view, setView] = useState<RequirementDraftView | null>(initialView);
  const [frozenResult, setFrozenResult] = useState<FreezeRequirementResult | null>(null);
  const [step, setStep] = useState<WizardStepNumber>(
    initialStep ?? (initialView ? clampStep(initialView.draft.currentStep) : 1),
  );
  const [loading, setLoading] = useState(Boolean(effectiveProjectId && !initialView));
  const [saving, setSaving] = useState(false);
  const [freezing, setFreezing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Step 1 本地表单态
  const [siteName, setSiteName] = useState('');
  const [oneLinePositioning, setOneLinePositioning] = useState('');
  const [siteType, setSiteType] = useState<SiteType>('showcase');
  const [coreGoalsText, setCoreGoalsText] = useState('');
  const [targetVisitors, setTargetVisitors] = useState('');
  const [successCriteria, setSuccessCriteria] = useState('');

  // Step 2 本地表单态
  const [visitorRolesText, setVisitorRolesText] = useState('');
  const [primaryDevices, setPrimaryDevices] = useState<DeviceType[]>(['mobile', 'desktop']);
  const [coreUserJourney, setCoreUserJourney] = useState('');
  const [contactFormEnabled, setContactFormEnabled] = useState(false);
  const [contactFormDelivery, setContactFormDelivery] = useState('');
  const [involvesTransactionsOrAdmin, setInvolvesTransactionsOrAdmin] = useState(false);
  const [transactionOrAdminNote, setTransactionOrAdminNote] = useState('');

  // Step 3 本地表单态
  const [pagesText, setPagesText] = useState('');
  const [mustHaveText, setMustHaveText] = useState('');
  const [niceToHaveText, setNiceToHaveText] = useState('');
  const [outOfScopeText, setOutOfScopeText] = useState('');
  const [acceptanceChecklistText, setAcceptanceChecklistText] = useState('');

  // Step 4 本地表单态
  const [visualStyle, setVisualStyle] = useState('');
  const [colorTone, setColorTone] = useState<ColorTone>('light');
  const [copyAssetsStatus, setCopyAssetsStatus] = useState<AssetReadiness>('partial');
  const [imageAssetsStatus, setImageAssetsStatus] = useState<AssetReadiness>('partial');
  const [brandNotes, setBrandNotes] = useState('');

  // Step 5 本地表单态
  const [staticZipFallback, setStaticZipFallback] = useState(true);
  const [customDomainPlan, setCustomDomainPlan] = useState<CustomDomainPlan>('buy_later');
  const [customDomainName, setCustomDomainName] = useState('');
  const [mainlandChinaAccessConcern, setMainlandChinaAccessConcern] = useState(false);
  const [budgetPreference, setBudgetPreference] = useState('');
  const [maintenancePreference, setMaintenancePreference] = useState('');
  const [privacyAndDataNote, setPrivacyAndDataNote] = useState('');

  const mountedRef = useRef(true);
  const initialStepRef = useRef<WizardStepNumber | undefined>(initialStep);
  initialStepRef.current = initialStep;
  const draftSeqRef = useRef(0);
  const templatesSeqRef = useRef(0);
  const savingRef = useRef(false);
  const freezingRef = useRef(false);

  const syncFormFromDraft = useCallback((d: RequirementDraft) => {
    setSiteName(d.step1.siteName);
    setOneLinePositioning(d.step1.oneLinePositioning);
    setSiteType(d.step1.siteType);
    setCoreGoalsText(formatMultilineList(d.step1.coreGoals));
    setTargetVisitors(d.step1.targetVisitors);
    setSuccessCriteria(d.step1.successCriteria);

    setVisitorRolesText(formatMultilineList(d.step2.visitorRoles));
    setPrimaryDevices([...d.step2.primaryDevices]);
    setCoreUserJourney(d.step2.coreUserJourney);
    setContactFormEnabled(d.step2.contactFormEnabled);
    setContactFormDelivery(d.step2.contactFormDelivery);
    setInvolvesTransactionsOrAdmin(d.step2.involvesTransactionsOrAdmin);
    setTransactionOrAdminNote(d.step2.transactionOrAdminNote);

    setPagesText(formatMultilineList(d.step3.pages));
    setMustHaveText(formatMultilineList(d.step3.mustHaveFeatures));
    setNiceToHaveText(formatMultilineList(d.step3.niceToHaveFeatures));
    setOutOfScopeText(formatMultilineList(d.step3.outOfScope));
    setAcceptanceChecklistText(formatMultilineList(d.step3.acceptanceChecklist));

    setVisualStyle(d.step4.visualStyle);
    setColorTone(d.step4.colorTone);
    setCopyAssetsStatus(d.step4.copyAssetsStatus);
    setImageAssetsStatus(d.step4.imageAssetsStatus);
    setBrandNotes(d.step4.brandNotes);

    setStaticZipFallback(d.step5.staticZipFallback);
    setCustomDomainPlan(d.step5.customDomainPlan);
    setCustomDomainName(d.step5.customDomainName);
    setMainlandChinaAccessConcern(d.step5.mainlandChinaAccessConcern);
    setBudgetPreference(d.step5.budgetPreference);
    setMaintenancePreference(d.step5.maintenancePreference);
    setPrivacyAndDataNote(d.step5.privacyAndDataNote);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    if (initialView) {
      syncFormFromDraft(initialView.draft);
    }
    return () => {
      mountedRef.current = false;
    };
  }, [initialView, syncFormFromDraft]);

  useEffect(() => {
    if (initialTemplates) return;
    if (typeof window === 'undefined' || !window.studio || typeof studio().listNoviceTemplates !== 'function') return;
    const seq = ++templatesSeqRef.current;
    studio()
      .listNoviceTemplates()
      .then((list) => {
        if (!mountedRef.current || templatesSeqRef.current !== seq) return;
        setTemplates(list);
      })
      .catch((e: Error) => {
        if (mountedRef.current && templatesSeqRef.current === seq) setError(e.message);
      });
  }, [initialTemplates]);

  useEffect(() => {
    if (initialStep !== undefined) {
      setStep(initialStep);
    }
  }, [initialStep]);

  useEffect(() => {
    if (initialView) return;
    if (!effectiveProjectId) {
      draftSeqRef.current += 1;
      setView(null);
      setFrozenResult(null);
      setLoading(false);
      setError(null);
      setNotice(null);
      return;
    }
    if (typeof window === 'undefined' || !window.studio || typeof studio().getRequirementDraft !== 'function') return;
    const seq = ++draftSeqRef.current;
    setLoading(true);
    setView(null);
    setFrozenResult(null);
    setError(null);
    setNotice(null);
    studio()
      .getRequirementDraft(effectiveProjectId)
      .then((loaded) => {
        if (!mountedRef.current || draftSeqRef.current !== seq) return;
        setView(loaded);
        setStep(initialStepRef.current ?? clampStep(loaded.draft.currentStep));
        syncFormFromDraft(loaded.draft);
      })
      .catch((e: Error) => {
        if (mountedRef.current && draftSeqRef.current === seq) setError(e.message);
      })
      .finally(() => {
        if (mountedRef.current && draftSeqRef.current === seq) setLoading(false);
      });
  }, [effectiveProjectId, initialView, syncFormFromDraft]);

  const draft = view?.draft ?? null;
  const isFrozen = draft?.step6.status === 'approved';
  const controlsDisabled = !draft || loading || saving || freezing;
  const inputsDisabled = controlsDisabled || isFrozen;

  const buildCurrentStepPatch = (targetStep: WizardStepNumber): RequirementDraftPatch => {
    if (step === 1) {
      return {
        currentStep: targetStep,
        step1: {
          siteName,
          oneLinePositioning,
          siteType,
          coreGoals: parseMultilineList(coreGoalsText),
          targetVisitors,
          successCriteria,
        },
      };
    }
    if (step === 2) {
      return {
        currentStep: targetStep,
        step2: {
          visitorRoles: parseMultilineList(visitorRolesText),
          primaryDevices,
          coreUserJourney,
          contactFormEnabled,
          contactFormDelivery,
          involvesTransactionsOrAdmin,
          transactionOrAdminNote,
        },
      };
    }
    if (step === 3) {
      return {
        currentStep: targetStep,
        step3: {
          pages: parseMultilineList(pagesText),
          mustHaveFeatures: parseMultilineList(mustHaveText),
          niceToHaveFeatures: parseMultilineList(niceToHaveText),
          outOfScope: parseMultilineList(outOfScopeText),
          acceptanceChecklist: parseMultilineList(acceptanceChecklistText),
        },
      };
    }
    if (step === 4) {
      return {
        currentStep: targetStep,
        step4: {
          visualStyle,
          colorTone,
          copyAssetsStatus,
          imageAssetsStatus,
          brandNotes,
        },
      };
    }
    if (step === 5) {
      return {
        currentStep: targetStep,
        step5: {
          deployPlatform: 'cloudflare_pages',
          staticZipFallback,
          customDomainPlan,
          customDomainName,
          mainlandChinaAccessConcern,
          budgetPreference,
          maintenancePreference,
          privacyAndDataNote,
        },
      };
    }
    return { currentStep: targetStep };
  };

  const persistPatch = async (patch: RequirementDraftPatch, okNotice?: string): Promise<RequirementDraftView | null> =>
    runGuardedWizardSave({
      projectId: effectiveProjectId,
      hasLoadedDraft: draft !== null,
      savingRef,
      freezingRef,
      seqRef: draftSeqRef,
      mountedRef,
      patch,
      invokeSave: (pid, p) => studio().saveRequirementDraft(pid, p),
      setSaving,
      setError,
      setNotice,
      onSuccess: (updated) => {
        setView(updated);
        syncFormFromDraft(updated.draft);
        if (updated.draft.step6.status === 'draft') {
          setFrozenResult(null);
        }
        if (okNotice) setNotice(okNotice);
      },
    });

  const handleNavigateStep = async (targetStep: WizardStepNumber) => {
    if (!draft || controlsDisabled) return;
    if (isFrozen) {
      setStep(targetStep);
      return;
    }
    const patch = buildCurrentStepPatch(targetStep);
    const saved = await persistPatch(patch);
    if (saved && mountedRef.current) {
      setStep(targetStep);
    }
  };

  const handleSaveCurrentStep = async () => {
    if (!draft || inputsDisabled) return;
    await persistPatch(buildCurrentStepPatch(step), '当前步骤已保存。');
  };

  const handleSelectTemplate = async (templateId: string) => {
    if (!draft || inputsDisabled) return;
    await persistPatch(
      {
        currentStep: 4,
        step4: {
          visualStyle,
          colorTone,
          templateId,
          copyAssetsStatus,
          imageAssetsStatus,
          brandNotes,
        },
      },
      '已选用该开源模板并保存。',
    );
  };

  const handleFreezeSpec = async () => {
    if (!view || !effectiveProjectId) return;
    await runGuardedWizardFreeze({
      projectId: effectiveProjectId,
      hasLoadedDraft: draft !== null,
      canFreeze: view.businessPlanCard.canFreeze,
      savingRef,
      freezingRef,
      seqRef: draftSeqRef,
      mountedRef,
      invokeFreeze: (pid) => studio().freezeRequirementSpec(pid),
      setFreezing,
      setError,
      setNotice,
      onSuccess: (res) => {
        setFrozenResult(res);
        setView((prev) => ({
          draft: res.draft,
          revision: res.revision,
          businessPlanCard: res.businessPlanCard,
          selectedTemplate: prev?.selectedTemplate ?? null,
        }));
        syncFormFromDraft(res.draft);
        setNotice(`需求规格已成功冻结为 ${res.frozenVersion}，并落盘至 ${res.specJsonRelativePath} 与 ${res.specMdRelativePath}。`);
      },
    });
  };

  const handleReopenForRevision = async (reason: string) => {
    if (!draft || controlsDisabled || !isFrozen) return;
    await persistPatch(
      {
        currentStep: 6,
        reopenForRevision: true,
        ...(reason ? { revisionReason: reason } : {}),
      },
      '已开启修订模式：原冻结版本保留不受影响，可修改内容后再次冻结生成新版本。',
    );
  };

  const toggleDevice = (dev: DeviceType) => {
    if (inputsDisabled) return;
    setPrimaryDevices((prev) =>
      prev.includes(dev) ? prev.filter((d) => d !== dev) : [...prev, dev],
    );
  };

  const currentProjectName =
    projects.find((p) => p.id === effectiveProjectId)?.name ?? effectiveProjectId ?? '';
  const activeStepMeta = WIZARD_STEPS[step - 1]!;

  return (
    <main className="main" data-testid="novice-wizard-page" aria-label="六步建站需求向导">
      <div className="row sb">
        <div>
          <h1>六步建站需求向导</h1>
          <p className="lede">用大白话明确网站目标、页面范围、合规模板与上线偏好，确认后自动冻结成标准需求规格。</p>
        </div>
        <div className="row">
          {projects.length > 1 && effectiveProjectId && (
            <select
              aria-label="切换当前建站项目"
              data-testid="wizard-project-select"
              value={effectiveProjectId}
              disabled={saving || freezing}
              onChange={(e) => onSelectProject(e.target.value)}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          {effectiveProjectId && onOpenProjectBoard && (
            <button
              type="button"
              className="secondary"
              data-testid="wizard-open-project-board"
              onClick={() => onOpenProjectBoard(effectiveProjectId)}
            >
              进入项目看板（{currentProjectName}）
            </button>
          )}
          {onBackToSetup && (
            <button
              type="button"
              className="secondary"
              data-testid="wizard-back-setup"
              onClick={onBackToSetup}
            >
              返回环境与 AI 准备
            </button>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="error" data-testid="wizard-error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="notice" data-testid="wizard-notice">
          {notice}
        </p>
      )}

      {!effectiveProjectId ? (
        <section className="box wizard-empty-card" data-testid="wizard-no-project">
          <h2>先选择一个项目文件夹，再开始记录建站需求</h2>
          <p className="muted">
            需求向导草稿和冻结后的规格文档（<code>docs/requirements/spec.v1.0.json</code> 与 <code>.md</code>）都会安全保存在你选定的项目文件夹中。
          </p>
          <div className="row" style={{ marginTop: '12px' }}>
            <button
              type="button"
              data-testid="wizard-choose-project"
              onClick={onChooseProject}
            >
              选择项目文件夹
            </button>
          </div>
        </section>
      ) : (
        <>
          <nav className="wizard-stepper" data-testid="wizard-stepper" aria-label="需求向导进度">
            {WIZARD_STEPS.map((item) => {
              const isCurrent = item.step === step;
              const isDone = item.step < step || isFrozen;
              return (
                <button
                  key={item.step}
                  type="button"
                  className={`wizard-step-btn${isCurrent ? ' cur' : isDone ? ' done' : ''}`}
                  data-testid={`wizard-step-${item.step}`}
                  aria-current={isCurrent ? 'step' : undefined}
                  disabled={controlsDisabled}
                  onClick={() => void handleNavigateStep(item.step)}
                >
                  <span className="wizard-step-num">第 {item.step} 步</span>
                  <span className="wizard-step-title">{item.title}</span>
                </button>
              );
            })}
          </nav>

          {loading || !view || !draft ? (
            <section className="box" data-testid="wizard-loading">
              <p className="muted">正在读取项目「{currentProjectName}」的需求草稿…</p>
            </section>
          ) : (
            <>
              {isFrozen && step !== 6 && (
                <section className="box novice-banner novice-banner-ready" data-testid="wizard-frozen-readonly-banner">
                  <div className="row sb">
                    <strong>
                      当前需求方案已冻结（{draft.step6.frozenVersion ?? 'v1.0'}），目前为只读查看状态。
                    </strong>
                    <button
                      type="button"
                      className="secondary"
                      data-testid="wizard-jump-step6"
                      onClick={() => setStep(6)}
                    >
                      前往第 6 步查看或开启修订
                    </button>
                  </div>
                </section>
              )}

              {step === 1 && (
                <section className="box stack-tight" data-testid="wizard-panel-1">
                  <h2>第 1 步：{activeStepMeta.title}</h2>
                  <p className="muted">{activeStepMeta.subtitle}</p>
                  <div className="wizard-form-grid">
                    <label>
                      <strong>站点名称（必填）</strong>
                      <input
                        type="text"
                        data-testid="step1-site-name"
                        disabled={inputsDisabled}
                        value={siteName}
                        placeholder="例如：光影瞬间摄影馆"
                        onChange={(e) => setSiteName(e.target.value)}
                      />
                    </label>
                    <label>
                      <strong>站点类型</strong>
                      <select
                        data-testid="step1-site-type"
                        disabled={inputsDisabled}
                        value={siteType}
                        onChange={(e) => setSiteType(e.target.value as SiteType)}
                      >
                        <option value="portfolio">作品集（摄影/设计/创作）</option>
                        <option value="studio">个人/创意工作室</option>
                        <option value="showcase">品牌与产品展示官网</option>
                        <option value="landing">新品与活动落地页</option>
                        <option value="blog">图文博客与专栏</option>
                      </select>
                    </label>
                  </div>
                  <label>
                    <strong>一句话定位（必填）</strong>
                    <input
                      type="text"
                      data-testid="step1-positioning"
                      disabled={inputsDisabled}
                      value={oneLinePositioning}
                      placeholder="例如：为城市人像客户提供极简作品展示与在线拍摄咨询"
                      onChange={(e) => setOneLinePositioning(e.target.value)}
                    />
                  </label>
                  <label>
                    <strong>核心目标（必填，每行一条）</strong>
                    <textarea
                      rows={3}
                      data-testid="step1-core-goals"
                      disabled={inputsDisabled}
                      value={coreGoalsText}
                      placeholder={'展示精选作品集\n收集潜在客户咨询留言'}
                      onChange={(e) => setCoreGoalsText(e.target.value)}
                    />
                  </label>
                  <label>
                    <strong>目标访客（必填）</strong>
                    <input
                      type="text"
                      data-testid="step1-target-visitors"
                      disabled={inputsDisabled}
                      value={targetVisitors}
                      placeholder="例如：有个人写真或商业拍摄需求的年轻职场人士"
                      onChange={(e) => setTargetVisitors(e.target.value)}
                    />
                  </label>
                  <label>
                    <strong>成功标准（选填）</strong>
                    <input
                      type="text"
                      data-testid="step1-success-criteria"
                      disabled={inputsDisabled}
                      value={successCriteria}
                      placeholder="例如：上线首月收到 10 条真实咨询留言"
                      onChange={(e) => setSuccessCriteria(e.target.value)}
                    />
                  </label>
                </section>
              )}

              {step === 2 && (
                <section className="box stack-tight" data-testid="wizard-panel-2">
                  <h2>第 2 步：{activeStepMeta.title}</h2>
                  <p className="muted">{activeStepMeta.subtitle}</p>
                  <label>
                    <strong>访客角色（必填，每行一个）</strong>
                    <textarea
                      rows={2}
                      data-testid="step2-visitor-roles"
                      disabled={inputsDisabled}
                      value={visitorRolesText}
                      placeholder={'潜在客户\n合作机构联系人'}
                      onChange={(e) => setVisitorRolesText(e.target.value)}
                    />
                  </label>
                  <div>
                    <strong>访客主要设备</strong>
                    <div className="row" style={{ marginTop: '6px' }}>
                      {(
                        [
                          { id: 'mobile', label: '手机端' },
                          { id: 'desktop', label: '电脑桌面端' },
                          { id: 'tablet', label: '平板端' },
                        ] as const
                      ).map((dev) => (
                        <label key={dev.id} className="check" style={{ marginTop: 0 }}>
                          <input
                            type="checkbox"
                            data-testid={`step2-device-${dev.id}`}
                            disabled={inputsDisabled}
                            checked={primaryDevices.includes(dev.id)}
                            onChange={() => toggleDevice(dev.id)}
                          />
                          <span>{dev.label}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                  <label>
                    <strong>最重要的一条访客行动路径（必填）</strong>
                    <textarea
                      rows={3}
                      data-testid="step2-core-journey"
                      disabled={inputsDisabled}
                      value={coreUserJourney}
                      placeholder="例如：进入首页浏览作品画廊 → 查看价格与简介 → 点击联系页填写留言并提交"
                      onChange={(e) => setCoreUserJourney(e.target.value)}
                    />
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      data-testid="step2-contact-enabled"
                      disabled={inputsDisabled}
                      checked={contactFormEnabled}
                      onChange={(e) => setContactFormEnabled(e.target.checked)}
                    />
                    <span>开启留言/咨询表单（通过第三方无服务网关将访客咨询发送到你的邮箱）</span>
                  </label>
                  {contactFormEnabled && (
                    <label>
                      <strong>留言接收接口地址（开启表单时须填写完整 HTTPS 表单网关）</strong>
                      <input
                        type="text"
                        data-testid="step2-contact-delivery"
                        disabled={inputsDisabled}
                        value={contactFormDelivery}
                        placeholder="例如：Formspree 表单接收地址（formspree.io/f/你的表单ID）或 Cloudflare Worker 接收接口"
                        onChange={(e) => setContactFormDelivery(e.target.value)}
                      />
                    </label>
                  )}
                  <label className="check">
                    <input
                      type="checkbox"
                      data-testid="step2-transactions-admin"
                      disabled={inputsDisabled}
                      checked={involvesTransactionsOrAdmin}
                      onChange={(e) => setInvolvesTransactionsOrAdmin(e.target.checked)}
                    />
                    <span>未来涉及在线交易/支付或运营管理后台</span>
                  </label>
                  {involvesTransactionsOrAdmin && (
                    <div className="box wbox" data-testid="step2-scope-reminder">
                      <p>
                        <strong>首期范围提醒：</strong>首期建站闭环（N1–N4）聚焦展示型网站与留言咨询表单，暂不含购物车、在线支付与完整运营后台；该提醒也会同步写入最终业务方案卡。
                      </p>
                      <label>
                        <span>补充说明（选填）</span>
                        <input
                          type="text"
                          data-testid="step2-transactions-note"
                          disabled={inputsDisabled}
                          value={transactionOrAdminNote}
                          placeholder="例如：首期先通过留言引流，后续版本再评估线上预约支付"
                          onChange={(e) => setTransactionOrAdminNote(e.target.value)}
                        />
                      </label>
                    </div>
                  )}
                </section>
              )}

              {step === 3 && (
                <section className="box stack-tight" data-testid="wizard-panel-3">
                  <h2>第 3 步：{activeStepMeta.title}</h2>
                  <p className="muted">{activeStepMeta.subtitle}</p>
                  <div className="wizard-form-grid">
                    <label>
                      <strong>页面清单（必填，每行一个页面）</strong>
                      <textarea
                        rows={4}
                        data-testid="step3-pages"
                        disabled={inputsDisabled}
                        value={pagesText}
                        placeholder={'首页画廊\n作品详情\n关于我们\n联系咨询'}
                        onChange={(e) => setPagesText(e.target.value)}
                      />
                    </label>
                    <label>
                      <strong>第一版必做功能 P0（必填，每行一项）</strong>
                      <textarea
                        rows={4}
                        data-testid="step3-must-have"
                        disabled={inputsDisabled}
                        value={mustHaveText}
                        placeholder={'自适应作品网格画廊\n服务套餐与价格展示\n留言咨询表单'}
                        onChange={(e) => setMustHaveText(e.target.value)}
                      />
                    </label>
                    <label>
                      <strong>后续可选功能 P1（选填，每行一项）</strong>
                      <textarea
                        rows={3}
                        data-testid="step3-nice-to-have"
                        disabled={inputsDisabled}
                        value={niceToHaveText}
                        placeholder="例如：中英文双语切换"
                        onChange={(e) => setNiceToHaveText(e.target.value)}
                      />
                    </label>
                    <label>
                      <strong>明确不做 / 排除项（必填，每行一项）</strong>
                      <textarea
                        rows={3}
                        data-testid="step3-out-of-scope"
                        disabled={inputsDisabled}
                        value={outOfScopeText}
                        placeholder={'在线支付与购物车\n会员登录与后台系统'}
                        onChange={(e) => setOutOfScopeText(e.target.value)}
                      />
                    </label>
                  </div>
                  <label>
                    <strong>通用验收清单（必填，每行一条检查项）</strong>
                    <textarea
                      rows={4}
                      data-testid="step3-acceptance-checklist"
                      disabled={inputsDisabled}
                      value={acceptanceChecklistText}
                      onChange={(e) => setAcceptanceChecklistText(e.target.value)}
                    />
                  </label>
                </section>
              )}

              {step === 4 && (
                <section className="box stack" data-testid="wizard-panel-4">
                  <div>
                    <h2>第 4 步：{activeStepMeta.title}</h2>
                    <p className="muted">{activeStepMeta.subtitle}</p>
                  </div>
                  <div className="wizard-form-grid">
                    <label>
                      <strong>视觉风格倾向（必填）</strong>
                      <input
                        type="text"
                        data-testid="step4-visual-style"
                        disabled={inputsDisabled}
                        value={visualStyle}
                        placeholder="例如：暗黑极简杂志画廊风，留白克制"
                        onChange={(e) => setVisualStyle(e.target.value)}
                      />
                    </label>
                    <label>
                      <strong>明暗色调</strong>
                      <select
                        data-testid="step4-color-tone"
                        disabled={inputsDisabled}
                        value={colorTone}
                        onChange={(e) => setColorTone(e.target.value as ColorTone)}
                      >
                        <option value="light">浅色明亮</option>
                        <option value="dark">深色沉浸</option>
                        <option value="auto">跟随系统明暗</option>
                      </select>
                    </label>
                    <label>
                      <strong>文案素材准备情况</strong>
                      <select
                        data-testid="step4-copy-assets"
                        disabled={inputsDisabled}
                        value={copyAssetsStatus}
                        onChange={(e) => setCopyAssetsStatus(e.target.value as AssetReadiness)}
                      >
                        <option value="ready">已准备好自有文案</option>
                        <option value="partial">部分备好，其余先用占位</option>
                        <option value="ai_placeholder">先用 AI 占位，上线前替换</option>
                      </select>
                    </label>
                    <label>
                      <strong>图片与 Logo 素材准备情况</strong>
                      <select
                        data-testid="step4-image-assets"
                        disabled={inputsDisabled}
                        value={imageAssetsStatus}
                        onChange={(e) => setImageAssetsStatus(e.target.value as AssetReadiness)}
                      >
                        <option value="ready">已准备好自有图片</option>
                        <option value="partial">部分备好，其余先用占位</option>
                        <option value="ai_placeholder">先用 AI 占位，上线前替换</option>
                      </select>
                    </label>
                  </div>
                  <label>
                    <strong>品牌与素材备注（选填）</strong>
                    <textarea
                      rows={2}
                      data-testid="step4-brand-notes"
                      disabled={inputsDisabled}
                      value={brandNotes}
                      placeholder="例如：Logo 为纯白矢量字标，主图偏暖色调"
                      onChange={(e) => setBrandNotes(e.target.value)}
                    />
                  </label>

                  <TemplateGallery
                    templates={templates}
                    selectedTemplateId={draft.step4.templateId}
                    disabled={inputsDisabled}
                    onSelectTemplate={(tplId) => void handleSelectTemplate(tplId)}
                  />
                </section>
              )}

              {step === 5 && (
                <section className="box stack-tight" data-testid="wizard-panel-5">
                  <h2>第 5 步：{activeStepMeta.title}</h2>
                  <p className="muted">{activeStepMeta.subtitle}</p>
                  <div className="box subtle-card">
                    <strong>默认边缘托管平台：Cloudflare Pages（已锁定首期主选）</strong>
                    <p className="muted">免费额度友好、全球边缘访问，并支持一键导出纯静态 ZIP 包随时迁移。</p>
                  </div>
                  <label className="check">
                    <input
                      type="checkbox"
                      data-testid="step5-zip-fallback"
                      disabled={inputsDisabled}
                      checked={staticZipFallback}
                      onChange={(e) => setStaticZipFallback(e.target.checked)}
                    />
                    <span>同时开启纯静态 ZIP 包导出保底方案（推荐保持开启）</span>
                  </label>
                  <div className="wizard-form-grid">
                    <label>
                      <strong>自定义域名计划</strong>
                      <select
                        data-testid="step5-domain-plan"
                        disabled={inputsDisabled}
                        value={customDomainPlan}
                        onChange={(e) => setCustomDomainPlan(e.target.value as CustomDomainPlan)}
                      >
                        <option value="have_domain">已有独立域名，计划绑定</option>
                        <option value="buy_later">先用免费子域名验证，后续再购独立域名</option>
                        <option value="subdomain_only">仅使用托管平台免费子域名</option>
                      </select>
                    </label>
                    <label>
                      <strong>计划使用的域名（选填，仅填域名文字）</strong>
                      <input
                        type="text"
                        data-testid="step5-domain-name"
                        disabled={inputsDisabled}
                        value={customDomainName}
                        placeholder="例如：studio.example.com"
                        onChange={(e) => setCustomDomainName(e.target.value)}
                      />
                    </label>
                  </div>
                  <label className="check">
                    <input
                      type="checkbox"
                      data-testid="step5-mainland-concern"
                      disabled={inputsDisabled}
                      checked={mainlandChinaAccessConcern}
                      onChange={(e) => setMainlandChinaAccessConcern(e.target.checked)}
                    />
                    <span>关注中国大陆访问速度与 ICP 备案合规提醒</span>
                  </label>
                  <div className="wizard-form-grid">
                    <label>
                      <strong>预算偏好</strong>
                      <input
                        type="text"
                        data-testid="step5-budget"
                        disabled={inputsDisabled}
                        value={budgetPreference}
                        placeholder="例如：优先零成本免费托管"
                        onChange={(e) => setBudgetPreference(e.target.value)}
                      />
                    </label>
                    <label>
                      <strong>后续维护偏好</strong>
                      <input
                        type="text"
                        data-testid="step5-maintenance"
                        disabled={inputsDisabled}
                        value={maintenancePreference}
                        placeholder="例如：每季度更新一次作品照片"
                        onChange={(e) => setMaintenancePreference(e.target.value)}
                      />
                    </label>
                  </div>
                  <label>
                    <strong>数据与隐私说明</strong>
                    <textarea
                      rows={2}
                      data-testid="step5-privacy"
                      disabled={inputsDisabled}
                      value={privacyAndDataNote}
                      onChange={(e) => setPrivacyAndDataNote(e.target.value)}
                    />
                  </label>
                </section>
              )}

              {step === 6 && (
                <div data-testid="wizard-panel-6">
                  <BusinessPlanCard
                    draft={draft}
                    card={view.businessPlanCard}
                    frozenResult={frozenResult}
                    busy={saving}
                    freezing={freezing}
                    error={error}
                    notice={notice}
                    onUpdateStep6={(step6Patch) =>
                      void persistPatch({ currentStep: 6, step6: step6Patch })
                    }
                    onFreeze={() => void handleFreezeSpec()}
                    onReopenForRevision={(reason) => void handleReopenForRevision(reason)}
                    {...(onOpenDemoStudio && effectiveProjectId
                      ? { onOpenDemoStudio: () => onOpenDemoStudio(effectiveProjectId) }
                      : {})}
                  />
                </div>
              )}

              <div className="row sb wizard-footer-nav" data-testid="wizard-footer-nav">
                <button
                  type="button"
                  className="secondary"
                  data-testid="wizard-prev"
                  disabled={controlsDisabled || step === 1}
                  onClick={() => void handleNavigateStep(clampStep(step - 1))}
                >
                  上一步
                </button>
                <div className="row">
                  {step < 6 && !isFrozen && (
                    <button
                      type="button"
                      className="secondary"
                      data-testid="wizard-save-step"
                      disabled={inputsDisabled}
                      onClick={() => void handleSaveCurrentStep()}
                    >
                      {saving ? '保存中…' : '保存当前步骤'}
                    </button>
                  )}
                  {step < 6 && (
                    <button
                      type="button"
                      data-testid="wizard-next"
                      disabled={controlsDisabled}
                      onClick={() => void handleNavigateStep(clampStep(step + 1))}
                    >
                      {saving ? '保存中…' : step === 5 ? '保存并查看业务方案卡' : '保存并进入下一步'}
                    </button>
                  )}
                </div>
              </div>
            </>
          )}
        </>
      )}
    </main>
  );
}
