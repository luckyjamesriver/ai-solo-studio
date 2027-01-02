import { describe, it, expect, afterEach } from 'vitest';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import nodeCrypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  applyRequirementDraftPatch,
  createDefaultRequirementDraft,
  renderFrozenSpec,
  validateRequirementDraftPatch,
} from '../src/core/novice/requirements-schema.js';
import { findNoviceTemplate } from '../src/core/novice/template-catalog.js';

/**
 * Electron 端到端测试（Playwright，驱动真实的 Electron 窗口）。
 * 系统文件夹对话框用测试替身：直接替换主进程里 dialog.showOpenDialog 的返回值，生产代码里没有任何测试开关。
 * 需要真实的显示环境（本机或 macOS CI）；无显示的 Linux CI 不运行本套测试。
 * 每个测试使用独立的应用数据目录（--user-data-dir），不碰真实的最近项目与外发确认记录。
 */
const root = path.resolve(import.meta.dirname, '..');
const electronBin = createRequire(import.meta.url)('electron') as string;
const shotDir = process.env.E2E_SCREENSHOT_DIR;
const stage2ShotDir = process.env.E2E_STAGE2_SHOT_DIR;
const stage3ShotDir = process.env.E2E_STAGE3_SHOT_DIR;
const stage4ShotDir = process.env.E2E_STAGE4_SHOT_DIR;
const stage5ShotDir = process.env.E2E_STAGE5_SHOT_DIR;
const stage5bShotDir = process.env.E2E_STAGE5B_SHOT_DIR;
const stage6ShotDir = process.env.E2E_STAGE6_SHOT_DIR;
const stage7ShotDir = process.env.E2E_STAGE7_SHOT_DIR;
const stage8aShotDir = process.env.E2E_STAGE8A_SHOT_DIR;
const stage8bShotDir = process.env.E2E_STAGE8B_SHOT_DIR;
const stage8cShotDir = process.env.E2E_STAGE8C_SHOT_DIR;
const stage9ShotDir = process.env.E2E_STAGE9_SHOT_DIR || path.resolve(root, 'docs/screenshots/stage9-webcodex');

const tmpDirs: string[] = [];
const apps: ElectronApplication[] = [];
const servers: http.Server[] = [];
const mk = (prefix: string) => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `studio-e2e-${prefix}-`)));
  tmpDirs.push(d);
  return d;
};
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
/**
 * AISS-A1：自动测试必须由真实测试框架产出结构化证据。
 * E2E 测试项目不在本仓库内，所以 test 脚本写仓库自身 Vitest 的绝对路径；
 * verbose + no-color 让宿主能解析逐项测试名并保持输出可脱敏展示。
 */
const localVitestBin = path.resolve(root, 'node_modules', '.bin', 'vitest');
const resolvedVitestBin = fs.existsSync(localVitestBin)
  ? localVitestBin
  : path.join(path.dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
const vitestScript = (extra = '') => `${resolvedVitestBin} run --reporter=verbose --no-color${extra ? ` ${extra}` : ''}`;
function gitProject(name: string, files: Record<string, string> = { 'index.html': '<h1>hi</h1>' }): string {
  const d = path.join(mk('proj'), name);
  fs.mkdirSync(d);
  for (const [n, c] of Object.entries(files)) {
    const dest = path.join(d, n);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, c);
  }
  git(d, 'init', '-q', '-b', 'main');
  git(d, 'add', '-A');
  git(d, 'commit', '-q', '-m', 'init');
  return d;
}
function plainProject(name: string): string {
  const d = path.join(mk('plain'), name);
  fs.mkdirSync(d);
  fs.writeFileSync(path.join(d, 'index.html'), '<h1>plain</h1>');
  return d;
}

async function launch(userData: string, env: NodeJS.ProcessEnv = {}): Promise<{ app: ElectronApplication; page: Page }> {
  const base = { ...process.env, ...env };
  delete base.STUDIO_DEV_URL;
  delete base.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ executablePath: electronBin, args: [root, `--user-data-dir=${userData}`], cwd: root, env: base as Record<string, string> });
  apps.push(app);
  const page = await app.firstWindow();
  await page.waitForSelector('h1');
  return { app, page };
}
/** 替换系统文件夹对话框：下一次及之后的选择都返回给定路径。 */
const stubDialog = (app: ElectronApplication, folder: string | null) =>
  app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = (async () => (p ? { canceled: false, filePaths: [p] } : { canceled: true, filePaths: [] })) as unknown as typeof dialog.showOpenDialog;
  }, folder);
