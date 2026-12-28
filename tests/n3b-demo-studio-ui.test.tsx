import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildDualTrackAcceptance,
  CONTACT_FORM_EMAIL_HONESTY_REMINDER,
  createDemoDiffSnapshot,
  createInitialDualTrackAcceptance,
  getDemoStageHonesty,
  listAllDemoStageHonesty,
  type DemoDiffSnapshot,
  type DualTrackAcceptance,
  type VisualAnnotation,
} from '../src/core/novice/demo-state.js';
import {
  applyRequirementDraftPatch,
  buildBusinessPlanCard,
  createDefaultRequirementDraft,
  validateRequirementDraftPatch,
} from '../src/core/novice/requirements-schema.js';
import { findNoviceTemplate } from '../src/core/novice/template-catalog.js';
import { BusinessPlanCard } from '../src/renderer/BusinessPlanCard.js';
import { DemoDiffCard, runSafeRevertAction } from '../src/renderer/DemoDiffCard.js';
import {
  collectPublishBlockers,
  DualTrackAcceptanceCard,
} from '../src/renderer/DualTrackAcceptanceCard.js';
import {
  computeRelativeBoundingBox,
  isSafeLoopbackPreviewUrl,
  NoviceDemoPage,
  resolveNextAdvanceStage,
  runGuardedDemoAction,
} from '../src/renderer/NoviceDemoPage.js';
import { ProjectBoard } from '../src/renderer/ProjectBoard.js';
import { Sidebar } from '../src/renderer/Sidebar.js';
import { Workbench } from '../src/renderer/Workbench.js';
import type { NoviceDemoStateView, OpenProjectSummary, WorkbenchView } from '../src/renderer/api.js';

const SHA_0 = '1111111111111111111111111111111111111111';
const SHA_1 = '2222222222222222222222222222222222222222';
const SHA_2 = '3333333333333333333333333333333333333333';

const SAMPLE_PROJECT: OpenProjectSummary = {
  id: 'proj-photo',
  name: 'photo-studio',
  path: '/proj-photo',
  needsAttentionCount: 0,
  runningCount: 0,
  hasAbnormal: false,
  manualReviewLocked: false,
  preferredMode: 'standard',
};

function makeDemoState(overrides?: Partial<NoviceDemoStateView>): NoviceDemoStateView {
  const stage = overrides?.currentStage !== undefined ? overrides.currentStage : 'demo_1_visual';
  const honestyMeta = stage ? getDemoStageHonesty(stage) : null;
  const acceptance =
    overrides?.acceptance ?? createInitialDualTrackAcceptance(overrides?.contactFormEnabled ?? true);

  return {
    initialized: true,
    specFrozen: true,
    currentStage: stage,
    honestyMeta,
    allStagesMeta: listAllDemoStageHonesty(),
    siteName: '光影瞬间摄影馆',
    specVersion: 'v1.0',
    templateId: 'astro-portfolio-minimal',
    contactFormEnabled: true,
    baselineCommitSha: SHA_0,
    currentCommitSha: SHA_1,
    preview: {
      active: true,
      port: 41234,
      previewOrigin: 'http://127.0.0.1:41234',
      stage,
      honestyMeta,
    },
    annotations: [],
    snapshots: [
      createDemoDiffSnapshot({
        id: 'snap-demo-1',
        demoStage: 'demo_1_visual',
        beforeCommitSha: SHA_0,
        afterCommitSha: SHA_1,
        changedFiles: ['index.html', 'styles.css', 'app.js'],
        summary: '初始化生成 Demo 1：框架与视觉稿',
        annotationIds: [],
        createdAt: '2026-12-23T12:00:00.000Z',
      }),
    ],
    acceptance,
    revision: 2,
    ...overrides,
  };
}

