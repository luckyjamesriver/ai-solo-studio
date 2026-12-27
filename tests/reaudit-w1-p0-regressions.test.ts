import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { TaskController } from '../src/core/app/task-controller.js';
import { OpenProjectManager } from '../src/core/app/open-projects.js';
import { AppStore } from '../src/core/app/app-store.js';
import { ProviderProfileStore } from '../src/core/app/provider-profiles.js';
import { TaskPrefs } from '../src/core/app/prefs.js';
import { FakeExecutor } from '../src/core/executor/adapters/fake.js';
import {
  RequirementFrozenError, RequirementsStore, sha256Hex, loadVerifiedFrozenSpec, DEFAULT_REQUIREMENT_RECORD_ID, REQUIREMENTS_COLLECTION,
  renderFrozenSpec, findNoviceTemplate, CloudflarePagesClient, CloudflarePagesConfigStore,
  assembleProductionSiteBundle, StaticBundleSecurityError, buildDeterministicZip, inspectDeterministicZip,
  CloudflareDeploymentFailedError, CloudflareDeploymentPendingError,
} from '../src/core/novice/index.js';
import * as G from '../src/core/git/git.js';
import { withProjectWriteLock } from '../src/core/git/project-lock.js';
import * as locks from '../src/core/git/project-lock.js';
import * as files from '../src/core/persistence/files.js';
import * as worktree from '../src/core/persistence/worktree-fs.js';
import { RecordStore, WriterLockedError } from '../src/core/persistence/index.js';
import { makeRepo, testSandboxRunner, tmpDir } from './helpers.js';

const dirs: string[] = [];
function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
async function temp(repo = false) {
  const dir = repo ? await makeRepo({ 'README.md': '# W1\n' }) : await tmpDir('w1-');
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  vi.restoreAllMocks();
  await RecordStore.closeAll();
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

const def = { name: 'notes', schemaVersion: 1, schema: z.object({ items: z.array(z.string()), title: z.string() }) };
const cmd = (revision: number) => ({ runId: 'r', attemptId: 'a' + revision, expectedRevision: revision - 1 });
const note = (n: number) => ({ title: 'v' + n, items: Array.from({ length: n }, (_, i) => String(i)) });

async function notes() {
  const root = await temp();
  const store = await RecordStore.open(root);
  const repo = store.repo(def);
  for (const n of [1, 2, 3]) await repo.commit('x', cmd(n), note(n));
  const file = store.recordFile(def.name, 'x');
  return { store, repo, file, root, events: await store.events() };
}

describe('W1 记录库与项目锁', () => {
  it('P0-02 读取 v3 遇 EIO 必须中止，不得用日志 v2 覆盖磁盘', async () => {
    const { store, file, root, events } = await notes();
    const bytes = await fs.readFile(file);
    await store.close();
    await fs.writeFile(store.logFile, events.slice(0, 2).map(e => JSON.stringify(e) + '\n').join(''));
    const read = fs.readFile;
    vi.spyOn(fs, 'readFile').mockImplementation(async (p, opts) => {
      if (p === file) throw Object.assign(new Error('EIO'), { code: 'EIO' });
      return read(p, opts);
    });
    await expect(RecordStore.open(root)).rejects.toMatchObject({ code: 'EIO' });
    expect(await read(file)).toEqual(bytes);
    vi.restoreAllMocks();
    expect((await RecordStore.open(root)).report.adopted).toContain('notes/x');
  });

  it.each([
    { append: { absent: ['x'] } }, { append: { title: ['x'] } }, { del: ['absent'] },
    { set: { title: 'wrong' } }, { append: { items: 'bad' } },
  ])('P0-02 跳过无效或不完整的增量 %j，保留原记录', async patch => {
    const { store, file, root, events } = await notes();
    const original = await fs.readFile(file);
    await store.close();
    const broken = { ...events[2], patch };
    if (!('set' in patch)) delete broken.dataSha256; // 旧日志没有摘要
    await fs.writeFile(store.logFile, [...events.slice(0, 2), broken].map(e => JSON.stringify(e) + '\n').join(''));
    const reopened = await RecordStore.open(root);
    expect(reopened.report.warnings.join('')).toContain('notes/x');
    expect(await fs.readFile(file)).toEqual(original);
  });

  it('P0-02 截断后仅剩无连续前序的高版本提交不能降级或覆盖原件', async () => {
    const { store, file, root, events } = await notes();
    const original = await fs.readFile(file);
    await store.close();
    const lone = { ...events[0], revision: 7 };
    await fs.writeFile(store.logFile, JSON.stringify(lone) + '\n');
    const reopened = await RecordStore.open(root);
    expect(reopened.report.rebuilt).toEqual([]);
    expect(await fs.readFile(file)).toEqual(original);
  });

  it('P0-02 增量已断裂时，不能靠重号快照恢复覆盖权限', async () => {
    const { store, file, root, events } = await notes();
    const original = await fs.readFile(file);
    await store.close();
    const duplicate = { ...events[0], seq: 4, revision: 3 };
    const broken = { ...events[2], patch: { del: ['absent'] } };
    await fs.writeFile(store.logFile, [...events.slice(0, 2), broken, duplicate].map(e => JSON.stringify(e) + '\n').join(''));
    await RecordStore.open(root);
    expect(await fs.readFile(file)).toEqual(original);
  });

  it('P0-02 汇总与补偿日志双重失败后禁止继续提交，重开不复活失败提交', async () => {
    const { store, repo, root } = await notes();
    const append = files.appendLineDurable;
    vi.spyOn(files, 'atomicWrite').mockRejectedValueOnce(new Error('ENOSPC'));
    vi.spyOn(files, 'appendLineDurable').mockImplementation(async (file, line) => {
      if (JSON.parse(line).type === 'rollback') throw new Error('rollback failed');
      return append(file, line);
    });
    await expect(repo.commit('x', cmd(4), note(4))).rejects.toThrow(/ENOSPC/);
    await expect(repo.commit('x', cmd(4), note(4))).rejects.toBeInstanceOf(WriterLockedError);
    await store.close();
    expect(await (await RecordStore.open(root)).repo(def).get('x')).toMatchObject({ revision: 3, value: note(3) });
  });

  it('P1-11 readdir EACCES 不得伪装空集合', async () => {
    const { repo } = await notes();
    vi.spyOn(fs, 'readdir').mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }));
    await expect(repo.listAll()).rejects.toMatchObject({ code: 'EACCES' });
  });

  it('P1-12 同 attemptId 精确重放历史版本，历史已丢失则冲突', async () => {
    const { store, repo } = await notes();
    for (const n of [1, 2, 3]) {
      expect(await repo.commit('x', cmd(n), note(99))).toEqual({ ok: true, revision: n, value: note(n), duplicate: true });
    }
    await fs.writeFile(store.logFile, '');
    expect(await repo.commit('x', cmd(2), note(99))).toMatchObject({ ok: false, reason: 'conflict', actual: 3 });
  });

  it('P1-12 仅剩同编号失败尝试与回滚时，不能冒领为成功的历史版本', async () => {
    const { store, repo, events } = await notes();
    const rollback = { ...events[1], type: 'rollback', patch: undefined };
    await fs.writeFile(store.logFile, [events[0], events[1], rollback].map(e => JSON.stringify(e) + '\n').join(''));
    expect(await repo.commit('x', cmd(2), note(99))).toMatchObject({ ok: false, reason: 'conflict', actual: 3 });
  });

  it.each([0, 2])('P1-13 单次写入上限 %i 字节，零进展报错，短写补齐 UTF-8 后才同步', async limit => {
    const file = path.join(await temp(), 'log');
    const handle = await fs.open(file, 'a');
    const write = handle.write.bind(handle);
    const sync = vi.spyOn(handle, 'sync');
    vi.spyOn(handle, 'write').mockImplementation((async (buf: Buffer, offset: number, length: number) =>
      write(buf, offset, Math.min(limit, length))) as typeof handle.write);
    vi.spyOn(fs, 'open').mockResolvedValueOnce(handle);
    if (!limit) {
      await expect(files.appendLineDurable(file, '中🌐')).rejects.toThrow();
      expect(sync).not.toHaveBeenCalled();
    } else {
      await files.appendLineDurable(file, '中🌐');
      expect(await fs.readFile(file, 'utf8')).toBe('中🌐\n');
      expect(sync).toHaveBeenCalledTimes(1);
    }
  });

  it('4.1 仅活跃令牌可重入，延迟子任务在下一位写入者之后进入', async () => {
    const dir = await temp();
    const trigger = signal();
    const order: string[] = [];
    let child!: Promise<void>;
    await withProjectWriteLock(dir, async () => {
      await withProjectWriteLock(dir, async () => { order.push('nested'); });
      child = trigger.promise.then(() => withProjectWriteLock(dir, async () => { order.push('child'); }));
    });
    await withProjectWriteLock(dir, async () => {
      vi.spyOn(fs, 'realpath').mockResolvedValueOnce(dir);
      trigger.resolve();
      await new Promise(resolve => setImmediate(resolve));
      order.push('owner');
    });
    await child;
    expect(order).toEqual(['nested', 'owner', 'child']);
  });
});

