import { runGuardedAsyncAction } from './novice/guarded-action.js';
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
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
import { ContentManagerPanel } from './novice/ContentManagerPanel.js';
import { InspirationDrawer } from './novice/InspirationDrawer.js';
import {
  WizardStep1Panel,
  WizardStep2Panel,
  WizardStep3Panel,
  WizardStep4Panel,
  WizardStep5Panel,
} from './novice/WizardStepPanels.js';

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

export type WizardLeaveGuard = (leave: () => void) => void;

export function isWizardStepDirty(
  draft: RequirementDraft | null,
  step: WizardStepNumber,
  form: RequirementDraftPatch,
  loading = false,
): boolean {
  if (!draft || loading || step === 6 || draft.step6.status === 'approved') return false;
  const key = `step${step}` as const;
  const saved: Record<string, unknown> = draft[key];
  return Object.entries(form[key] ?? {}).some(([field, value]) => {
    const previous = saved[field];
    if (!Array.isArray(value)) return value !== previous;
    return !Array.isArray(previous) || value.length !== previous.length ||
      value.some((item, i) => item !== previous[i]);
  });
}

export interface NoviceWizardPageProps {
  leaveGuardRef?: React.Ref<WizardLeaveGuard>;
  switchingMode?: boolean;
  projectId: string | null;
  projects: OpenProjectSummary[];
  initialStep?: WizardStepNumber;
  initialView?: RequirementDraftView | null;
  initialTemplates?: readonly NoviceTemplate[];
  onSelectProject: (projectId: string) => void;
  onChooseProject: () => void;
  onCreateBlankProject?: () => void;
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
  const { projectId } = ctx;
  if (!projectId || !ctx.hasLoadedDraft || ctx.freezingRef.current) return null;
  return runGuardedAsyncAction({
    ...ctx,
    busyRef: ctx.savingRef,
    setBusy: ctx.setSaving,
    run: () => ctx.invokeSave(projectId, ctx.patch),
  });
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
  const { projectId } = ctx;
  if (!projectId || !ctx.hasLoadedDraft || !ctx.canFreeze || ctx.savingRef.current) return null;
  return runGuardedAsyncAction({
    ...ctx,
    busyRef: ctx.freezingRef,
    setBusy: ctx.setFreezing,
    run: () => ctx.invokeFreeze(projectId),
  });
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
  leaveGuardRef,
  switchingMode = false,
  projectId,
  projects,
  initialStep,
  initialView = null,
  initialTemplates,
  onSelectProject,
  onChooseProject,
  onCreateBlankProject,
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
  const [inspirationOpen, setInspirationOpen] = useState(false);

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

