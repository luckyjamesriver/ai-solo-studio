import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BudgetGuard } from '../src/core/app/budget-guard.js';
import { TaskPrefs } from '../src/core/app/prefs.js';
import { ProviderProfileStore, type SecretVault } from '../src/core/app/provider-profiles.js';
import { TaskController } from '../src/core/app/task-controller.js';
import { ApiAgentExecutor } from '../src/core/executor/adapters/api-agent.js';
import {
  callProviderModel,
  fetchProviderModels,
  testProviderConnection,
} from '../src/core/executor/api/client.js';
import type { Executor, ExecutorEvent, ExecutorRun } from '../src/core/executor/types.js';
import * as G from '../src/core/git/git.js';
import { RecordStore } from '../src/core/persistence/index.js';
import { run } from '../src/core/proc/run.js';
import { TaskRunner } from '../src/core/task/runner.js';
import { readDiscussionChats, sendThreadChat } from '../src/core/thinking/flow/chat.js';
import { ThreadStore } from '../src/core/thinking/flow/store.js';
import { ConsentStore } from '../src/core/thinking/flow/support.js';
import type { Thinker } from '../src/core/thinking/types.js';
import { makeRepo } from './helpers.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function makeFakeVault(): SecretVault {
  return {
    async isAvailable() {
      return { ok: true };
    },
    async encrypt(plaintext: string) {
      return Buffer.from(`enc::${plaintext}`, 'utf8').toString('base64');
    },
    async decrypt(cipherB64: string) {
      const raw = Buffer.from(cipherB64, 'base64').toString('utf8');
      if (!raw.startsWith('enc::')) throw new Error('invalid cipher');
      return raw.slice(5);
    },
  };
}

