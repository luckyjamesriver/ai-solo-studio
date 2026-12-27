import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TaskPrefs } from '../src/core/app/prefs.js';
import { TaskController } from '../src/core/app/task-controller.js';
import type { SandboxCommandRunner } from '../src/core/checks/scripts.js';
import { FakeExecutor } from '../src/core/executor/adapters/fake.js';
import * as G from '../src/core/git/git.js';
import {
  DemoSpecNotFrozenError,
  loadVerifiedFrozenSpec,
  MAX_VISUAL_ANNOTATIONS,
  NOVICE_DEMO_COLLECTION,
  DEFAULT_NOVICE_DEMO_RECORD_ID,
  stopAllDemoPreviewServers,
} from '../src/core/novice/index.js';
import { RecordStore } from '../src/core/persistence/index.js';
import { makeRepo, testSandboxRunner } from './helpers.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function rawHttpGet(port: number, rawPath: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: rawPath }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c as Buffer));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }),
      );
    });
    req.on('error', reject);
    req.end();
  });
}

async function createNoviceProject(opts: {
  pages?: string[];
  contactFormEnabled?: boolean;
  sandboxSpy?: () => void;
  executorFactory?: () => FakeExecutor;
} = {}) {
  const repo = await makeRepo({ 'README.md': '# audit batch 3\n' });
  tempDirs.push(repo);
  const dataDir = await makeTempDir('audit-b3-data-');
  const baseSandbox = testSandboxRunner();
  const countingSandbox: SandboxCommandRunner = {
    async runCommand(req) {
      opts.sandboxSpy?.();
      return baseSandbox.runCommand(req);
    },
  };

  const ctl = new TaskController({
    repo,
    makeExecutor: () => {
      const ex = opts.executorFactory ? opts.executorFactory() : new FakeExecutor([{ do: 'exit', code: 0 }]);
      (ex as unknown as { sandboxRunner: unknown }).sandboxRunner = countingSandbox;
      return ex;
    },
    ...(opts.executorFactory
      ? {
          resolveExecutor: async () => {
            const ex = opts.executorFactory!();
            (ex as unknown as { sandboxRunner: unknown }).sandboxRunner = countingSandbox;
            return { executor: ex, sandboxRunner: countingSandbox };
          },
        }
      : {}),
    fallbackSandboxRunner: countingSandbox,
    pickDirectory: async () => null,
    prefs: new TaskPrefs(dataDir),
  });

  const contactFormEnabled = opts.contactFormEnabled ?? false;
  await ctl.saveRequirementDraft({
    currentStep: 6,
    step1: {
      siteName: '第三批摄影审计站',
      oneLinePositioning: '展示摄影作品集并提供可靠的版本验收闭环',
      siteType: 'portfolio',
      coreGoals: ['展示多页作品与服务'],
      targetVisitors: '潜在客户',
      successCriteria: '无死链接且版本验收严格绑定',
    },
    step2: {
      visitorRoles: ['客户'],
      primaryDevices: ['mobile', 'desktop'],
      coreUserJourney: '首页 -> 作品 -> 联系',
      contactFormEnabled,
      contactFormDelivery: contactFormEnabled ? 'https://formspree.io/f/mbatch3test' : '',
      involvesTransactionsOrAdmin: false,
      transactionOrAdminNote: '',
    },
    step3: {
      pages: opts.pages ?? ['首页', '作品集', '套餐', '关于'],
      mustHaveFeatures: ['作品网格', '透明价格'],
      niceToHaveFeatures: [],
      outOfScope: ['在线支付'],
      acceptanceChecklist: ['排版无死链'],
    },
    step4: {
      visualStyle: '暗调极简',
      colorTone: 'dark',
      templateId: 'astro-portfolio-minimal',
      copyAssetsStatus: 'ready',
      imageAssetsStatus: 'ready',
      brandNotes: '',
    },
    step5: {
      deployPlatform: 'cloudflare_pages',
      staticZipFallback: true,
      customDomainPlan: 'buy_later',
      customDomainName: '',
      mainlandChinaAccessConcern: false,
      budgetPreference: '免费起步',
      maintenancePreference: '按季维护',
      privacyAndDataNote: '仅用于回复咨询',
    },
    step6: {
      openQuestions: [],
      assumptions: [{ id: 'A1', statement: '纯展示站点', confirmed: true }],
    },
  });

  return { repo, dataDir, ctl };
}