  useLayoutEffect(() => {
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

  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null);
  useLayoutEffect(() => {
    savingRef.current = freezingRef.current = false;
    setSaving(false);
    setFreezing(false);
    setPendingLeave(null);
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
  const controlsDisabled = !draft || loading || saving || freezing || switchingMode || !!pendingLeave;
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

  const dirty = isWizardStepDirty(draft, step, buildCurrentStepPatch(step), loading);
  useLayoutEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const requestLeave: WizardLeaveGuard = (leave) => {
    if (savingRef.current || freezingRef.current || pendingLeave || switchingMode) return;
    if (dirty) setPendingLeave(() => leave);
    else leave();
  };
  useImperativeHandle(leaveGuardRef, () => requestLeave);

  const confirmLeave = async (save: boolean) => {
    if (!pendingLeave || !draft || savingRef.current) return;
    if (save) {
      if (!await persistPatch(buildCurrentStepPatch(step)) || !mountedRef.current) return;
    } else {
      syncFormFromDraft(draft);
      setError(null);
    }
    setPendingLeave(null);
    pendingLeave();
  };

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
              onChange={(e) => {
                const id = e.target.value;
                requestLeave(() => onSelectProject(id));
              }}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          {effectiveProjectId && (
            <button type="button" className="secondary" data-testid="wizard-choose-other-project"
              onClick={() => requestLeave(onChooseProject)}>
              选择其他项目文件夹
            </button>
          )}
          {effectiveProjectId && onOpenProjectBoard && (
            <button
              type="button"
              className="secondary"
              data-testid="wizard-open-project-board"
              onClick={() => requestLeave(() => onOpenProjectBoard(effectiveProjectId))}
            >
              进入项目看板（{currentProjectName}）
            </button>
          )}
          {onBackToSetup && (
            <button
              type="button"
              className="secondary"
              data-testid="wizard-back-setup"
              onClick={() => requestLeave(onBackToSetup)}
            >
              返回环境与 AI 准备
            </button>
          )}
        </div>
      </div>

      {pendingLeave ? (
        <section className="box" role="alertdialog" aria-label="当前步骤有未保存修改" data-testid="wizard-dirty-guard">
          <p>当前步骤有未保存修改。离开前要保存吗？</p>
          <div className="row">
            <button type="button" disabled={saving} data-testid="wizard-dirty-save-leave"
              onClick={() => void confirmLeave(true)}>保存并离开</button>
            <button type="button" className="secondary" disabled={saving} data-testid="wizard-dirty-discard-leave"
              onClick={() => void confirmLeave(false)}>放弃修改并离开</button>
            <button type="button" className="secondary" autoFocus disabled={saving} data-testid="wizard-dirty-stay"
              onClick={() => setPendingLeave(null)}>继续编辑</button>
          </div>
        </section>
      ) : dirty && <p role="status" className="muted">当前步骤有未保存修改</p>}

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
            {onCreateBlankProject && (
              <button
                type="button"
                data-testid="wizard-create-blank-project"
                onClick={() => requestLeave(onCreateBlankProject)}
              >
                新建空白网站项目
              </button>
            )}
            <button
              type="button"
              className={onCreateBlankProject ? 'secondary' : ''}
              data-testid="wizard-choose-project"
              onClick={() => requestLeave(onChooseProject)}
            >
              选择项目文件夹
            </button>
          </div>
        </section>
      ) : (
        <>
          <ContentManagerPanel
            projectId={effectiveProjectId}
            onOpenInspiration={() => setInspirationOpen(true)}
            onBriefSynced={() => {
              if (typeof window === 'undefined' || !window.studio || typeof studio().getRequirementDraft !== 'function') {
                return;
              }
              const seq = ++draftSeqRef.current;
              studio()
                .getRequirementDraft(effectiveProjectId)
                .then((loaded) => {
                  if (!mountedRef.current || draftSeqRef.current !== seq) return;
                  setView(loaded);
                  syncFormFromDraft(loaded.draft);
                })
                .catch((e: Error) => {
                  if (mountedRef.current && draftSeqRef.current === seq) setError(e.message);
                });
            }}
          />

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
                <WizardStep1Panel
                  meta={activeStepMeta}
                  disabled={inputsDisabled}
                  siteName={siteName}
                  siteType={siteType}
                  oneLinePositioning={oneLinePositioning}
                  coreGoalsText={coreGoalsText}
                  targetVisitors={targetVisitors}
                  successCriteria={successCriteria}
                  onSiteNameChange={setSiteName}
                  onSiteTypeChange={setSiteType}
                  onPositioningChange={setOneLinePositioning}
                  onCoreGoalsChange={setCoreGoalsText}
                  onTargetVisitorsChange={setTargetVisitors}
                  onSuccessCriteriaChange={setSuccessCriteria}
                />
              )}

              {step === 2 && (
                <WizardStep2Panel
                  meta={activeStepMeta}
                  disabled={inputsDisabled}
                  visitorRolesText={visitorRolesText}
                  primaryDevices={primaryDevices}
                  coreUserJourney={coreUserJourney}
                  contactFormEnabled={contactFormEnabled}
                  contactFormDelivery={contactFormDelivery}
                  involvesTransactionsOrAdmin={involvesTransactionsOrAdmin}
                  transactionOrAdminNote={transactionOrAdminNote}
                  onVisitorRolesChange={setVisitorRolesText}
                  onToggleDevice={toggleDevice}
                  onCoreUserJourneyChange={setCoreUserJourney}
                  onContactFormEnabledChange={setContactFormEnabled}
                  onContactFormDeliveryChange={setContactFormDelivery}
                  onInvolvesTransactionsChange={setInvolvesTransactionsOrAdmin}
                  onTransactionNoteChange={setTransactionOrAdminNote}
                />
              )}

              {step === 3 && (
                <WizardStep3Panel
                  meta={activeStepMeta}
                  disabled={inputsDisabled}
                  pagesText={pagesText}
                  mustHaveText={mustHaveText}
                  niceToHaveText={niceToHaveText}
                  outOfScopeText={outOfScopeText}
                  acceptanceChecklistText={acceptanceChecklistText}
                  onPagesChange={setPagesText}
                  onMustHaveChange={setMustHaveText}
                  onNiceToHaveChange={setNiceToHaveText}
                  onOutOfScopeChange={setOutOfScopeText}
                  onAcceptanceChecklistChange={setAcceptanceChecklistText}
                />
              )}

              {step === 4 && (
                <WizardStep4Panel
                  meta={activeStepMeta}
                  disabled={inputsDisabled}
                  visualStyle={visualStyle}
                  colorTone={colorTone}
                  copyAssetsStatus={copyAssetsStatus}
                  imageAssetsStatus={imageAssetsStatus}
                  brandNotes={brandNotes}
                  templates={templates}
                  selectedTemplateId={draft.step4.templateId}
                  onVisualStyleChange={setVisualStyle}
                  onColorToneChange={setColorTone}
                  onCopyAssetsChange={setCopyAssetsStatus}
                  onImageAssetsChange={setImageAssetsStatus}
                  onBrandNotesChange={setBrandNotes}
                  onSelectTemplate={(tplId) => void handleSelectTemplate(tplId)}
                />
              )}

              {step === 5 && (
                <WizardStep5Panel
                  meta={activeStepMeta}
                  disabled={inputsDisabled}
                  staticZipFallback={staticZipFallback}
                  customDomainPlan={customDomainPlan}
                  customDomainName={customDomainName}
                  mainlandChinaAccessConcern={mainlandChinaAccessConcern}
                  budgetPreference={budgetPreference}
                  maintenancePreference={maintenancePreference}
                  privacyAndDataNote={privacyAndDataNote}
                  onStaticZipFallbackChange={setStaticZipFallback}
                  onCustomDomainPlanChange={setCustomDomainPlan}
                  onCustomDomainNameChange={setCustomDomainName}
                  onMainlandConcernChange={setMainlandChinaAccessConcern}
                  onBudgetPreferenceChange={setBudgetPreference}
                  onMaintenancePreferenceChange={setMaintenancePreference}
                  onPrivacyNoteChange={setPrivacyAndDataNote}
                />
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

      <InspirationDrawer
        open={inspirationOpen}
        projectId={effectiveProjectId}
        onClose={() => setInspirationOpen(false)}
        onAppliedToProject={() => {
          setNotice('已将灵感试排参数写入本项目样式记录。');
        }}
      />
    </main>
  );
}