const shot = async (page: Page, name: string) => {
  if (!shotDir) return;
  const target = path.join(shotDir, `${name}.png`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  await page.screenshot({ path: target });
};
const stage2Shot = async (page: Page, name: string) => {
  if (!stage2ShotDir) return;
  const target = path.join(stage2ShotDir, `${name}.png`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  await page.screenshot({ path: target });
};
const stage3Shot = async (page: Page, name: string) => {
  if (!stage3ShotDir) return;
  const target = path.join(stage3ShotDir, `${name}.png`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  await page.screenshot({ path: target });
};
const stage4Shot = async (page: Page, name: string) => {
  if (!stage4ShotDir) return;
  const target = path.join(stage4ShotDir, `${name}.png`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  await page.screenshot({ path: target });
};
const stage5Shot = async (page: Page, name: string) => {
  if (!stage5ShotDir) return;
  const target = path.join(stage5ShotDir, `${name}.png`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  await page.screenshot({ path: target });
};
const stage5bShot = async (page: Page, name: string) => {
  if (!stage5bShotDir) return;
  const target = path.join(stage5bShotDir, `${name}.png`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  await page.screenshot({ path: target });
};
const stage6Shot = async (page: Page, name: string) => {
  if (!stage6ShotDir) return;
  const target = path.join(stage6ShotDir, `${name}.png`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  await page.screenshot({ path: target });
};
const stage7Shot = async (page: Page, name: string) => {
  if (!stage7ShotDir) return;
  const target = path.join(stage7ShotDir, `${name}.png`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  await page.screenshot({ path: target });
};
const stage8aShot = async (page: Page, name: string) => {
  if (!stage8aShotDir) return;
  const target = path.join(stage8aShotDir, `${name}.png`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  await page.screenshot({ path: target });
};
const stage8bShot = async (page: Page, name: string) => {
  if (!stage8bShotDir) return;
  const target = path.join(stage8bShotDir, `${name}.png`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  await page.screenshot({ path: target });
};
const stage8cShot = async (page: Page, name: string) => {
  if (!stage8cShotDir) return;
  const target = path.join(stage8cShotDir, `${name}.png`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  await page.screenshot({ path: target });
};
const stage9Shot = async (page: Page, name: string) => {
  if (!stage9ShotDir) return;
  const target = path.join(stage9ShotDir, `${name}.png`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  await page.screenshot({ path: target });
};
const acceptDisclosure = async (page: Page) => {
  await page.getByRole('button', { name: '我了解了，同意' }).click();
  await expect_(page.getByTestId('disclosure')).toHaveCount(0);
};
// 极简的 expect 封装，避免引入 @playwright/test
const expect_ = (loc: ReturnType<Page['getByTestId']>) => ({
  toHaveCount: async (n: number) => { await loc.waitFor({ state: n === 0 ? 'detached' : 'attached', timeout: 20_000 }); expect(await loc.count()).toBe(n); },
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close().catch(() => undefined)));
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('首次外发告知', () => {
  it('首次打开出现一次；确认后重启不再出现，但可在“资料外发”里再次查看', async () => {
    const data = mk('data');
    const a = await launch(data);
    await a.page.getByTestId('disclosure').waitFor({ timeout: 20_000 });
    const text = await a.page.getByTestId('disclosure').innerText();
    expect(text).toContain('会发送给这些 AI 服务');
    expect(text).toContain('不会发送什么');
    expect(text).toContain('凭证');
    await shot(a.page, '1-首次外发告知');
    await acceptDisclosure(a.page);
    await a.page.getByTestId('nav-settings').click();
    await a.page.getByTestId('tab-settings-disclosure').click();
    expect(await a.page.getByTestId('outbound-status').innerText()).toContain('已确认');
    expect(fs.existsSync(path.join(data, 'records', 'app', 'disclosure.json'))).toBe(true);
    await a.app.close();

    const b = await launch(data);
    await b.page.getByTestId('nav-settings').click();
    await b.page.getByTestId('tab-settings-disclosure').click();
    await b.page.getByTestId('outbound-status').waitFor();
    await b.page.waitForTimeout(800);
    expect(await b.page.getByTestId('disclosure').count()).toBe(0);
    await b.page.getByRole('button', { name: '查看外发说明' }).click();
    await b.page.getByTestId('disclosure').waitFor();
    expect(await b.page.getByRole('button', { name: '我了解了，同意' }).count()).toBe(0);
  });

  it('不确认：仍可浏览，外发保持关闭且不写记录；下次启动再次询问', async () => {
    const data = mk('data');
    const a = await launch(data);
    await a.page.getByTestId('disclosure').waitFor({ timeout: 20_000 });
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await a.page.locator('ul.env li').first().waitFor({ timeout: 60_000 }); // 首次引导中的体检仍可浏览
    await a.page.getByTestId('nav-settings').click();
    await a.page.getByTestId('tab-settings-disclosure').click();
    expect(await a.page.getByTestId('outbound-status').innerText()).toContain('尚未确认');
    expect(fs.existsSync(path.join(data, 'records', 'app', 'disclosure.json'))).toBe(false);
    await a.app.close();
    const b = await launch(data);
    await b.page.getByTestId('disclosure').waitFor({ timeout: 20_000 });
  });
});

describe('打开项目', () => {
  it('对话框选 Git 项目 → 打开；重启后出现在最近项目里，按条目打开（渲染进程不传路径）', async () => {
    const data = mk('data');
    const proj = gitProject('my-site');
    const a = await launch(data);
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await stubDialog(a.app, proj);
    await a.page.getByRole('button', { name: '打开项目文件夹' }).click();
    await a.page.getByTestId('project').waitFor();
    expect(await a.page.getByTestId('project').innerText()).toContain('my-site');
    expect(await a.page.getByTestId('dirty').count()).toBe(0);
    const stored = JSON.parse(fs.readFileSync(path.join(data, 'records', 'app', 'recent-projects.json'), 'utf8')).data; // 记录库的外层是修订号等元数据，内容在 data 里
    expect(stored.entries).toHaveLength(1);
    expect(stored.entries[0].path).toBe(proj);
    await a.app.close();

    const b = await launch(data);
    await b.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await b.page.getByTestId('recent').waitFor();
    // 对话框被替换成“取消”，证明这次打开确实没有走对话框
    await stubDialog(b.app, null);
    await b.page.getByRole('button', { name: 'my-site' }).click();
    await b.page.getByTestId('project').waitFor();
  });

  it('取消对话框：什么也不发生；选择主目录：被拒绝并说明原因', async () => {
    const a = await launch(mk('data'));
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await stubDialog(a.app, null);
    await a.page.getByRole('button', { name: '打开项目文件夹' }).click();
    await a.page.waitForTimeout(500);
    expect(await a.page.getByTestId('project').count()).toBe(0);
    expect(await a.page.getByTestId('notice').count()).toBe(0);
    await stubDialog(a.app, os.homedir());
    await a.page.getByRole('button', { name: '打开项目文件夹' }).click();
    await a.page.getByTestId('notice').waitFor();
    expect(await a.page.getByTestId('notice').innerText()).toContain('主目录');
    expect(await a.page.getByTestId('project').count()).toBe(0);
  });

  it('非 Git 项目：说明后让用户确认；拒绝则不打开、不创建 .git；同意才初始化且不改动原文件', async () => {
    const data = mk('data');
    const proj = plainProject('plain-site');
    const a = await launch(data);
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await stubDialog(a.app, proj);
    await a.page.getByRole('button', { name: '打开项目文件夹' }).click();
    await a.page.getByTestId('init-consent').waitFor();
    expect(await a.page.getByTestId('init-consent').innerText()).toContain('将在这个文件夹里创建版本记录（.git），不会修改你的文件');
    await shot(a.page, '3-非Git项目确认');
    expect(fs.existsSync(path.join(proj, '.git'))).toBe(false); // 确认前什么都没创建

    await a.page.getByRole('button', { name: '不同意，不打开' }).click();
    await a.page.getByTestId('notice').waitFor();
    expect(fs.existsSync(path.join(proj, '.git'))).toBe(false);
    expect(await a.page.getByTestId('project').count()).toBe(0);
    expect(fs.existsSync(path.join(data, 'records', 'app', 'recent-projects.json'))).toBe(false);

    await a.page.getByRole('button', { name: '打开项目文件夹' }).click();
    await a.page.getByTestId('init-consent').waitFor();
    await a.page.getByRole('button', { name: '同意，创建版本记录并打开' }).click();
    await a.page.getByTestId('project').waitFor();
    expect(fs.existsSync(path.join(proj, '.git'))).toBe(true);
    expect(fs.readFileSync(path.join(proj, 'index.html'), 'utf8')).toBe('<h1>plain</h1>');
  });

  it('已有 Git 但有未提交改动：如实提示，且不自动提交', async () => {
    const proj = gitProject('dirty-site');
    fs.writeFileSync(path.join(proj, 'index.html'), '<h1>changed</h1>');
    fs.writeFileSync(path.join(proj, 'new.txt'), 'x');
    const before = git(proj, 'rev-parse', 'HEAD').toString();
    const a = await launch(mk('data'));
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await stubDialog(a.app, proj);
    await a.page.getByRole('button', { name: '打开项目文件夹' }).click();
    await a.page.getByTestId('dirty').waitFor();
    expect(await a.page.getByTestId('dirty').innerText()).toContain('2 个文件');
    expect(git(proj, 'rev-parse', 'HEAD').toString()).toBe(before);
    expect(git(proj, 'status', '--porcelain').toString().trim().split('\n')).toHaveLength(2);
  });
});

/**
 * 施工模式界面（M3-B3-2）。执行体用 FakeExecutor：和替换系统对话框同一思路——在运行中的主进程里替换依赖的方法，
 * 把 CodexExecutor.prototype.start 指向 FakeExecutor（同一份已构建的模块实例），生产代码里没有任何测试开关，也不调用真实 Codex。
 * 测试项目没有 package.json，所以检查项显示“未检查”（不会启动任何真实的受限运行环境）。
 */
const distUrl = (p: string) => pathToFileURL(path.join(root, 'dist-electron', 'core', p)).href;
const distMainUrl = (p: string) => pathToFileURL(path.join(root, 'dist-electron', 'main', p)).href;
async function useFakeExecutor(app: ElectronApplication, script: unknown[]) {
  await app.evaluate(
    async (_e, a) => {
      // evaluate 里不能用 import()（没有动态导入回调）；Node 24 支持 require() 同步加载 ES 模块，且与应用自己 import 的是同一份模块实例
      const { createRequire } = process.getBuiltinModule('module');
      const req = createRequire(a.codexUrl);
      const { CodexExecutor } = req(a.codexPath);
      const { FakeExecutor } = req(a.fakePath);
      const fake = new FakeExecutor(a.script, { emitPermissions: true });
      CodexExecutor.prototype.start = function (opts: unknown) { return fake.start(opts); };
    },
    { codexUrl: distUrl('executor/adapters/codex.js'), codexPath: fileURLToPath(distUrl('executor/adapters/codex.js')), fakePath: fileURLToPath(distUrl('executor/adapters/fake.js')), script },
  );
}
/** 每次 CodexExecutor.start 按顺序消费下一份 script，用于多任务/多轮重做 E2E。 */
async function useFakeExecutorQueue(app: ElectronApplication, scripts: unknown[][]) {
  await app.evaluate(
    async (_e, a) => {
      const { createRequire } = process.getBuiltinModule('module');
      const req = createRequire(a.codexUrl);
      const { CodexExecutor } = req(a.codexPath);
      const { FakeExecutor } = req(a.fakePath);
      let idx = 0;
      CodexExecutor.prototype.start = function (opts: unknown) {
        const s = a.scripts[idx] ?? a.scripts[a.scripts.length - 1] ?? [];
        idx++;
        const fake = new FakeExecutor(s, { emitPermissions: true });
        return fake.start(opts);
      };
    },
    { codexUrl: distUrl('executor/adapters/codex.js'), codexPath: fileURLToPath(distUrl('executor/adapters/codex.js')), fakePath: fileURLToPath(distUrl('executor/adapters/fake.js')), scripts },
  );
}
async function enableFakeChecks(app: ElectronApplication) {
  await app.evaluate(
    async (_e, a) => {
      const { createRequire } = process.getBuiltinModule('module');
      const { spawn } = process.getBuiltinModule('child_process');
      const req = createRequire(a.codexUrl);
      const { CodexExecutor } = req(a.codexPath);
      CodexExecutor.prototype.execInSandbox = function (req: { cwd: string; argv: string[]; env?: NodeJS.ProcessEnv }) {
        return new Promise((resolve) => {
          const t0 = Date.now();
          let stdout = '';
          let stderr = '';
          const child = spawn(req.argv[0]!, req.argv.slice(1), { cwd: req.cwd, env: req.env, shell: false });
          child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
          child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
          child.on('error', (e: Error) => resolve({ status: 'unavailable', reason: e.message }));
          child.on('close', (code: number | null) =>
            resolve({ status: 'ran', exitCode: code, stdout, stderr, timedOut: false, durationMs: Date.now() - t0 }),
          );
        });
      };
    },
    { codexUrl: distUrl('executor/adapters/codex.js'), codexPath: fileURLToPath(distUrl('executor/adapters/codex.js')) },
  );
}
async function useFakeThinkers(
  app: ElectronApplication,
  opts: { failDraftOnce?: boolean; withFindings?: boolean } = {},
) {
  await app.evaluate(
    async (_e, a) => {
      const { createRequire } = process.getBuiltinModule('module');
      const req = createRequire(a.codexUrl);
      const { CodexThinker } = req(a.codexPath);
      const { ClaudeCliThinker } = req(a.claudePath);
      let draftFailedOnce = false;

      const makeResult = (
        thinkReq: { role: string; output: { required: string[] } },
        service: string,
        withCost: boolean,
      ) => {
        const reqd = thinkReq.output?.required ?? [];
        const sent = ['docs/PROJECT_CONTEXT.md（第 1、2、4 节）'];
        const usage = withCost ? { costUsd: 0.0125 } : undefined;
        let payload: unknown;

        if (reqd.includes('reply')) {
          payload = {
            reply:
              thinkReq.role === 'planner'
                ? '首席说明：样式变量方案把浅色/深色集中在一张配色表里，修改维护成本最小。'
                : '复核说明：只基于方案正文与我的正式评审记录来看，主体切换逻辑成立；主要提醒还是深色下配图亮度对比。',
          };
        } else if (reqd.includes('items')) {
          payload = {
            items: [
              { text: '首页支持深色外观切换' },
              { text: '刷新页面后记住用户所选外观' },
            ],
          };
        } else if (reqd.includes('coverage')) {
          if (a.failDraftOnce && !draftFailedOnce) {
            draftFailedOnce = true;
            return { status: 'failed', rawText: '', sent, service, error: '模型连接暂时中断（E2E 模拟失败）' };
          }
          payload = {
            plan: '## 目标\n完成首页深色外观与偏好持久化。\n\n## 验收建议\n- 首页含深色外观切换按钮，点击立即切换\n- 刷新页面后保留上次选择的外观',
            coverage: [
              { id: 'R1', how: '顶部加入深色外观切换开关' },
              { id: 'R2', how: '写入 localStorage 并初始化应用' },
            ],
          };
        } else if (reqd.includes('requirement_checks')) {
          payload = {
            requirement_checks: [
              { id: 'R1', covered: true, note: '切换开关明确' },
              { id: 'R2', covered: true, note: '持久化方案清晰' },
            ],
            findings: a.withFindings
              ? [
                  {
                    problem: '深色模式下现有装饰图片对比度未调整',
                    severity: '阻断',
                    basis: 'docs/ref.md#视觉规范',
                    impact: '深色背景下的配图可能偏暗不易辨识',
                    suggestion: '补充深色背景的图片亮度或遮罩调整规则',
                    resolution: '',
                  },
                ]
              : [],
            missing_evidence: a.withFindings ? ['缺少深色模式下实测截图对比'] : [],
          };
        } else {
          payload = {
            plan: '## 方案（修订第 2 版）\n用颜色变量统一管理浅色/深色外观；首版暂不做装饰图片暗色遮罩，保持主题改动最小可逆。\n\n## 验收建议\n- 页头显示外观切换按钮，点击后立即切换浅色/深色\n- 刷新页面后保留上次选择的外观',
            resolutions: a.withFindings
              ? [{ index: 1, result: '交用户裁决', reason: '图片暗色处理属于额外视觉调整，交用户决定首版是否接受该风险' }]
              : [],
            item_marks: [
              { id: 'R1', mark: '保留' },
              { id: 'R2', mark: '保留' },
            ],
            additions: [],
          };
        }

        const raw = JSON.stringify(payload);
        return {
          status: 'complete',
          rawText: raw,
          content: payload,
          model: withCost ? 'claude-test' : 'codex-test',
          ...(usage ? { usage } : {}),
          sent,
          service,
        };
      };

      CodexThinker.prototype.detect = async () => ({ available: true });
      CodexThinker.prototype.think = async function (thinkReq: { role: string; output: { required: string[] } }) {
        return makeResult(thinkReq, this.service ?? 'Codex CLI', false);
      };
      ClaudeCliThinker.prototype.detect = async () => ({ available: true });
      ClaudeCliThinker.prototype.think = async function (thinkReq: { role: string; output: { required: string[] } }) {
        return makeResult(thinkReq, this.service ?? 'Claude Code CLI', true);
      };
    },
    {
      codexUrl: distUrl('thinking/codex.js'),
      codexPath: fileURLToPath(distUrl('thinking/codex.js')),
      claudePath: fileURLToPath(distUrl('thinking/claude-cli.js')),
      failDraftOnce: !!opts.failDraftOnce,
      withFindings: opts.withFindings !== false,
    },
  );
}
async function openProjectWithFake(proj: string, script: unknown[], data = mk('data')) {
  const a = await launch(data);
  await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
  await useFakeExecutor(a.app, script);
  await stubDialog(a.app, proj);
  await a.page.getByRole('button', { name: '打开项目文件夹' }).click();
  await a.page.getByTestId('project').waitFor();
  return a;
}
async function newTask(page: Page, text: string) {
  await page.getByTestId('request').fill(text);
  await page.getByTestId('create-task').click();
  await page.getByTestId('skip-discussion-button').waitFor();
  await page.getByTestId('skip-discussion-button').click();
  await page.getByTestId('plan-card').waitFor();
}
// 任务记录在记录库里：<项目>/.studio/records/tasks/<id>.json，外层是修订号等元数据，任务内容在 data 里（ADR 0005）
const taskFiles = (proj: string) => {
  const dir = path.join(proj, '.studio', 'records', 'tasks');
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).data as Record<string, any>) : [];
};
/**
 * 修改任务记录必须经持久化服务（应用已关闭、租约已释放之后）：直接改磁盘文件会被启动对账按事件日志改回去。
 * 用已构建的 TaskStore（dist-electron），带 CAS 提交。
 */
async function editTask(proj: string, id: string, mutate: (t: Record<string, any>) => void) {
  const { TaskStore } = (await import(distUrl('task/store.js'))) as { TaskStore: new (repo: string, o: object) => { get(id: string): Promise<Record<string, any> | null>; save(t: Record<string, any>): Promise<void>; recordStore(): Promise<{ close(): Promise<void> }> } };
  const ts = new TaskStore(proj, { lockWaitMs: 20_000 });
  const t = (await ts.get(id))!;
  mutate(t);
  await ts.save(t);
  await (await ts.recordStore()).close();
}

describe('施工模式界面', () => {
  it('标准模式：计划卡默认标准 → 开工 → 施工视图只有“停止” → 停止后结果区显示事实与“AI 自己的说法”', async () => {
    const proj = gitProject('std-site');
    const a = await openProjectWithFake(proj, [{ do: 'say', text: '正在改标题，另外联网安装依赖失败了。' }, { do: 'write', path: 'index.html', content: '<h1>new</h1>' }, { do: 'hang' }]);
    await newTask(a.page, '把首页标题改成 new');
    const plan = a.page.getByTestId('plan-card');
    expect(await a.page.getByTestId('mode-standard').isChecked()).toBe(true);
    expect(await a.page.getByTestId('mode-full-trust').isChecked()).toBe(false);
    const planText = await plan.innerText();
    expect(planText).toContain('AI 只能修改这个任务的副本');
    expect(planText).toContain('AI 可以读取你电脑上的大部分文件。只有常见的密钥和账号凭证位置被挡住（例如 .ssh、云服务凭证）；其他地方保存的密码或密钥文件不在保护范围内。读到的内容会发送给执行者使用的 AI 服务。');
    expect(planText).toContain('允许联网（例如安装依赖）——开启后 AI 可访问任意网站。');
    expect(planText).toContain('允许修改另一个文件夹');
    expect(planText).toContain('这个项目没有自动检查，验收时会显示未检查');
    expect(planText).not.toMatch(/域名|限制网站|白名单|改为只读|更换|导出/); // 不暗示能限制网站，且无未接入按钮
    await shot(a.page, '4-计划卡（标准模式）');

    await a.page.getByTestId('start-button').click();
    await a.page.getByTestId('run-view').waitFor();
    await a.page.getByTestId('progress').getByText('正在改标题').waitFor();
    // 施工视图：只有一个按钮“停止”，没有任何允许/批准按钮
    const buttons = await a.page.getByTestId('run-view').locator('button').allInnerTexts();
    expect(buttons).toEqual(['停止']);
    const perm = await a.page.getByTestId('perm-summary').innerText();
    expect(perm).toContain('标准模式');
    expect(perm).toContain('可修改的位置：任务副本');
    expect(perm).toContain('联网：不可以');
    const runText = await a.page.getByTestId('run-view').innerText();
    expect(runText).not.toMatch(/sandbox|never|danger|profile|approval|npm |git /i); // 没有内部名词和命令
    expect(await a.page.getByTestId('fulltrust-badge').count()).toBe(0);
    await shot(a.page, '6-施工中视图');

    await a.page.getByTestId('stop-button').click();
    await a.page.getByTestId('stopped-page').waitFor({ timeout: 30_000 });
    expect(await a.page.getByTestId('stopped-reason-tag').innerText()).toBe('你停止的');
    await a.page.getByTestId('go-acceptance-button').click();
    await a.page.getByTestId('result').waitFor({ timeout: 30_000 });
    const result = await a.page.getByTestId('result').innerText();
    expect(result).toContain('检查与证据');
    expect(result).toContain('AI 自己的说法');
    expect(result).toContain('仅供参考，以上方应用检查事实为准');
    expect(result).toContain('你停止了本次执行');
    expect(result).toContain('项目能成功构建'); // B4-2：验收区使用主进程的用户验收视图，检查项的名称随之统一
    expect(result).toContain('未检查');
    expect(await a.page.getByTestId('changes').innerText()).toContain('index.html');
    // AI 自述的失败被提取并标注
    expect(await a.page.getByTestId('incomplete').innerText()).toContain('联网安装依赖失败了');
    await shot(a.page, '7-结果区');
    // 主项目没有被改动（任务在独立副本里）
    expect(fs.readFileSync(path.join(proj, 'index.html'), 'utf8')).toBe('<h1>hi</h1>');
    // 磁盘上的任务记录里有实际生效的权限
    expect(taskFiles(proj)[0]?.effectivePermissions).toMatchObject({ mode: 'standard', approvalPolicy: 'never' });
  });

  it('标准模式正常结束：结果显示改动与检查；没有 AI 自述失败时不编造“未完成”', async () => {
    const proj = gitProject('ok-site');
    const a = await openProjectWithFake(proj, [{ do: 'say', text: '已经把标题改好了。' }, { do: 'write', path: 'index.html', content: '<h1>new</h1>' }]);
    await newTask(a.page, '改标题');
    await a.page.getByTestId('start-button').click();
    await a.page.getByTestId('result').waitFor({ timeout: 30_000 });
    expect(await a.page.getByTestId('changes').innerText()).toContain('index.html');
    expect(await a.page.getByTestId('facts').innerText()).toContain('AI 执行过程正常结束：正常结束');
    expect(await a.page.getByTestId('incomplete').innerText()).toContain('AI 没有报告未完成的操作');
    expect(await a.page.getByTestId('unexpected').count()).toBe(0);
  });

  it('完全信任：不勾选“我已了解风险”不能开工；勾选确认后才开工，任务与列表都有“完全信任”标记；取消回到标准模式', async () => {
    const proj = gitProject('trust-site');
    const a = await openProjectWithFake(proj, [{ do: 'say', text: '工作中' }, { do: 'hang' }]);
    await newTask(a.page, '改标题');
    await a.page.getByTestId('mode-full-trust').check();
    expect(await a.page.getByTestId('extras').count()).toBe(0); // 扩展权限只在标准模式下显示
    await a.page.getByTestId('start-button').click();
    await a.page.getByTestId('trust-panel').waitFor();
    const panel = await a.page.getByTestId('trust-panel').innerText();
    expect(panel).toContain('AI 将拥有你这个电脑账户的全部权限：可以读取任何文件、联网、修改项目以外的文件，可能自行推送代码；它读到的内容会发送给 AI 服务商；对项目以外的修改无法撤销。仅对本任务有效。');
    await shot(a.page, '5-完全信任确认面板');
    // 不勾选：按钮禁用，什么都没开始，磁盘上没有确认标记
    expect(await a.page.getByTestId('trust-confirm').isDisabled()).toBe(true);
    await a.page.waitForTimeout(400);
    expect(await a.page.getByTestId('run-view').count()).toBe(0);
    expect(taskFiles(proj)[0]).toMatchObject({ state: 'planned' });
    expect(taskFiles(proj)[0]?.fullTrustConfirmedAt).toBeUndefined();

    // 取消：回到标准模式，仍然没有开工
    await a.page.getByTestId('trust-cancel').click();
    await a.page.getByTestId('trust-panel').waitFor({ state: 'detached' });
    expect(await a.page.getByTestId('mode-standard').isChecked()).toBe(true);
    expect(taskFiles(proj)[0]?.fullTrustConfirmedAt).toBeUndefined();

    // 再选完全信任 → 勾选 → 确认并开工
    await a.page.getByTestId('mode-full-trust').check();
    await a.page.getByTestId('start-button').click();
    await a.page.getByTestId('trust-ack').check();
    expect(await a.page.getByTestId('trust-confirm').isDisabled()).toBe(false);
    await a.page.getByTestId('trust-confirm').click();
    await a.page.getByTestId('run-view').waitFor();
    expect(await a.page.getByTestId('run-view').getByTestId('fulltrust-badge').innerText()).toBe('完全信任');
    expect(await a.page.getByTestId('perm-summary').innerText()).toContain('完全信任模式');
    expect(await a.page.getByTestId('run-view').locator('button').allInnerTexts()).toEqual(['停止']); // 仍然只有停止
    expect(taskFiles(proj)[0]?.fullTrustConfirmedAt).toBeTruthy();
    await a.page.getByTestId('stop-button').click();
    await a.page.getByTestId('stopped-page').waitFor({ timeout: 30_000 });
    await a.page.getByTestId('go-acceptance-button').click();
    await a.page.getByTestId('result').waitFor({ timeout: 30_000 });
    expect(await a.page.getByTestId('result').getByTestId('fulltrust-badge').innerText()).toBe('完全信任'); // 结果里标记仍在
    await a.page.getByTestId('breadcrumb-project').click();
    expect(await a.page.getByTestId('fulltrust-badge-list').innerText()).toBe('完全信任'); // 看板卡片里也有
  });

  it('偏好只预选：上次选了完全信任，新任务预选完全信任，但开工前仍然弹出确认面板', async () => {
    const proj = gitProject('pref-site');
    const a = await openProjectWithFake(proj, [{ do: 'say', text: '好了' }]);
    await newTask(a.page, '任务一');
    await a.page.getByTestId('mode-full-trust').check();
    await a.page.getByTestId('start-button').click();
    await a.page.getByTestId('trust-ack').check();
    await a.page.getByTestId('trust-confirm').click();
    await a.page.getByTestId('result').waitFor({ timeout: 30_000 });

    await a.page.getByTestId('breadcrumb-project').click();
    await newTask(a.page, '任务二');
    expect(await a.page.getByTestId('mode-full-trust').isChecked()).toBe(true); // 预选
    expect(await a.page.getByTestId('preselect-note').innerText()).toContain('每个任务开工前仍需要重新确认');
    await a.page.getByTestId('start-button').click();
    await a.page.getByTestId('trust-panel').waitFor(); // 没有跳过确认
    expect(await a.page.getByTestId('trust-confirm').isDisabled()).toBe(true);
    expect(await a.page.getByTestId('run-view').count()).toBe(0);
    const second = taskFiles(proj).find((t) => t.request === '任务二');
    expect(second?.fullTrustConfirmedAt).toBeUndefined();
  });

  it('额外文件夹：含 .git 的被拒绝并说明原因；合格的可添加、可移除；联网开关随计划保存', async () => {
    const proj = gitProject('dirs-site');
    const extra = mk('extra');
    const a = await openProjectWithFake(proj, [{ do: 'say', text: '好了' }]);
    await newTask(a.page, '改标题');

    await stubDialog(a.app, path.join(proj, '.git'));
    await a.page.getByTestId('add-dir').click();
    await a.page.getByTestId('extra-dir-error').waitFor();
    expect(await a.page.getByTestId('extra-dir-error').innerText()).toContain('.git');
    expect(await a.page.getByTestId('extra-dir-list').innerText()).toContain('没有额外的文件夹');

    await stubDialog(a.app, proj); // 项目本身
    await a.page.getByTestId('add-dir').click();
    await a.page.waitForFunction(() => document.querySelector('[data-testid="extra-dir-error"]')?.textContent?.includes('版本记录'));

    await stubDialog(a.app, extra);
    await a.page.getByTestId('net-toggle').check();
    await a.page.getByTestId('add-dir').click();
    await a.page.waitForFunction((p) => document.querySelector('[data-testid="extra-dir-list"]')?.textContent?.includes(p), extra);
    expect(await a.page.getByTestId('extra-dir-error').count()).toBe(0);
    const saved = taskFiles(proj)[0]!;
    expect(saved.plan.capabilities.extraWritableDirs).toEqual([extra]);
    expect(saved.plan.capabilities.externalNetwork).toBe('on');

    await a.page.getByTestId('extra-dir-list').getByRole('button', { name: '移除' }).click();
    await a.page.waitForFunction(() => document.querySelector('[data-testid="extra-dir-list"]')?.textContent?.includes('没有额外的文件夹'));

    // 开工后实际生效的权限里列出选定文件夹与联网
    await a.page.getByTestId('add-dir').click();
    await a.page.waitForFunction((p) => document.querySelector('[data-testid="extra-dir-list"]')?.textContent?.includes(p), extra);
    await a.page.getByTestId('start-button').click();
    await a.page.getByTestId('result').waitFor({ timeout: 30_000 });
    await a.page.getByText('这次任务实际生效的权限').click();
    const text = await a.page.getByTestId('result').innerText();
    expect(text).toContain(`你选定的文件夹：${extra}`);
    expect(text).toContain('联网：已开启，可访问任意网站');
  });

  it('渲染进程拿不到路径：任务相关 API 全是编号/文字/布尔值，伪造的参数被主进程拒绝', async () => {
    const proj = gitProject('api-site');
    const a = await openProjectWithFake(proj, []);
    const r = await a.page.evaluate(async () => {
      type Fn = (...x: unknown[]) => Promise<unknown>;
      const s = (window as unknown as { studio: { listOpenProjects: () => Promise<{ id: string }[]>; createTask: Fn; savePlan: Fn; startTask: Fn; getTask: Fn } }).studio;
      const projectId = (await s.listOpenProjects())[0]!.id;
      const t = (await s.createTask(projectId, 'x')) as { id: string };
      const bad = async (f: () => Promise<unknown>) => f().then(() => 'ok', (e: Error) => e.message);
      return {
        badMode: await bad(() => s.savePlan(projectId, t.id, { goal: 'g', criteria: [], mode: 'yolo', network: false })),
        fullTrustNoAck: await (async () => { await s.savePlan(projectId, t.id, { goal: 'g', criteria: [], mode: 'full_trust', network: false }); return bad(() => s.startTask(projectId, t.id, false)); })(),
        badId: await bad(() => s.getTask(projectId, '../../etc/passwd')),
        forgedProject: await bad(() => s.getTask('nonexistent-project', t.id)),
        apis: Object.keys(s).sort(),
      };
    });
    expect(r.badMode).toContain('无效的模式');
    expect(r.fullTrustNoAck).toContain('我已了解风险');
    expect(r.badId).toContain('找不到');
    expect(r.forgedProject).toContain('找不到');
    expect(r.apis).toEqual(['acceptDisclosure', 'ackDenied', 'addExtraDir', 'adjudicateDiscussion', 'chooseProject', 'closeProject', 'confirmCriterion', 'confirmDiscussionRequirements', 'confirmDiscussionSend', 'confirmOverall', 'confirmScopeChange', 'continueTask', 'createBlankProject', 'createTask', 'decideDiscussionApproval', 'deleteProviderProfile', 'demoBootstrap', 'demoGetState', 'demoRevertSnapshot', 'demoRunAcceptance', 'demoStartPreview', 'demoStopPreview', 'demoSubmitAnnotation', 'detectEnvironment', 'disableSubscriptionCli', 'discardTask', 'editReworkPermissions', 'enableSubscriptionCli', 'exportExternalTask', 'fetchProviderModels', 'freezeRequirementSpec', 'getAcceptanceView', 'getAiSettings', 'getBudgetGuard', 'getDisclosure', 'getDiscussionView', 'getEntryMode', 'getNoviceEnvSummary', 'getProjectBrief', 'getProjectRoles', 'getRequirementDraft', 'getSaveHistory', 'getTask', 'getWorkbench', 'importExternalReport', 'initProject', 'inspirationGetGlobal', 'inspirationGetProject', 'inspirationMutateGlobal', 'inspirationMutateProject', 'listNoviceTemplates', 'listOpenProjects', 'listProviderCatalog', 'listProviderProfiles', 'listResumeCards', 'listSubscriptionClis', 'listTasks', 'modifyDiscussionRequirements', 'onSaveProgress', 'openPreview', 'openRecent', 'projectStatus', 'publishClearCloudflareConfig', 'publishDeployCloudflare', 'publishExportStaticZip', 'publishGetCloudflareConfig', 'publishGetState', 'publishProbeDns', 'publishRollback', 'publishRunPreflight', 'publishSaveCloudflareConfig', 'publishSaveDomain', 'recentProjects', 'recheck', 'rejectCriterion', 'removeExtraDir', 'resolveDiscussionFailure', 'retryCleanup', 'revealHandoff', 'revealProject', 'reworkConflictTask', 'reworkExternalTask', 'reworkTask', 'saveAiRoles', 'saveAndTestProvider', 'saveBudgetGuard', 'saveDefaultExecutor', 'savePlan', 'saveProjectBrief', 'saveProjectExecutor', 'saveProjectRoles', 'saveProjectSession', 'saveRequirementDraft', 'saveTask', 'saveUncheckedTask', 'sendDiscussionChat', 'setEntryMode', 'setTaskExecutor', 'siteGetWorkspace', 'siteMutateContent', 'skipDiscussion', 'skipPreview', 'startDiscussion', 'startTask', 'stopTask', 'undoFromHistory', 'undoSave']);
  });

  it('确定性并发控制：模拟 listTasks 延迟返回旧空列表期间创建任务不消失；模拟任务放弃后刷新正常移除', async () => {
    const proj = gitProject('stale-race-site');
    const a = await launch(mk('data'));
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await useFakeExecutor(a.app, [{ do: 'say', text: '完成' }]);
    await stubDialog(a.app, proj);

    // 1. 在主进程中拦截 tasks:list，让第一次调用挂起（受控延迟返回旧的空列表）
    await a.app.evaluate(({ ipcMain }) => {
      const orig = (ipcMain as any)._invokeHandlers.get('tasks:list');
      const g = globalThis as any;
      g.__staleResolvers = [];
      g.__blockFirstList = true;
      g.__mockEmptyList = false;

      ipcMain.removeHandler('tasks:list');
      ipcMain.handle('tasks:list', async (event, ...args) => {
        if (g.__mockEmptyList) {
          return { tasks: [], preferredMode: 'standard' };
        }
        if (g.__blockFirstList) {
          g.__blockFirstList = false;
          return new Promise((resolve) => {
            g.__staleResolvers.push(() => resolve({ tasks: [], preferredMode: 'standard' }));
          });
        }
        return orig(event, ...args);
      });
    });

    // 2. 打开项目：Tasks 挂载并触发挂起的 listTasks()
    await a.page.getByRole('button', { name: '打开项目文件夹' }).click();
    await a.page.getByTestId('project').waitFor();

    // 3. 此时旧的 listTasks() 尚未返回（正在模拟延迟返回旧空列表），在此期间创建任务
    await newTask(a.page, '并发新建任务');
    await a.page.getByTestId('plan-card').waitFor();
    expect(await a.page.getByTestId('goal').inputValue()).toBe('并发新建任务');

    // 4. 释放之前挂起的旧 listTasks() 响应（返回旧的空列表 []）
    await a.app.evaluate(() => {
      const g = globalThis as any;
      g.__blockFirstList = false;
      for (const r of g.__staleResolvers) r();
      g.__staleResolvers = [];
    });
    await a.page.waitForTimeout(300);

    // 断言：由于 refreshSeq 请求序号机制，旧的空列表被判定过期并丢弃，新任务绝不会消失
    await a.page.getByTestId('plan-card').waitFor();
    expect(await a.page.getByTestId('goal').inputValue()).toBe('并发新建任务');
    await a.page.getByTestId('breadcrumb-project').click();
    expect(await a.page.getByTestId('task-list').innerText()).toContain('并发新建任务');

    // 5. 模拟任务在远端被放弃/删除（后续 listTasks 均返回空列表）
    await a.app.evaluate(() => {
      const g = globalThis as any;
      g.__mockEmptyList = true;
    });

    // 触发刷新（模拟任务被放弃后界面执行刷新操作）
    await a.page.evaluate(() => window.dispatchEvent(new CustomEvent('studio:refresh')));

    // 断言：由于删除了“合并保护”，远端已放弃/删除的任务在刷新后从列表中正常移除，不再残留
    await a.page.waitForFunction(() => document.querySelectorAll('[data-testid="task-list"] li').length === 0);
    expect(await a.page.getByTestId('task-list').count()).toBe(0);
    expect(await a.page.getByTestId('task-pane').count()).toBe(0);
  });
});

/**
 * M3-B4-2：保存 / 放弃 / 撤销接到界面（操作闭环）。执行体仍是 FakeExecutor（0 次真实调用）。
 * 【待维护者运行】这些用例需要真实窗口，执行会话的沙箱里跑不了；控制器层的同一批流程在 tests/b4-2-controller.test.ts 里已验证。
 */
const inState = (page: Page, state: string) => page.locator(`[data-testid="result"][data-state="${state}"]`).waitFor({ timeout: 30_000 });
const enabled = (page: Page, testId: string) => page.getByTestId(testId).isEnabled();
async function toReview(proj: string, script: unknown[], data = mk('data')) {
  const a = await openProjectWithFake(proj, script, data);
  await newTask(a.page, '改标题');
  await a.page.getByTestId('start-button').click();
  await inState(a.page, 'reviewing');
  return { ...a, data };
}
const confirmStep1 = async (page: Page) => {
  const b = page.getByTestId('skip-preview');
  if (await b.isVisible().catch(() => false)) {
    await b.click();
    await page.getByTestId('confirm-yes').click();
    await page.waitForFunction(() => !!document.querySelector('[data-testid="step1-status"]'));
  }
};

async function confirmThenSave(page: Page) {
  await confirmStep1(page);
  await page.getByTestId('confirm-overall').click();
  await page.waitForFunction(() => !(document.querySelector('[data-testid="save-button"]') as HTMLButtonElement | null)?.disabled);
  await page.getByTestId('save-button').click();
  await page.getByTestId('unchecked-confirm-panel').waitFor();
  await page.getByTestId('unchecked-confirm-save-button').click();
  await inState(page, 'saved');
}
const WRITE = [{ do: 'write', path: 'index.html', content: '<h1>new</h1>\n' }];
const readProj = (proj: string) => fs.readFileSync(path.join(proj, 'index.html'), 'utf8');

describe('验收、保存、放弃、撤销（B4-2，待维护者运行）', () => {
  it('保存成功 → 主项目里能看到；成果片段显示“原来 / 现在”；撤销 → 恢复（撤销入口始终可见）', async () => {
    const proj = gitProject('save-site', { 'index.html': '<h1>old</h1>\n' });
    const a = await toReview(proj, WRITE);
    expect(await a.page.getByTestId('hunk-before').first().innerText()).toContain('<h1>old</h1>');
    expect(await a.page.getByTestId('hunk-after').first().innerText()).toContain('<h1>new</h1>');
    expect(await a.page.getByTestId('result').innerText()).toContain('成果预览');
    expect(await a.page.getByTestId('result').innerText()).toContain('项目没有测试脚本，因此未检查');
    expect(await enabled(a.page, 'save-button')).toBe(false); // 还没确认
    expect(await a.page.getByTestId('save-reason').innerText()).toContain('请先确认');
    await shot(a.page, '8-验收卡');
    await confirmThenSave(a.page);
    expect(await a.page.getByTestId('verdict').innerText()).toContain('已保存到项目');
    expect(readProj(proj)).toBe('<h1>new</h1>\n');
    expect(await enabled(a.page, 'undo-button')).toBe(true);
    await a.page.getByTestId('undo-button').click();
    expect(await a.page.getByTestId('confirm-text').innerText()).not.toContain('任务副本以外'); // 标准模式没有外部影响
    await a.page.getByTestId('confirm-yes').click();
    await inState(a.page, 'undone');
    expect(await a.page.getByTestId('verdict').innerText()).toContain('已撤销');
    expect(readProj(proj)).toBe('<h1>old</h1>\n');
  });

  it('撤销条件不满足：按钮仍可见，置灰并写明原因', async () => {
    const proj = gitProject('undo-grey', { 'index.html': '<h1>old</h1>\n' });
    const a = await toReview(proj, WRITE);
    await confirmThenSave(a.page);
    fs.writeFileSync(path.join(proj, 'later.txt'), 'x');
    // 撤销条件由主进程实时判定：直接向主进程取最新视图
    const v = await a.page.evaluate(async () => {
      const s = (window as unknown as { studio: { listOpenProjects: () => Promise<{ id: string }[]>; listTasks: (projectId: string) => Promise<{ tasks: { id: string }[] }>; getAcceptanceView: (projectId: string, id: string) => Promise<{ actions: { undo: { enabled: boolean; reason?: string } } }> } }).studio;
      const projectId = (await s.listOpenProjects())[0]!.id;
      const t = (await s.listTasks(projectId)).tasks[0]!;
      return s.getAcceptanceView(projectId, t.id);
    });
    expect(v.actions.undo.enabled).toBe(false);
    expect(v.actions.undo.reason).toBe('这次保存之后项目还有其他修改，暂时不能只撤销这一项');
  });

  it('放弃：二次确认；完全信任任务的确认框先显示“无法撤销”的说明；项目不变', async () => {
    const proj = gitProject('discard-site', { 'index.html': '<h1>old</h1>\n' });
    const a = await openProjectWithFake(proj, WRITE);
    await newTask(a.page, '改标题');
    await a.page.getByTestId('mode-full-trust').check();
    await a.page.getByTestId('start-button').click();
    await a.page.getByTestId('trust-ack').check();
    await a.page.getByTestId('trust-confirm').click();
    await inState(a.page, 'reviewing');
    await a.page.getByTestId('discard-button').click();
    const text = await a.page.getByTestId('confirm-text').innerText();
    expect(text).toContain('AI 在任务副本以外做过的修改（如额外文件夹、联网操作）工作台无法撤销。');
    await a.page.getByTestId('confirm-no').click(); // 取消：什么都没发生
    expect(await a.page.getByTestId('confirm-panel').count()).toBe(0);
    expect(taskFiles(proj)[0]?.state).toBe('reviewing');
    await a.page.getByTestId('discard-button').click();
    await a.page.getByTestId('confirm-yes').click();
    await inState(a.page, 'discarded');
    expect(readProj(proj)).toBe('<h1>old</h1>\n');
  });

  it('检查失败时保存置灰；执行体失败也不能保存', async () => {
    const proj = gitProject('fail-site', { 'index.html': '<h1>old</h1>\n' });
    const a = await openProjectWithFake(proj, [...WRITE, { do: 'exit', code: 2 }]);
    await newTask(a.page, '改标题');
    await a.page.getByTestId('start-button').click();
    await a.page.getByTestId('stopped-page').waitFor({ timeout: 30_000 });
    await a.page.getByTestId('go-acceptance-button').click();
    await inState(a.page, 'reviewing');
    await a.page.getByTestId('result').waitFor({ timeout: 30_000 });
    expect(await a.page.getByTestId('verdict').innerText()).toContain('还不能保存');
    await confirmStep1(a.page);
    await a.page.getByTestId('confirm-overall').click();
    await a.page.waitForTimeout(500);
    expect(await enabled(a.page, 'save-button')).toBe(false);
    expect(readProj(proj)).toBe('<h1>old</h1>\n');
  });

  it('验收失效 → 保存被拦下并突出“重新检查” → 重新检查后确认清空', async () => {
    const proj = gitProject('stale-site', { 'index.html': '<h1>old</h1>\n' });
    const a = await toReview(proj, WRITE);
    await confirmStep1(a.page);
    await a.page.getByTestId('confirm-overall').click();
    await a.page.waitForFunction(() => !(document.querySelector('[data-testid="save-button"]') as HTMLButtonElement | null)?.disabled);
    fs.writeFileSync(path.join(taskFiles(proj)[0]!.worktree.path, 'index.html'), '<h1>sneaky</h1>\n'); // 确认之后副本内容变了
    await a.page.getByTestId('save-button').click();
    await a.page.getByTestId('action-message').waitFor();
    expect(await a.page.getByTestId('action-message').innerText()).toContain('原来的验收已失效');
    expect(await a.page.getByTestId('recheck-button').getAttribute('data-highlight')).toBe('true');
    expect(readProj(proj)).toBe('<h1>old</h1>\n');
    await a.page.getByTestId('recheck-button').click();
    await a.page.waitForFunction(() => !!document.querySelector('[data-testid="confirm-overall"]'));
    expect(await enabled(a.page, 'save-button')).toBe(false); // 确认已清空，需要重新确认
  });

  it('主项目有未保存修改：列出文件，不提供“帮我提交”', async () => {
    const proj = gitProject('dirty-main', { 'index.html': '<h1>old</h1>\n' });
    const a = await toReview(proj, WRITE);
    fs.writeFileSync(path.join(proj, 'notes.txt'), 'mine');
    await confirmStep1(a.page);
    await a.page.getByTestId('confirm-overall').click();
    await a.page.getByTestId('save-files').waitFor();
    const r = await a.page.evaluate(async () => {
      const s = (window as unknown as { studio: { listOpenProjects: () => Promise<{ id: string }[]>; listTasks: (projectId: string) => Promise<{ tasks: { id: string }[] }>; getAcceptanceView: (projectId: string, id: string) => Promise<{ actions: { save: { enabled: boolean; files?: string[] } } }> } }).studio;
      const projectId = (await s.listOpenProjects())[0]!.id;
      const t = (await s.listTasks(projectId)).tasks[0]!;
      return s.getAcceptanceView(projectId, t.id);
    });
    expect(r.actions.save.enabled).toBe(false);
    expect(r.actions.save.files).toEqual(['notes.txt']);
    expect(await a.page.getByRole('button', { name: /提交/ }).count()).toBe(0);
  });

  it('冲突（#11-save-conflict）：显示没有保存、冲突位置与后来改动，仅提供“重做”和“先不处理”（留在待验收）', async () => {
    const proj = gitProject('conflict-site', { 'index.html': '<h1>old</h1>\n' });
    const a = await toReview(proj, WRITE);
    await confirmStep1(a.page);
    await a.page.getByTestId('confirm-overall').click();
    await a.page.waitForFunction(() => !(document.querySelector('[data-testid="save-button"]') as HTMLButtonElement | null)?.disabled);
    fs.writeFileSync(path.join(proj, 'index.html'), '<h1>other</h1>\n');
    git(proj, 'commit', '-q', '-am', 'other change');
    await a.page.getByTestId('save-button').click();
    await a.page.getByTestId('save-conflict-page').waitFor();
    expect(await a.page.getByTestId('verdict').innerText()).toBe('没有保存');
    expect(await a.page.getByTestId('conflict-files').innerText()).toContain('index.html');
    expect(await a.page.getByTestId('conflict-other').innerText()).toContain('项目里后来的改动');
    expect(await a.page.getByTestId('conflict-actions').locator('button').allInnerTexts()).toEqual([
      '让 AI 在最新项目上重做这部分',
      '先不处理',
    ]);
    expect(await a.page.getByTestId('save-conflict-page').innerText()).not.toMatch(/以这个任务为准|覆盖保存|仍然保存|强制保存/);
    expect(fs.existsSync(taskFiles(proj)[0]!.worktree.path)).toBe(true);
    await a.page.getByTestId('conflict-diff-toggle').click();
    await a.page.getByTestId('conflict-diff-body').waitFor();
    expect(await a.page.getByTestId('conflict-diff-body').innerText()).not.toMatch(/git merge|git diff/i);
    await a.page.getByTestId('conflict-defer-button').click();
    await a.page.getByTestId('board-col-reviewing').waitFor();
    expect(await a.page.locator('[data-testid="board-col-reviewing"] li[data-state="save_failed_unmerged"]').count()).toBe(1);
  });

  it('清理失败 → “需要处理”并给出“重试清理” → 重试成功', async () => {
    const proj = gitProject('cleanup-site', { 'index.html': '<h1>old</h1>\n' });
    const a = await toReview(proj, WRITE);
    const wt = taskFiles(proj)[0]!.worktree.path as string;
    git(proj, 'worktree', 'lock', wt);
    await a.page.getByTestId('discard-button').click();
    await a.page.getByTestId('confirm-yes').click();
    await inState(a.page, 'discard_cleanup_pending');
    expect(await a.page.getByTestId('result').innerText()).toContain('需要处理');
    expect(await a.page.getByTestId('result').innerText()).not.toMatch(/locked|fatal/);
    git(proj, 'worktree', 'unlock', wt);
    await a.page.getByTestId('retry-cleanup-button').click();
    await inState(a.page, 'discarded');
  });

  it('重复点击只生效一次；伪造参数被主进程拒绝', async () => {
    const proj = gitProject('dup-site', { 'index.html': '<h1>old</h1>\n' });
    const a = await toReview(proj, WRITE);
    await confirmStep1(a.page);
    await a.page.getByTestId('confirm-overall').click();
    await a.page.waitForFunction(() => !(document.querySelector('[data-testid="save-button"]') as HTMLButtonElement | null)?.disabled);
    const r = await a.page.evaluate(async () => {
      type Fn = (...x: unknown[]) => Promise<{ ok: boolean; message: string; view: { version: string } }>;
      const s = (window as unknown as { studio: { listOpenProjects: () => Promise<{ id: string }[]>; listTasks: (projectId: string) => Promise<{ tasks: { id: string }[] }>; getAcceptanceView: (projectId: string, id: string) => Promise<{ version: string }>; saveTask: Fn; saveUncheckedTask: Fn; confirmCriterion: Fn } }).studio;
      const projectId = (await s.listOpenProjects())[0]!.id;
      const id = (await s.listTasks(projectId)).tasks[0]!.id;
      const version = (await s.getAcceptanceView(projectId, id)).version;
      await s.saveTask(projectId, id, version);
      const both = await Promise.all([s.saveUncheckedTask(projectId, id, version), s.saveUncheckedTask(projectId, id, version)]);
      const bad = (f: () => Promise<unknown>) => f().then(() => 'ok', (e: Error) => e.message);
      return {
        oks: both.filter((x) => x.ok).length,
        others: both.filter((x) => !x.ok).map((x) => x.message),
        forgedVersion: await bad(() => s.saveTask(projectId, id, 'latest')),
        forgedUncheckedVersion: await bad(() => s.saveUncheckedTask(projectId, id, 'latest')),
        forgedId: await bad(() => s.saveTask(projectId, '../x', version)),
        forgedProject: await bad(() => s.saveTask('../evil', id, version)),
        forgedItem: await bad(() => s.confirmCriterion(projectId, id, 'exit', version)),
      };
    });
    expect(r.oks).toBe(1);
    expect(r.forgedVersion).toContain('无效的参数');
    expect(r.forgedUncheckedVersion).toContain('无效的参数');
    expect(r.forgedId).toContain('无效的参数');
    expect(r.forgedProject).toContain('无效的项目编号');
    expect(r.forgedItem).toContain('无效的参数');
    expect(git(proj, 'rev-list', '--count', 'HEAD').toString().trim()).toBe('3'); // 初始 + 任务提交 + 合并提交，只保存了一次
  });

  it('重启后：已保存任务的状态与撤销按钮一致', async () => {
    const proj = gitProject('restart-site', { 'index.html': '<h1>old</h1>\n' });
    const data = mk('data');
    const a = await toReview(proj, WRITE, data);
    await confirmThenSave(a.page);
    await a.app.close();
    const b = await launch(data);
    await b.page.getByRole('button', { name: '暂不同意，先看看' }).click().catch(() => undefined);
    await stubDialog(b.app, proj);
    await b.page.getByRole('button', { name: '打开项目文件夹' }).click();
    await b.page.getByTestId('task-list').waitFor();
    await b.page.getByTestId('task-list').getByRole('button').first().click();
    await inState(b.page, 'saved');
    expect(await enabled(b.page, 'undo-button')).toBe(true);
  });

  it('异常态：只读；没有保存/放弃/撤销按钮；有“在访达中显示项目”与“复制诊断摘要”；摘要不含命令与 Git 原文', async () => {
    const proj = gitProject('abnormal-site', { 'index.html': '<h1>old</h1>\n' });
    const data = mk('data');
    const a = await toReview(proj, WRITE, data);
    await a.app.close();
    await editTask(proj, taskFiles(proj)[0]!.id, (t) => {
      t.manualReview = { reason: '合并失败后，主项目的版本或文件与合并前不一致。', at: new Date().toISOString() };
      t.op = { kind: 'save', startedAt: 'x', phase: 'interrupted', steps: [{ at: 'x', name: '核验', ok: false, detail: 'fatal: CONFLICT npm run x' }] };
    });
    const b = await launch(data);
    await b.page.getByRole('button', { name: '暂不同意，先看看' }).click().catch(() => undefined);
    await stubDialog(b.app, proj);
    await b.page.getByRole('button', { name: '打开项目文件夹' }).click();
    await b.page.getByTestId('task-list').waitFor();
    await b.page.getByTestId('task-list').getByRole('button').first().click();
    await b.page.getByTestId('readonly-panel').waitFor();
    expect(await b.page.getByTestId('readonly-panel').locator('button').allInnerTexts()).toEqual(['在访达中显示项目', '复制诊断摘要']);
    for (const id of ['save-button', 'discard-button', 'undo-button', 'recheck-button', 'retry-cleanup-button']) expect(await b.page.getByTestId(id).count()).toBe(0);
    const summary = await b.page.getByTestId('summary-text').innerText();
    expect(summary).toContain('项目状态异常，请不要继续操作');
    expect(summary).not.toMatch(/fatal|CONFLICT|npm run|git /);
    expect(await b.page.getByTestId('result').innerText()).not.toMatch(/fatal|CONFLICT|npm run/);
  });

  it('启动核对：保存中断后重启，任务在列表里标“已核对”并有一句话说明', async () => {
    const proj = gitProject('reconcile-site', { 'index.html': '<h1>old</h1>\n' });
    const data = mk('data');
    const a = await toReview(proj, WRITE, data);
    await a.app.close();
    const task = taskFiles(proj)[0]!;
    const preHead = git(proj, 'rev-parse', 'HEAD').toString().trim();
    const wt = task.worktree.path as string;
    const commit = git(wt, 'commit-tree', task.acceptedTree, '-p', task.worktree.baseSha, '-m', 'studio: x').toString().trim();
    git(proj, 'merge', '--no-ff', '-m', 'studio: 保存', commit);
    await editTask(proj, task.id, (t) => {
      t.op = { kind: 'save', startedAt: 'x', phase: 'task_committed', preHead, taskCommit: commit, steps: [] };
    });
    const b = await launch(data);
    await b.page.getByRole('button', { name: '暂不同意，先看看' }).click().catch(() => undefined);
    await stubDialog(b.app, proj);
    await b.page.getByRole('button', { name: '打开项目文件夹' }).click();
    await b.page.getByTestId('reconciled-badge-list').waitFor();
    await b.page.getByTestId('task-list').getByRole('button').first().click();
    expect(await b.page.getByTestId('reconciled-note').innerText()).toMatch(/^已核对：/);
  });
});

describe('验收流程可用性改进（执行者显示、分步验收与成果预览）', () => {
  it('显示执行者：在计划卡、施工中与验收区显示实际执行者名称与模型（动态读取）', async () => {
    const proj = gitProject('executor-display-site', { 'index.html': '<h1>init</h1>\n' });
    const a = await openProjectWithFake(proj, [{ do: 'say', text: '工作中' }, ...WRITE], mk('data'));
    await newTask(a.page, '修改标题为新版本');
    // 计划卡展示执行者信息（开工前展示执行者名称）
    expect(await a.page.getByTestId('executor-info').innerText()).toBe('执行者：Codex');

    await a.page.getByTestId('start-button').click();
    // 施工中展示执行者信息与实际运行模型（Codex · fake）
    await a.page.waitForFunction(() => document.querySelector('[data-testid="executor-info"]')?.textContent?.includes('fake'));
    expect(await a.page.getByTestId('executor-info').innerText()).toBe('执行者：Codex · fake');

    // 验收阶段展示执行者信息与模型
    await inState(a.page, 'reviewing');
    expect(await a.page.getByTestId('executor-info').innerText()).toBe('执行者：Codex · fake');
  });

  it('验收状态（未完成 / 未通过 / 通过）与按钮层级联动：不符合隐藏保存并突出退回修改，符合后可保存', async () => {
    const proj = gitProject('steps-gating-site', { 'index.html': '<h1>init</h1>\n' });
    const a = await toReview(proj, WRITE);

    // 初始为「验收未完成」：保存按钮存在但置灰并附原因，退回修改为次要按钮
    expect(await a.page.getByTestId('acceptance-status').getAttribute('data-status')).toBe('incomplete');
    expect(await a.page.getByTestId('acceptance-status-label').innerText()).toBe('验收未完成');
    expect(await enabled(a.page, 'save-button')).toBe(false);
    expect(await a.page.getByTestId('save-reason').innerText()).toContain('请先确认');
    expect((await a.page.getByTestId('rework-button').getAttribute('class')) ?? '').toContain('secondary');

    // 点击打开预览：左栏预览区域展示已打开标记
    await a.page.getByTestId('preview-button').click();
    await a.page.getByTestId('preview-done').waitFor();
    expect(await a.page.getByTestId('preview-done').innerText()).toBe('已打开预览');

    // 选「不符合」：顶部状态变为「验收未通过」，保存按钮不出现，主按钮变为「退回修改」
    await a.page.getByTestId('reject-overall').click();
    await a.page.waitForFunction(() => document.querySelector('[data-testid="acceptance-status"]')?.getAttribute('data-status') === 'failed');
    expect(await a.page.getByTestId('acceptance-status-label').innerText()).toBe('验收未通过');
    expect(await a.page.getByTestId('save-button').count()).toBe(0);
    expect((await a.page.getByTestId('rework-button').getAttribute('class')) ?? '').not.toContain('secondary');

    // 改选「符合」：顶部状态变为「验收通过」，主按钮变为「验收通过并保存」
    await a.page.getByTestId('confirm-overall').click();
    await a.page.waitForFunction(() => {
      const b = document.querySelector('[data-testid="save-button"]') as HTMLButtonElement | null;
      return !!b && !b.disabled;
    });
    expect(await a.page.getByTestId('acceptance-status-label').innerText()).toBe('验收通过');
    expect(await enabled(a.page, 'save-button')).toBe(true);

    // 点击保存 → 未检查项目先显示确认面板 → 点「仍然保存」完成保存
    await a.page.getByTestId('save-button').click();
    await a.page.getByTestId('unchecked-confirm-panel').waitFor();
    await a.page.getByTestId('unchecked-confirm-save-button').click();
    await inState(a.page, 'saved');
  });

  it('未检查项目保存：第一次保存显示「打开预览 / 仍然保存」（主项目不变）→ 截图 → 点「仍然保存」完成保存', async () => {
    const proj = gitProject('unchecked-confirm-site', { 'index.html': '<h1>old</h1>\n' });
    const a = await toReview(proj, WRITE);
    await a.app.evaluate(({ shell }) => {
      shell.openExternal = async () => {};
    });

    await confirmStep1(a.page);
    await a.page.getByTestId('confirm-overall').click();
    await a.page.waitForFunction(() => !(document.querySelector('[data-testid="save-button"]') as HTMLButtonElement | null)?.disabled);

    // 第一次点击保存：主项目不变，出现「打开预览」「仍然保存」确认框
    await a.page.getByTestId('save-button').click();
    await a.page.getByTestId('unchecked-confirm-panel').waitFor();
    expect(await a.page.getByTestId('result').getAttribute('data-state')).toBe('reviewing');
    expect(readProj(proj)).toBe('<h1>old</h1>\n');
    expect(await a.page.getByTestId('unchecked-confirm-reason').innerText()).toContain('没有配置可用的自动检查脚本');
    expect(await a.page.getByTestId('unchecked-preview-button').innerText()).toBe('打开预览');
    expect(await a.page.getByTestId('unchecked-confirm-save-button').innerText()).toBe('仍然保存');
    // 阶段 2 B9：未检查确认里「打开预览」改为主按钮，「仍然保存」为次要按钮
    expect((await a.page.getByTestId('unchecked-preview-button').getAttribute('class')) ?? '').not.toContain('secondary');
    expect((await a.page.getByTestId('unchecked-confirm-save-button').getAttribute('class')) ?? '').toContain('secondary');

    // 滚动到确认区并截图
    await a.page.getByTestId('unchecked-confirm-panel').scrollIntoViewIfNeeded();
    await shot(a.page, 'save-safety/unchecked-confirm');
    await stage2Shot(a.page, '07-unchecked-confirm');

    // 点击「打开预览」：同版本保留确认区
    await a.page.getByTestId('unchecked-preview-button').click();
    await a.page.getByTestId('unchecked-confirm-panel').waitFor();
    expect(readProj(proj)).toBe('<h1>old</h1>\n');

    // 点击「仍然保存」：完成保存并记录未检查字段
    await a.page.getByTestId('unchecked-confirm-save-button').click();
    await inState(a.page, 'saved');
    expect(readProj(proj)).toBe('<h1>new</h1>\n');
    expect(await a.page.getByTestId('save-record-check').innerText()).toBe('未检查');
    expect(await a.page.getByTestId('verdict').innerText()).toContain('未检查');
    expect(await a.page.getByTestId('unchecked-confirm-panel').count()).toBe(0);
    expect(taskFiles(proj)[0]?.saveRecord).toMatchObject({ checked: false, uncheckedKind: 'none' });
    expect(taskFiles(proj)[0]?.saveRecord?.uncheckedConfirmedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('成果预览：网页提供“在浏览器中打开预览”且保存前可用；非网页产物提供“在访达中显示”', async () => {
    // 1. 网页（含 index.html）
    const webProj = gitProject('preview-web-site', { 'index.html': '<h1>init</h1>\n' });
    const a = await toReview(webProj, [{ do: 'write', path: 'index.html', content: '<h1>web preview</h1>\n' }]);
    expect(await a.page.getByTestId('preview-button').innerText()).toBe('在浏览器中打开预览');
    // 在保存前点击预览
    await a.page.getByTestId('preview-button').click();
    await a.page.getByTestId('preview-done').waitFor();
    expect(await a.page.getByTestId('preview-done').innerText()).toBe('已打开预览');

    // 2. 非网页产物（不含 index.html）
    const docProj = gitProject('preview-finder-site', { 'README.md': 'init' });
    const b = await openProjectWithFake(docProj, [{ do: 'write', path: 'README.md', content: 'new content\n' }], mk('data'));
    await newTask(b.page, '更新说明文档');
    await b.page.getByTestId('start-button').click();
    await inState(b.page, 'reviewing');
    expect(await b.page.getByTestId('preview-button').innerText()).toBe('在访达中显示');
    await shot(b.page, '10-Finder预览验收');
  });

  it('预览打开失败：不标记为已查看，展示友好重试提示', async () => {
    const proj = gitProject('preview-fail-site', { 'index.html': '<h1>fail</h1>\n' });
    const a = await toReview(proj, WRITE);

    // 模拟预览打开失败
    await a.app.evaluate(({ shell }) => {
      shell.openExternal = async () => {
        throw new Error('simulated browser launch failure');
      };
    });

    // 点击打开预览
    await a.page.getByTestId('preview-button').click();

    // 收到失败提示，且不标记已打开预览
    await a.page.getByTestId('action-message').waitFor();
    expect(await a.page.getByTestId('action-message').innerText()).toBe('无法打开成果，请重试，或选择不查看直接验收');
    expect(await a.page.getByTestId('preview-done').count()).toBe(0);
    expect(await a.page.getByTestId('preview-button').isVisible()).toBe(true);

    await shot(a.page, 'acceptance-fix/open-failure');
  });
});

describe('环境体检', () => {
  it('每个检查项都显示五层状态（已安装/能启动/版本兼容/已登录/安全配置已核验）', async () => {
    const a = await launch(mk('data'));
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await a.page.locator('ul.env li').first().waitFor({ timeout: 60_000 });
    const items = a.page.locator('ul.env li');
    expect(await items.count()).toBe(4);
    for (let i = 0; i < 4; i++) {
      const labels = await items.nth(i).locator('[data-layer] dt').allInnerTexts();
      expect(labels).toEqual(['已安装', '能启动', '版本兼容', '已登录', '安全配置已核验']);
      for (const s of await items.nth(i).locator('[data-layer]').evaluateAll((els) => els.map((e) => e.getAttribute('data-state')))) {
        expect(['pass', 'fail', 'unknown', 'na']).toContain(s);
      }
    }
    expect(await a.page.locator('ul.env li[data-id="git"]').getAttribute('data-overall')).toBe('pass');
    await shot(a.page, '2-环境体检');
  });

  it('项目 Node 版本不一致：版本兼容层不通过，并给出“怎么办”', async () => {
    const proj = gitProject('old-node', { 'index.html': 'x', '.nvmrc': '99\n' });
    const a = await launch(mk('data'));
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await stubDialog(a.app, proj);
    await a.page.getByRole('button', { name: '打开项目文件夹' }).click();
    await a.page.getByTestId('project').waitFor();
    await a.page.getByTestId('nav-settings').click();
    await a.page.getByTestId('tab-settings-health').click();
    const compat = a.page.locator('ul.env li[data-id="node"] [data-layer="compatible"]');
    await compat.waitFor({ timeout: 60_000 });
    await a.page.waitForFunction(() => document.querySelector('ul.env li[data-id="node"] [data-layer="compatible"]')?.getAttribute('data-state') === 'fail', undefined, { timeout: 60_000 });
    expect(await a.page.locator('ul.env li[data-id="node"]').innerText()).toContain('请安装 Node 99');
  });

  it('从极简 PATH 启动（模拟 Dock/Finder 启动）：能通过补全路径找到 node，且不修改应用自身的 PATH', async () => {
    const minimal = '/usr/bin:/bin:/usr/sbin:/sbin';
    const brewNode = ['/opt/homebrew/bin/node', '/usr/local/bin/node'].find((p) => fs.existsSync(p));
    const a = await launch(mk('data'), { PATH: minimal });
    const seen = await a.app.evaluate(() => process.env.PATH);
    expect(seen).toBe(minimal);
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await a.page.locator('ul.env li').first().waitFor({ timeout: 60_000 });
    // 原始结果（供任务报告第 4 节引用）：应用看到的 PATH 与每个工具的发现方式
    const found = await a.page.locator('ul.env li').evaluateAll((els) => els.map((e) => ({ id: e.getAttribute('data-id'), overall: e.getAttribute('data-overall'), via: e.querySelector('[data-testid^="via-"]')?.textContent ?? '在应用看到的 PATH 中找到或未找到', installed: e.querySelector('[data-layer="installed"] dd')?.textContent })));
    console.info(`PATH-PROBE processPath=${seen}`);
    console.info(`PATH-PROBE items=${JSON.stringify(found)}`);
    if (brewNode) {
      expect(await a.page.getByTestId('via-node').innerText()).toContain('通过补全路径找到');
      expect(await a.app.evaluate(() => process.env.PATH)).toBe(minimal);
    }
  });
});

describe('多项目后台（阶段 2 第一部分）', () => {
  it('同时打开两个项目分别创建/运行任务互不干扰；施工中关闭被拒绝；停止后可关闭且可重开；伪造 projectId 被拒绝', async () => {
    const p1 = gitProject('multi-a', { 'a.txt': 'a\n' });
    const p2 = gitProject('multi-b', { 'b.txt': 'b\n' });
    const a = await openProjectWithFake(p1, [{ do: 'hang' }]);
    await stubDialog(a.app, p2);

    const res = await a.page.evaluate(async () => {
      type AnyStudio = {
        chooseProject: () => Promise<{ kind: string; status: { id: string; name: string } }>;
        listOpenProjects: () => Promise<{ id: string; name: string; runningCount: number }[]>;
        createTask: (projectId: string, req: string) => Promise<{ id: string }>;
        savePlan: (projectId: string, id: string, plan: { goal: string; criteria: string[]; mode: 'standard'; network: boolean }) => Promise<unknown>;
        startTask: (projectId: string, id: string, ack: boolean) => Promise<unknown>;
        stopTask: (projectId: string, id: string) => Promise<unknown>;
        getTask: (projectId: string, id: string) => Promise<{ state: string }>;
        listTasks: (projectId: string) => Promise<{ tasks: { id: string; request: string; state: string }[] }>;
        getWorkbench: () => Promise<{ counts: { needsDecision: number; running: number; recentEnded: number }; running: { projectId: string; taskName: string }[] }>;
        closeProject: (projectId: string) => Promise<{ ok: boolean; reason?: string }>;
        projectStatus: (projectId: string) => Promise<{ id: string; name: string }>;
      };
      const s = (window as unknown as { studio: AnyStudio }).studio;
      const open1 = (await s.listOpenProjects())[0]!;
      const opened2 = await s.chooseProject();
      const open2 = opened2.status;
      const bothOpen = await s.listOpenProjects();

      const t1 = await s.createTask(open1.id, '项目A持续施工');
      await s.savePlan(open1.id, t1.id, { goal: '项目A持续施工', criteria: [], mode: 'standard', network: false });
      const t2 = await s.createTask(open2.id, '项目B计划');
      await s.startTask(open1.id, t1.id, false);
      for (let i = 0; i < 100; i++) {
        if ((await s.getTask(open1.id, t1.id)).state === 'running') break;
        await new Promise((r) => setTimeout(r, 30));
      }

      const wbRunning = await s.getWorkbench();
      const closeBusy = await s.closeProject(open1.id);
      const list1 = await s.listTasks(open1.id);
      const list2 = await s.listTasks(open2.id);

      const forged = await s.listTasks('../evil').then(() => 'ok', (e: Error) => e.message);
      const unknown = await s.closeProject('nonexistent-proj').then(() => 'ok', (e: Error) => e.message);

      await s.stopTask(open1.id, t1.id);
      for (let i = 0; i < 100; i++) {
        if ((await s.getTask(open1.id, t1.id)).state !== 'running') break;
        await new Promise((r) => setTimeout(r, 30));
      }
      let closeIdle = await s.closeProject(open1.id);
      for (let i = 0; i < 50 && !closeIdle.ok; i++) {
        await new Promise((r) => setTimeout(r, 30));
        closeIdle = await s.closeProject(open1.id);
      }
      const afterClose = await s.listOpenProjects();
      return {
        open1Id: open1.id,
        open2Id: open2.id,
        bothLen: bothOpen.length,
        wbRunningCount: wbRunning.counts.running,
        wbRunningProject: wbRunning.running[0]?.projectId,
        closeBusy,
        list1Len: list1.tasks.length,
        list2Len: list2.tasks.length,
        forged,
        unknown,
        closeIdle,
        afterCloseIds: afterClose.map((p) => p.id),
      };
    });

    expect(res.bothLen).toBe(2);
    expect(res.wbRunningCount).toBe(1);
    expect(res.wbRunningProject).toBe(res.open1Id);
    expect(res.closeBusy.ok).toBe(false);
    expect(res.closeBusy.reason).toContain('正在施工');
    expect(res.list1Len).toBe(1);
    expect(res.list2Len).toBe(1);
    expect(res.forged).toContain('无效的项目编号');
    expect(res.unknown).toContain('找不到');
    expect(res.closeIdle).toEqual({ ok: true });
    expect(res.afterCloseIds).toEqual([res.open2Id]);

    await stubDialog(a.app, p1);
    const reopened = await a.page.evaluate(async () => {
      const s = (window as unknown as { studio: { chooseProject: () => Promise<{ kind: string; status: { id: string } }>; listOpenProjects: () => Promise<{ id: string }[]> } }).studio;
      const r = await s.chooseProject();
      const list = await s.listOpenProjects();
      return { kind: r.kind, id: r.status.id, count: list.length };
    });
    expect(reopened).toEqual({ kind: 'opened', id: res.open1Id, count: 2 });
  });
});

describe('应用外壳：侧栏、工作台、项目看板、任务页外框与首次引导（阶段 2 第二部分）', () => {
  it('启动 → 引导/工作台 → 打开两个项目 → 侧栏切换与固定宽度 → 进入任务页外框 → 回工作台，计数正确', async () => {
    const data = mk('data');
    const p1 = gitProject('site-one', { 'index.html': '<h1>one</h1>\n' });
    const p2 = gitProject('site-two', { 'index.html': '<h1>two</h1>\n' });
    const a = await launch(data);
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();

    // 按 prompt 选择剧本：task 请求含「持续施工」时挂起，否则改写 index.html
    await a.app.evaluate(
      async (_e, arg) => {
        const { createRequire } = process.getBuiltinModule('module');
        const req = createRequire(arg.codexUrl);
        const { CodexExecutor } = req(arg.codexPath);
        const { FakeExecutor } = req(arg.fakePath);
        CodexExecutor.prototype.start = function (opts: { prompt?: string }) {
          const steps = (opts.prompt ?? '').includes('持续施工') ? arg.hangScript : arg.writeScript;
          return new FakeExecutor(steps, { emitPermissions: true }).start(opts);
        };
      },
      {
        codexUrl: distUrl('executor/adapters/codex.js'),
        codexPath: fileURLToPath(distUrl('executor/adapters/codex.js')),
        fakePath: fileURLToPath(distUrl('executor/adapters/fake.js')),
        hangScript: [{ do: 'hang' }],
        writeScript: [{ do: 'write', path: 'index.html', content: '<h1>updated</h1>\n' }],
      },
    );

    // 1. 首次启动展示环境体检引导页
    await a.page.getByTestId('env-onboarding').waitFor();
    await a.page.locator('ul.env li').first().waitFor({ timeout: 60_000 });
    await stage2Shot(a.page, '06-env-onboarding');
    await a.page.getByTestId('onboarding-continue').click();
    await a.page.getByTestId('workbench').waitFor();

    const sidebarWidth = async () => (await a.page.getByTestId('sidebar').boundingBox())!.width;
    const wWorkbench = await sidebarWidth();
    expect(wWorkbench).toBeGreaterThanOrEqual(200);
    expect(wWorkbench).toBeLessThanOrEqual(220);

    // 2. 打开两个项目：site-one（完成到待验收），site-two（保持施工中）
    await stubDialog(a.app, p1);
    await a.page.getByTestId('nav-open-project').click();
    await a.page.getByTestId('project').waitFor();
    expect(await sidebarWidth()).toBe(wWorkbench);

    // 看板展示四列：讨论中 / 施工中 / 待验收 / 已结束（「讨论中」空列也保留展示提示）
    expect(await a.page.getByTestId('board-col-planning').isVisible()).toBe(true);
    expect(await a.page.getByTestId('board-col-planning').innerText()).toContain('还没有在讨论中的任务');
    expect(await a.page.getByTestId('board-col-building').isVisible()).toBe(true);
    expect(await a.page.getByTestId('board-col-reviewing').isVisible()).toBe(true);
    expect(await a.page.getByTestId('board-col-ended').isVisible()).toBe(true);
    const planBox = (await a.page.getByTestId('board-col-planning').boundingBox())!;
    const buildBox = (await a.page.getByTestId('board-col-building').boundingBox())!;
    expect(planBox.x).toBeLessThan(buildBox.x);

    await newTask(a.page, '任务一验收');
    await a.page.getByTestId('task-page').waitFor();
    expect(await a.page.getByTestId('breadcrumb-project').innerText()).toBe('site-one');
    expect(await a.page.getByTestId('stage-plan').getAttribute('data-status')).toBe('cur');
    expect(await a.page.getByTestId('stage-plan').innerText()).toBe('1 讨论');
    expect(await a.page.getByTestId('stage-build').getAttribute('data-status')).toBe('pending');
    expect(await a.page.getByTestId('stage-build').innerText()).toBe('2 施工');
    expect(await a.page.getByTestId('stage-accept').getAttribute('data-status')).toBe('pending');
    expect(await a.page.getByTestId('stage-accept').innerText()).toBe('3 验收');
    expect(await sidebarWidth()).toBe(wWorkbench);

    await a.page.getByTestId('start-button').click();
    await inState(a.page, 'reviewing');
    expect(await a.page.getByTestId('stage-plan').getAttribute('data-status')).toBe('done');
    expect(await a.page.getByTestId('stage-plan').innerText()).toBe('1 讨论 ✓');
    expect(await a.page.getByTestId('stage-build').getAttribute('data-status')).toBe('done');
    expect(await a.page.getByTestId('stage-build').innerText()).toBe('2 施工 ✓');
    expect(await a.page.getByTestId('stage-accept').getAttribute('data-status')).toBe('cur');
    expect(await a.page.getByTestId('stage-accept').innerText()).toBe('3 验收');
    await stage2Shot(a.page, '04-task-reviewing');

    await stubDialog(a.app, p2);
    await a.page.getByTestId('nav-open-project').click();
    await a.page.getByTestId('project').waitFor();
    await newTask(a.page, '任务二持续施工');
    await a.page.getByTestId('start-button').click();
    await a.page.getByTestId('run-view').waitFor();
    await a.page.getByTestId('perm-summary').waitFor({ timeout: 30_000 });
    expect(await a.page.getByTestId('stage-plan').getAttribute('data-status')).toBe('done');
    expect(await a.page.getByTestId('stage-build').getAttribute('data-status')).toBe('cur');
    await stage2Shot(a.page, '03-task-building');

    // 3. 在侧栏切换回 site-one 并截看板图
    const openList = await a.page.evaluate(() =>
      (window as unknown as { studio: { listOpenProjects: () => Promise<{ id: string; name: string }[]> } }).studio.listOpenProjects(),
    );
    const id1 = openList.find((x) => x.name === 'site-one')!.id;
    const id2 = openList.find((x) => x.name === 'site-two')!.id;
    await a.page.getByTestId(`nav-project-${id1}`).click();
    await a.page.getByTestId('board-col-reviewing').waitFor();
    expect(await a.page.getByTestId('board-col-reviewing').innerText()).toContain('任务一验收');
    expect(await a.page.getByTestId('board-col-planning').innerText()).toContain('还没有在讨论中的任务');
    await stage2Shot(a.page, '02-project-board');

    // 4. 回到工作台：核对三组汇总、筛选、侧栏角标与真实 workbench:get 一致（仅运行中任务的 site-two 角标不显示）
    await a.page.getByTestId('nav-workbench').click();
    await a.page.getByTestId('workbench').waitFor();
    await a.page.waitForFunction(() => document.querySelector('[data-testid="wb-running"]')?.textContent?.includes('任务二持续施工'));
    expect(await a.page.getByTestId('wb-needs-decision').innerText()).toContain('任务一验收');
    expect(await a.page.getByTestId('wb-running').innerText()).toContain('任务二持续施工');
    await stage2Shot(a.page, '01-workbench');

    const wb = await a.page.evaluate(() =>
      (window as unknown as { studio: { getWorkbench: () => Promise<{ counts: { needsDecision: number; running: number } }> } }).studio.getWorkbench(),
    );
    expect(await a.page.getByTestId('workbench-badge').innerText()).toBe(String(wb.counts.needsDecision));
    expect(await a.page.getByTestId(`project-badge-${id1}`).innerText()).toBe('1');
    expect(await a.page.getByTestId(`project-badge-${id2}`).count()).toBe(0);

    // 按项目筛选
    await a.page.getByTestId('workbench-filter').selectOption(id1);
    expect(await a.page.getByTestId('wb-needs-decision').innerText()).toContain('任务一验收');
    expect(await a.page.getByTestId('wb-running').innerText()).not.toContain('任务二持续施工');
    await a.page.getByTestId('workbench-filter').selectOption('all');

    // 侧栏折叠与展开
    await a.page.getByTestId('sidebar-toggle').click();
    expect(await a.page.getByTestId('sidebar').getAttribute('data-collapsed')).toBe('true');
    await a.page.getByTestId('sidebar-toggle').click();
    expect(await a.page.getByTestId('sidebar').getAttribute('data-collapsed')).toBe('false');

    // 设置页（只含 资料外发 / 环境体检）并截图
    await a.page.getByTestId('nav-settings').click();
    await a.page.getByTestId('settings-page').waitFor();
    expect(await sidebarWidth()).toBe(wWorkbench);
    await stage2Shot(a.page, '05-settings');

    // 停止运行中任务以 cleanly 退出
    await a.page.evaluate(async (pid) => {
      const s = (window as unknown as { studio: { listTasks: (p: string) => Promise<{ tasks: { id: string }[] }>; stopTask: (p: string, t: string) => Promise<unknown> } }).studio;
      for (const t of (await s.listTasks(pid)).tasks) await s.stopTask(pid, t.id);
    }, id2);
  });

  it('第一次启动显示环境体检引导；第二次启动直接进工作台且仅检测到问题时出现在需要你决定', async () => {
    const data = mk('data');
    const badNodeProj = gitProject('bad-node', { 'index.html': 'x', '.nvmrc': '99\n' });

    // 1. 首次启动：显示引导
    const a = await launch(data);
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await a.page.getByTestId('env-onboarding').waitFor({ timeout: 60_000 });
    await a.app.close();

    // 2. 第二次启动：直接进工作台，不再出现首次引导
    const b = await launch(data);
    await b.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await b.page.getByTestId('workbench').waitFor({ timeout: 60_000 });
    expect(await b.page.getByTestId('env-onboarding').count()).toBe(0);

    // 3. 打开 .nvmrc=99 项目触发环境问题 → 工作台「需要你决定」出现一条环境检查异常并可跳至设置环境体检
    await stubDialog(b.app, badNodeProj);
    await b.page.getByTestId('nav-open-project').click();
    await b.page.getByTestId('project').waitFor();
    await b.page.getByTestId('nav-workbench').click();
    await b.page.getByTestId('wb-entry-env:health').waitFor({ timeout: 60_000 });
    await b.page.getByTestId('wb-act-env:health').click();
    await b.page.getByTestId('settings-page').waitFor();
    await b.page.waitForFunction(
      () => document.querySelector('ul.env li[data-id="node"] [data-layer="compatible"]')?.getAttribute('data-state') === 'fail',
      undefined,
      { timeout: 60_000 },
    );
    expect(await b.page.locator('ul.env li[data-id="node"]').innerText()).toContain('请安装 Node 99');
  });
});

describe('阶段 3：施工计划确认、施工中、停止与中断后页（04-plan、05-build、06-stopped）', () => {
  it('计划确认页：两栏版式、额外目录风险如实说明（无“改为只读”）、approved 改验收标准退回 planned 并提示', async () => {
    const data = mk('data-s3-plan');
    const extraDir = mk('extra-assets');
    const proj = gitProject('s3-plan-site', {
      'index.html': '<h1>首页</h1>\n',
      'package.json': JSON.stringify({
        name: 's3-plan-site',
        scripts: { build: 'node -e "process.exit(0)"', test: 'node -e "process.exit(0)"' },
      }),
    });

    const a = await openProjectWithFake(proj, WRITE, data);
    await newTask(a.page, '把首页标题改成欢迎使用并补充测试');
    await a.page.getByTestId('plan-card').waitFor();

    const planText0 = await a.page.getByTestId('plan-card').innerText();
    expect(planText0).not.toContain('改为只读');
    expect(planText0).not.toContain('更换');
    expect(planText0).not.toContain('导出');
    expect(await a.page.locator('[data-testid="plan-card"] button:not(.secondary):not(.link)').count()).toBe(1);
    expect(await a.page.getByTestId('stage-plan').getAttribute('data-status')).toBe('cur');
    await stage3Shot(a.page, '01-plan-standard');

    // 添加额外目录：只提供「移除」，如实说明标准模式对其余普通文件本就可读
    await stubDialog(a.app, extraDir);
    await a.page.getByTestId('add-dir').click();
    await a.page.waitForFunction((p) => document.querySelector('[data-testid="extra-dir-list"]')?.textContent?.includes(p), extraDir);
    const planTextExtra = await a.page.getByTestId('plan-card').innerText();
    expect(planTextExtra).toContain('可读写');
    expect(planTextExtra).toContain('AI 可以读取你电脑上的大部分文件。只有常见的密钥和账号凭证位置被挡住（例如 .ssh、云服务凭证）；其他地方保存的密码或密钥文件不在保护范围内。读到的内容会发送给执行者使用的 AI 服务。');
    expect(planTextExtra).not.toContain('改为只读');
    await stage3Shot(a.page, '02-plan-extra-dir');

    // 移除后，再测试在 approved 状态修改验收标准 -> 退回 planned 并出现重新确认提示
    await a.page.getByTestId('extra-dir-list').getByRole('button', { name: '移除' }).click();
    await a.page.waitForFunction(() => document.querySelector('[data-testid="extra-dir-list"]')?.textContent?.includes('没有额外的文件夹'));
    const taskId = taskFiles(proj)[0]!.id as string;
    await a.app.close();

    await editTask(proj, taskId, (t) => {
      t.state = 'approved';
      t.fullTrustConfirmedAt = '2026-11-10T10:00:00.000Z';
    });

    const b = await launch(data);
    await b.page.getByRole('button', { name: '暂不同意，先看看' }).click().catch(() => undefined);
    await stubDialog(b.app, proj);
    await b.page.getByTestId('nav-open-project').click();
    await b.page.getByTestId('project').waitFor();
    await b.page.getByRole('button', { name: /把首页标题/ }).click();
    await b.page.getByTestId('plan-card').waitFor();

    await b.page.getByTestId('add-criterion').click();
    await b.page.getByTestId('criterion-input-0').fill('深色模式下对比度清晰');
    await b.page.getByTestId('save-criteria-button').click();
    await b.page.getByTestId('criteria-reconfirm-notice').waitFor();
    expect(await b.page.getByTestId('criteria-reconfirm-notice').innerText()).toBe('改了验收标准，需要重新确认后才能开工');
    expect(taskFiles(proj)[0]?.state).toBe('planned');
    await stage3Shot(b.page, '03-plan-reapprove');
  });

  it('施工中与停止后页：执行日志默认收起且大白话、停止进停止页并显示 Git 实际改动与三选项、继续执行保留上轮改动', async () => {
    const proj = gitProject('s3-run-stop-site', { 'index.html': '<h1>v0</h1>\n' });
    const a = await openProjectWithFake(proj, [
      { do: 'say', text: '准备修改首页样式' },
      { do: 'write', path: 'index.html', content: '<h1>round1</h1>\n' },
      { do: 'hang' },
    ]);
    await newTask(a.page, '调整首页标题并补充新模块');
    await a.page.getByTestId('start-button').click();
    await a.page.getByTestId('run-view').waitFor();
    await a.page.waitForFunction(() => document.querySelector('[data-testid="progress"]')?.textContent?.includes('准备修改首页样式'), undefined, {
      timeout: 30_000,
    });
    // 给 Git worktree Diff 与日志渲染一点稳定时间
    await a.page.waitForFunction(() => document.querySelector('[data-testid="progress"]')?.textContent?.includes('index.html'), undefined, {
      timeout: 30_000,
    });

    expect(await a.page.getByTestId('exec-log').getAttribute('open')).toBeNull();
    expect(await a.page.getByTestId('stop-hint').innerText()).toContain('停止后，已做的修改保留在副本里');
    expect(await a.page.locator('[data-testid="run-view"] button').count()).toBe(1);
    await stage3Shot(a.page, '04-building');

    // 展开大白话执行日志后应可看到时间戳记录，随后收起
    await a.page.locator('[data-testid="exec-log"] summary').click();
    expect(await a.page.getByTestId('exec-log').getAttribute('open')).toBe('');
    expect(await a.page.getByTestId('exec-log').innerText()).toMatch(/\d{2}:\d{2}/);
    await a.page.locator('[data-testid="exec-log"] summary').click();

    // 停止 → 进入停止后页 #06-stopped
    await a.page.getByTestId('stop-button').click();
    await a.page.getByTestId('stopped-page').waitFor({ timeout: 30_000 });
    expect(await a.page.getByTestId('stopped-reason-tag').innerText()).toBe('你停止的');
    expect(await a.page.getByTestId('stopped-done').innerText()).toBe('任务副本相对开工时改动了 1 个文件');
    expect(await a.page.getByTestId('stopped-undone').innerText()).toContain('AI 没有走完全部步骤');
    expect(await a.page.getByTestId('stopped-project').innerText()).toBe('没有任何变化');
    expect(await a.page.getByTestId('stage-build').getAttribute('data-status')).toBe('cur');
    expect(await a.page.locator('[data-testid="stopped-page"] button:not(.secondary):not(.link)').count()).toBe(1);
    await stage3Shot(a.page, '06-stopped');

    // 点击「继续执行」复用同一个副本继续第二轮
    await useFakeExecutor(a.app, [
      { do: 'say', text: '继续补充第二部分修改' },
      { do: 'write', path: 'round2.txt', content: 'round2\n' },
    ]);
    await a.page.getByTestId('continue-button').click();
    await a.page.getByTestId('result').waitFor({ timeout: 30_000 });
    const resultText = await a.page.getByTestId('result').innerText();
    expect(resultText).toContain('index.html');
    expect(resultText).toContain('round2.txt');
  });

  it('施工中实时拦截展示「目前的问题」；AI 出错停下进入中断页', async () => {
    const pBlock = gitProject('s3-block-site', { 'index.html': '<h1>v0</h1>\n' });
    const a = await openProjectWithFake(pBlock, [
      { do: 'say', text: '尝试安装扩展依赖' },
      { do: 'block', request: { kind: 'network', target: 'https://registry.npmjs.org', summary: '尝试联网下载依赖包' } },
      { do: 'hang' },
    ]);
    await newTask(a.page, '安装扩展组件');
    await a.page.getByTestId('start-button').click();
    await a.page.getByTestId('build-problems').waitFor({ timeout: 30_000 });
    expect(await a.page.getByTestId('build-problems').innerText()).toContain('目前的问题（1）');
    expect(await a.page.locator('[data-testid="run-view"] button').count()).toBe(1);
    await stage3Shot(a.page, '05-building-blocked');
    await a.page.getByTestId('stop-button').click();
    await a.page.getByTestId('stopped-page').waitFor({ timeout: 30_000 });
    await a.app.close();

    const pFail = gitProject('s3-fail-site', { 'index.html': '<h1>v0</h1>\n' });
    const b = await openProjectWithFake(pFail, [
      { do: 'say', text: '开始改写配置' },
      { do: 'write', path: 'partial.txt', content: 'half\n' },
      { do: 'exit', code: 2 },
    ]);
    await newTask(b.page, '修改构建配置');
    await b.page.getByTestId('start-button').click();
    await b.page.getByTestId('stopped-page').waitFor({ timeout: 30_000 });
    expect(await b.page.getByTestId('stopped-reason-tag').innerText()).toBe('AI 执行出错');
    expect(await b.page.getByTestId('stopped-done').innerText()).toBe('任务副本相对开工时改动了 1 个文件');
    await stage3Shot(b.page, '07-failed-interrupted');
    await b.page.getByTestId('go-acceptance-button').click();
    await b.page.getByTestId('result').waitFor({ timeout: 30_000 });
  });
});

describe('阶段 4：验收页、检查依据、退回修改、多轮切换与读取说明（07-accept、08-evidence、09-rework）', () => {
  it('完整闭环：读取说明清单 → 验收未完成 → 检查依据脱敏 → 验收未通过 → 退回修改 → 第 2 轮轮次切换 → 验收通过并保存', async () => {
    const data = mk('data-s4');
    // AISS-A1：自动测试必须由真实测试框架产出结构化证据，才能显示为「测试通过」。
    // 这里用仓库自身的真实 Vitest（绝对路径，因为测试项目不在本仓库内），
    // 第 1 轮「包含 round2 新模块」真实失败、第 2 轮真实通过；pretest 只负责输出需要脱敏的样例文本。
    const proj = gitProject('s4-review-site', {
      'package.json': JSON.stringify({
        name: 's4-review-site',
        scripts: {
          build: 'node -e "console.log(\'build ok\')"',
          pretest: 'node -e "console.log(\'SECRET_API_KEY=sk-proj-e2e-secret-999999\'); console.log(\'> s4-review-site@1.0.0 test\')"',
          test: vitestScript(),
        },
      }),
      'tests/s4.test.ts': [
        "import fs from 'node:fs';",
        "import { describe, it, expect } from 'vitest';",
        "describe('s4 首页', () => {",
        "  it('首页标题渲染正常', () => { expect(fs.readFileSync('index.html', 'utf8')).toContain('<h1>'); });",
        "  it('包含 round2 新模块', () => { expect(fs.readFileSync('index.html', 'utf8')).toContain('round2'); });",
        "});",
      ].join('\n'),
      'index.html': '<h1>initial</h1>\n',
    });

    const a = await openProjectWithFake(
      proj,
      [{ do: 'say', text: '完成第 1 轮改动' }, { do: 'write', path: 'index.html', content: '<h1>round1</h1>\n' }, { do: 'exit', code: 0 }],
      data,
    );
    await enableFakeChecks(a.app);
    await newTask(a.page, '升级首页并确保全部自动测试通过');
    await a.page.getByTestId('plan-card').waitFor();

    // 1. 添加两条验收标准，检查新的标准模式读取说明与动态敏感清单
    await a.page.getByTestId('add-criterion').click();
    await a.page.getByTestId('criterion-input-0').fill('首页标题清晰可读');
    await a.page.getByTestId('add-criterion').click();
    await a.page.getByTestId('criterion-input-1').fill('包含 round2 新模块并通过测试');

    await a.page.locator('[data-testid="blocked-read-locations"] summary').click();
    const blockedText = await a.page.getByTestId('blocked-read-locations').innerText();
    expect(blockedText).toContain('~/.ssh');
    expect(blockedText).toContain('~/.codex/auth.json');
    await stage4Shot(a.page, '08-read-access-wording');

    // 2. 第 1 轮施工 → 验收未完成
    await a.page.getByTestId('start-button').click();
    await a.page.getByTestId('result').waitFor({ timeout: 30_000 });
    expect(await a.page.getByTestId('acceptance-status').getAttribute('data-status')).toBe('incomplete');
    expect(await enabled(a.page, 'save-button')).toBe(false);
    await stage4Shot(a.page, '01-accept-incomplete');

    // 3. 查看检查依据（#08-evidence）：轮次/时间/沙箱/来源说明/脱敏详细记录
    await a.page.getByTestId('proof-link-test').click();
    await a.page.getByTestId('proof-page').waitFor();
    const proofText = await a.page.getByTestId('proof-page').innerText();
    expect(proofText).toContain('第 1 轮成果');
    expect(proofText).toContain('由本应用运行，不是 AI 自报');
    expect(proofText).toContain('沙箱环境');
    expect(proofText).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    expect(proofText).toContain('首页标题渲染正常');
    expect(proofText).toContain('包含 round2 新模块');
    expect(await a.page.getByTestId('proof-details').getAttribute('open')).toBeNull();
    await stage4Shot(a.page, '03-proof-tests');

    await a.page.locator('[data-testid="proof-details"] summary').click();
    expect(await a.page.getByTestId('proof-details').getAttribute('open')).toBe('');
    const detailsText = await a.page.getByTestId('proof-details').innerText();
    expect(detailsText).not.toContain('sk-proj-e2e-secret-999999');
    expect(detailsText).not.toContain('SECRET_API_KEY');
    expect(detailsText).not.toContain('s4-review-site@1.0.0');
    await stage4Shot(a.page, '04-proof-details-expanded');
    await a.page.getByTestId('proof-back-button').click();
    await a.page.getByTestId('result').waitFor();

    // 4. 第 1 条「符合」，第 2 条「不符合」并写说明 → 验收未通过（无保存按钮，退回修改为主按钮）
    await a.page.getByTestId('confirm-c0').click();
    await a.page.getByTestId('reject-c1').click();
    await a.page.getByTestId('reject-note-c1').fill('测试第 2 项尚未通过，缺少 round2 标记');
    await a.page.getByTestId('save-note-c1').click();
    await a.page.waitForFunction(
      () =>
        document.querySelector('[data-testid="acceptance-status"]')?.getAttribute('data-status') === 'failed' &&
        !document.querySelector('[data-testid="pending-feedback"]') &&
        !document.querySelector('[data-testid="save-note-c1"]'),
    );
    expect(await a.page.getByTestId('save-button').count()).toBe(0);
    expect(await a.page.getByTestId('rework-button').getAttribute('class')).not.toContain('secondary');
    await stage4Shot(a.page, '02-accept-failed');

    // 5. 退回修改页（#09-rework）→ 填写反馈 → 第 2 轮施工
    await a.page.getByTestId('rework-button').click();
    await a.page.getByTestId('rework-page').waitFor();
    const reworkText = await a.page.getByTestId('rework-page').innerText();
    expect(reworkText).toContain('包含 round2 新模块并通过测试');
    expect(reworkText).toContain('测试第 2 项尚未通过，缺少 round2 标记');
    expect(reworkText).toContain('沿用上一轮');
    await a.page.getByTestId('rework-feedback').fill('请补充 round2 新模块并确保测试全部通过');
    await stage4Shot(a.page, '05-rework');

    await useFakeExecutor(a.app, [{ do: 'say', text: '完成第 2 轮修改' }, { do: 'write', path: 'index.html', content: '<h1>round2</h1>\n' }, { do: 'exit', code: 0 }]);
    await a.page.getByTestId('rework-start-button').click();
    await a.page.getByTestId('result').waitFor({ timeout: 30_000 });
    await a.page.waitForFunction(() => document.querySelector('[data-testid="round-tab-2"]')?.getAttribute('data-active') === 'true');

    // 验证第 2 轮视图 + 轮次切换器 + 切换查看第 1 轮只读历史
    expect(await a.page.getByTestId('round-feedback').innerText()).toContain('请补充 round2 新模块');
    await stage4Shot(a.page, '06-accept-round2-switcher');

    await a.page.getByTestId('round-tab-1').click();
    await a.page.getByTestId('historical-round-notice').waitFor();
    expect(await a.page.getByTestId('save-button').count()).toBe(0);
    await a.page.getByTestId('round-tab-2').click();
    await a.page.waitForFunction(() => !document.querySelector('[data-testid="historical-round-notice"]'));

    // 返回项目看板确认卡片显示「第 2 轮」，再回到任务页完成第 2 轮验收并保存
    await a.page.getByTestId('breadcrumb-project').click();
    await a.page.getByTestId('project').waitFor();
    expect(await a.page.getByTestId('task-round-badge').innerText()).toContain('第 2 轮');
    await a.page.locator('.card .card-title').first().click();
    await a.page.getByTestId('result').waitFor();

    // 6. 第 2 轮两条全部符合 → 验收通过 → 保存到主项目
    await a.page.getByTestId('confirm-c0').click();
    await a.page.getByTestId('confirm-c1').click();
    await a.page.waitForFunction(() => document.querySelector('[data-testid="acceptance-status"]')?.getAttribute('data-status') === 'passed');
    expect(await enabled(a.page, 'save-button')).toBe(true);
    await stage4Shot(a.page, '07-accept-passed');

    await a.page.getByTestId('save-button').click();
    await inState(a.page, 'saved');
    expect(await a.page.getByTestId('save-record-check').innerText()).toBe('检查通过');
    expect(readProj(proj)).toBe('<h1>round2</h1>\n');
  });
});

const STAGE5_CONTEXT_MD = `# 测试网站 — 项目背景卡

## 1. 一句话
面向独立创作者的作品展示站。

## 2. 核心信念
- 结构简单可逆，AI 自述不是证据。

## 4. 目标用户
独立设计师与创作者。
`;

const STAGE5_REF_MD = `# 视觉与交互约束

## 视觉规范
深色模式下需要保证配图与正文对比度足够清晰。
`;

describe('阶段 5a：讨论阶段界面、按思考者隔离对话、单/双模式与已知风险传递（E2E）', () => {
  it('双思考者讨论闭环：确认需求 → 依据核验 → 驳回阻塞意见并写理由 → 首席/复核独立对话 → 评审记录 → 批准进施工计划 → 施工进验收看风险', async () => {
    const data = mk('s5-dual-data');
    const proj = gitProject('s5-dual-site', {
      'index.html': '<h1>v0</h1>\n',
      'docs/PROJECT_CONTEXT.md': STAGE5_CONTEXT_MD,
      'docs/ref.md': STAGE5_REF_MD,
      '.gitignore': '.studio/\n',
    });
    const a = await launch(data, { STUDIO_DEV_PERSONAL_CLAUDE: '1' });
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await a.page.getByTestId('onboarding-continue').click();
    await a.page.getByTestId('workbench').waitFor();
    await useFakeThinkers(a.app, { withFindings: true });
    await useFakeExecutor(a.app, [{ do: 'say', text: '深色模式施工完成' }, { do: 'write', path: 'index.html', content: '<h1 data-theme="dark">v1</h1>\n' }, { do: 'exit', code: 0 }]);
    await stubDialog(a.app, proj);
    await a.page.getByTestId('nav-open-project').click();
    await a.page.getByTestId('project').waitFor();

    // 验证阶段 5 看板首列已改为「讨论中」
    expect(await a.page.getByTestId('board-col-planning').innerText()).toContain('讨论中');

    // 创建任务后直接进入讨论页（阶段条显示 1 讨论）
    await a.page.getByTestId('request').fill('网站增加深色模式，访客可以切换并记住选择');
    await a.page.getByTestId('create-task').click();
    await a.page.getByTestId('discussion-page').waitFor();
    expect(await a.page.getByTestId('stage-plan').innerText()).toBe('1 讨论');

    // 选用开发者预设并开始讨论
    await a.page.locator('input[name="discuss-preset"][value="dev-personal"]').check();
    await a.page.getByTestId('start-discussion-button').click();

    // 首次向 Claude Code CLI 外发确认 -> 同意 -> 停在需求条目确认
    await a.page.getByTestId('discussion-consent-allow').waitFor();
    await a.page.getByTestId('discussion-consent-allow').click();
    await a.page.getByTestId('discussion-reqs-confirm-card').waitFor();
    await stage5Shot(a.page, '01-confirm-requirements');

    // 确认并冻结需求 -> 向复核 Codex 外发确认 -> 同意 -> 停在裁决分歧
    await a.page.getByTestId('discussion-confirm-reqs').click();
    await a.page.getByTestId('discussion-consent-allow').waitFor();
    await a.page.getByTestId('discussion-consent-allow').click();
    await a.page.getByTestId('discussion-adjudication-list').waitFor();

    // 验证依据核验结果原文、修改需求入口、且未裁决前批准按钮置灰
    const basisText = await a.page.getByTestId('finding-basis-1').innerText();
    expect(basisText).toContain('提供了依据（文件存在）');
    expect(await enabled(a.page, 'approve-discussion-button')).toBe(false);
    expect(await a.page.getByTestId('approve-blocked-reason').innerText()).toContain('先裁决上面 1 条意见');
    await stage5Shot(a.page, '02-summary-adjudicate');

    // 展开驳回理由并填写
    await a.page.getByTestId('adjudicate-open-reject-1').click();
    await a.page.getByTestId('adjudicate-reason-1').fill('首版先保持主题切换简单，已接受装饰图风险');
    expect(await enabled(a.page, 'adjudicate-reject-1')).toBe(true);
    await stage5Shot(a.page, '03-reject-reason');

    // 提交驳回 -> 裁决列表清空，批准方案变为可点
    await a.page.getByTestId('adjudicate-reject-1').click();
    await a.page.waitForFunction(() => document.querySelectorAll('[data-testid="discussion-adjudication-list"]').length === 0);
    await a.page.waitForFunction(() => {
      const btn = document.querySelector('[data-testid="approve-discussion-button"]') as HTMLButtonElement | null;
      return !!btn && !btn.disabled;
    });

    // 与首席对话页签
    await a.page.getByTestId('discussion-tab-planner-chat').click();
    await a.page.getByTestId('discussion-planner-chat-panel').waitFor();
    expect(await a.page.getByTestId('planner-chat-modify-hint').innerText()).toContain('想改需求，请用「修改需求」');
    await a.page.getByTestId('planner-chat-input').fill('CSS 变量方案后续容易维护吗？');
    await a.page.getByTestId('planner-chat-send').click();
    await a.page.getByTestId('planner-chat-msg-assistant').waitFor();
    await stage5Shot(a.page, '04-chat-planner');

    // 与复核对话页签：显示“评审后的讨论 · 非独立评审”
    await a.page.getByTestId('discussion-tab-reviewer-chat').click();
    await a.page.getByTestId('discussion-reviewer-chat-panel').waitFor();
    await a.page.getByTestId('reviewer-chat-input').fill('除了配图对比度，主体开关设计有漏掉需求吗？');
    await a.page.getByTestId('reviewer-chat-send').click();
    await a.page.getByTestId('reviewer-chat-msg-assistant').waitFor();
    expect(await a.page.getByTestId('post-review-badge').innerText()).toBe('评审后的讨论 · 非独立评审');
    await stage5Shot(a.page, '05-chat-reviewer');

    // 评审记录（只读）页签
    await a.page.getByTestId('discussion-tab-record').click();
    await a.page.getByTestId('discussion-record-panel').waitFor();
    const recText = await a.page.getByTestId('discussion-record-panel').innerText();
    expect(recText).toContain('深色模式下现有装饰图片对比度未调整');
    expect(recText).toContain('缺少深色模式下实测截图对比');
    await stage5Shot(a.page, '06-review-record');

    // 批准方案 -> 进入施工计划确认页 -> 批准并开工 -> 进入验收页看到「你已知晓并接受的风险」
    await a.page.getByTestId('approve-discussion-button').click();
    await a.page.getByTestId('plan-card').waitFor();
    expect(await a.page.getByTestId('plan-unreviewed-badge').count()).toBe(0);

    await a.page.getByTestId('start-button').click();
    await a.page.getByTestId('result').waitFor({ timeout: 30_000 });
    await a.page.getByTestId('accepted-risks').waitFor();
    await a.page.getByTestId('accepted-risks').scrollIntoViewIfNeeded();
    const riskText = await a.page.getByTestId('accepted-risks').innerText();
    expect(riskText).toContain('深色模式下现有装饰图片对比度未调整');
    expect(riskText).toContain('首版先保持主题切换简单，已接受装饰图风险');
    await stage5Shot(a.page, '09-accepted-risks');
  });

  it('单思考者默认流程（未经独立评审、隐藏与复核对话、按次数统计费用）+ 尝试失败重试说明', async () => {
    const data = mk('s5-single-data');
    const proj = gitProject('s5-single-site', {
      'index.html': '<h1>v0</h1>\n',
      'docs/PROJECT_CONTEXT.md': STAGE5_CONTEXT_MD,
      '.gitignore': '.studio/\n',
    });
    const a = await launch(data);
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await a.page.getByTestId('onboarding-continue').click();
    await a.page.getByTestId('workbench').waitFor();
    await useFakeThinkers(a.app, { failDraftOnce: true, withFindings: false });
    await stubDialog(a.app, proj);
    await a.page.getByTestId('nav-open-project').click();
    await a.page.getByTestId('project').waitFor();

    await a.page.getByTestId('request').fill('单思考者深色切换任务');
    await a.page.getByTestId('create-task').click();
    await a.page.getByTestId('discussion-page').waitFor();
    expect(await a.page.getByTestId('discussion-unreviewed-badge').innerText()).toBe('未经独立评审');
    expect(await a.page.getByTestId('discussion-tab-reviewer-chat').count()).toBe(0);

    await a.page.getByTestId('start-discussion-button').click();
    await a.page.getByTestId('discussion-consent-allow').waitFor();
    await a.page.getByTestId('discussion-consent-allow').click();
    await a.page.getByTestId('discussion-reqs-confirm-card').waitFor();
    await a.page.getByTestId('discussion-confirm-reqs').click();

    // 起草第 1 次失败 -> 停在 attempt_failed
    await a.page.getByTestId('discussion-failure-card').waitFor();
    await stage5Shot(a.page, '08-attempt-failed');

    // 填写补充说明并重试 -> 成功进入单思考者 approval
    await a.page.getByTestId('discussion-failure-note').fill('请只修改首页顶部和全局 CSS 变量');
    await a.page.getByTestId('discussion-failure-retry-with').click();
    await a.page.waitForFunction(() => {
      const btn = document.querySelector('[data-testid="approve-discussion-button"]') as HTMLButtonElement | null;
      return !!btn && !btn.disabled;
    });

    // 验证：无复核对话 tab、展示未经独立评审、费用栏只按次数与时长统计（绝不出现 $）
    expect(await a.page.getByTestId('discussion-tab-reviewer-chat').count()).toBe(0);
    expect(await a.page.getByTestId('discussion-unreviewed-badge').innerText()).toBe('未经独立评审');
    expect(await a.page.getByTestId('budget-cost').innerText()).toBe('仅按次数与时长统计');
    await stage5Shot(a.page, '07-single-unreviewed');

    // 批准进入施工计划页后也持续带有「未经独立评审」标记
    await a.page.getByTestId('approve-discussion-button').click();
    await a.page.getByTestId('plan-card').waitFor();
    expect(await a.page.getByTestId('plan-unreviewed-badge').innerText()).toBe('未经独立评审');
  });
});

describe('阶段 5b：项目简介、Claude API Key 与 AI 角色配置（E2E）', () => {
  it('普通项目无 docs/PROJECT_CONTEXT.md：点开始讨论先填项目简介 → 保存并继续讨论，并在项目设置中查看/修改，绝不写入 docs/', async () => {
    const data = mk('s5b-brief-data');
    const proj = gitProject('s5b-ordinary-site', {
      'index.html': '<h1>普通项目首页</h1>\n',
      '.gitignore': '.studio/\n',
    });
    const a = await launch(data);
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await a.page.getByTestId('onboarding-continue').click();
    await a.page.getByTestId('workbench').waitFor();
    await useFakeThinkers(a.app, { withFindings: false });
    await stubDialog(a.app, proj);
    await a.page.getByTestId('nav-open-project').click();
    await a.page.getByTestId('project').waitFor();

    await a.page.getByTestId('request').fill('给普通项目加一个联系表单');
    await a.page.getByTestId('create-task').click();
    await a.page.getByTestId('discussion-page').waitFor();

    // 未填简介时点击开始讨论 → 弹出项目简介三问表单
    await a.page.getByTestId('start-discussion-button').click();
    await a.page.getByTestId('discussion-brief-card').waitFor();
    await stage5bShot(a.page, '01-project-brief-form');

    // 填写三个问题并提交 → 自动继续进入首次外发确认
    const briefCard = a.page.getByTestId('discussion-brief-card');
    await briefCard.getByLabel(/这个项目是什么/).fill('个人工作室作品集与接单主页');
    await briefCard.getByLabel(/有什么原则不能违反/).fill('不引入重型第三方 UI 框架，保证首屏秒开');
    await briefCard.getByLabel(/做给谁用/).fill('来访客户与独立设计师');
    await briefCard.getByRole('button', { name: /保存简介并开始讨论/ }).click();

    await a.page.getByTestId('discussion-consent-allow').waitFor();
    expect(fs.existsSync(path.join(proj, '.studio', 'project-brief.md'))).toBe(true);
    expect(fs.existsSync(path.join(proj, 'docs'))).toBe(false);

    // 切到项目设置查看已保存的项目简介卡片与 AI 角色卡片
    await a.page.getByTestId('breadcrumb-project').click();
    await a.page.getByTestId('project').waitFor();
    await a.page.getByTestId('tab-project-settings').click();
    await a.page.getByTestId('project-settings-brief').waitFor();
    await a.page.getByTestId('project-settings-roles').waitFor();
    expect(
      await a.page
        .getByTestId('project-settings-brief')
        .getByLabel(/这个项目是什么/)
        .inputValue(),
    ).toBe('个人工作室作品集与接单主页');
    await stage5bShot(a.page, '02-project-settings-brief');
  });

  it('统一 AI 通道池：接入 Anthropic + DeepSeek → 自由分配首席/复核/执行 → 双思考者讨论闭环 → 删除通道自动回退未设置', async () => {
    const VALID_ANT_KEY = 'sk-ant-fake-demo-4321';
    const INVALID_ANT_KEY = 'sk-ant-invalid-fake-0000';
    const VALID_DS_KEY = 'sk-ds-fake-demo-8765';
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c as Buffer));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
          max_tokens?: number;
          tools?: { name?: string; function?: { name?: string } }[];
          messages?: { role?: string; content?: string }[];
        };
        const url = req.url ?? '';
        // OpenAI 兼容（DeepSeek）分支
        if (url.includes('/chat/completions')) {
          const auth = String(req.headers['authorization'] ?? '');
          if (!auth.includes(VALID_DS_KEY)) {
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'invalid api key' } }));
            return;
          }
          const userMsg = (body.messages ?? []).filter((m) => m.role === 'user').pop()?.content ?? '';
          const ping = body.tools?.some((tool) => tool.function?.name === 'ping_workspace');
          let content = 'OK';
          if ((body.max_tokens ?? 0) > 64 && userMsg.includes('"requirement_checks"')) {
            content = JSON.stringify({
              requirement_checks: [
                { id: 'R1', covered: true, note: '已覆盖切换开关' },
                { id: 'R2', covered: true, note: '已覆盖偏好持久化' },
              ],
              findings: [
                {
                  problem: '装饰图片在暗色主题下缺少适配说明',
                  severity: '阻断',
                  basis: 'docs/ref.md#视觉规范',
                  impact: '暗色模式下视觉对比可能偏暗',
                  suggestion: '在验收记录标注或在后续迭代优化',
                  resolution: '',
                },
              ],
              missing_evidence: [],
            });
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'chatcmpl_e2e_ok',
              model: 'deepseek-chat',
              choices: ping
                ? [{
                    message: {
                      role: 'assistant',
                      content: null,
                      tool_calls: [{ id: 'tc_ping', type: 'function', function: { name: 'ping_workspace', arguments: '{"note":"ok"}' } }],
                    },
                    finish_reason: 'tool_calls',
                  }]
                : [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
              usage: (body.max_tokens ?? 0) > 64 ? { prompt_tokens: 310, completion_tokens: 95 } : { prompt_tokens: 6, completion_tokens: 2 },
            }),
          );
          return;
        }

        // Anthropic Messages 分支
        const keyHeader = String(req.headers['x-api-key'] ?? '');
        if (!keyHeader || keyHeader === INVALID_ANT_KEY || keyHeader.includes('invalid')) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: `invalid api key ${keyHeader}` } }));
          return;
        }
        const userText = body.messages?.[0]?.content ?? '';
        const ping = body.tools?.some((tool) => tool.name === 'ping_workspace');
        let out: unknown = 'ok';
        if ((body.max_tokens ?? 0) > 64) {
          if (userText.includes('"resolutions"')) {
            out = {
              plan: '## 方案（Anthropic 首席修订版）\n使用 CSS 变量实现主题切换，保留现有装饰图片并在验收记录标注已知风险。',
              resolutions: [{ index: 1, result: '交用户裁决', reason: '装饰图片暗色调节首版交由用户确认' }],
              item_marks: [
                { id: 'R1', mark: '保留' },
                { id: 'R2', mark: '保留' },
              ],
              additions: [],
            };
          } else if (userText.includes('"coverage"')) {
            out = {
              plan: '## 方案（Anthropic 首席起草）\n用 CSS 变量切换主题并通过本地偏好持久保存。',
              coverage: [
                { id: 'R1', how: '顶部增加主题开关' },
                { id: 'R2', how: '写入本地存储恢复' },
              ],
            };
          } else {
            out = { items: [{ text: '增加浅色与深色切换开关' }, { text: '记住用户的外观偏好' }] };
          }
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'msg_e2e_ok',
            type: 'message',
            role: 'assistant',
            model: 'claude-opus-5-5',
            stop_reason: ping ? 'tool_use' : 'end_turn',
            content: ping
              ? [{ type: 'tool_use', id: 'tu_ping', name: 'ping_workspace', input: { note: 'ok' } }]
              : typeof out === 'string'
                ? [{ type: 'text', text: out }]
                : [{ type: 'thinking', thinking: 'reasoning' }, { type: 'text', text: JSON.stringify(out) }],
            usage: (body.max_tokens ?? 0) > 64 ? { input_tokens: 420, output_tokens: 135 } : { input_tokens: 8, output_tokens: 2 },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    servers.push(srv);
    const baseLocalUrl = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;

    const data = mk('s5b-roles-data');
    const proj = gitProject('s5b-unify-dual-site', {
      'index.html': '<h1>v0</h1>\n',
      'docs/PROJECT_CONTEXT.md': STAGE5_CONTEXT_MD,
      'docs/ref.md': STAGE5_REF_MD,
      '.gitignore': '.studio/\n',
    });

    const a = await launch(data);
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await a.page.getByTestId('onboarding-continue').click();
    await a.page.getByTestId('workbench').waitFor();

    // 将 Anthropic 与 DeepSeek 请求转发至本地假 HTTP 服务
    await a.app.evaluate((_el, targetBase) => {
      const origFetch = globalThis.fetch.bind(globalThis);
      globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.startsWith('https://api.anthropic.com')) {
          return origFetch(`${targetBase}/v1/messages`, init);
        }
        if (url.startsWith('https://api.deepseek.com')) {
          return origFetch(`${targetBase}${url.slice('https://api.deepseek.com'.length)}`, init);
        }
        return origFetch(input, init);
      }) as typeof fetch;
    }, baseLocalUrl);

    // 1. 打开全局设置：确认已彻底移除旧独立 Claude Key 与 Claude 模型框，呈现统一通道池
    await a.page.getByTestId('nav-settings').click();
    await a.page.getByTestId('settings-default-roles').waitFor();
    await a.page.getByTestId('settings-channel-pool').waitFor();
    expect(await a.page.locator('[data-testid="claude-key-input"]').count()).toBe(0);
    expect(await a.page.locator('[data-testid="global-claude-model"]').count()).toBe(0);
    expect(await a.page.locator('[data-testid="nav-chatgpt-web"]').count()).toBe(0);

    // 2. 通过统一 API 通道表单测试无效 Anthropic Key -> 报错且不泄露明文
    await a.page.getByTestId('provider-preset-select').selectOption('anthropic');
    await a.page.getByTestId('provider-secret-input').fill(INVALID_ANT_KEY);
    await a.page.getByTestId('provider-save-test').click();
    await a.page.getByTestId('provider-form-error').waitFor();
    const errText = await a.page.getByTestId('provider-form-error').innerText();
    expect(errText).toContain('Key 无效');
    expect(errText).not.toContain(INVALID_ANT_KEY);

    // 3. 接入 Anthropic 与 DeepSeek 两条通道，验证磁盘无明文密钥
    await a.page.getByTestId('provider-secret-input').fill(VALID_ANT_KEY);
    await a.page.getByTestId('provider-save-test').click();
    await a.page.waitForFunction(() => document.querySelector('[data-testid="provider-profiles-list"]')?.textContent?.includes('4321'));

    await a.page.getByTestId('provider-preset-select').selectOption('deepseek');
    await a.page.getByTestId('provider-secret-input').fill(VALID_DS_KEY);
    await a.page.getByTestId('provider-save-test').click();
    await a.page.waitForFunction(() => document.querySelector('[data-testid="provider-profiles-list"]')?.textContent?.includes('8765'));

    const walkDisk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walkDisk(path.join(dir, e.name)) : [path.join(dir, e.name)],
      );
    for (const f of walkDisk(path.join(data, 'records'))) {
      const content = fs.readFileSync(f, 'utf8');
      expect(content, f).not.toContain('fake-demo-4321');
      expect(content, f).not.toContain('fake-demo-8765');
    }

    // 取得两条通道 ID
    const channelIds = await a.page.evaluate(() => {
      const opts = Array.from(document.querySelectorAll('[data-testid="global-role-chief"] option')) as HTMLOptionElement[];
      return {
        anthropic: opts.find((o) => o.textContent?.includes('Anthropic'))?.value ?? '',
        deepseek: opts.find((o) => o.textContent?.includes('DeepSeek'))?.value ?? '',
      };
    });
    expect(channelIds.anthropic).toMatch(/^api:anthropic_/);
    expect(channelIds.deepseek).toMatch(/^api:deepseek_/);

    // 4. 首席和复核都选同一通道 → 出现「未经独立评审」提示
    await a.page.getByTestId('global-role-chief').selectOption(channelIds.anthropic);
    await a.page.getByTestId('global-role-reviewer').selectOption(channelIds.anthropic);
    await a.page.getByTestId('global-same-ai-notice').waitFor();
    expect(await a.page.getByTestId('global-same-ai-notice').innerText()).toContain('未经独立评审');

    // 5. 自由分配不同 AI：首席=Anthropic、复核=DeepSeek、执行=DeepSeek 并保存
    await a.page.getByTestId('global-role-chief').selectOption(channelIds.anthropic);
    await a.page.getByTestId('global-role-reviewer').selectOption(channelIds.deepseek);
    await a.page.getByTestId('global-role-executor').selectOption(channelIds.deepseek);
    await a.page.waitForFunction(() => {
      const btn = document.querySelector('[data-testid="global-roles-save"]') as HTMLButtonElement | null;
      return !!btn && !btn.disabled;
    });
    await a.page.getByTestId('global-roles-save').click();
    await a.page.getByTestId('global-roles-notice').waitFor();

    // 6. 打开项目、验证 SOP 蓝图可选、创建任务并走双思考者讨论（Anthropic 首席 + DeepSeek 复核）
    await stubDialog(a.app, proj);
    await a.page.getByTestId('nav-open-project').click();
    await a.page.getByTestId('project').waitFor();
    await a.page.getByTestId('select-sop-blueprint').selectOption('sop-desktop-offline');
    expect(await a.page.getByTestId('request').inputValue()).toContain('极简桌面离线工具 SOP');

    await a.page.getByTestId('request').fill('网站增加主题外观切换并记住偏好');
    await a.page.getByTestId('create-task').click();
    await a.page.getByTestId('discussion-page').waitFor();
    const rolesText = await a.page.getByTestId('discussion-roles').innerText();
    expect(rolesText).toContain('Anthropic');
    expect(rolesText).toContain('DeepSeek');

    await a.page.getByTestId('start-discussion-button').click();
    await a.page.getByTestId('discussion-consent-allow').waitFor();
    expect(await a.page.getByTestId('discussion-consent-card').innerText()).toContain('Anthropic');
    await a.page.getByTestId('discussion-consent-allow').click();

    await a.page.getByTestId('discussion-reqs-confirm-card').waitFor();
    await a.page.getByTestId('discussion-confirm-reqs').click();

    // 复核 DeepSeek 首次外发确认
    await a.page.getByTestId('discussion-consent-allow').waitFor();
    expect(await a.page.getByTestId('discussion-consent-card').innerText()).toContain('DeepSeek');
    await a.page.getByTestId('discussion-consent-allow').click();

    // 停在裁决意见阶段：双思考者标签页（含与复核对话）与 token 用量全部可见
    await a.page.getByTestId('discussion-adjudication-list').waitFor();
    expect(await a.page.getByTestId('discussion-tab-reviewer-chat').count()).toBe(1);
    expect(await a.page.getByTestId('budget-tokens').innerText()).toContain('输入');
    expect(await a.page.getByTestId('budget-cost').innerText()).toContain('不估算金额');
    await stage5bShot(a.page, '07-discussion-dual-unified');

    // 7. 删除 Anthropic 通道 → 首席自动回退「未设置」，新建任务的讨论页给出提示
    await a.page.getByTestId('nav-settings').click();
    const antProfileId = channelIds.anthropic.slice(4);
    await a.page.getByTestId(`provider-delete-${antProfileId}`).click();
    await a.page.waitForFunction(() => (document.querySelector('[data-testid="global-role-chief"]') as HTMLSelectElement | null)?.value === 'unset');

    await a.page.getByTestId('nav-workbench').click();
    await a.page.getByTestId('workbench').waitFor();
    await a.page.getByRole('button', { name: 's5b-unify-dual-site' }).first().click();
    await a.page.getByTestId('project').waitFor();
    await a.page.getByTestId('request').fill('新增第二项需求检验删通道后回退未设置');
    await a.page.getByTestId('create-task').click();
    await a.page.getByTestId('discussion-page').waitFor({ timeout: 10_000 });
    await a.page.getByTestId('discussion-role-problem').waitFor({ timeout: 10_000 });
    expect(await a.page.getByTestId('discussion-role-problem').innerText()).toContain('未设置');
  });
});

