import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AiSettingsStore,
  buildSameAiNotice,
  buildVerifiedAiChannels,
  channelDisplayName,
} from '../src/core/app/ai-settings.js';
import { AppStore } from '../src/core/app/app-store.js';
import { BudgetGuard } from '../src/core/app/budget-guard.js';
import { ProviderProfileStore } from '../src/core/app/provider-profiles.js';
import type { SecretVault } from '../src/core/app/secret-vault.js';
import { SubscriptionCliStore } from '../src/core/app/subscription-clis.js';
import { SUBSCRIPTION_CLI_CATALOG, findSubscriptionCliSpec, isSubscriptionCliId } from '../src/core/executor/cli/subscriptions.js';
import { RecordStore } from '../src/core/persistence/index.js';
import { TaskPrefs } from '../src/core/app/prefs.js';
import { TaskController } from '../src/core/app/task-controller.js';
import { FakeExecutor } from '../src/core/executor/adapters/fake.js';
import {
  ApiThinker,
  SubscriptionCliThinker,
  subscriptionCliIsolationEvidence,
} from '../src/core/thinking/index.js';
import type { ThinkRequest } from '../src/core/thinking/types.js';
import { SettingsPage } from '../src/renderer/SettingsPage.js';
import { makeProject, scripted } from './flow-helpers.js';

const cleanDirs: string[] = [];
const cleanServers: http.Server[] = [];

function makeCryptoVault(): SecretVault {
  const aesKey = crypto.randomBytes(32);
  return {
    async isAvailable() {
      return { ok: true };
    },
    async encrypt(plaintext: string) {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
      const enc = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
    },
    async decrypt(cipherB64: string) {
      const raw = Buffer.from(cipherB64, 'base64');
      const d = crypto.createDecipheriv('aes-256-gcm', aesKey, raw.subarray(0, 12));
      d.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
    },
  };
}

function deepSeekWithTools({ body }: { body: Record<string, unknown> }) {
  const ping = { id: 'ping', type: 'function', function: { name: 'ping_workspace', arguments: '{"note":"ok"}' } };
  const message = body.tools ? { tool_calls: [ping] } : { content: 'OK' };
  return { status: 200, body: { choices: [{ message }], model: 'deepseek-chat' } };
}

