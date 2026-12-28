import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TaskPrefs } from '../src/core/app/prefs.js';
import { TaskController } from '../src/core/app/task-controller.js';
import { FakeExecutor } from '../src/core/executor/adapters/fake.js';
import * as G from '../src/core/git/git.js';
import {
  DemoScaffoldDirtyWorkspaceError,
  DemoScaffoldFileConflictError,
  scaffoldNoviceSite,
} from '../src/core/novice/site-scaffold.js';
import { RecordStore, type CollectionDef } from '../src/core/persistence/index.js';
import { TaskRunner } from '../src/core/task/runner.js';
import { makeRepo, testSandboxRunner } from './helpers.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await RecordStore.closeAll().catch(() => undefined);
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function setupFrozenNoviceRepo(initialFiles: Record<string, string> = { 'README.md': '# seed\n' }) {
  const repo = await makeRepo(initialFiles);
  tempDirs.push(repo);
  const dataDir = await makeTempDir('audit-b1-data-');
  const ctl = new TaskController({
    repo,
    makeExecutor: () => {
      const ex = new FakeExecutor([{ do: 'exit', code: 0 }]);
      (ex as unknown as { sandboxRunner: unknown }).sandboxRunner = testSandboxRunner();
      return ex;
    },
    fallbackSandboxRunner: testSandboxRunner(),
    pickDirectory: async () => null,
    prefs: new TaskPrefs(dataDir),
  });
  await ctl.saveRequirementDraft({
    currentStep: 6,
    step1: {
      siteName: '光影摄影工作室',
      oneLinePositioning: '专注城市人像与婚礼纪实摄影展示与档期留言咨询',
      siteType: 'portfolio',
      coreGoals: ['展示作品集'],
      targetVisitors: '准备预约摄影的访客',
      successCriteria: '清晰浏览与预约咨询',
    },
    step2: {
      visitorRoles: ['客户'],
      primaryDevices: ['mobile', 'desktop'],
      coreUserJourney: '看作品 -> 填留言',
      contactFormEnabled: false,
      contactFormDelivery: '',
      involvesTransactionsOrAdmin: false,
      transactionOrAdminNote: '',
    },
    step3: {
      pages: ['首页', '作品', '关于'],
      mustHaveFeatures: ['作品网格'],
      niceToHaveFeatures: [],
      outOfScope: ['在线支付'],
      acceptanceChecklist: ['排版正常'],
    },
    step4: {
      visualStyle: '极简',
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
      maintenancePreference: '按季更新',
      privacyAndDataNote: '仅收集必要咨询信息',
    },
    step6: {
      openQuestions: [],
      assumptions: [{ id: 'A1', statement: '纯展示站点', confirmed: true }],
    },
  });
  await ctl.freezeRequirementSpec();
  return { repo, dataDir, ctl };
}

describe('审计第一批 #01：初始化 Demo 禁止覆盖用户未保存与已有冲突文件', () => {
  it('工作区存在未保存的同名脚手架文件（app.js / package.json / index.html）时立即拒绝，原始内容逐字节完好', async () => {
    const { repo, ctl } = await setupFrozenNoviceRepo();
    const headBefore = await G.headSha(repo);

    await fs.writeFile(path.join(repo, 'app.js'), '// USER UNSAVED APP\n', 'utf8');
    await fs.writeFile(path.join(repo, 'package.json'), '{"name":"user-unsaved"}\n', 'utf8');
    await fs.writeFile(path.join(repo, 'index.html'), '<h1>USER UNSAVED</h1>\n', 'utf8');

    await expect(
      scaffoldNoviceSite({ projectRoot: repo, stage: 'demo_1_visual' }),
    ).rejects.toThrow(DemoScaffoldDirtyWorkspaceError);
    await expect(ctl.demoBootstrap({ stage: 'demo_1_visual' })).rejects.toThrow(
      DemoScaffoldDirtyWorkspaceError,
    );

    expect(await fs.readFile(path.join(repo, 'app.js'), 'utf8')).toBe('// USER UNSAVED APP\n');
    expect(await fs.readFile(path.join(repo, 'package.json'), 'utf8')).toBe('{"name":"user-unsaved"}\n');
    expect(await fs.readFile(path.join(repo, 'index.html'), 'utf8')).toBe('<h1>USER UNSAVED</h1>\n');
    expect(await G.headSha(repo)).toBe(headBefore);
  });

  it('已提交的已有项目同名文件首次初始化默认拒绝覆盖，显式 confirmOverwriteExisting 确认后才经独立工作副本原子应用', async () => {
    const { repo, ctl } = await setupFrozenNoviceRepo({
      'README.md': '# existing app\n',
      'index.html': '<h1>EXISTING SITE</h1>\n',
      'app.js': 'console.log("existing");\n',
    });
    const headBefore = await G.headSha(repo);

    const conflict = await ctl.demoBootstrap({ stage: 'demo_1_visual' }).catch((e: unknown) => e);
    expect(conflict).toBeInstanceOf(DemoScaffoldFileConflictError);
    if (!(conflict instanceof DemoScaffoldFileConflictError)) throw new Error('缺少确认指纹');
    expect(await fs.readFile(path.join(repo, 'index.html'), 'utf8')).toBe('<h1>EXISTING SITE</h1>\n');
    expect(await fs.readFile(path.join(repo, 'app.js'), 'utf8')).toBe('console.log("existing");\n');
    expect(await G.headSha(repo)).toBe(headBefore);

    // 显式确认允许覆盖已有已提交文件后才执行
    const state = await ctl.demoBootstrap({
      stage: 'demo_1_visual',
      confirmOverwriteExisting: true,
      confirmedConflictSignature: conflict.signature,
    });
    expect(state.initialized).toBe(true);
    expect(state.currentCommitSha).not.toBe(headBefore);
    expect(await G.isClean(repo)).toBe(true);
  });
});