const vault = {
  async isAvailable() { return { ok: true as const }; },
  async encrypt(value: string) { return Buffer.from(value).toString('base64'); },
  async decrypt(cipher: string) { return Buffer.from(cipher, 'base64').toString(); },
};

async function project(client?: CloudflarePagesClient) {
  const repo = await temp(true);
  const dataDir = await temp();
  const config = new CloudflarePagesConfigStore(dataDir, vault);
  const ctl = new TaskController({
    repo, prefs: new TaskPrefs(dataDir), makeExecutor: () => new FakeExecutor([]),
    fallbackSandboxRunner: testSandboxRunner(), pickDirectory: async () => null,
    cloudflareConfigStore: config, cloudflareClient: client,
    dnsResolver: { resolveCname: async () => ['first-site.pages.dev'], resolve4: async () => ['1.1.1.1'], resolve6: async () => [] },
    publishFetchFn: async () => new Response('ok'),
    pickZipSavePath: async () => path.join(dataDir, 'site.zip'),
    requireDisclosureAccepted: async () => {},
  });
  const { draft, revision } = await ctl.saveRequirementDraft({
    currentStep: 6,
    step1: { siteName: '林间', oneLinePositioning: '摄影作品展示', coreGoals: ['展示'], targetVisitors: '读者' },
    step2: { coreUserJourney: '浏览图片' },
    step3: { mustHaveFeatures: ['照片展示'] },
    step4: { visualStyle: '极简', templateId: 'astro-portfolio-minimal' },
    step6: { assumptions: [] },
  });
  const store = await RecordStore.open(path.join(repo, '.studio'));
  const dir = path.join(repo, 'docs', 'requirements');
  return { ctl, repo, dir, draft, revision, store, config };
}

