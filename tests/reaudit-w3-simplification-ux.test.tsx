import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { SerialGate } from '../src/core/proc/serial-gate.js';
import { escapeHtml } from '../src/core/novice/site-html.js';
import { DemoStore } from '../src/core/novice/demo-store.js';
import { PublishStore } from '../src/core/novice/publish-store.js';
import { createDefaultRequirementDraft } from '../src/core/novice/requirements-schema.js';
import { runGuardedAsyncAction } from '../src/renderer/novice/guarded-action.js';
import { isWizardStepDirty, parseMultilineList } from '../src/renderer/NoviceWizardPage.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

it('排队即计数，失败后仍按顺序执行，最后一个写操作结束后可关闭', async () => {
  const gate = new SerialGate();
  const order: number[] = [];
  const read = deferred<void>();
  const last = deferred<void>();
  const first = gate.run(() => { order.push(1); return read.promise; });
  expect(gate.hasActive()).toBe(false);
  const failed = gate.runTracked(async () => { order.push(2); throw Error('failed'); });
  const next = gate.runTracked(() => { order.push(3); return last.promise; });
  expect(gate.hasActive()).toBe(true);
  await Promise.resolve();
  expect(order).toEqual([1]);
  read.resolve();
  await first;
  await expect(failed).rejects.toThrow('failed');
  expect(order).toEqual([1, 2, 3]);
  expect(gate.hasActive()).toBe(true);
  last.resolve();
  await next;
  expect(gate.hasActive()).toBe(false);
});

it.each(['demo', 'publish'])('%s 读取和预检不阻止关闭，写操作排队和执行时都阻止关闭', async (kind) => {
  const read = deferred<never>();
  const write = deferred<never>();
  const getRecordStore = vi.fn().mockReturnValueOnce(read.promise).mockReturnValueOnce(write.promise);
  const opts = { projectRoot: '/unused', getRecordStore };
  const unused = async () => { throw Error('unexpected'); };
  const store = kind === 'demo'
    ? new DemoStore({ ...opts, createTask: unused, getSandboxRunner: unused })
    : new PublishStore({ ...opts, getDemoState: unused, reconcileDemoAfterCodeRollback: unused });
  const reading = store instanceof DemoStore ? store.getState() : store.runPreflight();
  await Promise.resolve();
  expect(getRecordStore).toHaveBeenCalledTimes(1);
  expect(store.hasActiveOperations()).toBe(false);
  const writing = store instanceof DemoStore
    ? store.recordCommitSnapshot({ beforeCommitSha: 'a', afterCommitSha: 'b', summary: 'test' })
    : store.exportStaticZip();
  expect(store.hasActiveOperations()).toBe(true);
  read.reject(Error('read'));
  await expect(reading).rejects.toThrow('read');
  await vi.waitFor(() => expect(getRecordStore).toHaveBeenCalledTimes(2));
  expect(store.hasActiveOperations()).toBe(true);
  write.reject(Error('write'));
  await expect(writing).rejects.toThrow('write');
  expect(store.hasActiveOperations()).toBe(false);
});

it('HTML 五类字符只转义一次', () => {
  expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');
});

it('同步拒绝连点，旧项目不能解锁新项目，卸载后不再更新界面', async () => {
  const old = deferred<string>();
  const fresh = deferred<string>();
  const update = vi.fn();
  const ctx = {
    busyRef: { current: false }, seqRef: { current: 0 }, mountedRef: { current: true },
    setBusy: update, setError: update, onSuccess: update, onSettled: update,
    run: vi.fn(() => old.promise),
  };
  const first = runGuardedAsyncAction(ctx);
  expect(await runGuardedAsyncAction(ctx)).toBeNull();
  expect(ctx.run).toHaveBeenCalledTimes(1);
  ctx.seqRef.current++;
  ctx.busyRef.current = false;
  const second = runGuardedAsyncAction({ ...ctx, run: () => fresh.promise });
  update.mockClear();
  old.reject(Error('stale'));
  expect(await first).toBeNull();
  expect(ctx.busyRef.current).toBe(true);
  expect(update).not.toHaveBeenCalled();
  fresh.resolve('ok');
  expect(await second).toBe('ok');
  expect(ctx.busyRef.current).toBe(false);
  const third = runGuardedAsyncAction({ ...ctx, run: async () => 'late' });
  ctx.mountedRef.current = false;
  update.mockClear();
  expect(await third).toBeNull();
  expect(update).not.toHaveBeenCalled();
  expect(ctx.busyRef.current).toBe(false);
});

it('逐步比较实际保存的字段，保留文本空格、列表顺序和勾选差异', () => {
  const d = createDefaultRequirementDraft();
  const patch = { step1: { siteName: ' ' } };
  expect(isWizardStepDirty(d, 1, patch)).toBe(true);
  expect(isWizardStepDirty(d, 2, patch)).toBe(false);
  expect(isWizardStepDirty(d, 2, { step2: { primaryDevices: ['desktop', 'mobile'] } })).toBe(true);
  expect(isWizardStepDirty(d, 2, { step2: { contactFormEnabled: true } })).toBe(true);
  expect(isWizardStepDirty(d, 3, { step3: { pages: parseMultilineList(' 首页 \n\n关于我们\r\n联系我们 ') } })).toBe(false);
  expect(isWizardStepDirty(d, 3, { step3: { pages: ['首页'] } })).toBe(true);
  expect(isWizardStepDirty(d, 4, { step4: { visualStyle: '简洁' } })).toBe(true);
  expect(isWizardStepDirty(d, 5, { step5: { staticZipFallback: false } })).toBe(true);
  expect(isWizardStepDirty(d, 6, patch)).toBe(false);
  expect(isWizardStepDirty(null, 1, patch)).toBe(false);
  expect(isWizardStepDirty(d, 1, patch, true)).toBe(false);
  d.step6.status = 'approved';
  expect(isWizardStepDirty(d, 1, patch)).toBe(false);
});

it('发布页及三张卡片用词比 a24728e 减半以上，保留全部测试标识与样式限制', () => {
  const pages = ['NovicePublishPage', 'PublishPreflightCard', 'DnsProbeCard', 'RevertTaxonomyCard']
    .map(name => readFileSync(`src/renderer/${name}.tsx`, 'utf8'));
  const all = pages.join('\n');
  const count = (source: string) => {
    const copy = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
    return copy.match(/严格正交|Pre-flight|双通道受控发布|边缘托管|站点静态产物|保底导出|递增|整包 SHA-256 前缀|零外链离线|任意对象存储或已备案境内主机|四维回退分类说明|双轨|门禁|产物指纹|静态|兜底|探测|部署/g)?.length ?? 0;
  };
  expect(count(pages[0]!)).toBeLessThan(57 / 2);
  expect(count(all)).toBeLessThan(92 / 2);
  expect(all).not.toMatch(/https?:\/\/|#[0-9a-f]{3,8}\b|\brgba?\(|<progress\b|%/i);
  const ids = all.match(/data-testid=(?:"[^"]+"|\{[^\n]+?`\})/g) ?? [];
  expect(ids).toHaveLength(80);
  expect(createHash('sha256').update(ids.join('\n')).digest('hex'))
    .toBe('10e577fb0a6646470679c16a8cac96480f557bd5b58a6fe282565b8e72b809aa');
});