function makePassedAcceptance(contactFormEnabled = true): DualTrackAcceptance {
  return buildDualTrackAcceptance(
    {
      status: 'passed',
      checkedCommitSha: SHA_2,
      checkedAt: '2026-12-23T12:30:00.000Z',
      items: [
        {
          category: 'build',
          label: '网页打包构建检查',
          status: 'passed',
          exitCode: 0,
          plainSummary: '网页打包构建检查已通过。',
          plainSuggestion: null,
        },
        {
          category: 'test',
          label: '自动化功能自检',
          status: 'passed',
          exitCode: 0,
          plainSummary: '网站结构与交互自检全部通过。',
          plainSuggestion: null,
        },
        {
          category: 'a11y',
          label: '基础无障碍与可读性检查',
          status: 'passed',
          exitCode: 0,
          plainSummary: '基础无障碍检查全部达标。',
          plainSuggestion: null,
        },
        {
          category: 'security',
          label: '敏感凭证防泄漏扫描',
          status: 'passed',
          exitCode: 0,
          plainSummary: '未发现硬编码明文密钥或敏感凭证。',
          plainSuggestion: null,
        },
      ],
      diagnostics: [],
    },
    {
      status: 'passed',
      confirmations: {
        layoutResponsive: true,
        coreFlow: true,
        copyAndAssets: true,
        annotationsResolved: true,
      },
      rejectedReason: null,
      contactFormEnabled,
      contactFormHonestyReminder: contactFormEnabled ? CONTACT_FORM_EMAIL_HONESTY_REMINDER : null,
      confirmedCommitSha: SHA_2,
      confirmedStage: 'demo_3_candidate',
      updatedAt: '2026-12-23T12:31:00.000Z',
    },
  );
}

