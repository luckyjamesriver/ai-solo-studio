import { afterEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findExecutable, resolveHostTools, resolveTool } from '../src/core/env/path.js';
import { runHealthCheck, type HealthItem, type Layers } from '../src/core/env/health.js';
import {
  buildNoviceEnvSummary,
  checkExternalCliPlatformSupport,
  verifySha256File,
} from '../src/core/env/runtime-tiers.js';
import { AppStore } from '../src/core/app/app-store.js';
import {
  BUDGET_HONESTY_DISCLOSURE,
  BudgetGuard,
  validateBudgetGuardPatch,
} from '../src/core/app/budget-guard.js';
import { callProviderModel } from '../src/core/executor/api/client.js';
import { ClaudeApiThinker } from '../src/core/thinking/claude-api.js';
import { RecordStore } from '../src/core/persistence/index.js';

const tmpDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tmpDirs.push(dir);
  return dir;
}

function makeExecutable(dir: string, name: string, content = '#!/bin/sh\necho ok\n'): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, content, { mode: 0o755 });
  fs.chmodSync(file, 0o755);
  return file;
}

function makeLayers(state: 'pass' | 'fail' | 'unknown'): Layers {
  return {
    installed: { state },
    starts: { state },
    compatible: { state: 'na' },
    loggedIn: { state: 'na' },
    secured: { state: 'na' },
  };
}

function makeHealthItem(
  id: 'git' | 'node' | 'npm',
  overall: 'pass' | 'fail' | 'unknown',
  foundVia: 'bundled' | 'path' | 'fallback' | null = 'path',
): HealthItem {
  return {
    id,
    label: id === 'node' ? 'Node.js' : id === 'git' ? 'Git' : 'npm',
    layers: makeLayers(overall),
    overall,
    foundVia,
    ...(overall === 'pass' ? { version: '1.0.0' } : { advice: `请修复 ${id}` }),
  };
}