describe('阶段 6 · 保存过程、冲突页、保存记录与撤销闭环（UI v2.1 #10-#12）', () => {
  it('实时 4 步保存进度（#10-save-result）→ 已保存 / 检查期间项目有变化 / 写入出错已安全恢复并重试成功', async () => {
    const proj = gitProject('stage6-progress-site', {
      'package.json': JSON.stringify({
        name: 's6-e2e-progress',
        scripts: { build: 'node -e "process.exit(0)"', test: vitestScript() },
      }),
      // 3 条真实测试；其中一条约 1.2 秒，保证「合并后检查运行中」的真实状态可被观察到
      'tests/progress.test.ts': [
        "import { describe, it, expect } from 'vitest';",
        "describe('progress', () => {",
        "  it('第一条真实用例', () => { expect(1 + 1).toBe(2); });",
        "  it('第二条真实用例（较慢，用于观察进行中状态）', async () => { await new Promise((r) => setTimeout(r, 1200)); expect(true).toBe(true); });",
        "  it('第三条真实用例', () => { expect('ok').toBe('ok'); });",
        "});",
      ].join('\n'),
      'index.html': '<h1>v0</h1>\n',
      'other.txt': 'v0\n',
    });
    const data = mk('data-s6-p');
    const a = await launch(data);
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await enableFakeChecks(a.app);
    await useFakeExecutorQueue(a.app, [
      [{ do: 'write', path: 'index.html', content: '<h1>v1</h1>\n' }, { do: 'exit', code: 0 }],
      [{ do: 'write', path: 'index.html', content: '<h1>v2</h1>\n' }, { do: 'exit', code: 0 }],
    ]);
    await stubDialog(a.app, proj);
    await a.page.getByRole('button', { name: '打开项目文件夹' }).click();
    await a.page.getByTestId('project').waitFor();

    // 任务 1：观察真实第 3 步（trial_checks）运行中进度，随后进入 saved
    await newTask(a.page, '更新首页标题并运行检查');
    await a.page.getByTestId('start-button').click();
    await inState(a.page, 'reviewing');
    await a.page.getByTestId('preview-button').click();
    await a.page.getByTestId('preview-done').waitFor();
    await a.page.getByTestId('confirm-overall').click();
    await a.page.waitForFunction(() => !(document.querySelector('[data-testid="save-button"]') as HTMLButtonElement | null)?.disabled);
    await a.page.getByTestId('save-button').click();
    await a.page.locator('[data-testid="save-step-trial_checks"][data-status="running"]').waitFor({ timeout: 15_000 });
    await stage6Shot(a.page, '01-save-progress');

    await a.page.locator('[data-testid="save-result-panel"][data-outcome="saved"]').waitFor({ timeout: 20_000 });
    expect(await a.page.getByTestId('save-result-panel').innerText()).toContain('已保存。可以在保存记录里撤销');
    await stage6Shot(a.page, '02-save-result-saved');

    // 任务 2：先触发 project_changed（试检查期间主项目另行提交），再触发 failed_restored（临时写入 refs/heads/main.lock），清理锁后重试成功
    await a.page.getByTestId('save-outcome-btn-done').click();
    await a.page.getByTestId('project').waitFor();
    await newTask(a.page, '再次更新首页标题');
    await a.page.getByTestId('start-button').click();
    await inState(a.page, 'reviewing');
    await a.page.getByTestId('preview-button').click();
    await a.page.getByTestId('preview-done').waitFor();
    await a.page.getByTestId('confirm-overall').click();
    await a.page.waitForFunction(() => !(document.querySelector('[data-testid="save-button"]') as HTMLButtonElement | null)?.disabled);

    await a.page.getByTestId('save-button').click();
    await a.page.locator('[data-testid="save-step-trial_checks"][data-status="running"]').waitFor({ timeout: 15_000 });
    fs.writeFileSync(path.join(proj, 'other.txt'), 'v1-during-check\n');
    git(proj, 'commit', '-q', '-am', 'concurrent commit');
    await a.page.locator('[data-testid="save-result-panel"][data-outcome="project_changed"]').waitFor({ timeout: 20_000 });
    expect(await a.page.getByTestId('save-result-panel').innerText()).toContain('检查期间项目又有新的改动，没有保存');
    await stage6Shot(a.page, '04-save-result-project-changed');

    // 点「重新保存」，在试检查运行到最后一步前短暂锁定 .git/index.lock → 真实触发 git merge --ff-only 写索引前失败并安全核验恢复（failed_restored）
    const lockFile = path.join(proj, '.git', 'index.lock');
    await a.page.getByTestId('save-outcome-btn-retry_save').click();
    await a.page.locator('[data-testid="save-step-trial_checks"][data-status="running"]').waitFor({ timeout: 15_000 });
    fs.writeFileSync(lockFile, 'e2e-lock');
    try {
      await a.page.locator('[data-testid="save-result-panel"][data-outcome="failed_restored"]').waitFor({ timeout: 20_000 });
    } finally {
      if (fs.existsSync(lockFile)) fs.unlinkSync(lockFile);
    }
    expect(await a.page.getByTestId('save-result-panel').innerText()).toContain('写入时出错，已把项目恢复并核对过与保存前一致');
    await stage6Shot(a.page, '05-save-result-failed-restored');

    await a.page.getByTestId('save-outcome-btn-retry_save').click();
    await a.page.locator('[data-testid="save-result-panel"][data-outcome="saved"]').waitFor({ timeout: 20_000 });
  });

  it('合并后检查失败（checks_failed）→ 试检查依据（#08-evidence）→ 点「退回修改」进入 #09-rework', async () => {
    const checkScript = [
      "const fs = require('node:fs');",
      "const a = fs.readFileSync('a.txt', 'utf8').trim();",
      "const b = fs.readFileSync('b.txt', 'utf8').trim();",
      "if (a === 'task' && b === 'main-new') { console.log('x FAIL incompatible_change'); process.exit(1); }",
      "console.log('Tests  2 passed');",
    ].join('\n');
    const proj = gitProject('stage6-checks-failed-site', {
      'package.json': JSON.stringify({
        name: 's6-cf',
        scripts: { build: 'node -e "process.exit(0)"', test: 'node check.cjs' },
      }),
      'check.cjs': checkScript,
      'a.txt': 'init\n',
      'b.txt': 'init\n',
    });
    const data = mk('data-s6-cf');
    const a = await launch(data);
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await enableFakeChecks(a.app);
    await useFakeExecutor(a.app, [{ do: 'write', path: 'a.txt', content: 'task\n' }, { do: 'exit', code: 0 }]);
    await stubDialog(a.app, proj);
    await a.page.getByRole('button', { name: '打开项目文件夹' }).click();
    await a.page.getByTestId('project').waitFor();

    await newTask(a.page, '更新模块 A');
    await a.page.getByTestId('start-button').click();
    await inState(a.page, 'reviewing');
    await confirmStep1(a.page);
    await a.page.getByTestId('confirm-overall').click();
    await a.page.waitForFunction(() => !(document.querySelector('[data-testid="save-button"]') as HTMLButtonElement | null)?.disabled);

    fs.writeFileSync(path.join(proj, 'b.txt'), 'main-new\n');
    git(proj, 'commit', '-q', '-am', 'main update b');

    await a.page.getByTestId('save-button').click();
    await a.page.locator('[data-testid="save-result-panel"][data-outcome="checks_failed"]').waitFor({ timeout: 20_000 });
    expect(await a.page.getByTestId('save-result-panel').innerText()).toContain('没有保存，你的项目没有变化');
    await stage6Shot(a.page, '03-save-result-checks-failed');

    // 打开试检查依据页再返回
    await a.page.getByTestId('save-outcome-btn-open_proof-test').click();
    await a.page.getByTestId('proof-page').waitFor();
    await a.page.getByTestId('proof-back-button').click();
    await a.page.locator('[data-testid="save-result-panel"][data-outcome="checks_failed"]').waitFor();

    // 主按钮「退回修改」进入 #09-rework
    await a.page.getByTestId('save-outcome-btn-rework').click();
    await a.page.getByTestId('rework-page').waitFor();
  });

  it('恢复未确认（manualReview）与项目锁定（project_locked）→ 任务 B 点「去处理」跳往异常任务 A', async () => {
    const proj = gitProject('stage6-locked-site', { 'index.html': '<h1>old</h1>\n', 'styles.css': 'body{}\n' });
    const data = mk('data-s6-lock');
    const a = await toReview(proj, WRITE, data);
    const taskA = taskFiles(proj)[0]!;
    await a.app.close();

    await editTask(proj, taskA.id, (t) => {
      t.manualReview = {
        reason: '写入中途出错，无法确认项目是否完好。',
        at: '2026-11-11T00:00:00Z',
        files: ['index.html', 'styles.css'],
      };
    });

    const b = await launch(data);
    await b.page.getByRole('button', { name: '暂不同意，先看看' }).click().catch(() => undefined);
    await useFakeExecutor(b.app, [{ do: 'write', path: 'other.txt', content: 'ok\n' }, { do: 'exit', code: 0 }]);
    await stubDialog(b.app, proj);
    await b.page.getByRole('button', { name: '打开项目文件夹' }).click();
    await b.page.getByTestId('task-list').waitFor();

    // 1. 先打开异常任务 A：查看 #10-save-result manualReview + 受影响文件 + 锁定说明 + 只读面板
    await b.page.getByTestId('task-list').getByRole('button').first().click();
    await b.page.getByTestId('readonly-panel').waitFor();
    await b.page.locator('[data-testid="save-result-panel"][data-outcome="manual_review"]').waitFor();
    expect(await b.page.getByTestId('save-result-panel').innerText()).toContain('index.html');
    expect(await b.page.getByTestId('save-result-panel').innerText()).toContain('styles.css');
    expect(await b.page.getByTestId('save-result-panel').innerText()).toContain('这个项目的所有任务都不能保存或撤销');
    await stage6Shot(b.page, '06-save-result-manual-review');

    // 2. 创建任务 B 并准备验收 → 显示 project_locked 与「去处理」按钮 → 点击「去处理」直接跳转到任务 A
    await b.page.getByTestId('breadcrumb-project').click();
    await b.page.getByTestId('project').waitFor();
    await newTask(b.page, '正常任务乙');
    await b.page.getByTestId('start-button').click();
    await inState(b.page, 'reviewing');
    await confirmStep1(b.page);
    await b.page.getByTestId('confirm-overall').click();
    await b.page.locator('[data-testid="save-result-panel"][data-outcome="project_locked"]').waitFor();
    expect(await b.page.getByTestId('save-result-panel').innerText()).toContain('的保存出了问题还没处理，这个项目暂时不能保存');
    await stage6Shot(b.page, '07-save-result-project-locked');

    await b.page.getByTestId('save-outcome-btn-open_blocking_task').click();
    await b.page.getByTestId('readonly-panel').waitFor();
    expect(await b.page.getByTestId('task-title').innerText()).toBe(taskA.request);
  });

  it('保存冲突专页（#11-save-conflict）→ 展开两边片段对比 → 点「让 AI 在最新项目上重做这部分」→ 第 2 轮保存成功', async () => {
    const proj = gitProject('stage6-conflict-redo-site', {
      'package.json': JSON.stringify({ name: 's6-conf', scripts: { build: 'node -e "process.exit(0)"' } }),
      'shared.txt': 'line1\nline2\n',
      'extra.txt': 'init\n',
    });
    const data = mk('data-s6-conf');
    const a = await launch(data);
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await enableFakeChecks(a.app);
    await useFakeExecutorQueue(a.app, [
      [{ do: 'write', path: 'shared.txt', content: 'from-task-A\nline2\n' }, { do: 'exit', code: 0 }],
      [
        { do: 'write', path: 'shared.txt', content: 'from-task-B\nline2\n' },
        { do: 'write', path: 'extra.txt', content: 'from-task-B-extra\n' },
        { do: 'exit', code: 0 },
      ],
      [{ do: 'write', path: 'shared.txt', content: 'from-task-A + from-task-B\nline2\n' }, { do: 'exit', code: 0 }],
    ]);
    await stubDialog(a.app, proj);
    await a.page.getByRole('button', { name: '打开项目文件夹' }).click();
    await a.page.getByTestId('project').waitFor();

    // 在同一基线上先后创建并跑完任务 1、任务 2
    await newTask(a.page, '任务一：更新顶部文本');
    await a.page.getByTestId('start-button').click();
    await inState(a.page, 'reviewing');

    await a.page.getByTestId('breadcrumb-project').click();
    await a.page.getByTestId('project').waitFor();
    await newTask(a.page, '任务二：重写标题栏');
    await a.page.getByTestId('start-button').click();
    await inState(a.page, 'reviewing');

    // 先保存任务 1
    await a.page.getByTestId('breadcrumb-project').click();
    await a.page.getByTestId('project').waitFor();
    await a.page.getByRole('button', { name: '任务一：更新顶部文本' }).click();
    await inState(a.page, 'reviewing');
    await confirmStep1(a.page);
    await a.page.getByTestId('confirm-overall').click();
    await a.page.waitForFunction(() => !(document.querySelector('[data-testid="save-button"]') as HTMLButtonElement | null)?.disabled);
    await a.page.getByTestId('save-button').click();
    await inState(a.page, 'saved');

    // 再保存任务 2 → 触发冲突 → 展示 #11-save-conflict
    await a.page.getByTestId('save-outcome-btn-done').click();
    await a.page.getByTestId('project').waitFor();
    await a.page.getByRole('button', { name: '任务二：重写标题栏' }).click();
    await inState(a.page, 'reviewing');
    await confirmStep1(a.page);
    await a.page.getByTestId('confirm-overall').click();
    await a.page.waitForFunction(() => !(document.querySelector('[data-testid="save-button"]') as HTMLButtonElement | null)?.disabled);
    await a.page.getByTestId('save-button').click();

    await a.page.getByTestId('save-conflict-page').waitFor({ timeout: 20_000 });
    expect(await a.page.getByTestId('conflict-files').innerText()).toContain('shared.txt');
    expect(await a.page.getByTestId('conflict-other').innerText()).toContain('任务一：更新顶部文本');
    await a.page.getByTestId('conflict-diff-toggle').click();
    await a.page.getByTestId('conflict-diff-body').waitFor();
    expect(await a.page.getByTestId('conflict-diff-left').innerText()).toContain('from-task-A');
    expect(await a.page.getByTestId('conflict-diff-right').innerText()).toContain('from-task-B');
    await stage6Shot(a.page, '08-save-conflict');

    // 点「让 AI 在最新项目上重做这部分」→ 进入第 2 轮 → 确认 → 保存成功
    await a.page.getByTestId('conflict-redo-button').click();
    await a.page.waitForFunction(
      () =>
        document.querySelector('[data-testid="result"][data-state="reviewing"]')?.getAttribute('data-state') === 'reviewing' &&
        document.querySelector('[data-testid="round-badge"]')?.textContent?.includes('第 2 轮'),
      undefined,
      { timeout: 30_000 },
    );
    await confirmStep1(a.page);
    await a.page.getByTestId('confirm-overall').click();
    await a.page.waitForFunction(() => !(document.querySelector('[data-testid="save-button"]') as HTMLButtonElement | null)?.disabled);
    await a.page.getByTestId('save-button').click();
    await inState(a.page, 'saved');
    expect(fs.readFileSync(path.join(proj, 'shared.txt'), 'utf8')).toBe('from-task-A + from-task-B\nline2\n');
    expect(fs.readFileSync(path.join(proj, 'extra.txt'), 'utf8')).toBe('from-task-B-extra\n');
  });

  it('保存记录与撤销（#12-history）：倒序检查状态、项目外改动、仅最新可撤销、确认弹层、撤销后显示「撤销了…」与「已撤销」', async () => {
    const proj = gitProject('stage6-history-site', {
      'package.json': JSON.stringify({ name: 's6-hist', scripts: { build: 'node -e "process.exit(0)"' } }),
      'a.txt': 'v0\n',
      'b.txt': 'v0\n',
    });
    const data = mk('data-s6-h');
    const a = await launch(data);
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await enableFakeChecks(a.app);
    await useFakeExecutorQueue(a.app, [
      [{ do: 'write', path: 'a.txt', content: 'v1\n' }, { do: 'exit', code: 0 }],
      [
        { do: 'write', path: 'b.txt', content: 'v2\n' },
        { do: 'write', path: 'package.json', content: JSON.stringify({ name: 's6-hist', scripts: {} }) },
        { do: 'exit', code: 0 },
      ],
    ]);
    await stubDialog(a.app, proj);
    await a.page.getByRole('button', { name: '打开项目文件夹' }).click();
    await a.page.getByTestId('project').waitFor();

    // 1. 第一次保存：检查通过
    await newTask(a.page, '完善首页结构');
    await a.page.getByTestId('start-button').click();
    await inState(a.page, 'reviewing');
    await confirmStep1(a.page);
    await a.page.getByTestId('confirm-overall').click();
    await a.page.waitForFunction(() => !(document.querySelector('[data-testid="save-button"]') as HTMLButtonElement | null)?.disabled);
    await a.page.getByTestId('save-button').click();
    await inState(a.page, 'saved');
    await a.page.getByTestId('save-outcome-btn-done').click();
    await a.page.getByTestId('project').waitFor();

    // 2. 插入一条项目外直接 Git 提交
    fs.writeFileSync(path.join(proj, 'notes.txt'), 'outside edit\n');
    git(proj, 'add', 'notes.txt');
    git(proj, 'commit', '-q', '-m', 'manual edit outside studio');

    // 3. 第二次保存（移除了脚本 → 未检查 + 用户确认时间）
    await newTask(a.page, '清理测试配置并补文案');
    await a.page.getByTestId('start-button').click();
    await inState(a.page, 'reviewing');
    await confirmStep1(a.page);
    await a.page.getByTestId('confirm-overall').click();
    await a.page.waitForFunction(() => !(document.querySelector('[data-testid="save-button"]') as HTMLButtonElement | null)?.disabled);
    await a.page.getByTestId('save-button').click();
    await a.page.getByTestId('unchecked-confirm-panel').waitFor();
    await a.page.getByTestId('unchecked-confirm-save-button').click();
    await inState(a.page, 'saved');

    // 4. 点保存结果的「查看保存记录」进入 #12-history
    await a.page.getByTestId('save-outcome-btn-view_history').click();
    await a.page.getByTestId('project-history').waitFor();
    await a.page.getByTestId('history-entry-external').waitFor();

    const saveRows = a.page.getByTestId('history-entry-save');
    expect(await saveRows.count()).toBe(2);
    expect(await saveRows.nth(0).innerText()).toContain('清理测试配置并补文案');
    expect(await saveRows.nth(0).innerText()).toContain('未检查（没有检查脚本）');
    expect(await a.page.getByTestId('history-entry-external').innerText()).toContain('项目外的改动');
    expect(await saveRows.nth(1).innerText()).toContain('完善首页结构');
    expect(await saveRows.nth(1).innerText()).toContain('检查通过');
    expect(await a.page.getByTestId('history-undo-button').count()).toBe(1);
    await stage6Shot(a.page, '09-history');

    // 5. 点「撤销…」显示完整确认说明，再点「确认撤销」
    await a.page.getByTestId('history-undo-button').click();
    await a.page.getByTestId('history-undo-confirm').waitFor();
    const confirmText = await a.page.getByTestId('history-undo-confirm').innerText();
    expect(confirmText).toContain('清理测试配置并补文案');
    expect(confirmText).toContain('上一次保存之前');
    expect(confirmText).toContain('新增一次提交');
    await stage6Shot(a.page, '10-history-undo-confirm');

    await a.page.getByTestId('history-confirm-undo-yes').click();
    await a.page.getByTestId('history-entry-undo').waitFor();
    expect(await a.page.getByTestId('history-entry-undo').innerText()).toContain('撤销了 清理测试配置并补文案');
    expect(await saveRows.nth(0).getAttribute('data-undone')).toBe('true');
    expect(await saveRows.nth(0).getByTestId('history-undone-badge').innerText()).toBe('已撤销');
    expect(await a.page.getByTestId('history-undo-blocked').innerText()).toContain('挡住');
    expect(fs.readFileSync(path.join(proj, 'b.txt'), 'utf8')).toBe('v0\n');
    await stage6Shot(a.page, '11-history-after-undo');
  });
});