describe('AISS-N3B 模块 1：NoviceDemoPage 空态、未冻结引导、三级诚实标签与并发锁', () => {
  it('未打开项目时仅展示友好引导与系统「选择项目」按钮，零手填路径输入框', () => {
    const html = renderToStaticMarkup(
      createElement(NoviceDemoPage, {
        projectId: null,
        projects: [],
        onSelectProject: () => undefined,
        onChooseProject: () => undefined,
        onJumpToWizardStep6: () => undefined,
        onOpenTask: () => undefined,
      }),
    );

    expect(html).toContain('data-testid="demo-no-project"');
    expect(html).toContain('data-testid="demo-choose-project"');
    expect(html).not.toContain('<input');
    expect(html).not.toContain('<iframe');
  });

  it('项目未冻结 spec.v1.0.json 时明确拦截并提供一键跳转至需求向导 Step 6 按钮', () => {
    const unfrozen = makeDemoState({
      initialized: false,
      specFrozen: false,
      currentStage: null,
      honestyMeta: null,
      snapshots: [],
      preview: { active: false, port: null, previewOrigin: null, stage: null, honestyMeta: null },
    });

    const html = renderToStaticMarkup(
      createElement(NoviceDemoPage, {
        projectId: SAMPLE_PROJECT.id,
        projects: [SAMPLE_PROJECT],
        initialState: unfrozen,
        onSelectProject: () => undefined,
        onChooseProject: () => undefined,
        onJumpToWizardStep6: () => undefined,
        onOpenTask: () => undefined,
      }),
    );

    expect(html).toContain('data-testid="demo-spec-unfrozen"');
    expect(html).toContain('spec.v1.0.json');
    expect(html).toContain('data-testid="demo-jump-wizard-step6"');
    expect(html).not.toContain('data-testid="demo-bootstrap-btn"');
    expect(html).not.toContain('<iframe');
  });

  it('直接渲染 N3A 下发的三级 honestyMeta，并严格映射初始化与阶段推进按钮', () => {
    const uninit = makeDemoState({
      initialized: false,
      specFrozen: true,
      currentStage: null,
      honestyMeta: null,
      snapshots: [],
      preview: { active: false, port: null, previewOrigin: null, stage: null, honestyMeta: null },
    });
    const uninitHtml = renderToStaticMarkup(
      createElement(NoviceDemoPage, {
        projectId: SAMPLE_PROJECT.id,
        projects: [SAMPLE_PROJECT],
        initialState: uninit,
        onSelectProject: () => undefined,
        onChooseProject: () => undefined,
        onJumpToWizardStep6: () => undefined,
        onOpenTask: () => undefined,
      }),
    );
    expect(uninitHtml).toContain('data-testid="demo-bootstrap-btn"');
    expect(uninitHtml).toContain('初始化 Demo 1');

    for (const stage of ['demo_1_visual', 'demo_2_interactive', 'demo_3_candidate'] as const) {
      const meta = getDemoStageHonesty(stage);
      const html = renderToStaticMarkup(
        createElement(NoviceDemoPage, {
          projectId: SAMPLE_PROJECT.id,
          projects: [SAMPLE_PROJECT],
          initialState: makeDemoState({ currentStage: stage }),
          onSelectProject: () => undefined,
          onChooseProject: () => undefined,
          onJumpToWizardStep6: () => undefined,
          onOpenTask: () => undefined,
        }),
      );
      expect(html).toContain(meta.badge);
      expect(html).toContain(meta.title);
      expect(html).toContain(meta.honestyLabel);
    }

    expect(resolveNextAdvanceStage(null)?.targetStage).toBe('demo_1_visual');
    expect(resolveNextAdvanceStage('demo_1_visual')?.targetStage).toBe('demo_2_interactive');
    expect(resolveNextAdvanceStage('demo_2_interactive')?.targetStage).toBe('demo_3_candidate');
    expect(resolveNextAdvanceStage('demo_3_candidate')).toBeNull();
  });

  it('runGuardedDemoAction 具备同步防连点锁（busyRef）、过期序列丢弃（seqRef）与卸载保护（mountedRef）', async () => {
    const busyRef = { current: false };
    const seqRef = { current: 0 };
    const mountedRef = { current: true };
    const busyHistory: boolean[] = [];

    let releaseFirst!: (v: string) => void;
    let calls = 0;
    const applied: string[] = [];

    const first = runGuardedDemoAction<string>({
      busyRef,
      seqRef,
      mountedRef,
      setBusy: (v) => busyHistory.push(v),
      setError: () => undefined,
      run: () =>
        new Promise<string>((resolve) => {
          calls += 1;
          releaseFirst = resolve;
        }),
      onSuccess: (v) => applied.push(v),
    });
    expect(busyHistory).toEqual([true]);

    // 并行重入立即拦截
    const second = await runGuardedDemoAction<string>({
      busyRef,
      seqRef,
      mountedRef,
      setBusy: (v) => busyHistory.push(v),
      setError: () => undefined,
      run: async () => {
        calls += 1;
        return 'second';
      },
      onSuccess: (v) => applied.push(v),
    });
    expect(second).toBeNull();
    expect(calls).toBe(1);

    // 模拟切换项目：外部递增 seqRef 并重置新项目的 busyRef；随后新项目发起新请求
    seqRef.current += 1;
    busyRef.current = false;
    let releaseNewProject!: (v: string) => void;
    const newProjectRun = runGuardedDemoAction<string>({
      busyRef,
      seqRef,
      mountedRef,
      setBusy: (v) => busyHistory.push(v),
      setError: () => undefined,
      run: () =>
        new Promise<string>((resolve) => {
          releaseNewProject = resolve;
        }),
      onSuccess: (v) => applied.push(v),
    });

    // 被取代的旧项目请求先结算：不得覆盖新态，也不得误清正在运行的新项目 busyRef 锁
    releaseFirst('stale-result');
    expect(await first).toBeNull();
    expect(applied).toEqual([]);
    expect(busyRef.current).toBe(true);

    // 新项目请求结算：正常应用结果并释放锁
    releaseNewProject('fresh-project-result');
    expect(await newProjectRun).toBe('fresh-project-result');
    expect(applied).toEqual(['fresh-project-result']);
    expect(busyRef.current).toBe(false);
    expect(busyHistory[busyHistory.length - 1]).toBe(false);

    // 卸载后结果也不回写，但同序列 busyRef 正常释放
    let releaseUnmount!: (v: string) => void;
    const third = runGuardedDemoAction<string>({
      busyRef,
      seqRef,
      mountedRef,
      setBusy: (v) => busyHistory.push(v),
      setError: () => undefined,
      run: () =>
        new Promise<string>((resolve) => {
          releaseUnmount = resolve;
        }),
      onSuccess: (v) => applied.push(v),
    });
    mountedRef.current = false;
    releaseUnmount('after-unmount');
    expect(await third).toBeNull();
    expect(applied).toEqual(['fresh-project-result']);
    expect(busyRef.current).toBe(false);
  });
});