interface SampleRec {
  id: string;
  target: string;
  items: string[];
}

const SAMPLE_DEF: CollectionDef<SampleRec> = {
  name: 'samples',
  schemaVersion: 1,
  schema: z.object({
    id: z.string(),
    target: z.string(),
    items: z.array(z.string()),
  }),
};

describe('审计第一批 #02 / #21 / #22：RecordStore 日志断层恢复保护、运行身份保留与精确临时清理', () => {
  it('#02 中间日志行损坏时停止该记录增量恢复，完好记录文件不被错误旧版增量覆盖', async () => {
    const dir = await makeTempDir('audit-b1-loggap-');
    const store = await RecordStore.open(dir);
    const repo = store.repo(SAMPLE_DEF);
    await repo.commit(
      'r1',
      { runId: 'run-1', attemptId: 'att-1', expectedRevision: 0, startRun: true },
      { id: 'r1', target: 'v1', items: ['a'] },
    );
    await repo.commit(
      'r1',
      { runId: 'run-1', attemptId: 'att-2', expectedRevision: 1 },
      { id: 'r1', target: 'v2', items: ['a', 'b'] },
    );
    await repo.commit(
      'r1',
      { runId: 'run-1', attemptId: 'att-3', expectedRevision: 2 },
      { id: 'r1', target: 'v2', items: ['a', 'b', 'c'] },
    );
    await store.close();

    // 损坏第二条日志（revision 2）
    const logPath = path.join(dir, 'events.jsonl');
    const lines = (await fs.readFile(logPath, 'utf8')).trimEnd().split('\n');
    expect(lines.length).toBe(3);
    lines[1] = '{CORRUPTED_MID_LINE';
    await fs.writeFile(logPath, `${lines.join('\n')}\n`, 'utf8');

    const reopened = await RecordStore.open(dir);
    expect(reopened.report.diverged).toEqual([]);
    expect(reopened.report.rebuilt).toEqual([]);
    expect(reopened.report.warnings.some((w) => w.includes('修订号不连续') || w.includes('修订断裂'))).toBe(true);

    const rec = await reopened.repo(SAMPLE_DEF).get('r1');
    expect(rec?.revision).toBe(3);
    expect(rec?.value).toEqual({ id: 'r1', target: 'v2', items: ['a', 'b', 'c'] });
  });

  it('#21 日志丢失后 adopt 补录保留 currentRunId，后续重建仍拦截旧 runId 提交', async () => {
    const dir = await makeTempDir('audit-b1-runid-');
    const store = await RecordStore.open(dir);
    const repo = store.repo(SAMPLE_DEF);
    await repo.commit(
      'r1',
      { runId: 'run-old', attemptId: 'att-1', expectedRevision: 0, startRun: true },
      { id: 'r1', target: 'v1', items: ['a'] },
    );
    await repo.commit(
      'r1',
      { runId: 'run-new', attemptId: 'att-2', expectedRevision: 1, startRun: true },
      { id: 'r1', target: 'v2', items: ['a', 'b'] },
    );
    await store.close();

    // 模拟事件日志丢失，打开触发 adopt 补录
    await fs.rm(path.join(dir, 'events.jsonl'));
    const s2 = await RecordStore.open(dir);
    expect(s2.report.adopted).toContain('samples/r1');
    await s2.close();

    // 再模拟汇总文件丢失，从 adopt 日志重建
    await fs.rm(path.join(dir, 'records', 'samples', 'r1.json'));
    const s3 = await RecordStore.open(dir);
    expect(s3.report.rebuilt).toContain('samples/r1');
    const restored = await s3.repo(SAMPLE_DEF).get('r1');
    expect(restored?.currentRunId).toBe('run-new');

    // 旧 runId 必须被拒绝
    const stale = await s3.repo(SAMPLE_DEF).commit(
      'r1',
      { runId: 'run-old', attemptId: 'att-3', expectedRevision: 2 },
      { id: 'r1', target: 'hacked', items: [] },
    );
    expect(stale).toEqual({ ok: false, reason: 'stale_run', currentRunId: 'run-new' });
  });

  it('#22 启动清理只删除 write-file-atomic 临时文件（<id>.json.<数字>），保留 notes.md 等无关文件与子目录', async () => {
    const dir = await makeTempDir('audit-b1-cleanup-');
    const store = await RecordStore.open(dir);
    await store.repo(SAMPLE_DEF).commit(
      'r1',
      { runId: 'run-1', attemptId: 'att-1', expectedRevision: 0, startRun: true },
      { id: 'r1', target: 'v1', items: [] },
    );
    await store.close();

    const colDir = path.join(dir, 'records', 'samples');
    await fs.writeFile(path.join(colDir, 'r1.json.987654321'), 'partial', 'utf8');
    await fs.writeFile(path.join(colDir, 'notes.md'), '# keep me\n', 'utf8');
    await fs.mkdir(path.join(colDir, 'extra-subdir'), { recursive: true });

    const s2 = await RecordStore.open(dir);
    expect(s2.report.removedTemp).toEqual(['r1.json.987654321']);
    expect(await fs.readFile(path.join(colDir, 'notes.md'), 'utf8')).toBe('# keep me\n');
    expect((await fs.stat(path.join(colDir, 'extra-subdir'))).isDirectory()).toBe(true);
  });
});

