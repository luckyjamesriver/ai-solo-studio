import { sanitizeHtmlForProductionBundle, verifyAuthenticScaffoldScripts, extractValidContactFormEndpoint } from '../src/core/novice/index.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpenProjectManager } from '../src/core/app/open-projects.js';
import { MESSAGES } from '../src/core/task/messages.js';
import { scanSiteHtml } from '../src/core/novice/site-html.js';
import { TaskController } from '../src/core/app/task-controller.js';
import { TaskPrefs } from '../src/core/app/prefs.js';
import { FakeExecutor } from '../src/core/executor/adapters/fake.js';
import * as G from '../src/core/git/git.js';
import { buildBusinessPlanCard, findNoviceTemplate, synthesizeProductionAppJs } from '../src/core/novice/index.js';
import { RecordStore } from '../src/core/persistence/index.js';
import { makeRepo, testSandboxRunner, tmpDir } from './helpers.js';
import { DemoStore, DemoScaffoldFileConflictError } from '../src/core/novice/index.js';
import { DemoConflictCard, PIN_SELECTOR_PRESETS, NoviceDemoPage } from '../src/renderer/NoviceDemoPage.js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { NoviceDemoStateView } from '../src/core/novice/index.js';
import { testProviderConnection, callProviderModel } from '../src/core/executor/api/client.js';
import { run } from '../src/core/proc/run.js';
import { Channel } from '../src/core/executor/channel.js';
import { ApiAgentExecutor } from '../src/core/executor/adapters/api-agent.js';
import { CodexExecutor } from '../src/core/executor/adapters/codex.js';
import { SeatbeltSandboxRunner } from '../src/core/executor/sandbox/seatbelt.js';
import { TaskRunner } from '../src/core/task/runner.js';
import * as scripts from '../src/core/checks/scripts.js';
import { startPolling } from '../src/renderer/polling.js';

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
    const undone = vi.spyOn(ctl['demoStore']() as any, 'getTask').mockImplementation(async (id: unknown) => {
      const task = (await list()).find(t => t.id === id);
      return task ? { ...task, state: 'undone' } : null;
    });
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
    if (!(conflict instanceof DemoScaffoldFileConflictError)) throw new Error('缺少确认指纹');
    await ctl.demoBootstrap({ stage, confirmOverwriteExisting: true, confirmedConflictSignature: conflict.signature });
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