describe('AISS-N3B 模块 2：回环预览 URL 校验、iframe 最小权限与点选批注坐标/历史', () => {
  it('isSafeLoopbackPreviewUrl 仅允许 ^http://127.0.0.1:<valid-port>/?$ 并拒绝外网/越界/协议绕过', () => {
    expect(isSafeLoopbackPreviewUrl('http://127.0.0.1:41234')).toBe(true);
    expect(isSafeLoopbackPreviewUrl('http://127.0.0.1:8080/')).toBe(true);

    for (const bad of [
      null,
      undefined,
      '',
      'https://127.0.0.1:8080',
      'http://localhost:8080',
      'http://0.0.0.0:8080',
      'http://example.com:8080',
      'http://127.0.0.1:8080/index.html',
      'http://127.0.0.1:8080/?q=1',
      'http://127.0.0.1:0',
      'http://127.0.0.1:08080',
      'http://127.0.0.1:70000',
      'file:///etc/passwd',
      'javascript:alert(1)',
    ]) {
      expect(isSafeLoopbackPreviewUrl(bad), String(bad)).toBe(false);
    }
  });

  it('合法回环预览渲染最小权限 iframe；非法预览源被前端拦截不渲染 iframe；坐标与批注历史准确呈现', () => {
    const annotation: VisualAnnotation = {
      id: 'ann-demo-01',
      demoStage: 'demo_1_visual',
      pagePath: '/',
      selector: 'h1',
      elementText: '旧标题',
      boundingBox: { x: 120, y: 80, width: 140, height: 48 },
      comment: '把主标题改成光影瞬间摄影馆',
      createdAt: '2026-12-23T12:10:00.000Z',
      linkedTaskId: 'task-ann-1',
      resolvedCommitSha: SHA_2,
    };

    const okHtml = renderToStaticMarkup(
      createElement(NoviceDemoPage, {
        projectId: SAMPLE_PROJECT.id,
        projects: [SAMPLE_PROJECT],
        initialState: makeDemoState({ annotations: [annotation], linkedAnnotationIds: [annotation.id] }),
        onSelectProject: () => undefined,
        onChooseProject: () => undefined,
        onJumpToWizardStep6: () => undefined,
        onOpenTask: () => undefined,
      }),
    );

    expect(okHtml).toContain('data-testid="demo-preview-iframe"');
    expect(okHtml).toContain('src="http://127.0.0.1:41234"');
    expect(okHtml).toContain('sandbox="allow-scripts allow-forms"');
    expect(okHtml).not.toMatch(/allow-same-origin|allow-top-navigation|allow-popups/);
    expect(okHtml).toContain('data-testid="demo-annotations-list"');
    expect(okHtml).toContain('task-ann-1');
    expect(okHtml).toContain(SHA_2.slice(0, 7));

    // 非法 previewOrigin 必须拦截且不渲染 iframe
    const badOriginHtml = renderToStaticMarkup(
      createElement(NoviceDemoPage, {
        projectId: SAMPLE_PROJECT.id,
        projects: [SAMPLE_PROJECT],
        initialState: makeDemoState({
          preview: {
            active: true,
            port: 80,
            previewOrigin: 'https://evil.example.com',
            stage: 'demo_1_visual',
            honestyMeta: getDemoStageHonesty('demo_1_visual'),
          },
        }),
        onSelectProject: () => undefined,
        onChooseProject: () => undefined,
        onJumpToWizardStep6: () => undefined,
        onOpenTask: () => undefined,
      }),
    );
    expect(badOriginHtml).toContain('data-testid="demo-preview-url-blocked"');
    expect(badOriginHtml).not.toContain('<iframe');

    const point = computeRelativeBoundingBox(200, 100, 800, 400);
    expect(point.percentX).toBe(25);
    expect(point.percentY).toBe(25);
    expect(point.boundingBox.x).toBe(200);
    expect(point.boundingBox.y).toBe(100);
    expect(point.boundingBox.width).toBeGreaterThan(0);
    expect(point.boundingBox.height).toBeGreaterThan(0);
  });
});