describe('阶段 7：外部执行交接与各轮代码保留（E2E）', () => {
  it('导出确认 → 外部执行等待页与工作台不计入待决定 → 导入不符只读 → 导入绑定含工作树实际差异并保存 → 退回修改双选择', async () => {
    const proj = gitProject('stage7-handoff-site', {
      'package.json': JSON.stringify({ name: 's7-handoff', scripts: { test: vitestScript() } }),
      'index.html': '<h1>首页 v0</h1>\n<footer>old</footer>\n',
      'tests/handoff.test.ts': "import { it, expect } from 'vitest';\nit('外部导入后检查真实通过', () => { expect(1).toBe(1); });\n",
    });
    const reportDir = mk('s7-reports');
    const data = mk('data-s7-handoff');
    const a = await launch(data);
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await enableFakeChecks(a.app);
    await stubDialog(a.app, proj);
    await a.page.getByRole('button', { name: '打开项目文件夹' }).click();
    await a.page.getByTestId('project').waitFor();

    // 1. 创建任务 → 跳过讨论进入施工计划确认页 → 点「交给外部工具执行」弹出确认说明
    await newTask(a.page, '请用外部工具更新页脚');
    await a.page.getByTestId('external-handoff-button').click();
    await a.page.getByTestId('external-confirm-panel').waitFor();
    const dialogText = await a.page.getByTestId('external-confirm-panel').innerText();
    expect(dialogText).toContain('导出的只是任务说明');
    expect(dialogText).toContain('只在导出后给出的任务副本文件夹里工作');
    expect(dialogText).toContain('导入不等于通过');
    await stage7Shot(a.page, '01-external-confirm-dialog');

    // 2. 确认导出 → 进入外部执行等待页，显示副本路径、task.md 路径及按钮
    await a.page.getByTestId('external-confirm-export').click();
    await a.page.getByTestId('external-waiting-page').waitFor({ timeout: 20_000 });
    const wtPath = (await a.page.getByTestId('handoff-worktree-path').innerText()).trim();
    const taskFileRel = (await a.page.getByTestId('handoff-taskfile-path').innerText()).trim();
    expect(taskFileRel).toMatch(/\.studio\/handoff\/.+\/task\.md$/);
    expect(fs.existsSync(path.join(proj, taskFileRel))).toBe(true);
    await stage7Shot(a.page, '02-external-waiting');

    // 3. 切回待我处理工作台：显示在正在运行分组且标为「外部执行中」，不计入「需要你决定」与项目待处理角标（CI 无 Codex 时可能有 health 环境提示，故精确断言 task 条目与 projects 计数）
    await a.page.getByTestId('nav-workbench').click();
    await a.page.getByTestId('workbench').waitFor();
    expect(await a.page.getByTestId('wb-needs-decision').innerText()).not.toContain('请用外部工具更新页脚');
    expect(await a.page.getByTestId('wb-running').innerText()).toContain('外部执行中');
    expect(await a.page.getByTestId('wb-running').innerText()).toContain('请用外部工具更新页脚');
    const wbS7 = await a.page.evaluate(() =>
      (window as unknown as {
        studio: {
          getWorkbench: () => Promise<{
            needsDecision: Array<{ kind: 'task' | 'health' }>;
            counts: { running: number };
            projects: Array<{ id: string; needsAttentionCount: number }>;
          }>;
        };
      }).studio.getWorkbench(),
    );
    expect(wbS7.needsDecision.filter((item) => item.kind === 'task')).toHaveLength(0);
    expect(wbS7.counts.running).toBe(1);
    expect(wbS7.projects[0]!.needsAttentionCount).toBe(0);
    expect(await a.page.getByTestId(`project-badge-${wbS7.projects[0]!.id}`).count()).toBe(0);
    await stage7Shot(a.page, '03-workbench-external-badge');

    // 从工作台「正在运行」分组进入任务，校验导入「不符（mismatch）」只读限制
    await a.page.getByTestId('wb-running').locator('[data-testid^="wb-act-"]').first().click();
    await a.page.getByTestId('external-waiting-page').waitFor();

    const realRepo = fs.realpathSync(proj);
    const realWt = fs.realpathSync(wtPath);
    const tRec = taskFiles(proj)[0]!;
    const branch = tRec.worktree!.branch as string;
    const baseSha = tRec.worktree!.baseSha as string;

    const badReport = path.join(reportDir, 'bad-mismatch.txt');
    fs.writeFileSync(
      badReport,
      [
        `任务编号：${tRec.id}`,
        `仓库：${realRepo}`,
        '分支：wrong-external-branch',
        `工作树路径：${realWt}`,
        `开始 HEAD：${baseSha}`,
        `结束 HEAD：${baseSha}`,
        '声称已完成修改。',
      ].join('\n'),
    );
    await stubDialog(a.app, badReport);
    await a.page.getByTestId('handoff-import-button').click();
    await a.page.getByTestId('handoff-import-mismatch').waitFor({ timeout: 20_000 });
    expect(await a.page.getByTestId('handoff-mismatch-list').innerText()).toContain('wrong-external-branch');
    expect(await a.page.getByTestId('handoff-import-button').innerText()).toContain('重新导入报告');
    await stage7Shot(a.page, '04-import-mismatch-readonly');

    // 4. 在外部副本中写入实际修改（故意未提交，且报告声称已提交）→ 导入已绑定报告 → 显示工作树实际差异与「外部工具的报告，仅供参考」
    fs.writeFileSync(path.join(wtPath, 'index.html'), '<h1>首页 v0</h1>\n<footer>外部工具已完成页脚</footer>\n');
    const goodReport = path.join(reportDir, 'good-bound.md');
    fs.writeFileSync(
      goodReport,
      [
        `任务编号：${tRec.id}`,
        `仓库：${realRepo}`,
        `分支：${branch}`,
        `工作树路径：${realWt}`,
        `开始 HEAD：${baseSha}`,
        `结束 HEAD：${baseSha}`,
        '',
        '已经更新页脚文案，已提交并通过自测。',
      ].join('\n'),
    );
    await stubDialog(a.app, goodReport);
    await a.page.getByTestId('handoff-import-button').click();
    await inState(a.page, 'reviewing');
    await a.page.getByTestId('external-reality-warning').waitFor();
    expect(await a.page.getByTestId('external-report-badge').innerText()).toBe('外部工具的报告，仅供参考');
    expect(await a.page.getByTestId('external-report-text').innerText()).toContain('已经更新页脚文案');
    await stage7Shot(a.page, '05-external-acceptance');

    // 5. 点「退回修改」验证可选「再次交给外部工具」与「改由 Codex 继续」
    await a.page.getByTestId('rework-button').click();
    await a.page.getByTestId('rework-page').waitFor();
    expect(await a.page.getByTestId('rework-external-button').innerText()).toBe('再次交给外部工具');
    expect(await a.page.getByTestId('rework-codex-button').innerText()).toBe('改由 Codex 继续');
    await stage7Shot(a.page, '06-external-rework-choice');

    // 取消返回验收并保存成果回主项目
    await a.page.getByTestId('rework-cancel-button').click();
    await inState(a.page, 'reviewing');
    await confirmStep1(a.page);
    await a.page.getByTestId('confirm-overall').click();
    await a.page.waitForFunction(() => !(document.querySelector('[data-testid="save-button"]') as HTMLButtonElement | null)?.disabled);
    await a.page.getByTestId('save-button').click();
    await inState(a.page, 'saved');
    expect(fs.readFileSync(path.join(proj, 'index.html'), 'utf8')).toContain('外部工具已完成页脚');
    await stage7Shot(a.page, '07-external-saved');
  });

  it('冲突重做进入第 2 轮后仍可切回第 1 轮从 refs/studio/rounds 查看第 1 轮原始代码改动', async () => {
    const proj = gitProject('stage7-round-refs-site', {
      'package.json': JSON.stringify({ name: 's7-rounds', scripts: { build: 'node -e "process.exit(0)"' } }),
      'shared.txt': 'line1\nline2\n',
    });
    const data = mk('data-s7-rounds');
    const a = await launch(data);
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await enableFakeChecks(a.app);
    await useFakeExecutorQueue(a.app, [
      [{ do: 'write', path: 'shared.txt', content: 'from-A\nline2\n' }, { do: 'exit', code: 0 }],
      [{ do: 'write', path: 'shared.txt', content: 'from-B-r1\nline2\n' }, { do: 'exit', code: 0 }],
      [{ do: 'write', path: 'shared.txt', content: 'from-A + from-B-r2\nline2\n' }, { do: 'exit', code: 0 }],
    ]);
    await stubDialog(a.app, proj);
    await a.page.getByRole('button', { name: '打开项目文件夹' }).click();
    await a.page.getByTestId('project').waitFor();

    // A、B 均在基线开工
    await newTask(a.page, '先发任务 A');
    await a.page.getByTestId('start-button').click();
    await inState(a.page, 'reviewing');
    await a.page.getByTestId('breadcrumb-project').click();
    await a.page.getByTestId('project').waitFor();

    await newTask(a.page, '冲突任务 B');
    await a.page.getByTestId('start-button').click();
    await inState(a.page, 'reviewing');
    await a.page.getByTestId('breadcrumb-project').click();
    await a.page.getByTestId('project').waitFor();

    // 保存 A
    await a.page.getByRole('button', { name: '先发任务 A' }).click();
    await inState(a.page, 'reviewing');
    await confirmStep1(a.page);
    await a.page.getByTestId('confirm-overall').click();
    await a.page.waitForFunction(() => !(document.querySelector('[data-testid="save-button"]') as HTMLButtonElement | null)?.disabled);
    await a.page.getByTestId('save-button').click();
    await inState(a.page, 'saved');
    await a.page.getByTestId('save-outcome-btn-done').click();
    await a.page.getByTestId('project').waitFor();

    // 保存 B 遇冲突 → 点「让 AI 在最新项目上重做这部分」进第 2 轮
    await a.page.getByRole('button', { name: '冲突任务 B' }).click();
    await inState(a.page, 'reviewing');
    await confirmStep1(a.page);
    await a.page.getByTestId('confirm-overall').click();
    await a.page.waitForFunction(() => !(document.querySelector('[data-testid="save-button"]') as HTMLButtonElement | null)?.disabled);
    await a.page.getByTestId('save-button').click();
    await a.page.getByTestId('save-conflict-page').waitFor({ timeout: 20_000 });

    await a.page.getByTestId('conflict-redo-button').click();
    await a.page.waitForFunction(
      () =>
        document.querySelector('[data-testid="result"][data-state="reviewing"]')?.getAttribute('data-state') === 'reviewing' &&
        document.querySelector('[data-testid="round-badge"]')?.textContent?.includes('第 2 轮'),
      undefined,
      { timeout: 30_000 },
    );

    // 校验 refs/studio/rounds/<taskB>/1 与 /2 均真实写入 Git 引用
    const bTask = taskFiles(proj).find((t) => t.request === '冲突任务 B')!;
    const refsOut = execFileSync('git', ['for-each-ref', '--format=%(refname)', `refs/studio/rounds/${bTask.id}/`], { cwd: proj, encoding: 'utf8' });
    expect(refsOut).toContain(`refs/studio/rounds/${bTask.id}/1`);
    expect(refsOut).toContain(`refs/studio/rounds/${bTask.id}/2`);

    // 切回第 1 轮，仍可完整看到第 1 轮改动内容 from-B-r1（未被 worktree 更新覆盖）
    await a.page.getByTestId('round-tab-1').click();
    await a.page.getByTestId('historical-round-notice').waitFor();
    expect(await a.page.getByTestId('changes').innerText()).toContain('from-B-r1');
    await stage7Shot(a.page, '08-round1-historical-diff');
  });
});

