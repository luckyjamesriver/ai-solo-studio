import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BUDGET_HONESTY_DISCLOSURE } from '../src/core/app/budget-guard.js';
import { BudgetGuardCard, validateBudgetDraft } from '../src/renderer/BudgetGuardCard.js';
import { EnvOnboarding } from '../src/renderer/EnvOnboarding.js';
import { NoviceSetupPage } from '../src/renderer/NoviceSetupPage.js';
import { SettingsPage } from '../src/renderer/SettingsPage.js';
import { Sidebar } from '../src/renderer/Sidebar.js';
import { Workbench } from '../src/renderer/Workbench.js';
import type { BudgetGuardStatus, GlobalAiSettingsView, NoviceEnvSummary } from '../src/renderer/api.js';

function makeBudget(overrides: Partial<BudgetGuardStatus> = {}): BudgetGuardStatus {
  return {
    enabled: false,
    monthlyLimitCny: 30,
    monthlyRequestLimit: null,
    warnThresholdRatio: 0.8,
    monthKey: '2026-12',
    spentEstimateCny: 0,
    requestCount: 0,
    updatedAt: '2026-12-22T00:00:00.000Z',
    disclosure: BUDGET_HONESTY_DISCLOSURE,
    limitReached: false,
    warningActive: false,
    warningMessage: null,
    ...overrides,
  };
}

function makeNoviceSummary(ready: boolean): NoviceEnvSummary {
  return {
    readyForNovice: ready,
    primaryChannel: {
      id: 'deepseek',
      configured: ready,
      ready,
      label: 'DeepSeek（deepseek-chat）',
      defaultModel: 'deepseek-chat',
    },
    tiers: {
      typeA: {
        state: 'pass',
        tools: [
          { id: 'git', label: 'Git', state: 'pass', source: 'bundled', version: '2.47.0' },
          { id: 'node', label: 'Node.js', state: 'pass', source: 'host', version: '26.15.1' },
          { id: 'npm', label: 'npm', state: 'pass', source: 'none', advice: '请检查 npm' },
        ],
        system: {
          platform: 'darwin',
          arch: 'arm64',
          osRelease: '24.3.0',
          diskFreeBytes: 20 * 1024 * 1024 * 1024,
          diskStatus: 'pass',
          diskNote: '磁盘可用空间充足（剩余 20.0 GB）。',
          previewPorts: {
            range: [4321, 4330],
            availablePort: 4321,
            status: 'pass',
            note: '本机预览端口 4321 可用（探测范围 4321–4330）。',
          },
        },
        advice: [],
      },
      typeB: {
        platformSupport: {
          supported: true,
          state: 'pass',
          platform: 'darwin',
          arch: 'arm64',
          osRelease: '24.3.0',
          reason: '当前设备为受支持的 macOS Apple Silicon，可按需受控校验并接入外部 AI CLI。',
        },
        sha256VerificationReady: true,
        installedExternalClis: 0,
        note: '外部 AI CLI 为高级可选项，新手推荐直接使用云端 DeepSeek 通道。',
      },
      typeC: {
        state: ready ? 'pass' : 'fail',
        primaryChannel: {
          id: 'deepseek',
          configured: ready,
          ready,
          label: 'DeepSeek（deepseek-chat）',
          defaultModel: 'deepseek-chat',
        },
        readyChannelCount: ready ? 1 : 0,
        advancedConfiguredCount: 0,
        note: ready
          ? '默认主选通道 DeepSeek（deepseek-chat）已连接并验证通过。'
          : '尚未配置可用的云端 AI 通道，推荐优先接入 DeepSeek（deepseek-chat）并完成连通测试。',
      },
    },
    guidance: ready
      ? ['基础运行环境与 AI 通道均已就绪，可以开始新手建站向导。']
      : ['尚未配置可用的云端 AI 通道，推荐优先接入 DeepSeek（deepseek-chat）并完成连通测试。'],
    checkedAt: '2026-12-22T00:00:00.000Z',
  };
}