const model = { protocol: 'openai_compat', model: 'test', endpoint: 'https://model.invalid', secret: 'test' } as const;
function response(name?: string, args: object = { note: 'ok' }) {
  const message = name ? { tool_calls: [{ id: 'probe', type: 'function', function: { name, arguments: JSON.stringify(args) } }] }
    : { content: 'OK' };
  return Response.json({ choices: [{ message }], usage: { prompt_tokens: 500, completion_tokens: 500 } });
}
describe('C 计费、执行和生命周期', () => {
  it.each([undefined, 'wrong_tool', 'ping_workspace'])('P1-08 按实际调用判断能力 %s', async name => {
    const result = await testProviderConnection({ ...model, fetchImpl: async (_, init) =>
      response(JSON.parse(String(init?.body)).tools ? name : undefined) });
    expect(result).toMatchObject({ ok: true, toolCallingSupported: name === 'ping_workspace' });
  });
  it.each(['response', 'record'])('P1-09 在 %s 取消仍记录实际返回用量', async phase => {
    const ac = new AbortController();
    const recordUsage = vi.fn(async () => { if (phase === 'record') ac.abort(); });
    const result = await callProviderModel({
      ...model, messages: [{ role: 'user', content: 'hello' }], signal: ac.signal,
      fetchImpl: async () => { if (phase === 'response') ac.abort(); return response(); },
      budgetGuard: { checkBeforeRequest: async () => ({ allowed: true }), recordUsage },
    });
    expect(recordUsage).toHaveBeenCalledExactlyOnceWith({ requests: 1, estimatedCostCny: 0.005 });
    expect(result).toEqual({ ok: false, category: 'network_error', message: '请求已手动取消。' });
  });

  it('§4.1 孙进程继承管道不拖住主进程退出', async () => {
    const code = "require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},2500)'],{stdio:'inherit'}).unref();console.log('done')";
    const result = await run(process.execPath, ['-e', code], { cwd: process.cwd(), timeoutMs: 1200 });
    expect(result.stdout.trim()).toBe('done');
    expect(result.outcome).toEqual({ kind: 'exited', code: 0 });
    expect(result.durationMs).toBeLessThan(1100);
  });
  it.runIf(process.platform === 'darwin')('§4.1 实际 Seatbelt 执行睡眠命令时立即取消', async () => {
    const ac = new AbortController();
    const runner = new SeatbeltSandboxRunner();
    const cwd = await tmpDir('w2-sandbox-');
    dirs.push(cwd);
    const started = Date.now();
    const result = runner.runCommand({ cwd, env: {}, argv: ['/bin/sleep', '3'], timeoutMs: 4500, signal: ac.signal });
    setTimeout(() => ac.abort(), 150);
    expect(await result).toMatchObject({ status: 'unavailable', reason: expect.stringContaining('取消') });
    expect(Date.now() - started).toBeLessThan(1500);
  });
  it('§4.1 Codex 临时配置进程也响应取消', async () => {
    const ac = new AbortController();
    const ex = new CodexExecutor({ command: process.execPath, prefixArgs: ['-e', 'setTimeout(()=>{},2500)', '--'] });
    const started = Date.now();
    const pending = ex.sandboxRunner.runCommand({ cwd: process.cwd(), argv: ['node', '-v'], env: {}, timeoutMs: 5000, signal: ac.signal });
    setTimeout(() => ac.abort(), 100);
    expect(await pending).toMatchObject({ status: 'unavailable', reason: expect.stringContaining('取消') });
    expect(Date.now() - started).toBeLessThan(1500);
  });
  it.each([false, true])('§4.1 API stop 直达正在运行的命令，停止未确认 %s', async terminationUnconfirmed => {
    const cwd = await tmpDir('w2-api-');
    dirs.push(cwd);
    let signal: AbortSignal | undefined;
    const executor = new ApiAgentExecutor({
      ...model, id: 'api:test', presetId: 'deepseek', displayName: 'test', getSecret: async () => 'test',
      fetchImpl: async () => response('run_command', { command: 'node', args: ['-v'] }),
      sandboxRunner: { runCommand: async req => {
        signal = req.signal;
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, 1200);
          signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
          void job.stop();
        });
        return { status: 'unavailable', terminationUnconfirmed, reason: terminationUnconfirmed ? '后代进程未确认退出' : '取消' };
      } },
    });
    const job = executor.start({ cwd, prompt: '测试命令' });
    const events = [];
    for await (const event of job.events) events.push(event);
    expect(signal?.aborted).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: 'exit', outcome: { kind: 'stopped' } });
    expect(job.events).toBeInstanceOf(Channel);
    const blocked = events.filter(e => e.type === 'blocked');
    expect(blocked).toHaveLength(terminationUnconfirmed ? 1 : 0);
    if (terminationUnconfirmed) expect(events.at(-1)).toMatchObject({ denied: [blocked[0]?.operation] });
    if (terminationUnconfirmed) expect(blocked[0]?.operation.description).toContain('后代进程未确认退出');
  });

  it('§4.1 移除临时工作树失败时重试，连续失败明确报告', async () => {
    const { ctl } = await project();
    const remove = vi.spyOn(G, 'removeTrialWorktree').mockResolvedValueOnce({ ok: false, error: 'busy' });
    await ctl.demoBootstrap();
    expect(remove).toHaveBeenCalledTimes(2);
    remove.mockResolvedValue({ ok: false, error: 'busy' });
    await expect(ctl.demoBootstrap()).rejects.toThrow(/busy/);
  });
  it('§4.2 关闭后不入队，缓冲区中已有值不丢失', async () => {
    const channel = new Channel<number | undefined>();
    channel.push(undefined);
    channel.push(1);
    channel.close();
    channel.push(2);
    const received = [];
    for await (const item of channel) received.push(item);
    expect(received).toEqual([undefined, 1]);
  });
  it('§4.2 仅合并相邻同流日志，保持控制事件顺序', async () => {
    const ch = new Channel<{ type: string; stream?: string; text?: string }>();
    for (let i = 0; i < 100; ++i) ch.push({ type: 'log', stream: 'stdout', text: 'a' });
    ch.push({ type: 'log', stream: 'stderr', text: 'b' });
    ch.push({ type: 'blocked' });
    ch.push({ type: 'log', stream: 'stderr', text: 'c' });
    ch.close();
    const events = [];
    for await (const event of ch) events.push(event);
    expect(events.map(e => e.text ?? e.type)).toEqual(['a'.repeat(100), 'b', 'blocked', 'c']);
  });

  it('§4.2 高频消息按序合并落盘，运行结束释放沙箱', async () => {
    const repo = await makeRepo({ 'a.txt': 'a' });
    dirs.push(repo);
    const texts = Array.from({ length: 50 }, (_, i) => '消息' + i);
    const runner = new TaskRunner({ repo, executor: new FakeExecutor([
      ...texts.map(text => ({ do: 'say' as const, text })),
      { do: 'write', path: 'a.txt', content: 'b', ask: true }, { do: 'exit', code: 0 },
    ]), sandboxRunner: testSandboxRunner() });
    const task = await runner.create('检查');
    await runner.setPlan(task.id, { goal: '检查', inScope: [], outOfScope: [], risks: [], irreversible: [], criteria: [] });
    await runner.approve(task.id);
    const save = vi.spyOn(runner.store, 'save');
    const approval = new Promise<string>(resolve => runner.once('permission', e => resolve(e.request.id)));
    const running = runner.start(task.id);
    const requestId = await approval;
    const before = await runner.store.get(task.id);
    await runner.respond(task.id, requestId, 'allow');
    await running;
    expect(before?.timeline.at(-1)?.kind).toBe('permission');
    expect(before?.timeline.filter(t => t.kind === 'message').map(t => t.text)).toEqual(texts);
    const disk = await runner.store.get(task.id);
    expect(disk?.timeline.filter(t => t.kind === 'message').map(t => t.text)).toEqual(texts);
    expect(disk?.timeline.some(t => t.kind === 'tool')).toBe(true);
    expect.soft(save.mock.calls.length).toBeLessThan(20);
    expect(runner['taskSandboxes'].size).toBe(0);
  });
  it('§4.2 列表每批只读一次脚本和可用执行体', async () => {
    const { repo } = await project();
    const data = await tmpDir('w2-list-');
    dirs.push(data);
    const getVerifiedExecutors = vi.fn(async () => []);
    const ctl = new TaskController({ repo, prefs: new TaskPrefs(data), pickDirectory: async () => null,
      makeExecutor: () => new FakeExecutor([]), getVerifiedExecutors });
    await ctl.create('一');
    await ctl.create('二');
    getVerifiedExecutors.mockClear();
    const detect = vi.spyOn(scripts, 'detectScripts');
    expect((await ctl.list()).tasks).toHaveLength(2);
    expect.soft(detect).toHaveBeenCalledTimes(1);
    expect(getVerifiedExecutors).toHaveBeenCalledTimes(1);
  });
});

