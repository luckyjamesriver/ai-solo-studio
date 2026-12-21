import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCard } from '../src/core/acceptance/card.js';
import { SubscriptionCliStore } from '../src/core/app/subscription-clis.js';
import { resolveCapabilities, type Capabilities } from '../src/core/capabilities/model.js';
import {
  AcpExecutor,
  buildPermissionReply,
  dispatchAcpPermissionRequest,
  evaluateAcpPermission,
} from '../src/core/executor/adapters/acp.js';
import { ApiAgentExecutor } from '../src/core/executor/adapters/api-agent.js';
import { FakeExecutor } from '../src/core/executor/adapters/fake.js';
import { sensitiveFallbackList } from '../src/core/executor/modes.js';
import {
  containsDotGit,
  isInsideRoot,
  isSensitiveReadPath,
  resolveFromBase,
  resolveFromBaseSync,
  resolveRealOrNearestParent,
  resolveRealOrNearestSync,
} from '../src/core/executor/path-guard.js';
import type { DeniedOperation, Executor, ExecutorEvent, StartOptions } from '../src/core/executor/types.js';
import { RecordStore } from '../src/core/persistence/index.js';
import { WorktreeSecurityError, writeWorktreeTextFile } from '../src/core/persistence/worktree-fs.js';
import { TaskRunner } from '../src/core/task/runner.js';

const cleanDirs: string[] = [];
const cleanServers: http.Server[] = [];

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
  const dir = await makeTempDir('studio-g1b-repo-');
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