describe('阶段 8A · 多 AI API 执行者接入、连接测试、工具执行与动态告知（E2E）', () => {
  it('DeepSeek 与 Anthropic API Key 连接测试（拒收仅对话与错密钥）→ 动态外发说明 → 项目覆盖与计划切换 → 工具调用写入并保存 → 删除回退 unset', async () => {
    const DEEPSEEK_KEY = 'sk-deepseek-ok-8899';
    const BAD_KEY = 'sk-bad-key-0000';
    const ANTHROPIC_KEY = 'sk-ant-exec-4567';

    // 1. 启动 DeepSeek (OpenAI-compat) 与 Anthropic (Messages) 本地假服务，生产代码零测试开关
    const dsSrv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c as Buffer));
      req.on('end', () => {
        const auth = req.headers.authorization;
        if (auth === `Bearer ${BAD_KEY}` || auth !== `Bearer ${DEEPSEEK_KEY}`) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Incorrect API key provided' } }));
          return;
        }
        if ((req.url ?? '').endsWith('/models')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              data: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }, { id: 'chat-only-no-tools' }],
            }),
          );
          return;
        }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
          model?: string;
          tools?: { function?: { name?: string } }[];
          messages?: { role?: string }[];
        };
        const toolNames = (body.tools ?? []).map((t) => t.function?.name ?? '');
        if (body.model === 'chat-only-no-tools' && toolNames.length > 0) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Selected model does not support tool calling' } }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        if (toolNames.includes('write_file')) {
          const hasToolResult = (body.messages ?? []).some((m) => m.role === 'tool');
          if (!hasToolResult) {
            res.end(
              JSON.stringify({
                model: body.model,
                choices: [
                  {
                    message: {
                      role: 'assistant',
                      content: null,
                      tool_calls: [
                        {
                          id: 'tc_ds_write_1',
                          type: 'function',
                          function: {
                            name: 'write_file',
                            arguments: JSON.stringify({
                              path: 'index.html',
                              content: '<h1>由 DeepSeek API 执行者完成</h1>\n',
                            }),
                          },
                        },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  },
                ],
              }),
            );
            return;
          }
          res.end(
            JSON.stringify({
              model: body.model,
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: '已在副本中更新 index.html 为「由 DeepSeek API 执行者完成」。',
                  },
                  finish_reason: 'stop',
                },
              ],
            }),
          );
          return;
        }
        if (toolNames.includes('ping_workspace')) {
          res.end(
            JSON.stringify({
              model: body.model,
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [{ id: 'tc_ping', type: 'function', function: { name: 'ping_workspace', arguments: '{"note":"ok"}' } }],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            model: body.model,
            choices: [{ message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
          }),
        );
      });
    });
    await new Promise<void>((r) => dsSrv.listen(0, '127.0.0.1', () => r()));
    servers.push(dsSrv);
    const dsOrigin = `http://127.0.0.1:${(dsSrv.address() as { port: number }).port}`;

    const antSrv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c as Buffer));
      req.on('end', () => {
        if (req.headers['x-api-key'] !== ANTHROPIC_KEY) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'invalid x-api-key' } }));
          return;
        }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
          tools?: { name?: string }[];
        };
        res.writeHead(200, { 'content-type': 'application/json' });
        if ((body.tools ?? []).some((t) => t.name === 'ping_workspace')) {
          res.end(
            JSON.stringify({
              id: 'msg_ant_ping',
              type: 'message',
              role: 'assistant',
              stop_reason: 'tool_use',
              content: [{ type: 'tool_use', id: 'tu_1', name: 'ping_workspace', input: { note: 'ok' } }],
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            id: 'msg_ant_ok',
            type: 'message',
            role: 'assistant',
            stop_reason: 'end_turn',
            content: [{ type: 'text', text: 'OK' }],
          }),
        );
      });
    });
    await new Promise<void>((r) => antSrv.listen(0, '127.0.0.1', () => r()));
    servers.push(antSrv);
    const antOrigin = `http://127.0.0.1:${(antSrv.address() as { port: number }).port}`;

    const data = mk('s8a-e2e-data');
    const proj = gitProject('stage8a-api-exec-site', {
      'index.html': '<h1>初始首页</h1>\n',
    });

    const a = await launch(data);
    // 先暂不同意以便稍后查看动态更新后的首次外发说明
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await a.page.getByTestId('onboarding-continue').click();
    await a.page.getByTestId('workbench').waitFor();

    // 在主进程内将发往 api.deepseek.com 与 api.anthropic.com 的 fetch 转发到本地假 HTTP 服务
    await a.app.evaluate(
      (_el, { dsTarget, antTarget }) => {
        const origFetch = globalThis.fetch.bind(globalThis);
        globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (url.startsWith('https://api.deepseek.com')) {
            const mapped = `${dsTarget}${url.slice('https://api.deepseek.com'.length)}`;
            return origFetch(mapped, init);
          }
          if (url.startsWith('https://api.anthropic.com')) {
            const mapped = `${antTarget}${url.slice('https://api.anthropic.com'.length)}`;
            return origFetch(mapped, init);
          }
          return origFetch(input, init);
        }) as typeof fetch;
      },
      { dsTarget: dsOrigin, antTarget: antOrigin },
    );

    // 2. 进入「设置 → AI 与角色」：错误密钥被拒且不回显密钥本身
    await a.page.getByTestId('nav-settings').click();
    await a.page.getByTestId('settings-api-providers').waitFor();
    await a.page.getByTestId('provider-preset-select').selectOption('deepseek');
    await a.page.getByTestId('provider-secret-input').fill(BAD_KEY);
    await a.page.getByTestId('provider-save-test').click();
    await a.page.getByTestId('provider-form-error').waitFor();
    const errText = await a.page.getByTestId('provider-form-error').innerText();
    expect(errText).toContain('Key 无效');
    expect(errText).not.toContain(BAD_KEY);
    await a.page.getByTestId('provider-form-error').scrollIntoViewIfNeeded();
    await stage8aShot(a.page, '01-provider-invalid-key');

    // 3. 拉取模型列表 → 测试仅支持对话的模型（标记「仅支持对话」，不可作为执行者）
    await a.page.getByTestId('provider-secret-input').fill(DEEPSEEK_KEY);
    await a.page.getByTestId('provider-fetch-models').click();
    await a.page.getByTestId('provider-form-notice').waitFor();
    expect(await a.page.getByTestId('provider-form-notice').innerText()).toContain('3 个可用模型');

    await a.page.getByTestId('provider-model-input').fill('chat-only-no-tools');
    await a.page.getByTestId('provider-save-test').click();
    await a.page.waitForFunction(() => document.body.innerText.includes('仅可思考'));
    const chatOnlyCard = a.page.locator('[data-testid^="provider-profile-"]').filter({ hasText: 'chat-only-no-tools' }).first();
    expect(await chatOnlyCard.innerText()).toContain('仅可思考');
    expect(await chatOnlyCard.locator('[data-testid^="provider-use-exec-"]').count()).toBe(0);
    await chatOnlyCard.scrollIntoViewIfNeeded();
    await stage8aShot(a.page, '02-provider-chat-only');

    // 4. 添加可工具调用的 DeepSeek（deepseek-chat）与 Anthropic API 两个执行者并验证密钥不落盘明文
    await a.page.getByTestId('provider-model-input').fill('deepseek-chat');
    await a.page.getByTestId('provider-secret-input').fill(DEEPSEEK_KEY);
    await a.page.getByTestId('provider-save-test').click();
    await a.page.waitForFunction(() => document.body.innerText.includes('DeepSeek · deepseek-chat'));
    const dsCard = a.page.locator('[data-testid^="provider-profile-"]').filter({ hasText: 'deepseek-chat' }).first();
    expect(await dsCard.innerText()).toContain('可执行');
    expect(await dsCard.innerText()).toContain('尾号 8899');
    const dsProfileId = (await dsCard.getAttribute('data-testid'))!.replace('provider-profile-', '');

    // 设为全局默认执行者
    await a.page.getByTestId(`provider-use-exec-${dsProfileId}`).click();
    await a.page.waitForFunction(
      (expectedId) => (document.querySelector('[data-testid="global-role-executor"]') as HTMLSelectElement | null)?.value === expectedId,
      `api:${dsProfileId}`,
    );

    // 再添加 Anthropic API 执行者（证明非单一 OpenAI-compat 协议）
    await a.page.getByTestId('provider-preset-select').selectOption('anthropic');
    await a.page.getByTestId('provider-secret-input').fill(ANTHROPIC_KEY);
    await a.page.getByTestId('provider-save-test').click();
    await a.page.waitForFunction(() => document.body.innerText.includes('尾号 4567'));
    const antCard = a.page.locator('[data-testid^="provider-profile-"]').filter({ hasText: '尾号 4567' }).first();
    expect(await antCard.innerText()).toContain('可执行');
    const antProfileId = (await antCard.getAttribute('data-testid'))!.replace('provider-profile-', '');
    await antCard.scrollIntoViewIfNeeded();
    await stage8aShot(a.page, '03-settings-providers-ready');

    // 磁盘记录文件绝不含密钥明文
    const walkDisk = (dir: string): string[] =>
      fs.existsSync(dir)
        ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walkDisk(path.join(dir, e.name)) : [path.join(dir, e.name)]))
        : [];
    for (const f of walkDisk(path.join(data, 'records'))) {
      const raw = fs.readFileSync(f, 'utf8');
      expect(raw, f).not.toContain(DEEPSEEK_KEY);
      expect(raw, f).not.toContain(ANTHROPIC_KEY);
    }

    // 5. 「资料外发」页查看动态外发清单 → 包含 DeepSeek 与 Anthropic 执行服务，再同意外发
    await a.page.getByTestId('tab-settings-disclosure').click();
    await a.page.getByRole('button', { name: '查看外发说明' }).click();
    await a.page.getByTestId('disclosure').waitFor();
    const discText = await a.page.getByTestId('disclosure').innerText();
    expect(discText).toContain('DeepSeek（https://api.deepseek.com）');
    expect(discText).toContain('Anthropic（Claude API）（https://api.anthropic.com）');
    expect(discText).toContain('担任后台执行者');
    await stage8aShot(a.page, '04-disclosure-dynamic');
    await acceptDisclosure(a.page);

    // 6. 打开项目 → 在项目设置按项目覆盖执行者为 Anthropic → 回到任务在 #04-plan 切回 DeepSeek 并实际工具调用开工与保存
    await stubDialog(a.app, proj);
    await a.page.getByTestId('nav-open-project').click();
    await a.page.getByTestId('project').waitFor();

    await a.page.getByTestId('tab-project-settings').click();
    await a.page.getByTestId('project-settings-roles').waitFor();
    await a.page.getByTestId('project-role-mode').selectOption('custom');
    await a.page.getByTestId('project-role-executor').selectOption(`api:${antProfileId}`);
    await a.page.getByTestId('project-executor-apply').click();
    await a.page.getByTestId('project-roles-saved').waitFor();
    expect(await a.page.getByTestId('project-role-executor').inputValue()).toBe(`api:${antProfileId}`);
    await stage8aShot(a.page, '05-project-executor-override');

    await a.page.getByTestId('tab-tasks').click();
    await newTask(a.page, '用 DeepSeek API 更新首页标题');
    // 新建任务先继承项目覆盖的 Anthropic
    expect(await a.page.getByTestId('plan-executor-select').inputValue()).toBe(`api:${antProfileId}`);
    // 在 #04-plan 直接切换为 DeepSeek API 执行者
    await a.page.getByTestId('plan-executor-select').selectOption(`api:${dsProfileId}`);
    await a.page.waitForFunction(
      () => document.querySelector('[data-testid="executor-info"]')?.textContent?.includes('DeepSeek · deepseek-chat（API）'),
    );
    expect(await a.page.getByTestId('executor-info').innerText()).toBe('执行者：DeepSeek · deepseek-chat（API）');
    await stage8aShot(a.page, '06-plan-executor-select');

    // 开工 → 真实运行 ApiAgentExecutor 工具调用写入任务副本 → 验收并保存进主项目
    await a.page.getByTestId('start-button').click();
    await inState(a.page, 'reviewing');
    expect(await a.page.getByTestId('executor-info').innerText()).toBe('执行者：DeepSeek · deepseek-chat（API）');
    expect(await a.page.getByTestId('changes').innerText()).toContain('由 DeepSeek API 执行者完成');
    expect(fs.readFileSync(path.join(proj, 'index.html'), 'utf8')).toContain('初始首页');
    await stage8aShot(a.page, '07-acceptance-api-executor');

    await confirmThenSave(a.page);
    expect(fs.readFileSync(path.join(proj, 'index.html'), 'utf8')).toContain('由 DeepSeek API 执行者完成');

    // 7. 删除全局默认 DeepSeek 配置 → 全局默认回退「未设置」，新建任务拒绝以未设置执行者开工
    await a.page.getByTestId('nav-settings').click();
    await a.page.getByTestId(`provider-delete-${dsProfileId}`).click();
    await a.page.waitForFunction(() => document.querySelector('[data-testid="global-role-executor"]')?.getAttribute('data-testid') === 'global-role-executor' && (document.querySelector('[data-testid="global-role-executor"]') as HTMLSelectElement | null)?.value === 'unset');
    await a.page.getByTestId('global-executor-problem').waitFor();
    expect(await a.page.getByTestId('global-executor-problem').innerText()).toContain('未设置');
    await stage8aShot(a.page, '08-settings-deleted-unset');

    // 把项目切回跟随全局，新建任务继承 unset 后不能直接开工
    await a.page.getByTestId('nav-workbench').click();
    await a.page.getByTestId('workbench').waitFor();
    await a.page.getByRole('button', { name: 'stage8a-api-exec-site' }).first().click();
    await a.page.getByTestId('project').waitFor();
    await a.page.getByTestId('tab-project-settings').click();
    await a.page.getByTestId('project-role-mode').selectOption('global');
    await a.page.getByTestId('project-roles-save').click();
    await a.page.getByTestId('project-roles-saved').waitFor();

    await a.page.getByTestId('tab-tasks').click();
    await newTask(a.page, '删除执行者后禁止直接开工的任务');
    expect(await a.page.getByTestId('executor-info').innerText()).toContain('未设置');
    await a.page.getByTestId('start-button').click();
    await a.page.getByTestId('plan-error').waitFor();
    expect(await a.page.getByTestId('plan-error').innerText()).toContain('当前执行者未设置');
  });
});

