import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TaskController } from '../src/core/app/task-controller.js';
import { TaskPrefs } from '../src/core/app/prefs.js';
import { FakeExecutor } from '../src/core/executor/adapters/fake.js';
import * as G from '../src/core/git/git.js';
import { buildBusinessPlanCard, findNoviceTemplate, synthesizeProductionAppJs } from '../src/core/novice/index.js';
import { RecordStore } from '../src/core/persistence/index.js';
import { makeRepo, testSandboxRunner, tmpDir } from './helpers.js';

const dirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await RecordStore.closeAll();
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});
const endpoint = 'https://formspree.io/f/mphototest';
async function project(initial: Record<string, string> = {}) {
  const repo = await makeRepo({ 'README.md': '# W2\n', ...initial });
  const data = await tmpDir('w2-');
  dirs.push(repo, data);
  const ctl = new TaskController({
    repo, prefs: new TaskPrefs(data), makeExecutor: () => new FakeExecutor([]),
    fallbackSandboxRunner: testSandboxRunner(), pickDirectory: async () => null,
  });
  const { draft } = await ctl.saveRequirementDraft({
    currentStep: 6,
    step1: { siteName: '林间', oneLinePositioning: '摄影作品展示', coreGoals: ['展示'], targetVisitors: '读者' },
    step2: { coreUserJourney: '浏览图片', contactFormEnabled: true, contactFormDelivery: endpoint },
    step3: { mustHaveFeatures: ['照片展示'] },
    step4: { visualStyle: '极简', templateId: 'astro-portfolio-minimal' },
    step6: { assumptions: [] },
  });
  await ctl.freezeRequirementSpec();
  return { ctl, repo, draft };
}

describe('A 站点升级与发布', () => {
  it('P1-01/02 定制脚本及依赖不丢失，演示和生产只有一个处理器', async () => {
    const { ctl, repo } = await project();
    await ctl.demoBootstrap();
    const js = path.join(repo, 'app.js');
    const custom = "window.gallery = '$&'; // 动效\n";
    await fs.appendFile(js, custom);
    const pkg = path.join(repo, 'package.json');
    const extra = { name: 'custom', scripts: { lint: 'my-lint' }, dependencies: { tabs: '1.0.0' } };
    await fs.writeFile(pkg, JSON.stringify(extra));
    await G.commitPaths(repo, ['app.js', 'package.json'], 'custom');
    await ctl.demoBootstrap('demo_2_interactive');
    const demo = await fs.readFile(js, 'utf8');
    expect(demo.endsWith(custom)).toBe(true);
    expect(JSON.parse(await fs.readFile(pkg, 'utf8'))).toMatchObject({ ...extra, scripts: { ...extra.scripts, test: 'node scripts/test-site.mjs' } });
    const prod = synthesizeProductionAppJs(demo, { contactFormEnabled: true, contactFormEndpoint: endpoint });
    for (const code of [demo, prod]) {
      expect(code.endsWith(custom)).toBe(true);
      expect(code.match(/__STUDIO_MANAGED_APP_START__/g)).toHaveLength(1);
      expect(code.match(/addEventListener\('submit'/g)).toHaveLength(1);
    }
    const legacy = demo.replace(/^\/\* __STUDIO_MANAGED_APP_(START|END)__ \*\/\n/gm, '');
    expect(synthesizeProductionAppJs(legacy, { contactFormEnabled: true, contactFormEndpoint: endpoint })).toBe(prod);
    expect(synthesizeProductionAppJs(custom, { contactFormEnabled: true, contactFormEndpoint: endpoint }).startsWith(custom)).toBe(true);
    expect(prod).toContain('fetch(endpoint');
    expect(prod).not.toContain('memorySandboxSubmissions');
    expect(synthesizeProductionAppJs(prod, { contactFormEnabled: false })).not.toContain("addEventListener('submit'");
  });

  it('P1-15 假锚点、缺表单、伪必填字段均须失败', async () => {
    const { ctl, repo } = await project();
    await ctl.demoBootstrap('demo_3_candidate');
    const file = path.join(repo, 'index.html');
    const html = await fs.readFile(file, 'utf8');
    const check = () => spawnSync(process.execPath, ['scripts/test-site.mjs'], { cwd: repo }).status;
    expect(check()).toBe(0);
    for (const bad of [
      html.replace('id="hero-top"', 'data-id="hero-top"') + '<a href="#hero-top"></a>',
      html.replace(/<form\b[\s\S]*?<\/form>/, ''),
      html.replace('required', 'aria-required'),
    ]) {
      await fs.writeFile(file, bad);
      expect.soft(check()).toBe(1);
    }
  });

  it('§6.2 开启在线表单必须提供 HTTPS 接收地址', async () => {
    const { draft } = await project();
    const issues = () => buildBusinessPlanCard(draft, findNoviceTemplate(draft.step4.templateId)).blockingIssues;
    expect(issues()).toEqual([]);
    for (const invalid of ['hello@example.com', 'http://formspree.io/f/x', '待定']) {
      draft.step2.contactFormDelivery = invalid;
      expect(issues().join('')).toContain('https://');
    }
  });
});
