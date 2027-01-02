import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AiSettingsStore, buildVerifiedExecutorOptions } from '../src/core/app/ai-settings.js';
import type { SecretVault } from '../src/core/app/secret-vault.js';
import { TaskPrefs } from '../src/core/app/prefs.js';
import { ProviderProfileStore } from '../src/core/app/provider-profiles.js';
import { SubscriptionCliStore } from '../src/core/app/subscription-clis.js';
import { TaskController } from '../src/core/app/task-controller.js';
import { FakeExecutor } from '../src/core/executor/adapters/fake.js';
import { RecordStore, WriterLockedError } from '../src/core/persistence/index.js';
import { TaskStore } from '../src/core/task/store.js';
import { FakeThinker } from '../src/core/thinking/fake.js';
import {
  createMainWindowState,
  createWillQuitHandler,
  showOpenDialogSafely,
} from '../src/main/lifecycle.js';

const cleanDirs: string[] = [];
const cleanServers: http.Server[] = [];

const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@local',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@local',
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  cleanDirs.push(dir);
  return dir;
}

async function makeGitRepo(files: Record<string, string>): Promise<string> {
  const dir = await makeTempDir('studio-g1a-repo-');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, 'utf8');
  }
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir, env: gitEnv });
  return fs.realpath(dir);
}

async function startScriptedModelServer(
  responder: (step: number, body: Record<string, unknown>) => { status: number; body: unknown },
): Promise<string> {
  let step = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>;
      const out = responder(step++, body);
      res.writeHead(out.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  cleanServers.push(server);
  const addr = server.address() as { port: number };
  return `http://127.0.0.1:${addr.port}`;
}

function makeVault(): SecretVault {
  const aesKey = crypto.randomBytes(32);
  return {
    async isAvailable() {
      return { ok: true };
    },
    async encrypt(plaintext: string) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
      const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64');
    },
    async decrypt(cipherB64: string) {
      const raw = Buffer.from(cipherB64, 'base64');
      const iv = raw.subarray(0, 12);
      const tag = raw.subarray(12, 28);
      const data = raw.subarray(28);
      const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    },
  };
}

