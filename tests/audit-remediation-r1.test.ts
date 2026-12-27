import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ProviderProfileStore, type SecretVault } from '../src/core/app/provider-profiles.js';
import type { Executor, ExecutorEvent, ExecutorRun } from '../src/core/executor/types.js';
import * as G from '../src/core/git/git.js';
import {
  CloudflareDeploymentFailedError,
  CloudflarePagesClient,
} from '../src/core/novice/cloudflare-pages.js';
import { DemoPreviewServer } from '../src/core/novice/demo-preview-server.js';
import {
  buildDualTrackAcceptance,
  createInitialUserTrack,
} from '../src/core/novice/demo-state.js';
import { DemoStore } from '../src/core/novice/demo-store.js';
import {
  RequirementFrozenError,
  RequirementsStore,
} from '../src/core/novice/requirements-store.js';
import { listNoviceTemplates } from '../src/core/novice/template-catalog.js';
import {
  assembleProductionSiteBundle,
  StaticBundleSecurityError,
} from '../src/core/novice/static-zip.js';
import { RecordStore } from '../src/core/persistence/index.js';
import { run } from '../src/core/proc/run.js';
import { TaskRunner } from '../src/core/task/runner.js';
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

function httpGetBuffer(
  port: number,
  reqPath: string,
): Promise<{ status: number; body: Buffer; contentType: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method: 'GET', path: reqPath },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks),
            contentType: String(res.headers['content-type'] ?? ''),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function prepareCompleteRequirements(
  repo: string,
  getRecordStore?: () => Promise<RecordStore>,
): Promise<RequirementsStore> {
  await G.ensureStudioIgnored(repo);
  const rs = getRecordStore ?? (() => RecordStore.open(path.join(repo, '.studio')));
  const store = new RequirementsStore({ projectRoot: repo, getRecordStore: rs });
  await store.saveDraftPatch({
    currentStep: 1,
    step1: {
      siteName: '极光作品集',
      oneLinePositioning: '独立设计师作品展示与咨询',
      siteType: 'portfolio',
      coreGoals: ['展示作品集'],
      targetVisitors: '潜在合作客户',
      successCriteria: '收到有效咨询',
    },
  });
  await store.saveDraftPatch({
    currentStep: 2,
    step2: {
      visitorRoles: ['客户'],
      primaryDevices: ['desktop', 'mobile'],
      coreUserJourney: '首页浏览 -> 联系留言',
      contactFormEnabled: true,
      contactFormDelivery: 'https://formspree.io/f/r1test99',
      involvesTransactionsOrAdmin: false,
      transactionOrAdminNote: '',
    },
  });
  await store.saveDraftPatch({
    currentStep: 3,
    step3: {
      pages: ['首页', '作品', '关于', '联系'],
      mustHaveFeatures: ['作品展示', '留言表单'],
      niceToHaveFeatures: [],
      outOfScope: ['在线支付'],
      acceptanceChecklist: ['桌面端与手机端排版正常'],
    },
  });
  await store.saveDraftPatch({
    currentStep: 4,
    step4: {
      visualStyle: '极简留白',
      colorTone: 'light',
      templateId: listNoviceTemplates()[0]!.id,
      copyAssetsStatus: 'ready',
      imageAssetsStatus: 'ready',
      brandNotes: '',
    },
  });
  await store.saveDraftPatch({
    currentStep: 5,
    step5: {
      deployPlatform: 'cloudflare_pages',
      staticZipFallback: true,
      customDomainPlan: 'subdomain_only',
      customDomainName: '',
      mainlandChinaAccessConcern: false,
      budgetPreference: '免费额度',
      maintenancePreference: '低频维护',
      privacyAndDataNote: '不采集额外隐私',
    },
  });
  const view = await store.getOrCreateDraft();
  await store.saveDraftPatch({
    currentStep: 6,
    step6: {
      assumptions: view.draft.step6.assumptions.map((a) => ({ ...a, confirmed: true })),
      openQuestions: view.draft.step6.openQuestions.map((q) => ({
        ...q,
        status: 'answered' as const,
        answer: '已确认',
      })),
    },
  });
  return store;
}

