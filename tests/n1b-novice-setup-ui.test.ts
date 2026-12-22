import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BUDGET_HONESTY_DISCLOSURE } from '../src/core/app/budget-guard.js';
import { BudgetGuardCard, submitBudgetGuardForm, validateBudgetDraft } from '../src/renderer/BudgetGuardCard.js';
import { EnvOnboarding } from '../src/renderer/EnvOnboarding.js';
import {
  NoviceSetupPage,
  resolveReadyDeepSeekProfile,
  runNoviceDeepSeekConnect,
} from '../src/renderer/NoviceSetupPage.js';
import { SettingsPage } from '../src/renderer/SettingsPage.js';
import { Sidebar } from '../src/renderer/Sidebar.js';
import { Workbench } from '../src/renderer/Workbench.js';
import type {
  BudgetGuardStatus,
  GlobalAiSettingsView,
  NoviceEnvSummary,
  ProviderProfileView,
} from '../src/renderer/api.js';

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

describe('AISS-N1B R2 定点回归：异步竞态、空态禁写、同帧防重入与陈旧缓存清理', () => {
  const readyProfile: ProviderProfileView = {
    id: 'deepseek_r2test01',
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
    last4: '9012',
    verifiedAt: '2026-12-22T00:00:00.000Z',
    toolCallingSupported: true,
    executorReady: true,
    toolWarning: null,
    unavailableReason: null,
  };

  function makeAiSettings(profiles: ProviderProfileView[]): GlobalAiSettingsView {
    return {
      codex: { available: false, statusLabel: '不可用', detail: '未安装' },
      claudeKey: { configured: false, available: false, last4: null, verifiedAt: null, unavailableReason: null },
      roles: { chief: 'codex', reviewer: 'none', claudeModel: 'claude-opus-5-5' },
      sameAiNotice: null,
      availableClaudeModels: ['claude-opus-5-5'],
      defaultExecutor: 'codex',
      providerProfiles: profiles,
    };
  }

  it('P1-1：onSaveDefaultExecutor 抛错时仍执行 onRefresh() 并展示部分失败提示；卸载后立即中止副作用', async () => {
    let refreshCalls = 0;
    let secretDraft = 'sk-ds-r2-9012';
    let connectError: string | null = null;
    let connectNotice: string | null = null;
    let connecting = false;
    let connectedProfile: ProviderProfileView | null = null;
    const connectingRef = { current: false };
    const mountedRef = { current: true };

    await runNoviceDeepSeekConnect({
      secretDraft,
      connecting,
      connectingRef,
      mountedRef,
      onSaveAndTestProvider: async () => ({
        ok: true,
        profile: readyProfile,
        message: '连接测试通过',
      }),
      onSaveDefaultExecutor: async () => {
        throw new Error('CAS 写入冲突');
      },
      onRefresh: async () => {
        refreshCalls += 1;
      },
      setConnecting: (v) => {
        connecting = v;
      },
      setConnectError: (v) => {
        connectError = v;
      },
      setConnectNotice: (v) => {
        connectNotice = v;
      },
      setSecretDraft: (v) => {
        secretDraft = v;
      },
      onProfileConnected: (p) => {
        connectedProfile = p;
      },
    });

    expect(refreshCalls).toBe(1);
    expect(secretDraft).toBe('');
    expect(connectedProfile).toEqual(readyProfile);
    expect(connectError).toContain('DeepSeek 已连通，但设为默认执行者失败');
    expect(connectError).toContain('CAS 写入冲突');
    expect(connectNotice).toBeNull();
    expect(connecting).toBe(false);
    expect(connectingRef.current).toBe(false);

    // 卸载防护：saveAndTestProvider 挂起期间组件卸载，决议后不再调用 onSaveDefaultExecutor / onRefresh / setState
    let resolveProvider!: (v: { ok: true; profile: ProviderProfileView; message: string }) => void;
    const pendingProvider = new Promise<{ ok: true; profile: ProviderProfileView; message: string }>((r) => {
      resolveProvider = r;
    });
    let unmountExecCalls = 0;
    let unmountRefreshCalls = 0;
    let postUnmountSetCalls = 0;
    const unmountMountedRef = { current: true };
    const unmountConnectingRef = { current: false };

    const flow = runNoviceDeepSeekConnect({
      secretDraft: 'sk-ds-unmount-1234',
      connecting: false,
      connectingRef: unmountConnectingRef,
      mountedRef: unmountMountedRef,
      onSaveAndTestProvider: () => pendingProvider,
      onSaveDefaultExecutor: async () => {
        unmountExecCalls += 1;
        return makeAiSettings([readyProfile]);
      },
      onRefresh: async () => {
        unmountRefreshCalls += 1;
      },
      setConnecting: () => {
        if (!unmountMountedRef.current) postUnmountSetCalls += 1;
      },
      setConnectError: () => {
        if (!unmountMountedRef.current) postUnmountSetCalls += 1;
      },
      setConnectNotice: () => {
        if (!unmountMountedRef.current) postUnmountSetCalls += 1;
      },
      setSecretDraft: () => {
        if (!unmountMountedRef.current) postUnmountSetCalls += 1;
      },
      onProfileConnected: () => {
        if (!unmountMountedRef.current) postUnmountSetCalls += 1;
      },
    });

    unmountMountedRef.current = false;
    resolveProvider({ ok: true, profile: readyProfile, message: 'ok' });
    await flow;

    expect(unmountExecCalls).toBe(0);
    expect(unmountRefreshCalls).toBe(0);
    expect(postUnmountSetCalls).toBe(0);
    expect(unmountConnectingRef.current).toBe(false);
  });

  it('P1-2：BudgetGuardCard 在 budget === null 时所有输入与提交控件均 disabled，且点击提交不触发 onSave', async () => {
    let saveCalls = 0;
    const onSave = async () => {
      saveCalls += 1;
      return makeBudget({ enabled: true });
    };

    const htmlNullWithSave = renderToStaticMarkup(
      createElement(BudgetGuardCard, {
        budget: null,
        onSave,
      }),
    );

    for (const testId of [
      'budget-enabled-toggle',
      'budget-limit-cny',
      'budget-limit-requests',
      'budget-save-button',
    ]) {
      const tagMatch = htmlNullWithSave.match(new RegExp(`<[^>]*data-testid="${testId}"[^>]*>`));
      expect(tagMatch, `应渲染 ${testId}`).not.toBeNull();
      expect(tagMatch![0], `${testId} 在 budget === null 时必须 disabled`).toMatch(/\bdisabled(?:="")?\b/);
    }

    const dirtyRef = { current: false };
    const savingRef = { current: false };
    await submitBudgetGuardForm({
      budget: null,
      onSave,
      saving: false,
      savingRef,
      dirtyRef,
      enabledDraft: false,
      limitCnyDraft: '30',
      limitRequestsDraft: '',
      setSaving: () => undefined,
      setErrorField: () => undefined,
      setErrorMsg: () => undefined,
      setSavedMsg: () => undefined,
      setEnabledDraft: () => undefined,
      setLimitCnyDraft: () => undefined,
      setLimitRequestsDraft: () => undefined,
    });

    expect(saveCalls).toBe(0);
    expect(dirtyRef.current).toBe(false);
    expect(savingRef.current).toBe(false);
  });

  it('P2-1：NoviceSetupPage 连续同帧双击仅触发一次 onSaveAndTestProvider，且 aiSettings 刷新后不再回退陈旧 lastConnectedProfile', async () => {
    let providerCalls = 0;
    let resolveFirst!: (v: { ok: true; profile: ProviderProfileView; message: string }) => void;
    const firstPromise = new Promise<{ ok: true; profile: ProviderProfileView; message: string }>((r) => {
      resolveFirst = r;
    });
    const connectingRef = { current: false };
    const mountedRef = { current: true };
    const baseSettings = makeAiSettings([]);
    const lastConnectedBox: {
      current: { profile: ProviderProfileView; aiSettingsSnapshot: GlobalAiSettingsView | null } | null;
    } = { current: null };

    const makeCtx = () => ({
      secretDraft: 'sk-ds-dblclick-9012',
      connecting: false, // 模拟同帧 React 尚未 commit 重渲染时的旧 state
      connectingRef,
      mountedRef,
      onSaveAndTestProvider: () => {
        providerCalls += 1;
        return firstPromise;
      },
      onSaveDefaultExecutor: async () => makeAiSettings([readyProfile]),
      onRefresh: async () => undefined,
      setConnecting: () => undefined,
      setConnectError: () => undefined,
      setConnectNotice: () => undefined,
      setSecretDraft: () => undefined,
      onProfileConnected: (profile: ProviderProfileView) => {
        lastConnectedBox.current = { profile, aiSettingsSnapshot: baseSettings };
      },
    });

    const p1 = runNoviceDeepSeekConnect(makeCtx());
    const p2 = runNoviceDeepSeekConnect(makeCtx());
    expect(providerCalls).toBe(1);

    resolveFirst({ ok: true, profile: readyProfile, message: 'ok' });
    await Promise.all([p1, p2]);
    expect(providerCalls).toBe(1);
    expect(connectingRef.current).toBe(false);
    expect(lastConnectedBox.current).not.toBeNull();

    // aiSettings 尚未刷新（同一快照引用）时可短暂兜底
    const snap = lastConnectedBox.current!;
    const activeBeforeRefresh = snap.aiSettingsSnapshot === baseSettings ? snap.profile : null;
    expect(resolveReadyDeepSeekProfile(baseSettings, activeBeforeRefresh)).toEqual(readyProfile);

    // aiSettings 刷新为已删除/失效配置的新快照后，不再回退陈旧 lastConnectedProfile
    const refreshedSettings = makeAiSettings([
      { ...readyProfile, available: false, executorReady: false, unavailableReason: '密钥已失效' },
    ]);
    const activeAfterRefresh = snap.aiSettingsSnapshot === refreshedSettings ? snap.profile : null;
    expect(activeAfterRefresh).toBeNull();
    expect(resolveReadyDeepSeekProfile(refreshedSettings, activeAfterRefresh)).toBeNull();

    const noopAsync = async () => {
      throw new Error('unused');
    };
    const htmlAfterRefresh = renderToStaticMarkup(
      createElement(NoviceSetupPage, {
        summary: makeNoviceSummary(false),
        aiSettings: refreshedSettings,
        budget: makeBudget(),
        onRefresh: () => undefined,
        onSwitchToPro: () => undefined,
        onOpenAdvancedSettings: () => undefined,
        onSaveAndTestProvider: noopAsync,
        onSaveDefaultExecutor: noopAsync,
        onSaveBudget: noopAsync,
      }),
    );
    expect(htmlAfterRefresh).not.toContain('data-testid="novice-deepseek-connected"');
  });
});