afterEach(async () => {
  await RecordStore.closeAll().catch(() => undefined);
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('AISS-N1A 模块 A：便携二进制解析与三类运行环境体检', () => {
  it('bundledBinDir 优先解析为 via: bundled，缺失时平滑回退 path / fallback，且绝不污染 process.env.PATH', async () => {
    const bundledDir = makeTempDir('aiss-n1a-bundled-');
    const pathDir = makeTempDir('aiss-n1a-path-');
    const fallbackDir = makeTempDir('aiss-n1a-fallback-');

    const bundledTool = makeExecutable(bundledDir, 'mytool');
    const pathTool = makeExecutable(pathDir, 'mytool');
    const fallbackOnlyTool = makeExecutable(fallbackDir, 'onlyfallback');

    const originalPath = process.env.PATH;

    // 1. bundledBinDir 命中时优先返回 via: 'bundled'
    const resBundled = await resolveTool('mytool', {
      bundledBinDir: bundledDir,
      pathEnv: pathDir,
      candidates: [fallbackDir],
    });
    expect(resBundled).not.toBeNull();
    expect(resBundled!.via).toBe('bundled');
    expect(resBundled!.realPath).toBe(bundledTool);

    // 2. bundledBinDir 缺失目标时回退到 path
    const resPath = await resolveTool('mytool', {
      bundledBinDir: makeTempDir('aiss-n1a-empty-'),
      pathEnv: pathDir,
      candidates: [fallbackDir],
    });
    expect(resPath).not.toBeNull();
    expect(resPath!.via).toBe('path');
    expect(resPath!.realPath).toBe(pathTool);

    // 3. bundledBinDir 与 path 均缺失时回退到 fallback
    const resFallback = await resolveHostTools(['onlyfallback'], {
      bundledBinDir: bundledDir,
      pathEnv: pathDir,
      candidates: [fallbackDir],
    });
    expect(resFallback.tools.onlyfallback?.via).toBe('fallback');
    expect(resFallback.tools.onlyfallback?.realPath).toBe(fallbackOnlyTool);
    expect(resFallback.supplementalDirs).toEqual([fallbackDir]);

    // 4. process.env.PATH 零污染
    expect(process.env.PATH).toBe(originalPath);
  });

  it('findExecutable（P2-1）：拒绝空名、相对穿越（../node）与含路径分隔符（a/b）的非法工具名', async () => {
    const parentDir = makeTempDir('aiss-n1a-traversal-');
    const childDir = path.join(parentDir, 'bin');
    fs.mkdirSync(childDir);
    makeExecutable(parentDir, 'node');
    makeExecutable(childDir, 'valid');
    fs.mkdirSync(path.join(childDir, 'a'));
    makeExecutable(path.join(childDir, 'a'), 'b');

    expect(await findExecutable(childDir, 'valid')).not.toBeNull();
    expect(await findExecutable(childDir, '../node')).toBeNull();
    expect(await findExecutable(childDir, 'a/b')).toBeNull();
    expect(await findExecutable(childDir, 'a\\b')).toBeNull();
    expect(await findExecutable(childDir, '..')).toBeNull();
    expect(await findExecutable(childDir, '.')).toBeNull();
    expect(await findExecutable(childDir, '')).toBeNull();
  });

  it('verifySha256File：正确匹配（含大小写规范化）、篡改字节 fail-closed、非法 hex 长度拒绝', async () => {
    const dir = makeTempDir('aiss-n1a-sha-');
    const binPath = path.join(dir, 'adapter.bin');
    const payload = Buffer.from('ai-solo-studio-verified-payload-v1');
    fs.writeFileSync(binPath, payload);
    const expected = crypto.createHash('sha256').update(payload).digest('hex');

    // 正确匹配（支持大写输入规范化）
    const okLower = await verifySha256File(binPath, expected);
    expect(okLower).toEqual({ ok: true, actualSha256: expected });
    const okUpper = await verifySha256File(binPath, expected.toUpperCase());
    expect(okUpper).toEqual({ ok: true, actualSha256: expected });

    // 篡改单字节必须 fail-closed
    const tampered = Buffer.from(payload);
    tampered[0] = tampered[0]! ^ 0xff;
    fs.writeFileSync(binPath, tampered);
    const mismatch = await verifySha256File(binPath, expected);
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.reason).toBe('hash_mismatch');
    }

    // 非法 hex 长度或非十六进制字符立即拒绝
    for (const bad of ['', 'abc123', 'z'.repeat(64), expected.slice(0, 63), `${expected}0`]) {
      const res = await verifySha256File(binPath, bad);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.reason).toBe('invalid_expected_hash');
    }

    // 不存在的文件安全报错
    const missing = await verifySha256File(path.join(dir, 'nope.bin'), expected);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.reason).toBe('file_unreadable');
  });

  it('checkExternalCliPlatformSupport：放行 macOS Apple Silicon，明确拦截不支持的平台与旧版本', () => {
    const ok = checkExternalCliPlatformSupport('darwin', 'arm64', '24.3.0');
    expect(ok.supported).toBe(true);
    expect(ok.state).toBe('pass');

    const intelMac = checkExternalCliPlatformSupport('darwin', 'x64', '24.3.0');
    expect(intelMac.supported).toBe(false);
    expect(intelMac.state).toBe('fail');
    expect(intelMac.reason).toContain('Apple Silicon');

    const oldMac = checkExternalCliPlatformSupport('darwin', 'arm64', '20.6.0');
    expect(oldMac.supported).toBe(false);
    expect(oldMac.state).toBe('fail');
    expect(oldMac.reason).toContain('macOS 13');

    const unknownRelease = checkExternalCliPlatformSupport('darwin', 'arm64', 'unknown');
    expect(unknownRelease.supported).toBe(false);
    expect(unknownRelease.state).toBe('unknown');

    const win = checkExternalCliPlatformSupport('win32', 'x64', '10.0.22631');
    expect(win.supported).toBe(false);
    expect(win.state).toBe('fail');
    expect(win.reason).toContain('Windows');

    const linux = checkExternalCliPlatformSupport('linux', 'x64', '6.8.0');
    expect(linux.supported).toBe(false);
    expect(linux.state).toBe('fail');
  });

  it('NoviceEnvSummary：在缺工具 / 未配 AI / 已配 DeepSeek / 配置不可读四种状态下诚实聚合', async () => {
    const okDisk = async () => 10 * 1024 * 1024 * 1024;
    const okPort = async (range: readonly [number, number]) => ({
      range,
      availablePort: 4321,
      status: 'pass' as const,
      note: '端口 4321 可用',
    });

    // 1. 缺工具（git fail）即使已配 DeepSeek 也绝不为 readyForNovice
    const missingTool = await buildNoviceEnvSummary({
      healthItems: [
        makeHealthItem('git', 'fail', null),
        makeHealthItem('node', 'pass', 'bundled'),
        makeHealthItem('npm', 'pass', 'bundled'),
      ],
      providerProfiles: [{ presetId: 'deepseek', configured: true, available: true, executorReady: true }],
      platform: 'darwin',
      arch: 'arm64',
      osRelease: '24.3.0',
      diskProbe: okDisk,
      portProbe: okPort,
    });
    expect(missingTool.readyForNovice).toBe(false);
    expect(missingTool.tiers.typeA.state).toBe('fail');
    expect(missingTool.tiers.typeA.tools.find((t) => t.id === 'node')?.source).toBe('bundled');
    expect(missingTool.primaryChannel.configured).toBe(true);

    // 2. 工具全 pass，但未配 AI → readyForNovice: false
    const noAi = await buildNoviceEnvSummary({
      healthItems: [
        makeHealthItem('git', 'pass', 'path'),
        makeHealthItem('node', 'pass', 'path'),
        makeHealthItem('npm', 'pass', 'path'),
      ],
      providerProfiles: [],
      platform: 'darwin',
      arch: 'arm64',
      osRelease: '24.3.0',
      diskProbe: okDisk,
      portProbe: okPort,
    });
    expect(noAi.readyForNovice).toBe(false);
    expect(noAi.tiers.typeA.state).toBe('pass');
    expect(noAi.tiers.typeC.state).toBe('fail');
    expect(noAi.primaryChannel.id).toBe('deepseek');
    expect(noAi.primaryChannel.configured).toBe(false);

    // 3. 工具全 pass + 已配且验证通过 DeepSeek（另有高级通道）→ readyForNovice: true
    const allReady = await buildNoviceEnvSummary({
      healthItems: [
        makeHealthItem('git', 'pass', 'bundled'),
        makeHealthItem('node', 'pass', 'bundled'),
        makeHealthItem('npm', 'pass', 'bundled'),
      ],
      providerProfiles: [
        { presetId: 'deepseek', configured: true, available: true, executorReady: true },
        { presetId: 'openai', configured: true, available: true, executorReady: true },
      ],
      platform: 'darwin',
      arch: 'arm64',
      osRelease: '24.3.0',
      diskProbe: okDisk,
      portProbe: okPort,
    });
    expect(allReady.readyForNovice).toBe(true);
    expect(allReady.primaryChannel.configured).toBe(true);
    expect(allReady.primaryChannel.ready).toBe(true);
    expect(allReady.tiers.typeC.advancedConfiguredCount).toBe(1);
    expect(allReady.tiers.typeC.readyChannelCount).toBe(2);

    // 4. 工具或配置为 unknown 时绝不标为就绪
    const unknownState = await buildNoviceEnvSummary({
      healthItems: [
        makeHealthItem('git', 'unknown', null),
        makeHealthItem('node', 'pass', 'path'),
        makeHealthItem('npm', 'pass', 'path'),
      ],
      providerProfiles: null,
      platform: 'darwin',
      arch: 'arm64',
      osRelease: '24.3.0',
      diskProbe: async () => null,
      portProbe: okPort,
    });
    expect(unknownState.readyForNovice).toBe(false);
    expect(unknownState.tiers.typeA.state).toBe('unknown');
    expect(unknownState.tiers.typeA.system.diskStatus).toBe('unknown');
    expect(unknownState.tiers.typeC.state).toBe('unknown');
  });

  it('P0-1 联调回归：真实 runHealthCheck({ projectDir: null }) 传入 buildNoviceEnvSummary 时，无项目不阻断就绪、开项目遇 node.compatible=unknown 则阻断', async () => {
    const tools = await resolveHostTools(['git', 'node', 'npm']);
    const healthReport = await runHealthCheck({
      tools,
      processPath: process.env.PATH ?? '',
      projectDir: null,
      executor: 'codex',
      codex: null,
      verifiedCodexVersion: '0.0.0',
    });
    const nodeItem = healthReport.items.find((i) => i.id === 'node');
    expect(nodeItem?.layers.installed.state).toBe('pass');
    expect(nodeItem?.layers.starts.state).toBe('pass');
    expect(nodeItem?.layers.compatible.state).toBe('unknown');
    expect(nodeItem?.overall).toBe('unknown');

    const okDisk = async () => 10 * 1024 * 1024 * 1024;
    const okPort = async (range: readonly [number, number]) => ({
      range,
      availablePort: 4321,
      status: 'pass' as const,
      note: '端口 4321 可用',
    });
    const deepseekReady = [{ presetId: 'deepseek', configured: true, available: true, executorReady: true }];

    // 无已打开项目（新手首次引导常态）→ readyForNovice 必须为 true
    const withoutProject = await buildNoviceEnvSummary({
      healthItems: healthReport.items,
      providerProfiles: deepseekReady,
      projectOpen: false,
      platform: 'darwin',
      arch: 'arm64',
      osRelease: '24.3.0',
      diskProbe: okDisk,
      portProbe: okPort,
    });
    expect(withoutProject.tiers.typeA.state).toBe('pass');
    expect(withoutProject.readyForNovice).toBe(true);

    // 已打开项目且 node.compatible 仍为 unknown → 严格阻断 readyForNovice
    const withProjectUnknown = await buildNoviceEnvSummary({
      healthItems: healthReport.items,
      providerProfiles: deepseekReady,
      projectOpen: true,
      platform: 'darwin',
      arch: 'arm64',
      osRelease: '24.3.0',
      diskProbe: okDisk,
      portProbe: okPort,
    });
    expect(withProjectUnknown.tiers.typeA.state).toBe('unknown');
    expect(withProjectUnknown.readyForNovice).toBe(false);
  });

  it('P1-4 一致性回归：diskStatus 或 previewPorts 失败时 readyForNovice 必须为 false 且 guidance 包含对应提示', async () => {
    const passItems = [
      makeHealthItem('git', 'pass', 'bundled'),
      makeHealthItem('node', 'pass', 'bundled'),
      makeHealthItem('npm', 'pass', 'bundled'),
    ];
    const deepseekReady = [{ presetId: 'deepseek', configured: true, available: true, executorReady: true }];

    const lowDisk = await buildNoviceEnvSummary({
      healthItems: passItems,
      providerProfiles: deepseekReady,
      platform: 'darwin',
      arch: 'arm64',
      osRelease: '24.3.0',
      diskProbe: async () => 100 * 1024 * 1024, // 100 MB < 500 MB
      portProbe: async (range) => ({ range, availablePort: 4321, status: 'pass', note: '端口 4321 可用' }),
    });
    expect(lowDisk.tiers.typeA.state).toBe('fail');
    expect(lowDisk.readyForNovice).toBe(false);
    expect(lowDisk.guidance.some((g) => g.includes('500 MB'))).toBe(true);

    const portsBusy = await buildNoviceEnvSummary({
      healthItems: passItems,
      providerProfiles: deepseekReady,
      platform: 'darwin',
      arch: 'arm64',
      osRelease: '24.3.0',
      diskProbe: async () => 10 * 1024 * 1024 * 1024,
      portProbe: async (range) => ({
        range,
        availablePort: null,
        status: 'fail',
        note: '本机常用预览端口 4321–4330 全部被占用，请关闭占用程序后重试。',
      }),
    });
    expect(portsBusy.tiers.typeA.state).toBe('fail');
    expect(portsBusy.readyForNovice).toBe(false);
    expect(portsBusy.guidance.some((g) => g.includes('4321–4330'))).toBe(true);
  });
});