afterEach(async () => {
  await RecordStore.closeAll().catch(() => undefined);
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('CONTROL-P1-01：/__studio_rev/<sha>/ 历史快照二进制无损、模式拦截与根相对资源重写', () => {
  it('高字节 PNG 与 WOFF2 二进制按原样 Buffer 逐字节无损返回，且 120000 符号链接条目一律拒绝（403）', async () => {
    const repo = await makeRepo({ 'index.html': '<!doctype html><html><body>v1</body></html>\n' });
    tempDirs.push(repo);

    // 构造包含非 UTF-8 高字节（0x89, 0xFF, 0xFE, 0x80, 0x00 等）的 PNG 与 WOFF2 样本
    const pngV1 = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0xff, 0xfe, 0xfd, 0x80, 0x81, 0xc0, 0xc1, 0x00,
    ]);
    const woff2V1 = Buffer.from([
      0x77, 0x4f, 0x46, 0x32, 0x00, 0x01, 0x00, 0x00,
      0xff, 0xe0, 0x90, 0x85, 0xf5, 0x00, 0xab, 0xcd,
    ]);

    await fs.mkdir(path.join(repo, 'assets'), { recursive: true });
    await fs.writeFile(path.join(repo, 'assets', 'hero.png'), pngV1);
    await fs.writeFile(path.join(repo, 'assets', 'font.woff2'), woff2V1);
    await fs.symlink('/etc/hosts', path.join(repo, 'assets', 'escape.png'));
    await G.git(repo, ['add', 'assets/hero.png', 'assets/font.woff2', 'assets/escape.png']);
    await G.git(repo, ['commit', '-m', 'add v1 binary assets and symlink']);
    const shaV1 = await G.headSha(repo);

    // 在后续提交修改 PNG 与 WOFF2，确保 /__studio_rev/<shaV1>/ 返回的仍是 v1 精确字节而非当前工作区
    const pngV2 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x11, 0x22, 0x33, 0x44]);
    await fs.writeFile(path.join(repo, 'assets', 'hero.png'), pngV2);
    await G.git(repo, ['add', 'assets/hero.png']);
    await G.git(repo, ['commit', '-m', 'update hero png v2']);

    // 直接验证受控 Git 层 readRegularBlobBuffer 拦截 120000 符号链接与 040000 目录
    const symlinkRes = await G.readRegularBlobBuffer(repo, shaV1, 'assets/escape.png', 1024 * 1024);
    expect(symlinkRes).toEqual({ kind: 'forbidden_entry', mode: '120000' });
    const dirRes = await G.readRegularBlobBuffer(repo, shaV1, 'assets', 1024 * 1024);
    expect(dirRes).toEqual({ kind: 'forbidden_entry', mode: '040000' });

    const srv = new DemoPreviewServer(repo);
    const info = await srv.start();
    try {
      const pngResp = await httpGetBuffer(info.port!, `/__studio_rev/${shaV1}/assets/hero.png`);
      expect(pngResp.status).toBe(200);
      expect(pngResp.contentType).toBe('image/png');
      expect(Buffer.compare(pngResp.body, pngV1)).toBe(0);

      const fontResp = await httpGetBuffer(info.port!, `/__studio_rev/${shaV1}/assets/font.woff2`);
      expect(fontResp.status).toBe(200);
      expect(fontResp.contentType).toBe('font/woff2');
      expect(Buffer.compare(fontResp.body, woff2V1)).toBe(0);

      const symResp = await httpGetBuffer(info.port!, `/__studio_rev/${shaV1}/assets/escape.png`);
      expect(symResp.status).toBe(403);
    } finally {
      await srv.stop();
    }
  });

  it('HTML 根相对路径（/styles.css、/assets/hero.png）、./ 与裸相对路径及 CSS url(/...) 全部重写隔离至 /__studio_rev/<sha>/', async () => {
    const repo = await makeRepo({
      'index.html': [
        '<!doctype html>',
        '<html lang="zh-CN"><head>',
        '<link rel="stylesheet" href="/styles.css">',
        '<link rel="icon" href="favicon.ico">',
        '</head><body>',
        '<img src="/assets/hero.png" alt="hero">',
        '<img src="./assets/card.png" alt="card">',
        '<img src="//cdn.example.com/ext.png" alt="ext">',
        '<a href="#gallery">画廊</a>',
        '<a href="https://example.com">外链</a>',
        '<script src="/app.js"></script>',
        '</body></html>',
      ].join('\n'),
      'styles.css': 'body { background: url("/assets/bg.png"); } .ext { background: url("//cdn.example.com/a.png"); }\n',
    });
    tempDirs.push(repo);
    const shaV1 = await G.headSha(repo);

    // 修改工作区为 v2，验证 v1 快照 HTML/CSS 不串版到当前工作区根路径
    await fs.writeFile(path.join(repo, 'styles.css'), 'body { color: red; }\n', 'utf8');
    await G.git(repo, ['add', 'styles.css']);
    await G.git(repo, ['commit', '-m', 'update css v2']);

    const srv = new DemoPreviewServer(repo);
    const info = await srv.start();
    try {
      const htmlResp = await httpGetBuffer(info.port!, `/__studio_rev/${shaV1}/index.html`);
      expect(htmlResp.status).toBe(200);
      const html = htmlResp.body.toString('utf8');
      expect(html).toContain(`href="/__studio_rev/${shaV1}/styles.css"`);
      expect(html).toContain(`href="/__studio_rev/${shaV1}/favicon.ico"`);
      expect(html).toContain(`src="/__studio_rev/${shaV1}/assets/hero.png"`);
      expect(html).toContain(`src="/__studio_rev/${shaV1}/assets/card.png"`);
      expect(html).toContain(`src="/__studio_rev/${shaV1}/app.js"`);
      // 外链、协议相对与页内锚点保持原样
      expect(html).toContain('src="//cdn.example.com/ext.png"');
      expect(html).toContain('href="#gallery"');
      expect(html).toContain('href="https://example.com"');

      const cssResp = await httpGetBuffer(info.port!, `/__studio_rev/${shaV1}/styles.css`);
      expect(cssResp.status).toBe(200);
      const css = cssResp.body.toString('utf8');
      expect(css).toContain(`url("/__studio_rev/${shaV1}/assets/bg.png")`);
      expect(css).toContain('url("//cdn.example.com/a.png")');
    } finally {
      await srv.stop();
    }
  });
});