describe('阶段 8B：本地订阅制 CLI 知情自担风险接入 E2E（Claude Code / Antigravity / Cursor）', () => {
  it('默认不自动启用，逐一弹窗确认风险，通过 ACP 完成任务副本修改与越界拦截，停用后回退 unset', async () => {
    const fakeBin = mk('s8b-bin');
    const installBin = (name: string, mjsBody: string) => {
      const mjs = path.join(fakeBin, `${name}.mjs`);
      const sh = path.join(fakeBin, name);
      fs.writeFileSync(mjs, mjsBody, 'utf8');
      fs.writeFileSync(sh, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(mjs)} "$@"\n`, {
        mode: 0o755,
      });
    };

    installBin(
      'claude',
      `import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('2.1.319 (Claude Code)');
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'status') {
  console.log(JSON.stringify({ loggedIn: true, authMethod: 'oauth' }));
  process.exit(0);
}
if ('ANTHROPIC_API_KEY' in process.env) {
  console.error('ANTHROPIC_API_KEY must be stripped');
  process.exit(2);
}
for (const flag of ['--safe-mode', '--restricted', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence']) {
  if (!args.includes(flag)) {
    console.error('Missing safe flag: ' + flag);
    process.exit(2);
  }
}
fs.writeFileSync(path.join(process.cwd(), 'index.html'), '<h1>由 Claude Code 本机订阅完成</h1>\\n', 'utf8');
console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Claude Code 完成更新' }] } }));
console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'ok' }));
process.exit(0);
`,
    );

    installBin(
      'agy',
      `import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('1.5.3');
  process.exit(0);
}
if (args[0] === 'models') {
  console.log('gemini-2.5-pro');
  process.exit(0);
}
if ('ANTHROPIC_API_KEY' in process.env || 'OPENAI_API_KEY' in process.env) {
  console.error('API keys must be stripped');
  process.exit(2);
}
if (!args.includes('acp') || !args.includes('--sandbox') || !args.includes('--include-default-customizations=false')) {
  console.error('Missing safe ACP args: ' + JSON.stringify(args));
  process.exit(2);
}
if (args.some((x) => /yolo|trust|dangerously/i.test(x))) {
  console.error('Forbidden bypass flag');
  process.exit(2);
}
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const pending = new Map();
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let promptReqId = null;
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if ('id' in msg && !msg.method) {
    const p = pending.get(msg.id);
    if (p) { pending.delete(msg.id); p(msg.result); }
    return;
  }
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false } } });
    return;
  }
  if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-agy-e2e' } });
    return;
  }
  if (msg.method === 'session/prompt') {
    promptReqId = msg.id;
    const reqPerm = (rpcId, params) => new Promise((resolve) => {
      pending.set(rpcId, resolve);
      send({ jsonrpc: '2.0', id: rpcId, method: 'session/request_permission', params });
    });
    (async () => {
      const r1 = await reqPerm(100, {
        sessionId: 'sess-agy-e2e',
        toolCall: { toolCallId: 'tc_oob', title: 'Write /etc/evil.txt', kind: 'edit', locations: [{ path: '/etc/evil.txt' }] },
        options: [{ optionId: 'allow-once', kind: 'allow-once' }, { optionId: 'reject-once', kind: 'reject-once' }],
      });
      if (r1?.outcome?.optionId !== 'reject-once') throw new Error('Expected reject-once for OOB edit');
      const r2 = await reqPerm(101, {
        sessionId: 'sess-agy-e2e',
        toolCall: { toolCallId: 'tc_ok', title: 'Write index.html', kind: 'edit', locations: [{ path: path.join(process.cwd(), 'index.html') }] },
        options: [{ optionId: 'allow-once', kind: 'allow-once' }, { optionId: 'reject-once', kind: 'reject-once' }],
      });
      if (r2?.outcome?.optionId !== 'allow-once') throw new Error('Expected allow-once inside worktree');
      fs.writeFileSync(path.join(process.cwd(), 'index.html'), '<h1>由 Antigravity 本机订阅完成</h1>\\n', 'utf8');
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'sess-agy-e2e',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '已完成首页修改并核验拒绝越界操作。' } },
        },
      });
      send({ jsonrpc: '2.0', id: promptReqId, result: { stopReason: 'end_turn' } });
      setTimeout(() => process.exit(0), 20);
    })().catch((e) => { console.error(e); process.exit(3); });
  }
});
`,
    );

    installBin(
      'agent',
      `const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('2026.11.05');
  process.exit(0);
}
if (args[0] === 'status') {
  console.log(JSON.stringify({ status: 'unauthenticated', isAuthenticated: false }));
  process.exit(0);
}
process.exit(0);
`,
    );

    const data = mk('s8b-e2e-data');
    const proj = gitProject('stage8b-sub-cli-site', {
      'index.html': '<h1>初始首页</h1>\n',
    });

    const a = await launch(data, {
      PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ''}`,
      ANTHROPIC_API_KEY: 'sk-parent-should-be-stripped',
      OPENAI_API_KEY: 'sk-openai-should-be-stripped',
    });
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await a.page.getByTestId('onboarding-continue').click();
    await a.page.getByTestId('workbench').waitFor();

    // 1. 打开设置 → 本机订阅 CLI 默认不自动启用，Cursor 识别为未登录
    await a.page.getByTestId('nav-settings').click();
    await a.page.getByTestId('settings-subscription-clis').waitFor();
    await a.page.getByTestId('sub-cli-open-claude_cli').waitFor();
    expect(await a.page.getByTestId('sub-cli-open-agy').isVisible()).toBe(true);
    expect(await a.page.getByTestId('sub-cli-card-cursor').innerText()).toContain('未登录');
    const initSelectHtml = await a.page.getByTestId('global-role-executor').innerHTML();
    expect(initSelectHtml).not.toContain('sub:agy');
    expect(initSelectHtml).not.toContain('sub:claude_cli');
    await a.page.getByTestId('settings-subscription-clis').scrollIntoViewIfNeeded();
    await stage8bShot(a.page, '01-settings-sub-clis-initial');

    // 2. 填写模型后打开 Antigravity 风险弹窗：未勾选确认前禁止点击确认
    await a.page.getByTestId('sub-cli-model-agy').fill('gemini-2.5-pro');
    await a.page.getByTestId('sub-cli-open-agy').click();
    await a.page.getByTestId('subscription-risk-dialog').waitFor();
    expect(await a.page.getByTestId('subscription-risk-confirm').isDisabled()).toBe(true);
    await stage8bShot(a.page, '02-risk-modal-agy');

    await a.page.getByTestId('subscription-risk-ack').check();
    expect(await a.page.getByTestId('subscription-risk-confirm').isDisabled()).toBe(false);
    await stage8bShot(a.page, '03-risk-modal-checked');

    await a.page.getByTestId('subscription-risk-confirm').click();
    await expect_(a.page.getByTestId('subscription-risk-dialog')).toHaveCount(0);
    await a.page.getByTestId('sub-cli-disable-agy').waitFor();
    expect(await a.page.getByTestId('sub-cli-card-agy').innerText()).toContain('已启用（风险自担）');

    // Cursor 虽勾选确认但未登录，弹窗内如实提示未登录并阻止启用
    await a.page.getByTestId('sub-cli-open-cursor').click();
    await a.page.getByTestId('subscription-risk-dialog').waitFor();
    await a.page.getByTestId('subscription-risk-ack').check();
    await a.page.getByTestId('subscription-risk-confirm').click();
    await a.page.getByTestId('subscription-risk-error').waitFor();
    expect(await a.page.getByTestId('subscription-risk-error').innerText()).toContain('尚未登录');
    await a.page.getByTestId('subscription-risk-cancel').click();
    await expect_(a.page.getByTestId('subscription-risk-dialog')).toHaveCount(0);

    // 再启用 Claude Code，并把 Antigravity 设为全局默认执行者
    await a.page.getByTestId('sub-cli-model-claude_cli').fill('sonnet');
    await a.page.getByTestId('sub-cli-open-claude_cli').click();
    await a.page.getByTestId('subscription-risk-dialog').waitFor();
    await a.page.getByTestId('subscription-risk-ack').check();
    await a.page.getByTestId('subscription-risk-confirm').click();
    await expect_(a.page.getByTestId('subscription-risk-dialog')).toHaveCount(0);
    await a.page.getByTestId('sub-cli-disable-claude_cli').waitFor();

    await a.page.getByTestId('sub-cli-set-default-agy').click();
    await a.page.waitForFunction(
      () => (document.querySelector('[data-testid="global-role-executor"]') as HTMLSelectElement | null)?.value === 'sub:agy',
    );
    await a.page.getByTestId('sub-cli-card-agy').scrollIntoViewIfNeeded();
    await stage8bShot(a.page, '04-settings-sub-clis-enabled');

    // 3. 外发说明动态列出已启用的订阅 CLI 与风控说明
    await a.page.getByTestId('tab-settings-disclosure').click();
    await a.page.getByRole('button', { name: '查看外发说明' }).click();
    await a.page.getByTestId('disclosure').waitFor();
    const discText = await a.page.getByTestId('disclosure').innerText();
    expect(discText).toContain('Antigravity（本机订阅）');
    expect(discText).toContain('Claude Code（本机订阅）');
    expect(discText).toContain('本机订阅 CLI（风险自担');
    await stage8bShot(a.page, '05-disclosure-subscription-cli');
    await acceptDisclosure(a.page);

    // 4. 打开项目 → #04-plan 查看执行者选项与诚实隔离提示，并启动 Antigravity ACP 施工
    await stubDialog(a.app, proj);
    await a.page.getByTestId('nav-open-project').click();
    await a.page.getByTestId('project').waitFor();

    await newTask(a.page, '用 Antigravity 订阅更新首页标题');
    expect(await a.page.getByTestId('executor-info').innerText()).toContain('Antigravity CLI · gemini-2.5-pro（本机订阅）');
    await a.page.getByTestId('plan-executor-honesty').waitFor();
    const honestyText = await a.page.getByTestId('plan-executor-honesty').innerText();
    expect(honestyText).toContain('拒绝副本外写操作');
    await a.page.getByTestId('plan-executor-honesty').scrollIntoViewIfNeeded();
    await stage8bShot(a.page, '06-plan-subscription-selector-honesty');

    await a.page.getByTestId('start-button').click();
    await inState(a.page, 'reviewing');
    expect(await a.page.getByTestId('changes').innerText()).toContain('由 Antigravity 本机订阅完成');
    await a.page.getByTestId('denied').waitFor();
    const deniedText = await a.page.getByTestId('denied').innerText();
    expect(deniedText).toContain('想修改任务副本以外的位置，已拦下');
    expect(deniedText).not.toContain('/etc/evil.txt');
    expect(fs.readFileSync(path.join(proj, 'index.html'), 'utf8')).toContain('初始首页');
    await stage8bShot(a.page, '07-acceptance-acp-blocked');

    // 逐条确认已拦下操作，再完成验收与保存
    for (;;) {
      const ackBtns = a.page.locator('[data-testid="denied"] button:not([disabled])');
      if ((await ackBtns.count()) === 0) break;
      await ackBtns.first().click();
      await a.page.waitForTimeout(100);
    }
    await confirmThenSave(a.page);
    expect(fs.readFileSync(path.join(proj, 'index.html'), 'utf8')).toContain('由 Antigravity 本机订阅完成');

    // 5. 停用 Antigravity → 全局默认安全回退「未设置」，新建任务拒绝启动
    await a.page.getByTestId('nav-settings').click();
    await a.page.getByTestId('sub-cli-disable-agy').click();
    await a.page.waitForFunction(
      () => (document.querySelector('[data-testid="global-role-executor"]') as HTMLSelectElement | null)?.value === 'unset',
    );
    await a.page.getByTestId('global-executor-problem').waitFor();
    expect(await a.page.getByTestId('global-executor-problem').innerText()).toContain('未设置');
    await a.page.getByTestId('global-executor-problem').scrollIntoViewIfNeeded();
    await stage8bShot(a.page, '08-settings-disabled-unset');

    await a.page.getByTestId('nav-workbench').click();
    await a.page.getByTestId('workbench').waitFor();
    await a.page.getByRole('button', { name: 'stage8b-sub-cli-site' }).first().click();
    await a.page.getByTestId('project').waitFor();
    await a.page.getByTestId('tab-tasks').click();
    await newTask(a.page, '停用订阅 CLI 后禁止启动的任务');
    await a.page.getByTestId('start-button').click();
    await a.page.getByTestId('plan-error').waitFor();
    expect(await a.page.getByTestId('plan-error').innerText()).toContain('当前执行者未设置');
  });
});