describe('W1 R2 冻结中断后修改草稿', () => {
  async function interruptAfterJson() {
    const { ctl, dir, repo, store } = await project();
    const json = path.join(dir, 'spec.v1.0.json');
    const md = path.join(dir, 'spec.v1.0.md');
    const write = worktree.writeWorktreeTextFile;
    const spy = vi.spyOn(worktree, 'writeWorktreeTextFile')
      .mockImplementationOnce(write).mockRejectedValueOnce(new Error('中断 MD 写入'));
    await expect(ctl.freezeRequirementSpec()).rejects.toThrow('中断 MD 写入');
    spy.mockRestore();
    const original = await fs.readFile(json);
    const pending = (await ctl.getRequirementDraft()).draft.step6.pendingFreeze!;
    expect(pending.specJsonSha256).toBe(sha256Hex(original));
    await expect(fs.stat(md)).rejects.toMatchObject({ code: 'ENOENT' });
    return { ctl, repo, store, json, md, original, pending };
  }

  it('A1 修改草稿后一次重冻，替换旧 JSON 并补齐新 MD', async () => {
    const { ctl, json, md } = await interruptAfterJson();
    await ctl.saveRequirementDraft({ step1: { siteName: '林间新站' } });
    const result = await ctl.freezeRequirementSpec();
    expect(result.draft.step6).toMatchObject({ status: 'approved', pendingFreeze: null, frozenVersion: 'v1.0' });
    const body = await fs.readFile(json, 'utf8');
    const doc = await fs.readFile(md, 'utf8');
    expect(JSON.parse(body).chapters.ch0_overview.siteName).toBe('林间新站');
    expect(doc).toContain('林间新站');
    expect([sha256Hex(body), sha256Hex(doc)]).toEqual([result.specJsonSha256, result.specMdSha256]);
  });

  it('A2 新意图已持久化但替换前再次中断，重开后第三次冻结仍成功', async () => {
    const { ctl, store, repo, json, md, original, pending } = await interruptAfterJson();
    await ctl.saveRequirementDraft({ step1: { siteName: '重开后恢复' } });
    vi.spyOn(worktree, 'writeWorktreeTextFile').mockRejectedValueOnce(new Error('替换前中断'));
    await expect(ctl.freezeRequirementSpec()).rejects.toThrow('替换前中断');
    expect(await fs.readFile(json)).toEqual(original);
    await store.close();
    const reopened = new RequirementsStore({ projectRoot: repo, getRecordStore: () => RecordStore.open(path.join(repo, '.studio')) });
    const next = (await reopened.getOrCreateDraft()).draft.step6.pendingFreeze!;
    expect(next.specJsonSha256).not.toBe(pending.specJsonSha256);
    expect(next.ownedJsonSha256s).toEqual(expect.arrayContaining([pending.specJsonSha256, next.specJsonSha256]));
    const result = await reopened.freezeSpec();
    expect(result.draft.step6.pendingFreeze).toBeNull();
    expect(sha256Hex(await fs.readFile(json))).toBe(next.specJsonSha256);
    expect(sha256Hex(await fs.readFile(md))).toBe(next.specMdSha256);
    expect(await fs.readFile(md, 'utf8')).toContain('重开后恢复');
  });

  it('A3 用户手改一个字节后再修订，拒绝覆盖且保留原件', async () => {
    const { ctl, json, md, original, pending } = await interruptAfterJson();
    // 只改变一个缩进字节，JSON 语义不变也不能覆盖。
    original.writeUInt8(0x09, original.indexOf(0x20));
    await fs.writeFile(json, original);
    await ctl.saveRequirementDraft({ step1: { siteName: '不得覆盖' } });
    await expect(ctl.freezeRequirementSpec()).rejects.toBeInstanceOf(RequirementFrozenError);
    expect(await fs.readFile(json)).toEqual(original);
    await expect(fs.stat(md)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await ctl.getRequirementDraft()).draft.step6.pendingFreeze).toEqual(pending);
  });

  it('连续 33 次改稿并中断，两个列表保持有界，磁盘旧稿与新目标都能恢复', async () => {
    const { ctl, json, md, original, pending } = await interruptAfterJson();
    const { draft } = await ctl.getRequirementDraft();
    const old = renderFrozenSpec(draft, findNoviceTemplate(draft.step4.templateId)!, { frozenAt: pending.startedAt });
    await fs.writeFile(md, old.mdText);
    const spy = vi.spyOn(worktree, 'writeWorktreeTextFile').mockRejectedValue(new Error('再次中断'));
    for (let i = 1; i <= 33; i++) {
      await ctl.saveRequirementDraft({ step1: { siteName: '重试' + i } });
      await expect(ctl.freezeRequirementSpec()).rejects.toThrow('再次中断');
    }
    spy.mockRestore();
    const last = (await ctl.getRequirementDraft()).draft.step6.pendingFreeze!;
    expect(last.ownedJsonSha256s).toHaveLength(32);
    expect(last.ownedMdSha256s).toHaveLength(32);
    expect(last.ownedJsonSha256s).toEqual(expect.arrayContaining([sha256Hex(original), last.specJsonSha256]));
    expect(last.ownedMdSha256s).toEqual(expect.arrayContaining([pending.specMdSha256, last.specMdSha256]));
    const write = worktree.writeWorktreeTextFile;
    vi.spyOn(worktree, 'writeWorktreeTextFile').mockImplementationOnce(write).mockRejectedValueOnce(new Error('替换 MD 前中断'));
    await expect(ctl.freezeRequirementSpec()).rejects.toThrow('替换 MD 前中断');
    const replaced = await fs.stat(json);
    expect(sha256Hex(await fs.readFile(json))).toBe(last.specJsonSha256);
    expect(sha256Hex(await fs.readFile(md))).toBe(pending.specMdSha256);
    expect((await ctl.freezeRequirementSpec()).draft.step6.pendingFreeze).toBeNull();
    expect((await fs.stat(json)).ino).toBe(replaced.ino);
    expect(sha256Hex(await fs.readFile(json))).toBe(last.specJsonSha256);
    expect(sha256Hex(await fs.readFile(md))).toBe(last.specMdSha256);
  });

  it('准备记录提交期间原位修改，拒绝替换', async () => {
    const { ctl, json } = await interruptAfterJson();
    await ctl.saveRequirementDraft({ step1: { siteName: '新版' } });
    const write = files.atomicWrite;
    vi.spyOn(files, 'atomicWrite').mockImplementationOnce(async (...args) => {
      await write(...args);
      await fs.writeFile(json, '用户文件');
    });
    await expect(ctl.freezeRequirementSpec()).rejects.toBeInstanceOf(RequirementFrozenError);
    expect(await fs.readFile(json, 'utf8')).toBe('用户文件');
  });

  it('最后一次读取后文件掉包，写入原语按原文件身份拒绝替换', async () => {
    const { ctl, json, original } = await interruptAfterJson();
    await ctl.saveRequirementDraft({ step1: { siteName: '新版' } });
    const write = worktree.writeWorktreeTextFile;
    vi.spyOn(worktree, 'writeWorktreeTextFile').mockImplementationOnce(async (...args) => {
      await fs.rename(json, json + '.old');
      await fs.writeFile(json, '新文件');
      return write(...args);
    });
    await expect(ctl.freezeRequirementSpec()).rejects.toBeInstanceOf(RequirementFrozenError);
    expect(await fs.readFile(json, 'utf8')).toBe('新文件');
    expect(await fs.readFile(json + '.old')).toEqual(original);
  });
});