describe('CONTROL-P1-02：TaskRunner.runTask StaleRunError 退场绝不误删新运行句柄', () => {
  it('旧运行因 StaleRunError 异步退场时，不删除同一 taskId 的新运行句柄，新运行仍受 isBusy 与 stop 管控', async () => {
    const repo = await makeRepo({ 'app.txt': 'hello\n' });
    tempDirs.push(repo);

    let runIdx = 0;
    let firstPersisted!: () => void;
    const run1Ready = new Promise<void>((resolve) => { firstPersisted = resolve; });
    let releaseRun1SecondEvent!: () => void;
    const run1Gate = new Promise<void>((r) => {
      releaseRun1SecondEvent = r;
    });
    let releaseRun2End!: () => void;
    const run2Gate = new Promise<void>((r) => {
      releaseRun2End = r;
    });
    let run1Stopped = 0;
    let run2Stopped = 0;

    const mockExecutor: Executor = {
      id: 'mock-supersede',
      displayName: 'Mock Supersede',
      capabilities: { permissionPrompts: false, resumeAfterStop: false },
      async detect() {
        return { installed: true, loggedIn: 'yes', verified: true };
      },
      start(): ExecutorRun {
        const myIdx = ++runIdx;
        if (myIdx === 1) {
          const events = (async function* (): AsyncGenerator<ExecutorEvent> {
            yield { type: 'message', text: 'run1-first' };
            // TaskRunner 在第一条消息持久化完成后才会请求下一条。
            firstPersisted();
            await run1Gate;
            yield { type: 'message', text: 'run1-after-superseded' };
          })();
          return {
            events,
            async respond() {},
            async stop() {
              run1Stopped += 1;
            },
          };
        }
        const events = (async function* (): AsyncGenerator<ExecutorEvent> {
          yield { type: 'message', text: 'run2-started' };
          await run2Gate;
          yield { type: 'exit', outcome: { kind: 'stopped' } };
        })();
        return {
          events,
          async respond() {},
          async stop() {
            run2Stopped += 1;
            releaseRun2End();
          },
        };
      },
    };

    const runner = new TaskRunner({ repo, executor: mockExecutor, runChecks: false });
    const t = await runner.create('测试取代退场句柄保护');
    await runner.setPlan(t.id, {
      goal: '测试取代退场',
      inScope: [],
      outOfScope: [],
      criteria: [],
      risks: [],
      irreversible: [],
      capabilities: {},
    } as never);
    await runner.approve(t.id);

    // 启动 Run 1，等待其落盘第一条消息并阻塞在 run1Gate
    const run1Promise = runner.start(t.id);
    await run1Ready;
    expect(runner.isBusy(t.id)).toBe(true);

    // 通过新 runId 更新记录使 Run 1 的 runId 失效，同时将 Run 2 挂载为当前活跃句柄
    const curRec = await runner.store.get(t.id);
    expect(curRec).not.toBeNull();
    await runner.store.save(
      { ...curRec!, runId: 'run-supersede-2', updatedAt: new Date().toISOString() },
      { startRun: true },
    );
    const run2Handle = mockExecutor.start({ cwd: repo, prompt: 'run2' });
    (runner as unknown as { runs: Map<string, ExecutorRun> }).runs.set(t.id, run2Handle);

    // 放行 Run 1 的下一条事件 → 触发 StaleRunError → 进入 finally
    releaseRun1SecondEvent();
    await run1Promise;

    expect(run1Stopped).toBeGreaterThanOrEqual(1);
    // 核心断言：Run 2 句柄未被 Run 1 的 finally 误删，isBusy 仍为 true，stop() 准确停止 Run 2
    expect(runner.isBusy(t.id)).toBe(true);
    await runner.stop(t.id);
    expect(run2Stopped).toBe(1);
  });

  it('SELF-P2-11：activeExecutor.start() 同步抛错时退出 running 态，不遗留永久卡死状态', async () => {
    const repo = await makeRepo({ 'app.txt': 'v1\n' });
    tempDirs.push(repo);
    const throwingExec: Executor = {
      id: 'sync-throw',
      displayName: 'Sync Throw',
      capabilities: { permissionPrompts: false, resumeAfterStop: false },
      async detect() {
        return { installed: true, loggedIn: 'yes', verified: true };
      },
      start(): ExecutorRun {
        throw new Error('simulated sync spawn crash');
      },
    };
    const runner = new TaskRunner({ repo, executor: throwingExec, runChecks: false });
    const t = await runner.create('测试同步启动失败');
    await runner.setPlan(t.id, {
      goal: '测试同步启动失败',
      inScope: [],
      outOfScope: [],
      criteria: [],
      risks: [],
      irreversible: [],
      capabilities: {},
    } as never);
    await runner.approve(t.id);

    await expect(runner.start(t.id)).rejects.toThrow(/simulated sync spawn crash/);
    const after = await runner.store.get(t.id);
    expect(after?.state).not.toBe('running');
    expect(runner.isBusy(t.id)).toBe(false);
  });
});