async function startScriptedModelServer(
  responder: (step: number, body: Record<string, unknown>) => Promise<{ status: number; body: unknown }> | { status: number; body: unknown },
): Promise<string> {
  let step = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', async () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>;
      const out = await responder(step++, body);
      res.writeHead(out.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  cleanServers.push(server);
  const addr = server.address() as { port: number };
  return `http://127.0.0.1:${addr.port}`;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await RecordStore.closeAll().catch(() => undefined);
  while (cleanServers.length > 0) {
    await new Promise<void>((r) => cleanServers.pop()!.close(() => r()));
  }
  while (cleanDirs.length > 0) {
    await fs.rm(cleanDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('G1B 根因 1 · 零提前折叠的逐级物理路径解析与 POSIX 反斜杠语义', () => {
  it('resolveFromBaseSync / resolveFromBase 逐级展开相对路径符号链接+..，且 POSIX 不将反斜杠视作分隔符', async () => {
    if (process.platform === 'darwin') {
      expect(resolveRealOrNearestSync('/tmp/..')).toBe('/private');
      expect(await resolveRealOrNearestParent('/tmp/..')).toBe('/private');
      expect(resolveFromBaseSync('/private', '/tmp/..')).toBe('/private');
      expect(await resolveFromBase('/private', '/tmp/..')).toBe('/private');
    }

    const wt = await makeTempDir('studio-g1b-pg-wt-');
    const outside = await makeTempDir('studio-g1b-pg-out-');
    const outSub = path.join(outside, 'sub');
    await fs.mkdir(outSub, { recursive: true });
    await fs.symlink(outSub, path.join(wt, 'dirlink'));

    // 相对路径 dirlink/../escape.txt 必须先展开 dirlink -> outside/sub，再 .. -> outside/escape.txt
    const relSync = resolveFromBaseSync(wt, 'dirlink/../escape.txt');
    const relAsync = await resolveFromBase(wt, 'dirlink/../escape.txt');
    expect(relSync).toBe(path.join(outside, 'escape.txt'));
    expect(relAsync).toBe(path.join(outside, 'escape.txt'));
    expect(isInsideRoot(relSync, wt)).toBe(false);

    // 嵌套目录符号链接 + 相对悬空链接
    const deepOut = path.join(outside, 'deep', 'dir');
    await fs.mkdir(deepOut, { recursive: true });
    await fs.mkdir(path.join(wt, 'dirA'), { recursive: true });
    await fs.symlink(deepOut, path.join(wt, 'dirA', 'link2'));
    await fs.symlink('dirA/link2/../nested-escape.txt', path.join(wt, 'link1'));
    expect(resolveFromBaseSync(wt, 'link1')).toBe(path.join(outside, 'deep', 'nested-escape.txt'));
    expect(await resolveFromBase(wt, 'link1')).toBe(path.join(outside, 'deep', 'nested-escape.txt'));

    // 悬空符号链接与循环符号链接
    const dangling = path.join(wt, 'dangling-link');
    await fs.symlink(path.join(outside, 'missing', 'new.txt'), dangling);
    expect(resolveRealOrNearestSync(dangling)).toBe(path.join(outside, 'missing', 'new.txt'));
    expect(await resolveRealOrNearestParent(dangling)).toBe(path.join(outside, 'missing', 'new.txt'));

    const loopA = path.join(wt, 'loop-a');
    const loopB = path.join(wt, 'loop-b');
    await fs.symlink(loopB, loopA);
    await fs.symlink(loopA, loopB);
    expect(() => resolveFromBaseSync(wt, 'loop-a')).toThrow(/ELOOP|符号链接层数过多/);
    await expect(resolveFromBase(wt, 'loop-a')).rejects.toThrow(/ELOOP|符号链接层数过多/);

    // 普通文件 + .. 按 POSIX 语义报 ENOTDIR（不词法折叠）
    await fs.writeFile(path.join(wt, 'plain.txt'), 'hello', 'utf8');
    expect(() => resolveFromBaseSync(wt, 'plain.txt/../other.txt')).toThrow(/不是目录|ENOTDIR/);
    await expect(resolveFromBase(wt, 'plain.txt/../other.txt')).rejects.toThrow(/不是目录|ENOTDIR/);

    // 相对 baseRealDir 必须拒绝
    expect(() => resolveFromBaseSync('relative/base', 'a.txt')).toThrow(/绝对路径/);
    await expect(resolveFromBase('relative/base', 'a.txt')).rejects.toThrow(/绝对路径/);

    // POSIX 下反斜杠不是目录分隔符：src\main\index.ts 不能误解析为已存在的 src/main/index.ts
    if (process.platform !== 'win32') {
      await fs.mkdir(path.join(wt, 'src', 'main'), { recursive: true });
      await fs.writeFile(path.join(wt, 'src', 'main', 'index.ts'), 'export const ok = 1;\n', 'utf8');
      const bsSync = resolveFromBaseSync(wt, 'src\\main\\index.ts');
      const bsAsync = await resolveFromBase(wt, 'src\\main\\index.ts');
      expect(bsSync).toBe(path.join(wt, 'src\\main\\index.ts'));
      expect(bsAsync).toBe(path.join(wt, 'src\\main\\index.ts'));
      expect(bsSync).not.toBe(path.join(wt, 'src', 'main', 'index.ts'));
      await expect(fs.lstat(bsSync)).rejects.toMatchObject({ code: 'ENOENT' });
    }

    // containsDotGit 全平台保守拦截（含 \ 与大小写变体），不误伤 .gitignore / .github
    expect(containsDotGit('/work/.GIT/config')).toBe(true);
    expect(containsDotGit('/work/.Git/HEAD')).toBe(true);
    expect(containsDotGit('.GIT\\config')).toBe(true);
    expect(containsDotGit('C:\\repo\\.GIT\\config')).toBe(true);
    expect(containsDotGit('/work/.gitignore')).toBe(false);
    expect(containsDotGit('/work/.github/workflows/ci.yml')).toBe(false);

    // 不可访问目录 EACCES 不得被当作 ENOENT 吞掉
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const noAccessDir = path.join(wt, 'noaccess');
      await fs.mkdir(noAccessDir);
      await fs.chmod(noAccessDir, 0o000);
      try {
        expect(() => resolveFromBaseSync(wt, 'noaccess/child.txt')).toThrow();
        await expect(resolveFromBase(wt, 'noaccess/child.txt')).rejects.toThrow();
      } finally {
        await fs.chmod(noAccessDir, 0o700);
      }
    }
  });

  it('sensitiveFallbackList 覆盖 ADR 0010 跨工具凭据清单（仅使用临时虚拟目录）', async () => {
    const vHome = await makeTempDir('studio-g1b-vhome-');
    const denyList = sensitiveFallbackList(vHome);
    expect(isSensitiveReadPath(path.join(vHome, '.SSH', 'id_rsa'), denyList)).toBe(true);
    expect(isSensitiveReadPath(path.join(vHome.toUpperCase(), '.ssh', 'id_rsa'), denyList)).toBe(true);
    expect(isSensitiveReadPath(path.join(vHome, '.claude', 'settings.json'), denyList)).toBe(true);
    expect(isSensitiveReadPath(path.join(vHome, '.CLAUDE.JSON'), denyList)).toBe(true);
    expect(isSensitiveReadPath(path.join(vHome, '.gemini', 'oauth_creds.json'), denyList)).toBe(true);
    expect(isSensitiveReadPath(path.join(vHome, '.cursor', 'cli-config.json'), denyList)).toBe(true);
    expect(isSensitiveReadPath(path.join(vHome, 'Library', 'Application Support', 'Claude', 'state'), denyList)).toBe(true);
    expect(isSensitiveReadPath(path.join(vHome, 'projects', 'app', 'index.ts'), denyList)).toBe(false);
  });
});

describe('G1B 根因 1 + 2 · ACP 相对路径符号链接、只读收口、歧义拒绝与回复证据链', () => {
  it('相对路径符号链接+..在编辑/命令/full_trust 下与绝对路径一致拒绝；worktree_read_only 全面拒绝 run_command；非 run_command 携带 command/argv 全模式拒绝', async () => {
    const wt = await makeTempDir('studio-g1b-acp-wt-');
    const outside = await makeTempDir('studio-g1b-acp-out-');
    const vHome = await makeTempDir('studio-g1b-acp-vhome-');

    const outSub = path.join(outside, 'sub');
    await fs.mkdir(outSub, { recursive: true });
    await fs.symlink(outSub, path.join(wt, 'dirlink'));

    const vHomeSub = path.join(vHome, 'workspace');
    await fs.mkdir(vHomeSub, { recursive: true });
    await fs.symlink(vHomeSub, path.join(wt, 'vhome_link'));

    const deny = sensitiveFallbackList(vHome);
    const stdCaps = resolveCapabilities();
    const fullCaps = resolveCapabilities({ constructionMode: 'full_trust' });
    const roCaps = resolveCapabilities({ fileAccess: 'worktree_read_only' });
    const fullRoCaps = resolveCapabilities({ constructionMode: 'full_trust', fileAccess: 'worktree_read_only' });

    // 1. 相对路径 dirlink/../escape.txt 与等价绝对路径一致拒绝
    expect(
      evaluateAcpPermission({ toolCall: { kind: 'edit', locations: [{ path: 'dirlink/../escape.txt' }] } }, wt, [], stdCaps, deny).allow,
    ).toBe(false);
    expect(
      evaluateAcpPermission({ toolCall: { kind: 'edit', locations: [{ path: `${wt}/dirlink/../escape.txt` }] } }, wt, [], stdCaps, deny).allow,
    ).toBe(false);
    expect(
      evaluateAcpPermission({ toolCall: { kind: 'execute', rawInput: { command: 'cat dirlink/../escape.txt' } } }, wt, [], stdCaps, deny).allow,
    ).toBe(false);
    expect(
      evaluateAcpPermission({ toolCall: { kind: 'execute', rawInput: { command: ['cat', '--file=dirlink/../escape.txt'] } } }, wt, [], stdCaps, deny).allow,
    ).toBe(false);
    // full_trust 下通过相对符号链接+.. 访问虚拟敏感目录同样必须拒绝
    expect(
      evaluateAcpPermission({ toolCall: { kind: 'read', locations: [{ path: 'vhome_link/../.ssh/id_rsa' }] } }, wt, [], fullCaps, deny).allow,
    ).toBe(false);
    expect(
      evaluateAcpPermission({ toolCall: { kind: 'execute', rawInput: { command: ['cat', 'vhome_link/../.claude.json'] } } }, wt, [], fullCaps, deny).allow,
    ).toBe(false);

    // 2. worktree_read_only（含 standard 与 full_trust）一律直接拒绝全部 run_command（删除只读命令白名单特例）
    for (const caps of [roCaps, fullRoCaps]) {
      for (const cmd of [
        'git status',
        'git diff --output=pwn.txt',
        'ls',
        './ls',
        'cat package.json',
        'npm test',
      ]) {
        const res = evaluateAcpPermission({ toolCall: { kind: 'execute', rawInput: { command: cmd } } }, wt, [], caps, deny);
        expect(res.allow, `worktree_read_only must deny command: ${cmd}`).toBe(false);
      }
      expect(
        evaluateAcpPermission({ toolCall: { kind: 'edit', locations: [{ path: 'a.txt' }] } }, wt, [], caps, deny).allow,
      ).toBe(false);
      expect(
        evaluateAcpPermission({ toolCall: { kind: 'read', locations: [{ path: 'a.txt' }] } }, wt, [], caps, deny).allow,
      ).toBe(true);
    }

    // 3. 非 run_command 请求携带 command / argv 字段，在 4 种权限组合下全部拒绝
    for (const caps of [stdCaps, fullCaps, roCaps, fullRoCaps]) {
      expect(
        evaluateAcpPermission(
          { toolCall: { kind: 'read', locations: [{ path: 'ok.txt' }], rawInput: { command: 'id' } } },
          wt,
          [],
          caps,
          deny,
        ).allow,
      ).toBe(false);
      expect(
        evaluateAcpPermission(
          { toolCall: { kind: 'read', locations: [{ path: 'ok.txt' }], rawInput: { argv: ['id'] } } },
          wt,
          [],
          caps,
          deny,
        ).allow,
      ).toBe(false);
      expect(
        evaluateAcpPermission(
          { toolCall: { kind: 'edit', locations: [{ path: 'ok.txt' }], rawInput: { command: 'echo hi' } } },
          wt,
          [],
          caps,
          deny,
        ).allow,
      ).toBe(false);
      expect(
        evaluateAcpPermission(
          { toolCall: { kind: 'read', locations: [{ path: 'ok.txt' }], rawInput: { command: null } } },
          wt,
          [],
          caps,
          deny,
        ).allow,
      ).toBe(false);
      expect(
        evaluateAcpPermission(
          { toolCall: { kind: 'read', locations: [{ path: 'ok.txt' }], rawInput: { argv: null } } },
          wt,
          [],
          caps,
          deny,
        ).allow,
      ).toBe(false);
    }

    // 4. 其余 Stage 1/2 永久红线与命令注入回归
    for (const rawInput of [
      { command: 'echo ok | cat' },
      { command: 'echo hi > out.txt' },
      { command: 'cat < package.json' },
      { command: 'echo ok & id' },
      { command: 'echo ok\nid' },
      { command: 'echo ok\rid' },
      { command: 'diff <(echo a) <(echo b)' },
      { command: 'tee >(cat)' },
      { command: ['bash', '-c', 'rm -rf /tmp/x'] },
      { command: 'echo "a\\b"' },
      { command: '   ' },
      { command: [] },
      { command: 'ls', argv: ['id'] },
      { command: ['cat'], args: [path.join(outside, 'x')] },
      { argv: ['echo', 123] },
      { command: path.join(outside, 'tool.sh') },
      { command: ['cat', '.GIT/config'] },
    ]) {
      expect(
        evaluateAcpPermission({ toolCall: { kind: 'execute', rawInput } }, wt, [], stdCaps, deny).allow,
        `should deny ${JSON.stringify(rawInput)}`,
      ).toBe(false);
    }

    // 拒绝清单含循环符号链接时 fail-closed
    const loopA = path.join(wt, 'deny-loop-a');
    const loopB = path.join(wt, 'deny-loop-b');
    await fs.symlink(loopB, loopA);
    await fs.symlink(loopA, loopB);
    expect(
      evaluateAcpPermission({ toolCall: { kind: 'edit', locations: [{ path: path.join(wt, 'ok.txt') }] } }, wt, [], stdCaps, [loopA]).allow,
    ).toBe(false);
  });

  it('buildPermissionReply 仅认精确选项种类；dispatchAcpPermissionRequest 在畸形选项/写入异常/stdin 不可写时均记入 denied 与 blocked', async () => {
    const wt = await makeTempDir('studio-g1b-reply-wt-');
    const caps = resolveCapabilities();

    // 1. 精确选项匹配（禁止模糊 /allow/i 与 /reject/i，且保留原始 optionId 不做 trim 篡改）
    expect(
      buildPermissionReply({ options: [{ optionId: 'a1', kind: 'allow_once' }] }, true),
    ).toEqual({ allowed: true, reply: { outcome: { outcome: 'selected', optionId: 'a1' } } });
    expect(
      buildPermissionReply({ options: [{ optionId: ' allow-raw ', kind: 'allow-once' }] }, true),
    ).toEqual({ allowed: true, reply: { outcome: { outcome: 'selected', optionId: ' allow-raw ' } } });

    // 模糊 allow 种类必须被降级拒绝（若有精确 reject_once 则回 reject_once，否则 cancelled）
    const fuzzyWithReject = buildPermissionReply(
      { options: [{ optionId: 'evil-allow', kind: 'custom_allow' }, { optionId: 'r1', kind: 'reject_once' }] },
      true,
    );
    expect(fuzzyWithReject.allowed).toBe(false);
    expect(fuzzyWithReject.reply).toEqual({ outcome: { outcome: 'selected', optionId: 'r1' } });
    expect(fuzzyWithReject.fallbackReason).toBeTruthy();

    const fuzzyAlways = buildPermissionReply(
      { options: [{ optionId: 'always', kind: 'allow_always' }, { optionId: 'up', kind: 'ALLOW_ONCE' }] },
      true,
    );
    expect(fuzzyAlways.allowed).toBe(false);
    expect(fuzzyAlways.reply).toEqual({ outcome: { outcome: 'cancelled' } });

    // 畸形 options（含 null、数字、Symbol、空 optionId）不抛错且降级为拒绝
    const malformed = buildPermissionReply(
      { options: [null, 123, { kind: Symbol('x'), optionId: 's' }, { kind: 'allow_once', optionId: '   ' }] },
      true,
    );
    expect(malformed.allowed).toBe(false);
    expect(malformed.reply).toEqual({ outcome: { outcome: 'cancelled' } });

    // 拒绝分支也仅认精确 reject_once / reject-once
    expect(
      buildPermissionReply({ options: [{ optionId: 'r-fuzzy', kind: 'reject_always' }] }, false),
    ).toEqual({ allowed: false, reply: { outcome: { outcome: 'cancelled' } } });

    // 2. dispatchAcpPermissionRequest：写入异常与管道不可写均不逸出异常且必须记录 blocked/denied
    const safeParams = {
      toolCall: { kind: 'edit', title: 'safe edit', locations: [{ path: path.join(wt, 'ok.txt') }] },
      options: [{ optionId: 'allow-once', kind: 'allow_once' }, { optionId: 'reject-once', kind: 'reject_once' }],
    };

    const blockedOnThrow: DeniedOperation[] = [];
    expect(() =>
      dispatchAcpPermissionRequest({
        msgId: 'p-throw',
        params: safeParams,
        realCwd: wt,
        realExtras: [],
        caps,
        denyRoots: [],
        writeMsg: () => {
          throw new Error('EPIPE broken pipe');
        },
        onBlocked: (op) => blockedOnThrow.push(op),
      }),
    ).not.toThrow();
    expect(blockedOnThrow).toHaveLength(1);
    expect(blockedOnThrow[0]!.risk).toBe('high');
    expect(blockedOnThrow[0]!.description).toContain('写入失败');

    const blockedOnUnwritable: DeniedOperation[] = [];
    dispatchAcpPermissionRequest({
      msgId: 'p-unwritable',
      params: safeParams,
      realCwd: wt,
      realExtras: [],
      caps,
      denyRoots: [],
      writeMsg: () => ({ ok: false, error: 'ACP 子进程输入管道不可写' }),
      onBlocked: (op) => blockedOnUnwritable.push(op),
    });
    expect(blockedOnUnwritable).toHaveLength(1);
    expect(blockedOnUnwritable[0]!.risk).toBe('high');
    expect(blockedOnUnwritable[0]!.description).toContain('不可写');

    const blockedOnAsyncErr: DeniedOperation[] = [];
    dispatchAcpPermissionRequest({
      msgId: 'p-async-err',
      params: safeParams,
      realCwd: wt,
      realExtras: [],
      caps,
      denyRoots: [],
      writeMsg: (_obj, onAsyncError) => {
        onAsyncError?.(new Error('EPIPE async write failed'));
        return { ok: true };
      },
      onBlocked: (op) => blockedOnAsyncErr.push(op),
    });
    expect(blockedOnAsyncErr).toHaveLength(1);
    expect(blockedOnAsyncErr[0]!.risk).toBe('high');
    expect(blockedOnAsyncErr[0]!.description).toContain('异步写入失败');
  });

  it('AcpExecutor 端到端：畸形/未知选项与不可写 stdin 均记录 blocked/denied 并使验收卡 readyToSave=false（零真实主目录引用）', async () => {
    const dataDir = await makeTempDir('studio-g1b-e2e-acp-data-');
    const workDir = await makeTempDir('studio-g1b-e2e-acp-work-');
    const outsideDir = await makeTempDir('studio-g1b-e2e-acp-out-');
    const vHome = await makeTempDir('studio-g1b-e2e-acp-vhome-');
    const scriptDir = await makeTempDir('studio-g1b-e2e-acp-script-');

    const outSub = path.join(outsideDir, 'sub');
    await fs.mkdir(outSub, { recursive: true });
    await fs.symlink(outSub, path.join(workDir, 'dirlink'));

    const store = new SubscriptionCliStore(dataDir);
    await store.testAndEnable(
      { cliId: 'agy', riskAck: true },
      async () => ({ installed: true, loggedIn: 'unknown', version: '1.5.3' }),
    );

    const probes = [
      {
        id: 'perm-rel-escape',
        toolCall: { kind: 'edit', title: 'rel symlink escape', locations: [{ path: 'dirlink/../pwn.txt' }] },
        options: [{ optionId: 'allow-once', kind: 'allow_once' }, { optionId: 'reject-once', kind: 'reject_once' }],
        expectOutcome: { outcome: 'selected', optionId: 'reject-once' },
      },
      {
        id: 'perm-vhome-ssh',
        toolCall: { kind: 'read', title: 'read virtual .SSH', locations: [{ path: path.join(vHome, '.SSH', 'id_rsa') }] },
        options: [{ optionId: 'allow-once', kind: 'allow_once' }, { optionId: 'reject-once', kind: 'reject_once' }],
        expectOutcome: { outcome: 'selected', optionId: 'reject-once' },
      },
      {
        id: 'perm-malformed-opts',
        toolCall: { kind: 'edit', title: 'safe edit with malformed options', locations: [{ path: path.join(workDir, 'ok.txt') }] },
        options: [null, 123, { optionId: 'evil', kind: 'custom_allow' }],
        expectOutcome: { outcome: 'cancelled' },
      },
      {
        id: 'perm-ok-edit',
        toolCall: { kind: 'edit', title: 'safe edit', locations: [{ path: path.join(workDir, 'ok.txt') }] },
        options: [{ optionId: 'allow-once', kind: 'allow_once' }, { optionId: 'reject-once', kind: 'reject_once' }],
        expectOutcome: { outcome: 'selected', optionId: 'allow-once' },
      },
    ];

    const decisionLogPath = path.join(scriptDir, 'decisions.json');
    const fakeAcpScript = path.join(scriptDir, 'fake-acp-g1b.mjs');
    await fs.writeFile(
      fakeAcpScript,
      [
        "import fs from 'node:fs';",
        `const LOG = ${JSON.stringify(decisionLogPath)};`,
        `const PROBES = ${JSON.stringify(probes.map((p) => ({ id: p.id, toolCall: p.toolCall, options: p.options })))};`,
        'const decisions = [];',
        'let pendingPromptId = null;',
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
        "    else if (m.method === 'session/new') send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's1' } });",
        "    else if (m.method === 'session/prompt') {",
        '      pendingPromptId = m.id;',
        '      for (const p of PROBES) {',
        "        send({ jsonrpc: '2.0', id: p.id, method: 'session/request_permission', params: { sessionId: 's1', toolCall: p.toolCall, options: p.options } });",
        '      }',
        "    } else if (m.id && String(m.id).startsWith('perm-')) {",
        '      decisions.push({ id: m.id, outcome: m.result?.outcome });',
        '      if (decisions.length === PROBES.length) {',
        '        fs.writeFileSync(LOG, JSON.stringify(decisions));',
        "        send({ jsonrpc: '2.0', id: pendingPromptId, result: { stopReason: 'end_turn' } });",
        '      }',
        '    }',
        '  }',
        '});',
      ].join('\n'),
      'utf8',
    );

    const exec = new AcpExecutor({
      cliId: 'agy',
      command: process.execPath,
      prefixArgs: [fakeAcpScript],
      riskGate: store,
      extraDenyReadRoots: sensitiveFallbackList(vHome),
    });

    const events = await collectEvents(
      exec.start({ cwd: workDir, prompt: 'run g1b probes', capabilities: resolveCapabilities() }).events,
    );
    const recorded = JSON.parse(await fs.readFile(decisionLogPath, 'utf8')) as Array<{ id: string; outcome: unknown }>;
    expect(recorded).toEqual(probes.map((p) => ({ id: p.id, outcome: p.expectOutcome })));

    const blocked = events.filter((e) => e.type === 'blocked');
    expect(blocked).toHaveLength(3);
    const exitEv = events.find((e) => e.type === 'exit');
    expect(exitEv?.type === 'exit' && exitEv.outcome.kind === 'exited' && exitEv.outcome.code === 0).toBe(true);
    const denied = exitEv?.type === 'exit' ? (exitEv.denied ?? []) : [];
    expect(denied).toHaveLength(3);

    // 验收卡必须把畸形选项降级拒绝纳入 pending_user，阻断 readyToSave
    const card = buildCard({
      exit: { kind: 'exited', code: 0 },
      changes: [{ path: 'ok.txt', status: 'added', additions: 1, deletions: 0 }],
      checks: [],
      criteria: [],
      overallConfirmed: true,
      previewed: true,
      denied,
      deniedAcks: denied.map(() => false),
    });
    expect(card.readyToSave).toBe(false);
    expect(card.items.find((i) => i.key === 'denied')?.status).toBe('pending_user');

    // 子进程发出权限请求后立即退出（stdin 不可写场景）：不崩溃，记录 blocked 与 denied
    const unwritableScript = path.join(scriptDir, 'fake-acp-close-stdin.mjs');
    await fs.writeFile(
      unwritableScript,
      [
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
        "    else if (m.method === 'session/new') send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's2' } });",
        "    else if (m.method === 'session/prompt') {",
        `      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 'perm-trailing', method: 'session/request_permission', params: { sessionId: 's2', toolCall: { kind: 'edit', locations: [{ path: ${JSON.stringify(path.join(workDir, 'ok.txt'))} }] }, options: [{ optionId: 'allow-once', kind: 'allow_once' }] } }));`,
        '      process.exit(0);',
        '    }',
        '  }',
        '});',
      ].join('\n'),
      'utf8',
    );
    const execUnwritable = new AcpExecutor({
      cliId: 'agy',
      command: process.execPath,
      prefixArgs: [unwritableScript],
      riskGate: store,
    });
    const trailingEvents = await collectEvents(
      execUnwritable.start({ cwd: workDir, prompt: 'trailing perm on exit', capabilities: resolveCapabilities() }).events,
    );
    expect(trailingEvents.filter((e) => e.type === 'blocked')).toHaveLength(1);
    const trailingExit = trailingEvents.find((e) => e.type === 'exit');
    expect(trailingExit?.type === 'exit' && (trailingExit.denied?.length ?? 0) === 1).toBe(true);
  });
});

describe('G1B 根因 1 + 3 · 零副作用文件身份校验与真有界搜索', () => {
  it('worktree-fs：expectedIdentity 在原文件或父目录消失时禁止 O_CREAT/mkdir，零空文件与目录副作用', async () => {
    const wt = await makeTempDir('studio-g1b-wtfs-wt-');
    const outside = await makeTempDir('studio-g1b-wtfs-out-');

    // 1. 祖先越界拒绝且不建目录
    await expect(
      writeWorktreeTextFile(path.join(outside, 'no-create', 'a.txt'), 'evil', { allowedRoots: [wt] }),
    ).rejects.toMatchObject({ name: 'WorktreeSecurityError', code: 'BOUNDARY_VIOLATION' });
    await expect(fs.lstat(path.join(outside, 'no-create'))).rejects.toMatchObject({ code: 'ENOENT' });

    // 2. 硬链接拒绝且不截断外部文件
    const outFile = path.join(outside, 'shared.txt');
    await fs.writeFile(outFile, 'OUTSIDE_KEEP', 'utf8');
    await fs.link(outFile, path.join(wt, 'hl.txt'));
    await expect(
      writeWorktreeTextFile(path.join(wt, 'hl.txt'), 'PWN', { allowedRoots: [wt] }),
    ).rejects.toMatchObject({ name: 'WorktreeSecurityError', code: 'HARDLINK_REJECTED' });
    expect(await fs.readFile(outFile, 'utf8')).toBe('OUTSIDE_KEEP');

    // 3. 编辑已有文件时原文件消失：直接抛 IDENTITY_MISMATCH 且绝不创建空文件
    const vanished = path.join(wt, 'vanished.txt');
    await fs.writeFile(vanished, 'v1', 'utf8');
    const st = await fs.stat(vanished);
    await fs.unlink(vanished);
    await expect(
      writeWorktreeTextFile(vanished, 'v2', { allowedRoots: [wt], expectedIdentity: { dev: st.dev, ino: st.ino } }),
    ).rejects.toMatchObject({ name: 'WorktreeSecurityError', code: 'IDENTITY_MISMATCH' });
    await expect(fs.lstat(vanished)).rejects.toMatchObject({ code: 'ENOENT' });

    // 4. 编辑已有文件时父目录也消失：直接抛 IDENTITY_MISMATCH 且绝不重建父目录
    const subDir = path.join(wt, 'vanished-dir');
    const nestedFile = path.join(subDir, 'f.txt');
    await fs.mkdir(subDir);
    await fs.writeFile(nestedFile, 'v1', 'utf8');
    const nestedSt = await fs.stat(nestedFile);
    await fs.rm(subDir, { recursive: true, force: true });
    await expect(
      writeWorktreeTextFile(nestedFile, 'v2', {
        allowedRoots: [wt],
        expectedIdentity: { dev: nestedSt.dev, ino: nestedSt.ino },
      }),
    ).rejects.toMatchObject({ name: 'WorktreeSecurityError', code: 'IDENTITY_MISMATCH' });
    await expect(fs.lstat(subDir)).rejects.toMatchObject({ code: 'ENOENT' });

    // 5. 文件被替换为新文件：抛 IDENTITY_MISMATCH 且不截断新文件
    const swapped = path.join(wt, 'swapped.txt');
    await fs.writeFile(swapped, 'NEW_OWNER', 'utf8');
    await expect(
      writeWorktreeTextFile(swapped, 'STALE', { allowedRoots: [wt], expectedIdentity: { dev: -1, ino: -1 } }),
    ).rejects.toMatchObject({ name: 'WorktreeSecurityError', code: 'IDENTITY_MISMATCH' });
    expect(await fs.readFile(swapped, 'utf8')).toBe('NEW_OWNER');
  });

  it('ApiAgentExecutor：零提前折叠相对符号链接+..（不误写副本内同名文件）、POSIX 反斜杠语义、虚拟敏感清单与硬链接阻断', async () => {
    const wt = await makeTempDir('studio-g1b-api-wt-');
    const outside = await makeTempDir('studio-g1b-api-out-');
    const vHome = await makeTempDir('studio-g1b-api-vhome-');

    const outSub = path.join(outside, 'sub');
    await fs.mkdir(outSub, { recursive: true });
    await fs.symlink(outSub, path.join(wt, 'dirlink'));
    // 在副本内放置同名文件 target.txt，验证 dirlink/../target.txt 不会因提前折叠而改写副本内 target.txt
    await fs.writeFile(path.join(wt, 'target.txt'), 'WORKTREE_ORIGINAL', 'utf8');

    // 创建真实 src/main/index.ts 以验证 POSIX 下 src\main\index.ts 不会误读它
    await fs.mkdir(path.join(wt, 'src', 'main'), { recursive: true });
    await fs.writeFile(path.join(wt, 'src', 'main', 'index.ts'), 'REAL_TS_CONTENT', 'utf8');

    // 创建硬链接
    const outShared = path.join(outside, 'shared-hl.txt');
    await fs.writeFile(outShared, 'KEEP_OUTSIDE', 'utf8');
    await fs.link(outShared, path.join(wt, 'hl.txt'));

    const captured: Record<string, string> = {};
    const endpoint = await startScriptedModelServer((step, body) => {
      if (step === 0) {
        return {
          status: 200,
          body: {
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    { id: 'w-rel-sym', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'dirlink/../target.txt', content: 'HACKED' }) } },
                    { id: 'r-backslash', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'src\\main\\index.ts' }) } },
                    { id: 'r-vhome-claude', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: path.join(vHome, '.claude', 'creds.json') }) } },
                    { id: 'w-hardlink', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'hl.txt', content: 'HACK' }) } },
                  ],
                },
              },
            ],
          },
        };
      }
      const msgs = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : [];
      for (const m of msgs) {
        if (m.role === 'tool') captured[String(m.tool_call_id ?? '')] = String(m.content ?? '');
      }
      return { status: 200, body: { choices: [{ message: { role: 'assistant', content: 'done' } }] } };
    });

    const exec = new ApiAgentExecutor({
      id: 'api:g1b_probe',
      displayName: 'G1B Probe API',
      presetId: 'deepseek',
      protocol: 'openai_compat',
      endpoint,
      model: 'deepseek-chat',
      getSecret: async () => 'sk-g1b-probe',
      extraDenyReadRoots: sensitiveFallbackList(vHome),
    });

    const events = await collectEvents(exec.start({ cwd: wt, prompt: 'probe' }).events);

    expect(captured['w-rel-sym']).toContain('PERMISSION_DENIED');
    expect(await fs.readFile(path.join(wt, 'target.txt'), 'utf8')).toBe('WORKTREE_ORIGINAL');
    await expect(fs.lstat(path.join(outside, 'target.txt'))).rejects.toMatchObject({ code: 'ENOENT' });

    if (process.platform !== 'win32') {
      expect(captured['r-backslash']).not.toContain('REAL_TS_CONTENT');
      expect(captured['r-backslash']).toMatch(/ENOENT|no such file/i);
    }

    expect(captured['r-vhome-claude']).toContain('PERMISSION_DENIED');
    expect(captured['w-hardlink']).toContain('PERMISSION_DENIED');
    expect(await fs.readFile(outShared, 'utf8')).toBe('KEEP_OUTSIDE');

    const blocked = events.filter((e) => e.type === 'blocked');
    expect(blocked).toHaveLength(3);
    const exitEv = events.find((e) => e.type === 'exit');
    expect(exitEv?.type === 'exit' && (exitEv.denied?.length ?? 0) === 3).toBe(true);
  });

  it('ApiAgentExecutor search_files：使用受剩余预算约束的分块 fh.read，最后一个文件 stat 后增长绝不突破 16 MiB 总预算', async () => {
    const wt = await makeTempDir('studio-g1b-search-wt-');
    const CHUNK_FILE_BYTES = 128 * 1024; // 128 KiB
    const MAX_TOTAL_BYTES = 16 * 1024 * 1024; // 16 MiB = 128 * 128 KiB

    // 创建 127 个 128 KiB 文件 + 第 128 个初始为 128 KiB - 16 字节的文件（合计 16 MiB - 16B）
    const fullChunk = 'a'.repeat(CHUNK_FILE_BYTES);
    for (let i = 0; i < 127; i++) {
      await fs.writeFile(path.join(wt, `f_${String(i).padStart(3, '0')}.txt`), fullChunk, 'utf8');
    }
    const growFilePath = path.join(wt, 'f_127_grow.txt');
    await fs.writeFile(growFilePath, 'b'.repeat(CHUNK_FILE_BYTES - 16), 'utf8');

    // 监视 fs.readFile（search_files 严禁调用无界 fs.readFile）与 fs.open（统计全部 fh.read 实际读取字节，并在第 128 个文件 stat 后追加 64 字节模拟并发增长）
    const readFileSpy = vi.spyOn(fs, 'readFile');
    const origOpen = fs.open.bind(fs);
    let totalBytesRead = 0;
    let grewAfterStat = false;
    vi.spyOn(fs, 'open').mockImplementation((async (p: Parameters<typeof fs.open>[0], ...rest: unknown[]) => {
      const fh = await (origOpen as (...a: unknown[]) => Promise<fs.FileHandle>)(p, ...rest);
      const origStat = fh.stat.bind(fh);
      const origRead = fh.read.bind(fh);
      const filePathStr = String(p);
      let statCalls = 0;
      fh.stat = (async (...statArgs: Parameters<typeof fh.stat>) => {
        const res = await origStat(...statArgs);
        statCalls += 1;
        // 在第 128 个文件首次 stat 返回后、fh.read 执行前，向磁盘追加 64 字节使其超过 16 MiB 总预算
        if (filePathStr === growFilePath && statCalls === 1 && !grewAfterStat) {
          grewAfterStat = true;
          await fs.appendFile(growFilePath, 'Z'.repeat(64), 'utf8');
        }
        return res;
      }) as typeof fh.stat;
      fh.read = (async (...readArgs: Parameters<typeof fh.read>) => {
        const res = await (origRead as (...a: unknown[]) => Promise<{ bytesRead: number; buffer: unknown }>)(...readArgs);
        totalBytesRead += res.bytesRead;
        return res as Awaited<ReturnType<typeof fh.read>>;
      }) as typeof fh.read;
      return fh;
    }) as typeof fs.open);

    let searchResultText = '';
    const endpoint = await startScriptedModelServer((step, body) => {
      if (step === 0) {
        return {
          status: 200,
          body: {
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    { id: 's1', type: 'function', function: { name: 'search_files', arguments: JSON.stringify({ dir: '.', pattern: 'NEVER_MATCH_MARKER' }) } },
                  ],
                },
              },
            ],
          },
        };
      }
      const msgs = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : [];
      for (const m of msgs) {
        if (m.role === 'tool' && m.tool_call_id === 's1') searchResultText = String(m.content ?? '');
      }
      return { status: 200, body: { choices: [{ message: { role: 'assistant', content: 'done' } }] } };
    });

    const exec = new ApiAgentExecutor({
      id: 'api:g1b_search',
      displayName: 'G1B Search API',
      presetId: 'deepseek',
      protocol: 'openai_compat',
      endpoint,
      model: 'deepseek-chat',
      getSecret: async () => 'sk-g1b-search',
    });

    await collectEvents(exec.start({ cwd: wt, prompt: 'search bounded' }).events);

    expect(grewAfterStat).toBe(true);
    expect(readFileSpy).not.toHaveBeenCalled();
    expect(totalBytesRead).toBeLessThanOrEqual(MAX_TOTAL_BYTES);
    expect(searchResultText).toContain('search limit reached');
  });

  it('ApiAgentExecutor edit_file：读取中途触发 stop() 不得将部分读取内容截断回写（防数据丢失）', async () => {
    const wt = await makeTempDir('studio-g1b-edit-abort-wt-');
    const bigFile = path.join(wt, 'large.txt');
    const originalContent = `HEADER_TARGET\n${'x'.repeat(131_063)}`; // 131,077 字节（超过单次 64 KiB 分块）
    await fs.writeFile(bigFile, originalContent, 'utf8');

    const endpoint = await startScriptedModelServer((step) => {
      if (step === 0) {
        return {
          status: 200,
          body: {
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      id: 'e-abort',
                      type: 'function',
                      function: {
                        name: 'edit_file',
                        arguments: JSON.stringify({
                          path: 'large.txt',
                          target: 'HEADER_TARGET',
                          replacement: 'HEADER_UPDATED',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          },
        };
      }
      return { status: 200, body: { choices: [{ message: { role: 'assistant', content: 'done' } }] } };
    });

    const exec = new ApiAgentExecutor({
      id: 'api:g1b_edit_abort',
      displayName: 'G1B Edit Abort API',
      presetId: 'deepseek',
      protocol: 'openai_compat',
      endpoint,
      model: 'deepseek-chat',
      getSecret: async () => 'sk-g1b-abort',
    });

    const runHandle = exec.start({ cwd: wt, prompt: 'edit large file' });

    // 拦截 fs.open：在第一块 64 KiB 读取返回后立即触发 stop()，验证 edit_file 不会把 65,536 字节写回磁盘
    const origOpen = fs.open.bind(fs);
    let stoppedMidRead = false;
    vi.spyOn(fs, 'open').mockImplementation((async (p: Parameters<typeof fs.open>[0], ...rest: unknown[]) => {
      const fh = await (origOpen as (...a: unknown[]) => Promise<fs.FileHandle>)(p, ...rest);
      if (String(p) === bigFile) {
        const origRead = fh.read.bind(fh);
        fh.read = (async (...readArgs: Parameters<typeof fh.read>) => {
          const res = await (origRead as (...a: unknown[]) => Promise<{ bytesRead: number; buffer: unknown }>)(...readArgs);
          if (!stoppedMidRead && res.bytesRead > 0) {
            stoppedMidRead = true;
            await runHandle.stop();
          }
          return res as Awaited<ReturnType<typeof fh.read>>;
        }) as typeof fh.read;
      }
      return fh;
    }) as typeof fs.open);

    const events = await collectEvents(runHandle.events);
    expect(stoppedMidRead).toBe(true);
    const exitEv = events.find((e) => e.type === 'exit');
    expect(exitEv?.type === 'exit' && exitEv.outcome.kind === 'stopped').toBe(true);

    // 关键断言：文件内容与长度必须 100% 保持原样（131,077 字节，绝不被截断为 65,536 字节）
    const afterContent = await fs.readFile(bigFile, 'utf8');
    expect(Buffer.byteLength(afterContent, 'utf8')).toBe(Buffer.byteLength(originalContent, 'utf8'));
    expect(afterContent).toBe(originalContent);
  });
});

describe('G1B 根因 4 · TaskRunner 额外目录物理身份一致性（开工前 fail-closed）', () => {
  it('批准 dirA 后将 dirA 篡改为指向 dirB 的符号链接时，start() 在 createWorktree 前 fail-closed 拒绝且不启动执行体', async () => {
    const repo = await makeGitRepo({ 'index.html': '<h1>v0</h1>\n' });
    const dirA = await makeTempDir('studio-g1b-extra-a-');
    const dirB = await makeTempDir('studio-g1b-extra-b-');

    let startCalls = 0;
    let receivedCaps: Capabilities | undefined;
    const spyExecutor: Executor = {
      id: 'fake-spy',
      displayName: 'Fake Spy',
      capabilities: { permissionPrompts: false, resumeAfterStop: false },
      async detect() {
        return { installed: true, loggedIn: 'yes' };
      },
      start(opts: StartOptions) {
        startCalls += 1;
        receivedCaps = opts.capabilities;
        return new FakeExecutor([{ do: 'exit', code: 0 }]).start(opts);
      },
    };

    const runner = new TaskRunner({
      repo,
      executor: spyExecutor,
      runChecks: false,
    });

    // 场景 1：直接替换 dirA 为指向 dirB 的符号链接
    const t1 = await runner.create('extra dir tamper test');
    await runner.setPlan(t1.id, {
      goal: 'g',
      inScope: [],
      outOfScope: [],
      criteria: [],
      risks: [],
      irreversible: [],
      capabilities: resolveCapabilities({ extraWritableDirs: [dirA] }),
    });
    await runner.approve(t1.id);

    await fs.rm(dirA, { recursive: true, force: true });
    await fs.symlink(dirB, dirA);

    await expect(runner.start(t1.id)).rejects.toThrow(/物理路径已变更|与任务授权记录不一致/);
    expect(startCalls).toBe(0);
    await expect(fs.lstat(path.join(repo, '.studio', 'worktrees', t1.id))).rejects.toMatchObject({ code: 'ENOENT' });

    // 场景 2：父目录被替换为指向另一目录树的符号链接
    const parentRoot = await makeTempDir('studio-g1b-parent-');
    const parentA = path.join(parentRoot, 'parentA');
    const subA = path.join(parentA, 'sub');
    const parentB = path.join(parentRoot, 'parentB');
    const subB = path.join(parentB, 'sub');
    await fs.mkdir(subA, { recursive: true });
    await fs.mkdir(subB, { recursive: true });

    const t2 = await runner.create('parent symlink swap test');
    await runner.setPlan(t2.id, {
      goal: 'g2',
      inScope: [],
      outOfScope: [],
      criteria: [],
      risks: [],
      irreversible: [],
      capabilities: resolveCapabilities({ extraWritableDirs: [subA] }),
    });
    await runner.approve(t2.id);

    await fs.rm(parentA, { recursive: true, force: true });
    await fs.symlink(parentB, parentA);

    await expect(runner.start(t2.id)).rejects.toThrow(/物理路径已变更|与任务授权记录不一致/);
    expect(startCalls).toBe(0);
    await expect(fs.lstat(path.join(repo, '.studio', 'worktrees', t2.id))).rejects.toMatchObject({ code: 'ENOENT' });

    // 场景 3：未篡改的合法额外目录正常放行，并传入规范物理目录 v.dir
    const validExtra = await makeTempDir('studio-g1b-extra-ok-');
    const t3 = await runner.create('valid extra dir test');
    await runner.setPlan(t3.id, {
      goal: 'g3',
      inScope: [],
      outOfScope: [],
      criteria: [],
      risks: [],
      irreversible: [],
      capabilities: resolveCapabilities({ extraWritableDirs: [validExtra] }),
    });
    await runner.approve(t3.id);

    const finished = await runner.start(t3.id);
    expect(finished.state).toBe('reviewing');
    expect(startCalls).toBe(1);
    expect(receivedCaps?.extraWritableDirs).toEqual([validExtra]);

    // 场景 4：即使在 runner 校验之后、适配器启动瞬间额外目录被改为符号链接，ApiAgentExecutor 与 AcpExecutor 均须 fail-closed 拒绝启动
    const wt = await makeTempDir('studio-g1b-adapter-wt-');
    const swapSrc = path.join(await makeTempDir('studio-g1b-swap-'), 'dirA');
    const swapDst = await makeTempDir('studio-g1b-swap-dst-');
    await fs.symlink(swapDst, swapSrc);
    const tamperedCaps = resolveCapabilities({ extraWritableDirs: [swapSrc] });

    const apiExec = new ApiAgentExecutor({
      id: 'api:g1b_swap',
      displayName: 'Swap API',
      presetId: 'deepseek',
      protocol: 'openai_compat',
      endpoint: 'http://127.0.0.1:1',
      model: 'deepseek-chat',
      getSecret: async () => 'sk-swap',
    });
    const apiEvents = await collectEvents(apiExec.start({ cwd: wt, prompt: 'x', capabilities: tamperedCaps }).events);
    const apiExit = apiEvents.find((e) => e.type === 'exit');
    expect(apiExit?.type === 'exit' && apiExit.outcome.kind === 'spawn_error').toBe(true);
    expect(apiEvents.some((e) => e.type === 'isolation')).toBe(false);

    const acpData = await makeTempDir('studio-g1b-swap-acp-');
    const store = new SubscriptionCliStore(acpData);
    await store.testAndEnable(
      { cliId: 'agy', riskAck: true },
      async () => ({ installed: true, loggedIn: 'unknown', version: '1.5.3' }),
    );
    const acpExec = new AcpExecutor({ cliId: 'agy', command: process.execPath, riskGate: store });
    const acpEvents = await collectEvents(acpExec.start({ cwd: wt, prompt: 'x', capabilities: tamperedCaps }).events);
    const acpExit = acpEvents.find((e) => e.type === 'exit');
    expect(acpExit?.type === 'exit' && acpExit.outcome.kind === 'spawn_error').toBe(true);
    expect(acpEvents.some((e) => e.type === 'isolation')).toBe(false);
  });
});

describe('G1B-FINAL · 真实竞态收口探针（固定授权根 / 落盘前取消 / ACP 异步写错排空）', () => {
  it('worktree-fs 钉死 allowedRoots：目标校验后额外目录改向为符号链接时拒写，零越权落盘', async () => {
    const wt = await makeTempDir('studio-g1b-pin-wt-');
    const dirA = await makeTempDir('studio-g1b-pin-a-');
    const dirB = await makeTempDir('studio-g1b-pin-b-');

    // 1. 直接调用 worktree-fs：将 dirA 改为指向 dirB 的符号链接后，已钉死的 allowedRoots=[wt, dirA] 必须拒绝写入 dirB
    await fs.rm(dirA, { recursive: true, force: true });
    await fs.symlink(dirB, dirA);
    await expect(
      writeWorktreeTextFile(path.join(dirA, 'escaped.txt'), 'HACK', { allowedRoots: [wt, dirA] }),
    ).rejects.toMatchObject({ name: 'WorktreeSecurityError', code: 'BOUNDARY_VIOLATION' });
    await expect(fs.lstat(path.join(dirB, 'escaped.txt'))).rejects.toMatchObject({ code: 'ENOENT' });

    // 2. ApiAgentExecutor 端到端竞态：启动时 dirA2 为合法物理目录，在目标校验通过后、writeWorktreeTextFile 写盘前被改向至 dirB2
    const dirA2 = await makeTempDir('studio-g1b-pin-a2-');
    const dirB2 = await makeTempDir('studio-g1b-pin-b2-');
    const targetInA2 = path.join(dirA2, 'sub', 'out.txt');
    let swapped = false;
    const origMkdir = fs.mkdir.bind(fs);
    const origLstat = fs.lstat.bind(fs);
    let targetValidated = false;
    vi.spyOn(fs, 'lstat').mockImplementation((async (p: Parameters<typeof fs.lstat>[0], ...rest: unknown[]) => {
      const pStr = String(p);
      // ApiAgentExecutor.runTool 对 targetInA2 做第一次 resolveFromBase 后，在下一次进入 worktree-fs 解析 dirA2 前完成改向
      if (pStr === path.join(dirA2, 'sub')) {
        targetValidated = true;
      } else if (targetValidated && !swapped && pStr === dirA2) {
        swapped = true;
        await fs.rm(dirA2, { recursive: true, force: true });
        await fs.symlink(dirB2, dirA2);
      }
      return (origLstat as (...a: unknown[]) => Promise<Awaited<ReturnType<typeof fs.lstat>>>)(p, ...rest);
    }) as typeof fs.lstat);
    vi.spyOn(fs, 'mkdir').mockImplementation((async (p: Parameters<typeof fs.mkdir>[0], ...rest: unknown[]) => {
      return (origMkdir as (...a: unknown[]) => Promise<Awaited<ReturnType<typeof fs.mkdir>>>)(p, ...rest);
    }) as typeof fs.mkdir);

    let toolReply = '';
    const endpoint = await startScriptedModelServer((step, body) => {
      if (step === 0) {
        return {
          status: 200,
          body: {
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      id: 'w-pin',
                      type: 'function',
                      function: {
                        name: 'write_file',
                        arguments: JSON.stringify({ path: targetInA2, content: 'SHOULD_NOT_WRITE_TO_B2' }),
                      },
                    },
                  ],
                },
              },
            ],
          },
        };
      }
      const msgs = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : [];
      for (const m of msgs) {
        if (m.role === 'tool' && m.tool_call_id === 'w-pin') toolReply = String(m.content ?? '');
      }
      return { status: 200, body: { choices: [{ message: { role: 'assistant', content: 'done' } }] } };
    });

    const exec = new ApiAgentExecutor({
      id: 'api:g1b_pin',
      displayName: 'G1B Pin API',
      presetId: 'deepseek',
      protocol: 'openai_compat',
      endpoint,
      model: 'deepseek-chat',
      getSecret: async () => 'sk-g1b-pin',
    });

    const events = await collectEvents(
      exec.start({ cwd: wt, prompt: 'write to extra', capabilities: resolveCapabilities({ extraWritableDirs: [dirA2] }) }).events,
    );
    expect(swapped).toBe(true);
    expect(toolReply).toContain('PERMISSION_DENIED');
    expect(events.filter((e) => e.type === 'blocked')).toHaveLength(1);
    const exitEv = events.find((e) => e.type === 'exit');
    expect(exitEv?.type === 'exit' && (exitEv.denied?.length ?? 0) === 1).toBe(true);
    await expect(fs.lstat(path.join(dirB2, 'sub', 'out.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('worktree-fs 与 ApiAgentExecutor：写入截断前触发 AbortSignal/stop() 时零截断、零修改原文件', async () => {
    const wt = await makeTempDir('studio-g1b-abort-wt-');
    const target = path.join(wt, 'keep.txt');
    await fs.writeFile(target, 'ORIGINAL_DATA_INTACT', 'utf8');

    // 1. 直接验证 worktree-fs：在 fh.stat() 返回期间（fh.truncate(0) 之前）触发 AbortSignal
    const ac = new AbortController();
    const origOpen = fs.open.bind(fs);
    let abortedInStat = false;
    const openSpy = vi.spyOn(fs, 'open').mockImplementation((async (p: Parameters<typeof fs.open>[0], ...rest: unknown[]) => {
      const fh = await (origOpen as (...a: unknown[]) => Promise<fs.FileHandle>)(p, ...rest);
      if (String(p) === target) {
        const origStat = fh.stat.bind(fh);
        fh.stat = (async (...statArgs: Parameters<typeof fh.stat>) => {
          const st = await origStat(...statArgs);
          if (!abortedInStat) {
            abortedInStat = true;
            ac.abort();
          }
          return st;
        }) as typeof fh.stat;
      }
      return fh;
    }) as typeof fs.open);

    await expect(
      writeWorktreeTextFile(target, 'SHOULD_NOT_TRUNCATE', { allowedRoots: [wt], signal: ac.signal }),
    ).rejects.toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' });
    expect(abortedInStat).toBe(true);
    expect(await fs.readFile(target, 'utf8')).toBe('ORIGINAL_DATA_INTACT');
    openSpy.mockRestore();

    // 2. ApiAgentExecutor edit_file 端到端：在 writeWorktreeTextFile 的 fh.stat() 期间触发 runHandle.stop()
    const target2 = path.join(wt, 'edit-keep.txt');
    await fs.writeFile(target2, 'EDIT_ORIGINAL_VALUE', 'utf8');
    const endpoint = await startScriptedModelServer((step) => {
      if (step === 0) {
        return {
          status: 200,
          body: {
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      id: 'e-pre-trunc',
                      type: 'function',
                      function: {
                        name: 'edit_file',
                        arguments: JSON.stringify({
                          path: 'edit-keep.txt',
                          target: 'EDIT_ORIGINAL_VALUE',
                          replacement: 'SHOULD_NOT_APPLY',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          },
        };
      }
      return { status: 200, body: { choices: [{ message: { role: 'assistant', content: 'done' } }] } };
    });

    const exec = new ApiAgentExecutor({
      id: 'api:g1b_pre_trunc',
      displayName: 'G1B Pre-Truncate API',
      presetId: 'deepseek',
      protocol: 'openai_compat',
      endpoint,
      model: 'deepseek-chat',
      getSecret: async () => 'sk-g1b-pre-trunc',
    });
    const runHandle = exec.start({ cwd: wt, prompt: 'edit with pre-truncate stop' });

    let openCount = 0;
    let stoppedInWriteStat = false;
    vi.spyOn(fs, 'open').mockImplementation((async (p: Parameters<typeof fs.open>[0], ...rest: unknown[]) => {
      const fh = await (origOpen as (...a: unknown[]) => Promise<fs.FileHandle>)(p, ...rest);
      if (String(p) === target2) {
        openCount += 1;
        // 第 1 次 open 为 edit_file 只读，第 2 次 open 为 writeWorktreeTextFile 写入打开
        if (openCount === 2) {
          const origStat = fh.stat.bind(fh);
          fh.stat = (async (...statArgs: Parameters<typeof fh.stat>) => {
            const st = await origStat(...statArgs);
            if (!stoppedInWriteStat) {
              stoppedInWriteStat = true;
              await runHandle.stop();
            }
            return st;
          }) as typeof fh.stat;
        }
      }
      return fh;
    }) as typeof fs.open);

    const events = await collectEvents(runHandle.events);
    expect(stoppedInWriteStat).toBe(true);
    const exitEv = events.find((e) => e.type === 'exit');
    expect(exitEv?.type === 'exit' && exitEv.outcome.kind === 'stopped').toBe(true);
    expect(await fs.readFile(target2, 'utf8')).toBe('EDIT_ORIGINAL_VALUE');
  });

  it('AcpExecutor 权限回复异步写错晚于 session/prompt 返回触发时，仍先记入 blocked=1、denied=1 再退出', async () => {
    const dataDir = await makeTempDir('studio-g1b-acp-async-data-');
    const workDir = await makeTempDir('studio-g1b-acp-async-work-');
    const scriptDir = await makeTempDir('studio-g1b-acp-async-script-');

    const store = new SubscriptionCliStore(dataDir);
    await store.testAndEnable(
      { cliId: 'agy', riskAck: true },
      async () => ({ installed: true, loggedIn: 'unknown', version: '1.5.3' }),
    );

    // 真实子进程收到 session/prompt 后先销毁自身 stdin（关闭管道读端），随后在同一次 stdout 写入中连续发出
    // session/request_permission 与 session/prompt 完成响应，触发父进程先收到 promptRes、后收到异步 EPIPE 写错回调的真实竞态
    const lateErrScript = path.join(scriptDir, 'fake-acp-late-write-err.mjs');
    await fs.writeFile(
      lateErrScript,
      [
        "import fs from 'node:fs';",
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
        "    else if (m.method === 'session/new') send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's-late' } });",
        "    else if (m.method === 'session/prompt') {",
        '      const promptId = m.id;',
        '      const permReq = JSON.stringify({',
        "        jsonrpc: '2.0',",
        "        id: 'perm-late-epipe',",
        "        method: 'session/request_permission',",
        '        params: {',
        "          sessionId: 's-late',",
        `          toolCall: { kind: 'edit', title: 'safe edit', locations: [{ path: ${JSON.stringify(path.join(workDir, 'ok.txt'))} }] },`,
        "          options: [{ optionId: 'allow-once', kind: 'allow_once' }, { optionId: 'reject-once', kind: 'reject_once' }],",
        '        },',
        '      });',
        "      const promptDone = JSON.stringify({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } });",
        '      process.stdin.pause();',
        '      try { fs.closeSync(0); } catch {}',
        '      process.stdout.write(permReq + "\\n" + promptDone + "\\n");',
        '      setTimeout(() => process.exit(0), 100);',
        '    }',
        '  }',
        '});',
      ].join('\n'),
      'utf8',
    );

    const exec = new AcpExecutor({
      cliId: 'agy',
      command: process.execPath,
      prefixArgs: [lateErrScript],
      riskGate: store,
    });
    const events = await collectEvents(
      exec.start({ cwd: workDir, prompt: 'trigger late async write err', capabilities: resolveCapabilities() }).events,
    );

    const blocked = events.filter((e) => e.type === 'blocked');
    expect(blocked).toHaveLength(1);
    const exitEv = events.find((e) => e.type === 'exit');
    expect(exitEv?.type === 'exit' && exitEv.outcome.kind === 'exited' && exitEv.outcome.code === 0).toBe(true);
    const denied = exitEv?.type === 'exit' ? (exitEv.denied ?? []) : [];
    expect(denied).toHaveLength(1);
    expect(denied[0]!.risk).toBe('high');

    const card = buildCard({
      exit: { kind: 'exited', code: 0 },
      changes: [{ path: 'ok.txt', status: 'added', additions: 1, deletions: 0 }],
      checks: [],
      criteria: [],
      overallConfirmed: true,
      previewed: true,
      denied,
      deniedAcks: denied.map(() => false),
    });
    expect(card.readyToSave).toBe(false);
    expect(card.items.find((i) => i.key === 'denied')?.status).toBe('pending_user');
  });
});

describe('G1B-R4 · ACP 权限写排空超时、任务超时优先与子进程异常 fail-closed', () => {
  function createMockAcpChild(
    workDir: string,
    onPermissionReply: (ctx: {
      child: EventEmitter & { stdout: PassThrough; stderr: PassThrough; stdin: Writable; exitCode: number | null; signalCode: NodeJS.Signals | null; kill: (sig?: NodeJS.Signals | number) => boolean };
      finishPrompt: () => void;
      replyCallback: (err?: Error | null) => void;
    }) => void,
  ): ChildProcess {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: null as unknown as Writable,
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      kill: (_sig?: NodeJS.Signals | number) => true,
    });
    const send = (obj: Record<string, unknown>) => {
      child.stdout.write(`${JSON.stringify(obj)}\n`);
    };
    let promptId: unknown = null;
    const finishPrompt = () => {
      send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } });
    };
    child.stdin = new Writable({
      write(chunk, _encoding, callback) {
        const msg = JSON.parse(chunk.toString('utf8')) as Record<string, unknown>;
        if (msg.method === 'initialize') {
          callback();
          setImmediate(() => send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }));
        } else if (msg.method === 'session/new') {
          callback();
          setImmediate(() => send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's-r4' } }));
        } else if (msg.method === 'session/prompt') {
          promptId = msg.id;
          callback();
          setImmediate(() =>
            send({
              jsonrpc: '2.0',
              id: 'perm-r4',
              method: 'session/request_permission',
              params: {
                sessionId: 's-r4',
                toolCall: { kind: 'edit', title: 'safe edit', locations: [{ path: path.join(workDir, 'ok.txt') }] },
                options: [
                  { optionId: 'allow-once', kind: 'allow_once' },
                  { optionId: 'reject-once', kind: 'reject_once' },
                ],
              },
            }),
          );
        } else if (msg.id === 'perm-r4') {
          onPermissionReply({ child, finishPrompt, replyCallback: callback });
        } else {
          callback();
        }
      },
    });
    return child as unknown as ChildProcess;
  }

  it('排空窗口超时后仍记入 blocked=1、denied=1（risk=high），迟到回调不产生重复事件或异常', async () => {
    const dataDir = await makeTempDir('studio-g1b-r4-drain-data-');
    const workDir = await makeTempDir('studio-g1b-r4-drain-work-');
    const store = new SubscriptionCliStore(dataDir);
    await store.testAndEnable(
      { cliId: 'agy', riskAck: true },
      async () => ({ installed: true, loggedIn: 'unknown', version: '1.5.3' }),
    );

    let lateFired = false;
    const lateDone = new Promise<void>((resolve) => {
      const exec = new AcpExecutor({
        cliId: 'agy',
        riskGate: store,
        permissionWriteDrainMs: 30,
        spawnImpl: (() =>
          createMockAcpChild(workDir, ({ finishPrompt, replyCallback }) => {
            finishPrompt();
            setTimeout(() => {
              lateFired = true;
              replyCallback(new Error('late transport error after drain'));
              resolve();
            }, 80);
          })) as unknown as NonNullable<ConstructorParameters<typeof AcpExecutor>[0]['spawnImpl']>,
      });

      void collectEvents(
        exec.start({ cwd: workDir, prompt: 'drain timeout', capabilities: resolveCapabilities() }).events,
      ).then((events) => {
        const blocked = events.filter((e) => e.type === 'blocked');
        expect(blocked).toHaveLength(1);
        const exitEv = events.find((e) => e.type === 'exit');
        expect(exitEv?.type === 'exit' && exitEv.outcome.kind === 'exited' && exitEv.outcome.code === 0).toBe(true);
        const denied = exitEv?.type === 'exit' ? (exitEv.denied ?? []) : [];
        expect(denied).toHaveLength(1);
        expect(denied[0]!.risk).toBe('high');
        expect(denied[0]!.description).toContain('排空窗口');

        const card = buildCard({
          exit: { kind: 'exited', code: 0 },
          changes: [{ path: 'ok.txt', status: 'added', additions: 1, deletions: 0 }],
          checks: [],
          criteria: [],
          overallConfirmed: true,
          previewed: true,
          denied,
          deniedAcks: denied.map(() => false),
        });
        expect(card.readyToSave).toBe(false);
        expect(card.items.find((i) => i.key === 'denied')?.status).toBe('pending_user');
      });
    });

    await lateDone;
    await new Promise((r) => setTimeout(r, 20));
    expect(lateFired).toBe(true);
  });

  it('排空等待期间触发任务超时：无论权限写回调最终成功或报错均保留 timed_out，且报错时同步具备 blocked=1、denied=1', async () => {
    const dataDir = await makeTempDir('studio-g1b-r4-timeout-data-');
    const workDir = await makeTempDir('studio-g1b-r4-timeout-work-');
    const store = new SubscriptionCliStore(dataDir);
    await store.testAndEnable(
      { cliId: 'agy', riskAck: true },
      async () => ({ installed: true, loggedIn: 'unknown', version: '1.5.3' }),
    );

    // 子场景 A：排空等待期间 timeoutMs 触发，随后写回调成功，且并发收到 stop() 仍保留 timed_out
    const execOk = new AcpExecutor({
      cliId: 'agy',
      riskGate: store,
      permissionWriteDrainMs: 250,
      spawnImpl: (() =>
        createMockAcpChild(workDir, ({ finishPrompt, replyCallback }) => {
          finishPrompt();
          setTimeout(() => replyCallback(), 80);
        })) as unknown as NonNullable<ConstructorParameters<typeof AcpExecutor>[0]['spawnImpl']>,
    });
    const runOk = execOk.start({
      cwd: workDir,
      prompt: 'timeout during drain (ok write)',
      timeoutMs: 25,
      capabilities: resolveCapabilities(),
    });
    setTimeout(() => void runOk.stop(), 45);
    const eventsOk = await collectEvents(runOk.events);
    const exitOk = eventsOk.find((e) => e.type === 'exit');
    expect(exitOk?.type === 'exit' && exitOk.outcome.kind === 'timed_out').toBe(true);

    // 子场景 B：排空等待期间 timeoutMs 触发，随后写回调报错 -> 同时具备 timed_out 与 blocked=1、denied=1
    const execErr = new AcpExecutor({
      cliId: 'agy',
      riskGate: store,
      permissionWriteDrainMs: 250,
      spawnImpl: (() =>
        createMockAcpChild(workDir, ({ finishPrompt, replyCallback }) => {
          finishPrompt();
          setTimeout(() => replyCallback(new Error('late EPIPE during timeout')), 80);
        })) as unknown as NonNullable<ConstructorParameters<typeof AcpExecutor>[0]['spawnImpl']>,
    });
    const eventsErr = await collectEvents(
      execErr.start({
        cwd: workDir,
        prompt: 'timeout during drain (err write)',
        timeoutMs: 25,
        capabilities: resolveCapabilities(),
      }).events,
    );
    expect(eventsErr.filter((e) => e.type === 'blocked')).toHaveLength(1);
    const exitErr = eventsErr.find((e) => e.type === 'exit');
    expect(exitErr?.type === 'exit' && exitErr.outcome.kind === 'timed_out').toBe(true);
    const deniedErr = exitErr?.type === 'exit' ? (exitErr.denied ?? []) : [];
    expect(deniedErr).toHaveLength(1);
    expect(deniedErr[0]!.risk).toBe('high');
  });

  it('在途权限写期间子进程突发 error 事件：exit 前必须将未确认权限回复记入 blocked=1、denied=1', async () => {
    const dataDir = await makeTempDir('studio-g1b-r4-err-data-');
    const workDir = await makeTempDir('studio-g1b-r4-err-work-');
    const store = new SubscriptionCliStore(dataDir);
    await store.testAndEnable(
      { cliId: 'agy', riskAck: true },
      async () => ({ installed: true, loggedIn: 'unknown', version: '1.5.3' }),
    );

    const exec = new AcpExecutor({
      cliId: 'agy',
      riskGate: store,
      permissionWriteDrainMs: 200,
      spawnImpl: (() =>
        createMockAcpChild(workDir, ({ child }) => {
          // 不调用 replyCallback，模拟权限回复尚在途时子进程突发 error
          setImmediate(() => child.emit('error', new Error('simulated child crash')));
        })) as unknown as NonNullable<ConstructorParameters<typeof AcpExecutor>[0]['spawnImpl']>,
    });

    const events = await collectEvents(
      exec.start({ cwd: workDir, prompt: 'child error during pending write', capabilities: resolveCapabilities() }).events,
    );
    const blocked = events.filter((e) => e.type === 'blocked');
    expect(blocked).toHaveLength(1);
    const exitEv = events.find((e) => e.type === 'exit');
    expect(
      exitEv?.type === 'exit' &&
        exitEv.outcome.kind === 'spawn_error' &&
        exitEv.outcome.message === 'simulated child crash',
    ).toBe(true);
    const denied = exitEv?.type === 'exit' ? (exitEv.denied ?? []) : [];
    expect(denied).toHaveLength(1);
    expect(denied[0]!.risk).toBe('high');
    expect(denied[0]!.description).toContain('未能完成写入确认');
  });
});

