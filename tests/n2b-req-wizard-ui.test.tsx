import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyRequirementDraftPatch,
  buildBusinessPlanCard,
  createDefaultRequirementDraft,
  validateRequirementDraftPatch,
} from '../src/core/novice/requirements-schema.js';
import { findNoviceTemplate, listNoviceTemplates } from '../src/core/novice/template-catalog.js';
import { BusinessPlanCard, runSafeFreezeAction } from '../src/renderer/BusinessPlanCard.js';
import { NoviceSetupPage } from '../src/renderer/NoviceSetupPage.js';
import {
  NoviceWizardPage,
  parseMultilineList,
  runGuardedWizardFreeze,
  runGuardedWizardSave,
} from '../src/renderer/NoviceWizardPage.js';
import { ProjectBoard } from '../src/renderer/ProjectBoard.js';
import { Sidebar } from '../src/renderer/Sidebar.js';
import { filterTemplatesByCategory, TemplateGallery } from '../src/renderer/TemplateGallery.js';
import { Workbench } from '../src/renderer/Workbench.js';
import type {
  FreezeRequirementResult,
  RequirementDraftView,
  WorkbenchView,
} from '../src/renderer/api.js';

function makeReadyView(overrides?: { approved?: boolean; currentStep?: number }): RequirementDraftView {
  const now = new Date('2026-12-23T10:00:00.000Z');
  let draft = createDefaultRequirementDraft(now);
  draft = applyRequirementDraftPatch(
    draft,
    validateRequirementDraftPatch({
      currentStep: overrides?.currentStep ?? 6,
      step1: {
        siteName: '光影瞬间摄影馆',
        oneLinePositioning: '极简人像与纪实摄影展示官网',
        siteType: 'portfolio',
        coreGoals: ['展示作品集', '接收预约咨询'],
        targetVisitors: '有个人与商业拍摄需求的客户',
      },
      step2: {
        visitorRoles: ['潜在拍摄客户'],
        primaryDevices: ['mobile', 'desktop'],
        coreUserJourney: '首页浏览画廊 → 查看价格 → 联系页留言',
        contactFormEnabled: true,
        contactFormDelivery: 'Formspree 转发至邮箱（https://formspree.io/f/mphotodemo）',
        involvesTransactionsOrAdmin: true,
      },
      step3: {
        pages: ['首页画廊', '作品详情', '关于我', '联系预约'],
        mustHaveFeatures: ['作品画廊', '留言表单'],
        niceToHaveFeatures: ['双语切换'],
        outOfScope: ['在线支付与购物车'],
        acceptanceChecklist: ['双端自适应无遮挡', '表单测试邮件送达'],
      },
      step4: {
        visualStyle: '暗黑极简杂志画廊风',
        colorTone: 'dark',
        templateId: 'astro-portfolio-minimal',
        copyAssetsStatus: 'ready',
        imageAssetsStatus: 'partial',
      },
      step5: {
        deployPlatform: 'cloudflare_pages',
        staticZipFallback: true,
        customDomainPlan: 'have_domain',
        customDomainName: 'photo.example.com',
        mainlandChinaAccessConcern: true,
      },
      step6: {
        openQuestions: [{ id: 'Q1', question: '接收邮箱？', blocking: true, answer: 'studio@example.com' }],
        assumptions: [
          { id: 'A1', statement: '首期聚焦展示站', confirmed: true },
          { id: 'A2', statement: '默认 Cloudflare Pages + ZIP 保底', confirmed: true },
        ],
      },
    }),
    now,
  );
  if (overrides?.approved) {
    draft = {
      ...draft,
      step6: {
        ...draft.step6,
        status: 'approved',
        frozenVersion: 'v1.0',
        frozenAt: '2026-12-23T10:05:00.000Z',
        specJsonSha256: 'a'.repeat(64),
        specMdSha256: 'b'.repeat(64),
      },
    };
  }
  const tpl = findNoviceTemplate(draft.step4.templateId);
  return {
    draft,
    revision: 3,
    businessPlanCard: buildBusinessPlanCard(draft, tpl),
    selectedTemplate: tpl,
  };
}