describe('审计第一批 #03：项目级主仓写入互斥锁防止并发保存与撤销互相覆盖', () => {
  it('任务 A 撤销与任务 B 保存并发执行时严格串行，绝不会双双成功却丢失 B 的保存成果', async () => {
    const repo = await makeRepo({ 'a.txt': 'init-a\n', 'b.txt': 'init-b\n' });
    tempDirs.push(repo);
    const exec = new FakeExecutor((prompt) => {
      if (prompt.includes('目标：任务A')) {
        return [{ do: 'write', path: 'a.txt', content: 'from-A\n' }];
      }
      return [{ do: 'write', path: 'b.txt', content: 'from-B\n' }];
    });
    const runner = new TaskRunner({ repo, executor: exec, runChecks: false });

    const mk = async (goal: string) => {
      const t = await runner.create(goal);
      await runner.setPlan(t.id, {
        goal,
        inScope: [],
        outOfScope: [],
        criteria: [],
        risks: [],
        irreversible: [],
        capabilities: {},
      } as never);
      await runner.approve(t.id);
      return t.id;
    };

    const taskA = await mk('任务A');
    const taskB = await mk('任务B');
    await Promise.all([runner.start(taskA), runner.start(taskB)]);
    await runner.confirm(taskA, { overall: true });
    await runner.confirm(taskB, { overall: true });

    // 先保存任务 A
    expect(await runner.save(taskA, { confirmUnchecked: true })).toMatchObject({ ok: true });
    expect(await fs.readFile(path.join(repo, 'a.txt'), 'utf8')).toBe('from-A\n');

    // 并发执行 undo(A) 与 save(B)
    const [undoRes, saveBRes] = await Promise.all([
      runner.undo(taskA),
      runner.save(taskB, { confirmUnchecked: true }),
    ]);

    // 无论哪一个先拿到项目级写锁，只要 B 返回保存成功，主工作区中 B 的成果必须完好存在！
    expect(saveBRes.ok).toBe(true);
    expect(await fs.readFile(path.join(repo, 'b.txt'), 'utf8')).toBe('from-B\n');

    if (undoRes.ok) {
      // A 先拿到锁完成撤销，随后 B 在撤销后的最新 HEAD 上完成保存
      expect(await fs.readFile(path.join(repo, 'a.txt'), 'utf8')).toBe('init-a\n');
    } else {
      // B 先拿到锁完成保存，随后 A 发现 HEAD 已推进并明确拒绝撤销
      expect(undoRes).toMatchObject({ ok: false, reason: 'undo_refused' });
      expect(await fs.readFile(path.join(repo, 'a.txt'), 'utf8')).toBe('from-A\n');
    }
    expect(await G.isClean(repo)).toBe(true);
  });

  it('G.restoreTo 检测到主项目 HEAD 已偏离预期版本时拒绝回退', async () => {
    const repo = await makeRepo({ 'f.txt': 'v1\n' });
    tempDirs.push(repo);
    const sha1 = await G.headSha(repo);
    await fs.writeFile(path.join(repo, 'f.txt'), 'v2\n', 'utf8');
    await G.commitPaths(repo, ['f.txt'], 'v2');
    const sha2 = await G.headSha(repo);
    const branch = await G.currentBranch(repo);

    await expect(
      G.restoreTo(repo, sha1, 'stale restore', { branch, headSha: sha1 }),
    ).rejects.toThrow(/主项目版本已推进/);
    expect(await G.headSha(repo)).toBe(sha2);
    expect(await fs.readFile(path.join(repo, 'f.txt'), 'utf8')).toBe('v2\n');
  });
});