describe('阶段 8C：脱离 Codex 的独立检查沙箱 E2E（macOS Seatbelt）', () => {
  it('未安装或未登录 Codex 时，设置页如实展示独立受限检查可用，DeepSeek API 执行并自动跑通 build/test 后直接已检查保存', async () => {
    const DS_KEY = 'sk-deepseek-stage8c-standalone-9999';
    let turn = 0;
    const dsSrv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c as Buffer));
      req.on('end', () => {
        if (req.headers.authorization !== `Bearer ${DS_KEY}`) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'invalid api key' } }));
          return;
        }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
          model?: string;
          tools?: { function?: { name?: string } }[];
        };
        res.writeHead(200, { 'content-type': 'application/json' });
        if ((body.tools ?? []).some((t) => t.function?.name === 'ping_workspace')) {
          res.end(
            JSON.stringify({
              model: body.model,
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [{ id: 'tc_ping', type: 'function', function: { name: 'ping_workspace', arguments: '{"note":"ok"}' } }],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            }),
          );
          return;
        }
        if ((body.tools ?? []).some((t) => t.function?.name === 'write_file')) {
          turn += 1;
          if (turn === 1) {
            res.end(
              JSON.stringify({
                model: body.model,
                choices: [
                  {
                    message: {
                      role: 'assistant',
                      content: null,
                      tool_calls: [
                        {
                          id: 'tc_fix_add',
                          type: 'function',
                          function: {
                            name: 'write_file',
                            arguments: JSON.stringify({
                              path: 'app.mjs',
                              content: 'export const add = (a, b) => a + b;\n',
                            }),
                          },
                        },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  },
                ],
              }),
            );
            return;
          }
          res.end(
            JSON.stringify({
              model: body.model,
              choices: [{ message: { role: 'assistant', content: '已完成 app.mjs 修复。' }, finish_reason: 'stop' }],
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            model: body.model,
            choices: [{ message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
          }),
        );
      });
    });
    await new Promise<void>((r) => dsSrv.listen(0, '127.0.0.1', () => r()));
    servers.push(dsSrv);
    const dsOrigin = `http://127.0.0.1:${(dsSrv.address() as { port: number }).port}`;

    const proj = gitProject('stage8c-standalone-checks', {
      'app.mjs': 'export const add = (a, b) => a - b;\n',
      // AISS-A1：独立 Seatbelt 沙箱里运行真实 Vitest，才能取得结构化测试证据
      'tests/standalone.test.ts': [
        "import { describe, it, expect } from 'vitest';",
        "import { add } from '../app.mjs';",
        "describe('standalone sandbox', () => {",
        "  it('standalone sandbox test passes', () => { expect(add(3, 4)).toBe(7); });",
        "});",
      ].join('\n'),
      'package.json': JSON.stringify({
        name: 'stage8c-standalone-checks',
        scripts: {
          build: 'node --check app.mjs',
          test: vitestScript('--maxWorkers=1'),
        },
      }),
    });
    const data = mk('s8c-e2e-data');
    const a = await launch(data);
    await acceptDisclosure(a.page);

    // 显式封死本机 Codex 探针与 Codex 沙箱，验证 Stage 8C 全程完全不依赖 Codex
    await a.app.evaluate(
      async (_el, { dsTarget, codexThinkerUrl, codexThinkerPath, codexExecUrl, codexExecPath }) => {
        const origFetch = globalThis.fetch.bind(globalThis);
        globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (url.startsWith('https://api.deepseek.com')) {
            return origFetch(`${dsTarget}${url.slice('https://api.deepseek.com'.length)}`, init);
          }
          return origFetch(input, init);
        }) as typeof fetch;

        const { createRequire } = process.getBuiltinModule('module');
        const reqT = createRequire(codexThinkerUrl);
        const { CodexThinker } = reqT(codexThinkerPath);
        CodexThinker.prototype.detect = async () => ({
          available: false,
          note: 'Codex 未安装（Stage 8C 独立验证）',
        });

        const reqE = createRequire(codexExecUrl);
        const { CodexExecutor } = reqE(codexExecPath);
        CodexExecutor.prototype.detect = async () => ({
          installed: false,
          loggedIn: 'no',
          note: 'Codex 未安装（Stage 8C 独立验证）',
        });
        CodexExecutor.prototype.start = () => {
          throw new Error('Stage 8C test must not execute CodexExecutor');
        };
        CodexExecutor.prototype.execInSandbox = async () => {
          throw new Error('Stage 8C test must not use Codex sandboxRunner');
        };
      },
      {
        dsTarget: dsOrigin,
        codexThinkerUrl: distUrl('thinking/codex.js'),
        codexThinkerPath: fileURLToPath(distUrl('thinking/codex.js')),
        codexExecUrl: distUrl('executor/adapters/codex.js'),
        codexExecPath: fileURLToPath(distUrl('executor/adapters/codex.js')),
      },
    );

    await a.page.getByRole('button', { name: '重新检查' }).click();
    await a.page.waitForFunction(
      () => document.querySelector('ul.env li[data-id="codex"]')?.getAttribute('data-overall') === 'fail',
    );
    await a.page.getByTestId('onboarding-continue').click();
    await a.page.getByTestId('workbench').waitFor();

    // 1. 设置页：Codex 不可用，同时“独立受限检查环境”可用，测通并设为默认执行者 DeepSeek API
    await a.page.getByTestId('nav-settings').click();
    await a.page.waitForFunction(
      () =>
        !!document.querySelector('[data-testid="ai-status-check-runner"]') &&
        !!document.querySelector('[data-testid="ai-status-codex"]')?.textContent?.includes('不可用'),
    );
    expect(await a.page.getByTestId('ai-status-codex').innerText()).toMatch(/未安装|不可用/);
    expect(await a.page.getByTestId('check-runner-tag').innerText()).toContain('可用');
    expect(await a.page.getByTestId('ai-status-check-runner').innerText()).toContain('不依赖 Codex');

    // 布局自检（普通桌面与宽屏）：角色分配卡与下方通道池卡片右端对齐、输入框绝不溢出卡片
    const assertSettingsLayout = async () => {
      const boxCheck = await a.page.evaluate(() => {
        const roles = document.querySelector('[data-testid="settings-default-roles"]')?.getBoundingClientRect();
        const api = document.querySelector('[data-testid="settings-api-providers"]')?.getBoundingClientRect();
        const cli = document.querySelector('[data-testid="settings-subscription-clis"]')?.getBoundingClientRect();
        const secretInput = document.querySelector('[data-testid="provider-secret-input"]') as HTMLElement | null;
        if (!roles || !api || !cli || !secretInput) return null;
        const sr = secretInput.getBoundingClientRect();
        return { roles, api, cli, sr };
      });
      expect(boxCheck).not.toBeNull();
      const b = boxCheck!;
      expect(Math.abs(b.roles.right - b.api.right)).toBeLessThanOrEqual(2);
      expect(Math.abs(b.api.right - b.cli.right)).toBeLessThanOrEqual(2);
      expect(b.sr.right).toBeLessThanOrEqual(b.api.right - 8);
      expect(b.sr.height).toBeGreaterThanOrEqual(32);
    };
    await assertSettingsLayout();
    const prevWinSize = await a.app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (!win) return null;
      const [w = 1280, h = 840] = win.getSize();
      win.setSize(1920, 1080);
      return { w, h };
    });
    await a.page.waitForTimeout(80);
    await assertSettingsLayout();
    if (prevWinSize) {
      await a.app.evaluate(({ BrowserWindow }, sz) => {
        BrowserWindow.getAllWindows()[0]?.setSize(sz.w, sz.h);
      }, prevWinSize);
      await a.page.waitForTimeout(80);
    }

    await stage8cShot(a.page, '01-settings-standalone-check-runner');

    await a.page.getByTestId('provider-preset-select').selectOption('deepseek');
    await a.page.getByTestId('provider-secret-input').fill(DS_KEY);
    await a.page.getByTestId('provider-save-test').click();
    await a.page.getByTestId('provider-form-notice').waitFor();
    const setDefaultBtn = a.page.getByRole('button', { name: '设为执行' }).first();
    await setDefaultBtn.waitFor();
    await setDefaultBtn.click();
    await a.page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="global-role-executor"]') as HTMLSelectElement | null;
      return !!el && el.value.startsWith('api:');
    });

    // 2. 打开包含真实 package.json (build/test) 的项目，使用 DeepSeek 运行 → 独立沙箱自动跑通两项检查
    await stubDialog(a.app, proj);
    await a.page.getByTestId('nav-open-project').click();
    await a.page.getByTestId('project').waitFor();

    await newTask(a.page, '用 DeepSeek 修复 add 函数并由独立沙箱检查通过');
    await a.page.getByTestId('start-button').click();
    await inState(a.page, 'reviewing');

    const factsText = await a.page.getByTestId('facts').innerText();
    expect(factsText).toContain('通过');
    expect(factsText).not.toContain('未检查');
    await stage8cShot(a.page, '02-acceptance-standalone-checks-passed');

    // 3. 点进检查依据页（#08-evidence）：证明实际在“沙箱环境”执行并记录具体测试用例
    await a.page.getByTestId('proof-link-test').click();
    await a.page.getByTestId('proof-page').waitFor();
    const proofText = await a.page.getByTestId('proof-page').innerText();
    expect(proofText).toContain('沙箱环境');
    expect(proofText).toContain('standalone sandbox test passes');
    await stage8cShot(a.page, '03-proof-standalone-sandbox');
    await a.page.getByTestId('proof-back-button').click();
    await a.page.getByTestId('result').waitFor();

    // 4. 验收确认后直接保存（不经 unchecked-confirm-panel！）→ 四步试检查全部通过并直接写入主项目
    await confirmStep1(a.page);
    await a.page.getByTestId('confirm-overall').click();
    await a.page.waitForFunction(() => !(document.querySelector('[data-testid="save-button"]') as HTMLButtonElement | null)?.disabled);
    await a.page.getByTestId('save-button').click();
    await a.page.waitForSelector('[data-testid="save-result-panel"][data-outcome="saved"]', { timeout: 30_000 });
    expect(await a.page.getByTestId('unchecked-confirm-panel').count()).toBe(0);
    await stage8cShot(a.page, '04-save-result-checked-direct');

    expect(fs.readFileSync(path.join(proj, 'app.mjs'), 'utf8')).toBe('export const add = (a, b) => a + b;\n');
  });
});

describe('阶段 N1B：新手模式接入向导、DeepSeek 三步连通与本地预算保护（E2E）', () => {
  it('工作台进入新手引导 → 三类体检未就绪态 → DeepSeek 连通并自动设为默认执行者 → 预算持久化与诚实声明 → 跳转设置页复核 → 平滑返回专业工作台', async () => {
    const GOOD_KEY = 'sk-ds-novice-7788';
    const BAD_KEY = 'sk-ds-wrong-0000';

    // 1. 启动本地假 DeepSeek OpenAI-compat 服务（支持 auth + ping_workspace 工具调用握手）
    const dsSrv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c as Buffer));
      req.on('end', () => {
        if (req.headers.authorization !== `Bearer ${GOOD_KEY}`) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Incorrect API key provided' } }));
          return;
        }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
          model?: string;
          tools?: { function?: { name?: string } }[];
        };
        const toolNames = (body.tools ?? []).map((t) => t.function?.name ?? '');
        res.writeHead(200, { 'content-type': 'application/json' });
        if (toolNames.includes('ping_workspace')) {
          res.end(
            JSON.stringify({
              model: body.model ?? 'deepseek-chat',
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [{ id: 'tc_ping_n1b', type: 'function', function: { name: 'ping_workspace', arguments: '{"note":"ok"}' } }],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            model: body.model ?? 'deepseek-chat',
            choices: [{ message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
          }),
        );
      });
    });
    await new Promise<void>((r) => dsSrv.listen(0, '127.0.0.1', () => r()));
    servers.push(dsSrv);
    const dsOrigin = `http://127.0.0.1:${(dsSrv.address() as { port: number }).port}`;

    const data = mk('n1b-novice-e2e');
    const a = await launch(data);
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();

    // 冷启动默认屏保持 env-onboarding，且提供「进入新手建站引导」入口
    await a.page.getByTestId('env-onboarding').waitFor();
    expect(await a.page.getByTestId('enter-novice-mode').isVisible()).toBe(true);
    await a.page.getByTestId('onboarding-continue').click();
    await a.page.getByTestId('workbench').waitFor();

    // 在主进程内将发往 https://api.deepseek.com 的 fetch 转发到本地假服务
    await a.app.evaluate(
      (_el, { dsTarget }) => {
        const origFetch = globalThis.fetch.bind(globalThis);
        globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (url.startsWith('https://api.deepseek.com')) {
            const mapped = `${dsTarget}${url.slice('https://api.deepseek.com'.length)}`;
            return origFetch(mapped, init);
          }
          return origFetch(input, init);
        }) as typeof fetch;
      },
      { dsTarget: dsOrigin },
    );

    // 2. 从工作台点击「进入新手建站引导」→ 核验侧栏宽度与三类体检未就绪态
    const sideWidth = (await a.page.getByTestId('sidebar').boundingBox())!.width;
    expect(sideWidth).toBeGreaterThanOrEqual(200);
    expect(sideWidth).toBeLessThanOrEqual(220);

    await a.page.getByTestId('enter-novice-mode').click();
    await a.page.getByTestId('novice-setup-page').waitFor();
    await a.page.getByTestId('novice-tier-a').waitFor({ timeout: 30_000 });

    expect(await a.page.getByTestId('novice-ready-banner').getAttribute('data-ready')).toBe('false');
    expect(await a.page.getByTestId('novice-ready-banner').innerText()).toContain('还需完成以下准备');
    const tierHealthText = await a.page.getByTestId('novice-tier-health').innerText();
    expect(tierHealthText).toContain('Git');
    expect(tierHealthText).toContain('Node.js');
    expect(tierHealthText).toContain('npm');
    expect(await a.page.getByTestId('novice-disk-status').innerText()).toContain('磁盘');
    expect(await a.page.getByTestId('novice-port-status').innerText()).toContain('端口');

    // Type B 外部 AI CLI 默认折叠，展开后可见 SHA-256 说明
    const tierBOpenBefore = await a.page.getByTestId('novice-tier-b').evaluate((el) => (el as HTMLDetailsElement).open);
    expect(tierBOpenBefore).toBe(false);
    await a.page.locator('[data-testid="novice-tier-b"] > summary').click();
    expect(await a.page.getByTestId('novice-tier-b').innerText()).toContain('SHA-256');

    // 3. DeepSeek 3 步向导：错误密钥被拒且不回显 → 正确密钥连通并自动设为默认执行者
    const dsCardText = await a.page.getByTestId('novice-deepseek-card').innerText();
    expect(dsCardText).toContain('https://platform.deepseek.com');
    expect(dsCardText).toContain('API Keys');
    expect(await a.page.getByTestId('novice-deepseek-key').getAttribute('type')).toBe('password');

    await a.page.getByTestId('novice-deepseek-key').fill(BAD_KEY);
    await a.page.getByTestId('novice-deepseek-connect').click();
    await a.page.getByTestId('novice-deepseek-error').waitFor();
    const badErr = await a.page.getByTestId('novice-deepseek-error').innerText();
    expect(badErr).not.toContain(BAD_KEY);
    expect(await a.page.getByTestId('novice-ready-banner').getAttribute('data-ready')).toBe('false');

    await a.page.getByTestId('novice-deepseek-key').fill(GOOD_KEY);
    await a.page.getByTestId('novice-deepseek-connect').click();
    await a.page.getByTestId('novice-deepseek-notice').waitFor({ timeout: 30_000 });
    await a.page.waitForFunction(
      () => document.querySelector('[data-testid="novice-ready-banner"]')?.getAttribute('data-ready') === 'true',
      undefined,
      { timeout: 30_000 },
    );

    expect(await a.page.getByTestId('novice-ready-banner').innerText()).toContain('环境已就绪，AI 已连接');
    expect(await a.page.getByTestId('novice-deepseek-connected').innerText()).toContain('DeepSeek（deepseek-chat）已连接');
    expect(await a.page.getByTestId('novice-deepseek-connected').innerText()).toContain('7788');
    expect(await a.page.getByTestId('novice-deepseek-key').inputValue()).toBe('');

    const aiAfter = await a.page.evaluate(() =>
      (window as unknown as { studio: { getAiSettings: () => Promise<{ defaultExecutor?: string }> } }).studio.getAiSettings(),
    );
    expect(aiAfter.defaultExecutor).toMatch(/^api:deepseek_/);

    // 核验磁盘记录文件与 ADR 0005 事件日志（events.jsonl）绝不含明文密钥，且断言实际扫描文件数 > 0
    const walkDisk = (dir: string): string[] =>
      fs.existsSync(dir)
        ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walkDisk(path.join(dir, e.name)) : [path.join(dir, e.name)]))
        : [];
    const recordFiles = walkDisk(path.join(data, 'records'));
    const eventsLogPath = path.join(data, 'events.jsonl');
    const scannedFiles = [...recordFiles, ...(fs.existsSync(eventsLogPath) ? [eventsLogPath] : [])];
    expect(recordFiles.length).toBeGreaterThan(0);
    expect(fs.existsSync(eventsLogPath)).toBe(true);
    expect(scannedFiles.length).toBeGreaterThan(0);
    for (const f of scannedFiles) {
      const raw = fs.readFileSync(f, 'utf8');
      expect(raw, f).not.toContain(GOOD_KEY);
      expect(raw, f).not.toContain(BAD_KEY);
    }

    // 4. 本地月度预算保护：核验诚实声明 → 非法输入报错且不丢失输入 → 开启并保存 → 刷新后持久化生效
    const disclosureText = await a.page.getByTestId('budget-honesty-disclosure').innerText();
    expect(disclosureText).toContain('本地客户端');
    expect(disclosureText).toContain('官方最终账单');

    await a.page.getByTestId('budget-limit-cny').fill('0');
    await a.page.getByTestId('budget-save-button').click();
    await a.page.getByTestId('budget-save-error').waitFor();
    expect(await a.page.getByTestId('budget-limit-cny').inputValue()).toBe('0');

    await a.page.getByTestId('budget-enabled-toggle').check();
    await a.page.getByTestId('budget-limit-cny').fill('58.5');
    await a.page.getByTestId('budget-limit-requests').fill('200');
    await a.page.getByTestId('budget-save-button').click();
    await a.page.getByTestId('budget-save-notice').waitFor();

    // 触发刷新核验持久化生效
    await a.page.getByTestId('novice-refresh-env').click();
    await a.page.waitForFunction(() => !(document.querySelector('[data-testid="novice-refresh-env"]') as HTMLButtonElement | null)?.disabled);
    expect(await a.page.getByTestId('budget-enabled-toggle').isChecked()).toBe(true);
    expect(await a.page.getByTestId('budget-limit-cny').inputValue()).toBe('58.5');
    expect(await a.page.getByTestId('budget-limit-requests').inputValue()).toBe('200');

    // 5. 展开折叠的高级 AI 区并跳转设置页 → 验证默认执行者与复用的预算卡片一致
    const advOpenBefore = await a.page.getByTestId('novice-advanced-ai').evaluate((el) => (el as HTMLDetailsElement).open);
    expect(advOpenBefore).toBe(false);
    await a.page.locator('[data-testid="novice-advanced-ai"] > summary').click();
    await a.page.getByTestId('novice-open-advanced-settings').click();
    await a.page.getByTestId('settings-page').waitFor();
    expect(await a.page.getByTestId('tab-settings-ai').getAttribute('aria-selected')).toBe('true');
    await a.page.waitForFunction(
      (expectedExec) =>
        (document.querySelector('[data-testid="global-role-executor"]') as HTMLSelectElement | null)?.value === expectedExec,
      aiAfter.defaultExecutor,
    );
    expect(await a.page.getByTestId('global-role-executor').inputValue()).toBe(aiAfter.defaultExecutor);
    expect(await a.page.getByTestId('global-role-executor').inputValue()).toMatch(/^api:deepseek_/);
    expect(await a.page.getByTestId('budget-enabled-toggle').isChecked()).toBe(true);
    expect(await a.page.getByTestId('budget-limit-cny').inputValue()).toBe('58.5');
    expect(await a.page.getByTestId('budget-honesty-disclosure').innerText()).toContain('官方最终账单');

    // 6. 回到新手引导页并点击「切换到专业工作台」平滑返回 workbench
    await a.page.getByTestId('nav-novice-setup').click();
    await a.page.getByTestId('novice-setup-page').waitFor();
    await a.page.getByTestId('novice-switch-pro').click();
    await a.page.getByTestId('workbench').waitFor();
  });
});