describe('AISS-N1B 模块 A：BudgetGuardCard 校验与 SSR 诚实展示', () => {
  it('validateBudgetDraft 接受合法金额与可选正整数次数，拒绝 0 / 负数 / 小数次数 / 越界值', () => {
    expect(validateBudgetDraft(true, '0.01', '')).toEqual({
      ok: true,
      patch: { enabled: true, monthlyLimitCny: 0.01, monthlyRequestLimit: null },
    });
    expect(validateBudgetDraft(true, '58.5', '200')).toEqual({
      ok: true,
      patch: { enabled: true, monthlyLimitCny: 58.5, monthlyRequestLimit: 200 },
    });

    for (const badCny of ['', '   ', '0', '-5', '0.001', '100001', 'abc']) {
      const res = validateBudgetDraft(true, badCny, '');
      expect(res.ok, `badCny=${badCny}`).toBe(false);
      if (!res.ok) expect(res.field).toBe('cny');
    }

    for (const badReq of ['0', '-1', '1.5', 'abc', '1000001']) {
      const res = validateBudgetDraft(true, '30', badReq);
      expect(res.ok, `badReq=${badReq}`).toBe(false);
      if (!res.ok) expect(res.field).toBe('requests');
    }
  });

  it('BudgetGuardCard 强制展示诚实边界声明，并如实渲染未启用 / 告警 / 熔断状态', () => {
    const htmlOff = renderToStaticMarkup(createElement(BudgetGuardCard, { budget: makeBudget() }));
    expect(htmlOff).toContain('data-testid="budget-enabled-toggle"');
    expect(htmlOff).toContain('data-testid="budget-limit-cny"');
    expect(htmlOff).toContain('data-testid="budget-limit-requests"');
    expect(htmlOff).toContain('data-testid="budget-save-button"');
    expect(htmlOff).toContain('data-testid="budget-honesty-disclosure"');
    expect(htmlOff).toContain(BUDGET_HONESTY_DISCLOSURE);
    expect(htmlOff).toContain('2026-12');
    expect(htmlOff).toContain('未启用');

    const htmlWarn = renderToStaticMarkup(
      createElement(BudgetGuardCard, {
        budget: makeBudget({
          enabled: true,
          spentEstimateCny: 25,
          requestCount: 42,
          warningActive: true,
          warningMessage: '本月本地预算已使用约 83%。',
        }),
      }),
    );
    expect(htmlWarn).toContain('接近上限');
    expect(htmlWarn).toContain('¥25.00');
    expect(htmlWarn).toContain('42 次');
    expect(htmlWarn).toContain('本月本地预算已使用约 83%。');

    const htmlTripped = renderToStaticMarkup(
      createElement(BudgetGuardCard, {
        budget: makeBudget({
          enabled: true,
          spentEstimateCny: 30,
          limitReached: true,
          warningActive: true,
          warningMessage: '已触达本月预算上限。',
        }),
      }),
    );
    expect(htmlTripped).toContain('已熔断');
    expect(htmlTripped).toContain('data-testid="budget-warning-banner"');
    expect(htmlTripped).toContain(BUDGET_HONESTY_DISCLOSURE);

    const htmlNull = renderToStaticMarkup(createElement(BudgetGuardCard, { budget: null }));
    expect(htmlNull).toContain('data-testid="budget-honesty-disclosure"');
    expect(htmlNull).toContain(BUDGET_HONESTY_DISCLOSURE);
  });
});