describe('AISS-N1A 模块 B：本地月度预算熔断阀与 API 前置拦截', () => {
  it('未启用放行、启用未超限放行、达告警线返回 warning、达上限阻断并附诚实披露、跨月自动归零', async () => {
    const dataDir = makeTempDir('aiss-n1a-budget-');
    const guard = new BudgetGuard(dataDir);
    const jan = new Date(2026, 0, 15, 10, 0, 0);
    const feb = new Date(2026, 1, 1, 9, 0, 0);

    // 默认未启用 → 放行（仍返回幂等 release 跟踪在途）且附带诚实披露
    const init = await guard.getStatus(jan);
    expect(init.enabled).toBe(false);
    expect(init.disclosure).toBe(BUDGET_HONESTY_DISCLOSURE);
    const disabledCheck = await guard.checkBeforeRequest(jan);
    expect(disabledCheck.allowed).toBe(true);
    if (disabledCheck.allowed) disabledCheck.release?.();

    // 开启预算：月限 ¥10，告警线 0.8（¥8），请求上限 5 次
    await guard.updateConfig(
      { enabled: true, monthlyLimitCny: 10, monthlyRequestLimit: 5, warnThresholdRatio: 0.8 },
      jan,
    );

    // 消耗 ¥3（未达告警线）→ 放行无 warning
    await guard.recordUsage({ estimatedCostCny: 3, requests: 1 }, jan);
    const okNoWarn = await guard.checkBeforeRequest(jan);
    expect(okNoWarn.allowed).toBe(true);
    if (okNoWarn.allowed) {
      expect(okNoWarn.warning).toBeUndefined();
      okNoWarn.release?.();
    }

    // 再消耗 ¥5.5（合计 ¥8.5 >= ¥8）→ 放行但返回 warning
    await guard.recordUsage({ estimatedCostCny: 5.5, requests: 1 }, jan);
    const okWarn = await guard.checkBeforeRequest(jan);
    expect(okWarn.allowed).toBe(true);
    if (okWarn.allowed) {
      expect(okWarn.warning).toContain('85%');
      okWarn.release?.();
    }

    // 再消耗 ¥1.5（合计 ¥10 >= ¥10）→ 阻断并附带诚实边界声明
    await guard.recordUsage({ estimatedCostCny: 1.5, requests: 1 }, jan);
    const blocked = await guard.checkBeforeRequest(jan);
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.reason).toContain('预算熔断');
      expect(blocked.disclosure).toBe(BUDGET_HONESTY_DISCLOSURE);
    }

    // 跨月（2026-02）自动归零当月统计并恢复放行
    const nextMonthCheck = await guard.checkBeforeRequest(feb);
    expect(nextMonthCheck.allowed).toBe(true);
    if (nextMonthCheck.allowed) {
      expect(nextMonthCheck.warning).toBeUndefined();
      nextMonthCheck.release?.();
    }
    const febStatus = await guard.getStatus(feb);
    expect(febStatus.monthKey).toBe('2026-02');
    expect(febStatus.spentEstimateCny).toBe(0);
    expect(febStatus.requestCount).toBe(0);
    expect(febStatus.limitReached).toBe(false);

    // 请求次数上限也能独立触发熔断
    await guard.recordUsage({ estimatedCostCny: 0.1, requests: 5 }, feb);
    const reqBlocked = await guard.checkBeforeRequest(feb);
    expect(reqBlocked.allowed).toBe(false);
    if (!reqBlocked.allowed) {
      expect(reqBlocked.reason).toContain('请求次数');
      expect(reqBlocked.disclosure).toBe(BUDGET_HONESTY_DISCLOSURE);
    }
  });

  it('严格拒绝非法预算配置入参（NaN / Infinity / 负数 / 越界 / 非法类型）', async () => {
    const dataDir = makeTempDir('aiss-n1a-badcfg-');
    const guard = new BudgetGuard(dataDir);

    const invalidInputs: unknown[] = [
      null,
      'invalid',
      [],
      {},
      { unknownField: 1 },
      { enabled: true, extraKey: 'bad' },
      { enabled: 'yes' },
      { monthlyLimitCny: 0 },
      { monthlyLimitCny: 0.00001 },
      { monthlyLimitCny: -5 },
      { monthlyLimitCny: Number.NaN },
      { monthlyLimitCny: Number.POSITIVE_INFINITY },
      { monthlyLimitCny: 1_000_000 },
      { monthlyRequestLimit: 0 },
      { monthlyRequestLimit: -1 },
      { monthlyRequestLimit: 1.5 },
      { monthlyRequestLimit: 2_000_000 },
      { warnThresholdRatio: 0 },
      { warnThresholdRatio: -0.2 },
      { warnThresholdRatio: 1.1 },
      { warnThresholdRatio: Number.NaN },
    ];
    for (const bad of invalidInputs) {
      expect(() => validateBudgetGuardPatch(bad)).toThrow();
      await expect(guard.updateConfig(bad)).rejects.toThrow();
    }
  });

  it('API 客户端在 budgetGuard 阻断时零网络请求直接失败；放行时记录本地消耗', async () => {
    const dataDir = makeTempDir('aiss-n1a-api-');
    const guard = new BudgetGuard(dataDir);
    await guard.updateConfig({ enabled: true, monthlyLimitCny: 1, monthlyRequestLimit: 1 });

    // 1. 首轮未超限：正常发起 fetch 并自动记账（请求数 +1）
    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 100, completion_tokens: 100 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const first = await callProviderModel({
      protocol: 'openai_compat',
      endpoint: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      secret: 'sk-test-123456',
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: fetchSpy as unknown as typeof fetch,
      budgetGuard: guard,
    });
    expect(first.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const afterFirst = await guard.getStatus();
    expect(afterFirst.requestCount).toBe(1);
    expect(afterFirst.spentEstimateCny).toBeGreaterThan(0);

    // 2. 第二轮已达 monthlyRequestLimit=1：零网络请求直接拦截
    const second = await callProviderModel({
      protocol: 'openai_compat',
      endpoint: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      secret: 'sk-test-123456',
      messages: [{ role: 'user', content: 'hi again' }],
      fetchImpl: fetchSpy as unknown as typeof fetch,
      budgetGuard: guard,
    });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.category).toBe('budget_exceeded');
      expect(second.message).toContain(BUDGET_HONESTY_DISCLOSURE);
    }
    // 关键断言：被拦截后 fetch 绝未被再次调用
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('P1-3 并发回归：monthlyRequestLimit=1 下并发两次 callProviderModel 仅允许 1 次发网、另 1 次零请求熔断；ClaudeApiThinker 同样受预算熔断保护', async () => {
    const dataDir = makeTempDir('aiss-n1a-race-');
    const guard = new BudgetGuard(dataDir);
    await guard.updateConfig({ enabled: true, monthlyLimitCny: 10, monthlyRequestLimit: 1 });

    const fetchSpy = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 30));
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 50, completion_tokens: 50 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const [r1, r2] = await Promise.all([
      callProviderModel({
        protocol: 'openai_compat',
        endpoint: 'https://api.deepseek.com',
        model: 'deepseek-chat',
        secret: 'sk-test-race',
        messages: [{ role: 'user', content: 'req 1' }],
        fetchImpl: fetchSpy as unknown as typeof fetch,
        budgetGuard: guard,
      }),
      callProviderModel({
        protocol: 'openai_compat',
        endpoint: 'https://api.deepseek.com',
        model: 'deepseek-chat',
        secret: 'sk-test-race',
        messages: [{ role: 'user', content: 'req 2' }],
        fetchImpl: fetchSpy as unknown as typeof fetch,
        budgetGuard: guard,
      }),
    ]);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const results = [r1, r2];
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const blocked = results.find((r) => !r.ok);
    expect(blocked).toBeDefined();
    if (blocked && !blocked.ok) {
      expect(blocked.category).toBe('budget_exceeded');
      expect(blocked.message).toContain(BUDGET_HONESTY_DISCLOSURE);
    }

    // ClaudeApiThinker 在已达预算上限时也必须零网络请求拦截
    const thinkerFetch = vi.fn();
    const thinker = new ClaudeApiThinker({
      getSecret: async () => 'sk-ant-test-key',
      budgetGuard: guard,
      fetchImpl: thinkerFetch as unknown as typeof fetch,
    });
    const thinkRes = await thinker.think({
      role: 'planner',
      system: 'sys',
      context: { required: [] },
      task: 'hello',
      output: { type: 'object', properties: {}, required: [] },
    });
    expect(thinkRes.status).toBe('failed');
    expect(thinkRes.error).toContain(BUDGET_HONESTY_DISCLOSURE);
    expect(thinkerFetch).toHaveBeenCalledTimes(0);
  });

  it('R3-1 响应体停滞超时释放：响应头已返回但正文挂起时，callProviderModel 与 ClaudeApiThinker 均按 timeoutMs 中断并释放预算名额', async () => {
    const dataDir = makeTempDir('aiss-n1a-stall-');
    const guard = new BudgetGuard(dataDir);
    await guard.updateConfig({ enabled: true, monthlyLimitCny: 10, monthlyRequestLimit: 1 });

    const makeStalledResponse = (signal?: AbortSignal | null) =>
      ({
        ok: true,
        status: 200,
        text: () =>
          new Promise<string>((_resolve, reject) => {
            if (signal?.aborted) {
              reject(new Error('aborted'));
              return;
            }
            signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          }),
      }) as unknown as Response;

    // 1. callProviderModel：正文挂起 → 50ms 超时中断并释放名额
    const stalledClientFetch = vi.fn(async (_url: string, init?: RequestInit) => makeStalledResponse(init?.signal));
    const stalledRes = await callProviderModel({
      protocol: 'openai_compat',
      endpoint: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      secret: 'sk-test-stall',
      messages: [{ role: 'user', content: 'stall' }],
      fetchImpl: stalledClientFetch as unknown as typeof fetch,
      budgetGuard: guard,
      timeoutMs: 50,
    });
    expect(stalledRes.ok).toBe(false);
    expect(stalledClientFetch).toHaveBeenCalledTimes(1);

    // 2. ClaudeApiThinker：名额已释放可进入；同样正文挂起 → 50ms 超时中断并释放名额
    const stalledThinkerFetch = vi.fn(async (_url: string, init?: RequestInit) => makeStalledResponse(init?.signal));
    const thinker = new ClaudeApiThinker({
      getSecret: async () => 'sk-ant-test-stall',
      budgetGuard: guard,
      fetchImpl: stalledThinkerFetch as unknown as typeof fetch,
      timeoutMs: 50,
    });
    const stalledThink = await thinker.think({
      role: 'planner',
      system: 'sys',
      context: { required: [] },
      task: 'stall',
      output: { type: 'object', properties: {}, required: [] },
    });
    expect(stalledThink.status).toBe('timeout');
    expect(stalledThinkerFetch).toHaveBeenCalledTimes(1);

    // 3. 预算名额未泄漏，后续正常请求可放行并成功完成
    const okFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'recovered' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const recovered = await callProviderModel({
      protocol: 'openai_compat',
      endpoint: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      secret: 'sk-test-stall',
      messages: [{ role: 'user', content: 'ok' }],
      fetchImpl: okFetch as unknown as typeof fetch,
      budgetGuard: guard,
      timeoutMs: 2000,
    });
    expect(recovered.ok).toBe(true);
    expect(okFetch).toHaveBeenCalledTimes(1);
  });

  it('R3-2 记账落盘失败 fail-closed：上限 1 次时 AppStore 记账写入失败，第 2 次请求仍被零网络请求拦截', async () => {
    const dataDir = makeTempDir('aiss-n1a-persistfail-');
    const guard = new BudgetGuard(dataDir);
    await guard.updateConfig({ enabled: true, monthlyLimitCny: 10, monthlyRequestLimit: 1 });

    const origUpdate = AppStore.prototype.update;
    const updateSpy = vi.spyOn(AppStore.prototype, 'update').mockImplementation(function (this: AppStore, id, empty, mutate, note) {
      if (note === 'budget-guard-record-usage') {
        return Promise.reject(new Error('simulated disk full'));
      }
      return origUpdate.call(this, id, empty, mutate, note);
    });

    try {
      const fetchSpy = vi.fn(async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 20, completion_tokens: 20 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );

      const first = await callProviderModel({
        protocol: 'openai_compat',
        endpoint: 'https://api.deepseek.com',
        model: 'deepseek-chat',
        secret: 'sk-test-pf',
        messages: [{ role: 'user', content: 'first' }],
        fetchImpl: fetchSpy as unknown as typeof fetch,
        budgetGuard: guard,
      });
      expect(first.ok).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // 即使 AppStore 记账落盘抛错，内存 fail-closed 缓冲仍锁住计数，第 2 次必须零网络请求拦截
      const second = await callProviderModel({
        protocol: 'openai_compat',
        endpoint: 'https://api.deepseek.com',
        model: 'deepseek-chat',
        secret: 'sk-test-pf',
        messages: [{ role: 'user', content: 'second' }],
        fetchImpl: fetchSpy as unknown as typeof fetch,
        budgetGuard: guard,
      });
      expect(second.ok).toBe(false);
      if (!second.ok) {
        expect(second.category).toBe('budget_exceeded');
        expect(second.message).toContain(BUDGET_HONESTY_DISCLOSURE);
      }
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      updateSpy.mockRestore();
    }
  });

  it('R3-3 关闭期在途请求切换开启计数：enabled=false 时发起并挂起 1 次请求，中途切换 enabled=true 后第 2 次请求被拦截', async () => {
    const dataDir = makeTempDir('aiss-n1a-toggle-');
    const guard = new BudgetGuard(dataDir);
    await guard.updateConfig({ enabled: false, monthlyLimitCny: 10, monthlyRequestLimit: 1 });

    let releaseFirstFetch!: () => void;
    let firstFetchStarted!: () => void;
    const startedP = new Promise<void>((resolve) => {
      firstFetchStarted = resolve;
    });
    const fetchSpy = vi.fn(async () => {
      firstFetchStarted();
      await new Promise<void>((resolve) => {
        releaseFirstFetch = resolve;
      });
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'first-done' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    // 1. 在 enabled=false 时发起并挂起第 1 次请求
    const firstP = callProviderModel({
      protocol: 'openai_compat',
      endpoint: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      secret: 'sk-test-toggle',
      messages: [{ role: 'user', content: 'first' }],
      fetchImpl: fetchSpy as unknown as typeof fetch,
      budgetGuard: guard,
    });
    await startedP;

    // 2. 第 1 次仍在途时切换 enabled=true，再发起第 2 次请求 → 必须被零网络请求拦截
    await guard.updateConfig({ enabled: true });
    const second = await callProviderModel({
      protocol: 'openai_compat',
      endpoint: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      secret: 'sk-test-toggle',
      messages: [{ role: 'user', content: 'second' }],
      fetchImpl: fetchSpy as unknown as typeof fetch,
      budgetGuard: guard,
    });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.category).toBe('budget_exceeded');
      expect(second.message).toContain(BUDGET_HONESTY_DISCLOSURE);
    }
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // 释放第 1 次请求，确保干净收尾
    releaseFirstFetch();
    const first = await firstP;
    expect(first.ok).toBe(true);
  });
});