afterEach(async () => {
  await RecordStore.closeAll().catch(() => undefined);
  for (const s of cleanServers.splice(0)) {
    await new Promise<void>((r) => s.close(() => r()));
  }
  for (const d of cleanDirs.splice(0)) {
    await fs.rm(d, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('G1A 回归探针 1 · RecordStore.closeAll() 并发关闭真实时序', () => {
  it('显式控制写队列与租约释放时序：closeAll() 绝不在写入完成或租约释放前提前返回，且关闭期新增写入立即拒绝', async () => {
    const storeDir = await makeTempDir('studio-g1a-store-');
    const rs = await RecordStore.open(storeDir);

    type StoreInternals = {
      queue: Promise<unknown>;
      release?: () => Promise<void>;
    };
    const internals = rs as unknown as StoreInternals;
    const timeline: string[] = [];

    let releaseWriteGate: (() => void) | undefined;
    let releaseLockGate: (() => void) | undefined;
    let notifyReleaseStarted!: () => void;

    const writeGate = new Promise<void>((r) => {
      releaseWriteGate = r;
    });
    const lockGate = new Promise<void>((r) => {
      releaseLockGate = r;
    });
    const releaseStarted = new Promise<void>((r) => {
      notifyReleaseStarted = r;
    });

    const origRelease = internals.release;
    expect(typeof origRelease).toBe('function');

    try {
      // 阶段 1：阻塞写队列，使后续 commit 处于真实的排队待写状态
      internals.queue = internals.queue.then(() => writeGate);

      // 阶段 2：包装真实的 proper-lockfile release，精确控制租约释放完成时机
      internals.release = async () => {
        timeline.push('release:start');
        notifyReleaseStarted();
        await lockGate;
        await origRelease!();
        timeline.push('release:done');
      };

      const col = rs.repo({ name: 'items', schemaVersion: 1, schema: z.object({ v: z.number() }) });
      const commitP = col
        .commit('k1', { runId: 'r1', attemptId: 'a1', expectedRevision: 0 }, { v: 99 })
        .then((res) => {
          timeline.push('commit:done');
          return res;
        });

      // 先触发实例 close()（从 opened 移除并登记到 closing），紧接着并发触发 RecordStore.closeAll()
      let closeOneSettled = false;
      let closeAllSettled = false;
      const closeOneP = rs.close().then(() => {
        closeOneSettled = true;
        timeline.push('close:done');
      });
      const closeAllP = RecordStore.closeAll().then(() => {
        closeAllSettled = true;
        timeline.push('closeAll:done');
      });

      // 关闭进行中新增写入必须立即拒绝（不阻塞也不入队）
      await expect(
        col.commit('k2', { runId: 'r1', attemptId: 'a2', expectedRevision: 0 }, { v: 100 }),
      ).rejects.toBeInstanceOf(WriterLockedError);

      // 检查点 A：写队列尚未放行时，close() 与 closeAll() 均不可返回
      await sleep(30);
      expect(closeOneSettled).toBe(false);
      expect(closeAllSettled).toBe(false);
      expect(timeline).toEqual([]);

      // 放行写队列：等待真实提交落盘并进入租约释放阶段
      releaseWriteGate?.();
      const commitRes = await commitP;
      expect(commitRes.ok).toBe(true);
      await releaseStarted;

      // 检查点 B：写入已完成但租约释放尚未结束时，close() 与 closeAll() 仍绝不可提前返回
      await sleep(30);
      expect(closeOneSettled).toBe(false);
      expect(closeAllSettled).toBe(false);
      expect(timeline).toEqual(['commit:done', 'release:start']);

      // 放行租约释放：等待 closeAll() 与 close() 依次完成
      releaseLockGate?.();
      await closeAllP;
      await closeOneP;

      expect(closeOneSettled).toBe(true);
      expect(closeAllSettled).toBe(true);
      expect(timeline.indexOf('commit:done')).toBeLessThan(timeline.indexOf('release:start'));
      expect(timeline.indexOf('release:start')).toBeLessThan(timeline.indexOf('release:done'));
      expect(timeline.indexOf('release:done')).toBeLessThan(timeline.indexOf('closeAll:done'));
    } finally {
      releaseWriteGate?.();
      releaseLockGate?.();
    }

    // 检查点 C：closeAll() 返回后锁文件已真实释放，可立即无等待重新打开并读到持久化的提交记录
    const rs2 = await RecordStore.open(storeDir);
    const saved = await rs2.repo({ name: 'items', schemaVersion: 1, schema: z.object({ v: z.number() }) }).get('k1');
    expect(saved?.value).toEqual({ v: 99 });
    await rs2.close();
  });

  it('直接调用 RecordStore.closeAll() 时同步关闭全部已打开库：A 等待释放租约期间，B 的 commit 与 appendEvent 均立即拒绝', async () => {
    const dirA = await makeTempDir('studio-g1a-store-a-');
    const dirB = await makeTempDir('studio-g1a-store-b-');
    const rsA = await RecordStore.open(dirA);
    const rsB = await RecordStore.open(dirB);

    type StoreInternals = {
      release?: () => Promise<void>;
    };
    const internalsA = rsA as unknown as StoreInternals;
    const origReleaseA = internalsA.release;
    expect(typeof origReleaseA).toBe('function');

    let releaseLockGateA: (() => void) | undefined;
    let notifyReleaseAStarted!: () => void;
    const lockGateA = new Promise<void>((r) => {
      releaseLockGateA = r;
    });
    const releaseAStarted = new Promise<void>((r) => {
      notifyReleaseAStarted = r;
    });

    try {
      internalsA.release = async () => {
        notifyReleaseAStarted();
        await lockGateA;
        await origReleaseA!();
      };

      const colB = rsB.repo({ name: 'items', schemaVersion: 1, schema: z.object({ v: z.number() }) });

      // 直接调用 RecordStore.closeAll()（不先调用任何实例 close()）
      let closeAllSettled = false;
      const closeAllP = RecordStore.closeAll().then(() => {
        closeAllSettled = true;
      });

      // 同步紧随 closeAll() 之后，B 的 commit 与 appendEvent 必须立即被拒
      await expect(
        colB.commit('b1', { runId: 'r1', attemptId: 'a1', expectedRevision: 0 }, { v: 1 }),
      ).rejects.toBeInstanceOf(WriterLockedError);
      await expect(rsB.appendEvent('during-close-sync', { ok: false })).rejects.toBeInstanceOf(WriterLockedError);

      // 等待 A 进入租约释放阻塞阶段后，再次确认 closeAll() 未返回且 B 仍拒绝写入
      await releaseAStarted;
      await sleep(30);
      expect(closeAllSettled).toBe(false);
      await expect(
        colB.commit('b2', { runId: 'r1', attemptId: 'a2', expectedRevision: 0 }, { v: 2 }),
      ).rejects.toBeInstanceOf(WriterLockedError);
      await expect(rsB.appendEvent('during-close-blocked', { ok: false })).rejects.toBeInstanceOf(WriterLockedError);

      // 放行 A 的租约释放：closeAll() 正常完成
      releaseLockGateA?.();
      await closeAllP;
      expect(closeAllSettled).toBe(true);
    } finally {
      releaseLockGateA?.();
    }

    // 两库均已彻底释放租约且 B 未落盘被拒绝的记录
    const reopenA = await RecordStore.open(dirA);
    const reopenB = await RecordStore.open(dirB);
    expect(await reopenB.repo({ name: 'items', schemaVersion: 1, schema: z.object({ v: z.number() }) }).get('b1')).toBeNull();
    expect(await reopenB.repo({ name: 'items', schemaVersion: 1, schema: z.object({ v: z.number() }) }).get('b2')).toBeNull();
    await RecordStore.closeAll();
    void reopenA;
  });

  it('RecordStore.open() 在 realpath 前与 closeAll() 并发时拒绝打开、阻塞 closeAll 直到收敛且不留活跃租约', async () => {
    const dirA = await makeTempDir('studio-g1a-preopen-a-');
    const dirB = await makeTempDir('studio-g1a-preopen-b-');
    const dirC = await makeTempDir('studio-g1a-preopen-c-');
    const rsA = await RecordStore.open(dirA);

    type StoreInternals = { release?: () => Promise<void> };
    const internalsA = rsA as unknown as StoreInternals;
    const origReleaseA = internalsA.release;
    expect(typeof origReleaseA).toBe('function');

    let releaseLockGateA: (() => void) | undefined;
    let notifyReleaseAStarted!: () => void;
    let releaseProbeGateB: (() => void) | undefined;
    let notifyProbeBStarted!: () => void;

    const lockGateA = new Promise<void>((r) => {
      releaseLockGateA = r;
    });
    const releaseAStarted = new Promise<void>((r) => {
      notifyReleaseAStarted = r;
    });
    const probeGateB = new Promise<void>((r) => {
      releaseProbeGateB = r;
    });
    const probeBStarted = new Promise<void>((r) => {
      notifyProbeBStarted = r;
    });

    try {
      internalsA.release = async () => {
        notifyReleaseAStarted();
        await lockGateA;
        await origReleaseA!();
      };

      // B 在 requireLocalVolume（mkdir / realpath 之前、opened 登记之前）暂停
      const openBP = RecordStore.open(dirB, {
        volumeProbe: async () => {
          notifyProbeBStarted();
          await probeGateB;
          return { ok: true };
        },
      });
      await probeBStarted;

      // 触发 closeAll()：进入关闭代际，同步拒绝新开库 C
      let closeAllSettled = false;
      const closeAllP = RecordStore.closeAll().then(() => {
        closeAllSettled = true;
      });
      await expect(RecordStore.open(dirC)).rejects.toBeInstanceOf(WriterLockedError);

      // 即使先放行 A 的租约释放，只要 B 仍在 opening 中，closeAll() 仍不得提前返回
      await releaseAStarted;
      releaseLockGateA?.();
      await sleep(30);
      expect(closeAllSettled).toBe(false);

      // 放行 B 的 volumeProbe：B 检测到关闭代际变化，拒绝打开并让 closeAll() 收敛完成
      releaseProbeGateB?.();
      await expect(openBP).rejects.toBeInstanceOf(WriterLockedError);
      await closeAllP;
      expect(closeAllSettled).toBe(true);
    } finally {
      releaseLockGateA?.();
      releaseProbeGateB?.();
    }

    // 关闭结束后 B 无残留租约，可立即以 lockWaitMs: 0 正常打开并写入
    const freshB = await RecordStore.open(dirB);
    const colB = freshB.repo({ name: 'items', schemaVersion: 1, schema: z.object({ v: z.number() }) });
    const res = await colB.commit('ok', { runId: 'r1', attemptId: 'a1', expectedRevision: 0 }, { v: 7 });
    expect(res.ok).toBe(true);
    await RecordStore.closeAll();
  });
});

describe('G1A 回归探针 2 · TaskController.modifyDiscussionRequirements 执行者继承与失效保护', () => {
  it('保留有效 api:*/sub:* 执行者、历史无绑定走默认解析、失效回落 unset 且连续两次重建保持 unset、探测抛错不误弃旧任务', async () => {
    const repo = await makeGitRepo({ 'index.html': '<h1>v0</h1>\n' });
    const dataDir = await makeTempDir('studio-g1a-ctl-data-');

    const endpoint = await startScriptedModelServer((_step, body) => {
      if (Array.isArray(body.tools)) {
        return {
          status: 200,
          body: {
            model: body.model,
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'ping_workspace', arguments: '{"note":"ok"}' } }],
                },
                finish_reason: 'tool_calls',
              },
            ],
          },
        };
      }
      return {
        status: 200,
        body: { model: body.model, choices: [{ message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }] },
      };
    });

    const providers = new ProviderProfileStore(dataDir, makeVault());
    const subStore = new SubscriptionCliStore(dataDir);
    const aiSettings = new AiSettingsStore(dataDir);

    const saved = await providers.saveAndTest({
      presetId: 'deepseek',
      endpoint: `${endpoint}/v1`,
      model: 'deepseek-chat',
      secret: 'sk-g1a-ds-key-0001',
    });
    if (!saved.ok) throw new Error('expected provider save ok');
    const dsId = `api:${saved.profile.id}`;

    const probeSub = async () => ({ installed: true, loggedIn: 'yes' as const, version: '1.5.3' });
    await subStore.testAndEnable({ cliId: 'agy', riskAck: true, model: 'gemini-2.5-pro' }, probeSub);

    let failVerifiedProbe = false;
    const getVerified = async () => {
      if (failVerifiedProbe) throw new Error('probe failed');
      return buildVerifiedExecutorOptions(true, await providers.listProfiles(), await subStore.listViews(probeSub));
    };

    const ctl = new TaskController({
      repo,
      makeExecutor: () => new FakeExecutor([]),
      pickDirectory: async () => null,
      prefs: new TaskPrefs(dataDir),
      aiSettings,
      getVerifiedExecutors: getVerified,
      makeThinkers: (preset) => ({
        preset,
        planner: new FakeThinker([], { available: true }, { id: 'codex', service: 'Codex' }),
        single: true,
      }),
    });

    // 1. 全局默认 codex，任务切为 api:*，重建后保留 api:*
    const tApi = await ctl.create('初始需求 A');
    expect(tApi.executorId).toBe('codex');
    await ctl.setTaskExecutor(tApi.id, dsId);
    const rebuiltApi = await ctl.modifyDiscussionRequirements(tApi.id, '修改后的需求 A');
    expect(rebuiltApi.id).not.toBe(tApi.id);
    expect(rebuiltApi.executorId).toBe(dsId);
    expect(rebuiltApi.executorText).toContain('DeepSeek');

    // 2. 任务切为 sub:agy，重建后保留 sub:agy
    const tSub = await ctl.create('初始需求 B');
    await ctl.setTaskExecutor(tSub.id, 'sub:agy');
    const rebuiltSub = await ctl.modifyDiscussionRequirements(tSub.id, '修改后的需求 B');
    expect(rebuiltSub.executorId).toBe('sub:agy');
    expect(rebuiltSub.executorText).toContain('Antigravity');

    // 3. 历史任务无 executorId，重建后按 resolveEffectiveExecutor 解析全局默认
    await aiSettings.saveDefaultExecutor(dsId, await getVerified());
    const tLegacy = await ctl.create('历史任务 C');
    const ts = new TaskStore(repo);
    const rawLegacy = (await ts.get(tLegacy.id))!;
    delete rawLegacy.executorId;
    delete rawLegacy.executorName;
    await ts.save(rawLegacy);
    const rebuiltLegacy = await ctl.modifyDiscussionRequirements(tLegacy.id, '修改后的需求 C');
    expect(rebuiltLegacy.executorId).toBe(dsId);

    // 4. 恢复全局默认为 codex，删除原任务绑定的 api:* 后修改需求：
    //    首次重建回落 unset，连续第二次重建仍保持 unset（绝不静默回落 codex）
    await aiSettings.saveDefaultExecutor('codex', await getVerified());
    const tGone = await ctl.create('失效执行者任务 D');
    await ctl.setTaskExecutor(tGone.id, dsId);
    await providers.deleteProfile(saved.profile.id, (pid) => aiSettings.onProviderProfileDeleted(pid));

    const rebuiltGone1 = await ctl.modifyDiscussionRequirements(tGone.id, '第一次修改需求 D');
    expect(rebuiltGone1.executorId).toBe('unset');
    expect(rebuiltGone1.executorText).toBe('未设置');

    const rebuiltGone2 = await ctl.modifyDiscussionRequirements(rebuiltGone1.id, '第二次修改需求 D');
    expect(rebuiltGone2.executorId).toBe('unset');
    expect(rebuiltGone2.executorText).toBe('未设置');

    // 5. 执行者探测抛错时，旧任务不被放弃
    const tGuard = await ctl.create('探测异常保护任务 E');
    failVerifiedProbe = true;
    await expect(ctl.modifyDiscussionRequirements(tGuard.id, '修改需求 E')).rejects.toThrow('probe failed');
    failVerifiedProbe = false;
    const tGuardAfter = await ctl.get(tGuard.id);
    expect(tGuardAfter.state).not.toBe('discarded');
  });

  it('订阅探测抛 EIO 时：saveProjectRoles 按默认软降级正常完成，modifyDiscussionRequirements 严格失败并保留旧任务', async () => {
    const repo = await makeGitRepo({ 'index.html': '<h1>v0</h1>\n' });
    const dataDir = await makeTempDir('studio-g1a-strict-scope-');
    const subStore = new SubscriptionCliStore(dataDir);
    const aiSettings = new AiSettingsStore(dataDir);

    await subStore.testAndEnable(
      { cliId: 'agy', riskAck: true, model: 'gemini-2.5-pro' },
      async () => ({ installed: true, loggedIn: 'yes', version: '1.5.3' }),
    );

    let failSubWithEio = false;
    const seenStrictFlags: boolean[] = [];

    const ctl = new TaskController({
      repo,
      makeExecutor: () => new FakeExecutor([]),
      pickDirectory: async () => null,
      prefs: new TaskPrefs(dataDir),
      aiSettings,
      // 镜像 src/main/index.ts 中 getVerifiedExecutorsForMain 的严格/软降级语义
      getVerifiedExecutors: async (opts) => {
        const strict = opts?.strict === true;
        seenStrictFlags.push(strict);
        let hasProbeError = false;
        let probeError: unknown;
        const subscriptions = await subStore.listViews(async (cliId) => {
          try {
            if (failSubWithEio && cliId === 'agy') {
              const err = Object.assign(new Error('EIO: subscription probe failed'), { code: 'EIO' });
              throw err;
            }
            return { installed: true, loggedIn: 'yes', version: '1.5.3' };
          } catch (err) {
            if (strict && !hasProbeError) {
              hasProbeError = true;
              probeError = err;
            }
            throw err;
          }
        });
        if (strict && hasProbeError) throw probeError;
        return buildVerifiedExecutorOptions(true, [], subscriptions);
      },
      makeThinkers: (preset) => ({
        preset,
        planner: new FakeThinker([], { available: true }, { id: 'codex', service: 'Codex' }),
        single: true,
      }),
    });

    const t = await ctl.create('严格范围核验任务');
    await ctl.setTaskExecutor(t.id, 'sub:agy');

    // 注入订阅探测 EIO 故障
    failSubWithEio = true;

    // 1. 项目设置写入与回读保持默认软降级（strict=false），正常保存且不报错
    const rolesView = await ctl.saveProjectRoles('custom', 'codex', 'codex');
    expect(rolesView.mode).toBe('custom');
    expect(rolesView.chief).toBe('codex');
    expect(rolesView.reviewer).toBe('codex');
    expect(seenStrictFlags[seenStrictFlags.length - 1]).toBe(false);

    // 2. modifyDiscussionRequirements 显式传入 { strict: true }，EIO 透传失败且旧任务不被误弃
    await expect(ctl.modifyDiscussionRequirements(t.id, '改需求触发严格探测')).rejects.toThrow(/EIO/);
    expect(seenStrictFlags[seenStrictFlags.length - 1]).toBe(true);
    const taskAfter = await ctl.get(t.id);
    expect(taskAfter.state).not.toBe('discarded');
    expect(taskAfter.executorId).toBe('sub:agy');
  });

  it('无真实 codex CLI（getVerifiedExecutors 返回空）且默认执行者为 codex 时，create() 仍保留 executorId === codex', async () => {
    const repo = await makeGitRepo({ 'index.html': '<h1>v0</h1>\n' });
    const dataDir = await makeTempDir('studio-g1a-no-codex-cli-');
    const aiSettings = new AiSettingsStore(dataDir);

    const ctl = new TaskController({
      repo,
      makeExecutor: () => new FakeExecutor([]),
      pickDirectory: async () => null,
      prefs: new TaskPrefs(dataDir),
      aiSettings,
      getVerifiedExecutors: async () => [],
      makeThinkers: (preset) => ({
        preset,
        planner: new FakeThinker([], { available: true }, { id: 'codex', service: 'Codex' }),
        single: true,
      }),
    });

    const created = await ctl.create('无本地 codex CLI 时的常规新建任务');
    expect(created.executorId).toBe('codex');
    expect(created.executorText).toBe('Codex');
  });
});