async function startMockServer(
  handler: (req: { url: string; headers: http.IncomingHttpHeaders; body: Record<string, unknown> }) => { status: number; body: unknown },
): Promise<{ baseUrl: string; received: Array<{ url: string; headers: http.IncomingHttpHeaders; body: Record<string, unknown> }> }> {
  const received: Array<{ url: string; headers: http.IncomingHttpHeaders; body: Record<string, unknown> }> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>;
      received.push({ url: req.url ?? '', headers: req.headers, body });
      const out = handler({ url: req.url ?? '', headers: req.headers, body });
      res.writeHead(out.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  cleanServers.push(server);
  const addr = server.address() as { port: number };
  return { baseUrl: `http://127.0.0.1:${addr.port}`, received };
}

const SAMPLE_THINK_REQUEST: ThinkRequest = {
  role: 'planner',
  system: '你是首席规划者。',
  context: { required: [{ name: 'brief.md', text: '极简测试项目' }] },
  task: '给出一个简短总结。',
  output: {
    type: 'object',
    properties: {
      summary: { type: 'string' },
    },
    required: ['summary'],
  },
};

afterEach(async () => {
  await RecordStore.closeAll().catch(() => undefined);
  while (cleanServers.length > 0) {
    const s = cleanServers.pop()!;
    await new Promise<void>((r) => s.close(() => r()));
  }
  while (cleanDirs.length > 0) {
    await fs.rm(cleanDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('AISS-AI-CHANNEL-UNIFY：统一 AI 通道池与全角色自由配置', () => {
  it('SUBSCRIPTION_CLI_CATALOG 包含 gemini_cli，且与 agy / claude_cli / cursor 齐平', () => {
    expect(isSubscriptionCliId('gemini_cli')).toBe(true);
    const ids = SUBSCRIPTION_CLI_CATALOG.map((c) => c.id);
    expect(ids).toEqual(['claude_cli', 'agy', 'cursor', 'gemini_cli']);
    const gem = findSubscriptionCliSpec('gemini_cli')!;
    expect(gem.binaryName).toBe('gemini');
    expect(gem.riskBullets.length).toBeGreaterThanOrEqual(2);
    expect(gem.isolationHonesty).toContain('sandbox');
  });

  it('统一通道池建模：chat-only API 可思考不可执行；全能 API / Codex / 订阅 CLI 可思考且可执行；全角色自由编排与级联回退', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-unify-pool-'));
    cleanDirs.push(dataDir);

    const vault = makeCryptoVault();
    const profiles = new ProviderProfileStore(dataDir, vault);
    const subs = new SubscriptionCliStore(dataDir);
    const aiSettings = new AiSettingsStore(dataDir);

    // 1. 接入 DeepSeek（支持 tool calling -> canThink + canExecute）
    const dsSrv = await startMockServer(deepSeekWithTools);
    const dsSaved = await profiles.saveAndTest({
      presetId: 'deepseek',
      endpoint: dsSrv.baseUrl,
      model: 'deepseek-chat',
      secret: 'sk-deepseek-test-1234',
    });
    expect(dsSaved.ok).toBe(true);
    if (!dsSaved.ok) throw new Error('expected ok');

    // 2. 接入 Gemini（模拟 chat-only：step1 通过、step2 返回 400 tools unsupported -> canThink=true, canExecute=false）
    const gemSrv = await startMockServer(({ body }) => {
      if (Array.isArray(body.tools) && body.tools.length > 0) {
        return { status: 400, body: { error: { message: 'model does not support tools' } } };
      }
      return {
        status: 200,
        body: { candidates: [{ content: { parts: [{ text: 'OK' }] } }] },
      };
    });
    const gemSaved = await profiles.saveAndTest({
      presetId: 'gemini',
      endpoint: `${gemSrv.baseUrl}/v1beta`,
      model: 'gemini-3.8-flash',
      secret: 'AIza-gemini-test-5678',
    });
    expect(gemSaved.ok).toBe(true);
    if (!gemSaved.ok) throw new Error('expected ok');
    expect(gemSaved.profile.executorReady).toBe(false);

    // 3. 启用本机订阅 CLI：agy 与 gemini_cli
    const okProbe = async () => ({ installed: true, loggedIn: 'yes' as const, version: '2.0.0' });
    const agyRes = await subs.testAndEnable({ cliId: 'agy', riskAck: true, model: 'gemini-2.5-pro' }, okProbe);
    const gemCliRes = await subs.testAndEnable({ cliId: 'gemini_cli', riskAck: true, model: 'gemini-2.5-flash' }, okProbe);
    expect(agyRes.ok).toBe(true);
    expect(gemCliRes.ok).toBe(true);

    const getChannels = async () =>
      buildVerifiedAiChannels(
        false,
        await profiles.listProfiles(),
        await subs.listViews(okProbe),
      );
    const channels = await getChannels();

    const dsCh = channels.find((c) => c.id === `api:${dsSaved.profile.id}`)!;
    const gemCh = channels.find((c) => c.id === `api:${gemSaved.profile.id}`)!;
    const agyCh = channels.find((c) => c.id === 'sub:agy')!;
    const gemCliCh = channels.find((c) => c.id === 'sub:gemini_cli')!;

    expect(dsCh).toMatchObject({ canThink: true, canExecute: true, kind: 'api' });
    expect(gemCh).toMatchObject({ canThink: true, canExecute: false, kind: 'api' });
    expect(agyCh).toMatchObject({ canThink: true, canExecute: true, kind: 'subscription' });
    expect(gemCliCh).toMatchObject({ canThink: true, canExecute: true, kind: 'subscription' });

    // 自由组合：DeepSeek 任首席、chat-only Gemini 任复核、Antigravity agy 任执行！
    await aiSettings.saveGlobalRoles({ chief: dsCh.id, reviewer: gemCh.id }, channels);
    await aiSettings.saveDefaultExecutor(agyCh.id, channels);
    // chat-only Gemini 不能设为执行者
    await expect(aiSettings.saveDefaultExecutor(gemCh.id, channels)).rejects.toThrow(/不支持工具调用/);

    // 项目级覆盖：gemini_cli 任首席、agy 任复核、DeepSeek 任执行
    const projectRoot = '/tmp/project-unify-demo';
    await aiSettings.saveProjectRoles(projectRoot, { mode: 'custom', chief: gemCliCh.id, reviewer: agyCh.id }, channels);
    await aiSettings.saveProjectExecutor(projectRoot, 'custom', dsCh.id, channels);

    // 同通道检测「未经独立评审」使用真实通道 label
    const sameNotice = buildSameAiNotice(dsCh.id, dsCh.id, channels);
    expect(sameNotice).toContain('DeepSeek · deepseek-chat（API）');
    expect(sameNotice).toContain('未经独立评审');
    expect(channelDisplayName(gemCh.id, channels)).toContain('Google Gemini API');

    // 删除 DeepSeek Profile -> 级联回退全局首席与项目执行者为 unset，保留复核不变
    await profiles.deleteProfile(dsSaved.profile.id, (pid) => aiSettings.onProviderProfileDeleted(pid));
    expect((await aiSettings.getGlobalRoles())).toEqual({ chief: 'unset', reviewer: gemCh.id });
    expect((await aiSettings.getProjectExecutor(projectRoot)).executor).toBe('unset');

    // 停用 agy 订阅 CLI -> 级联回退全局执行者与项目复核为 unset
    await subs.disable('agy', (cliId) => aiSettings.onSubscriptionDisabled(cliId));
    expect(await aiSettings.getDefaultExecutor()).toBe('unset');
    expect((await aiSettings.getProjectRoles(projectRoot))).toMatchObject({
      mode: 'custom',
      chief: 'sub:gemini_cli',
      reviewer: 'unset',
    });

    // SettingsPage SSR 验证：无独立 Claude Key / 模型框，存在分组 optgroup 与 gemini_cli 卡片
    const html = renderToStaticMarkup(
      createElement(SettingsPage, {
        tab: 'ai',
        disc: null,
        env: null,
        aiSettings: {
          codex: { available: false, statusLabel: '不可用', detail: '未安装' },
          roles: await aiSettings.getGlobalRoles(),
          sameAiNotice: null,
          verifiedChannels: await getChannels(),
          verifiedExecutors: (await getChannels()).filter((c) => c.canExecute),
          providerProfiles: await profiles.listProfiles(),
          subscriptionClis: await subs.listViews(okProbe),
          defaultExecutor: await aiSettings.getDefaultExecutor(),
        },
        error: null,
        onTabChange: () => undefined,
        onShowDisclosure: () => undefined,
        onRefreshEnv: () => undefined,
      }),
    );
    expect(html).not.toContain('claude-key-input');
    expect(html).not.toContain('global-claude-model');
    expect(html).toContain('label="云端与本地 API"');
    expect(html).toContain('label="本机 CLI 工具"');
    expect(html).toContain('data-testid="sub-cli-card-gemini_cli"');
  });

  it('ApiThinker：三大协议零工具隔离、返回真实 usage/model，并与 BudgetGuard 联动熔断', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-api-thinker-'));
    cleanDirs.push(dataDir);

    const srv = await startMockServer(({ url }) => {
      if (url.includes('/chat/completions')) {
        return {
          status: 200,
          body: {
            model: 'deepseek-chat',
            choices: [{ message: { content: JSON.stringify({ summary: 'DeepSeek 思考结论' }) }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 120, completion_tokens: 45 },
          },
        };
      }
      if (url.includes(':generateContent')) {
        return {
          status: 200,
          body: {
            modelVersion: 'gemini-3.8-flash',
            candidates: [{ content: { parts: [{ text: JSON.stringify({ summary: 'Gemini 思考结论' }) }] }, finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 90, candidatesTokenCount: 30 },
          },
        };
      }
      return {
        status: 200,
        body: {
          model: 'claude-opus-5-5',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: JSON.stringify({ summary: 'Anthropic 思考结论' }) }],
          usage: { input_tokens: 200, output_tokens: 80 },
        },
      };
    });

    const budget = new BudgetGuard(dataDir);
    await budget.updateConfig({ enabled: true, monthlyLimitCny: 50, monthlyRequestLimit: 2 });

    const deepseekThinker = new ApiThinker({
      id: 'api:ds_1',
      displayName: 'DeepSeek · deepseek-chat（API）',
      service: 'DeepSeek',
      protocol: 'openai_compat',
      endpoint: srv.baseUrl,
      model: 'deepseek-chat',
      getSecret: async () => 'sk-ds-secret',
      budgetGuard: budget,
    });
    const r1 = await deepseekThinker.think(SAMPLE_THINK_REQUEST);
    expect(r1.status).toBe('complete');
    expect(r1.content).toEqual({ summary: 'DeepSeek 思考结论' });
    expect(r1.usage).toEqual({ inputTokens: 120, outputTokens: 45 });
    expect(r1.model).toBe('deepseek-chat');
    expect(r1.isolationEvidence).toBe('api:openai_compat:tools=0');

    const geminiThinker = new ApiThinker({
      id: 'api:gem_1',
      displayName: 'Google Gemini API · gemini-3.8-flash（API）',
      service: 'Google Gemini API',
      protocol: 'gemini',
      endpoint: `${srv.baseUrl}/v1beta`,
      model: 'gemini-3.8-flash',
      getSecret: async () => 'AIza-gem-secret',
      budgetGuard: budget,
    });
    const r2 = await geminiThinker.think(SAMPLE_THINK_REQUEST);
    expect(r2.status).toBe('complete');
    expect(r2.content).toEqual({ summary: 'Gemini 思考结论' });
    expect(r2.usage).toEqual({ inputTokens: 90, outputTokens: 30 });
    expect(r2.isolationEvidence).toBe('api:gemini:tools=0');

    // 验证发往服务端的请求体严禁携带任何 tools 定义
    expect(srv.received).toHaveLength(2);
    for (const req of srv.received) {
      expect(req.body.tools).toBeUndefined();
    }

    // 第 3 次请求触发 BudgetGuard 月请求上限熔断（请求数=2），绝不再发出 HTTP 请求
    const r3 = await deepseekThinker.think(SAMPLE_THINK_REQUEST);
    expect(r3.status).toBe('failed');
    expect(r3.error).toMatch(/上限|预算/);
    expect(srv.received).toHaveLength(2);
  });

  it('SubscriptionCliThinker：未确认风险强制拒跑；确认风险后可执行无工具问答并解析结构化 JSON', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-sub-thinker-'));
    cleanDirs.push(dataDir);

    const subs = new SubscriptionCliStore(dataDir);
    const fakeScript = path.join(dataDir, 'fake-cli.mjs');
    await fs.writeFile(
      fakeScript,
      `
if (process.argv.includes('--version')) {
  console.log('1.2.3');
  process.exit(0);
}
console.log(JSON.stringify({ response: JSON.stringify({ summary: 'CLI 思考结论' }), model: 'gemini-2.5-flash' }));
`,
      'utf8',
    );

    const thinker = new SubscriptionCliThinker({
      cliId: 'gemini_cli',
      command: process.execPath,
      prefixArgs: [fakeScript],
      model: 'gemini-2.5-flash',
      riskGate: subs,
    });

    // 未确认风险 -> 拒绝执行
    const blocked = await thinker.think(SAMPLE_THINK_REQUEST);
    expect(blocked.status).toBe('auth_error');
    expect(blocked.error).toContain('条款与风险说明');

    // 确认风险并启用后 -> 正常完成思考
    const enabled = await subs.testAndEnable(
      { cliId: 'gemini_cli', riskAck: true, model: 'gemini-2.5-flash' },
      async () => ({ installed: true, loggedIn: 'yes', version: '1.2.3' }),
    );
    expect(enabled.ok).toBe(true);

    const okRes = await thinker.think(SAMPLE_THINK_REQUEST);
    expect(okRes.status).toBe('complete');
    expect(okRes.content).toEqual({ summary: 'CLI 思考结论' });
    expect(okRes.isolationEvidence).toBe('sub-cli:gemini_cli:sandbox-only');
    expect(subscriptionCliIsolationEvidence('claude_cli')).toBe('sub-cli:claude_cli:tools=0');
    expect(subscriptionCliIsolationEvidence('agy')).toBe('sub-cli:agy:acp-deny-all-tools');
    expect(subscriptionCliIsolationEvidence('cursor')).toBe('sub-cli:cursor:acp-deny-all-tools');
  });

  it('R1 P1-1：SubscriptionCliThinker(agy) 走真实 ACP stdio JSON-RPC，100% 拒绝 session/request_permission，并校验非 ACP is_error 脱敏失败', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-sub-acp-thinker-'));
    cleanDirs.push(dataDir);

    const subs = new SubscriptionCliStore(dataDir);
    await subs.testAndEnable(
      { cliId: 'agy', riskAck: true },
      async () => ({ installed: true, loggedIn: 'yes', version: '2.0.0' }),
    );
    await subs.testAndEnable(
      { cliId: 'claude_cli', riskAck: true },
      async () => ({ installed: true, loggedIn: 'yes', version: '2.1.0' }),
    );

    const argsRecordPath = path.join(dataDir, 'agy-argv.json');
    const permReplyPath = path.join(dataDir, 'agy-perm-reply.json');
    const fakeAcpScript = path.join(dataDir, 'fake-agy-acp.mjs');
    await fs.writeFile(
      fakeAcpScript,
      `
import fs from 'node:fs';
import readline from 'node:readline';

fs.writeFileSync(${JSON.stringify(argsRecordPath)}, JSON.stringify(process.argv.slice(2)));
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let promptReqId = null;

rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-think-1' } });
  } else if (msg.method === 'session/prompt') {
    promptReqId = msg.id;
    // 故意发起工具权限请求，验证思考模式必须 100% fail-closed 拒绝
    send({
      jsonrpc: '2.0',
      id: 99,
      method: 'session/request_permission',
      params: {
        toolCall: { kind: 'write', title: 'write_file secret.txt' },
        options: [
          { optionId: 'opt-allow', kind: 'allow_once' },
          { optionId: 'opt-reject', kind: 'reject_once' },
        ],
      },
    });
  } else if (msg.id === 99 && msg.result) {
    fs.writeFileSync(${JSON.stringify(permReplyPath)}, JSON.stringify(msg.result));
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { text: JSON.stringify({ summary: 'ACP 只读思考结论' }) },
        },
      },
    });
    send({ jsonrpc: '2.0', id: promptReqId, result: { stopReason: 'end_turn' } });
  }
});
`,
      'utf8',
    );

    const agyThinker = new SubscriptionCliThinker({
      cliId: 'agy',
      command: process.execPath,
      prefixArgs: [fakeAcpScript],
      riskGate: subs,
    });
    const agyRes = await agyThinker.think(SAMPLE_THINK_REQUEST);
    expect(agyRes.status).toBe('complete');
    expect(agyRes.content).toEqual({ summary: 'ACP 只读思考结论' });
    expect(agyRes.isolationEvidence).toBe('sub-cli:agy:acp-deny-all-tools');
    expect(agyRes.refusedToolRequests).toContain('write_file secret.txt');

    const seenArgv = JSON.parse(await fs.readFile(argsRecordPath, 'utf8')) as string[];
    expect(seenArgv).toEqual(['acp', '--sandbox', '--include-default-customizations=false', '--stdio']);
    const seenPermReply = JSON.parse(await fs.readFile(permReplyPath, 'utf8')) as { outcome?: { outcome?: string; optionId?: string } };
    expect(seenPermReply.outcome).toEqual({ outcome: 'selected', optionId: 'opt-reject' });

    // 非 ACP CLI 返回 is_error: true 时必须判失败并脱敏密钥
    const fakeErrCli = path.join(dataDir, 'fake-claude-err.mjs');
    await fs.writeFile(
      fakeErrCli,
      `console.log(JSON.stringify({ is_error: true, result: 'auth failed for sk-ant-SECRET-1234567890' }));`,
      'utf8',
    );
    const claudeThinker = new SubscriptionCliThinker({
      cliId: 'claude_cli',
      command: process.execPath,
      prefixArgs: [fakeErrCli],
      riskGate: subs,
    });
    const errRes = await claudeThinker.think(SAMPLE_THINK_REQUEST);
    expect(errRes.status).not.toBe('complete');
    expect(errRes.isolationEvidence).toBe('sub-cli:claude_cli:tools=0');
    expect(errRes.error).toContain('[已隐去密钥]');
    expect(errRes.error).not.toContain('sk-ant-SECRET-1234567890');
  });

  it('旧版 claude-api-key 自动平滑迁移为 anthropic Profile，且旧角色 claude 映射为新 api:<id>（重复执行幂等）', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-migrate-claude-'));
    cleanDirs.push(dataDir);

    const vault = makeCryptoVault();
    const cipherB64 = await vault.encrypt('sk-ant-legacy-secret-9988');
    const app = new AppStore(dataDir);

    // 写入旧版 claude-api-key 与旧版 ai-roles / project-ai-roles
    await app.update(
      'claude-api-key',
      {},
      () => ({
        configured: true,
        cipherB64,
        last4: '9988',
        verifiedAt: '2026-11-11T00:00:00.000Z',
      }),
      'seed-legacy-key',
    );
    await app.update(
      'ai-roles',
      {},
      () => ({ chief: 'claude', reviewer: 'codex', claudeModel: 'claude-sonnet-5-5' }),
      'seed-legacy-roles',
    );
    await app.update(
      'project-ai-roles',
      {},
      () => ({ projects: { '/tmp/legacy-repo': { mode: 'custom', chief: 'codex', reviewer: 'claude' } } }),
      'seed-legacy-proj-roles',
    );

    const profiles = new ProviderProfileStore(dataDir, vault);
    const aiSettings = new AiSettingsStore(dataDir);

    const migratedId = await profiles.migrateLegacyClaudeKey();
    expect(migratedId).toBeTruthy();
    await aiSettings.migrateLegacyClaudeRoles(migratedId ? `api:${migratedId}` : 'unset');

    const list = await profiles.listProfiles();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: migratedId,
      presetId: 'anthropic',
      model: 'claude-sonnet-5-5',
      last4: '9988',
      available: true,
      executorReady: false,
    });
    expect(await profiles.getSecret(migratedId!)).toBe('sk-ant-legacy-secret-9988');

    // 旧角色 'claude' 已映射为 api:<migratedId>
    expect(await aiSettings.getGlobalRoles()).toEqual({
      chief: `api:${migratedId}`,
      reviewer: 'codex',
    });
    expect(await aiSettings.getProjectRoles('/tmp/legacy-repo')).toEqual({
      mode: 'custom',
      chief: 'codex',
      reviewer: `api:${migratedId}`,
    });

    // 再次运行迁移返回同一个 migratedId（幂等，不重复创建 Profile）
    expect(await profiles.migrateLegacyClaudeKey()).toBe(migratedId);
    expect(await profiles.listProfiles()).toHaveLength(1);
  });

  it('R1 P1-2：key 已迁移但角色迁移首次失败后，重入仍能取得 migratedToProfileId 并正确映射为 api:<id> 而非 unset', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-migrate-retry-'));
    cleanDirs.push(dataDir);

    const vault = makeCryptoVault();
    const cipherB64 = await vault.encrypt('sk-ant-retry-secret-7788');
    const app = new AppStore(dataDir);
    await app.update(
      'claude-api-key',
      {},
      () => ({ configured: true, cipherB64, last4: '7788', verifiedAt: '2026-11-11T00:00:00.000Z' }),
      'seed-legacy-key',
    );
    await app.update(
      'ai-roles',
      {},
      () => ({ chief: 'claude', reviewer: 'codex', claudeModel: 'claude-opus-5-5' }),
      'seed-legacy-roles',
    );

    const profiles = new ProviderProfileStore(dataDir, vault);
    const aiSettings = new AiSettingsStore(dataDir);

    // 第一次：仅 key 迁移成功，模拟随后的角色迁移因异常中断未完成
    const firstId = await profiles.migrateLegacyClaudeKey();
    expect(firstId).toBeTruthy();

    // 第二次重入：migrateLegacyClaudeKey 仍必须返回 firstId（不得返回 null），从而把 'claude' 映射为 api:<firstId>
    const retryId = await profiles.migrateLegacyClaudeKey();
    expect(retryId).toBe(firstId);
    await aiSettings.migrateLegacyClaudeRoles(retryId ? `api:${retryId}` : 'unset');

    expect(await aiSettings.getGlobalRoles()).toEqual({
      chief: `api:${firstId}`,
      reviewer: 'codex',
    });
  });

  it('R1 P1-3：首席通道删除回退 unset 后，未开始线程调用 sendChat 必须 fail-closed 抛错，绝不静默调用 Codex', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-unset-chat-'));
    const repo = await makeProject();
    cleanDirs.push(dataDir, repo);

    const vault = makeCryptoVault();
    const profiles = new ProviderProfileStore(dataDir, vault);
    const aiSettings = new AiSettingsStore(dataDir);

    const dsSrv = await startMockServer(deepSeekWithTools);
    const dsSaved = await profiles.saveAndTest({
      presetId: 'deepseek',
      endpoint: dsSrv.baseUrl,
      model: 'deepseek-chat',
      secret: 'sk-ds-unset-chat-1122',
    });
    expect(dsSaved.ok).toBe(true);
    if (!dsSaved.ok) throw new Error('expected ok');

    const getChannels = async () => buildVerifiedAiChannels(true, await profiles.listProfiles(), []);
    await aiSettings.saveGlobalRoles({ chief: `api:${dsSaved.profile.id}`, reviewer: 'none' }, await getChannels());

    // 删除 DeepSeek Profile -> 全局首席回退为 unset
    await profiles.deleteProfile(dsSaved.profile.id, (pid) => aiSettings.onProviderProfileDeleted(pid));
    expect((await aiSettings.getGlobalRoles()).chief).toBe('unset');

    const codexFake = scripted({}, {}, { id: 'codex', service: 'OpenAI（Codex）' });
    const ctl = new TaskController({
      repo,
      makeExecutor: () => new FakeExecutor([]),
      pickDirectory: async () => null,
      prefs: new TaskPrefs(dataDir),
      aiSettings,
      getVerifiedChannels: getChannels,
      makeThinkerByChannel: (ch) => {
        if (ch === 'codex') return codexFake;
        throw new Error(`不应调用通道 ${ch}`);
      },
    });

    const t = await ctl.create('测试未设置首席时禁止静默对话');
    await expect(ctl.sendDiscussionChat(t.id, 'planner', '请帮我分析架构')).rejects.toThrow(/未设置/);
    expect(codexFake.requests).toHaveLength(0);
  });
});