describe('AISS-N2B 模块 1：TemplateGallery 模板筛选、署名与安全离线预览', () => {
  const templates = listNoviceTemplates();

  it('按站点类型准确筛选 6 个 MIT / Apache-2.0 模板', () => {
    expect(filterTemplatesByCategory(templates, 'all')).toHaveLength(6);
    expect(filterTemplatesByCategory(templates, 'portfolio').map((t) => t.id)).toEqual([
      'astro-portfolio-minimal',
    ]);
    expect(filterTemplatesByCategory(templates, 'studio').map((t) => t.id)).toEqual([
      'astrowind-creative-studio',
    ]);
    expect(filterTemplatesByCategory(templates, 'showcase')).toHaveLength(2);
    expect(filterTemplatesByCategory(templates, 'landing')).toHaveLength(1);
    expect(filterTemplatesByCategory(templates, 'blog')).toHaveLength(1);
  });

  it('渲染全部 6 个模板的许可证、原作者署名、选中态与双端离线预览控件，无外链与 iframe', () => {
    const html = renderToStaticMarkup(
      createElement(TemplateGallery, {
        templates,
        selectedTemplateId: 'astro-portfolio-minimal',
        onSelectTemplate: () => undefined,
      }),
    );

    expect(html).toContain('data-testid="template-gallery"');
    expect(html).toContain('data-testid="template-preview-pane"');
    expect(html).toContain('data-testid="preview-mode-desktop"');
    expect(html).toContain('data-testid="preview-mode-mobile"');
    expect(html).toContain('data-viewport="desktop"');
    expect(html).toContain('data-testid="template-card-astro-portfolio-minimal"');
    expect(html).toContain('data-selected="true"');
    expect(html).toContain('已选用此模板');
    expect(html).toContain('MIT');
    expect(html).toContain('Apache-2.0');
    for (const tpl of templates) {
      expect(html).toContain(tpl.author);
      expect(html).toContain(tpl.copyrightNotice);
    }
    expect(html).not.toMatch(/<iframe\b|<script\b|https?:\/\//i);

    const htmlDisabled = renderToStaticMarkup(
      createElement(TemplateGallery, {
        templates,
        selectedTemplateId: null,
        disabled: true,
        onSelectTemplate: () => undefined,
      }),
    );
    expect(htmlDisabled).toContain('disabled=""');
  });
});

describe('AISS-N2B 模块 2：BusinessPlanCard 阻断拦截、冻结态与防连点锁', () => {
  it('canFreeze=false 时禁用冻结按钮并逐条列出阻断项；同时渲染 N1–N4 与备案/表单边界提醒', () => {
    const draft = createDefaultRequirementDraft(new Date('2026-12-23T10:00:00.000Z'));
    draft.step2.involvesTransactionsOrAdmin = true;
    draft.step2.contactFormEnabled = true;
    draft.step5.mainlandChinaAccessConcern = true;
    const card = buildBusinessPlanCard(draft, null);
    expect(card.canFreeze).toBe(false);

    const html = renderToStaticMarkup(
      createElement(BusinessPlanCard, {
        draft,
        card,
        onUpdateStep6: () => undefined,
        onFreeze: () => undefined,
        onReopenForRevision: () => undefined,
      }),
    );

    expect(html).toContain('data-testid="plan-blocking-issues"');
    expect(html).toContain('Step 1：请填写站点名称');
    expect(html).toContain('data-testid="plan-risks-boundaries"');
    expect(html).toContain('N1–N4');
    expect(html).toContain('ICP 备案');
    expect(html).toMatch(/data-testid="freeze-spec-button"[^>]*disabled/);
  });

  it('已冻结态展示版本、落盘路径、SHA-256 与显式开启修订按钮；runSafeFreezeAction 同步拦截重入与非法态', async () => {
    const approvedView = makeReadyView({ approved: true });
    const html = renderToStaticMarkup(
      createElement(BusinessPlanCard, {
        draft: approvedView.draft,
        card: approvedView.businessPlanCard,
        onUpdateStep6: () => undefined,
        onFreeze: () => undefined,
        onReopenForRevision: () => undefined,
      }),
    );

    expect(html).toContain('data-testid="plan-frozen-summary"');
    expect(html).toContain('v1.0');
    expect(html).toContain('docs/requirements/spec.v1.0.json');
    expect(html).toContain('docs/requirements/spec.v1.0.md');
    expect(html).toContain('a'.repeat(64));
    expect(html).toContain('data-testid="reopen-revision-button"');
    expect(html).not.toContain('data-testid="freeze-spec-button"');

    // 同步防重入锁验证：并行触发两次仅执行一次
    const freezingRef = { current: false };
    const mountedRef = { current: true };
    let release!: () => void;
    let calls = 0;
    const first = runSafeFreezeAction({
      canFreeze: true,
      isFrozen: false,
      busy: false,
      freezing: false,
      freezingRef,
      mountedRef,
      onFreeze: () =>
        new Promise<void>((resolve) => {
          calls += 1;
          release = resolve;
        }),
    });
    const second = await runSafeFreezeAction({
      canFreeze: true,
      isFrozen: false,
      busy: false,
      freezing: false,
      freezingRef,
      mountedRef,
      onFreeze: async () => {
        calls += 1;
      },
    });
    expect(second).toBe(false);
    expect(calls).toBe(1);
    release();
    expect(await first).toBe(true);
    expect(freezingRef.current).toBe(false);

    // canFreeze=false 时绝不触发
    const blocked = await runSafeFreezeAction({
      canFreeze: false,
      isFrozen: false,
      busy: false,
      freezing: false,
      freezingRef,
      mountedRef,
      onFreeze: async () => {
        calls += 1;
      },
    });
    expect(blocked).toBe(false);
    expect(calls).toBe(1);
  });
});

describe('AISS-N2B 模块 3：NoviceWizardPage 渲染、空态禁用与并发序列保护', () => {
  const templates = listNoviceTemplates();

  it('无打开项目时展示友好引导与选择项目按钮，绝无手填路径输入框；加载态禁用全部步骤按钮', () => {
    const emptyHtml = renderToStaticMarkup(
      createElement(NoviceWizardPage, {
        projectId: null,
        projects: [],
        initialTemplates: templates,
        onSelectProject: () => undefined,
        onChooseProject: () => undefined,
      }),
    );
    expect(emptyHtml).toContain('data-testid="wizard-no-project"');
    expect(emptyHtml).toContain('data-testid="wizard-choose-project"');
    expect(emptyHtml).not.toContain('<input');

    const loadingHtml = renderToStaticMarkup(
      createElement(NoviceWizardPage, {
        projectId: 'proj-1',
        projects: [
          {
            id: 'proj-1',
            name: 'demo-site',
            path: '/demo',
            needsAttentionCount: 0,
            runningCount: 0,
            hasAbnormal: false,
            manualReviewLocked: false,
            preferredMode: 'standard',
          },
        ],
        initialView: null,
        initialTemplates: templates,
        onSelectProject: () => undefined,
        onChooseProject: () => undefined,
      }),
    );
    expect(loadingHtml).toContain('data-testid="wizard-loading"');
    expect(loadingHtml).toMatch(/data-testid="wizard-step-1"[^>]*disabled/);
    expect(loadingHtml).toMatch(/data-testid="wizard-step-6"[^>]*disabled/);
  });

  it('Step 4 嵌入模板画廊、Step 6 嵌入业务方案卡，parseMultilineList 正确清洗多行输入', () => {
    expect(parseMultilineList(' 首页 \n\n  关于我 \r\n 联系我们 ')).toEqual(['首页', '关于我', '联系我们']);

    const step4Html = renderToStaticMarkup(
      createElement(NoviceWizardPage, {
        projectId: 'proj-1',
        projects: [],
        initialView: makeReadyView({ currentStep: 4 }),
        initialTemplates: templates,
        onSelectProject: () => undefined,
        onChooseProject: () => undefined,
      }),
    );
    expect(step4Html).toContain('data-testid="wizard-panel-4"');
    expect(step4Html).toContain('data-testid="template-gallery"');

    const step6Html = renderToStaticMarkup(
      createElement(NoviceWizardPage, {
        projectId: 'proj-1',
        projects: [],
        initialView: makeReadyView({ currentStep: 6 }),
        initialTemplates: templates,
        onSelectProject: () => undefined,
        onChooseProject: () => undefined,
      }),
    );
    expect(step6Html).toContain('data-testid="wizard-panel-6"');
    expect(step6Html).toContain('data-testid="business-plan-card"');
  });

  it('runGuardedWizardSave 与 runGuardedWizardFreeze 拦截未加载态、同步重入、过期序列与卸载回写', async () => {
    const view = makeReadyView();
    const savingRef = { current: false };
    const freezingRef = { current: false };
    const seqRef = { current: 0 };
    const mountedRef = { current: true };

    // 1) hasLoadedDraft=false 拒绝执行
    let saveCalls = 0;
    const noDraft = await runGuardedWizardSave({
      projectId: 'p1',
      hasLoadedDraft: false,
      savingRef,
      freezingRef,
      seqRef,
      mountedRef,
      patch: { currentStep: 2 },
      invokeSave: async () => {
        saveCalls += 1;
        return view;
      },
      setSaving: () => undefined,
      setError: () => undefined,
      setNotice: () => undefined,
      onSuccess: () => undefined,
    });
    expect(noDraft).toBeNull();
    expect(saveCalls).toBe(0);

    // 2) 同步重入拦截 + 过期序列丢弃
    let resolveFirst!: (v: RequirementDraftView) => void;
    let appliedCount = 0;
    const firstP = runGuardedWizardSave({
      projectId: 'p1',
      hasLoadedDraft: true,
      savingRef,
      freezingRef,
      seqRef,
      mountedRef,
      patch: { currentStep: 2 },
      invokeSave: () =>
        new Promise<RequirementDraftView>((resolve) => {
          saveCalls += 1;
          resolveFirst = resolve;
        }),
      setSaving: () => undefined,
      setError: () => undefined,
      setNotice: () => undefined,
      onSuccess: () => {
        appliedCount += 1;
      },
    });
    // 并发第二次立即被 savingRef 拒绝
    const secondRes = await runGuardedWizardSave({
      projectId: 'p1',
      hasLoadedDraft: true,
      savingRef,
      freezingRef,
      seqRef,
      mountedRef,
      patch: { currentStep: 3 },
      invokeSave: async () => {
        saveCalls += 1;
        return view;
      },
      setSaving: () => undefined,
      setError: () => undefined,
      setNotice: () => undefined,
      onSuccess: () => {
        appliedCount += 1;
      },
    });
    expect(secondRes).toBeNull();
    expect(saveCalls).toBe(1);

    // 模拟切换项目导致 seqRef 递增，旧响应回来后必须丢弃不覆写状态
    seqRef.current += 1;
    resolveFirst(view);
    expect(await firstP).toBeNull();
    expect(appliedCount).toBe(0);
    expect(savingRef.current).toBe(false);

    // 3) 卸载后冻结响应不触发 setState/onSuccess
    let freezeSuccessCount = 0;
    let resolveFreeze!: (r: FreezeRequirementResult) => void;
    const freezeP = runGuardedWizardFreeze({
      projectId: 'p1',
      hasLoadedDraft: true,
      canFreeze: true,
      savingRef,
      freezingRef,
      seqRef,
      mountedRef,
      invokeFreeze: () =>
        new Promise<FreezeRequirementResult>((resolve) => {
          resolveFreeze = resolve;
        }),
      setFreezing: () => undefined,
      setError: () => undefined,
      setNotice: () => undefined,
      onSuccess: () => {
        freezeSuccessCount += 1;
      },
    });
    mountedRef.current = false;
    resolveFreeze({
      ok: true,
      draft: view.draft,
      revision: 4,
      businessPlanCard: view.businessPlanCard,
      frozenVersion: 'v1.0',
      frozenAt: '2026-12-23T10:10:00.000Z',
      specJsonRelativePath: 'docs/requirements/spec.v1.0.json',
      specMdRelativePath: 'docs/requirements/spec.v1.0.md',
      specJsonSha256: 'a'.repeat(64),
      specMdSha256: 'b'.repeat(64),
    });
    expect(await freezeP).toBeNull();
    expect(freezeSuccessCount).toBe(0);
    expect(freezingRef.current).toBe(false);
  });
});

describe('AISS-N2B 模块 4：主壳衔接与渲染安全红线自检', () => {
  it('Sidebar、NoviceSetupPage、ProjectBoard 与 Workbench 均按模式正确挂载需求向导入口', () => {
    const sideHtml = renderToStaticMarkup(
      createElement(Sidebar, {
        active: { kind: 'novice_wizard' },
        collapsed: false,
        projects: [],
        needsDecisionCount: 0,
        hasAbnormalDecision: false,
        onToggleCollapse: () => undefined,
        onSelectWorkbench: () => undefined,
        onSelectNoviceSetup: () => undefined,
        onSelectNoviceWizard: () => undefined,
        onSelectProject: () => undefined,
        onOpenProject: () => undefined,
        onSelectSettings: () => undefined,
      }),
    );
    expect(sideHtml).toContain('data-testid="nav-novice-wizard"');
    expect(sideHtml).toContain('建站需求向导');

    const setupHtml = renderToStaticMarkup(
      createElement(NoviceSetupPage, {
        summary: null,
        aiSettings: null,
        budget: null,
        onRefresh: () => undefined,
        onStartWizard: () => undefined,
        onSwitchToPro: () => undefined,
        onOpenAdvancedSettings: () => undefined,
        onSaveAndTestProvider: async () => ({ ok: false as const, category: 'invalid_input' as const, message: '' }),
        onSaveDefaultExecutor: async () => {
          throw new Error('unused');
        },
        onSaveBudget: async () => {
          throw new Error('unused');
        },
      }),
    );
    expect(setupHtml).toContain('data-testid="novice-start-wizard"');
    expect(setupHtml).toContain('下一步：开始填写建站需求');

    const boardHtml = renderToStaticMarkup(
      createElement(ProjectBoard, {
        project: { id: 'p1', name: 'my-site', path: '/my-site', isRepo: true, uncommitted: 0, savePoints: [], tasks: [] },
        tasks: [],
        preferredMode: 'standard',
        tab: 'tasks',
        disclosure: null,
        error: null,
        notice: null,
        onTabChange: () => undefined,
        onCreateTask: async () => undefined,
        onOpenTask: () => undefined,
        onOpenWizard: () => undefined,
        onRevealProject: () => undefined,
        onCloseProject: () => undefined,
        onOpenDisclosure: () => undefined,
      }),
    );
    expect(boardHtml).toContain('data-testid="project-open-wizard"');

    const emptyWb: WorkbenchView = {
      needsDecision: [],
      running: [],
      recentEnded: [],
      counts: { needsDecision: 0, running: 0, recentEnded: 0 },
      projects: [],
    };
    const wbNovice = renderToStaticMarkup(
      createElement(Workbench, {
        workbench: emptyWb,
        recent: [],
        filterProjectId: 'all',
        entryMode: 'novice',
        notice: null,
        error: null,
        pendingInit: null,
        onFilterChange: () => undefined,
        onAction: () => undefined,
        onOpenProject: () => undefined,
        onOpenRecent: () => undefined,
        onNewTask: () => undefined,
        onInitConsent: () => undefined,
        onOpenWizard: () => undefined,
      }),
    );
    expect(wbNovice).toContain('data-testid="workbench-novice-entry"');

    const wbPro = renderToStaticMarkup(
      createElement(Workbench, {
        workbench: emptyWb,
        recent: [],
        filterProjectId: 'all',
        entryMode: 'pro',
        notice: null,
        error: null,
        pendingInit: null,
        onFilterChange: () => undefined,
        onAction: () => undefined,
        onOpenProject: () => undefined,
        onOpenRecent: () => undefined,
        onNewTask: () => undefined,
        onInitConsent: () => undefined,
        onOpenWizard: () => undefined,
      }),
    );
    expect(wbPro).not.toContain('data-testid="workbench-novice-entry"');
  });

  it('新增 3 个渲染组件严格杜绝 dangerouslySetInnerHTML、iframe、硬编码颜色与外部 URL', () => {
    const root = path.resolve(import.meta.dirname, '..');
    for (const rel of [
      'src/renderer/TemplateGallery.tsx',
      'src/renderer/BusinessPlanCard.tsx',
      'src/renderer/NoviceWizardPage.tsx',
    ]) {
      const src = fs.readFileSync(path.join(root, rel), 'utf8');
      expect(src, rel).not.toMatch(/dangerouslySetInnerHTML|<iframe\b|https?:\/\//i);
      expect(src, rel).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\(/);
    }
  });
});