describe('W1 冻结与修订', () => {
  it.each(['json', 'md', 'both', 'git-error'])('P0-01 未知归属 %s 逐字节保留', async kind => {
    const { ctl, dir } = await project();
    await fs.mkdir(dir, { recursive: true });
    const names = kind === 'both' || kind === 'git-error' ? ['json', 'md'] : [kind];
    for (const ext of names) await fs.writeFile(path.join(dir, 'spec.v1.0.' + ext), '用户原件 ' + ext);
    if (kind === 'git-error') vi.spyOn(G, 'isRepo').mockRejectedValue(new Error('Git unavailable'));
    await expect(ctl.freezeRequirementSpec()).rejects.toBeInstanceOf(RequirementFrozenError);
    expect(await fs.readdir(dir)).toHaveLength(names.length);
    for (const ext of names) expect(await fs.readFile(path.join(dir, 'spec.v1.0.' + ext), 'utf8')).toBe('用户原件 ' + ext);
  });

  it.each(['json', 'both', 'mismatch'])('P0-01 有持久化归属时复用原件 %s，任一指纹不符则整组拒绝', async kind => {
    const { ctl, dir, draft, revision, store } = await project();
    const startedAt = '2026-12-21T00:00:00.000Z';
    const rendered = renderFrozenSpec(draft, findNoviceTemplate(draft.step4.templateId)!, { version: 'v1.0', frozenAt: startedAt });
    const pendingFreeze = {
      version: 'v1.0', attemptId: 'interrupted', startedAt, preExistingJson: false, preExistingMd: false,
      specJsonSha256: rendered.specJsonSha256, specMdSha256: rendered.specMdSha256,
    };
    const next = { ...draft, step6: { ...draft.step6, pendingFreeze } };
    const saved = await store.repo(REQUIREMENTS_COLLECTION).commit(DEFAULT_REQUIREMENT_RECORD_ID,
      { runId: 'novice-requirements', attemptId: 'start', expectedRevision: revision }, next);
    expect(saved.ok).toBe(true);
    await fs.mkdir(dir, { recursive: true });
    const json = path.join(dir, 'spec.v1.0.json');
    const md = path.join(dir, 'spec.v1.0.md');
    await fs.writeFile(json, rendered.jsonText);
    const ino = (await fs.stat(json)).ino;
    if (kind !== 'json') await fs.writeFile(md, kind === 'both' ? rendered.mdText : 'edited');
    if (kind === 'mismatch') {
      await expect(ctl.freezeRequirementSpec()).rejects.toBeInstanceOf(RequirementFrozenError);
      expect(await fs.readFile(md, 'utf8')).toBe('edited');
    } else {
      const frozen = await ctl.freezeRequirementSpec();
      expect(frozen.frozenAt).toBe(startedAt);
      expect(frozen.draft.step6).toMatchObject({ status: 'approved', pendingFreeze: null });
      expect(await fs.readFile(md, 'utf8')).toBe(rendered.mdText);
    }
    expect((await fs.stat(json)).ino).toBe(ino);
    expect(await fs.readFile(json, 'utf8')).toBe(rendered.jsonText);
  });

  it('P0-01 先提交意图，预检后抢占目标也不能覆盖', async () => {
    const { ctl, dir, store } = await project();
    const link = fs.link;
    const target = path.join(dir, 'spec.v1.0.md');
    vi.spyOn(fs, 'link').mockImplementation(async (src, dst) => {
      if (dst === target) await fs.writeFile(target, '抢先写入', { flag: 'wx' });
      return link(src, dst);
    });
    await expect(ctl.freezeRequirementSpec()).rejects.toBeInstanceOf(RequirementFrozenError);
    expect(await fs.readFile(target, 'utf8')).toBe('抢先写入');
    const rec = await store.repo(REQUIREMENTS_COLLECTION).get(DEFAULT_REQUIREMENT_RECORD_ID);
    expect(rec?.value.step6).toMatchObject({ status: 'draft', pendingFreeze: { version: 'v1.0', preExistingMd: false } });
  });

  it('P0-01 双文件已生成但批准失败，不能提前解锁 Demo，重开后复用原文件', async () => {
    const { ctl, dir, repo, store } = await project();
    const write = files.atomicWrite;
    vi.spyOn(files, 'atomicWrite').mockImplementation(async (file, body, opts) => {
      if (JSON.parse(body).data.step6?.status === 'approved') throw new Error('ENOSPC');
      return write(file, body, opts);
    });
    await expect(ctl.freezeRequirementSpec()).rejects.toThrow('ENOSPC');
    vi.restoreAllMocks();
    const original = await fs.readFile(path.join(dir, 'spec.v1.0.json'));
    expect((await ctl.demoGetState()).specFrozen).toBe(false);
    await store.close();
    const next = new TaskController({
      repo, prefs: new TaskPrefs(await temp()), makeExecutor: () => new FakeExecutor([]), pickDirectory: async () => null,
    });
    const frozen = await next.freezeRequirementSpec();
    expect(frozen.draft.step6.pendingFreeze).toBeNull();
    const reopened = await RecordStore.open(path.join(repo, '.studio'));
    expect((await reopened.events()).filter(e => e.type === 'requirements_freeze_pending')).toHaveLength(1);
    expect(await fs.readFile(path.join(dir, 'spec.v1.0.json'))).toEqual(original);
  });

  it('P1-03 以原始字节验摘要，不能让非法 UTF-8 和替代字符共用指纹', async () => {
    const { ctl, dir, repo } = await project();
    await ctl.saveRequirementDraft({ step1: { siteName: '原件\ufffd' } });
    const f = await ctl.freezeRequirementSpec();
    const md = path.join(dir, 'spec.v1.0.md');
    const bytes = await fs.readFile(md);
    const start = bytes.indexOf('\ufffd');
    expect(start).toBeGreaterThan(0);
    await fs.writeFile(md, Buffer.concat([bytes.subarray(0, start), Buffer.from([0xff]), bytes.subarray(start + 3)]));
    await expect(loadVerifiedFrozenSpec(repo, 'v1.0', { expectedSpecMdSha256: f.specMdSha256 })).rejects.toThrow(/摘要/);
  });

  it('P1-03 首次初始化回滚后直接核验 v1.1 双指纹', async () => {
    const { ctl, repo, dir } = await project();
    await ctl.freezeRequirementSpec();
    const boot = await ctl.demoBootstrap({ stage: 'demo_3_candidate' });
    await ctl.demoRevertSnapshot(boot.snapshots[0]!.id);
    await expect(fs.stat(path.join(dir, 'spec.v1.0.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    await ctl.saveRequirementDraft({ reopenForRevision: true, step1: { siteName: '新版' } });
    const next = await ctl.freezeRequirementSpec();
    const digests = { expectedSpecJsonSha256: next.specJsonSha256, expectedSpecMdSha256: next.specMdSha256 };
    expect((await loadVerifiedFrozenSpec(repo, 'v1.1', digests)).spec.specVersion).toBe('v1.1');
    expect((await ctl.demoBootstrap({ stage: 'demo_3_candidate' })).initialized).toBe(true);
    await fs.appendFile(path.join(dir, 'spec.v1.1.md'), 'edited');
    await expect(loadVerifiedFrozenSpec(repo, 'v1.1', digests)).rejects.toThrow(/摘要/);
  });

  it.each(['draft', 'freeze'])('P1-10 %s 写入未完成时阻止关闭', async kind => {
    const { ctl, repo, store } = await project();
    const projects = new OpenProjectManager<RecordStore>();
    projects.open({ id: 'w1-test', controller: ctl, path: repo, recordStore: store });
    const started = signal(), release = signal();
    const write = files.atomicWrite;
    vi.spyOn(files, 'atomicWrite').mockImplementationOnce(async (...args) => {
      started.resolve();
      await release.promise;
      return write(...args);
    });
    const op = kind === 'draft' ? ctl.saveRequirementDraft({ currentStep: 5 }) : ctl.freezeRequirementSpec();
    await started.promise;
    try {
      expect(await ctl.hasRunningTasks()).toBe(true);
      expect((await projects.close('w1-test')).ok).toBe(false);
      expect(projects.has('w1-test')).toBe(true);
    } finally {
      release.resolve();
      await op;
    }
    expect(await ctl.hasRunningTasks()).toBe(false);
    expect((await projects.close('w1-test')).ok).toBe(true);
  });
});

const accountId = 'a'.repeat(32);
const projectName = 'first-site';
const token = 'fixture-only-0001111';
const creds = { accountId, projectName, apiToken: token };
const success = { name: 'deploy', status: 'success' };
const active = { name: 'deploy', status: 'active' };
function mockPages(payload: object, polled?: object) {
  const fetchFn = vi.fn<typeof fetch>(async (url, opts) => {
    const endpoint = String(url);
    const result = endpoint.includes('/deployments') ?
      { id: 'deployment-001', ...(opts?.method === 'GET' && polled ? polled : payload) }
      : endpoint.endsWith('upload-token') ? { jwt: 'mock-only-upload' }
      : endpoint.endsWith('check-missing') ? [] : { name: projectName };
    return Response.json({ success: true, result });
  });
  return { client: new CloudflarePagesClient({ fetchFn, pollIntervalMs: 0, maxPollAttempts: 1 }), fetchFn };
}

describe('W1 静态包与生产状态', () => {
  it.each(['isRepo', 'listTrackedPathsAtCommit', 'readRegularBlobBuffer'] as const)('P0-04 Git %s 失败时禁止回退目录扫描', async op => {
    const repo = await temp(true);
    await fs.writeFile(path.join(repo, 'index.html'), 'index');
    await fs.writeFile(path.join(repo, '.gitignore'), 'private.html\n');
    await G.commitPaths(repo, ['index.html', '.gitignore'], 'site');
    await fs.writeFile(path.join(repo, 'private.html'), 'private');
    const commitSha = await G.headSha(repo);
    vi.spyOn(G, op).mockRejectedValueOnce(new Error('Git I/O'));
    await expect(assembleProductionSiteBundle(repo, { commitSha })).rejects.toBeInstanceOf(StaticBundleSecurityError);
  });

  it('P0-04 取完 Git 清单后篡改的文本、二进制、未跟踪文件均不能进入 ZIP', async () => {
    const repo = await temp(true);
    const index = path.join(repo, 'index.html'), image = path.join(repo, 'photo.png');
    const original = Buffer.from([0, 255, 1, 128]);
    await fs.writeFile(index, '<h1>approved</h1>');
    await fs.writeFile(image, original);
    await G.commitPaths(repo, ['index.html', 'photo.png'], 'site');
    const list = G.listTrackedPathsAtCommit;
    vi.spyOn(G, 'listTrackedPathsAtCommit').mockImplementationOnce(async (...args) => {
      const names = await list(...args);
      await fs.writeFile(index, 'edited');
      await fs.writeFile(image, 'edited');
      await fs.writeFile(path.join(repo, 'private.html'), 'private');
      return names;
    });
    const bundle = await assembleProductionSiteBundle(repo, { commitSha: await G.headSha(repo) });
    const zip = inspectDeterministicZip(buildDeterministicZip(bundle.entries).buffer);
    expect(zip.find(e => e.relativePath === 'index.html')?.content.toString()).toContain('approved');
    expect(zip.find(e => e.relativePath === 'photo.png')?.content).toEqual(original);
    expect(zip.map(e => e.relativePath)).not.toContain('private.html');
  });

  it('P0-04 提交树中 120000 条目即便工作区变成普通文件仍拦截', async () => {
    const repo = await temp(true);
    const index = path.join(repo, 'index.html');
    await fs.symlink('README.md', index);
    await G.commitPaths(repo, ['index.html'], 'symlink');
    await fs.unlink(index);
    await fs.writeFile(index, 'changed');
    vi.spyOn(G, 'dirtyFiles').mockResolvedValueOnce([]);
    await expect(assembleProductionSiteBundle(repo, { commitSha: await G.headSha(repo) })).rejects.toBeInstanceOf(StaticBundleSecurityError);
  });

  for (const kind of ['deploy', 'rollback']) {
    it.each([
      [{ environment: 'preview', stages: [success] }, 'failed'],
      [{ is_skipped: true, latest_stage: success }, 'failed'],
      [{}, 'accepted'], [{ latest_stage: { status: 'success' } }, 'accepted'],
      [{ stages: [], latest_stage: success }, 'accepted'],
      [{ latest_stage: active }, 'in_progress'],
      [{ environment: 'production', stages: [success] }, 'succeeded'],
    ] as const)('P0-05 ' + kind + ' %j → %s', async (payload, outcome) => {
      const { client, fetchFn } = mockPages(payload);
      const op = kind === 'deploy'
        ? client.deployDirectUpload(creds, [{ relativePath: 'index.html', content: Buffer.from('ok'), contentType: 'text/html' }])
        : client.rollbackDeployment(creds, 'deployment-001');
      if (outcome === 'failed') await expect(op).rejects.toBeInstanceOf(CloudflareDeploymentFailedError);
      else await expect(op).resolves.toMatchObject({ deploymentOutcome: outcome });
      const polls = fetchFn.mock.calls.filter(([url]) => String(url).endsWith('/deployments/deployment-001'));
      expect(polls).toHaveLength(['in_progress', 'accepted'].includes(outcome) ? 1 : 0);
    });
  }

  it('P0-05 回滚可轮询确认成功，不能借另一部署的成功冒领', async () => {
    const first = mockPages({ latest_stage: active }, { latest_stage: success });
    await expect(first.client.rollbackDeployment(creds, 'deployment-001')).resolves.toMatchObject({ deploymentOutcome: 'succeeded' });
    const other = mockPages({ latest_stage: active }, { id: 'deployment-002', latest_stage: success });
    await expect(other.client.rollbackDeployment(creds, 'deployment-001')).resolves.toMatchObject({ deploymentOutcome: 'in_progress' });
  });

  it('P0-05 无回滚编号时也要识别明确失败，不能借用历史成功', async () => {
    const { client } = mockPages({ id: undefined, environment: 'preview', latest_stage: success });
    await expect(client.rollbackDeployment(creds, 'deployment-001')).rejects.toBeInstanceOf(CloudflareDeploymentFailedError);
  });
});

describe('W1 凭据与探测', () => {
  it('P0-07 配置提交失败后仍只可读取原账户与原密文，视图不泄露密文', async () => {
    const dir = await temp();
    const app = new AppStore(dir);
    const config = new CloudflarePagesConfigStore(dir, vault);
    expect((await config.saveConfig({ accountId, projectName, token })).ok).toBe(true);
    const write = files.atomicWrite;
    vi.spyOn(files, 'atomicWrite').mockImplementation(async (file, ...args) => {
      if (file.endsWith('cloudflare-pages-config.json')) throw new Error('ENOSPC');
      return write(file, ...args);
    });
    await expect(config.saveConfig({ accountId: 'b'.repeat(32), projectName, token: token + '2222' })).rejects.toThrow('ENOSPC');
    expect(await config.getCredentials()).toEqual(creds);
    expect(await config.getView()).not.toHaveProperty('cipherB64');
    expect(await app.read('cloudflare-pages-secret')).toBeNull();
    expect(await app.read('cloudflare-pages-config')).toMatchObject({ accountId, cipherB64: await vault.encrypt(token) });
  });

  it.each(['save', 'clear'])('P0-07 兼容旧双记录，首次 %s 后退休旧密文', async method => {
    const dir = await temp();
    const app = new AppStore(dir);
    const config = new CloudflarePagesConfigStore(dir, vault);
    const cipherB64 = await vault.encrypt(token);
    await app.update('cloudflare-pages-config', {}, () => ({ accountId, projectName, hasToken: true, tokenLast4: '1111' }));
    await app.update('cloudflare-pages-secret', {}, () => ({ cipherB64 }));
    expect(await config.getCredentials()).toEqual(creds);
    if (method === 'save') {
      expect((await config.saveConfig({ accountId, projectName })).ok).toBe(true);
      expect(await app.read('cloudflare-pages-config')).toMatchObject({ cipherB64 });
      expect(await config.getCredentials()).toEqual(creds);
    } else {
      expect((await config.clearConfig()).configured).toBe(false);
      await expect(config.getCredentials()).rejects.toThrow(/尚未配置/);
    }
    expect(await app.read('cloudflare-pages-secret')).not.toHaveProperty('cipherB64');
  });

  it('P1-07 迟到测活不能覆盖刚保存的新模型与新密钥', async () => {
    const profiles = new ProviderProfileStore(await temp(), vault);
    const input = { presetId: 'deepseek' as const, model: 'deepseek-chat', secret: 'test-only-first-1111' };
    const fast = async () => Response.json({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] });
    const created = await profiles.saveAndTest(input, { fetchImpl: fast });
    if (!created.ok) throw new Error(created.message);
    const id = created.profile.id;
    const started = signal(), release = signal();
    const old = profiles.saveAndTest({ ...input, id, model: 'old' }, {
      fetchImpl: async () => { started.resolve(); await release.promise; return fast(); },
    });
    await started.promise;
    const newer = await profiles.saveAndTest({ ...input, id, model: 'new', secret: 'test-only-new-2222' }, { fetchImpl: fast });
    release.resolve();
    expect(newer.ok).toBe(true);
    expect(await old).toMatchObject({ ok: false, message: expect.stringMatching(/已变更|已更新/) });
    expect((await profiles.getProfile(id))?.model).toBe('new');
    expect(await profiles.getSecret(id)).toBe('test-only-new-2222');
  });

  it.each(['local', 'global'])('P1-14 同域名更换 %s 项目后清空旧 DNS 探测', async target => {
    const { config, ctl } = await project();
    const customDomain = 'www.w1.example.com';
    await config.saveConfig({ accountId, projectName, token });
    await ctl.publishSaveDomain({ customDomain });
    const result = await ctl.publishProbeDns({ checkHttps: true });
    expect(result.state.lastDnsProbe?.expectedTarget).toBe('first-site.pages.dev');
    if (target === 'local') await ctl.publishSaveDomain({ customDomain, projectName: 'changed' });
    else await config.saveConfig({ accountId, projectName: 'changed' });
    const after = await ctl.publishGetState();
    expect(after.cloudflareProjectName).toBe('changed');
    expect(after.lastDnsProbe).toBeNull();
  });
});

const allChecked = { layoutResponsive: true, coreFlow: true, copyAndAssets: true, annotationsResolved: true };
const expectedStage = 'demo_3_candidate' as const;
async function booted(client?: CloudflarePagesClient) {
  const p = await project(client);
  await p.ctl.freezeRequirementSpec();
  const boot = await p.ctl.demoBootstrap({ stage: expectedStage });
  const expectedCommitSha = boot.currentCommitSha!;
  return { ...p, boot, expectedCommitSha };
}

async function advance(repo: string) {
  await fs.appendFile(path.join(repo, 'index.html'), '\n<!-- new save -->');
  await G.commitPaths(repo, ['index.html'], 'new save');
  return G.headSha(repo);
}

describe('W1 版本确认', () => {
  it('P0-06 第四项迟到，旧页面的全量勾选不能解锁新版', async () => {
    const { ctl, repo, expectedCommitSha } = await booted();
    const viewed = { mode: 'user_only', expectedCommitSha, expectedStage };
    await ctl.demoRunAcceptance({ ...viewed, userConfirmations: { ...allChecked, annotationsResolved: false } });
    const head = await advance(repo);
    await ctl.demoRunAcceptance({ mode: 'machine_only' });
    await expect(ctl.demoRunAcceptance({ ...viewed, userConfirmations: allChecked })).rejects.toThrow(/版本/);
    await expect(ctl.demoRunAcceptance({ ...viewed, expectedCommitSha: head, expectedStage: 'demo_1_visual', rejectedReason: '旧阶段' })).rejects.toThrow(/阶段/);
    const current = await ctl.demoGetState();
    expect(current.acceptance.userTrack.confirmations.layoutResponsive).toBe(false);
    expect(current.acceptance.publishUnlocked).toBe(false);
  });

  it('P0-06 人工请求缺版本或阶段均拒绝，含 full 模式和否决请求', async () => {
    const { ctl, expectedCommitSha } = await booted();
    for (const input of [{ mode: 'user_only' }, { userConfirmations: allChecked }, { rejectedReason: '退回', expectedCommitSha }]) {
      await expect(ctl.demoRunAcceptance(input)).rejects.toThrow(/版本|阶段/);
    }
  });

  it.each(['demo', 'code_tag'])('P0-03 %s 排队等待期间另一写入推进 HEAD，拒绝旧确认且保留新保存', async kind => {
    const { ctl, repo, boot, expectedCommitSha } = await booted();
    if (kind === 'code_tag') {
      await ctl.demoRunAcceptance({ expectedCommitSha, expectedStage, userConfirmations: allChecked });
      expect((await ctl.publishExportStaticZip()).release).not.toBeNull();
    }
    const locked = signal(), queued = signal(), release = signal();
    const owner = withProjectWriteLock(repo, async () => {
      locked.resolve();
      await release.promise;
      return advance(repo);
    });
    await locked.promise;
    const lock = locks.withProjectWriteLock;
    vi.spyOn(locks, 'withProjectWriteLock').mockImplementationOnce((root, fn) => {
      queued.resolve();
      return lock(root, fn);
    });
    const op = kind === 'demo' ? ctl.demoRevertSnapshot(boot.snapshots[0]!.id + '@' + expectedCommitSha)
      : ctl.publishRollback({ kind, confirmRollback: true, releaseTag: 'release-v1.0-1', expectedCurrentHeadSha: expectedCommitSha });
    await Promise.race([queued.promise, op.catch(() => undefined)]);
    release.resolve();
    const head = await owner;
    await expect(op).rejects.toThrow(/等待期间项目已有新保存成果/);
    expect(await G.headSha(repo)).toBe(head);
    expect(await fs.readFile(path.join(repo, 'index.html'), 'utf8')).toContain('new save');
    if (kind === 'code_tag') {
      await expect(ctl.publishRollback({ kind, confirmRollback: true, releaseTag: 'release-v1.0-1', expectedCurrentHeadSha: head }))
        .rejects.toThrow(/等待期间项目已有新保存成果/);
    }
  });

  it('P0-07 打包中切换账户，中止上传', async () => {
    const { client, fetchFn } = mockPages({ latest_stage: success });
    const { ctl, config, expectedCommitSha } = await booted(client);
    await config.saveConfig({ accountId, projectName, token });
    await ctl.demoRunAcceptance({ expectedCommitSha, expectedStage, userConfirmations: allChecked });
    const read = G.readRegularBlobBuffer;
    vi.spyOn(G, 'readRegularBlobBuffer').mockImplementationOnce(async (...args) => {
      await config.saveConfig({ accountId: 'b'.repeat(32), projectName, token: token + '2222' });
      return read(...args);
    });
    await expect(ctl.publishDeployCloudflare({
      confirmDeploy: true, expectedAccountId: accountId, expectedCommitSha, expectedProjectName: projectName,
    })).rejects.toThrow(/账户/);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('P0-07 三元确认缺失或错配均不上传，P0-05 回滚未决不改变线上指针', async () => {
    const { client, fetchFn } = mockPages({ latest_stage: success, url: 'https://running.first-site.pages.dev' });
    const { ctl, store, config, expectedCommitSha } = await booted(client);
    await config.saveConfig({ accountId, projectName, token });
    const status = await ctl.demoRunAcceptance({ expectedCommitSha, expectedStage, userConfirmations: allChecked });
    expect(status.acceptance.publishUnlocked).toBe(true);
    const input = { confirmDeploy: true, expectedAccountId: accountId, expectedCommitSha, expectedProjectName: projectName };
    for (const bad of [
      { confirmDeploy: true }, { ...input, expectedAccountId: 'b'.repeat(32) },
      { ...input, expectedCommitSha: 'd'.repeat(40) }, { ...input, expectedProjectName: 'another' },
    ]) await expect(ctl.publishDeployCloudflare(bad)).rejects.toThrow(/确认|不一致/);
    expect(fetchFn).not.toHaveBeenCalled();
    const deployed = await ctl.publishDeployCloudflare(input);
    expect(deployed.state.latestDeploymentId).toBe('deployment-001');
    fetchFn.mockImplementation(async () => Response.json({
      success: true, result: { id: 'pending-002', url: 'https://pending.first-site.pages.dev', latest_stage: active },
    }));
    await expect(ctl.publishRollback({ kind: 'edge_deployment', confirmRollback: true, deploymentId: 'deployment-001' }))
      .rejects.toBeInstanceOf(CloudflareDeploymentPendingError);
    const after = await ctl.publishGetState();
    expect(after.latestDeploymentId).toBe(deployed.state.latestDeploymentId);
    expect(after.latestDeploymentDomain).toBe(deployed.state.latestDeploymentDomain);
    expect((await store.events()).some(e => e.type === 'novice_publish_edge_rollback_pending')).toBe(true);
  });
});
