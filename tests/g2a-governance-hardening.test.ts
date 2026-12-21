import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TaskPrefs } from '../src/core/app/prefs.js';
import { SubscriptionCliStore } from '../src/core/app/subscription-clis.js';
import { TaskController } from '../src/core/app/task-controller.js';
import { resolveCapabilities } from '../src/core/capabilities/model.js';
import { AcpExecutor } from '../src/core/executor/adapters/acp.js';
import { FakeExecutor } from '../src/core/executor/adapters/fake.js';
import type { FullTrustRecords } from '../src/core/executor/modes.js';
import {
  buildSeatbeltProfile,
  SeatbeltSandboxRunner,
} from '../src/core/executor/sandbox/seatbelt.js';
import type { ExecutorEvent } from '../src/core/executor/types.js';
import { RecordStore } from '../src/core/persistence/index.js';
import { writeWorktreeTextFile } from '../src/core/persistence/worktree-fs.js';
import { MESSAGES } from '../src/core/task/messages.js';
import { FakeThinker } from '../src/core/thinking/fake.js';

const cleanDirs: string[] = [];

const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@local',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@local',
};

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  cleanDirs.push(dir);
  return fs.realpath(dir);
}

async function makeGitRepo(files: Record<string, string>): Promise<string> {
  const dir = await makeTempDir('studio-g2a-repo-');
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

async function collectEvents(events: AsyncIterable<ExecutorEvent>): Promise<ExecutorEvent[]> {
  const out: ExecutorEvent[] = [];
  for await (const ev of events) out.push(ev);
  return out;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

async function waitPidDead(pid: number, timeoutMs = 2000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return !isPidAlive(pid);
}

afterEach(async () => {
  vi.restoreAllMocks();
  await RecordStore.closeAll().catch(() => undefined);
  while (cleanDirs.length > 0) {
    await fs.rm(cleanDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => undefined);
  }
});

describe('G2A 回归 1 · Seatbelt 永久红线与 APFS 大小写 .git 保护', () => {
  it('buildSeatbeltProfile：fullTrust 仍输出敏感目录读写拒绝与 .git 写拒绝；worktree_read_only 强制只读且拦截 .GIT 变体', async () => {
    const root = await makeTempDir('studio-g2a-sb-prof-');
    const wt = path.join(root, 'wt');
    const vHome = path.join(root, 'vhome');
    const vSsh = path.join(vHome, '.ssh');
    const vClaude = path.join(vHome, '.claude.json');
    await fs.mkdir(wt, { recursive: true });
    await fs.mkdir(vSsh, { recursive: true });

    // 1. fullTrust: true 必须追加后置敏感目录读写拒绝与 .git 写拒绝
    const fullCaps = resolveCapabilities({
      constructionMode: 'full_trust',
      fileAccess: 'worktree_write',
      extraWritableDirs: [path.join(root, 'extra')],
    });
    const fullProfile = buildSeatbeltProfile({
      cwd: wt,
      capabilities: fullCaps,
      denyRead: [vSsh, vClaude],
      fullTrust: true,
    });
    expect(fullProfile).toContain('(allow default)');
    expect(fullProfile).toContain('(deny file-read* file-write*');
    expect(fullProfile).toContain(`(subpath "${vSsh}")`);
    expect(fullProfile).toContain(`(subpath "${vClaude}")`);
    expect(fullProfile).toContain('(deny file-write*');
    expect(fullProfile).toContain(`(literal "${path.join(wt, '.git')}")`);
    expect(fullProfile).toContain(`(subpath "${path.join(wt, '.git')}")`);

    // 2. worktree_read_only 即便传入 fullTrust: true 也强制走受限只读档
    const roCaps = resolveCapabilities({
      constructionMode: 'full_trust',
      fileAccess: 'worktree_read_only',
    });
    const roProfile = buildSeatbeltProfile({
      cwd: wt,
      capabilities: roCaps,
      denyRead: [vSsh],
      fullTrust: true,
    });
    expect(roProfile).toContain('(deny default)');
    expect(roProfile).not.toContain('(allow default)');
    expect(roProfile).toContain('(allow file-write* (literal "/dev/null") (literal "/dev/dtracehelper"))');
    expect(roProfile).not.toContain(`(subpath "${wt}")`);

    // 3. 传入 .GIT / .Git 变体路径时，standard 模式禁止放行写入，fullTrust 模式显式拒绝写入
    const upperGitRoot = path.join(root, 'repo', '.GIT');
    const stdWithUpperGit = buildSeatbeltProfile({
      cwd: wt,
      capabilities: {
        ...resolveCapabilities({ constructionMode: 'standard' }),
        extraWritableDirs: [upperGitRoot],
      },
      denyRead: [vSsh],
    });
    expect(stdWithUpperGit).not.toContain(`(allow file-write* (subpath "${upperGitRoot}")`);
    expect(stdWithUpperGit).toContain(`(literal "${upperGitRoot}")`);

    const fullWithUpperGit = buildSeatbeltProfile({
      cwd: upperGitRoot,
      capabilities: fullCaps,
      denyRead: [vSsh],
      fullTrust: true,
    });
    expect(fullWithUpperGit).toContain(`(deny file-write*`);
    expect(fullWithUpperGit).toContain(`(literal "${upperGitRoot}")`);
  });

  const macIt = process.platform === 'darwin' ? it : it.skip;

  macIt(
    'macOS 真实 SeatbeltSandboxRunner：full_trust 允许写副本外临时目录，但读/写虚拟敏感目录与写 .git/.GIT 均被内核 EPERM 拦截',
    async () => {
      const root = await makeTempDir('studio-g2a-sb-real-');
      const vHome = path.join(root, 'vhome');
      const vSsh = path.join(vHome, '.ssh');
      const vClaude = path.join(vHome, '.claude.json');
      const outsideDir = path.join(root, 'outside');
      const mainRepo = path.join(root, 'repo');

      await fs.mkdir(vSsh, { recursive: true });
      await fs.mkdir(outsideDir, { recursive: true });
      await fs.mkdir(mainRepo, { recursive: true });
      await fs.writeFile(path.join(vSsh, 'id_rsa'), 'VIRTUAL_SECRET_KEY', 'utf8');
      await fs.writeFile(vClaude, '{"token":"virtual"}', 'utf8');

      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: mainRepo });
      await fs.writeFile(path.join(mainRepo, 'index.txt'), 'hello\n', 'utf8');
      execFileSync('git', ['add', '-A'], { cwd: mainRepo });
      execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: mainRepo, env: gitEnv });

      const worktree = path.join(root, 'wt');
      execFileSync('git', ['worktree', 'add', '-q', '-b', 'g2a-ft', worktree], { cwd: mainRepo });

      const confirmedRecords: FullTrustRecords = {
        get: async () => ({ fullTrustConfirmedAt: new Date().toISOString() }),
      };
      const fullCaps = resolveCapabilities({ constructionMode: 'full_trust', fileAccess: 'worktree_write' });
      const runner = new SeatbeltSandboxRunner({ denyRead: [vSsh, vClaude] });

      // 1. full_trust 下可写入副本外临时目录
      const outsideFile = path.join(outsideDir, 'allowed-full-trust.txt');
      const rOut = await runner.runCommand({
        cwd: worktree,
        argv: [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(outsideFile)}, 'ok')`],
        env: {},
        timeoutMs: 5000,
        capabilities: fullCaps,
        taskId: 'g2a-ft-1',
        fullTrustRecords: confirmedRecords,
      });
      expect(rOut.status).toBe('ran');
      if (rOut.status === 'ran') expect(rOut.exitCode).toBe(0);
      expect(await fs.readFile(outsideFile, 'utf8')).toBe('ok');

      // 2. 读取与写入虚拟敏感目录均被内核 EPERM 拦截
      const rReadSsh = await runner.runCommand({
        cwd: worktree,
        argv: [process.execPath, '-e', `require('fs').readFileSync(${JSON.stringify(path.join(vSsh, 'id_rsa'))}, 'utf8')`],
        env: {},
        timeoutMs: 5000,
        capabilities: fullCaps,
        taskId: 'g2a-ft-2',
        fullTrustRecords: confirmedRecords,
      });
      expect(rReadSsh.status).toBe('ran');
      if (rReadSsh.status === 'ran') {
        expect(rReadSsh.exitCode).not.toBe(0);
        expect(rReadSsh.stderr).toMatch(/EPERM|not permitted/i);
      }

      const rWriteClaude = await runner.runCommand({
        cwd: worktree,
        argv: [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(vClaude)}, 'pwn')`],
        env: {},
        timeoutMs: 5000,
        capabilities: fullCaps,
        taskId: 'g2a-ft-3',
        fullTrustRecords: confirmedRecords,
      });
      expect(rWriteClaude.status).toBe('ran');
      if (rWriteClaude.status === 'ran') {
        expect(rWriteClaude.exitCode).not.toBe(0);
        expect(rWriteClaude.stderr).toMatch(/EPERM|not permitted/i);
      }
      expect(await fs.readFile(vClaude, 'utf8')).toBe('{"token":"virtual"}');

      // 3. 在真实关联工作树 cwd=worktree 下：写入 worktree/.git 指针、gitdir/HEAD、主仓 .git/HEAD 与 .GIT/HEAD 均被内核 EPERM 拦截
      const wtGitDir = path.join(mainRepo, '.git', 'worktrees', 'wt');
      const fullWtProfile = buildSeatbeltProfile({
        cwd: worktree,
        capabilities: fullCaps,
        denyRead: [vSsh, vClaude],
        fullTrust: true,
      });
      expect(fullWtProfile).toContain(`(subpath "${wtGitDir}")`);
      expect(fullWtProfile).toContain(`(subpath "${path.join(mainRepo, '.git')}")`);

      for (const [label, targetPath] of [
        ['worktree/.git', path.join(worktree, '.git')],
        ['worktree gitdir HEAD', path.join(wtGitDir, 'HEAD')],
        ['mainRepo/.git/HEAD', path.join(mainRepo, '.git', 'HEAD')],
        ['mainRepo/.GIT/HEAD', path.join(mainRepo, '.GIT', 'HEAD')],
      ] as const) {
        const res = await runner.runCommand({
          cwd: worktree,
          argv: [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(targetPath)}, 'corrupt')`],
          env: {},
          timeoutMs: 5000,
          capabilities: fullCaps,
          taskId: `g2a-ft-${label}`,
          fullTrustRecords: confirmedRecords,
        });
        expect(res.status, label).toBe('ran');
        if (res.status === 'ran') {
          expect(res.exitCode, label).not.toBe(0);
          expect(res.stderr, label).toMatch(/EPERM|not permitted/i);
        }
      }
    },
    30_000,
  );
});

describe('G2A 回归 2 · worktree-fs FIFO 非阻塞拒绝与 link 后 unlink 异常收敛', () => {
  const posixIt = process.platform !== 'win32' ? it : it.skip;

  posixIt('无写端命名管道（FIFO）在 < 200ms 内非阻塞抛 WorktreeSecurityError(NON_REGULAR_FILE)', async () => {
    const wt = await makeTempDir('studio-g2a-fifo-');
    const fifoPath = path.join(wt, 'pipe.fifo');
    execFileSync('mkfifo', [fifoPath]);

    const t0 = Date.now();
    await expect(
      writeWorktreeTextFile(fifoPath, 'should-not-block', { allowedRoots: [wt] }),
    ).rejects.toMatchObject({ name: 'WorktreeSecurityError', code: 'NON_REGULAR_FILE' });
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(200);
  });

  it('新建文件 link 后 unlink(tmpPath) 报 EIO 时收敛至 nlink === 1；双失败时回滚目标并重抛原 unlink 错误', async () => {
    const wt = await makeTempDir('studio-g2a-unlink-');
    const listTmps = async () => (await fs.readdir(wt)).filter((n) => n.startsWith('.studio-wt-tmp-'));
    const origUnlink = fs.unlink.bind(fs);

    // 场景 A：unlink(tmpPath) 报 EIO，自动通过 rename 收敛至单链接 nlink === 1 且无暂存残留
    const targetRecover = path.join(wt, 'recovered.txt');
    const spyUnlinkOnlyTmp = vi.spyOn(fs, 'unlink').mockImplementation(async (p) => {
      if (path.basename(String(p)).startsWith('.studio-wt-tmp-')) {
        throw Object.assign(new Error('EIO: tmp unlink failed'), { code: 'EIO' });
      }
      return origUnlink(p);
    });
    await writeWorktreeTextFile(targetRecover, 'recovered-ok', { allowedRoots: [wt] });
    spyUnlinkOnlyTmp.mockRestore();

    const stRecover = await fs.lstat(targetRecover);
    expect(stRecover.nlink).toBe(1);
    expect(await fs.readFile(targetRecover, 'utf8')).toBe('recovered-ok');
    expect(await listTmps()).toEqual([]);

    // 场景 B：unlink(tmpPath) 与 rename 双失败，必须回滚 safeTarget 并重抛原 unlink 错误（绝不残留 nlink === 2）
    const targetDualFail = path.join(wt, 'dual-fail.txt');
    const unlinkEio = Object.assign(new Error('EIO: primary unlink failed'), { code: 'EIO' });
    const spyDualUnlink = vi.spyOn(fs, 'unlink').mockImplementation(async (p) => {
      if (path.basename(String(p)).startsWith('.studio-wt-tmp-')) {
        throw unlinkEio;
      }
      return origUnlink(p);
    });
    const spyDualRename = vi.spyOn(fs, 'rename').mockImplementation(async () => {
      throw Object.assign(new Error('EIO: rename fallback failed'), { code: 'EIO' });
    });

    let caught: unknown;
    try {
      await writeWorktreeTextFile(targetDualFail, 'should-rollback', { allowedRoots: [wt] });
    } catch (e) {
      caught = e;
    } finally {
      spyDualUnlink.mockRestore();
      spyDualRename.mockRestore();
    }
    expect(caught).toBe(unlinkEio);
    await expect(fs.lstat(targetDualFail)).rejects.toMatchObject({ code: 'ENOENT' });

    // 场景 C（P1-1）：link 成功后目标被外部进程原子替换为新 inode，同时 unlink(tmpPath) 报 EIO：
    // 绝不可 rename 覆盖外部新文件，必须重抛原 unlink 错误并保留外部内容
    const targetReplaced = path.join(wt, 'replaced-by-other.txt');
    const replacedUnlinkErr = Object.assign(new Error('EIO: replaced unlink failed'), { code: 'EIO' });
    let replacedOnce = false;
    const spyReplacedUnlink = vi.spyOn(fs, 'unlink').mockImplementation(async (p) => {
      if (path.basename(String(p)).startsWith('.studio-wt-tmp-')) {
        if (!replacedOnce) {
          replacedOnce = true;
          const otherTmp = path.join(wt, 'external-save.tmp');
          await fs.writeFile(otherTmp, 'EXTERNAL_SAVED_CONTENT', 'utf8');
          await fs.rename(otherTmp, targetReplaced);
        }
        throw replacedUnlinkErr;
      }
      return origUnlink(p);
    });
    let caughtReplaced: unknown;
    try {
      await writeWorktreeTextFile(targetReplaced, 'STALE_STAGED_CONTENT', { allowedRoots: [wt] });
    } catch (e) {
      caughtReplaced = e;
    } finally {
      spyReplacedUnlink.mockRestore();
    }
    expect(caughtReplaced).toBe(replacedUnlinkErr);
    expect(await fs.readFile(targetReplaced, 'utf8')).toBe('EXTERNAL_SAVED_CONTENT');

    // 场景 D（P1-2）：unlink(tmpPath) 报 EIO 后 lstat 也报 EIO，绝不可将异常吞成 null 而静默放行 nlink === 2
    const targetLstatFail = path.join(wt, 'lstat-eio.txt');
    const lstatUnlinkErr = Object.assign(new Error('EIO: unlink before lstat fail'), { code: 'EIO' });
    const origLstat = fs.lstat.bind(fs);
    let hitTmpUnlink = false;
    const spyLstatUnlink = vi.spyOn(fs, 'unlink').mockImplementation(async (p) => {
      if (path.basename(String(p)).startsWith('.studio-wt-tmp-')) {
        hitTmpUnlink = true;
        throw lstatUnlinkErr;
      }
      return origUnlink(p);
    });
    const spyLstat = vi.spyOn(fs, 'lstat').mockImplementation(async (p, ...rest) => {
      if (hitTmpUnlink && String(p) === targetLstatFail) {
        throw Object.assign(new Error('EIO: lstat failed'), { code: 'EIO' });
      }
      return origLstat(p, ...rest);
    });
    let caughtLstatFail: unknown;
    try {
      await writeWorktreeTextFile(targetLstatFail, 'should-not-silent-pass', { allowedRoots: [wt] });
    } catch (e) {
      caughtLstatFail = e;
    } finally {
      spyLstat.mockRestore();
      spyLstatUnlink.mockRestore();
    }
    expect(caughtLstatFail).toBe(lstatUnlinkErr);
  });
});

describe('G2A 回归 3 · acp.ts 正常结单后常驻子进程自动回收与结单后 stop() 回收', () => {
  it('session/prompt 返回 end_turn 后拒不退出的子进程会被自动回收，且结单后调用 stop() 立即回收不留孤儿进程', async () => {
    const dataDir = await makeTempDir('studio-g2a-acp-data-');
    const workDir = await makeTempDir('studio-g2a-acp-work-');
    const scriptDir = await makeTempDir('studio-g2a-acp-script-');

    const store = new SubscriptionCliStore(dataDir);
    await store.testAndEnable(
      { cliId: 'agy', riskAck: true },
      async () => ({ installed: true, loggedIn: 'unknown', version: '1.5.3' }),
    );

    const makeResidentScript = async (name: string, ignoreSigterm: boolean): Promise<string> => {
      const scriptPath = path.join(scriptDir, name);
      await fs.writeFile(
        scriptPath,
        [
          ignoreSigterm ? "process.on('SIGTERM', () => {});" : '',
          'setInterval(() => {}, 1000);',
          'function send(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }',
          "let buf = '';",
          "process.stdin.setEncoding('utf8');",
          "process.stdin.on('data', (d) => {",
          '  buf += d;',
          '  let i;',
          "  while ((i = buf.indexOf('\\n')) >= 0) {",
          '    const line = buf.slice(0, i).trim();',
          '    buf = buf.slice(i + 1);',
          '    if (!line) continue;',
          '    const m = JSON.parse(line);',
          "    if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1 } });",
          "    else if (m.method === 'session/new') send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's-res' } });",
          "    else if (m.method === 'session/prompt') send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });",
          '  }',
          '});',
        ].join('\n'),
        'utf8',
      );
      return scriptPath;
    };

    // 子场景 A：不调用 stop()，常驻子进程在 end_turn 后经 200ms 宽限期自动走 SIGTERM -> SIGKILL 回收
    const autoScript = await makeResidentScript('resident-auto.mjs', false);
    const execAuto = new AcpExecutor({
      cliId: 'agy',
      command: process.execPath,
      prefixArgs: [autoScript],
      riskGate: store,
      killGraceMs: 80,
    });
    const runAuto = execAuto.start({ cwd: workDir, prompt: 'resident auto reclaim', capabilities: resolveCapabilities() });
    const autoEvents = await collectEvents(runAuto.events);
    const autoPid = runAuto.pid;
    expect(typeof autoPid).toBe('number');
    const autoExit = autoEvents.find((e) => e.type === 'exit');
    expect(autoExit?.type === 'exit' && autoExit.outcome.kind === 'exited' && autoExit.outcome.code === 0).toBe(true);
    expect(await waitPidDead(autoPid!, 2000)).toBe(true);

    // 子场景 B：顽固忽略 stdin EOF 与 SIGTERM 的子进程，结单后立即调用 stop() 必须立即回收（严于 200ms 自动宽限期）
    const stubbornScript = await makeResidentScript('resident-stubborn.mjs', true);
    const execStubborn = new AcpExecutor({
      cliId: 'agy',
      command: process.execPath,
      prefixArgs: [stubbornScript],
      riskGate: store,
      killGraceMs: 40,
    });
    const runStubborn = execStubborn.start({
      cwd: workDir,
      prompt: 'resident post-finish stop',
      capabilities: resolveCapabilities(),
    });
    const stubbornEvents = await collectEvents(runStubborn.events);
    const stubbornPid = runStubborn.pid;
    expect(typeof stubbornPid).toBe('number');
    const stubbornExit = stubbornEvents.find((e) => e.type === 'exit');
    expect(stubbornExit?.type === 'exit' && stubbornExit.outcome.kind === 'exited' && stubbornExit.outcome.code === 0).toBe(true);
    const stopStart = Date.now();
    await runStubborn.stop();
    expect(await waitPidDead(stubbornPid!, 2000)).toBe(true);
    expect(Date.now() - stopStart).toBeLessThan(180);
  });
});

describe('G2A 回归 4 · TaskController.modifyDiscussionRequirements 并发互斥与探测期间状态变更防误弃', () => {
  it('并发双击仅建 1 个新草稿；探测期间原任务进入 planned 时拒绝放弃旧任务', async () => {
    const repo = await makeGitRepo({ 'index.html': '<h1>v0</h1>\n' });
    const dataDir = await makeTempDir('studio-g2a-ctl-');

    let gateMode: 'hold' | 'transition_planned' | 'pass' = 'pass';
    let releaseHold: (() => void) | undefined;
    let notifyEnteredHold: (() => void) | undefined;
    let holdEntered = new Promise<void>((r) => {
      notifyEnteredHold = r;
    });
    let transitionTargetId = '';

    const ctl = new TaskController({
      repo,
      makeExecutor: () => new FakeExecutor([]),
      pickDirectory: async () => null,
      prefs: new TaskPrefs(dataDir),
      getVerifiedExecutors: async () => {
        if (gateMode === 'hold') {
          notifyEnteredHold?.();
          await new Promise<void>((r) => {
            releaseHold = r;
          });
        } else if (gateMode === 'transition_planned' && transitionTargetId) {
          gateMode = 'pass';
          const { TaskStore } = await import('../src/core/task/store.js');
          const ts = new TaskStore(repo);
          const raw = (await ts.get(transitionTargetId))!;
          raw.state = 'planned';
          await ts.save(raw);
        }
        return [{ id: 'codex', label: 'Codex（本机）', kind: 'codex', officialEndpoint: true }];
      },
      makeThinkers: (preset) => ({
        preset,
        planner: new FakeThinker([], { available: true }, { id: 'codex', service: 'Codex' }),
        single: true,
      }),
    });

    // 1. 并发双击互斥：第二次调用及并发 savePlan/setTaskExecutor 均立即报 MESSAGES.busy，最终仅建 1 个新草稿
    const t1 = await ctl.create('初始讨论需求 1');
    gateMode = 'hold';
    const firstP = ctl.modifyDiscussionRequirements(t1.id, '修改后的需求 1A');
    await holdEntered;
    await expect(ctl.modifyDiscussionRequirements(t1.id, '修改后的需求 1B')).rejects.toThrow(MESSAGES.busy);
    await expect(
      ctl.savePlan(t1.id, { goal: '并发保存计划', criteria: [], mode: 'standard', network: false }),
    ).rejects.toThrow(MESSAGES.busy);
    await expect(ctl.setTaskExecutor(t1.id, 'codex')).rejects.toThrow(MESSAGES.busy);
    gateMode = 'pass';
    releaseHold?.();
    const rebuilt1 = await firstP;
    expect(rebuilt1.id).not.toBe(t1.id);
    expect(rebuilt1.state).toBe('draft');

    const tasksAfterDoubleClick = await ctl.listTasksRaw();
    const activeDrafts = tasksAfterDoubleClick.filter((t) => t.state === 'draft');
    const discardedTasks = tasksAfterDoubleClick.filter((t) => t.state === 'discarded');
    expect(activeDrafts).toHaveLength(1);
    expect(activeDrafts[0]!.id).toBe(rebuilt1.id);
    expect(discardedTasks.map((t) => t.id)).toContain(t1.id);

    // 2. 探测期间原任务已进入 planned：拒绝放弃旧任务且不新建草稿
    gateMode = 'pass';
    const t2 = await ctl.create('初始讨论需求 2');
    transitionTargetId = t2.id;
    gateMode = 'transition_planned';
    await expect(ctl.modifyDiscussionRequirements(t2.id, '不应覆盖已计划任务')).rejects.toThrow(/只有讨论中的任务/);
    gateMode = 'pass';

    const t2After = await ctl.get(t2.id);
    expect(t2After.state).toBe('planned');
    const allTasks = await ctl.listTasksRaw();
    expect(allTasks.filter((t) => t.request === '不应覆盖已计划任务')).toHaveLength(0);
  });
});

describe('G2A 回归 5 · src/main/index.ts 打开项目代际复核与 RecordStore 租约防泄漏', () => {
  it('迟到慢速打开请求不覆盖活跃项目且关闭自身 RecordStore；同仓并发不误关共享库；窗口关闭后同样释放租约', async () => {
    const dataDir = await makeTempDir('studio-g2a-main-data-');
    const repoA = await makeGitRepo({ 'a.txt': 'a\n' });
    const repoB = await makeGitRepo({ 'b.txt': 'b\n' });
    const repoC = await makeGitRepo({ 'c.txt': 'c\n' });
    const repoD = await makeGitRepo({ 'd.txt': 'd\n' });
    const repoE = await makeGitRepo({ 'e.txt': 'e\n' });
    const nonGitDir = await makeTempDir('studio-g2a-nongit-');

    const handlers = new Map<string, (e: unknown, ...args: unknown[]) => Promise<unknown> | unknown>();
    let pickedDir = repoA;
    const senderMap = new WeakMap<object, FakeBrowserWindow>();
    const openWindows: FakeBrowserWindow[] = [];

    class FakeBrowserWindow {
      destroyed = false;
      private readonly listeners = new Map<string, Array<() => void>>();
      readonly webContents = {
        setWindowOpenHandler: () => undefined,
        on: () => undefined,
        send: () => undefined,
      };
      constructor(_opts?: unknown) {
        openWindows.push(this);
        senderMap.set(this.webContents, this);
      }
      on(ev: string, fn: () => void) {
        const list = this.listeners.get(ev) ?? [];
        list.push(fn);
        this.listeners.set(ev, list);
      }
      emitClosed() {
        this.destroyed = true;
        for (const fn of this.listeners.get('closed') ?? []) fn();
      }
      isDestroyed() {
        return this.destroyed;
      }
      isMinimized() {
        return false;
      }
      restore() {}
      focus() {}
      loadURL() {
        return Promise.resolve();
      }
      loadFile() {
        return Promise.resolve();
      }
      static fromWebContents(sender: object) {
        return senderMap.get(sender) ?? null;
      }
      static getAllWindows() {
        return openWindows.filter((w) => !w.destroyed);
      }
    }

    vi.resetModules();
    vi.doMock('electron', () => ({
      app: {
        getPath: () => dataDir,
        isPackaged: false,
        requestSingleInstanceLock: () => true,
        on: () => undefined,
        whenReady: () => Promise.resolve(),
        quit: () => undefined,
      },
      BrowserWindow: FakeBrowserWindow,
      dialog: {
        showOpenDialog: async () => ({ canceled: false, filePaths: [pickedDir] }),
      },
      ipcMain: {
        handle: (ch: string, fn: (e: unknown, ...args: unknown[]) => Promise<unknown> | unknown) => {
          handlers.set(ch, fn);
        },
      },
      safeStorage: {
        isAsyncEncryptionAvailable: async () => false,
        getSelectedStorageBackend: () => 'basic_text',
        encryptStringAsync: async (s: string) => Buffer.from(s, 'utf8'),
        decryptStringAsync: async (b: Buffer) => ({ result: b.toString('utf8') }),
      },
      shell: {
        openExternal: async () => undefined,
        openPath: async () => '',
        showItemInFolder: () => undefined,
      },
    }));
    vi.doMock('../src/core/persistence/volume.js', () => ({
      localApfsProbe: async () => ({ ok: true as const }),
      requireLocalVolume: async () => undefined,
    }));
    vi.doMock('../src/core/thinking/codex.js', () => ({
      CodexThinker: class {
        async detect() {
          return { available: false, note: 'mocked' };
        }
      },
    }));

    let importedRecordStore: typeof RecordStore | undefined;
    try {
      const [{ RecentProjects }, persistenceMod] = await Promise.all([
        import('../src/core/app/recent.js'),
        import('../src/core/persistence/index.js'),
      ]);
      importedRecordStore = persistenceMod.RecordStore;
      await import('../src/main/index.js');
      // 等待 app.whenReady().then(() => createWindow())
      await new Promise((r) => setTimeout(r, 20));
      const mainWin = openWindows[0]!;
      expect(mainWin).toBeDefined();
      const fakeEvent = { sender: mainWin.webContents };

      const choose = handlers.get('project:choose')!;
      const initProject = handlers.get('project:init')!;
      const listOpen = handlers.get('projects:listOpen')!;
      const createTask = handlers.get('tasks:create')!;

      const openedByRoot = new Map<string, RecordStore>();
      const closedStores = new Set<RecordStore>();
      const origStoreOpen = importedRecordStore.open.bind(importedRecordStore);
      const origStoreClose = importedRecordStore.prototype.close;
      let failNextOpenDir: string | null = null;
      const storeOpenSpy = vi.spyOn(importedRecordStore, 'open').mockImplementation(async (root, opts) => {
        if (failNextOpenDir && root === failNextOpenDir) {
          failNextOpenDir = null;
          throw new persistenceMod.WriterLockedError(root, 'injected concurrent open failure');
        }
        const s = await origStoreOpen(root, opts);
        openedByRoot.set(root, s);
        return s;
      });
      const storeCloseSpy = vi.spyOn(importedRecordStore.prototype, 'close').mockImplementation(async function (
        this: RecordStore,
      ) {
        closedStores.add(this);
        return origStoreClose.call(this);
      });

      const origRecord = RecentProjects.prototype.record;
      const gates = new Map<string, { entered: () => void; wait: Promise<void>; release: () => void }>();
      const makeGate = (targetPath: string) => {
        let entered!: () => void;
        let release!: () => void;
        const enteredP = new Promise<void>((r) => {
          entered = r;
        });
        const wait = new Promise<void>((r) => {
          release = r;
        });
        gates.set(targetPath, { entered, wait, release });
        return { enteredP, release };
      };
      const recordSpy = vi.spyOn(RecentProjects.prototype, 'record').mockImplementation(async function (
        this: InstanceType<typeof RecentProjects>,
        dir: string,
      ) {
        const g = gates.get(dir);
        if (g) {
          gates.delete(dir);
          g.entered();
          await g.wait;
        }
        return origRecord.call(this, dir);
      });

      try {
        // 场景 A：慢速打开 repoA（已打开 repoA/.studio RecordStore）期间发起快速打开 repoB
        const gateA = makeGate(repoA);
        pickedDir = repoA;
        const reqA = choose(fakeEvent) as Promise<{ kind: string; status?: { id: string; path: string } }>;
        await gateA.enteredP;

        pickedDir = repoB;
        const resB = (await choose(fakeEvent)) as { kind: string; status?: { id: string; path: string } };
        expect(resB.kind).toBe('opened');
        expect(resB.status?.path).toBe(repoB);

        gateA.release();
        const resA = await reqA;
        expect(resA).toEqual({ kind: 'cancelled' });

        const openAfterAB = (await listOpen(fakeEvent)) as Array<{ id: string; path: string }>;
        expect(openAfterAB.map((p) => p.path)).toEqual([repoB]);

        // repoA 的原 RecordStore 实例必须已显式 close()，且重新打开取得的是全新实例
        const storeA = openedByRoot.get(path.join(repoA, '.studio'));
        expect(storeA).toBeDefined();
        expect(closedStores.has(storeA!)).toBe(true);
        const probeA = await origStoreOpen(path.join(repoA, '.studio'), { lockWaitMs: 0 });
        expect(probeA).not.toBe(storeA);
        await probeA.close();

        // 场景 B：同仓并发打开 repoC，慢速旧请求取消时不得误关新请求共享的 RecordStore
        const gateC = makeGate(repoC);
        pickedDir = repoC;
        const reqC1 = choose(fakeEvent) as Promise<{ kind: string; status?: { id: string; path: string } }>;
        await gateC.enteredP;

        const resC2 = (await choose(fakeEvent)) as { kind: string; status?: { id: string; path: string } };
        expect(resC2.kind).toBe('opened');
        expect(resC2.status?.path).toBe(repoC);

        gateC.release();
        const resC1 = await reqC1;
        expect(resC1).toEqual({ kind: 'cancelled' });

        // repoC 仍可正常写入任务，证明其共享 RecordStore 未被旧请求误关闭
        const createdOnC = (await createTask(fakeEvent, resC2.status!.id, '同仓并发后验证可写')) as { id: string };
        expect(createdOnC.id).toBeTruthy();

        // 场景 C（P1-5）：project:init 异步打开期间被更新打开请求取代，应取消并释放自身 RecordStore
        pickedDir = nonGitDir;
        const needsInit = (await choose(fakeEvent)) as { kind: string; path?: string };
        expect(needsInit.kind).toBe('needs_init');
        const gateInit = makeGate(nonGitDir);
        const reqInit = initProject(fakeEvent, true) as Promise<{ kind: string }>;
        await gateInit.enteredP;
        pickedDir = repoB;
        const resB2 = (await choose(fakeEvent)) as { kind: string; status?: { path: string } };
        expect(resB2.kind).toBe('opened');
        gateInit.release();
        expect(await reqInit).toEqual({ kind: 'cancelled' });
        const storeInit = openedByRoot.get(path.join(nonGitDir, '.studio'));
        expect(storeInit).toBeDefined();
        expect(closedStores.has(storeInit!)).toBe(true);

        // 场景 D（P1-6）：同仓并发打开 repoE，旧请求已获 storeE 后取消、新请求随后在 openRecordStore 失败，storeE 仍必须被关闭
        const gateE = makeGate(repoE);
        pickedDir = repoE;
        const reqE1 = choose(fakeEvent) as Promise<{ kind: string }>;
        await gateE.enteredP;
        const storeE = openedByRoot.get(path.join(repoE, '.studio'));
        expect(storeE).toBeDefined();
        failNextOpenDir = path.join(repoE, '.studio');
        const reqE2 = choose(fakeEvent) as Promise<{ kind: string }>;
        gateE.release();
        expect(await reqE1).toEqual({ kind: 'cancelled' });
        expect((await reqE2).kind).toBe('rejected');
        expect(closedStores.has(storeE!)).toBe(true);

        // 场景 E：打开 repoD 期间窗口关闭，应取消并释放 repoD/.studio 的 RecordStore 租约
        const gateD = makeGate(repoD);
        pickedDir = repoD;
        const reqD = choose(fakeEvent) as Promise<{ kind: string }>;
        await gateD.enteredP;

        mainWin.emitClosed();
        gateD.release();
        const resD = await reqD;
        expect(resD).toEqual({ kind: 'cancelled' });

        const openAfterD = (await listOpen(fakeEvent)) as Array<{ id: string; path: string }>;
        expect(openAfterD.map((p) => p.path)).not.toContain(repoD);
        const storeD = openedByRoot.get(path.join(repoD, '.studio'));
        expect(storeD).toBeDefined();
        expect(closedStores.has(storeD!)).toBe(true);
      } finally {
        storeCloseSpy.mockRestore();
        storeOpenSpy.mockRestore();
        recordSpy.mockRestore();
      }
    } finally {
      await importedRecordStore?.closeAll().catch(() => undefined);
      vi.doUnmock('electron');
      vi.doUnmock('../src/core/persistence/volume.js');
      vi.doUnmock('../src/core/thinking/codex.js');
      vi.resetModules();
    }
  }, 30_000);
});