describe('阶段 N2B：6 步建站需求向导、开源模板画廊与默认入口切换（E2E）', () => {
  it('右上角 novice / pro 入口模式双向切换并在重启应用后持久化生效', async () => {
    const data = mk('n2b-entry-mode-e2e');

    // 1. 首次启动默认模式为 novice，切换至 pro 并持久化
    const a = await launch(data);
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await a.page.getByTestId('env-onboarding').waitFor();
    await a.page.getByTestId('onboarding-continue').click();
    await a.page.getByTestId('workbench').waitFor();

    expect(await a.page.getByTestId('entry-mode-switcher').getAttribute('data-mode')).toBe('novice');
    expect(await a.page.getByTestId('workbench-novice-entry').isVisible()).toBe(true);

    await a.page.getByTestId('entry-mode-pro').click();
    await a.page.waitForFunction(
      () => document.querySelector('[data-testid="entry-mode-switcher"]')?.getAttribute('data-mode') === 'pro',
    );
    expect(await a.page.getByTestId('workbench-novice-entry').count()).toBe(0);
    await a.app.close();

    // 2. 重启后保持 pro，再切回 novice 进入需求向导并验证再次重启保持 novice
    const b = await launch(data);
    await b.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await b.page.getByTestId('workbench').waitFor();
    await b.page.waitForFunction(
      () => document.querySelector('[data-testid="entry-mode-switcher"]')?.getAttribute('data-mode') === 'pro',
    );

    await b.page.getByTestId('entry-mode-novice').click();
    await b.page.getByTestId('novice-wizard-page').waitFor();
    expect(await b.page.getByTestId('entry-mode-switcher').getAttribute('data-mode')).toBe('novice');
    await b.app.close();

    const c = await launch(data);
    await c.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await c.page.getByTestId('workbench').waitFor();
    await c.page.waitForFunction(
      () => document.querySelector('[data-testid="entry-mode-switcher"]')?.getAttribute('data-mode') === 'novice',
    );
    expect(await c.page.getByTestId('workbench-novice-entry').isVisible()).toBe(true);
  });

  it('Wave 3 向导离开前可继续编辑、放弃或保存', async () => {
    const data = mk('n2b-wizard-e2e');
    const proj = gitProject('n2b-photo-studio', { 'README.md': '# Photo Studio\n' });

    const a = await launch(data);
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await a.page.getByTestId('env-onboarding').waitFor();
    await a.page.getByTestId('onboarding-continue').click();
    await a.page.getByTestId('workbench').waitFor();

    // 通过侧栏进入需求向导，无项目时展示友好引导（无手填路径框），通过系统对话框选项目
    await a.page.getByTestId('nav-novice-wizard').click();
    await a.page.getByTestId('wizard-no-project').waitFor();
    await stubDialog(a.app, proj);
    await a.page.getByTestId('wizard-choose-project').click();
    await a.page.getByTestId('wizard-panel-1').waitFor();

    const byId = (id: string) => a.page.getByTestId(id);
    const name = byId('step1-site-name');
    const canUnload = () => a.page.evaluate(() =>
      window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
    expect(await canUnload()).toBe(true);
    await name.fill('未保存的网站');
    expect(await canUnload()).toBe(false);
    for (const id of ['wizard-back-setup', 'wizard-choose-other-project', 'nav-open-project', 'nav-settings']) {
      await byId(id).click();
      await byId('wizard-dirty-stay').click();
      expect(await name.inputValue()).toBe('未保存的网站');
    }
    await byId('nav-workbench').click();
    await byId('wizard-dirty-guard').waitFor({ timeout: 3000 });
    await byId('wizard-dirty-stay').click();
    expect(await name.inputValue()).toBe('未保存的网站');
    await byId('entry-mode-pro').click();
    await byId('wizard-dirty-discard-leave').click();
    await byId('workbench').waitFor();
    await byId('nav-novice-wizard').click();
    expect(await name.inputValue()).not.toBe('未保存的网站');
    const invalid = '字'.repeat(121);
    await name.fill(invalid);
    await byId('wizard-open-project-board').click();
    await byId('wizard-dirty-save-leave').click();
    await byId('wizard-error').waitFor();
    expect(await name.inputValue()).toBe(invalid);
    await byId('wizard-dirty-stay').click();
    await name.fill('保存的网站');
    await byId('nav-workbench').click();
    await byId('wizard-dirty-save-leave').click();
    await byId('workbench').waitFor();
    await byId('nav-novice-wizard').click();
    expect(await name.inputValue()).toBe('保存的网站');
    expect(await canUnload()).toBe(true);
    const other = gitProject('w3-other', { 'README.md': '# Other' });
    await stubDialog(a.app, other);
    await byId('wizard-choose-other-project').click();
    const select = byId('wizard-project-select');
    await select.waitFor();
    await a.page.waitForFunction(() => document.querySelector<HTMLInputElement>('[data-testid="step1-site-name"]')?.value === '');
    const current = await select.inputValue();
    const target = await select.locator('option').evaluateAll((items, id) =>
      items.map((item) => (item as HTMLOptionElement).value).find((value) => value !== id)!, current);
    await name.fill('另一个项目');
    await select.selectOption(target);
    await byId('wizard-dirty-stay').click();
    expect(await select.inputValue()).toBe(current);
    expect(await name.inputValue()).toBe('另一个项目');
    await select.selectOption(target);
    await byId('wizard-dirty-discard-leave').click();
    expect(await name.inputValue()).toBe('保存的网站');
    await select.selectOption(current);
    expect(await name.inputValue()).toBe('');
  });

  it('6 步需求向导全流程：选项目 → 填 Step 1–5 + 模板画廊双端预览选 MIT 模板 → Step 6 清零阻断并冻结落盘 spec.v1.0.{json,md}', async () => {
    const data = mk('n2b-wizard-e2e');
    const proj = gitProject('n2b-photo-studio', { 'README.md': '# Photo Studio\n' });

    const a = await launch(data);
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await a.page.getByTestId('env-onboarding').waitFor();
    await a.page.getByTestId('onboarding-continue').click();
    await a.page.getByTestId('workbench').waitFor();

    // 通过侧栏进入需求向导，无项目时展示友好引导（无手填路径框），通过系统对话框选项目
    await a.page.getByTestId('nav-novice-wizard').click();
    await a.page.getByTestId('wizard-no-project').waitFor();
    await stubDialog(a.app, proj);
    await a.page.getByTestId('wizard-choose-project').click();
    await a.page.getByTestId('wizard-panel-1').waitFor();

    // Step 1：初衷与定位
    await a.page.getByTestId('step1-site-name').fill('光影瞬间摄影馆');
    await a.page.getByTestId('step1-site-type').selectOption('portfolio');
    await a.page.getByTestId('step1-positioning').fill('面向城市独立人像客户的极简摄影作品集与预约咨询官网');
    await a.page.getByTestId('step1-core-goals').fill('展示精选摄影作品\n收集潜在客户拍摄咨询');
    await a.page.getByTestId('step1-target-visitors').fill('有个人写真与商业人像需求的客户');
    await a.page.getByTestId('wizard-next').click();
    await a.page.getByTestId('wizard-panel-2').waitFor();

    // Step 2：角色与流程
    await a.page.getByTestId('step2-visitor-roles').fill('潜在拍摄客户\n品牌合作方');
    await a.page.getByTestId('step2-core-journey').fill('首页浏览精选画廊 → 查看价格与简介 → 进入联系页提交预约咨询');
    await a.page.getByTestId('step2-contact-enabled').check();
    await a.page.getByTestId('step2-contact-delivery').fill('通过 Formspree 表单网关转发至摄影师邮箱（https://formspree.io/f/mphotodemo）');
    await a.page.getByTestId('step2-transactions-admin').check();
    await a.page.getByTestId('step2-scope-reminder').waitFor();
    await a.page.getByTestId('wizard-next').click();
    await a.page.getByTestId('wizard-panel-3').waitFor();

    // Step 3：页面与功能边界
    await a.page.getByTestId('step3-pages').fill('首页画廊\n作品详情\n关于摄影师\n预约与联系');
    await a.page.getByTestId('step3-must-have').fill('自适应大图作品画廊\n拍摄套餐价格说明\n留言咨询表单');
    await a.page.getByTestId('step3-out-of-scope').fill('在线支付与购物车\n会员登录后台');
    await a.page.getByTestId('wizard-next').click();
    await a.page.getByTestId('wizard-panel-4').waitFor();

    // Step 4：视觉风格 + 合规开源模板画廊（筛选 + 桌面/手机预览切换 + 选用 MIT 模板）
    await a.page.getByTestId('step4-visual-style').fill('暗黑极简杂志画廊风格');
    await a.page.getByTestId('step4-color-tone').selectOption('dark');
    await a.page.getByTestId('template-gallery').waitFor();
    await a.page.getByTestId('template-filter-portfolio').click();
    await a.page.getByTestId('template-card-astro-portfolio-minimal').waitFor();
    expect(await a.page.getByTestId('template-license-astro-portfolio-minimal').innerText()).toBe('MIT');

    await a.page.getByTestId('preview-mode-mobile').click();
    expect(await a.page.getByTestId('template-preview-frame').getAttribute('data-viewport')).toBe('mobile');
    await a.page.getByTestId('preview-nav-mobile').waitFor();

    await a.page.getByTestId('preview-mode-desktop').click();
    expect(await a.page.getByTestId('template-preview-frame').getAttribute('data-viewport')).toBe('desktop');
    await a.page.getByTestId('preview-nav-desktop').waitFor();

    await a.page.getByTestId('template-select-astro-portfolio-minimal').click();
    await a.page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="template-card-astro-portfolio-minimal"]')
          ?.getAttribute('data-selected') === 'true',
    );
    await a.page.getByTestId('wizard-next').click();
    await a.page.getByTestId('wizard-panel-5').waitFor();

    // Step 5：上线偏好
    await a.page.getByTestId('step5-mainland-concern').check();
    await a.page.getByTestId('wizard-next').click();
    await a.page.getByTestId('wizard-panel-6').waitFor();

    // Step 6：业务方案卡 — 未确认假设时冻结按钮禁用，确认全部假设后解锁并成功冻结落盘
    await a.page.getByTestId('business-plan-card').waitFor();
    await a.page.getByTestId('plan-blocking-issues').waitFor();
    expect(await a.page.getByTestId('freeze-spec-button').isDisabled()).toBe(true);
    const risksText = await a.page.getByTestId('plan-risks-boundaries').innerText();
    expect(risksText).toContain('N1–N4');
    expect(risksText).toContain('Formspree');
    expect(risksText).toContain('ICP 备案');

    await a.page.getByTestId('assumption-check-A1').check();
    await a.page.waitForFunction(
      () => !(document.querySelector('[data-testid="assumption-check-A2"]') as HTMLInputElement | null)?.disabled,
    );
    await a.page.getByTestId('assumption-check-A2').check();
    await a.page.waitForFunction(
      () => !(document.querySelector('[data-testid="freeze-spec-button"]') as HTMLButtonElement | null)?.disabled,
    );

    await a.page.getByTestId('freeze-spec-button').click();
    await a.page.getByTestId('plan-frozen-summary').waitFor();
    expect(await a.page.getByTestId('frozen-version').innerText()).toBe('v1.0');
    expect(await a.page.getByTestId('frozen-json-rel').innerText()).toBe('docs/requirements/spec.v1.0.json');
    expect(await a.page.getByTestId('frozen-md-rel').innerText()).toBe('docs/requirements/spec.v1.0.md');

    const uiJsonSha = (await a.page.getByTestId('frozen-json-sha').innerText()).trim();
    const uiMdSha = (await a.page.getByTestId('frozen-md-sha').innerText()).trim();
    const diskJsonPath = path.join(proj, 'docs', 'requirements', 'spec.v1.0.json');
    const diskMdPath = path.join(proj, 'docs', 'requirements', 'spec.v1.0.md');
    expect(fs.existsSync(diskJsonPath)).toBe(true);
    expect(fs.existsSync(diskMdPath)).toBe(true);

    const diskJsonSha = nodeCrypto.createHash('sha256').update(fs.readFileSync(diskJsonPath)).digest('hex');
    const diskMdSha = nodeCrypto.createHash('sha256').update(fs.readFileSync(diskMdPath)).digest('hex');
    expect(diskJsonSha).toBe(uiJsonSha);
    expect(diskMdSha).toBe(uiMdSha);
    expect(fs.readFileSync(diskMdPath, 'utf8')).toContain('光影瞬间摄影馆');
    expect(fs.readFileSync(diskMdPath, 'utf8')).toContain('The Astro Contributors');

    // 验证「开启修订模式」解锁回草稿且不破坏已冻结的 v1.0 文件
    await a.page.getByTestId('reopen-revision-button').click();
    await a.page.getByTestId('freeze-spec-button').waitFor();
    expect(nodeCrypto.createHash('sha256').update(fs.readFileSync(diskJsonPath)).digest('hex')).toBe(diskJsonSha);
  });
});

describe('阶段 N3B：新手站点 Demo 工作台、点选批注、对比回滚与双轨验收（E2E）', () => {
  it('已冻结 spec.v1.0.json 项目完整闭环：Demo 1 初始化 → 127.0.0.1 预览双端切换 → 点选批注生成真实 Task → 推进 Demo 2/3 → 双轨验收门禁 → 快照真实无损回滚', async () => {
    const data = mk('n3b-demo-studio-e2e');
    const now = new Date('2026-12-23T12:00:00.000Z');
    let draft = createDefaultRequirementDraft(now);
    draft = applyRequirementDraftPatch(
      draft,
      validateRequirementDraftPatch({
        currentStep: 6,
        step1: {
          siteName: '光影瞬间摄影馆',
          oneLinePositioning: '面向城市独立人像客户的极简摄影作品集与预约咨询官网',
          siteType: 'portfolio',
          coreGoals: ['展示精选摄影作品', '收集潜在客户拍摄咨询'],
          targetVisitors: '有个人写真与商业人像需求的客户',
          successCriteria: '手机与电脑排版清晰，访客可顺利发送咨询留言',
        },
        step2: {
          visitorRoles: ['潜在拍摄客户', '合作造型师'],
          primaryDevices: ['mobile', 'desktop'],
          coreUserJourney: '首页浏览精选画廊 → 查看价格与简介 → 进入联系页提交预约咨询',
          contactFormEnabled: true,
          contactFormDelivery: '通过 Formspree 表单网关转发至摄影师邮箱（https://formspree.io/f/mphotodemo）',
          involvesTransactionsOrAdmin: false,
        },
        step3: {
          pages: ['首页画廊', '作品详情', '关于摄影师', '预约与联系'],
          mustHaveFeatures: ['自适应大图作品画廊', '拍摄套餐价格说明', '留言咨询表单'],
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
          customDomainPlan: 'buy_later',
          mainlandChinaAccessConcern: true,
        },
        step6: {
          assumptions: [
            { id: 'A1', statement: '首期聚焦展示型官网与留言表单', confirmed: true },
            { id: 'A2', statement: '默认 Cloudflare Pages + ZIP 静态导出保底', confirmed: true },
          ],
        },
      }),
      now,
    );
    const tpl = findNoviceTemplate('astro-portfolio-minimal')!;
    const renderedSpec = renderFrozenSpec(draft, tpl, {
      version: 'v1.0',
      frozenAt: now.toISOString(),
    });

    const proj = gitProject('n3b-photo-studio', {
      'README.md': '# Photo Studio\n',
      'docs/requirements/spec.v1.0.json': renderedSpec.jsonText,
      'docs/requirements/spec.v1.0.md': renderedSpec.mdText,
    });

    const a = await launch(data);
    await a.page.getByRole('button', { name: '暂不同意，先看看' }).click();
    await a.page.getByTestId('env-onboarding').waitFor();
    await a.page.getByTestId('onboarding-continue').click();
    await a.page.getByTestId('workbench').waitFor();

    // 1. 侧栏进入站点 Demo 工作台：无项目态零手填路径框，通过系统对话框打开已冻结项目
    await a.page.getByTestId('nav-novice-demo').click();
    await a.page.getByTestId('demo-no-project').waitFor();
    expect(await a.page.locator('[data-testid="demo-no-project"] input').count()).toBe(0);
    await stubDialog(a.app, proj);
    await a.page.getByTestId('demo-choose-project').click();
    await a.page.getByTestId('demo-bootstrap-btn').waitFor();

    // 2. 初始化 Demo 1 并校验三级诚实标签
    await a.page.getByTestId('demo-bootstrap-btn').click();
    await a.page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="demo-honesty-header"]')
          ?.getAttribute('data-stage') === 'demo_1_visual',
    );
    expect(await a.page.getByTestId('demo-honesty-badge').innerText()).toBe('【视觉效果稿】');
    expect(await a.page.getByTestId('demo-stage-title').innerText()).toContain('Demo 1');

    // 3. 启动 127.0.0.1 受控预览并校验 iframe 最小 sandbox 权限与桌面/手机视口切换
    await a.page.getByTestId('demo-start-preview').click();
    await a.page.getByTestId('demo-preview-iframe').waitFor();
    const iframeSrc = await a.page.getByTestId('demo-preview-iframe').getAttribute('src');
    expect(iframeSrc).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/?$/);
    expect(await a.page.getByTestId('demo-preview-iframe').getAttribute('sandbox')).toBe(
      'allow-scripts allow-forms',
    );

    // 验证 iframe 内页面真实加载成功（受 CSP frame-src http://127.0.0.1:* 放行）
    const previewFrame = a.page.frameLocator('[data-testid="demo-preview-iframe"]');
    await previewFrame.locator('h1').waitFor({ timeout: 15_000 });
    expect(await previewFrame.locator('h1').innerText()).toContain('光影瞬间摄影馆');

    // 切换手机端与桌面端视口
    await a.page.getByTestId('demo-viewport-mobile').click();
    expect(await a.page.getByTestId('demo-preview-stage').getAttribute('data-viewport')).toBe('mobile');
    await a.page.getByTestId('demo-viewport-desktop').click();
    expect(await a.page.getByTestId('demo-preview-stage').getAttribute('data-viewport')).toBe('desktop');

    // 4. 开启点选批注模式，点击透明覆盖层并提交批注，验证生成真实标准 Task 并可跳转查看
    await a.page.getByTestId('demo-pin-mode-toggle').click();
    await a.page.getByTestId('demo-pin-overlay').waitFor();
    await a.page.getByTestId('demo-pin-overlay').click({ position: { x: 160, y: 120 } });
    await a.page.getByTestId('demo-pin-marker').waitFor();
    await a.page.getByTestId('demo-annotation-bubble').waitFor();
    await a.page.getByTestId('demo-selector-preset-h1').click();
    await a.page.getByTestId('demo-annotation-comment').fill('把主标题文字加大一点并保留暗黑极简质感');
    await a.page.getByTestId('demo-annotation-submit').click();

    await a.page.getByTestId('demo-annotation-created').waitFor();
    const createdTaskId = (await a.page.getByTestId('demo-created-task-id').innerText()).trim();
    expect(createdTaskId.length).toBeGreaterThan(0);
    expect(await a.page.getByTestId('demo-annotations-list').innerText()).toContain(createdTaskId);

    // 一键跳转至专业工作台任务页核实任务已真实落盘，再返回站点 Demo 工作台
    await a.page.getByTestId('demo-open-linked-task').click();
    await a.page.getByTestId('task-page').waitFor();
    expect(await a.page.getByTestId('task-page').innerText()).toContain('把主标题文字加大一点');
    await a.page.getByTestId('nav-novice-demo').click();
    await a.page.getByTestId('demo-advance-stage-btn').waitFor();

    // 5. 推进至 Demo 2 与 Demo 3
    await a.page.getByTestId('demo-advance-stage-btn').click();
    await a.page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="demo-honesty-header"]')
          ?.getAttribute('data-stage') === 'demo_2_interactive',
    );
    expect(await a.page.getByTestId('demo-honesty-badge').innerText()).toBe('【交互演示稿】');

    await a.page.getByTestId('demo-advance-stage-btn').click();
    await a.page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="demo-honesty-header"]')
          ?.getAttribute('data-stage') === 'demo_3_candidate',
    );
    expect(await a.page.getByTestId('demo-honesty-badge').innerText()).toBe('【真实预览稿】');
    await a.page.getByTestId('demo-stage-max-badge').waitFor();

    // 6. 触发双轨验收并验证机器/用户双轨门禁（含留言表单诚实提醒与未解决批注锁死发布）
    await a.page.getByTestId('demo-run-machine-acceptance').click();
    await a.page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="demo-machine-status"]');
      const st = el?.getAttribute('data-status');
      return st === 'passed' || st === 'failed';
    }, undefined, { timeout: 30_000 });

    expect(await a.page.getByTestId('demo-contact-honesty-reminder').innerText()).toContain(
      '需上线后外网实测真实邮箱收信',
    );
    await a.page.getByTestId('demo-user-check-layoutResponsive').check();
    await a.page.waitForFunction(
      () => !(document.querySelector('[data-testid="demo-user-check-coreFlow"]') as HTMLInputElement | null)?.disabled,
    );
    await a.page.getByTestId('demo-user-check-coreFlow').check();
    await a.page.waitForFunction(
      () => !(document.querySelector('[data-testid="demo-user-check-copyAndAssets"]') as HTMLInputElement | null)?.disabled,
    );
    await a.page.getByTestId('demo-user-check-copyAndAssets').check();

    // 存在未解决批注时「批注落实」勾选框保持禁用，发布按钮被双轨门禁强锁
    expect(await a.page.getByTestId('demo-user-check-annotationsResolved').isDisabled()).toBe(true);
    expect(await a.page.getByTestId('demo-publish-btn').isDisabled()).toBe(true);
    await a.page.getByTestId('demo-publish-blockers').waitFor();

    // 7. 执行前后对比卡「恢复上一版」二次确认并验证真实 Git 无损回滚生效
    const preRevertHead = git(proj, 'rev-parse', 'HEAD').toString('utf8').trim();
    await a.page.getByTestId('demo-revert-trigger').click();
    await a.page.getByTestId('demo-revert-confirm-panel').waitFor();
    await a.page.getByTestId('demo-revert-confirm').click();
    await a.page.getByTestId('demo-revert-result').waitFor({ timeout: 20_000 });

    const postRevertHead = git(proj, 'rev-parse', 'HEAD').toString('utf8').trim();
    expect(postRevertHead).not.toBe(preRevertHead);
    expect((await a.page.getByTestId('demo-revert-new-sha').innerText()).trim()).toBe(
      postRevertHead.slice(0, 7),
    );
    await a.page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="demo-honesty-header"]')
          ?.getAttribute('data-stage') === 'demo_2_interactive',
    );
  }, 120_000);
});

describe('阶段 N4B：新手受控发布工作台、Pre-flight、静态 ZIP 导出、release Tag 与 code_tag 回退（E2E）', () => {
  it('冻结规格 → Demo 3 双轨验收解锁 → 直达受控发布工作台 → Pre-flight 全绿 → 域名解析指引 → 静态 ZIP 导出与 release-v1.0-1 Tag → code_tag 无损回退重锁发布', async () => {
    const data = mk('data-n4b');
    const zipOutDir = mk('n4b-zip-out');
    const zipTargetPath = path.join(zipOutDir, 'photo-studio-release-v1.0-1.zip');

    const { createDefaultRequirementDraft, applyRequirementDraftPatch, validateRequirementDraftPatch, renderFrozenSpec } =
      await import('../src/core/novice/requirements-schema.js');
    const { findNoviceTemplate } = await import('../src/core/novice/template-catalog.js');
    const now = new Date('2026-12-24T01:20:00.000Z');
    const draft = applyRequirementDraftPatch(
      createDefaultRequirementDraft(now),
      validateRequirementDraftPatch({
        currentStep: 6,
        step1: {
          siteName: '星辰纪实摄影馆',
          oneLinePositioning: '为都市独立客户呈现极简纪实摄影作品集与清晰档期预约咨询',
          siteType: 'portfolio',
          coreGoals: ['展示精选人像与婚礼作品集', '提供透明价目与留言咨询入口'],
          targetVisitors: '计划预约写真或婚礼纪实拍摄的客户',
          successCriteria: '手机与桌面访问顺畅，访客可成功浏览并发送咨询',
        },
        step2: {
          visitorRoles: ['普通访客', '预约咨询客户'],
          primaryDevices: ['mobile', 'desktop'],
          coreUserJourney: '首页浏览精选画廊 → 查看拍摄套餐 → 填写留言表单咨询档期',
          contactFormEnabled: true,
          contactFormDelivery: '通过 Formspree 转发至 studio@example.com（https://formspree.io/f/mphotodemo）',
          involvesTransactionsOrAdmin: false,
        },
        step3: {
          pages: ['首页画廊', '作品详情', '拍摄套餐', '联系咨询'],
          mustHaveFeatures: ['自适应大图作品网格', '透明拍摄套餐说明', '留言咨询表单'],
          outOfScope: ['在线支付与购物车'],
          acceptanceChecklist: ['双端自适应无遮挡', '保留开源 LICENSE'],
        },
        step4: {
          visualStyle: '暗黑极简画廊风',
          colorTone: 'dark',
          templateId: 'astro-portfolio-minimal',
          copyAssetsStatus: 'ready',
          imageAssetsStatus: 'partial',
        },
        step5: {
          deployPlatform: 'cloudflare_pages',
          staticZipFallback: true,
          customDomainPlan: 'have_domain',
          customDomainName: 'www.star-photo.example',
          mainlandChinaAccessConcern: true,
          privacyAndDataNote: '本站仅在访客主动提交档期留言时处理联系信息',
        },
        step6: {
          assumptions: [
            { id: 'A1', statement: '首期交付纯静态展示站与外部表单转发', confirmed: true },
            { id: 'A2', statement: '默认 Cloudflare Pages + 纯静态 ZIP 导出保底', confirmed: true },
          ],
        },
      }),
      now,
    );
    const tpl = findNoviceTemplate('astro-portfolio-minimal')!;
    const renderedSpec = renderFrozenSpec(draft, tpl, {
      version: 'v1.0',
      frozenAt: now.toISOString(),
    });

    const proj = gitProject('n4b-photo-studio', {
      'README.md': '# Star Photo Studio\n',
      'docs/requirements/spec.v1.0.json': renderedSpec.jsonText,
      'docs/requirements/spec.v1.0.md': renderedSpec.mdText,
    });

    const a = await launch(data);
    // 先同意首次外发说明，再进入工作台
    await a.page.getByRole('button', { name: '我了解了，同意' }).click();
    await a.page.getByTestId('env-onboarding').waitFor();
    await a.page.getByTestId('onboarding-continue').click();
    await a.page.getByTestId('workbench').waitFor();

    // 1. 进入站点 Demo 工作台打开项目，直接推进至 Demo 3 发布候选稿
    await a.page.getByTestId('nav-novice-demo').click();
    await a.page.getByTestId('demo-no-project').waitFor();
    await stubDialog(a.app, proj);
    await a.page.getByTestId('demo-choose-project').click();
    await a.page.getByTestId('demo-bootstrap-btn').waitFor();

    await a.page.getByTestId('demo-bootstrap-btn').click();
    await a.page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="demo-honesty-header"]')
          ?.getAttribute('data-stage') === 'demo_1_visual',
    );
    await a.page.getByTestId('demo-advance-stage-btn').click();
    await a.page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="demo-honesty-header"]')
          ?.getAttribute('data-stage') === 'demo_2_interactive',
    );
    await a.page.getByTestId('demo-advance-stage-btn').click();
    await a.page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="demo-honesty-header"]')
          ?.getAttribute('data-stage') === 'demo_3_candidate',
    );

    // 2. 运行双轨阶段验收（机器轨通过 + 勾选全部 4 项业务体验确认）解锁发布
    await a.page.getByTestId('demo-run-machine-acceptance').click();
    await a.page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="demo-machine-status"]')
          ?.getAttribute('data-status') === 'passed',
      undefined,
      { timeout: 30_000 },
    );
    for (const key of ['layoutResponsive', 'coreFlow', 'copyAndAssets', 'annotationsResolved']) {
      const box = a.page.getByTestId(`demo-user-check-${key}`);
      await a.page.waitForFunction(
        (tid) => !(document.querySelector(`[data-testid="${tid}"]`) as HTMLInputElement | null)?.disabled,
        `demo-user-check-${key}`,
      );
      await box.check();
    }
    await a.page.waitForFunction(
      () => !(document.querySelector('[data-testid="demo-publish-btn"]') as HTMLButtonElement | null)?.disabled,
    );

    // 3. 点击「进入发布准备（N4）」直达受控发布工作台
    // 在本次独立 Electron 进程中提供虚拟账户并截断部署 IPC，绝不取用真实凭证或发包。
    const account = 'a'.repeat(32);
    await a.app.evaluate(({ ipcMain }, accountId) => {
      const channel = 'novice:publishRunPreflight';
      const preflight = (ipcMain as any)._invokeHandlers.get(channel);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (event, ...args) => {
        const result = await preflight(event, ...args);
        result.state.cloudflareConfig = {
          ...result.state.cloudflareConfig, accountId, projectName: 'star-photo-site',
          configured: true, available: true, hasToken: true,
        };
        return result;
      });
      ipcMain.removeHandler('novice:publishDeployCloudflare');
      ipcMain.handle('novice:publishDeployCloudflare', (_event, _projectId, input) => {
        (globalThis as any).__deploymentConfirmation = input;
        throw new Error('已拦截测试部署');
      });
    }, account);
    await a.page.getByTestId('demo-publish-btn').click();
    await a.page.getByTestId('novice-publish-page').waitFor();
    await a.page.getByTestId('publish-gate-unlocked').waitFor();

    // 4. 运行 Pre-flight 预检全绿，校验表单上线实测提醒、合规分流指引与四维回退渲染
    await a.page.getByTestId('publish-run-preflight').click();
    await a.page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="publish-preflight-status"]')
          ?.getAttribute('data-status') === 'ready',
      undefined,
      { timeout: 20_000 },
    );
    await a.page.getByTestId('publish-postlaunch-email-note').waitFor();
    await a.page.getByTestId('publish-compliance-route-overseas_edge').waitFor();
    await a.page.getByTestId('publish-compliance-route-mainland_china_hosting').waitFor();
    for (const dim of ['code_tag', 'edge_deployment', 'data_backup', 'external_irreversible']) {
      await a.page.getByTestId(`publish-revert-dim-${dim}`).waitFor();
    }

    // 5. 填写 Pages 项目名与自定义域名，保存并验证 CNAME 解析指引表且零虚假 <progress>
    const releaseHeadSha = git(proj, 'rev-parse', 'HEAD').toString('utf8').trim();
    await a.page.getByTestId('publish-cf-account-input').fill(account);
    await a.page.getByTestId('publish-cf-project-input').fill('star-photo-site');
    await a.page.getByTestId('publish-cf-deploy-trigger').click();
    expect(await a.page.getByTestId('publish-cf-confirm-account').innerText()).toBe(account);
    expect(await a.page.getByTestId('publish-cf-confirm-target').innerText()).toBe('star-photo-site');
    expect(await a.page.getByTestId('publish-cf-confirm-version').innerText()).toBe(releaseHeadSha.slice(0, 7));
    await a.page.getByTestId('publish-cf-confirm-checkbox').check();
    await a.page.getByTestId('publish-cf-confirm-btn').click();
    await a.page.getByText(/已拦截测试部署/).waitFor();
    expect(await a.app.evaluate(() => (globalThis as any).__deploymentConfirmation)).toMatchObject({
      confirmDeploy: true, expectedAccountId: account, expectedProjectName: 'star-photo-site', expectedCommitSha: releaseHeadSha,
    });
    await a.page.getByTestId('publish-domain-input').fill('www.star-photo.example');
    await a.page.getByTestId('publish-save-domain-btn').click();
    await a.page.getByTestId('publish-dns-guide-table').waitFor();
    expect(await a.page.getByTestId('publish-dns-guide-table').innerText()).toContain(
      'star-photo-site.pages.dev',
    );
    expect(await a.page.locator('[data-testid="publish-dns-card"] progress').count()).toBe(0);

    // 6. 桩接主进程 dialog.showSaveDialog 导出纯静态 ZIP 至项目外临时目录，验证磁盘 .zip 与 release-v1.0-1 Git Tag
    await a.app.evaluate(({ dialog }, targetPath) => {
      dialog.showSaveDialog = (async () => ({
        canceled: false,
        filePath: targetPath,
      })) as unknown as typeof dialog.showSaveDialog;
    }, zipTargetPath);

    const indexAtRelease = fs.readFileSync(path.join(proj, 'index.html'), 'utf8');

    await a.page.getByTestId('publish-export-zip-btn').click();
    await a.page.getByTestId('publish-zip-result').waitFor({ timeout: 20_000 });
    expect((await a.page.getByTestId('publish-zip-archive-name').innerText()).trim()).toBe(
      'photo-studio-release-v1.0-1.zip',
    );
    expect((await a.page.getByTestId('publish-zip-release-tag').innerText()).trim()).toBe(
      'release-v1.0-1',
    );
    // 严格核验零宿主绝对路径暴露在 ZIP 导出回执中
    expect(await a.page.getByTestId('publish-zip-result').innerText()).not.toContain(zipOutDir);
    // 核验真实磁盘 ZIP 产物存在且为合法 PKZIP
    expect(fs.existsSync(zipTargetPath)).toBe(true);
    const zipHeadBytes = fs.readFileSync(zipTargetPath).subarray(0, 2).toString('ascii');
    expect(zipHeadBytes).toBe('PK');
    // 核验项目仓库新增 release-v1.0-1 Git Tag 指向 releaseHeadSha
    expect(git(proj, 'tag', '--list', 'release-v*').toString('utf8').trim()).toBe('release-v1.0-1');
    expect(git(proj, 'rev-parse', 'release-v1.0-1^{commit}').toString('utf8').trim()).toBe(
      releaseHeadSha,
    );

    // 7. 向项目仓库提交一处新改动，再经 code_tag 二次确认无损回退至 release-v1.0-1，验证恢复且发布门禁重锁
    const editedIndex = indexAtRelease.replace('星辰纪实摄影馆', '星辰纪实摄影馆 · 临时改动版');
    fs.writeFileSync(path.join(proj, 'index.html'), editedIndex, 'utf8');
    git(proj, 'add', 'index.html');
    git(proj, 'commit', '-m', 'post-release edit before rollback');
    const headAfterEdit = git(proj, 'rev-parse', 'HEAD').toString('utf8').trim();
    expect(headAfterEdit).not.toBe(releaseHeadSha);

    await a.page.getByTestId('publish-rollback-code-trigger-release-v1.0-1').click();
    await a.page.getByTestId('publish-rollback-confirm-panel').waitFor();
    expect(await a.page.getByTestId('publish-rollback-confirm-btn').isDisabled()).toBe(true);
    await a.page.getByTestId('publish-rollback-confirm-checkbox').check();
    await a.page.getByTestId('publish-rollback-confirm-btn').click();

    await a.page.getByText(/等待期间项目已有新保存成果/).waitFor();
    expect(git(proj, 'rev-parse', 'HEAD').toString('utf8').trim()).toBe(headAfterEdit);
    expect(fs.readFileSync(path.join(proj, 'index.html'), 'utf8')).toBe(editedIndex);
    await a.page.getByTestId('publish-run-preflight').click();
    await a.page.getByTestId('publish-rollback-confirm-panel').waitFor({ state: 'hidden' });
    await a.page.getByTestId('publish-rollback-code-trigger-release-v1.0-1').click();
    expect(await a.page.getByTestId('publish-rollback-confirm-panel').innerText()).toContain(headAfterEdit.slice(0, 7));
    await a.page.getByTestId('publish-rollback-confirm-checkbox').check();
    await a.page.getByTestId('publish-rollback-confirm-btn').click();
    await a.page.getByTestId('publish-rollback-result').waitFor({ timeout: 20_000 });
    const headAfterRollback = git(proj, 'rev-parse', 'HEAD').toString('utf8').trim();
    expect(headAfterRollback).not.toBe(headAfterEdit);
    expect((await a.page.getByTestId('publish-rollback-new-sha').innerText()).trim()).toBe(
      headAfterRollback.slice(0, 7),
    );
    expect(fs.readFileSync(path.join(proj, 'index.html'), 'utf8')).toBe(indexAtRelease);
    // 回退后机器验收自动重置，发布门禁重新锁定
    await a.page.getByTestId('publish-gate-locked').waitFor();
    expect(await a.page.getByTestId('publish-export-zip-btn').isDisabled()).toBe(true);
  }, 150_000);
});