describe('AISS-N1B 模块 B & C：NoviceSetupPage 与双入口渲染', () => {
  const noopAsync = async () => {
    throw new Error('unused');
  };

  it('NoviceSetupPage 在未就绪与就绪态均准确渲染三类体检、DeepSeek 3 步指引、默认折叠高级区与预算卡片', () => {
    const htmlNotReady = renderToStaticMarkup(
      createElement(NoviceSetupPage, {
        summary: makeNoviceSummary(false),
        aiSettings: null,
        budget: makeBudget(),
        onRefresh: () => undefined,
        onSwitchToPro: () => undefined,
        onOpenAdvancedSettings: () => undefined,
        onSaveAndTestProvider: noopAsync,
        onSaveDefaultExecutor: noopAsync,
        onSaveBudget: noopAsync,
      }),
    );
    expect(htmlNotReady).toContain('data-testid="novice-setup-page"');
    expect(htmlNotReady).toContain('data-testid="novice-switch-pro"');
    expect(htmlNotReady).toContain('data-testid="novice-refresh-env"');
    expect(htmlNotReady).toContain('data-testid="novice-ready-banner"');
    expect(htmlNotReady).toContain('data-ready="false"');
    expect(htmlNotReady).toContain('还需完成以下准备');
    expect(htmlNotReady).toContain('应用内置便携');
    expect(htmlNotReady).toContain('本机已安装');
    expect(htmlNotReady).toContain('未找到');
    expect(htmlNotReady).toContain('磁盘可用空间充足');
    expect(htmlNotReady).toContain('本机预览端口 4321 可用');
    expect(htmlNotReady).toContain('SHA-256');
    expect(htmlNotReady).toContain('https://platform.deepseek.com');
    expect(htmlNotReady).toContain('type="password"');
    expect(htmlNotReady).toContain('data-testid="novice-deepseek-key"');
    expect(htmlNotReady).toContain('data-testid="novice-deepseek-connect"');
    expect(htmlNotReady).toContain('data-testid="novice-advanced-ai"');
    expect(htmlNotReady).toContain('data-testid="novice-open-advanced-settings"');
    expect(htmlNotReady).toContain('data-testid="budget-honesty-disclosure"');
    // Type B 与高级 AI 折叠区默认不含 open 属性
    expect(htmlNotReady).not.toMatch(/<details[^>]*open[^>]*data-testid="novice-tier-b"/);
    expect(htmlNotReady).not.toMatch(/<details[^>]*data-testid="novice-tier-b"[^>]*open/);
    expect(htmlNotReady).not.toMatch(/<details[^>]*data-testid="novice-advanced-ai"[^>]*open/);

    const readyAiSettings: GlobalAiSettingsView = {
      codex: { available: false, statusLabel: '不可用', detail: '未安装' },
      claudeKey: { configured: false, available: false, last4: null, verifiedAt: null, unavailableReason: null },
      roles: { chief: 'codex', reviewer: 'none', claudeModel: 'claude-opus-5-5' },
      sameAiNotice: null,
      availableClaudeModels: ['claude-opus-5-5'],
      defaultExecutor: 'api:deepseek_12345678',
      providerProfiles: [
        {
          id: 'deepseek_12345678',
          presetId: 'deepseek',
          presetName: 'DeepSeek',
          label: 'DeepSeek · deepseek-chat',
          protocol: 'openai_compat',
          endpoint: 'https://api.deepseek.com',
          endpointOrigin: 'https://api.deepseek.com',
          officialEndpoint: true,
          model: 'deepseek-chat',
          requiresKey: true,
          configured: true,
          available: true,
          last4: '7788',
          verifiedAt: '2026-12-22T00:00:00.000Z',
          toolCallingSupported: true,
          executorReady: true,
          toolWarning: null,
          unavailableReason: null,
        },
      ],
    };

    const htmlReady = renderToStaticMarkup(
      createElement(NoviceSetupPage, {
        summary: makeNoviceSummary(true),
        aiSettings: readyAiSettings,
        budget: makeBudget({ enabled: true, monthlyLimitCny: 50 }),
        onRefresh: () => undefined,
        onSwitchToPro: () => undefined,
        onOpenAdvancedSettings: () => undefined,
        onSaveAndTestProvider: noopAsync,
        onSaveDefaultExecutor: noopAsync,
        onSaveBudget: noopAsync,
      }),
    );
    expect(htmlReady).toContain('data-ready="true"');
    expect(htmlReady).toContain('环境已就绪，AI 已连接');
    expect(htmlReady).toContain('DeepSeek（deepseek-chat）已连接');
    expect(htmlReady).toContain('尾号 7788');
  });

  it('Sidebar、Workbench、EnvOnboarding 与 SettingsPage 均正确串联入口与预算卡片复用', () => {
    const sidebarHtml = renderToStaticMarkup(
      createElement(Sidebar, {
        active: { kind: 'novice_setup' },
        collapsed: false,
        projects: [],
        needsDecisionCount: 0,
        hasAbnormalDecision: false,
        onToggleCollapse: () => undefined,
        onSelectWorkbench: () => undefined,
        onSelectNoviceSetup: () => undefined,
        onSelectProject: () => undefined,
        onOpenProject: () => undefined,
        onSelectSettings: () => undefined,
      }),
    );
    expect(sidebarHtml).toContain('data-testid="nav-novice-setup"');
    expect(sidebarHtml).toContain('class="nav on"');

    const wbHtml = renderToStaticMarkup(
      createElement(Workbench, {
        workbench: {
          needsDecision: [],
          running: [],
          recentEnded: [],
          counts: { needsDecision: 0, running: 0, recentEnded: 0 },
          projects: [],
        },
        recent: [],
        filterProjectId: 'all',
        notice: null,
        error: null,
        pendingInit: null,
        onFilterChange: () => undefined,
        onAction: () => undefined,
        onOpenProject: () => undefined,
        onOpenRecent: () => undefined,
        onNewTask: () => undefined,
        onInitConsent: () => undefined,
        onEnterNoviceMode: () => undefined,
      }),
    );
    expect(wbHtml).toContain('data-testid="enter-novice-mode"');

    const onboardingHtml = renderToStaticMarkup(
      createElement(EnvOnboarding, {
        env: null,
        notice: null,
        error: null,
        onRefresh: () => undefined,
        onContinue: () => undefined,
        onEnterNoviceMode: () => undefined,
      }),
    );
    expect(onboardingHtml).toContain('data-testid="enter-novice-mode"');

    const settingsHtml = renderToStaticMarkup(
      createElement(SettingsPage, {
        tab: 'ai',
        disc: null,
        env: null,
        budgetGuard: makeBudget({ enabled: true, monthlyLimitCny: 66 }),
        error: null,
        onTabChange: () => undefined,
        onShowDisclosure: () => undefined,
        onRefreshEnv: () => undefined,
      }),
    );
    expect(settingsHtml).toContain('data-testid="budget-guard-card"');
    expect(settingsHtml).toContain('settings-span-all');
    expect(settingsHtml).toContain(BUDGET_HONESTY_DISCLOSURE);
  });
});