describe('AISS-N3B 模块 3：DemoDiffCard Commit 快照对比与回滚二次确认防连点锁', () => {
  const snaps: DemoDiffSnapshot[] = [
    createDemoDiffSnapshot({
      id: 'snap-1',
      demoStage: 'demo_1_visual',
      beforeCommitSha: SHA_0,
      afterCommitSha: SHA_1,
      changedFiles: ['index.html', 'styles.css'],
      summary: '初始化生成 Demo 1：框架与视觉稿',
      annotationIds: [],
      createdAt: '2026-12-23T12:00:00.000Z',
    }),
    createDemoDiffSnapshot({
      id: 'snap-2',
      demoStage: 'demo_2_interactive',
      beforeCommitSha: SHA_1,
      afterCommitSha: SHA_2,
      changedFiles: ['index.html', 'app.js'],
      summary: '阶段切换至 Demo 2：交互流程稿',
      annotationIds: ['ann-demo-01'],
      createdAt: '2026-12-23T12:15:00.000Z',
    }),
  ];

  it('渲染真实 Commit SHA 对比、滑块、改动文件清单与新保存点回滚提示', () => {
    const html = renderToStaticMarkup(
      createElement(DemoDiffCard, {
        snapshots: snaps,
        allStagesMeta: listAllDemoStageHonesty(),
        currentCommitSha: SHA_2,
        lastRevertNotice: {
          targetSnapshotId: 'snap-2',
          revertedToBeforeSha: SHA_1,
          newHeadCommitSha: '4444444444444444444444444444444444444444',
        },
        onRevertSnapshot: () => undefined,
      }),
    );

    expect(html).toContain('data-testid="demo-diff-card"');
    expect(html).toContain('data-testid="demo-diff-slider"');
    expect(html).toContain(SHA_1.slice(0, 7));
    expect(html).toContain(SHA_2.slice(0, 7));
    expect(html).toContain('index.html');
    expect(html).toContain('app.js');
    expect(html).toContain('data-testid="demo-revert-trigger"');
    expect(html).toContain('data-testid="demo-revert-result"');
    expect(html).toContain('4444444');
  });

  it('runSafeRevertAction 未二次确认拒绝执行，已确认时同步拦截并发连点', async () => {
    const revertingRef = { current: false };
    let calls = 0;

    // 未进入二次确认拒绝
    const unconfirmed = await runSafeRevertAction({
      snapshotId: 'snap-2',
      confirmed: false,
      busy: false,
      reverting: false,
      revertingRef,
      onRevert: async () => {
        calls += 1;
      },
    });
    expect(unconfirmed).toBe(false);
    expect(calls).toBe(0);

    // 已确认且并行触发两次仅执行一次
    let release!: () => void;
    const first = runSafeRevertAction({
      snapshotId: 'snap-2',
      confirmed: true,
      busy: false,
      reverting: false,
      revertingRef,
      onRevert: () =>
        new Promise<void>((resolve) => {
          calls += 1;
          release = resolve;
        }),
    });
    const second = await runSafeRevertAction({
      snapshotId: 'snap-2',
      confirmed: true,
      busy: false,
      reverting: false,
      revertingRef,
      onRevert: async () => {
        calls += 1;
      },
    });
    expect(second).toBe(false);
    expect(calls).toBe(1);
    release();
    expect(await first).toBe(true);
    expect(revertingRef.current).toBe(false);
  });
});