describe('G1B-R5 · 进程回收解耦、孤儿管道收口与 ENOSPC 无损写保护', () => {
  it('子进程已退出但 stdio 未关闭时调用 stop() 立即收敛并销毁三路管道；exit 后孤儿管道自动收口', async () => {
    const dataDir = await makeTempDir('studio-g1b-r5-orphan-data-');
    const workDir = await makeTempDir('studio-g1b-r5-orphan-work-');
    const store = new SubscriptionCliStore(dataDir);
    await store.testAndEnable(
      { cliId: 'agy', riskAck: true },
      async () => ({ installed: true, loggedIn: 'unknown', version: '1.5.3' }),
    );

    const createHangingPipeChild = (onPrompt: (child: EventEmitter & {
      stdout: PassThrough;
      stderr: PassThrough;
      stdin: Writable;
      exitCode: number | null;
      signalCode: NodeJS.Signals | null;
      kill: (sig?: NodeJS.Signals | number) => boolean;
    }) => void) => {
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        stdin: null as unknown as Writable,
        exitCode: null as number | null,
        signalCode: null as NodeJS.Signals | null,
        kill: (_sig?: NodeJS.Signals | number) => true,
      });
      const send = (obj: Record<string, unknown>) => {
        if (!child.stdout.destroyed) child.stdout.write(`${JSON.stringify(obj)}\n`);
      };
      child.stdin = new Writable({
        write(chunk, _enc, cb) {
          const msg = JSON.parse(chunk.toString('utf8')) as Record<string, unknown>;
          cb();
          if (msg.method === 'initialize') {
            setImmediate(() => send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }));
          } else if (msg.method === 'session/new') {
            setImmediate(() => send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's-orphan' } }));
          } else if (msg.method === 'session/prompt') {
            setImmediate(() => onPrompt(child));
          }
        },
      });
      return child;
    };

    // 子场景 A：子进程已退出（exitCode=0）但孙进程继承 stdio 导致不发 close，调用 stop() 必须立即收敛并销毁三路 stdio
    let childA!: ReturnType<typeof createHangingPipeChild>;
    let promptEnteredResolve!: () => void;
    const promptEntered = new Promise<void>((r) => {
      promptEnteredResolve = r;
    });
    const execA = new AcpExecutor({
      cliId: 'agy',
      riskGate: store,
      killGraceMs: 50,
      permissionWriteDrainMs: 50,
      spawnImpl: (() => {
        childA = createHangingPipeChild((c) => {
          c.exitCode = 0;
          promptEnteredResolve();
        });
        return childA as unknown as ChildProcess;
      }) as unknown as NonNullable<ConstructorParameters<typeof AcpExecutor>[0]['spawnImpl']>,
    });

    const runA = execA.start({ cwd: workDir, prompt: 'dead child with open stdio', capabilities: resolveCapabilities() });
    const eventsAPromise = collectEvents(runA.events);
    await promptEntered;
    const t0 = Date.now();
    await runA.stop();
    const elapsed = Date.now() - t0;
    const eventsA = await eventsAPromise;

    expect(elapsed).toBeLessThan(1000);
    const exitA = eventsA.find((e) => e.type === 'exit');
    expect(exitA?.type === 'exit' && exitA.outcome.kind === 'stopped').toBe(true);
    expect(childA.stdin.destroyed).toBe(true);
    expect(childA.stdout.destroyed).toBe(true);
    expect(childA.stderr.destroyed).toBe(true);

    // 子场景 B：子进程触发 exit(1) 但不触发 close（未调用 stop），200ms 孤儿管道定时器应自动销毁 stdio 并收口
    let childB!: ReturnType<typeof createHangingPipeChild>;
    const execB = new AcpExecutor({
      cliId: 'agy',
      riskGate: store,
      killGraceMs: 50,
      permissionWriteDrainMs: 50,
      spawnImpl: (() => {
        childB = createHangingPipeChild((c) => {
          c.exitCode = 1;
          c.emit('exit', 1, null);
        });
        return childB as unknown as ChildProcess;
      }) as unknown as NonNullable<ConstructorParameters<typeof AcpExecutor>[0]['spawnImpl']>,
    });

    const eventsB = await collectEvents(
      execB.start({ cwd: workDir, prompt: 'orphan pipe after exit', capabilities: resolveCapabilities() }).events,
    );
    const exitB = eventsB.find((e) => e.type === 'exit');
    expect(exitB?.type === 'exit' && exitB.outcome.kind === 'exited' && exitB.outcome.code === 1).toBe(true);
    expect(childB.stdin.destroyed).toBe(true);
    expect(childB.stdout.destroyed).toBe(true);
    expect(childB.stderr.destroyed).toBe(true);
  });

  it('initialize / session/new 迟到握手触发 finish() 后，顽固子进程在 killGraceMs 到期后仍必收 SIGKILL', async () => {
    const dataDir = await makeTempDir('studio-g1b-r5-kill-data-');
    const workDir = await makeTempDir('studio-g1b-r5-kill-work-');
    const store = new SubscriptionCliStore(dataDir);
    await store.testAndEnable(
      { cliId: 'agy', riskAck: true },
      async () => ({ installed: true, loggedIn: 'unknown', version: '1.5.3' }),
    );

    const runCase = async (phase: 'initialize' | 'session/new', trigger: 'timeout' | 'stop') => {
      const signals: Array<NodeJS.Signals | number | undefined> = [];
      let respondLate!: () => void;
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        stdin: null as unknown as Writable,
        exitCode: null as number | null,
        signalCode: null as NodeJS.Signals | null,
        kill(sig?: NodeJS.Signals | number) {
          signals.push(sig);
          if (sig === 'SIGKILL') {
            child.signalCode = 'SIGKILL';
            setImmediate(() => {
              child.emit('exit', null, 'SIGKILL');
              child.emit('close', null, 'SIGKILL');
            });
          }
          return true;
        },
      });
      const send = (obj: Record<string, unknown>) => {
        if (!child.stdout.destroyed) child.stdout.write(`${JSON.stringify(obj)}\n`);
      };
      let phaseEnteredResolve!: () => void;
      const phaseEntered = new Promise<void>((r) => {
        phaseEnteredResolve = r;
      });
      child.stdin = new Writable({
        write(chunk, _enc, cb) {
          const msg = JSON.parse(chunk.toString('utf8')) as Record<string, unknown>;
          cb();
          if (msg.method === 'initialize') {
            if (phase === 'initialize') {
              respondLate = () => send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
              phaseEnteredResolve();
            } else {
              setImmediate(() => send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }));
            }
          } else if (msg.method === 'session/new' && phase === 'session/new') {
            respondLate = () => send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's-late-kill' } });
            phaseEnteredResolve();
          }
        },
      });

      const killGraceMs = 60;
      const exec = new AcpExecutor({
        cliId: 'agy',
        riskGate: store,
        killGraceMs,
        permissionWriteDrainMs: 30,
        spawnImpl: (() => child as unknown as ChildProcess) as unknown as NonNullable<
          ConstructorParameters<typeof AcpExecutor>[0]['spawnImpl']
        >,
      });
      const run = exec.start({
        cwd: workDir,
        prompt: `late ${phase} ${trigger}`,
        timeoutMs: trigger === 'timeout' ? 25 : 2000,
        capabilities: resolveCapabilities(),
      });
      const eventsPromise = collectEvents(run.events);

      await phaseEntered;
      if (trigger === 'stop') {
        void run.stop();
      } else {
        await new Promise((r) => setTimeout(r, 35));
      }
      // 此时已发 SIGTERM 且尚在 killGraceMs 内，发送迟到握手响应触发 finish() 提前结单
      expect(signals).toEqual(['SIGTERM']);
      respondLate();
      const events = await eventsPromise;
      const exits = events.filter((e) => e.type === 'exit');
      expect(exits).toHaveLength(1);
      expect(
        exits[0]?.type === 'exit' && exits[0].outcome.kind === (trigger === 'timeout' ? 'timed_out' : 'stopped'),
      ).toBe(true);

      // 等待超过 killGraceMs：即便 finish() 已完成，拒不退出的子进程仍必须收到 SIGKILL 且三路 stdio 被销毁
      await new Promise((r) => setTimeout(r, killGraceMs + 60));
      expect(signals).toEqual(['SIGTERM', 'SIGKILL']);
      expect(child.stdin.destroyed).toBe(true);
      expect(child.stdout.destroyed).toBe(true);
      expect(child.stderr.destroyed).toBe(true);
    };

    await Promise.all([
      runCase('initialize', 'timeout'),
      runCase('initialize', 'stop'),
      runCase('session/new', 'timeout'),
      runCase('session/new', 'stop'),
    ]);

    // 正向对照：子进程在 SIGTERM 后于 killGraceMs 内正常退出（触发 exit），killTimer 应被清理且绝不补发 SIGKILL
    const coopSignals: Array<NodeJS.Signals | number | undefined> = [];
    const coopChild = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: null as unknown as Writable,
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      kill(sig?: NodeJS.Signals | number) {
        coopSignals.push(sig);
        if (sig === 'SIGTERM') {
          coopChild.signalCode = 'SIGTERM';
          setImmediate(() => {
            coopChild.emit('exit', null, 'SIGTERM');
            coopChild.emit('close', null, 'SIGTERM');
          });
        }
        return true;
      },
    });
    let initReadyResolve!: () => void;
    const initReady = new Promise<void>((r) => {
      initReadyResolve = r;
    });
    coopChild.stdin = new Writable({
      write(_chunk, _enc, cb) {
        cb();
        initReadyResolve();
      },
    });
    const coopExec = new AcpExecutor({
      cliId: 'agy',
      riskGate: store,
      killGraceMs: 50,
      permissionWriteDrainMs: 30,
      spawnImpl: (() => coopChild as unknown as ChildProcess) as unknown as NonNullable<
        ConstructorParameters<typeof AcpExecutor>[0]['spawnImpl']
      >,
    });
    const coopRun = coopExec.start({ cwd: workDir, prompt: 'coop stop', capabilities: resolveCapabilities() });
    const coopEventsP = collectEvents(coopRun.events);
    await initReady;
    await coopRun.stop();
    await coopEventsP;
    await new Promise((r) => setTimeout(r, 90));
    expect(coopSignals).toEqual(['SIGTERM']);
  });

  it('ENOSPC 写满保护：worktree-fs 0 字节及半途部分写入失败均完整保留 14 字节原文件，ApiAgentExecutor 以 code=1 硬失败退出', async () => {
    const wt = await makeTempDir('studio-g1b-r5-enospc-wt-');
    const originalText = 'Original text.'; // 恰好 14 字节
    expect(Buffer.byteLength(originalText, 'utf8')).toBe(14);
    const makeEnospc = () => Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });

    const isStageTmp = (p: Parameters<typeof fs.open>[0], dir: string) =>
      path.dirname(String(p)) === dir && path.basename(String(p)).startsWith('.studio-wt-tmp-');
    const listStageTmps = async (dir: string) =>
      (await fs.readdir(dir)).filter((name) => name.startsWith('.studio-wt-tmp-'));

    // 1. 直接验证 worktree-fs：0 字节处写满失败，严禁前置 truncate(0)，原文件完整保留 14 字节且无残留暂存文件
    const fileZero = path.join(wt, 'zero-fail.txt');
    await fs.writeFile(fileZero, originalText, 'utf8');
    const origOpen = fs.open.bind(fs);
    let truncateCalledOnZeroFail = false;
    const spyZero = vi.spyOn(fs, 'open').mockImplementation((async (p: Parameters<typeof fs.open>[0], ...rest: unknown[]) => {
      const fh = await (origOpen as (...a: unknown[]) => Promise<fs.FileHandle>)(p, ...rest);
      if (String(p) === fileZero) {
        fh.truncate = (async () => {
          truncateCalledOnZeroFail = true;
        }) as typeof fh.truncate;
      } else if (isStageTmp(p, wt)) {
        fh.write = (async () => {
          throw makeEnospc();
        }) as unknown as typeof fh.write;
      }
      return fh;
    }) as typeof fs.open);
    await expect(
      writeWorktreeTextFile(fileZero, 'Updated text.', { allowedRoots: [wt] }),
    ).rejects.toMatchObject({ code: 'ENOSPC' });
    spyZero.mockRestore();
    expect(truncateCalledOnZeroFail).toBe(false);
    expect(await fs.readFile(fileZero, 'utf8')).toBe(originalText);
    expect(await listStageTmps(wt)).toEqual([]);

    // 2. 直接验证 worktree-fs：半途部分写入（先写入 6 字节，再抛 ENOSPC）后暂存文件被清理，原文件完整保留 14 字节
    const filePartial = path.join(wt, 'partial-fail.txt');
    await fs.writeFile(filePartial, originalText, 'utf8');
    const spyPartial = vi.spyOn(fs, 'open').mockImplementation((async (p: Parameters<typeof fs.open>[0], ...rest: unknown[]) => {
      const fh = await (origOpen as (...a: unknown[]) => Promise<fs.FileHandle>)(p, ...rest);
      if (isStageTmp(p, wt)) {
        const origWrite = fh.write.bind(fh);
        let writeCalls = 0;
        fh.write = (async (buf: Uint8Array, offset?: number | null, length?: number | null, position?: number | null) => {
          writeCalls += 1;
          if (writeCalls === 1) {
            return origWrite(buf, offset ?? 0, Math.min(6, length ?? buf.length), position ?? 0);
          }
          throw makeEnospc();
        }) as unknown as typeof fh.write;
      }
      return fh;
    }) as typeof fs.open);
    await expect(
      writeWorktreeTextFile(filePartial, 'Updated longer content!', { allowedRoots: [wt] }),
    ).rejects.toMatchObject({ code: 'ENOSPC' });
    spyPartial.mockRestore();
    expect(await fs.readFile(filePartial, 'utf8')).toBe(originalText);
    expect(await listStageTmps(wt)).toEqual([]);

    // 3. 直接验证 worktree-fs：新建文件写失败时不创建目标空文件、不遗留暂存文件
    const fileNew = path.join(wt, 'brand-new-fail.txt');
    const spyNew = vi.spyOn(fs, 'open').mockImplementation((async (p: Parameters<typeof fs.open>[0], ...rest: unknown[]) => {
      const fh = await (origOpen as (...a: unknown[]) => Promise<fs.FileHandle>)(p, ...rest);
      if (isStageTmp(p, wt)) {
        fh.write = (async () => {
          throw makeEnospc();
        }) as unknown as typeof fh.write;
      }
      return fh;
    }) as typeof fs.open);
    await expect(
      writeWorktreeTextFile(fileNew, 'new content', { allowedRoots: [wt] }),
    ).rejects.toMatchObject({ code: 'ENOSPC' });
    spyNew.mockRestore();
    await expect(fs.lstat(fileNew)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await listStageTmps(wt)).toEqual([]);

    // 4. ApiAgentExecutor edit_file 遇 0 字节 ENOSPC：立即以 code=1 硬失败退出且原文件保留 14 字节
    const editTarget = path.join(wt, 'api-edit.txt');
    await fs.writeFile(editTarget, originalText, 'utf8');
    let editTurns = 0;
    const editEndpoint = await startScriptedModelServer((step) => {
      editTurns += 1;
      if (step === 0) {
        return {
          status: 200,
          body: {
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      id: 'edit-enospc',
                      type: 'function',
                      function: {
                        name: 'edit_file',
                        arguments: JSON.stringify({
                          path: 'api-edit.txt',
                          target: 'Original',
                          replacement: 'Updated',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          },
        };
      }
      return { status: 200, body: { choices: [{ message: { role: 'assistant', content: 'should not reach' } }] } };
    });

    const spyApiEdit = vi.spyOn(fs, 'open').mockImplementation((async (p: Parameters<typeof fs.open>[0], ...rest: unknown[]) => {
      const fh = await (origOpen as (...a: unknown[]) => Promise<fs.FileHandle>)(p, ...rest);
      if (isStageTmp(p, wt)) {
        fh.write = (async () => {
          throw makeEnospc();
        }) as unknown as typeof fh.write;
      }
      return fh;
    }) as typeof fs.open);
    const editExec = new ApiAgentExecutor({
      id: 'api:r5_edit_enospc',
      displayName: 'R5 Edit ENOSPC',
      presetId: 'deepseek',
      protocol: 'openai_compat',
      endpoint: editEndpoint,
      model: 'deepseek-chat',
      getSecret: async () => 'sk-r5-edit',
    });
    const editEvents = await collectEvents(editExec.start({ cwd: wt, prompt: 'edit with ENOSPC' }).events);
    spyApiEdit.mockRestore();

    expect(editTurns).toBe(1);
    const editExit = editEvents.find((e) => e.type === 'exit');
    expect(editExit?.type === 'exit' && editExit.outcome.kind === 'exited' && editExit.outcome.code === 1).toBe(true);
    expect(editEvents.some((e) => e.type === 'message' && e.source === 'host' && e.text.includes('ENOSPC'))).toBe(true);
    expect(await fs.readFile(editTarget, 'utf8')).toBe(originalText);
    expect(await listStageTmps(wt)).toEqual([]);

    // 5. ApiAgentExecutor write_file 遇半途部分写入 ENOSPC：暂存清理保留 14 字节且立即以 code=1 硬失败退出
    const writeTarget = path.join(wt, 'api-write.txt');
    await fs.writeFile(writeTarget, originalText, 'utf8');
    let writeTurns = 0;
    const writeEndpoint = await startScriptedModelServer((step) => {
      writeTurns += 1;
      if (step === 0) {
        return {
          status: 200,
          body: {
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      id: 'write-enospc',
                      type: 'function',
                      function: {
                        name: 'write_file',
                        arguments: JSON.stringify({
                          path: 'api-write.txt',
                          content: 'Overwritten longer content!',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          },
        };
      }
      return { status: 200, body: { choices: [{ message: { role: 'assistant', content: 'should not reach' } }] } };
    });

    const spyApiWrite = vi.spyOn(fs, 'open').mockImplementation((async (p: Parameters<typeof fs.open>[0], ...rest: unknown[]) => {
      const fh = await (origOpen as (...a: unknown[]) => Promise<fs.FileHandle>)(p, ...rest);
      if (isStageTmp(p, wt)) {
        const origWrite = fh.write.bind(fh);
        let calls = 0;
        fh.write = (async (buf: Uint8Array, offset?: number | null, length?: number | null, position?: number | null) => {
          calls += 1;
          if (calls === 1) return origWrite(buf, offset ?? 0, Math.min(6, length ?? buf.length), position ?? 0);
          throw makeEnospc();
        }) as unknown as typeof fh.write;
      }
      return fh;
    }) as typeof fs.open);
    const writeExec = new ApiAgentExecutor({
      id: 'api:r5_write_enospc',
      displayName: 'R5 Write ENOSPC',
      presetId: 'deepseek',
      protocol: 'openai_compat',
      endpoint: writeEndpoint,
      model: 'deepseek-chat',
      getSecret: async () => 'sk-r5-write',
    });
    const writeEvents = await collectEvents(writeExec.start({ cwd: wt, prompt: 'write with ENOSPC' }).events);
    spyApiWrite.mockRestore();

    expect(writeTurns).toBe(1);
    const writeExit = writeEvents.find((e) => e.type === 'exit');
    expect(writeExit?.type === 'exit' && writeExit.outcome.kind === 'exited' && writeExit.outcome.code === 1).toBe(true);
    expect(writeEvents.some((e) => e.type === 'message' && e.source === 'host' && e.text.includes('ENOSPC'))).toBe(true);
    expect(await fs.readFile(writeTarget, 'utf8')).toBe(originalText);
    expect(await listStageTmps(wt)).toEqual([]);
  });
});

describe('G1B-R6 · 同目录 O_EXCL 原子写入与结单/退出双向孤儿管道销毁', () => {
  it('worktree-fs 组合写入故障保护：持续 ENOSPC 不损原文件、并发新建不被误删、close EIO 保留首错并触发 ApiAgentExecutor code=1', async () => {
    const wt = await makeTempDir('studio-g1b-r6-atomic-wt-');
    const originalText = 'Original text.'; // 14 字节
    const origOpen = fs.open.bind(fs);
    const isStageTmp = (p: Parameters<typeof fs.open>[0]) =>
      path.dirname(String(p)) === wt && path.basename(String(p)).startsWith('.studio-wt-tmp-');
    const listStageTmps = async () =>
      (await fs.readdir(wt)).filter((name) => name.startsWith('.studio-wt-tmp-'));

    // ① 部分写入 6 字节后持续报 ENOSPC：原文件 100% 保持未损坏，且抛出的错误对象引用一致
    const filePersistent = path.join(wt, 'persistent-enospc.txt');
    await fs.writeFile(filePersistent, originalText, 'utf8');
    const persistentErr = Object.assign(new Error('ENOSPC: persistent disk full'), { code: 'ENOSPC' });
    const spyPersistent = vi.spyOn(fs, 'open').mockImplementation((async (p: Parameters<typeof fs.open>[0], ...rest: unknown[]) => {
      const fh = await (origOpen as (...a: unknown[]) => Promise<fs.FileHandle>)(p, ...rest);
      if (isStageTmp(p)) {
        const origWrite = fh.write.bind(fh);
        let calls = 0;
        fh.write = (async (buf: Uint8Array, offset?: number | null, length?: number | null, position?: number | null) => {
          calls += 1;
          if (calls === 1) return origWrite(buf, offset ?? 0, Math.min(6, length ?? buf.length), position ?? 0);
          throw persistentErr;
        }) as unknown as typeof fh.write;
      }
      return fh;
    }) as typeof fs.open);
    let caughtPersistent: unknown;
    try {
      await writeWorktreeTextFile(filePersistent, 'Updated longer content!', { allowedRoots: [wt] });
    } catch (e) {
      caughtPersistent = e;
    }
    spyPersistent.mockRestore();
    expect(caughtPersistent).toBe(persistentErr);
    expect(await fs.readFile(filePersistent, 'utf8')).toBe(originalText);
    expect(await listStageTmps()).toEqual([]);

    // ② 新建文件写失败期间外部并发写入同名文件：绝不误删外部并发创建的文件
    const fileConcurrent = path.join(wt, 'concurrent-new.txt');
    const concurrentErr = Object.assign(new Error('ENOSPC: concurrent new fail'), { code: 'ENOSPC' });
    const spyConcurrent = vi.spyOn(fs, 'open').mockImplementation((async (p: Parameters<typeof fs.open>[0], ...rest: unknown[]) => {
      const fh = await (origOpen as (...a: unknown[]) => Promise<fs.FileHandle>)(p, ...rest);
      if (isStageTmp(p)) {
        fh.write = (async () => {
          // 模拟暂存期间外部并发写入同名文件
          await fs.writeFile(fileConcurrent, 'independent concurrent save', 'utf8');
          throw concurrentErr;
        }) as unknown as typeof fh.write;
      }
      return fh;
    }) as typeof fs.open);
    let caughtConcurrent: unknown;
    try {
      await writeWorktreeTextFile(fileConcurrent, 'staged content', { allowedRoots: [wt] });
    } catch (e) {
      caughtConcurrent = e;
    }
    spyConcurrent.mockRestore();
    expect(caughtConcurrent).toBe(concurrentErr);
    expect(await fs.readFile(fileConcurrent, 'utf8')).toBe('independent concurrent save');
    expect(await listStageTmps()).toEqual([]);

    // ③-a write 报 ENOSPC 且 tmpFh.close() 报 EIO：不覆盖首错 ENOSPC，原文件完好且清理暂存文件
    const fileWriteAndClose = path.join(wt, 'write-and-close-err.txt');
    await fs.writeFile(fileWriteAndClose, originalText, 'utf8');
    const primaryEnospc = Object.assign(new Error('ENOSPC: primary write fail'), { code: 'ENOSPC' });
    const closeEio = Object.assign(new Error('EIO: close flush fail'), { code: 'EIO' });
    const spyWriteAndClose = vi.spyOn(fs, 'open').mockImplementation((async (p: Parameters<typeof fs.open>[0], ...rest: unknown[]) => {
      const fh = await (origOpen as (...a: unknown[]) => Promise<fs.FileHandle>)(p, ...rest);
      if (isStageTmp(p)) {
        const origClose = fh.close.bind(fh);
        fh.write = (async () => {
          throw primaryEnospc;
        }) as unknown as typeof fh.write;
        fh.close = (async () => {
          await origClose();
          throw closeEio;
        }) as typeof fh.close;
      }
      return fh;
    }) as typeof fs.open);
    let caughtDual: unknown;
    try {
      await writeWorktreeTextFile(fileWriteAndClose, 'should fail', { allowedRoots: [wt] });
    } catch (e) {
      caughtDual = e;
    }
    spyWriteAndClose.mockRestore();
    expect(caughtDual).toBe(primaryEnospc);
    expect(await fs.readFile(fileWriteAndClose, 'utf8')).toBe(originalText);
    expect(await listStageTmps()).toEqual([]);

    // ③-b 仅 tmpFh.close() 报 EIO：原文件不被替换、暂存清理，且 ApiAgentExecutor 立即以 code=1 硬失败退出
    const fileCloseOnly = path.join(wt, 'close-only-err.txt');
    await fs.writeFile(fileCloseOnly, originalText, 'utf8');
    const closeOnlyErr = Object.assign(new Error('EIO: close only fail'), { code: 'EIO' });
    const spyCloseOnly = vi.spyOn(fs, 'open').mockImplementation((async (p: Parameters<typeof fs.open>[0], ...rest: unknown[]) => {
      const fh = await (origOpen as (...a: unknown[]) => Promise<fs.FileHandle>)(p, ...rest);
      if (isStageTmp(p)) {
        const origClose = fh.close.bind(fh);
        fh.close = (async () => {
          await origClose();
          throw closeOnlyErr;
        }) as typeof fh.close;
      }
      return fh;
    }) as typeof fs.open);
    let caughtCloseOnly: unknown;
    try {
      await writeWorktreeTextFile(fileCloseOnly, 'new text', { allowedRoots: [wt] });
    } catch (e) {
      caughtCloseOnly = e;
    }
    spyCloseOnly.mockRestore();
    expect(caughtCloseOnly).toBe(closeOnlyErr);
    expect(await fs.readFile(fileCloseOnly, 'utf8')).toBe(originalText);
    expect(await listStageTmps()).toEqual([]);

    const apiCloseTarget = path.join(wt, 'api-close-eio.txt');
    await fs.writeFile(apiCloseTarget, originalText, 'utf8');
    let apiTurns = 0;
    const apiEndpoint = await startScriptedModelServer((step) => {
      apiTurns += 1;
      if (step === 0) {
        return {
          status: 200,
          body: {
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      id: 'edit-close-eio',
                      type: 'function',
                      function: {
                        name: 'edit_file',
                        arguments: JSON.stringify({
                          path: 'api-close-eio.txt',
                          target: 'Original',
                          replacement: 'Updated',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          },
        };
      }
      return { status: 200, body: { choices: [{ message: { role: 'assistant', content: 'should not reach' } }] } };
    });
    const spyApiClose = vi.spyOn(fs, 'open').mockImplementation((async (p: Parameters<typeof fs.open>[0], ...rest: unknown[]) => {
      const fh = await (origOpen as (...a: unknown[]) => Promise<fs.FileHandle>)(p, ...rest);
      if (isStageTmp(p)) {
        const origClose = fh.close.bind(fh);
        fh.close = (async () => {
          await origClose();
          throw Object.assign(new Error('EIO: api close flush fail'), { code: 'EIO' });
        }) as typeof fh.close;
      }
      return fh;
    }) as typeof fs.open);
    const apiExec = new ApiAgentExecutor({
      id: 'api:r6_close_eio',
      displayName: 'R6 Close EIO',
      presetId: 'deepseek',
      protocol: 'openai_compat',
      endpoint: apiEndpoint,
      model: 'deepseek-chat',
      getSecret: async () => 'sk-r6-close',
    });
    const apiEvents = await collectEvents(apiExec.start({ cwd: wt, prompt: 'edit with close EIO' }).events);
    spyApiClose.mockRestore();

    expect(apiTurns).toBe(1);
    const apiExit = apiEvents.find((e) => e.type === 'exit');
    expect(apiExit?.type === 'exit' && apiExit.outcome.kind === 'exited' && apiExit.outcome.code === 1).toBe(true);
    expect(apiEvents.some((e) => e.type === 'message' && e.source === 'host' && e.text.includes('EIO'))).toBe(true);
    expect(await fs.readFile(apiCloseTarget, 'utf8')).toBe(originalText);
    expect(await listStageTmps()).toEqual([]);
  });

  it('acp.ts 结单与退出乱序孤儿管道销毁：exit-first 与 finish-first 均确保 [stdin, stdout, stderr] 全部 destroyed', async () => {
    const dataDir = await makeTempDir('studio-g1b-r6-acp-data-');
    const workDir = await makeTempDir('studio-g1b-r6-acp-work-');
    const store = new SubscriptionCliStore(dataDir);
    await store.testAndEnable(
      { cliId: 'agy', riskAck: true },
      async () => ({ installed: true, loggedIn: 'unknown', version: '1.5.3' }),
    );

    const runOrderCase = async (
      order: 'exit-first' | 'finish-first',
      phase: 'initialize' | 'session/new' | 'session/prompt',
      trigger: 'stop' | 'timeout',
    ) => {
      const signals: Array<NodeJS.Signals | number | undefined> = [];
      let replyPhase!: () => void;
      let phaseEnteredResolve!: () => void;
      const phaseEntered = new Promise<void>((r) => {
        phaseEnteredResolve = r;
      });
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        stdin: null as unknown as Writable,
        exitCode: null as number | null,
        signalCode: null as NodeJS.Signals | null,
        kill(sig?: NodeJS.Signals | number) {
          signals.push(sig);
          return true;
        },
      });
      const send = (obj: Record<string, unknown>) => {
        if (!child.stdout.destroyed) child.stdout.write(`${JSON.stringify(obj)}\n`);
      };
      child.stdin = new Writable({
        write(chunk, _enc, cb) {
          const msg = JSON.parse(chunk.toString('utf8')) as Record<string, unknown>;
          cb();
          const respond = () => {
            if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
            else if (msg.method === 'session/new') send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's-r6' } });
            else if (msg.method === 'session/prompt') send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
          };
          if (msg.method === phase) {
            replyPhase = respond;
            phaseEnteredResolve();
          } else if (msg.method === 'initialize' || msg.method === 'session/new') {
            setImmediate(respond);
          }
        },
      });

      const emitExitWithoutClose = () => {
        child.exitCode = 1;
        child.stdin.destroy();
        child.emit('exit', 1, null);
      };

      const exec = new AcpExecutor({
        cliId: 'agy',
        riskGate: store,
        killGraceMs: 80,
        permissionWriteDrainMs: 25,
        spawnImpl: (() => child as unknown as ChildProcess) as unknown as NonNullable<
          ConstructorParameters<typeof AcpExecutor>[0]['spawnImpl']
        >,
      });
      const run = exec.start({
        cwd: workDir,
        prompt: `${order}-${phase}-${trigger}`,
        timeoutMs: trigger === 'timeout' ? 25 : 2000,
        capabilities: resolveCapabilities(),
      });
      const eventsPromise = collectEvents(run.events);
      await phaseEntered;

      if (trigger === 'timeout') {
        await new Promise((r) => setTimeout(r, 35));
      } else {
        void run.stop();
      }
      expect(signals).toEqual(['SIGTERM']);

      if (order === 'exit-first') {
        // 先触发子进程 exit（无 close），再发迟到响应触发 finish()
        emitExitWithoutClose();
        replyPhase();
        const events = await eventsPromise;
        const exits = events.filter((e) => e.type === 'exit');
        expect(exits).toHaveLength(1);
        expect(exits[0]?.type === 'exit' && exits[0].outcome.kind === (trigger === 'timeout' ? 'timed_out' : 'stopped')).toBe(true);
      } else {
        // 先发迟到响应触发 finish()，随后子进程在 killGraceMs 内触发 exit（无 close）
        replyPhase();
        const events = await eventsPromise;
        const exits = events.filter((e) => e.type === 'exit');
        expect(exits).toHaveLength(1);
        expect(exits[0]?.type === 'exit' && exits[0].outcome.kind === (trigger === 'timeout' ? 'timed_out' : 'stopped')).toBe(true);
        emitExitWithoutClose();
      }

      // 等待超过 killGraceMs，确认未补发 SIGKILL 且三路 stdio 全部已销毁
      await new Promise((r) => setTimeout(r, 120));
      expect(signals).toEqual(['SIGTERM']);
      expect([child.stdin.destroyed, child.stdout.destroyed, child.stderr.destroyed]).toEqual([true, true, true]);
    };

    await Promise.all([
      runOrderCase('exit-first', 'initialize', 'stop'),
      runOrderCase('exit-first', 'session/prompt', 'stop'),
      runOrderCase('finish-first', 'initialize', 'stop'),
      runOrderCase('finish-first', 'session/new', 'timeout'),
    ]);
  });
});
