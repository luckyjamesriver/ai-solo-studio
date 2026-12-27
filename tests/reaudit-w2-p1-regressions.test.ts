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

import { DemoStore, DemoScaffoldFileConflictError } from '../src/core/novice/index.js';
import { DemoConflictCard, PIN_SELECTOR_PRESETS, NoviceDemoPage } from '../src/renderer/NoviceDemoPage.js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { NoviceDemoStateView } from '../src/core/novice/index.js';

function page(initialState: NoviceDemoStateView) {
  const noop = () => {};
  return renderToStaticMarkup(createElement(NoviceDemoPage, {
    initialState, projectId: 'project', projects: [], onSelectProject: noop, onChooseProject: noop,
    onJumpToWizardStep6: noop, onOpenTask: noop,
  }));
}
const pin = { selector: 'h1', comment: '调大标题', boundingBox: { x: 1, y: 1, width: 20, height: 20 } };
describe('B 批注与修订', () => {
  it('P1-05 记录提交失败不创建孤儿任务，再提交只有一个关联任务', async () => {
    const { ctl } = await project();
    await ctl.demoBootstrap();
    vi.spyOn(DemoStore.prototype as any, 'commitRecordLocked').mockRejectedValueOnce(new Error('ENOSPC'));
    await expect(ctl.demoSubmitAnnotation(pin)).rejects.toThrow('ENOSPC');
    expect(await ctl.listTasksRaw()).toHaveLength(0);
    const res = await ctl.demoSubmitAnnotation(pin);
    expect((await ctl.listTasksRaw()).map(t => t.id)).toEqual([res.annotation.linkedTaskId]);
  });

  it('P1-04 撤回后允许重派或忽略，禁止重复派发仍在处理的任务', async () => {
    const { ctl } = await project();
    await ctl.demoBootstrap();
    const { annotation } = await ctl.demoSubmitAnnotation(pin);
    const replace = { replaceAnnotationId: annotation.id };
    await expect(ctl.demoSubmitAnnotation(replace)).rejects.toThrow();
    const list = ctl.listTasksRaw.bind(ctl);
    const undone = vi.spyOn(ctl, 'listTasksRaw').mockImplementation(async () =>
      (await list()).map(task => ({ ...task, state: 'undone' as const })));
    const state = await ctl.demoGetState();
    expect(page(state)).toContain('重新生成修改任务');
    expect(page(state)).toContain('忽略此条批注');
    const dispatched = await ctl.demoSubmitAnnotation(replace);
    expect(dispatched.annotation.linkedTaskId).not.toBe(annotation.linkedTaskId);
    expect(dispatched.state.annotations).toHaveLength(1);
    expect(dispatched.annotation.status).toBe('pending');
    const closed = await ctl.demoSubmitAnnotation({ dismissAnnotationId: annotation.id });
    expect(closed.annotation.status).toBe('discarded');
    expect((await ctl.demoGetState()).annotations[0]?.status).toBe('discarded');
    undone.mockRestore();
    expect(await list()).toHaveLength(2);
  });

  it('P1-06 同名骨架先确认，Demo 3 同步 v1.1 保留定制', async () => {
    const { repo, ctl } = await project({ 'app.js': 'original' });
    const stage = 'demo_3_candidate';
    const conflict = await ctl.demoBootstrap({ stage }).catch((e: Error) => e);
    expect(conflict).toBeInstanceOf(DemoScaffoldFileConflictError);
    const card = renderToStaticMarkup(createElement(DemoConflictCard, {
      error: String(conflict), busy: false, confirm: () => {},
    }));
    expect(card).toContain('app.js');
    expect(card).toContain('我已确认备份，允许覆盖同名骨架文件');
    const app = path.join(repo, 'app.js');
    expect(await fs.readFile(app, 'utf8')).toBe('original');
    await ctl.demoBootstrap({ stage, confirmOverwriteExisting: true });
    await fs.appendFile(app, '// gallery');
    await G.commitPaths(repo, ['app.js'], 'gallery');
    await ctl.saveRequirementDraft({ reopenForRevision: true, step1: { siteName: '新版站点' } });
    await ctl.freezeRequirementSpec();
    expect(page(await ctl.demoGetState())).toContain('按最新冻结规格同步更新 Demo');
    const synced = await ctl.demoBootstrap({ stage });
    expect(synced.specVersion).toBe('v1.1');
    expect(page(synced)).not.toContain('按最新冻结规格同步更新 Demo');
    expect(await fs.readFile(app, 'utf8')).toContain('// gallery');
    const html = await fs.readFile(path.join(repo, 'index.html'), 'utf8');
    expect(html).toContain('新版站点');
    for (const { value } of PIN_SELECTOR_PRESETS) {
      if (value.startsWith('#')) expect(html).toContain('id="' + value.slice(1) + '"');
    }
  });
});