describe('G1A 回归探针 3 · lifecycle.ts 退出防重入、窗口销毁安全降级与跨窗口 pendingInit 隔离', () => {
  it('createWillQuitHandler 宏任务调度防丢退出、防重入，并在超时/异常时兜底完成退出', async () => {
    // 1. 模拟 Electron 45 原生 will-quit 在同步+微任务阶段保持 nativeQuitting=true
    let nativeQuitting = true;
    let accepted = 0;
    let ignored = 0;
    const macroQuit = createWillQuitHandler({
      closeAll: async () => undefined,
      quit: () => {
        if (nativeQuitting) ignored += 1;
        else accepted += 1;
      },
      timeoutMs: 200,
    });
    macroQuit.handleWillQuit({ preventDefault: () => undefined });
    await Promise.resolve();
    await Promise.resolve();
    nativeQuitting = false;
    await sleep(25);
    expect(macroQuit.getState()).toBe('done');
    expect(ignored).toBe(0);
    expect(accepted).toBe(1);

    // 2. idle -> cleaning -> done 状态机与防重入验证
    let resolveClose!: () => void;
    let closeCalls = 0;
    let quitCalls = 0;
    const controller = createWillQuitHandler({
      closeAll: () => {
        closeCalls += 1;
        return new Promise<void>((r) => {
          resolveClose = r;
        });
      },
      quit: () => {
        quitCalls += 1;
      },
      timeoutMs: 2_000,
    });

    let prevented1 = false;
    controller.handleWillQuit({ preventDefault: () => { prevented1 = true; } });
    expect(prevented1).toBe(true);
    expect(controller.getState()).toBe('cleaning');
    expect(closeCalls).toBe(1);
    expect(quitCalls).toBe(0);

    let prevented2 = false;
    controller.handleWillQuit({ preventDefault: () => { prevented2 = true; } });
    expect(prevented2).toBe(true);
    expect(closeCalls).toBe(1);
    expect(quitCalls).toBe(0);

    resolveClose();
    await sleep(25);
    expect(controller.getState()).toBe('done');
    expect(quitCalls).toBe(1);

    let prevented3 = false;
    controller.handleWillQuit({ preventDefault: () => { prevented3 = true; } });
    expect(prevented3).toBe(false);
    expect(closeCalls).toBe(1);

    // 3. 超时兜底与异常兜底
    let quitAfterTimeout = 0;
    const hanging = createWillQuitHandler({
      closeAll: () => new Promise<void>(() => undefined),
      quit: () => { quitAfterTimeout += 1; },
      timeoutMs: 40,
    });
    hanging.handleWillQuit({ preventDefault: () => undefined });
    expect(quitAfterTimeout).toBe(0);
    await sleep(80);
    expect(hanging.getState()).toBe('done');
    expect(quitAfterTimeout).toBe(1);

    let quitAfterError = 0;
    const failing = createWillQuitHandler({
      closeAll: async () => { throw new Error('disk busy'); },
      quit: () => { quitAfterError += 1; },
      timeoutMs: 1_000,
    });
    failing.handleWillQuit({ preventDefault: () => undefined });
    await sleep(25);
    expect(failing.getState()).toBe('done');
    expect(quitAfterError).toBe(1);
  });

  it('createMainWindowState 与 showOpenDialogSafely 安全处理窗口销毁降级与 closed 清理', async () => {
    const state = createMainWindowState<{ id: number; destroyed: boolean; isDestroyed(): boolean }>();
    let dialogCalls = 0;
    const showWithParent = async (parent: { id: number }, _opts: { title: string }) => {
      dialogCalls += 1;
      return { canceled: false, filePaths: [`/picked/from-${parent.id}`] };
    };

    // 无窗口时降级为取消
    expect(await showOpenDialogSafely(() => state.getActiveWindow(), showWithParent, { title: 't' })).toEqual({
      canceled: true,
      filePaths: [],
    });
    expect(dialogCalls).toBe(0);

    // 存活窗口正常弹窗
    const w1 = { id: 1, destroyed: false, isDestroyed() { return this.destroyed; } };
    state.setWindow(w1);
    state.setPendingInit('/tmp/non-git-dir');
    expect(await showOpenDialogSafely(() => state.getActiveWindow(), showWithParent, { title: 't' })).toEqual({
      canceled: false,
      filePaths: ['/picked/from-1'],
    });
    expect(dialogCalls).toBe(1);

    // 窗口已销毁（尚未收到 closed）时安全降级为取消
    w1.destroyed = true;
    expect(await showOpenDialogSafely(() => state.getActiveWindow(), showWithParent, { title: 't' })).toEqual({
      canceled: true,
      filePaths: [],
    });
    expect(dialogCalls).toBe(1);

    // closed 同步清理 win 与 pendingInit
    state.onWindowClosed(w1);
    expect(state.getWindow()).toBeNull();
    expect(state.getPendingInit()).toBeNull();
    expect(state.consumePendingInit()).toBeNull();

    // 旧窗口延迟 closed 不会误清新窗口状态
    const w2 = { id: 2, destroyed: false, isDestroyed() { return this.destroyed; } };
    state.setWindow(w2);
    state.setPendingInit('/tmp/new-non-git');
    state.onWindowClosed(w1);
    expect(state.getWindow()).toBe(w2);
    expect(state.getPendingInit()).toBe('/tmp/new-non-git');
    expect(state.consumePendingInit()).toBe('/tmp/new-non-git');
    expect(state.getPendingInit()).toBeNull();
  });

  it('跨窗口 pendingInit 隔离：旧窗口迟到返回无法写入或消费新窗口待确认目录', () => {
    const ws = createMainWindowState<{ id: number; destroyed: boolean; isDestroyed(): boolean }>();
    const w1 = { id: 1, destroyed: false, isDestroyed() { return this.destroyed; } };
    const w2 = { id: 2, destroyed: false, isDestroyed() { return this.destroyed; } };

    ws.setWindow(w1);
    const oldEpoch = ws.beginPendingInitRequest(w1);
    expect(oldEpoch).not.toBeNull();

    ws.setWindow(w2);
    expect(ws.beginPendingInitRequest(w1)).toBeNull();
    expect(ws.isCurrentPendingInitRequest(oldEpoch!, w1)).toBe(false);

    const newEpoch = ws.beginPendingInitRequest(w2);
    expect(newEpoch).not.toBeNull();
    expect(ws.isCurrentPendingInitRequest(newEpoch!, w2)).toBe(true);

    expect(ws.commitPendingInit(newEpoch!, w2, '/tmp/dir-new')).toBe(true);
    expect(ws.commitPendingInit(oldEpoch!, w1, '/tmp/dir-old')).toBe(false);
    expect(ws.getPendingInit()).toBe('/tmp/dir-new');

    expect(ws.consumePendingInit(w1)).toBeNull();
    expect(ws.consumePendingInit(null)).toBeNull();
    expect(ws.consumePendingInit(w2)).toBe('/tmp/dir-new');
    expect(ws.consumePendingInit(w2)).toBeNull();
  });
});