afterEach(async () => {
  await stopAllDemoPreviewServers().catch(() => undefined);
  await RecordStore.closeAll().catch(() => undefined);
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('审计第三批 #08 / #09：冻结规格完整性校验与中断重试恢复', () => {
  it('#08 文件名为 v1.0 但内部 specVersion 被篡改为 v1.7 或摘要篡改时，加载与发布预检一律阻断', async () => {
    const { repo, ctl } = await createNoviceProject();
    const frozen = await ctl.freezeRequirementSpec();
    await ctl.demoBootstrap({ stage: 'demo_3_candidate' });
    await ctl.demoRunAcceptance({
      expectedCommitSha: await G.headSha(repo), expectedStage: 'demo_3_candidate',
      userConfirmations: {
        layoutResponsive: true,
        coreFlow: true,
        copyAndAssets: true,
        annotationsResolved: true,
      },
    });
    expect((await ctl.publishRunPreflight()).preflight.status).toBe('ready');

    // 篡改 spec.v1.0.json 内部 specVersion -> v1.7
    const specJsonPath = path.join(repo, 'docs', 'requirements', 'spec.v1.0.json');
    const origJson = await fs.readFile(specJsonPath, 'utf8');
    const tamperedVersion = origJson.replace('"specVersion": "v1.0"', '"specVersion": "v1.7"');
    await fs.writeFile(specJsonPath, tamperedVersion, 'utf8');

    await expect(loadVerifiedFrozenSpec(repo, 'v1.0')).rejects.toThrow(DemoSpecNotFrozenError);
    const pfBadVer = await ctl.publishRunPreflight();
    expect(pfBadVer.preflight.status).toBe('blocked');
    expect(pfBadVer.preflight.items.find((i) => i.code === 'spec_not_frozen')).toBeTruthy();

    // 即使版本仍是 v1.0，但内容被微改导致 SHA-256 与冻结记录不符 -> 同样阻断
    await fs.writeFile(specJsonPath, `${origJson}\n`, 'utf8');
    await expect(
      loadVerifiedFrozenSpec(repo, 'v1.0', {
        expectedSpecJsonSha256: frozen.specJsonSha256,
        expectedSpecMdSha256: frozen.specMdSha256,
      }),
    ).rejects.toThrow(DemoSpecNotFrozenError);
    expect((await ctl.demoGetState()).specFrozen).toBe(false);
    expect((await ctl.publishRunPreflight()).preflight.status).toBe('blocked');
  }, 60_000);

  it('#09 单 JSON 无持久化归属证明时拒绝覆盖，也不补写 MD', async () => {
    const { repo, ctl } = await createNoviceProject();
    const reqDir = path.join(repo, 'docs', 'requirements');
    await fs.mkdir(reqDir, { recursive: true });
    const json = path.join(reqDir, 'spec.v1.0.json');
    await fs.writeFile(json, '{"partial":true}', 'utf8');
    await expect(ctl.freezeRequirementSpec()).rejects.toMatchObject({ name: 'RequirementFrozenError' });
    expect((await ctl.getRequirementDraft()).draft.step6.status).toBe('draft');
    expect(await fs.readFile(json, 'utf8')).toBe('{"partial":true}');
    expect(await fs.readdir(reqDir)).toEqual(['spec.v1.0.json']);
  });
});

describe('审计第三批 #10 & 设计问题 2：人工验收版本绑定与勾选不重跑机器检查', () => {
  it('勾选 4 项人工确认（user_only）零次重跑机器检查；内容变更、阶段切换或回滚均立即失效旧人工确认', async () => {
    let sandboxRuns = 0;
    const { repo, ctl } = await createNoviceProject({
      sandboxSpy: () => {
        sandboxRuns += 1;
      },
    });
    await ctl.freezeRequirementSpec();
    await ctl.demoBootstrap({ stage: 'demo_3_candidate' });

    // 1. 先跑一次机器验收（build + test = 2 次沙箱命令）
    const afterMachine = await ctl.demoRunAcceptance({ mode: 'machine_only' });
    expect(afterMachine.acceptance.machineTrack.status).toBe('passed');
    expect(afterMachine.acceptance.userTrack.status).toBe('pending');
    const runsAfterMachine = sandboxRuns;
    const viewed = { expectedCommitSha: afterMachine.currentCommitSha, expectedStage: afterMachine.currentStage };
    expect(runsAfterMachine).toBeGreaterThan(0);

    // 2. 逐项勾选 4 项人工确认（user_only 模式）-> 绝不重复执行沙箱机器检查
    await ctl.demoRunAcceptance({ ...viewed, mode: 'user_only', userConfirmations: { layoutResponsive: true } });
    await ctl.demoRunAcceptance({ ...viewed, mode: 'user_only', userConfirmations: { coreFlow: true } });
    await ctl.demoRunAcceptance({ ...viewed, mode: 'user_only', userConfirmations: { copyAndAssets: true } });
    const unlocked = await ctl.demoRunAcceptance({
      ...viewed, mode: 'user_only',
      userConfirmations: { annotationsResolved: true },
    });
    expect(sandboxRuns).toBe(runsAfterMachine); // 0 次多余机器检查！
    expect(unlocked.acceptance.userTrack.status).toBe('passed');
    expect(unlocked.acceptance.userTrack.confirmedCommitSha).toBe(unlocked.currentCommitSha);
    expect(unlocked.acceptance.publishUnlocked).toBe(true);

    // 3. 修改站点内容并提交新版本 -> 人工验收必须同步失效为 pending，绝不沿用旧 passed
    const idxPath = path.join(repo, 'index.html');
    const orig = await fs.readFile(idxPath, 'utf8');
    await fs.writeFile(idxPath, orig.replace('第三批摄影审计站', '第三批摄影审计站·新版'), 'utf8');
    await G.commitPaths(repo, ['index.html'], 'update title');

    const afterCommit = await ctl.demoGetState();
    expect(afterCommit.acceptance.machineTrack.status).toBe('not_run');
    expect(afterCommit.acceptance.userTrack.status).toBe('pending');
    expect(afterCommit.acceptance.userTrack.confirmations.layoutResponsive).toBe(false);
    expect(afterCommit.acceptance.publishUnlocked).toBe(false);

    // 4. 重新通过双轨后，切换回 Demo 2 阶段 -> 人工验收必须重置
    await ctl.demoRunAcceptance({
      expectedCommitSha: await G.headSha(repo), expectedStage: 'demo_3_candidate',
      userConfirmations: {
        layoutResponsive: true,
        coreFlow: true,
        copyAndAssets: true,
        annotationsResolved: true,
      },
    });
    const downgraded = await ctl.demoBootstrap({ stage: 'demo_2_interactive' });
    expect(downgraded.acceptance.userTrack.status).toBe('pending');
    expect(downgraded.acceptance.publishUnlocked).toBe(false);
  }, 60_000);
});

describe('审计第三批 #11 / #12 / #13：首次快照回滚、批注任务同步与 500 上限防孤儿任务', () => {
  it('#11 回滚首次初始化快照至建站前（无 index.html）后，状态正确重置为未初始化且发布锁定', async () => {
    const { repo, ctl } = await createNoviceProject();
    await ctl.freezeRequirementSpec();
    const booted = await ctl.demoBootstrap({ stage: 'demo_3_candidate' });
    expect(booted.initialized).toBe(true);
    const firstSnap = booted.snapshots[0]!;
    expect(firstSnap).toBeDefined();

    await ctl.demoRunAcceptance({
      expectedCommitSha: await G.headSha(repo), expectedStage: 'demo_3_candidate',
      userConfirmations: {
        layoutResponsive: true,
        coreFlow: true,
        copyAndAssets: true,
        annotationsResolved: true,
      },
    });

    const reverted = await ctl.demoRevertSnapshot(firstSnap.id);
    await expect(fs.stat(path.join(repo, 'index.html'))).rejects.toThrow();
    expect(reverted.state.initialized).toBe(false);
    expect(reverted.state.currentStage).toBeNull();
    expect(reverted.state.baselineCommitSha).toBeNull();
    expect(reverted.state.acceptance.userTrack.status).toBe('pending');
    expect(reverted.state.acceptance.publishUnlocked).toBe(false);
  }, 60_000);

  it('#12 批注关联任务放弃后不再阻断发布；已保存批注任务撤销后重新变为待处理', async () => {
    let nextHtml = '';
    const { repo, ctl } = await createNoviceProject({
      executorFactory: () =>
        new FakeExecutor([
          { do: 'write', path: 'index.html', content: nextHtml },
          { do: 'exit', code: 0 },
        ]),
    });
    await ctl.freezeRequirementSpec();
    await ctl.demoBootstrap({ stage: 'demo_3_candidate' });

    // 1. 提交批注 A 并放弃其关联任务 -> 批注标记为 discarded，不再阻断 annotationsResolved
    const subA = await ctl.demoSubmitAnnotation({
      route: '/',
      selector: 'h1',
      boundingBox: { x: 10, y: 10, width: 100, height: 30 },
      comment: '这条批注稍后放弃',
    });
    await ctl.discardTask(subA.task.id);

    const afterDiscard = await ctl.demoGetState();
    expect(afterDiscard.annotations[0]?.status).toBe('discarded');
    const accAfterDiscard = await ctl.demoRunAcceptance({
      expectedCommitSha: await G.headSha(repo), expectedStage: 'demo_3_candidate',
      userConfirmations: {
        layoutResponsive: true,
        coreFlow: true,
        copyAndAssets: true,
        annotationsResolved: true,
      },
    });
    expect(accAfterDiscard.acceptance.publishUnlocked).toBe(true);

    // 2. 提交批注 B，执行保存使其 resolved，随后撤销该任务 -> 批注必须重新打开为 pending
    const origHtml = await fs.readFile(path.join(repo, 'index.html'), 'utf8');
    nextHtml = origHtml.replace('第三批摄影审计站', '第三批摄影审计站·已改');
    const subB = await ctl.demoSubmitAnnotation({
      route: '/',
      selector: 'h1',
      boundingBox: { x: 10, y: 10, width: 100, height: 30 },
      comment: '修改主标题用于测试撤销同步',
    });
    await ctl.skipDiscussion(subB.task.id);
    await ctl.savePlan(subB.task.id, {
      goal: '修改主标题',
      criteria: ['主标题已修改'],
      mode: 'standard',
      network: false,
    });
    await ctl.start(subB.task.id, false);
    let av = await ctl.getAcceptanceView(subB.task.id);
    for (let i = 0; i < 200 && (av.state !== 'reviewing' || av.busy); i++) {
      await new Promise((r) => setTimeout(r, 20));
      av = await ctl.getAcceptanceView(subB.task.id);
    }
    av = (await ctl.skipPreview(subB.task.id, av.version)).view;
    for (const c of av.criteria) av = (await ctl.confirmCriterion(subB.task.id, c.id, av.version)).view;
    if (av.overall.needed) av = (await ctl.confirmOverall(subB.task.id, av.version)).view;
    const s1 = await ctl.saveTask(subB.task.id, av.version);
    if (!s1.ok) {
      const s2 = await ctl.saveUncheckedTask(subB.task.id, s1.view.version);
      expect(s2.ok).toBe(true);
    }

    const afterSave = await ctl.demoGetState();
    const annB = afterSave.annotations.find((a) => a.id === subB.annotation.id)!;
    expect(annB.resolvedCommitSha).toMatch(/^[a-f0-9]{40}$/);
    expect(annB.status).toBe('resolved');

    // 撤销任务 B
    const undoRes = await ctl.undoSave(subB.task.id);
    expect(undoRes.ok).toBe(true);
    const afterUndo = await ctl.demoGetState();
    const annBAfterUndo = afterUndo.annotations.find((a) => a.id === subB.annotation.id)!;
    expect(annBAfterUndo.resolvedCommitSha).toBeNull();
    expect(annBAfterUndo.status).toBe('pending');
  }, 60_000);

  it('#13 批注已达 500 上限时立即拒绝提交，绝不先创建孤儿任务', async () => {
    const { ctl } = await createNoviceProject();
    await ctl.freezeRequirementSpec();
    await ctl.demoBootstrap({ stage: 'demo_1_visual' });

    // 直接向 Demo 记录填入 500 条合法历史批注模拟达到上限
    const store = await ctl.openRecordStore();
    const demoRepo = store.repo(NOVICE_DEMO_COLLECTION);
    const cur = (await demoRepo.get(DEFAULT_NOVICE_DEMO_RECORD_ID))!;
    const fullAnnotations = Array.from({ length: MAX_VISUAL_ANNOTATIONS }, (_, i) => ({
      id: `ann-full-${i + 1}`,
      demoStage: 'demo_1_visual' as const,
      pagePath: '/',
      selector: 'h1',
      elementText: 'title',
      boundingBox: { x: 1, y: 1, width: 10, height: 10 },
      comment: `历史批注 ${i + 1}`,
      createdAt: '2026-12-26T00:00:00.000Z',
      linkedTaskId: null,
      resolvedCommitSha: null,
    }));
    const commitRes = await demoRepo.commit(
      DEFAULT_NOVICE_DEMO_RECORD_ID,
      {
        runId: 'novice-demo',
        attemptId: RecordStore.newAttemptId(),
        expectedRevision: cur.revision,
      },
      { ...cur.value, annotations: fullAnnotations },
    );
    expect(commitRes.ok).toBe(true);

    const tasksBefore = (await ctl.listTasksRaw()).length;
    await expect(
      ctl.demoSubmitAnnotation({
        route: '/',
        selector: 'h1',
        boundingBox: { x: 5, y: 5, width: 50, height: 20 },
        comment: '第 501 条批注',
      }),
    ).rejects.toThrow(/上限/);
    await expect(
      ctl.demoSubmitAnnotation({
        route: '/',
        selector: 'h1',
        boundingBox: { x: 5, y: 5, width: 50, height: 20 },
        comment: '第 502 条批注',
      }),
    ).rejects.toThrow(/上限/);
    expect((await ctl.listTasksRaw()).length).toBe(tasksBefore);
  });
});

describe('审计第三批 #25 / #26：多页导航零死链接自检与真实 DOM 拾取/历史快照预览路由', () => {
  it('#25 设置 7 个页面时生成全部目标区块零死链接，且人为删除区块后 test-site.mjs 立即拦截', async () => {
    const { repo, ctl } = await createNoviceProject({
      pages: ['首页', '人像', '婚礼', '旅拍', '套餐', '客片评价', '关于与联系'],
    });
    await ctl.freezeRequirementSpec();
    await ctl.demoBootstrap({ stage: 'demo_3_candidate' });

    const html = await fs.readFile(path.join(repo, 'index.html'), 'utf8');
    for (let i = 1; i <= 6; i++) {
      expect(html).toContain(`href="#page-sec-${i}"`);
      expect(html).toContain(`id="page-sec-${i}"`);
    }
    // 正常通过自检
    expect(() => execFileSync(process.execPath, ['scripts/test-site.mjs'], { cwd: repo })).not.toThrow();

    // 人为制造死链接（删掉 id="page-sec-5"）-> 自检脚本必须非零退出报错
    await fs.writeFile(path.join(repo, 'index.html'), html.replace('id="page-sec-5"', 'id="broken-sec"'), 'utf8');
    expect(() => execFileSync(process.execPath, ['scripts/test-site.mjs'], { cwd: repo })).toThrow();
  });

  it('#26 预览服务注入受控只读拾取脚本并提供受控 /__studio_rev/<sha>/ 历史快照对比路由', async () => {
    const { repo, ctl } = await createNoviceProject();
    await ctl.freezeRequirementSpec();
    const d1 = await ctl.demoBootstrap({ stage: 'demo_1_visual' });
    const sha1 = d1.currentCommitSha!;
    const d2 = await ctl.demoBootstrap({ stage: 'demo_2_interactive' });
    const sha2 = d2.currentCommitSha!;

    const preview = await ctl.demoStartPreview();
    expect(preview.active).toBe(true);
    const port = preview.port!;

    const home = await rawHttpGet(port, '/');
    expect(home.status).toBe(200);
    expect(home.body).toContain('/__studio_inspector.js');

    const inspector = await rawHttpGet(port, '/__studio_inspector.js');
    expect(inspector.status).toBe(200);
    expect(inspector.body).toContain('studio:element_picked');

    const rev1 = await rawHttpGet(port, `/__studio_rev/${sha1}/index.html`);
    expect(rev1.status).toBe(200);
    expect(rev1.body).toContain('data-demo-stage="demo_1_visual"');
    expect(rev1.body).toContain(`/__studio_rev/${sha1}/styles.css`);

    const rev2 = await rawHttpGet(port, `/__studio_rev/${sha2}/index.html`);
    expect(rev2.status).toBe(200);
    expect(rev2.body).toContain('data-demo-stage="demo_2_interactive"');

    // 安全拦截：非法 SHA、工程文件 package.json 与越界路径一律 403
    expect((await rawHttpGet(port, `/__studio_rev/${sha1}/package.json`)).status).toBe(403);
    expect((await rawHttpGet(port, `/__studio_rev/${sha1}/../.git/HEAD`)).status).toBe(403);
    expect((await rawHttpGet(port, `/__studio_rev/${'0'.repeat(40)}/index.html`)).status).toBe(403);
  });
});