afterEach(async () => {
  await RecordStore.closeAll().catch(() => undefined);
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('审计第四批 #14 / #16 / #17：预算入口全覆盖、取消时间窗口与空响应拒绝', () => {
  it('#14 月度限额用尽后，设置页连接测试、Executor.detect 与模型列表拉取全部被拦截且零外发请求', async () => {
    const dataDir = await makeTempDir('audit-b4-budget-');
    const guard = new BudgetGuard(dataDir);
    await guard.updateConfig({ enabled: true, monthlyRequestLimit: 1, monthlyLimitCny: 100 });

    let fetchCount = 0;
    const okFetch = (async (input: RequestInfo | URL) => {
      fetchCount += 1;
      const u = String(input);
      if (u.endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'deepseek-chat' }] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    // 消耗掉全部 1 次额度
    const first = await callProviderModel({
      protocol: 'openai_compat',
      endpoint: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      secret: 'sk-test-budget-1',
      messages: [{ role: 'user', content: 'hi' }],
      budgetGuard: guard,
      fetchImpl: okFetch,
    });
    expect(first.ok).toBe(true);
    expect(fetchCount).toBe(1);

    // 1. ProviderProfileStore.saveAndTest 必须被预算保护拦截（0 次网络请求）
    const profiles = new ProviderProfileStore(dataDir, makeFakeVault(), {}, guard);
    const saved = await profiles.saveAndTest(
      { presetId: 'deepseek', model: 'deepseek-chat', secret: 'sk-test-budget-1' },
      { fetchImpl: okFetch },
    );
    expect(saved.ok).toBe(false);
    if (!saved.ok) expect(saved.category).toBe('budget_exceeded');
    expect(fetchCount).toBe(1);

    // 2. ApiAgentExecutor.detect() 必须被预算保护拦截（0 次网络请求）
    const exec = new ApiAgentExecutor({
      id: 'api:ds',
      presetId: 'deepseek',
      displayName: 'DeepSeek',
      protocol: 'openai_compat',
      endpoint: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      getSecret: async () => 'sk-test-budget-1',
      budgetGuard: guard,
      fetchImpl: okFetch,
    });
    const det = await exec.detect();
    expect(det.verified).toBe(false);
    expect(fetchCount).toBe(1);

    // 3. fetchProviderModels 同样纳入预算拦截（0 次网络请求）
    const modelsRes = await fetchProviderModels({
      protocol: 'openai_compat',
      endpoint: 'https://api.deepseek.com',
      secret: 'sk-test-budget-1',
      budgetGuard: guard,
      fetchImpl: okFetch,
    });
    expect(modelsRes.ok).toBe(false);
    expect(fetchCount).toBe(1);

    const status = await guard.getStatus();
    expect(status.requestCount).toBe(1);
  });

  it('#16 等待预算检查期间执行取消后，绝不继续发起网络请求且可靠释放预算槽位', async () => {
    let fetchCalled = 0;
    let released = 0;
    const ac = new AbortController();

    const slowBudget = {
      async checkBeforeRequest() {
        await new Promise((r) => setTimeout(r, 25));
        return {
          allowed: true as const,
          release: () => {
            released += 1;
          },
        };
      },
      async recordUsage() {},
    };

    const callP = callProviderModel({
      protocol: 'openai_compat',
      endpoint: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      secret: 'sk-abort-test',
      messages: [{ role: 'user', content: 'hello' }],
      budgetGuard: slowBudget,
      signal: ac.signal,
      fetchImpl: (async () => {
        fetchCalled += 1;
        return new Response(JSON.stringify({ choices: [{ message: { content: 'late' } }] }), {
          status: 200,
        });
      }) as unknown as typeof fetch,
    });

    // 在预算检查尚未返回期间取消请求
    ac.abort();
    const res = await callP;
    expect(res.ok).toBe(false);
    expect(fetchCalled).toBe(0);
    expect(released).toBe(1);
  });

  it('#17 Gemini / Anthropic / OpenAI 返回空响应 {} 时连接测试与执行体一律判失败，不以退出码 0 结束', async () => {
    const emptyFetch = (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch;

    for (const protocol of ['gemini', 'anthropic', 'openai_compat'] as const) {
      const conn = await testProviderConnection({
        protocol,
        endpoint:
          protocol === 'gemini'
            ? 'https://generativelanguage.googleapis.com/v1beta'
            : protocol === 'anthropic'
              ? 'https://api.anthropic.com'
              : 'https://api.deepseek.com',
        model: 'test-model',
        secret: 'sk-empty-test',
        fetchImpl: emptyFetch,
      });
      expect(conn.ok, protocol).toBe(false);
    }

    const repo = await makeRepo({ 'a.txt': 'hello\n' });
    tempDirs.push(repo);
    const exec = new ApiAgentExecutor({
      id: 'api:gem-empty',
      presetId: 'gemini',
      displayName: 'Gemini Empty',
      protocol: 'gemini',
      endpoint: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-2.5-flash',
      getSecret: async () => 'sk-empty-test',
      fetchImpl: emptyFetch,
    });
    const runHandle = exec.start({
      cwd: repo,
      prompt: 'do something',
      timeoutMs: 10_000,
    });
    const events: ExecutorEvent[] = [];
    for await (const ev of runHandle.events) {
      events.push(ev);
    }
    const exitEv = events.find((e) => e.type === 'exit');
    expect(exitEv).toBeDefined();
    if (exitEv && exitEv.type === 'exit') {
      expect(exitEv.outcome).toEqual({ kind: 'exited', code: 1 });
    }
  });
});

describe('审计第四批 #15 / #18 / #19 / #23 / #24：并发讨论、凭据一致性、写盘失败停机、外部导出与字节截断', () => {
  it('#15 并发讨论严格串行：上限为 1 时只发 1 次模型请求，绝不丢消息或超额调用', async () => {
    const repo = await makeRepo({
      'README.md': '# chat lock test\n',
      'docs/PROJECT_CONTEXT.md': '## 1. 目标\n测试\n\n## 2. 边界\n隔离\n\n## 4. 约束\n可靠\n',
    });
    tempDirs.push(repo);
    const store = new ThreadStore(repo);
    const nowIso = new Date().toISOString();
    const rec = {
      schema: 1 as const,
      id: 'thread-lock-1',
      createdAt: nowIso,
      updatedAt: nowIso,
      state: 'requirements_draft' as const,
      rawRequirement: '测试并发讨论',
      single: true,
      plannerId: 'planner-1',
      budget: { maxCalls: 1, maxTotalCallMs: 600_000, maxCostUsd: 1, stepTimeoutMs: 10_000 },
      optionalFiles: [],
      attempts: [],
      artifacts: [],
      adjudications: [],
      pendingNotes: {},
      log: [],
    };
    await store.save(rec);
    const consent = new ConsentStore(repo);
    await consent.record('mock-service', { expectedRevision: 0 });

    let thinkCalls = 0;
    const slowThinker: Thinker = {
      id: 'planner-1',
      displayName: 'Mock Planner',
      service: 'mock-service',
      async detect() {
        return { available: true };
      },
      async think(req) {
        thinkCalls += 1;
        await new Promise((r) => setTimeout(r, 30));
        return {
          status: 'complete',
          rawText: JSON.stringify({ reply: `回复：${req.task}` }),
          content: { reply: `回复：${req.task}` },
          sent: [],
          service: 'mock-service',
        };
      },
    };

    const [r1, r2] = await Promise.allSettled([
      sendThreadChat({
        projectRoot: repo,
        threadId: rec.id,
        target: 'planner',
        thinker: slowThinker,
        message: '第一条问题',
        consent,
      }),
      sendThreadChat({
        projectRoot: repo,
        threadId: rec.id,
        target: 'planner',
        thinker: slowThinker,
        message: '第二条问题',
        consent,
      }),
    ]);

    expect(thinkCalls).toBe(1);
    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    // 反向探针：历史对话文件损坏时必须报错，绝不静默返回空列表（设计问题 #3）
    const convPath = path.join(repo, '.studio', 'threads', rec.id, 'conversations', 'planner.json');
    await fs.writeFile(convPath, '{corrupt-json', 'utf8');
    await expect(readDiscussionChats(repo, rec.id)).rejects.toThrow();
  });

  it('#18 服务商保存第二步写配置失败时自动回滚密文，旧配置不会错配新凭据', async () => {
    const dataDir = await makeTempDir('audit-b4-provider-');
    const okFetch = (async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }),
        { status: 200 },
      )) as unknown as typeof fetch;

    const store = new ProviderProfileStore(dataDir, makeFakeVault());
    const first = await store.saveAndTest(
      { presetId: 'deepseek', model: 'deepseek-chat', secret: 'sk-old-secret-1111' },
      { fetchImpl: okFetch },
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const id = first.profile.id;

    // 注入第二步写 provider-profiles 失败（保留第一步写密文与回滚写密文正常）
    const appInternal = (store as unknown as {
      app: { update: (...args: unknown[]) => Promise<unknown> };
    }).app;
    const origUpdate = appInternal.update.bind(appInternal);
    appInternal.update = async (...args: unknown[]) => {
      if (args[0] === 'provider-profiles') {
        throw new Error('ENOSPC: simulated profile write failure');
      }
      return origUpdate(...args);
    };

    await expect(
      store.saveAndTest(
        { id, presetId: 'deepseek', model: 'deepseek-reasoner', secret: 'sk-new-secret-9999' },
        { fetchImpl: okFetch },
      ),
    ).rejects.toThrow(/ENOSPC/);

    // 恢复 update，验证旧模型配置与旧密文均保持原样，无错配
    appInternal.update = origUpdate;
    const afterProfile = await store.getProfile(id);
    expect(afterProfile?.model).toBe('deepseek-chat');
    expect(await store.getSecret(id)).toBe('sk-old-secret-1111');
  });

  it('#19 执行期间写盘失败时立即停止底层执行体并释放忙碌运行状态', async () => {
    const repo = await makeRepo({ 'index.txt': 'v1\n' });
    tempDirs.push(repo);

    let stopCount = 0;
    const mockExecutor: Executor = {
      id: 'mock-fail-persist',
      displayName: 'Mock',
      capabilities: { permissionPrompts: false, resumeAfterStop: false },
      async detect() {
        return { installed: true, loggedIn: 'yes', verified: true };
      },
      start(): ExecutorRun {
        const events = (async function* (): AsyncGenerator<ExecutorEvent> {
          yield { type: 'message', text: 'step 1' };
          yield { type: 'message', text: 'step 2' };
          yield { type: 'exit', outcome: { kind: 'exited', code: 0 } };
        })();
        return {
          events,
          async respond() {},
          async stop() {
            stopCount += 1;
          },
        };
      },
    };

    const runner = new TaskRunner({ repo, executor: mockExecutor, runChecks: false });
    const t = await runner.create('测试写盘失败停机');
    await runner.setPlan(t.id, {
      goal: '测试写盘失败停机',
      inScope: [],
      outOfScope: [],
      criteria: [],
      risks: [],
      irreversible: [],
      capabilities: {},
    } as never);
    await runner.approve(t.id);

    // 拦截 runner.store.save：开工落盘成功后，在事件循环中第一次写盘模拟 ENOSPC
    let saveCalls = 0;
    const origSave = runner.store.save.bind(runner.store);
    runner.store.save = (async (...args: Parameters<typeof origSave>) => {
      saveCalls += 1;
      if (saveCalls >= 3) {
        throw new Error('ENOSPC: no space left on device');
      }
      return origSave(...args);
    }) as typeof origSave;

    await expect(runner.start(t.id)).rejects.toThrow(/ENOSPC/);
    expect(stopCount).toBeGreaterThanOrEqual(1);
    expect(runner.isBusy(t.id)).toBe(false);
  });

  it('#23 手工编辑或跳过讨论导出的外部任务包必须诚实标注未经独立评审', async () => {
    const repo = await makeRepo({ 'README.md': '# handoff honesty\n' });
    tempDirs.push(repo);
    const dataDir = await makeTempDir('audit-b4-handoff-');
    const ctl = new TaskController({
      repo,
      makeExecutor: () => ({
        id: 'fake',
        displayName: 'Fake',
        capabilities: { permissionPrompts: false, resumeAfterStop: false },
        detect: async () => ({ installed: true, loggedIn: 'yes', verified: true }),
        start: () => ({
          events: (async function* () {
            yield { type: 'exit' as const, outcome: { kind: 'exited' as const, code: 0 } };
          })(),
          respond: async () => {},
          stop: async () => {},
        }),
      }),
      pickDirectory: async () => null,
      prefs: new TaskPrefs(dataDir),
    });

    const created = await ctl.createTask('手工编写的计划');
    await ctl.skipDiscussion(created.id);
    await ctl.savePlan(created.id, {
      goal: '手工完成首页文案修改',
      criteria: ['文案已更新'],
      mode: 'standard',
      network: false,
    });

    const exported = await ctl.exportExternalTask(created.id, true);
    expect(exported.handoff?.singleThinker).toBe(true);
    expect(exported.handoff?.taskContent).toContain('本方案未经独立评审');
    expect(exported.handoff?.taskContent).not.toContain('经规划者起草、评审者独立评审');
  });

  it('#24 子进程输出按真实 UTF-8 字节数严格截断并报告 truncated，Git 输出截断 fail-closed 报错', async () => {
    const cwd = await makeTempDir('audit-b4-proc-');
    const r = await run(
      process.execPath,
      ['-e', 'process.stdout.write("你好世界".repeat(30));'],
      { cwd, maxOutputBytes: 10 },
    );
    expect(Buffer.byteLength(r.stdout, 'utf8')).toBeLessThanOrEqual(10);
    expect(r.stdout).not.toContain('\uFFFD');
    expect(r.stdoutTruncated).toBe(true);
    expect(r.truncated).toBe(true);

    // Git 命令输出超限时默认 fail-closed 报错，防止静默截断丢文件
    const repo = await makeRepo({ 'long-file-name-for-truncation-test.txt': 'abc\n' });
    tempDirs.push(repo);
    await expect(
      G.git(repo, ['ls-files', '-z'], { maxOutputBytes: 5 }),
    ).rejects.toThrow(/截断/);
  });
});