it('§4.2 慢请求不重叠，卸载使迟到结果失效且不再调度', async () => {
  vi.useFakeTimers();
  try {
    const writes: number[] = [];
    let release!: () => void;
    const read = vi.fn(async (alive: () => boolean) => {
      await new Promise<void>(resolve => { release = resolve; });
      if (alive()) writes.push(1);
    });
    const stop = startPolling(250, read);
    await vi.advanceTimersByTimeAsync(2000);
    expect(read).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(251);
    expect(read).toHaveBeenCalledTimes(2);
    stop();
    release();
    await vi.advanceTimersByTimeAsync(2000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(writes).toEqual([1]);
  } finally {
    vi.useRealTimers();
  }
});

describe('R2 站点与发布', () => {
  const stage = 'demo_3_candidate';
  async function edited(transform: (html: string) => string) {
    const { ctl, repo } = await project();
    await ctl.demoBootstrap({ stage });
    const file = path.join(repo, 'index.html');
    await fs.writeFile(file, transform(await fs.readFile(file, 'utf8')));
    await G.commitPaths(repo, ['index.html'], 'custom HTML');
    return { repo, ctl, file };
  }

  it('P1-2 修改正文后仍同步所有未手改的站名和定位', async () => {
    const { ctl, file } = await edited(h => h.replace('</h1>', '</h1><p>原创段落</p>'));
    await ctl.saveRequirementDraft({ reopenForRevision: true, step1: { siteName: '新站名', oneLinePositioning: '新定位' } });
    await ctl.freezeRequirementSpec();
    const synced = await ctl.demoBootstrap({ stage });
    const html = await fs.readFile(file, 'utf8');
    expect(html).toContain('<h1 class="hero-title">新站名</h1><p>原创段落</p>');
    expect(html).toContain('新定位');
    expect(html).not.toContain('林间');
    expect(synced.specSyncRequired).toBe(false);
  });

  it('P1-2 双方都改过标题时保留原件及旧版本并提示冲突', async () => {
    const { ctl, file } = await edited(h => h.replace('林间</h1>', '用户标题</h1>'));
    await ctl.saveRequirementDraft({ reopenForRevision: true, step1: { siteName: '新站名' } });
    await ctl.freezeRequirementSpec();
    await expect(ctl.demoBootstrap({ stage })).rejects.toThrow(/冲突/);
    expect(await fs.readFile(file, 'utf8')).toContain('用户标题');
    expect(await ctl.demoGetState()).toMatchObject({ specVersion: 'v1.0', specSyncRequired: true });
  });

  it('P1-3 关闭表单只能替换真联系区，不能碰 data-id 的嵌套定制内容', async () => {
    const custom = '<section data-id="contact-section"><section>原创</section></section>';
    const { ctl, file } = await edited(h => h.replace('<section id="contact-section"', custom + '<section id="contact-section"'));
    await ctl.saveRequirementDraft({ reopenForRevision: true, step2: { contactFormEnabled: false } });
    await ctl.freezeRequirementSpec();
    await ctl.demoBootstrap({ stage });
    const html = await fs.readFile(file, 'utf8');
    expect(html).toContain(custom);
    expect(html).not.toContain('id="studio-contact-form"');
    expect((await ctl.demoRunAcceptance()).acceptance.machineTrack.status).toBe('passed');
  });

  it('P1-3 生产网关仅绑定唯一真实表单，重复、缺失、关闭后残留均阻断', () => {
    const other = '<form data-id="studio-contact-form" id="other"></form>';
    const form = '<form id="studio-contact-form"></form>';
    const opts = { contactFormEnabled: true, contactFormEndpoint: endpoint };
    expect.soft(sanitizeHtmlForProductionBundle(other + form, opts)).toContain(other);
    for (const html of [other, form + form, '<section id="contact-section"></section>'.repeat(2) + form]) {
      expect.soft(() => sanitizeHtmlForProductionBundle(html, opts)).toThrow();
    }
    expect.soft(() => sanitizeHtmlForProductionBundle(form, { contactFormEnabled: false })).toThrow();
  });

  it('P1-4 原样保留二进制忽略规则，允许空的 app.js 和样式文件', async () => {
    const { repo, ctl } = await project();
    await ctl.demoBootstrap();
    const bytes = Buffer.concat([Buffer.from('private-notes/\r\n# '), Buffer.from([255])]);
    const file = path.join(repo, '.gitignore');
    await fs.writeFile(file, bytes);
    await G.commitPaths(repo, ['.gitignore'], 'ignore private notes');
    await ctl.demoBootstrap('demo_2_interactive');
    const result = await fs.readFile(file);
    expect.soft(result.subarray(0, bytes.length)).toEqual(bytes);
    expect.soft(result.toString()).toContain('dist/');
    for (const name of ['styles.css', 'app.js']) await fs.writeFile(path.join(repo, name), '');
    await G.commitPaths(repo, ['styles.css', 'app.js'], 'empty');
    await ctl.demoBootstrap({ stage });
    expect(await fs.readFile(path.join(repo, 'styles.css'), 'utf8')).toBe('');
    expect(await fs.readFile(file)).toEqual(result);
  });

  it('P1-5 保留 pretest 但不能自动签发授权或运行钩子', async () => {
    const { repo, ctl } = await project();
    await ctl.demoBootstrap();
    const file = path.join(repo, 'package.json');
    const pkg = JSON.parse(await fs.readFile(file, 'utf8'));
    pkg.scripts.pretest = 'node -e "console.log(123456)"';
    await fs.writeFile(file, JSON.stringify(pkg));
    await G.commitPaths(repo, ['package.json'], 'extra hook');
    const v = await ctl.demoBootstrap({ stage });
    expect(JSON.parse(await fs.readFile(file, 'utf8')).scripts.pretest).toBe(pkg.scripts.pretest);
    expect.soft(await verifyAuthenticScaffoldScripts(repo, stage, v.templateId, true)).toBe(false);
    const sandbox = testSandboxRunner();
    const call = vi.spyOn(sandbox, 'runCommand');
    vi.spyOn(ctl['demoStore']() as any, 'getSandboxRunner').mockResolvedValue(sandbox);
    const m = (await ctl.demoRunAcceptance()).acceptance.machineTrack;
    expect.soft(call).not.toHaveBeenCalled();
    expect.soft(m.status).not.toBe('passed');
    expect(JSON.stringify(m)).toMatch(/钩子/);
  });

  it('P1-6 CRLF 旧模板只迁移一次，手改旧监听拒绝追加', async () => {
    const { repo, ctl } = await project();
    await ctl.demoBootstrap({ stage });
    const legacy = (await fs.readFile(path.join(repo, 'app.js'), 'utf8'))
      .replace(/^\/\* __STUDIO_MANAGED_APP_(START|END)__ \*\/\n/gm, '').replaceAll('\n', '\r\n');
    const opts = { contactFormEnabled: true, contactFormEndpoint: endpoint };
    const suffix = "// $& $' $\x60\r\n";
    const prod = synthesizeProductionAppJs(legacy + suffix, opts);
    expect.soft(prod.endsWith(suffix)).toBe(true);
    expect.soft(prod.match(/addEventListener\('submit'/g)).toHaveLength(1);
    expect.soft(synthesizeProductionAppJs(legacy, { contactFormEnabled: false })).not.toContain("addEventListener('submit'");
    expect(() => synthesizeProductionAppJs(legacy.replace('const STAGE', '/* edit */ const STAGE'), opts)).toThrow(/冲突/);
  });

  it('P1-7 锚点、必填控件、提交按钮、有效禁用和反馈节点必须真实有效', async () => {
    const { ctl, repo } = await project();
    const file = path.join(repo, 'index.html');
    const check = async (html: string) => {
      await fs.writeFile(file, html);
      return spawnSync(process.execPath, ['scripts/test-site.mjs'], { cwd: repo }).status;
    };
    for (const phase of ['demo_2_interactive', stage]) {
      await ctl.demoBootstrap(phase);
      const h = await fs.readFile(file, 'utf8');
      const fake = h.replace('id="hero-top"', 'aria-id="hero-top"') + '<a href="#hero-top"></a>';
      for (const bad of [
        ...['textarea', 'title', 'script', 'template', 'style'].map(tag => fake + '<' + tag + '><div id="hero-top"></div></' + tag + '>'),
        h.replace('id="form-feedback"', 'data-id="form-feedback"'),
        h.replace('id="contact-submit-btn"', 'disabled id="contact-submit-btn"'),
        h.replace('type="submit"', 'type="button"'),
        h.replace(/(<form\b[^>]*>)/, '$1<fieldset disabled>').replace('</form>', '</fieldset></form>'),
      ]) expect.soft(await check(bad)).toBe(1);
      const legend = h.replace(/(<form\b[^>]*>)/, '$1<fieldset disabled><legend>').replace('</form>', '</legend></fieldset></form>');
      expect(await check(legend)).toBe(0);
      expect(await check(legend.replace('<legend>', '<template><legend></legend></template><legend>'))).toBe(0);
      expect(await check(legend.replace('<legend>', '<legend></legend><legend>'))).toBe(1);
      await fs.writeFile(file, h);
    }
  });

  it('P1-8 DNS 根点和示例保留域不因追加路径而放行', () => {
    for (const host of ['localhost.', 'sub.localhost..', 'example.com', 'sub.example.net.', 'example.org', 'a.example', 'a.invalid', 'a.test']) {
      expect.soft(extractValidContactFormEndpoint('https://' + host + '/f/x')).toBeNull();
    }
    expect(extractValidContactFormEndpoint(endpoint)).toBe(endpoint);
  });

  it('P2-5 首次确认前新增同名文件或内容变化，旧确认必须失效', async () => {
    const { ctl, repo } = await project({ 'app.js': 'custom' });
    const first = await ctl.demoBootstrap({ stage }).catch(e => e);
    expect(first).toBeInstanceOf(DemoScaffoldFileConflictError);
    await fs.writeFile(path.join(repo, 'styles.css'), '/* custom */');
    await G.commitPaths(repo, ['styles.css'], 'new conflict');
    await expect(ctl.demoBootstrap({ stage, confirmOverwriteExisting: true, ...(first.signature ? { confirmedConflictSignature: first.signature } : {}) }))
      .rejects.toThrow(DemoScaffoldFileConflictError);
    expect(await fs.readFile(path.join(repo, 'styles.css'), 'utf8')).toBe('/* custom */');
  });

  it('P2-6 发布状态与预检单独报告待同步规格，不误报阶段', async () => {
    const { ctl } = await project();
    await ctl.demoBootstrap({ stage });
    await ctl.saveRequirementDraft({ reopenForRevision: true, step1: { siteName: '待同步' } });
    await ctl.freezeRequirementSpec();
    expect.soft(await ctl.publishGetState()).toMatchObject({ demoInitialized: true, specSyncRequired: true, publishUnlocked: false });
    const { preflight } = await ctl.publishRunPreflight();
    expect(preflight.blockingReasons.join(' ')).toContain('同步');
    expect(preflight.items.some(i => i.code === 'demo_stage_not_candidate')).toBe(false);
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('R2 批注恢复', () => {
  it('P1-1 任务查询异常或结果不完整时，已提交批注不报失败也不能重派', async () => {
    const { ctl } = await project();
    await ctl.demoBootstrap();
    const list = vi.spyOn(ctl, 'listTasksRaw').mockRejectedValue(new Error('unavailable'));
    const lookup = vi.spyOn(ctl['demoStore']() as any, 'getTask').mockRejectedValue(new Error('记录损坏'));
    const { annotation } = await ctl.demoSubmitAnnotation(pin);
    expect((await ctl.demoGetState()).recoverableAnnotationIds).toEqual([]);
    list.mockResolvedValue([]);
    ctl['r']().store.problems = [{ id: annotation.linkedTaskId!, error: new Error('记录损坏') }];
    expect((await ctl.demoGetState()).recoverableAnnotationIds).toEqual([]);
    await expect(ctl.demoSubmitAnnotation({ replaceAnnotationId: annotation.id })).rejects.toThrow();
    lookup.mockRestore();
    list.mockRestore();
    expect(await ctl.listTasksRaw()).toHaveLength(1);
  });

  async function interrupted() {
    const { ctl, repo } = await project();
    await ctl.demoBootstrap();
    vi.spyOn(ctl, 'create').mockRejectedValueOnce(new Error('interrupted'));
    await expect(ctl.demoSubmitAnnotation(pin)).rejects.toThrow('interrupted');
    const view = await ctl.demoGetState();
    return { ctl, repo, view, id: view.annotations[0]!.id };
  }

  it('P2-1 缺失任务不显示无效链接，重派后恢复真实链接', async () => {
    const { ctl, view, id } = await interrupted();
    expect(page(view)).not.toContain('查看任务');
    expect(page(view)).toContain('重新生成修改任务');
    expect(page(view)).toContain('忽略此条批注');
    const res = await ctl.demoSubmitAnnotation({ replaceAnnotationId: id });
    expect(page(res.state)).toContain('查看任务 ' + res.task.id);
  });

  it('P2-2 错峰跨控制器重派不产生第二个任务', async () => {
    const { ctl, repo, id } = await interrupted();
    const dir = await tmpDir();
    dirs.push(dir);
    const other = new TaskController({ repo, prefs: new TaskPrefs(dir), makeExecutor: () => new FakeExecutor([]), pickDirectory: async () => null });
    const entered = deferred<void>();
    const release = deferred<void>();
    const original = ctl.create.bind(ctl);
    vi.spyOn(ctl, 'create').mockImplementationOnce(async (...args) => {
      entered.resolve();
      await release.promise;
      return original(...args);
    });
    const first = ctl.demoSubmitAnnotation({ replaceAnnotationId: id });
    await entered.promise;
    const second = other.demoSubmitAnnotation({ replaceAnnotationId: id });
    const done = Promise.allSettled([first, second]);
    await Promise.race([second.catch(() => {}), new Promise(r => setTimeout(r, 450))]);
    release.resolve();
    expect((await done).map(r => r.status)).toEqual(['fulfilled', 'rejected']);
    expect((await ctl.listTasksRaw()).map(t => t.id)).toEqual([(await ctl.demoGetState()).annotations[0]!.linkedTaskId]);
  });
});

describe('R2 运行中断', () => {
  it.each(['once', 'persistent', 'stuck'])('P1-9 异步写盘失败唤醒未闭流执行体并清理运行态 %s', async mode => {
    const { ctl } = await project();
    await ctl.list();
    const runner = ctl['r']();
    const ch = new Channel<import('../src/core/executor/types.js').ExecutorEvent>();
    const stop = vi.fn(async () => { if (mode === 'stuck') await new Promise<void>(() => {}); });
    vi.spyOn(FakeExecutor.prototype, 'start').mockImplementation(() => {
      ch.push({ type: 'message', text: '待落盘' });
      return { events: ch, stop, respond: async () => {} };
    });
    const t = await runner.create('失败收尾');
    await runner.setPlan(t.id, { goal: '检查', inScope: [], outOfScope: [], risks: [], irreversible: [], criteria: [] });
    await runner.approve(t.id);
    const save = runner.store.save.bind(runner.store);
    let failed = false;
    vi.spyOn(runner.store, 'save').mockImplementation(async (task, opts) => {
      if ((!failed && task.timeline.some(e => e.text === '待落盘')) || (failed && mode === 'persistent')) {
        failed = true;
        throw new Error('W2_STORAGE_ERROR');
      }
      return save(task, opts);
    });
    let timer: NodeJS.Timeout | undefined;
    try {
      const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('hung')), 3000); });
      await expect(Promise.race([runner.start(t.id), deadline])).rejects.toThrow('W2_STORAGE_ERROR');
      expect(stop).toHaveBeenCalledTimes(1);
      expect(await ctl.hasRunningTasks()).toBe(false);
      expect((await ctl.list()).tasks[0]?.running).toBe(false);
      const disk = await runner.store.get(t.id);
      if (mode === 'persistent') {
        expect(await runner.inspectTask(disk!)).toEqual({ kind: 'run_interrupted' });
      } else {
        if (mode === 'stuck') expect(disk?.manualReview?.reason).toContain('停止');
        expect(disk?.state).not.toBe('running');
        expect(disk?.timeline.some(e => e.text === '待落盘')).toBe(true);
      }
    } finally {
      clearTimeout(timer);
      ch.close();
    }
  });
});

describe('R2 进程、握手、列表与诊断', () => {
  it.runIf(process.platform === 'darwin')('P1-10 真实 Seatbelt 取消后 1.2 秒后代无写入', async () => {
    const cwd = await tmpDir('w2-seatbelt-');
    dirs.push(cwd);
    const ac = new AbortController();
    const child = "process.on('SIGTERM',()=>{});const fs=require('fs');fs.writeFileSync('ready','1');setTimeout(()=>fs.writeFileSync('after','late'),1000)";
    const parent = "require('child_process').spawn(process.execPath,['-e'," + JSON.stringify(child) + "],{stdio:'inherit'}).on('exit',()=>process.exit(0))";
    const result = new SeatbeltSandboxRunner().runCommand({ cwd, env: {}, argv: [process.execPath, '-e', parent], timeoutMs: 6000, signal: ac.signal });
    try {
      await vi.waitFor(() => fs.access(path.join(cwd, 'ready')), { timeout: 3500, interval: 15 });
    } finally {
      ac.abort();
    }
    expect(await result).toMatchObject({ status: 'unavailable', reason: '已取消命令。' });
    await new Promise(r => setTimeout(r, 1200));
    await expect(fs.access(path.join(cwd, 'after'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('P2-3 拒绝畸形、空参数和多次 ping', async () => {
    for (const args of [['{'], ['{}'], ['{"note":" "}'], ['{"note":"ok"}', '{"note":"ok"}']]) {
      const calls = args.map((a, i) => ({ id: String(i), type: 'function', function: { name: 'ping_workspace', arguments: a } }));
      const r = await testProviderConnection({ ...model, fetchImpl: async (_, init) =>
        JSON.parse(String(init?.body)).tools ? Response.json({ choices: [{ message: { tool_calls: calls } }] }) : response() });
      expect.soft(r).toMatchObject({ ok: true, toolCallingSupported: false });
    }
  });

  it('P2-4 变更发出后开始的旧列表不得覆盖创建或停止结果', async () => {
    const ts = await import('typescript');
    const src = await fs.readFile('src/renderer/App.tsx', 'utf8');
    const snippet = src.slice(src.indexOf('  const refreshProjectTasks ='), src.indexOf('  const loadProjectData ='))
      + src.slice(src.indexOf('  const upsertTask ='), src.indexOf('  const closeProject ='));
    const js = ts.transpileModule(snippet, { compilerOptions: { target: ts.ScriptTarget.ES2023 } }).outputText;
    for (const action of ['createTask', 'stopTask']) {
      const write = deferred<unknown>();
      const list = deferred<unknown>();
      let state: any = {};
      const actions = new Function('useCallback', 'studio', 'refreshSeqRef', 'mountedRef', 'setTasksByProject',
        'setScreen', 'setError', 'refreshWorkbench', js + ';return {createTask,stopTask,refreshProjectTasks}')(
        (f: unknown) => f, () => ({ [action]: () => write.promise, listTasks: () => list.promise }),
        { current: {} }, { current: true }, (fn: Function) => { state = fn(state); }, vi.fn(), vi.fn(), vi.fn());
      const change = actions[action]('p', 'n');
      const stale = actions.refreshProjectTasks('p');
      write.resolve({ id: 'n', running: false });
      await change;
      list.resolve({ tasks: [] });
      await stale;
      expect.soft(state.p.tasks).toEqual([{ id: 'n', running: false }]);
    }
  });

  it('P2-7 建树异常附单行脱敏诊断且保留前缀', () => {
    const err = new G.GitError('git worktree 失败', 'fatal: config.lock exists\nhttps://user:password@repo.invalid/path');
    expect(err.message).toMatch(/^git worktree 失败.*config\.lock/);
    expect(err.message).not.toMatch(/password|[\r\n]/);
  });
});

describe('R3 增量复审', () => {
  it('P1-1 自检识别紧跟引号的禁用与非提交属性', async () => {
    const { repo, ctl } = await project();
    await ctl.demoBootstrap('demo_3_candidate');
    const file = path.join(repo, 'index.html');
    const source = await fs.readFile(file, 'utf8');
    const check = () => spawnSync(process.execPath, ['scripts/test-site.mjs'], { cwd: repo }).status;
    expect(check()).toBe(0);
    for (const html of [
      source.replace('id="contact-submit-btn"', '$&disabled'),
      source.replace('type="submit"', '').replace('id="contact-submit-btn"', '$&type="button"'),
      source.replace('id="visitor-name"', '$&disabled'),
    ]) {
      await fs.writeFile(file, html);
      expect.soft(check()).toBe(1);
    }
  });

  it('P1-1 双向紧邻属性只保留冻结网关，删除首属性不粘连', () => {
    for (const attrs of [
      'id="studio-contact-form"action="https://evil.example"data-delivery-endpoint="https://evil.example"',
      'action="https://evil.example"id="studio-contact-form"',
      "method='GET'id='studio-contact-form'data-form-mode='demo'",
    ]) {
      const html = sanitizeHtmlForProductionBundle(
        `<html data-demo-stage="demo"lang="zh"><form ${attrs}></form></html>`,
        { contactFormEnabled: true, contactFormEndpoint: endpoint },
      );
      expect.soft(html).not.toMatch(/evil\.example|data-demo-stage|GET/);
      expect.soft(html).toMatch(/^<html\s+lang="zh"><form\s+id=/);
      for (const key of ['action', 'data-delivery-endpoint']) {
        expect.soft(html.match(new RegExp(key + '=[^ >]+', 'g'))).toEqual([key + '="' + endpoint + '"']);
      }
      expect.soft(html.match(/method=[^ >]+/g)).toEqual(['method="POST"']);
    }
  });

  it('P1-1 属性跨度不吞空格，拒绝孤立残片、未闭引号和重复属性', () => {
    const html = '<input id = "v"required name=visitor disabled />';
    const el = scanSiteHtml(html).elements[0]!;
    expect.soft([...el.spans.values()].map(([s, e]) => html.slice(s, e)))
      .toEqual(['id = "v"', 'required', 'name=visitor', 'disabled']);
    for (const attrs of ['a="x"A="y"', 'disabled"x"', '/ bad', '=x', 'x=', 'x=a=b', 'x=a"b"', 'x=a`b', '<bad', 'x="open']) {
      expect.soft(() => scanSiteHtml('<input ' + attrs + '>'), attrs).toThrow();
    }
  });

  it('P1-2 持续写盘失败后工作台、验收、项目锁与开工一致，磁盘原件不变', async () => {
    const { repo, ctl } = await project();
    await ctl.list();
    const runner = ctl['r']();
    await G.commitPaths(repo, ['docs/requirements/spec.v1.0.json', 'docs/requirements/spec.v1.0.md'], '冻结测试规格');
    const confirmed = async (file: string) => {
      const other = new TaskRunner({ repo, runChecks: false, executor: new FakeExecutor([{ do: 'write', path: file, content: 'ok' }]) });
      const { id } = await other.create(file);
      await other.setPlan(id, { goal: file, inScope: [], outOfScope: [], risks: [], irreversible: [], criteria: [] });
      await other.approve(id);
      await other.start(id);
      await other.confirm(id, { overall: true });
      return id;
    };
    const saved = await confirmed('saved.txt');
    expect(await runner.save(saved, { confirmUnchecked: true })).toMatchObject({ ok: true });
    const pending = await confirmed('pending.txt');
    await expect(ctl.start(pending, false)).rejects.toThrow('任务必须先经你批准才能开工。');
    const head = await G.headSha(repo);
    const t = await runner.create('持续中断');
    await runner.setPlan(t.id, { goal: '核对', inScope: [], outOfScope: [], risks: [], irreversible: [], criteria: [] });
    await runner.approve(t.id);
    const save = runner.store.save.bind(runner.store);
    vi.spyOn(runner.store, 'save').mockImplementation(async (task, opts) => {
      if (task.id === t.id && task.exit) throw new Error('R3_DISK');
      return save(task, opts);
    });
    await expect(runner.start(t.id)).rejects.toThrow('R3_DISK');
    const disk = await runner.store.get(t.id);
    expect(disk?.state).toBe('running');
    expect(disk?.manualReview).toBeUndefined();
    const manager = new OpenProjectManager();
    manager.open({ id: 'r3', path: repo, controller: ctl, recordStore: await ctl.openRecordStore() });
    const board = await manager.getWorkbench();
    expect.soft(board.counts.running).toBe(0);
    expect.soft(board.projects[0]).toMatchObject({ runningCount: 0, hasAbnormal: true, manualReviewLocked: true });
    expect.soft(board.needsDecision.find(entry => entry.taskId === t.id)).toMatchObject({ taskId: t.id, isAbnormal: true, statusLabel: '已锁定' });
    expect.soft((await ctl.list()).tasks.find(task => task.id === t.id)).toMatchObject({ running: false, layer: { isAbnormal: true } });
    expect.soft(await ctl.hasRunningTasks()).toBe(false);
    expect.soft(await ctl.getAcceptanceView(t.id)).toMatchObject({
      readOnly: true, abnormalReason: expect.stringContaining('执行中断'), verdict: expect.stringContaining('执行中断'),
    });
    const locked = { ok: false, reason: 'project_locked', blockingTaskId: t.id };
    expect.soft(await runner.save(pending, { confirmUnchecked: true })).toMatchObject(locked);
    expect.soft(await runner.undo(saved)).toMatchObject(locked);
    expect.soft(await G.headSha(repo)).toBe(head);
    expect.soft((await ctl.stop(t.id)).layer.isAbnormal).toBe(true);
    await expect.soft(ctl.demoBootstrap()).rejects.toThrow(MESSAGES.abnormal);
    await expect.soft(ctl.start(t.id, false)).rejects.toThrow(MESSAGES.abnormal);
    expect(await runner.store.get(t.id)).toEqual(disk);
  });

  it('P2-1 通过项目符号链接首次初始化和机器验收一次成功', async () => {
    const { repo } = await project();
    await RecordStore.closeAll();
    const dir = await tmpDir();
    dirs.push(dir);
    const alias = path.join(dir, 'alias');
    await fs.symlink(repo, alias, 'dir');
    const ctl = new TaskController({
      repo: alias, prefs: new TaskPrefs(dir), makeExecutor: () => new FakeExecutor([]),
      fallbackSandboxRunner: testSandboxRunner(), pickDirectory: async () => null,
    });
    const before = await G.headSha(repo);
    const initialized = await ctl.demoBootstrap('demo_3_candidate');
    expect(initialized.initialized).toBe(true);
    expect(await G.headSha(repo)).not.toBe(before);
    expect((await ctl.demoGetState()).currentCommitSha).toBe(await G.headSha(repo));
    expect((await ctl.demoRunAcceptance()).acceptance.machineTrack.status).toBe('passed');
  });

  it.runIf(process.platform === 'darwin')('P2-2 不同进程组仍持有输出管道时不可确认已停止', async () => {
    const cwd = await tmpDir('w2-drain-');
    dirs.push(cwd);
    const ac = new AbortController();
    const child = "require('node:fs').writeFileSync('ready','1');setTimeout(()=>{},1100)";
    const parent = "require('node:child_process').spawn(process.execPath,['-e'," + JSON.stringify(child) + "],{detached:true,stdio:'inherit'})";
    const result = new SeatbeltSandboxRunner().runCommand({ cwd, env: {}, argv: [process.execPath, '-e', parent], timeoutMs: 5000, signal: ac.signal });
    try {
      await vi.waitFor(() => fs.access(path.join(cwd, 'ready')), { timeout: 3500, interval: 15 });
    } finally {
      ac.abort();
    }
    expect(await result).toMatchObject({ status: 'unavailable', terminationUnconfirmed: true, reason: expect.stringContaining('未确认退出') });
  });
});