describe('AISS-N3B 模块 4：DualTrackAcceptanceCard 双轨白话诊断、表单诚实提醒与发布锁死', () => {
  it('任一轨道未通过时强制禁用发布按钮并逐条展示阻断原因；开启表单时展示外网实测诚实提醒', () => {
    const failedAcceptance = buildDualTrackAcceptance(
      {
        status: 'failed',
        checkedCommitSha: SHA_2,
        checkedAt: '2026-12-23T12:20:00.000Z',
        items: [
          {
            category: 'build',
            label: '网页打包构建检查',
            status: 'passed',
            exitCode: 0,
            plainSummary: '构建通过。',
            plainSuggestion: null,
          },
          {
            category: 'test',
            label: '自动化功能自检',
            status: 'failed',
            exitCode: 1,
            plainSummary: '网站自检发现未达标项。',
            plainSuggestion: '请修复后重试。',
          },
          {
            category: 'a11y',
            label: '基础无障碍与可读性检查',
            status: 'passed',
            exitCode: 0,
            plainSummary: '无障碍达标。',
            plainSuggestion: null,
          },
          {
            category: 'security',
            label: '敏感凭证防泄漏扫描',
            status: 'passed',
            exitCode: 0,
            plainSummary: '未发现硬编码明文密钥。',
            plainSuggestion: null,
          },
        ],
        diagnostics: [
          {
            category: 'test',
            code: 'test_failed',
            title: '网站功能与结构自检未通过',
            plainReason: '系统在自动检查页面结构时发现未达标项。',
            plainSuggestion: '请补齐结构后重新点击运行机器验收。',
          },
        ],
      },
      {
        status: 'pending',
        confirmations: {
          layoutResponsive: true,
          coreFlow: false,
          copyAndAssets: false,
          annotationsResolved: false,
        },
        rejectedReason: null,
        contactFormEnabled: true,
        contactFormHonestyReminder: CONTACT_FORM_EMAIL_HONESTY_REMINDER,
        updatedAt: '2026-12-23T12:20:00.000Z',
      },
    );

    const blockers = collectPublishBlockers(failedAcceptance, 1);
    expect(blockers.length).toBeGreaterThanOrEqual(3);

    const html = renderToStaticMarkup(
      createElement(DualTrackAcceptanceCard, {
        acceptance: failedAcceptance,
        pendingAnnotationCount: 1,
        onRunMachineAcceptance: () => undefined,
        onUpdateUserConfirmations: () => undefined,
      }),
    );

    expect(html).toContain('data-testid="demo-machine-item-build"');
    expect(html).toContain('data-testid="demo-machine-item-test"');
    expect(html).toContain('data-testid="demo-machine-item-a11y"');
    expect(html).toContain('data-testid="demo-machine-item-security"');
    expect(html).toContain('data-testid="demo-machine-diagnostics"');
    expect(html).toContain('data-testid="demo-contact-honesty-reminder"');
    expect(html).toContain('需上线后外网实测真实邮箱收信');
    expect(html).toContain('data-testid="demo-publish-blockers"');
    expect(html).toMatch(/data-testid="demo-publish-btn"[^>]*disabled/);
    expect(html).not.toMatch(/at Object\.|TypeError:|SyntaxError:|node:internal/);
  });

  it('双轨全通过且处于 Demo 3 时解锁发布；Demo 1 / Demo 2 即使双轨全过仍按诚实阶段边界强锁发布', () => {
    const passed = makePassedAcceptance(false);
    expect(passed.publishUnlocked).toBe(true);
    expect(collectPublishBlockers(passed, 0, true)).toEqual([]);

    const htmlUnlocked = renderToStaticMarkup(
      createElement(DualTrackAcceptanceCard, {
        acceptance: passed,
        pendingAnnotationCount: 0,
        allowsPublishAttempt: true,
        onRunMachineAcceptance: () => undefined,
        onUpdateUserConfirmations: () => undefined,
      }),
    );

    expect(htmlUnlocked).toContain('data-unlocked="true"');
    expect(htmlUnlocked).not.toContain('data-testid="demo-publish-blockers"');
    expect(htmlUnlocked).not.toContain('data-testid="demo-contact-honesty-reminder"');
    expect(htmlUnlocked).not.toMatch(/data-testid="demo-publish-btn"[^>]*disabled/);

    // Demo 1 / Demo 2（allowsPublishAttempt=false）即使双轨均 passed 仍必须锁定发布并给出阶段阻断原因
    const stageBlockers = collectPublishBlockers(passed, 0, false);
    expect(stageBlockers.some((b) => b.includes('Demo 3'))).toBe(true);
    const htmlStageLocked = renderToStaticMarkup(
      createElement(NoviceDemoPage, {
        projectId: SAMPLE_PROJECT.id,
        projects: [SAMPLE_PROJECT],
        initialState: makeDemoState({
          currentStage: 'demo_2_interactive',
          acceptance: passed,
        }),
        onSelectProject: () => undefined,
        onChooseProject: () => undefined,
        onJumpToWizardStep6: () => undefined,
        onOpenTask: () => undefined,
      }),
    );
    expect(htmlStageLocked).toContain('data-testid="demo-publish-blockers"');
    expect(htmlStageLocked).toMatch(/data-testid="demo-publish-btn"[^>]*disabled/);
  });
});