describe('G1A 回归探针 4 · src/main/index.ts 与 scripts/smoke.mjs 静态基线', () => {
  it('src/main/index.ts 零 win!、零 void RecordStore.closeAll()、保持 openValidated 单参签名并接入生命周期管理', async () => {
    const mainSrc = await fs.readFile(path.join(process.cwd(), 'src/main/index.ts'), 'utf8');
    expect(mainSrc).not.toMatch(/\bwin!/);
    expect(mainSrc).not.toMatch(/void\s+RecordStore\.closeAll\(\)/);
    expect(mainSrc).toContain('createWillQuitHandler');
    expect(mainSrc).toContain('onWindowClosed');
    expect(mainSrc).toContain('openRequestContext');
    expect(mainSrc).toMatch(/async function openValidated\(input: string\)/);
    // P1-2：控制器侧按操作区分严格探测（默认软降级，仅 modifyDiscussionRequirements 显式开启 strict: true）
    expect(mainSrc).toContain('if (opts.strict) throw e;');
    expect(mainSrc).toContain('if (strict && hasProbeError)');
    expect(mainSrc).toContain('getVerifiedChannelsForMain(codexPath, true, { strictProbes: opts?.strict === true })');
    const ctlSrc = await fs.readFile(path.join(process.cwd(), 'src/core/app/task-controller.ts'), 'utf8');
    expect(ctlSrc).toContain('this.o.getVerifiedExecutors({ strict: true })');
  });

  it('scripts/smoke.mjs EXPECTED_API 含 confirmScopeChange、N1A..N4A 与 V3 阶段 A 新增接口（107 项严格字母序）并保留异常退出断言', async () => {
    const smokeSrc = await fs.readFile(path.join(process.cwd(), 'scripts/smoke.mjs'), 'utf8');
    const match = smokeSrc.match(/const EXPECTED_API = (\[[^\]]+\]);/);
    expect(match).not.toBeNull();
    const apiList = JSON.parse(match![1]!.replace(/'/g, '"')) as string[];
    expect(apiList).toHaveLength(107);
    expect(apiList).toContain('confirmScopeChange');
    expect(apiList).toContain('getNoviceEnvSummary');
    expect(apiList).toContain('getBudgetGuard');
    expect(apiList).toContain('saveBudgetGuard');
    expect(apiList).toContain('getEntryMode');
    expect(apiList).toContain('setEntryMode');
    expect(apiList).toContain('listNoviceTemplates');
    expect(apiList).toContain('getRequirementDraft');
    expect(apiList).toContain('saveRequirementDraft');
    expect(apiList).toContain('freezeRequirementSpec');
    expect(apiList).toContain('demoGetState');
    expect(apiList).toContain('demoBootstrap');
    expect(apiList).toContain('demoStartPreview');
    expect(apiList).toContain('demoStopPreview');
    expect(apiList).toContain('demoSubmitAnnotation');
    expect(apiList).toContain('demoRunAcceptance');
    expect(apiList).toContain('demoRevertSnapshot');
    expect(apiList).toContain('publishGetCloudflareConfig');
    expect(apiList).toContain('publishSaveCloudflareConfig');
    expect(apiList).toContain('publishClearCloudflareConfig');
    expect(apiList).toContain('publishGetState');
    expect(apiList).toContain('publishRunPreflight');
    expect(apiList).toContain('publishSaveDomain');
    expect(apiList).toContain('publishProbeDns');
    expect(apiList).toContain('publishExportStaticZip');
    expect(apiList).toContain('publishDeployCloudflare');
    expect(apiList).toContain('publishRollback');
    expect(apiList).toContain('createBlankProject');
    expect(apiList).toContain('listResumeCards');
    expect(apiList).toContain('saveProjectSession');
    expect(apiList).toContain('siteGetWorkspace');
    expect(apiList).toContain('siteMutateContent');
    expect(apiList).toContain('inspirationGetGlobal');
    expect(apiList).toContain('inspirationMutateGlobal');
    expect(apiList).toContain('inspirationGetProject');
    expect(apiList).toContain('inspirationMutateProject');
    expect(apiList).toEqual([...apiList].sort());
    expect(smokeSrc).toContain('r.code !== 0 || r.signal !== null');
  });
});