describe('深审新发现 P1（SELF-P1-03 / SELF-P1-04）与 P2 回归测试', () => {
  it('SELF-P1-03：脏工作区下无法写入无版本号（confirmedCommitSha=null）人工验收，且 buildDualTrackAcceptance 绝不放行 null 绑定', async () => {
    const repo = await makeRepo({ 'README.md': '# demo\n' });
    tempDirs.push(repo);
    await G.ensureStudioIgnored(repo);
    const sharedRs = RecordStore.open(path.join(repo, '.studio'));
    const getRecordStore = () => sharedRs;
    const reqStore = await prepareCompleteRequirements(repo, getRecordStore);
    await reqStore.freezeSpec();

    const demo = new DemoStore({
      projectRoot: repo,
      getRecordStore,
      createTask: async () => {
        throw new Error('not used');
      },
      getSandboxRunner: async () => undefined,
      resolveRequirementFreezeState: () => reqStore.getFreezeSnapshot(),
    });
    await demo.bootstrap({ stage: 'demo_3_candidate' });

    // 制造未提交脏改动，验证 user_only 必须拒绝确认，不留 confirmedCommitSha=null 的 passed
    await fs.writeFile(path.join(repo, 'index.html'), '<h1>dirty</h1>\n', 'utf8');
    await expect(
      demo.runAcceptance({
        mode: 'user_only',
        userConfirmations: {
          layoutResponsive: true,
          coreFlow: true,
          copyAndAssets: true,
          annotationsResolved: true,
        },
      }),
    ).rejects.toThrow(/未保存改动/);

    // 即使直接构造 confirmedCommitSha: null 的 userTrack，与已通过机器检查合并时也绝不可解锁发布
    const sha = await G.headSha(repo);
    const dual = buildDualTrackAcceptance(
      {
        status: 'passed',
        checkedCommitSha: sha,
        checkedAt: new Date().toISOString(),
        items: [],
        diagnostics: [],
      },
      {
        ...createInitialUserTrack(false),
        status: 'passed',
        confirmations: {
          layoutResponsive: true,
          coreFlow: true,
          copyAndAssets: true,
          annotationsResolved: true,
        },
        confirmedCommitSha: null,
      },
    );
    expect(dual.publishUnlocked).toBe(false);
    expect(dual.userTrack.status).toBe('pending');
  });

  it('SELF-P1-04：未登记归属的双文件与 Git 跟踪的历史规格均拒绝覆盖', async () => {
    const repo = await makeRepo({ 'README.md': '# freeze retry\n' });
    tempDirs.push(repo);
    const reqStore = await prepareCompleteRequirements(repo);

    // 模拟崩溃残留：status 仍为 draft，且磁盘存在未跟踪的 spec.v1.0.json 与 spec.v1.0.md
    const reqDir = path.join(repo, 'docs', 'requirements');
    await fs.mkdir(reqDir, { recursive: true });
    await fs.writeFile(path.join(reqDir, 'spec.v1.0.json'), '{"partial":true}\n', 'utf8');
    await fs.writeFile(path.join(reqDir, 'spec.v1.0.md'), '# partial\n', 'utf8');

    await expect(reqStore.freezeSpec()).rejects.toBeInstanceOf(RequirementFrozenError);
    expect(await fs.readFile(path.join(reqDir, 'spec.v1.0.json'), 'utf8')).toBe('{"partial":true}\n');
    expect(await fs.readFile(path.join(reqDir, 'spec.v1.0.md'), 'utf8')).toBe('# partial\n');

    // 反向场景：如果另一个仓库的 spec.v1.0.{json,md} 已被 Git 跟踪为历史证据，即使 .studio 处于 draft 也不允许静默覆盖
    const repo2 = await makeRepo({
      'README.md': '# tracked spec\n',
      'docs/requirements/spec.v1.0.json': '{"historical":true}\n',
      'docs/requirements/spec.v1.0.md': '# historical\n',
    });
    tempDirs.push(repo2);
    const reqStore2 = await prepareCompleteRequirements(repo2);
    await expect(reqStore2.freezeSpec()).rejects.toBeInstanceOf(RequirementFrozenError);
  });

  it('SELF-P2-01 / P2-02 / P2-08 / P2-10：缺 app.js 阻断表单打包、CF 回滚校验、并发删服务商不复活、UTF-8 分块回调零乱码', async () => {
    // 1. SELF-P2-01：启用留言表单但缺少 app.js 时阻断打包
    const siteDir = await makeTempDir('r1-missing-appjs-');
    await fs.writeFile(
      path.join(siteDir, 'index.html'),
      '<!doctype html><html lang="zh-CN"><body><form id="contact-form"></form></body></html>',
      'utf8',
    );
    await expect(
      assembleProductionSiteBundle(siteDir, {
        contactFormEnabled: true,
        contactFormEndpoint: 'https://formspree.io/f/r1test99',
      }),
    ).rejects.toBeInstanceOf(StaticBundleSecurityError);

    // 2. SELF-P2-02：CloudflarePagesClient.rollbackDeployment 校验 deployment ID 与失败阶段
    const cfFailed = new CloudflarePagesClient({
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            success: true,
            result: {
              id: 'dep-rollback-fail',
              latest_stage: { name: 'deploy', status: 'failure' },
            },
          }),
          { status: 200 },
        )) as unknown as typeof fetch,
    });
    await expect(
      cfFailed.rollbackDeployment(
        { accountId: '1234567890abcdef1234567890abcdef', apiToken: 'tok-valid-1234567890123456', projectName: 'my-site' },
        'dep-old-1',
      ),
    ).rejects.toBeInstanceOf(CloudflareDeploymentFailedError);

    // 3. SELF-P2-08：saveAndTest 期间服务商被并发删除时拒绝复活已删 ID
    const dataDir = await makeTempDir('r1-provider-del-');
    const store = new ProviderProfileStore(dataDir, makeFakeVault());
    const fastOkFetch = (async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }), {
        status: 200,
      })) as unknown as typeof fetch;
    const created = await store.saveAndTest(
      { presetId: 'deepseek', model: 'deepseek-chat', secret: 'sk-first-secret-1111' },
      { fetchImpl: fastOkFetch },
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    let releaseSlowFetch!: () => void;
    const slowGate = new Promise<void>((r) => {
      releaseSlowFetch = r;
    });
    const updateP = store.saveAndTest(
      { id: created.profile.id, presetId: 'deepseek', model: 'deepseek-reasoner', secret: 'sk-second-secret-2222' },
      {
        fetchImpl: (async () => {
          await slowGate;
          return new Response(
            JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }),
            { status: 200 },
          );
        }) as unknown as typeof fetch,
      },
    );
    await new Promise((r) => setTimeout(r, 20));
    await store.deleteProfile(created.profile.id);
    releaseSlowFetch();
    const updateRes = await updateP;
    expect(updateRes.ok).toBe(false);
    expect(await store.getProfile(created.profile.id)).toBeNull();

    // 4. SELF-P2-10：onStdout 跨分块接收被拆开的多字节 UTF-8 字符不产生乱码 \uFFFD
    const streamed: string[] = [];
    const cwd = await makeTempDir('r1-proc-stream-');
    const pr = await run(
      process.execPath,
      [
        '-e',
        'const b = Buffer.from("你好世界", "utf8"); process.stdout.write(b.subarray(0, 2)); setTimeout(() => { process.stdout.write(b.subarray(2)); }, 20);',
      ],
      {
        cwd,
        onStdout: (chunk) => streamed.push(chunk),
      },
    );
    expect(pr.outcome).toEqual({ kind: 'exited', code: 0 });
    expect(streamed.join('')).toBe('你好世界');
    expect(streamed.join('')).not.toContain('\uFFFD');
  });
});