describe('AISS-N3B 模块 5：主壳导航衔接与静态安全红线扫描', () => {
  it('Sidebar、BusinessPlanCard（已冻结）、Workbench 与 ProjectBoard 均提供站点 Demo 工作台入口', () => {
    const sideHtml = renderToStaticMarkup(
      createElement(Sidebar, {
        active: { kind: 'novice_demo' },
        collapsed: false,
        projects: [],
        needsDecisionCount: 0,
        hasAbnormalDecision: false,
        onToggleCollapse: () => undefined,
        onSelectWorkbench: () => undefined,
        onSelectNoviceSetup: () => undefined,
        onSelectNoviceWizard: () => undefined,
        onSelectNoviceDemo: () => undefined,
        onSelectProject: () => undefined,
        onOpenProject: () => undefined,
        onSelectSettings: () => undefined,
      }),
    );
    expect(sideHtml).toContain('data-testid="nav-novice-demo"');
    expect(sideHtml).toContain('站点 Demo 预览');

    const now = new Date('2026-12-23T12:00:00.000Z');
    let draft = createDefaultRequirementDraft(now);
    draft = applyRequirementDraftPatch(
      draft,
      validateRequirementDraftPatch({
        currentStep: 6,
        step1: {
          siteName: '光影瞬间摄影馆',
          oneLinePositioning: '极简人像展示',
          siteType: 'portfolio',
          coreGoals: ['展示作品'],
          targetVisitors: '摄影客户',
        },
        step2: {
          visitorRoles: ['潜在客户'],
          primaryDevices: ['mobile', 'desktop'],
          coreUserJourney: '首页浏览 → 留言',
        },
        step3: {
          pages: ['首页', '联系'],
          mustHaveFeatures: ['作品画廊'],
          outOfScope: ['支付'],
          acceptanceChecklist: ['排版完整'],
        },
        step4: {
          visualStyle: '极简暗黑',
          colorTone: 'dark',
          templateId: 'astro-portfolio-minimal',
        },
        step6: {
          assumptions: [
            { id: 'A1', statement: '首期展示站', confirmed: true },
            { id: 'A2', statement: '默认 Cloudflare Pages', confirmed: true },
          ],
        },
      }),
      now,
    );
    draft = {
      ...draft,
      step6: {
        ...draft.step6,
        status: 'approved',
        frozenVersion: 'v1.0',
        frozenAt: now.toISOString(),
        specJsonSha256: 'a'.repeat(64),
        specMdSha256: 'b'.repeat(64),
      },
    };
    const planHtml = renderToStaticMarkup(
      createElement(BusinessPlanCard, {
        draft,
        card: buildBusinessPlanCard(draft, findNoviceTemplate('astro-portfolio-minimal')),
        onUpdateStep6: () => undefined,
        onFreeze: () => undefined,
        onReopenForRevision: () => undefined,
        onOpenDemoStudio: () => undefined,
      }),
    );
    expect(planHtml).toContain('data-testid="plan-open-demo-studio"');
    expect(planHtml).toContain('下一步：进入站点 Demo 工作台');

    const emptyWb: WorkbenchView = {
      needsDecision: [],
      running: [],
      recentEnded: [],
      counts: { needsDecision: 0, running: 0, recentEnded: 0 },
      projects: [],
    };
    const wbHtml = renderToStaticMarkup(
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
        onOpenDemoStudio: () => undefined,
      }),
    );
    expect(wbHtml).toContain('data-testid="workbench-open-demo"');

    const boardHtml = renderToStaticMarkup(
      createElement(ProjectBoard, {
        project: {
          id: 'p1',
          name: 'photo-studio',
          path: '/photo-studio',
          isRepo: true,
          uncommitted: 0,
          savePoints: [],
          tasks: [],
        },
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
        onOpenDemoStudio: () => undefined,
        onRevealProject: () => undefined,
        onCloseProject: () => undefined,
        onOpenDisclosure: () => undefined,
      }),
    );
    expect(boardHtml).toContain('data-testid="project-open-demo"');
  });

  it('静态安全扫描：新增 3 个组件零 dangerouslySetInnerHTML、零硬编码外链、零宿主绝对路径与零非法颜色', () => {
    const root = path.resolve(import.meta.dirname, '..');
    for (const rel of [
      'src/renderer/NoviceDemoPage.tsx',
      'src/renderer/DemoDiffCard.tsx',
      'src/renderer/DualTrackAcceptanceCard.tsx',
    ]) {
      const src = fs.readFileSync(path.join(root, rel), 'utf8');
      expect(src, rel).not.toMatch(/dangerouslySetInnerHTML/);
      expect(src, rel).not.toMatch(/https?:\/\//i);
      expect(src, rel).not.toMatch(/\/Users\/|\/Volumes\/|\/home\/|[A-Z]:\\/);
      expect(src, rel).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\(/);
      expect(src, rel).not.toMatch(/allow-same-origin|allow-top-navigation|allow-popups/);
    }
  });
});
