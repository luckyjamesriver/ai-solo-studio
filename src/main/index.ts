import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, shell } from 'electron';
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setSupplementalPath } from '../core/env/host-env.js';
import { resolveHostTools, resolveTool } from '../core/env/path.js';
import { validateProjectPath } from '../core/env/project-path.js';
import { runHealthCheck, type HealthReport } from '../core/env/health.js';
import { buildNoviceEnvSummary, supportsVisionRecognition, type NoviceEnvSummary } from '../core/env/runtime-tiers.js';
import * as G from '../core/git/git.js';
import type { SandboxCommandRunner } from '../core/checks/scripts.js';
import type { DetectResult } from '../core/executor/types.js';
import { createStandaloneSandboxRunner, type StandaloneSandboxResult } from '../core/executor/sandbox/index.js';
import { CodexExecutor, VERIFIED_CODEX_VERSION } from '../core/executor/adapters/codex.js';
import { ApiAgentExecutor } from '../core/executor/adapters/api-agent.js';
import { ClaudeCodeExecutor } from '../core/executor/adapters/claude-code.js';
import { GeminiCliExecutor } from '../core/executor/adapters/gemini-cli.js';
import { AcpExecutor } from '../core/executor/adapters/acp.js';
import {
  findSubscriptionCliSpec,
  isSubscriptionCliId,
  type SubscriptionCliId,
} from '../core/executor/cli/subscriptions.js';
import { API_PROVIDER_CATALOG, findProviderPreset, normalizeApiEndpoint } from '../core/executor/api/catalog.js';
import { callProviderModel, fetchProviderModels, redactApiSecrets } from '../core/executor/api/client.js';
import { ApiThinker } from '../core/thinking/api-thinker.js';
import { SubscriptionCliThinker } from '../core/thinking/subscription-cli-thinker.js';
import { ClaudeCliThinker, DEV_PERSONAL_ENV } from '../core/thinking/claude-cli.js';
import { CodexThinker } from '../core/thinking/codex.js';
import { RecentProjects } from '../core/app/recent.js';
import { ProjectSessionStore, type ProjectSessionPatch } from '../core/app/project-sessions.js';
import { inspectBlankProjectDirectory } from '../core/persistence/project-init.js';
import { BudgetGuard } from '../core/app/budget-guard.js';
import { EntryModeStore } from '../core/novice/entry-mode.js';
import { GlobalInspirationStore } from '../core/novice/inspiration-store.js';
import { measureContrastRatio } from '../core/novice/inspiration-engine.js';
import {
  InspirationCategorySchema,
  type InspirationCategory,
  type ToolAuditFinding,
} from '../core/novice/inspiration-schema.js';
import { listNoviceTemplates } from '../core/novice/template-catalog.js';
import {
  DemoPreviewServer,
  globalDemoPreviewRegistry,
  stopAllDemoPreviewServers,
} from '../core/novice/demo-preview-server.js';
import { CloudflarePagesConfigStore } from '../core/novice/cloudflare-pages.js';
import { DisclosureStore, buildDisclosure } from '../core/app/disclosure.js';
import { AppStore } from '../core/app/app-store.js';
import type { SecretVault } from '../core/app/secret-vault.js';
import {
  ProviderProfileStore,
  PROVIDER_PROFILE_ID_RE,
  type SaveProviderProfileInput,
} from '../core/app/provider-profiles.js';
import { SubscriptionCliStore } from '../core/app/subscription-clis.js';
import {
  AiSettingsStore,
  buildSameAiNotice,
  buildVerifiedAiChannels,
  resolveAuthorizedVisionChannel,
  type AiChannelId,
  type GlobalAiSettingsView,
} from '../core/app/ai-settings.js';
import { TaskController } from '../core/app/task-controller.js';
import { TaskPrefs } from '../core/app/prefs.js';
import { OpenProjectManager, type WorkbenchEntry } from '../core/app/open-projects.js';
import { localApfsProbe, RecordStore, VolumeNotSupportedError, WriterLockedError, type OpenOptions } from '../core/persistence/index.js';
import {
  createMainWindowState,
  createWillQuitHandler,
  showOpenDialogSafely,
  showSaveDialogSafely,
} from './lifecycle.js';

/**
 * 持久化服务的打开选项（ADR 0005）：数据目录必须在本地 APFS；取不到数据目录租约时最多等 12 秒
 * （上一次异常退出留下的租约要过一阵才会被判定为过期）。主进程里的持久化服务是项目数据与应用数据的唯一写入者。
 */
const STORE_OPTS: OpenOptions = { volumeProbe: localApfsProbe, lockWaitMs: 12_000 };

const here = path.dirname(fileURLToPath(import.meta.url));
const windowState = createMainWindowState<BrowserWindow>();
const openRequestContext = new AsyncLocalStorage<{ ownerWin: BrowserWindow; reqEpoch: number }>();
/** 已打开项目表：键为项目 id（沿用 recent.ts 的 id），值为该项目的 TaskController 与 RecordStore。 */
const openProjects = new OpenProjectManager<RecordStore>();
let latestHealth: (HealthReport & { firstRun?: boolean }) | null = null;
let healthUpdatedAt = new Date().toISOString();
let onboardingInSession: boolean | null = null;

function showOpenDialogForMain(options: Electron.OpenDialogOptions, explicitParent?: BrowserWindow) {
  return showOpenDialogSafely(
    () => (explicitParent ? (windowState.isActiveWindow(explicitParent) ? explicitParent : null) : windowState.getActiveWindow()),
    (parent, opts) => dialog.showOpenDialog(parent, opts),
    options,
  );
}

function showSaveDialogForMain(options: Electron.SaveDialogOptions, explicitParent?: BrowserWindow) {
  return showSaveDialogSafely(
    () => (explicitParent ? (windowState.isActiveWindow(explicitParent) ? explicitParent : null) : windowState.getActiveWindow()),
    (parent, opts) => dialog.showSaveDialog(parent, opts),
    options,
  );
}

const dataDir = () => app.getPath('userData');
const recent = () => new RecentProjects(dataDir(), {}, STORE_OPTS);
const projectSessions = () => new ProjectSessionStore(dataDir(), STORE_OPTS);
const disclosureStore = () => new DisclosureStore(dataDir(), STORE_OPTS);
const safeStorageVault: SecretVault = {
  async isAvailable() {
    const ok = await safeStorage.isAsyncEncryptionAvailable();
    if (!ok) {
      return {
        ok: false,
        reason: '当前系统的安全加密存储（safeStorage）不可用，拒绝以明文存储或解密 API Key。',
      };
    }
    if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') {
      return {
        ok: false,
        reason: '当前 Linux 桌面环境未配置系统密钥环（当前后端为明文 basic_text），拒绝以明文保存 API Key。',
      };
    }
    return { ok: true };
  },
  async encrypt(plaintext) {
    const buf = await safeStorage.encryptStringAsync(plaintext);
    return buf.toString('base64');
  },
  async decrypt(cipherB64) {
    const res = await safeStorage.decryptStringAsync(Buffer.from(cipherB64, 'base64'));
    return res.result;
  },
};
const providerProfileStore = () =>
  new ProviderProfileStore(dataDir(), safeStorageVault, STORE_OPTS, getBudgetGuard());
const subscriptionCliStore = () => new SubscriptionCliStore(dataDir(), STORE_OPTS);
const aiSettingsStore = () => new AiSettingsStore(dataDir(), STORE_OPTS);
let legacyClaudeMigrationPromise: Promise<void> | null = null;
async function ensureLegacyClaudeMigrated(): Promise<void> {
  if (!legacyClaudeMigrationPromise) {
    legacyClaudeMigrationPromise = (async () => {
      const migratedId = await providerProfileStore().migrateLegacyClaudeKey();
      await aiSettingsStore().migrateLegacyClaudeRoles(migratedId ? `api:${migratedId}` : 'unset');
    })().catch((err) => {
      legacyClaudeMigrationPromise = null;
      throw err;
    });
  }
  return legacyClaudeMigrationPromise;
}
let budgetGuardSingleton: BudgetGuard | null = null;
function getBudgetGuard(): BudgetGuard {
  if (!budgetGuardSingleton) {
    budgetGuardSingleton = new BudgetGuard(dataDir(), STORE_OPTS);
  }
  return budgetGuardSingleton;
}
const entryModeStore = () => new EntryModeStore(dataDir(), STORE_OPTS);
let cloudflareConfigSingleton: CloudflarePagesConfigStore | null = null;
function getCloudflarePagesConfigStore(): CloudflarePagesConfigStore {
  if (!cloudflareConfigSingleton) {
    cloudflareConfigSingleton = new CloudflarePagesConfigStore(dataDir(), safeStorageVault, STORE_OPTS);
  }
  return cloudflareConfigSingleton;
}
let globalInspirationSingleton: GlobalInspirationStore | null = null;
function getGlobalInspirationStore(): GlobalInspirationStore {
  if (!globalInspirationSingleton) {
    globalInspirationSingleton = new GlobalInspirationStore({
      dataDir: dataDir(),
      storeOptions: STORE_OPTS,
      isDisclosureAccepted: async () => (await disclosureStore().get()) !== null,
      pickReferenceImage: async () => {
        const r = await showOpenDialogForMain({
          properties: ['openFile'],
          title: '选择要存入「我的灵感库」的参考截图',
          filters: [{ name: '参考截图（PNG / JPG / WebP / GIF）', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
        });
        return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
      },
      readApprovedClipboardLink: async () => {
        const clipText = String(await Promise.resolve(clipboard.readText())).trim();
        if (!/^https:\/\/[^\s]+$/i.test(clipText)) {
          throw new Error(
            '系统剪贴板当前没有单个以 https:// 开头的公开网址。请先复制公开网页地址，或直接在下方粘贴文章正文。',
          );
        }
        let parsed: URL;
        try {
          parsed = new URL(clipText);
        } catch {
          throw new Error('系统剪贴板中的网址格式无效。');
        }
        const confirmRes = await dialog.showMessageBox({
          type: 'question',
          buttons: ['取消', '确认读取该公开网页'],
          defaultId: 1,
          cancelId: 0,
          title: '确认读取公开灵感网页',
          message: `是否由主进程尝试公开只读访问以下网址？\n\n域名：${parsed.hostname}\n地址：${parsed.href.slice(0, 180)}`,
          detail: '系统绝不会携带你的浏览器 Cookie 或登录态；若该网页受限或需登录，将自动保存为待补正文线索。',
        });
        return confirmRes.response === 1 ? parsed.href : null;
      },
    });
  }
  return globalInspirationSingleton;
}
function resolveBundledBinDir(): string | undefined {
  if (app.isPackaged) {
    return typeof process.resourcesPath === 'string' && process.resourcesPath
      ? path.join(process.resourcesPath, 'bin')
      : undefined;
  }
  const fromEnv = process.env.STUDIO_BUNDLED_BIN_DIR?.trim();
  return fromEnv || undefined;
}
const TOOLS = ['git', 'node', 'npm', 'codex'] as const;

const SUB_PROBE_TTL_MS = 5 * 60_000;
const subProbeCache = new Map<SubscriptionCliId, { resolvedPath: string; at: number; detect: DetectResult }>();
let standaloneSandboxCache: Promise<StandaloneSandboxResult> | null = null;

function getStandaloneSandbox(): Promise<StandaloneSandboxResult> {
  if (!standaloneSandboxCache) standaloneSandboxCache = createStandaloneSandboxRunner();
  return standaloneSandboxCache;
}

async function resolveNonCodexSandboxRunner(
  codexPath: string,
  hasCodexTool: boolean,
): Promise<SandboxCommandRunner | undefined> {
  const standalone = await getStandaloneSandbox();
  if (standalone.runner) return standalone.runner;
  if (hasCodexTool) {
    const codexAvail = await detectCodexAvailability(codexPath);
    if (codexAvail.available) return new CodexExecutor({ command: codexPath }).sandboxRunner;
  }
  return undefined;
}

async function probeSubscriptionCli(
  cliId: SubscriptionCliId,
  opts: { model?: string; refresh?: boolean; onlyIfEnabled?: boolean } = {},
): Promise<DetectResult> {
  const spec = findSubscriptionCliSpec(cliId);
  if (!spec) return { installed: false, loggedIn: 'unknown', note: '未知工具' };
  const store = subscriptionCliStore();
  if (opts.onlyIfEnabled) {
    const rec = await store.getRiskRecord(cliId);
    if (!rec?.enabled || rec.acknowledgedRiskVersion !== spec.riskVersion || !rec.riskAcknowledgedAt) {
      return { installed: false, loggedIn: 'unknown', note: '尚未启用' };
    }
  }
  const foundTool = await resolveTool(spec.binaryName, {});
  if (!foundTool) {
    subProbeCache.delete(cliId);
    return {
      installed: false,
      loggedIn: 'no',
      note: `未在本机找到 ${spec.binaryName} 命令，请先安装并登录官方 CLI`,
    };
  }
  const cached = !opts.refresh ? subProbeCache.get(cliId) : undefined;
  if (cached && cached.resolvedPath === foundTool.path && Date.now() - cached.at < SUB_PROBE_TTL_MS) {
    return cached.detect;
  }
  const exec =
    cliId === 'claude_cli'
      ? new ClaudeCodeExecutor({ command: foundTool.path, model: opts.model, riskGate: store })
      : cliId === 'gemini_cli'
        ? new GeminiCliExecutor({ command: foundTool.path, model: opts.model, riskGate: store })
        : new AcpExecutor({ cliId, command: foundTool.path, model: opts.model, riskGate: store });
  const detect = await exec.detect();
  subProbeCache.set(cliId, { resolvedPath: foundTool.path, at: Date.now(), detect });
  return detect;
}

async function detectCodexAvailability(
  explicitCommand?: string,
  opts: { strict?: boolean } = {},
): Promise<{ available: boolean; note?: string }> {
  try {
    const command = explicitCommand ?? (await resolveTool('codex', {}))?.path ?? 'codex';
    return await new CodexThinker({ command }).detect();
  } catch (e) {
    if (opts.strict) throw e;
    return { available: false, note: e instanceof Error ? e.message : String(e) };
  }
}

async function getVerifiedChannelsForMain(
  explicitCodexCmd?: string,
  onlyIfEnabled = false,
  opts: { strictProbes?: boolean } = {},
) {
  await ensureLegacyClaudeMigrated();
  const strict = opts.strictProbes === true;
  let hasProbeError = false;
  let probeError: unknown;
  const [codex, profiles, subscriptions] = await Promise.all([
    detectCodexAvailability(explicitCodexCmd, { strict }),
    providerProfileStore().listProfiles(),
    subscriptionCliStore().listViews(async (cliId) => {
      try {
        return await probeSubscriptionCli(cliId, { onlyIfEnabled });
      } catch (err) {
        if (strict && !hasProbeError) {
          hasProbeError = true;
          probeError = err;
        }
        throw err;
      }
    }),
  ]);
  if (strict && hasProbeError) {
    throw probeError;
  }
  const channels = buildVerifiedAiChannels(codex.available, profiles, subscriptions);
  return {
    codex,
    profiles,
    subscriptions,
    channels,
    verified: channels.filter((c) => c.canExecute),
  };
}

async function getGlobalAiView(): Promise<GlobalAiSettingsView> {
  const [{ codex, profiles, subscriptions, channels, verified }, roles, defaultExecutor, standalone] = await Promise.all([
    getVerifiedChannelsForMain(),
    aiSettingsStore().getGlobalRoles(),
    aiSettingsStore().getDefaultExecutor(),
    getStandaloneSandbox(),
  ]);
  let executorProblem: string | null = null;
  if (defaultExecutor === 'unset') {
    executorProblem = '默认执行者已回退为「未设置」（原配置已删除或已停用），请重新选择已测通的执行者。';
  } else if (defaultExecutor !== 'codex' && !verified.some((v) => v.id === defaultExecutor)) {
    executorProblem = '当前默认执行者不可用或尚未通过连接测试，请重新测试连接或更换默认执行者。';
  }
  return {
    codex: {
      available: codex.available,
      statusLabel: codex.available ? '可用' : '不可用',
      detail: codex.note ?? (codex.available ? '本机 Codex CLI 就绪' : '尚未安装或尚未登录 Codex'),
    },
    roles,
    sameAiNotice: buildSameAiNotice(roles.chief, roles.reviewer, channels),
    executorPresets: API_PROVIDER_CATALOG,
    providerProfiles: profiles,
    subscriptionClis: subscriptions,
    verifiedChannels: channels,
    verifiedExecutors: verified,
    defaultExecutor,
    executorProblem,
    standaloneSandbox: standalone.status,
  };
}

async function buildThinkerForChannel(channelId: AiChannelId, codexPath: string) {
  if (channelId === 'unset') {
    throw new Error('当前角色未设置（原 AI 通道可能已删除或停用），请先在「设置 → AI 与角色」重新指定。');
  }
  if (channelId === 'codex') {
    return new CodexThinker({ command: codexPath });
  }
  if (channelId.startsWith('api:')) {
    const profileId = channelId.slice(4);
    const profile = await providerProfileStore().getProfile(profileId);
    if (!profile || !profile.available) {
      throw new Error('所选 API 思考者通道不可用或已被删除，请前往「设置 → AI 与角色」重新配置。');
    }
    return new ApiThinker({
      id: channelId,
      displayName: `${profile.label}（API）`,
      service: `${profile.presetName}（${profile.endpointOrigin}）`,
      protocol: profile.protocol,
      endpoint: profile.endpoint,
      model: profile.model,
      requiresKey: profile.requiresKey,
      getSecret: () => providerProfileStore().getSecret(profileId),
      budgetGuard: getBudgetGuard(),
    });
  }
  if (channelId.startsWith('sub:')) {
    const cliIdRaw = channelId.slice(4);
    if (!isSubscriptionCliId(cliIdRaw)) {
      throw new Error(`未知的本机订阅 CLI 标识：${channelId}`);
    }
    const store = subscriptionCliStore();
    const rec = await store.getRiskRecord(cliIdRaw);
    const spec = findSubscriptionCliSpec(cliIdRaw)!;
    const foundTool = await resolveTool(spec.binaryName, {});
    const command = foundTool?.path ?? spec.binaryName;
    const model = typeof rec?.model === 'string' && rec.model.trim() ? rec.model.trim() : undefined;
    return new SubscriptionCliThinker({
      cliId: cliIdRaw,
      command,
      ...(model ? { model } : {}),
      riskGate: store,
    });
  }
  throw new Error(`未知的 AI 思考者通道标识：${channelId}`);
}

openProjects.setHealthProbe(async (): Promise<WorkbenchEntry[]> => {
  if (!latestHealth) return [];
  const failed = latestHealth.items.filter((i) => i.overall === 'fail');
  if (failed.length === 0) return [];
  return [
    {
      id: 'env:health',
      kind: 'health',
      projectId: null,
      projectName: latestHealth.project?.name ?? '本机环境',
      taskName: `环境检查发现问题（${failed.map((f) => f.label).join('、')}）`,
      state: 'health_issue',
      statusLabel: '需要处理',
      isAbnormal: true,
      impact: '检测到本机运行环境未就绪，可能影响工具运行或项目兼容性，建议前往环境体检查看原因',
      nextAction: { kind: 'open_settings_health', label: '查看环境体检' },
      updatedAt: healthUpdatedAt,
    },
  ];
});

function createWindow() {
  const created = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    webPreferences: {
      preload: path.join(here, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
    },
  });
  windowState.setWindow(created);
  created.on('closed', () => {
    windowState.onWindowClosed(created);
  });
  created.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  created.webContents.on('will-navigate', (e) => e.preventDefault());
  const devUrl = process.env.STUDIO_DEV_URL;
  if (devUrl && !app.isPackaged) void created.loadURL(devUrl);
  else void created.loadFile(path.join(here, '../../dist-renderer/index.html'));
}

function requireProject(): string {
  const activeId = openProjects.activeId;
  if (!activeId) throw new Error('还没有打开项目。');
  return openProjects.require(activeId).path;
}

function controllerFor(projectId: unknown): TaskController {
  return openProjects.require(projectId).controller;
}

interface BrowserViewportProbeSample {
  selector: string;
  classification: 'evaluable' | 'readability_issue' | 'needs_manual_review';
  issueKind?:
    | 'transparent_business_text'
    | 'unparsed_fg_color'
    | 'unparsed_bg_color'
    | 'svg_text_fill'
    | 'complex_compositing'
    | 'collapsed_or_offscreen_box';
  rawColor?: string;
  fgHex: string | null;
  bgHex: string | null;
  isLargeText: boolean;
  cumulativeOpacity: number;
  fgAlpha: number;
  hasTranslucentFg: boolean;
  hasTranslucentBg: boolean;
  hasComplexBg: boolean;
  hasComplexCompositing: boolean;
}

interface BrowserViewportProbeResult {
  innerWidth: number;
  clientWidth: number;
  scrollWidth: number;
  overflowCulprit: { selector: string; width: number; right: number } | null;
  headingMissingOrClipped: boolean;
  excludedTextCarrierCount: number;
  totalTextCandidateCount: number;
  uninspectedCandidateCount: number;
  contrastSamples: BrowserViewportProbeSample[];
}

async function inspectSiteInRealBrowser(projectRoot: string): Promise<ToolAuditFinding[]> {
  let ephemeralServer: DemoPreviewServer | null = null;
  let win: BrowserWindow | null = null;
  let dbgAttached = false;
  try {
    let previewOrigin = globalDemoPreviewRegistry.getInfo(projectRoot).previewOrigin;
    if (!previewOrigin) {
      ephemeralServer = new DemoPreviewServer(projectRoot);
      const started = await ephemeralServer.start();
      previewOrigin = started.previewOrigin;
    }
    if (!previewOrigin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(previewOrigin)) {
      throw new Error('无法启动受控本机回环预览以执行真实浏览器排版核验。');
    }
    const allowedOriginUrl = new URL(previewOrigin);

    win = new BrowserWindow({
      show: false,
      frame: false,
      width: 1440,
      height: 900,
      useContentSize: true,
      paintWhenInitiallyHidden: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: false,
      },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (ev, targetUrl) => {
      try {
        if (new URL(targetUrl).origin !== allowedOriginUrl.origin) {
          ev.preventDefault();
        }
      } catch {
        ev.preventDefault();
      }
    });

    try {
      win.webContents.debugger.attach('1.3');
      dbgAttached = true;
    } catch {
      dbgAttached = false;
    }
    await win.loadURL(`${allowedOriginUrl.origin}/index.html`);

    const findings: ToolAuditFinding[] = [];
    const seenContrastKeys = new Set<string>();
    const viewports = [320, 390, 768, 1440] as const;
    let allViewportsPositivelyPassed = true;

    for (const vp of viewports) {
      if (dbgAttached) {
        await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
          width: vp,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
      } else {
        win.setContentSize(vp, 900);
      }

      const probe = (await win.webContents.executeJavaScript(`
        (async () => {
          await new Promise((r) => setTimeout(r, 32));
          // R7-01：严格区分「已解析颜色（含 transparent、rgb/rgba、百分比 alpha、hex）」与「无法可靠解析的现代颜色（oklch/lab/lch/color 等）」，严禁将未知颜色静默默认为透明色！
          function parseColorChannel(token) {
            const s = String(token || '').trim();
            if (!s) return NaN;
            if (s.endsWith('%')) {
              const pct = Number(s.slice(0, -1));
              return Number.isFinite(pct) ? (pct / 100) * 255 : NaN;
            }
            return Number(s);
          }
          function parseAlphaChannel(token) {
            if (token === undefined || token === null || token === '') return 1;
            const s = String(token).trim();
            if (s.endsWith('%')) {
              const pct = Number(s.slice(0, -1));
              return Number.isFinite(pct) ? Math.max(0, Math.min(1, pct / 100)) : NaN;
            }
            const num = Number(s);
            return Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : NaN;
          }
          function parseCssColor(str, emptyIsTransparent) {
            if (str === undefined || str === null || String(str).trim() === '') {
              if (emptyIsTransparent) return { parsed: true, rgba: [0, 0, 0, 0], raw: '' };
              return { parsed: false, rgba: null, raw: '' };
            }
            const raw = String(str).trim();
            const lower = raw.toLowerCase();
            if (lower === 'transparent') {
              return { parsed: true, rgba: [0, 0, 0, 0], raw };
            }
            const m = raw.match(
              /^rgba?\\(\\s*([\\d.]+%?)[,\\s]+([\\d.]+%?)[,\\s]+([\\d.]+%?)(?:\\s*[,/]\\s*([\\d.]+%?))?\\s*\\)$/i,
            );
            if (m) {
              const r = parseColorChannel(m[1]);
              const g = parseColorChannel(m[2]);
              const b = parseColorChannel(m[3]);
              const a = parseAlphaChannel(m[4]);
              if ([r, g, b, a].every(Number.isFinite)) {
                return {
                  parsed: true,
                  rgba: [
                    Math.max(0, Math.min(255, r)),
                    Math.max(0, Math.min(255, g)),
                    Math.max(0, Math.min(255, b)),
                    a,
                  ],
                  raw,
                };
              }
              return { parsed: false, rgba: null, raw };
            }
            const hm = raw.match(/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
            if (hm) {
              const h = hm[1];
              if (h.length === 3 || h.length === 4) {
                const r = parseInt(h[0] + h[0], 16);
                const g = parseInt(h[1] + h[1], 16);
                const b = parseInt(h[2] + h[2], 16);
                const a = h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1;
                return { parsed: true, rgba: [r, g, b, a], raw };
              }
              const r = parseInt(h.slice(0, 2), 16);
              const g = parseInt(h.slice(2, 4), 16);
              const b = parseInt(h.slice(4, 6), 16);
              const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
              return { parsed: true, rgba: [r, g, b, a], raw };
            }
            return { parsed: false, rgba: null, raw };
          }
          function blend(topRgba, baseRgb) {
            const a = topRgba[3];
            if (a <= 0) return baseRgb;
            if (a >= 1) return [topRgba[0], topRgba[1], topRgba[2]];
            return [
              topRgba[0] * a + baseRgb[0] * (1 - a),
              topRgba[1] * a + baseRgb[1] * (1 - a),
              topRgba[2] * a + baseRgb[2] * (1 - a),
            ];
          }
          function toHex(rgb) {
            return (
              '#' +
              rgb
                .map((n) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0'))
                .join('')
                .toUpperCase()
            );
          }
          function describeEl(el) {
            if (!el || !el.tagName) return 'body';
            const tag = String(el.tagName).toLowerCase();
            if (el.id) return tag + '#' + String(el.id).slice(0, 48);
            const cls = typeof el.className === 'string' && el.className.trim()
              ? '.' + el.className.trim().split(/\\s+/)[0].slice(0, 48)
              : '';
            return tag + cls;
          }
          const NON_RENDERED_TAGS = new Set([
            'SCRIPT',
            'STYLE',
            'NOSCRIPT',
            'TEMPLATE',
            'HEAD',
            'TITLE',
            'META',
            'LINK',
            'OPTION',
            'OPTGROUP',
          ]);
          const NATIVE_DISABLEABLE_TAGS = new Set([
            'BUTTON',
            'INPUT',
            'SELECT',
            'TEXTAREA',
            'OPTION',
            'OPTGROUP',
          ]);
          const INTERACTIVE_ARIA_ROLES = new Set([
            'button',
            'menuitem',
            'menuitemcheckbox',
            'menuitemradio',
            'tab',
            'option',
            'switch',
            'checkbox',
            'radio',
            'combobox',
            'listbox',
            'slider',
            'spinbutton',
            'textbox',
            'link',
          ]);
          function isNonRenderedNode(el) {
            let cur = el;
            while (cur && cur.nodeType === 1) {
              const tag = String(cur.tagName || '').toUpperCase();
              if (NON_RENDERED_TAGS.has(tag)) return true;
              cur = cur.parentElement;
            }
            return false;
          }
          function isInsideClosedDetails(el) {
            let cur = el;
            while (cur && cur.nodeType === 1) {
              const parent = cur.parentElement;
              if (
                parent &&
                String(parent.tagName || '').toUpperCase() === 'DETAILS' &&
                !(typeof parent.hasAttribute === 'function' ? parent.hasAttribute('open') : Boolean(parent.open))
              ) {
                if (String(cur.tagName || '').toUpperCase() !== 'SUMMARY') {
                  return true;
                }
              }
              cur = parent;
            }
            return false;
          }
          function isDisabledByAncestorFieldset(controlEl) {
            let cur = controlEl ? controlEl.parentElement : null;
            let prev = controlEl;
            while (cur && cur.nodeType === 1) {
              if (
                String(cur.tagName || '').toUpperCase() === 'FIELDSET' &&
                ((typeof cur.hasAttribute === 'function' && cur.hasAttribute('disabled')) || cur.disabled === true)
              ) {
                // 按 HTML 规范：首个直接子 <legend> 内的表单控件不受 fieldset[disabled] 禁用影响
                let firstLegend = null;
                if (cur.children && cur.children.length > 0) {
                  for (const ch of Array.from(cur.children)) {
                    if (ch && String(ch.tagName || '').toUpperCase() === 'LEGEND') {
                      firstLegend = ch;
                      break;
                    }
                  }
                }
                if (firstLegend && (prev === firstLegend || isDescendantOf(controlEl, firstLegend))) {
                  return false;
                }
                return true;
              }
              prev = cur;
              cur = cur.parentElement;
            }
            return false;
          }
          // R7-01：仅合法可禁用交互控件可归入「1. 合法排除」，绝不允许普通容器 <div disabled> / <section aria-disabled="true"> / <fieldset disabled><p> 使正文退出检查！
          function isInsideRealDisabledControl(el) {
            let cur = el;
            while (cur && cur.nodeType === 1) {
              const tag = String(cur.tagName || '').toUpperCase();
              const ariaDisabled =
                typeof cur.getAttribute === 'function' && cur.getAttribute('aria-disabled') === 'true';
              if (NATIVE_DISABLEABLE_TAGS.has(tag)) {
                const nativeDisabled =
                  (typeof cur.matches === 'function' && cur.matches(':disabled')) ||
                  (typeof cur.hasAttribute === 'function' && cur.hasAttribute('disabled')) ||
                  cur.disabled === true ||
                  isDisabledByAncestorFieldset(cur);
                if (nativeDisabled || ariaDisabled) {
                  return true;
                }
              } else if (ariaDisabled) {
                const role =
                  typeof cur.getAttribute === 'function'
                    ? String(cur.getAttribute('role') || '').trim().toLowerCase()
                    : '';
                const isAnchorLink =
                  tag === 'A' &&
                  typeof cur.hasAttribute === 'function' &&
                  cur.hasAttribute('href');
                if (isAnchorLink || INTERACTIVE_ARIA_ROLES.has(role)) {
                  return true;
                }
              }
              cur = cur.parentElement;
            }
            return false;
          }
          function isDescendantOf(node, ancestor) {
            let cur = node ? node.parentElement : null;
            while (cur) {
              if (cur === ancestor) return true;
              cur = cur.parentElement;
            }
            return false;
          }
          function getRenderChainInfo(el) {
            let cur = el;
            let hidden = false;
            let resolvedVisibility = '';
            let cumulativeOpacity = 1;
            let hasComplexBg = false;
            let hasTranslucentBg = false;
            let hasUnparsedBg = false;
            let unparsedBgRaw = '';
            let hasComplexCompositing = false;
            while (cur && cur.nodeType === 1) {
              const st = window.getComputedStyle(cur);
              const hiddenAttr =
                typeof cur.hasAttribute === 'function' &&
                cur.hasAttribute('hidden') &&
                String(cur.getAttribute('hidden') || '').toLowerCase() !== 'until-found';
              // R8-01：严格区分「整树不可恢复的隐藏（display:none / [hidden] / content-visibility:hidden）」与「允许子元素 visibility:visible 恢复的继承属性 visibility」
              if (
                hiddenAttr ||
                st.display === 'none' ||
                st.contentVisibility === 'hidden'
              ) {
                hidden = true;
              }
              const nodeVis = String(st.visibility || '').trim().toLowerCase();
              if (!resolvedVisibility && nodeVis) {
                resolvedVisibility = nodeVis;
              }
              const rawOp = st.opacity === '' || st.opacity === undefined ? 1 : Number(st.opacity);
              const op = Number.isFinite(rawOp) ? Math.max(0, Math.min(1, rawOp)) : 1;
              cumulativeOpacity *= op;
              // 仅当当前节点自身参与绘制（非 visibility:hidden/collapse）时，其背景色/背景图才真正绘制到屏幕上
              const nodeBoxPainted = nodeVis !== 'hidden' && nodeVis !== 'collapse';
              if (nodeBoxPainted) {
                if (st.backgroundImage && st.backgroundImage !== 'none') {
                  hasComplexBg = true;
                }
                const bgParsed = parseCssColor(st.backgroundColor, true);
                if (!bgParsed.parsed) {
                  hasUnparsedBg = true;
                  if (!unparsedBgRaw) unparsedBgRaw = bgParsed.raw;
                } else if (bgParsed.rgba[3] > 0.001 && bgParsed.rgba[3] < 0.999) {
                  hasTranslucentBg = true;
                }
              }
              if (st.mixBlendMode && st.mixBlendMode !== 'normal') {
                hasComplexCompositing = true;
              }
              if (st.filter && st.filter !== 'none') {
                hasComplexCompositing = true;
              }
              if (st.backgroundClip === 'text' || st.webkitBackgroundClip === 'text') {
                hasComplexCompositing = true;
              }
              cur = cur.parentElement;
            }
            if (resolvedVisibility === 'hidden' || resolvedVisibility === 'collapse') {
              hidden = true;
            }
            return {
              hidden,
              cumulativeOpacity,
              hasComplexBg,
              hasTranslucentBg,
              hasUnparsedBg,
              unparsedBgRaw,
              hasComplexCompositing,
            };
          }
          function isBoxVisibleForOverflow(el) {
            const info = getRenderChainInfo(el);
            return !info.hidden && info.cumulativeOpacity > 0.001;
          }
          function effectiveBgInfo(el) {
            const chain = [];
            let cur = el;
            while (cur && cur.nodeType === 1) {
              chain.unshift(cur);
              cur = cur.parentElement;
            }
            let rgb = [255, 255, 255];
            let ancestorOpacity = 1;
            let hasUnparsedBg = false;
            let unparsedBgRaw = '';
            for (const node of chain) {
              const st = window.getComputedStyle(node);
              const rawOp = st.opacity === '' || st.opacity === undefined ? 1 : Number(st.opacity);
              const op = Number.isFinite(rawOp) ? Math.max(0, Math.min(1, rawOp)) : 1;
              ancestorOpacity *= op;
              // R8-01：visibility:hidden/collapse 的祖先盒不绘制自身背景，跳过其背景色避免误用未绘制深底掩盖白底白字
              const nodeVis = String(st.visibility || '').trim().toLowerCase();
              if (nodeVis === 'hidden' || nodeVis === 'collapse') {
                continue;
              }
              const bgParsed = parseCssColor(st.backgroundColor, true);
              if (!bgParsed.parsed) {
                hasUnparsedBg = true;
                if (!unparsedBgRaw) unparsedBgRaw = bgParsed.raw;
              } else if (bgParsed.rgba[3] > 0) {
                rgb = blend(
                  [bgParsed.rgba[0], bgParsed.rgba[1], bgParsed.rgba[2], bgParsed.rgba[3] * ancestorOpacity],
                  rgb,
                );
              }
            }
            return { rgb, hasUnparsedBg, unparsedBgRaw };
          }

          const innerWidth = window.innerWidth;
          const docEl = document.documentElement;
          const clientWidth = docEl ? docEl.clientWidth : innerWidth;
          const scrollWidth = Math.max(
            docEl ? docEl.scrollWidth : 0,
            document.body ? document.body.scrollWidth : 0,
          );

          const baseMatches = Array.from(
            document.querySelectorAll(
              'body, h1, h2, h3, h4, h5, h6, p, li, a, button, span, strong, em, small, label, td, th, figcaption, blockquote, .price-badge, .primary-btn',
            ),
          );
          const allBodyNodes =
            document.body && typeof document.body.querySelectorAll === 'function'
              ? Array.from(document.body.querySelectorAll('*'))
              : [];
          const uniqueElements = [];
          const seenNodes = new Set();
          for (const node of [...baseMatches, ...allBodyNodes]) {
            if (node && !seenNodes.has(node)) {
              seenNodes.add(node);
              uniqueElements.push(node);
            }
          }

          function getOwnDirectText(el) {
            if (!el) return '';
            if (el.childNodes && typeof el.childNodes.length === 'number' && el.childNodes.length > 0) {
              let out = '';
              for (const child of Array.from(el.childNodes)) {
                if (child && child.nodeType === 3) {
                  out += String(child.nodeValue || '');
                }
              }
              return out.trim();
            }
            const queriedDesc =
              typeof el.querySelectorAll === 'function' ? Array.from(el.querySelectorAll('*')) : [];
            const knownDesc = uniqueElements.filter((n) => n !== el && isDescendantOf(n, el));
            const descSet = new Set([...queriedDesc, ...knownDesc]);
            if (descSet.size === 0) {
              return String(el.textContent || '').trim();
            }
            const descArr = Array.from(descSet);
            const topKids = descArr.filter(
              (d) =>
                d.parentElement === el ||
                !descArr.some((other) => other !== d && isDescendantOf(d, other)),
            );
            const kidsText = topKids.map((k) => String(k.textContent || '')).join('').trim();
            const fullText = String(el.textContent || '').trim();
            return kidsText === fullText ? '' : fullText;
          }

          let overflowCulprit = null;
          if (scrollWidth > clientWidth + 1 && document.body) {
            for (const node of allBodyNodes) {
              if (isNonRenderedNode(node) || !isBoxVisibleForOverflow(node)) continue;
              const rect = node.getBoundingClientRect();
              if (rect.width > 0 && rect.right > clientWidth + 1) {
                overflowCulprit = {
                  selector: describeEl(node),
                  width: Math.round(rect.width),
                  right: Math.round(rect.right),
                };
                break;
              }
            }
          }

          const allH1s =
            typeof document.querySelectorAll === 'function'
              ? Array.from(document.querySelectorAll('h1'))
              : [];
          const singleH1 = document.querySelector('h1');
          const h1List = allH1s.length > 0 ? allH1s : singleH1 ? [singleH1] : [];
          const h1 =
            h1List.find((cand) => !getRenderChainInfo(cand).hidden && !isInsideClosedDetails(cand)) ||
            h1List[0] ||
            null;
          const h1Info = h1 ? getRenderChainInfo(h1) : null;
          const h1Rect = h1 ? h1.getBoundingClientRect() : null;
          const h1SubtreeSet = new Set();
          if (h1) {
            h1SubtreeSet.add(h1);
            if (typeof h1.querySelectorAll === 'function') {
              for (const d of Array.from(h1.querySelectorAll('*'))) {
                if (d) h1SubtreeSet.add(d);
              }
            }
            for (const n of uniqueElements) {
              if (n && isDescendantOf(n, h1)) {
                h1SubtreeSet.add(n);
              }
            }
          }
          const h1TextCarriers = Array.from(h1SubtreeSet).filter(
            (n) => !isNonRenderedNode(n) && getOwnDirectText(n).length > 0,
          );
          let hasVisibleHeadingCarrier = false;
          let hasNearTransparentHeadingCarrier = false;
          for (const tNode of h1TextCarriers) {
            const tInfo = getRenderChainInfo(tNode);
            if (tInfo.hidden) continue;
            const tFgParsed = parseCssColor(window.getComputedStyle(tNode).color, false);
            const tRect = typeof tNode.getBoundingClientRect === 'function' ? tNode.getBoundingClientRect() : h1Rect;
            const rectOk =
              !tRect ||
              (tRect.width >= 4 &&
                tRect.height >= 4 &&
                tRect.right > 0 &&
                tRect.left < innerWidth &&
                (tRect.bottom === undefined || tRect.bottom > 0));
            if (tFgParsed.parsed) {
              const effAlpha = tInfo.cumulativeOpacity * tFgParsed.rgba[3];
              if (effAlpha < 0.2) {
                hasNearTransparentHeadingCarrier = true;
              } else if (rectOk) {
                hasVisibleHeadingCarrier = true;
              }
            } else {
              // 不可解析颜色的 h1 交由统一文本载体循环标记 browser-unparsed-color 人工确认，但仍校验祖先透明度与几何位置
              if (tInfo.cumulativeOpacity < 0.2) {
                hasNearTransparentHeadingCarrier = true;
              } else if (rectOk) {
                hasVisibleHeadingCarrier = true;
              }
            }
          }

          const headingMissingOrClipped = Boolean(
            !h1 ||
              !h1Info ||
              h1Info.hidden ||
              isInsideClosedDetails(h1) ||
              h1Info.cumulativeOpacity < 0.2 ||
              !String(h1.textContent || '').trim() ||
              !h1Rect ||
              h1Rect.width < 20 ||
              h1Rect.height < 10 ||
              h1Rect.right <= 0 ||
              h1Rect.left >= innerWidth ||
              (h1Rect.bottom !== undefined && h1Rect.bottom <= 0) ||
              h1TextCarriers.length === 0 ||
              !hasVisibleHeadingCarrier ||
              hasNearTransparentHeadingCarrier,
          );

          // R7-01：统一文字检查结果四分类——先分离「1. 合法排除」，其余所有直接文本载体严禁静默跳过！
          const MAX_INSPECTED_TEXT_CARRIERS = 2000;
          const activeTextCarriers = [];
          let excludedTextCarrierCount = 0;
          for (const el of uniqueElements) {
            if (isNonRenderedNode(el)) {
              if (getOwnDirectText(el).length > 0) excludedTextCarrierCount += 1;
              continue;
            }
            if (getOwnDirectText(el).length === 0) continue;
            const chainInfo = getRenderChainInfo(el);
            if (
              chainInfo.hidden ||
              isInsideClosedDetails(el) ||
              isInsideRealDisabledControl(el)
            ) {
              excludedTextCarrierCount += 1;
              continue;
            }
            activeTextCarriers.push({ el, chainInfo });
          }

          const totalTextCandidateCount = activeTextCarriers.length;
          const inspectedCarriers = activeTextCarriers.slice(0, MAX_INSPECTED_TEXT_CARRIERS);
          const uninspectedCandidateCount = Math.max(0, totalTextCandidateCount - inspectedCarriers.length);

          const contrastSamples = [];
          for (const { el, chainInfo: info } of inspectedCarriers) {
            const st = window.getComputedStyle(el);
            const tag = String(el.tagName || '').toUpperCase();
            const fontSize = parseFloat(st.fontSize || '16') || 16;
            const fontWeight = parseInt(st.fontWeight || '400', 10) || 400;
            const isLargeText = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
            const selector = describeEl(el);

            // 4. 证据不足：SVG <text>/<tspan> 实际由 fill 绘制而非 CSS color
            if (tag === 'TEXT' || tag === 'TSPAN') {
              contrastSamples.push({
                selector,
                classification: 'needs_manual_review',
                issueKind: 'svg_text_fill',
                fgHex: null,
                bgHex: null,
                isLargeText,
                cumulativeOpacity: Number(info.cumulativeOpacity.toFixed(4)),
                fgAlpha: 1,
                hasTranslucentFg: false,
                hasTranslucentBg: info.hasTranslucentBg,
                hasComplexBg: info.hasComplexBg,
                hasComplexCompositing: true,
              });
              continue;
            }

            const fgParsed = parseCssColor(st.color, false);
            const bgInfo = effectiveBgInfo(el);
            const hasUnparsedBg = info.hasUnparsedBg || bgInfo.hasUnparsedBg;
            const unparsedBgRaw = info.unparsedBgRaw || bgInfo.unparsedBgRaw;

            // 4. 证据不足：前景色无法可靠解析（如 oklch / lab / lch / color(display-p3 ...)）
            if (!fgParsed.parsed) {
              contrastSamples.push({
                selector,
                classification: 'needs_manual_review',
                issueKind: 'unparsed_fg_color',
                rawColor: fgParsed.raw || '(empty)',
                fgHex: null,
                bgHex: hasUnparsedBg ? null : toHex(bgInfo.rgb),
                isLargeText,
                cumulativeOpacity: Number(info.cumulativeOpacity.toFixed(4)),
                fgAlpha: 1,
                hasTranslucentFg: false,
                hasTranslucentBg: info.hasTranslucentBg,
                hasComplexBg: info.hasComplexBg,
                hasComplexCompositing: info.hasComplexCompositing,
              });
              continue;
            }

            // 4. 证据不足：背景色无法可靠解析（如祖先 background-color: oklch(...)），禁止回退为白底 #FFFFFF
            if (hasUnparsedBg) {
              contrastSamples.push({
                selector,
                classification: 'needs_manual_review',
                issueKind: 'unparsed_bg_color',
                rawColor: unparsedBgRaw || '(unparsed)',
                fgHex: toHex([fgParsed.rgba[0], fgParsed.rgba[1], fgParsed.rgba[2]]),
                bgHex: null,
                isLargeText,
                cumulativeOpacity: Number(info.cumulativeOpacity.toFixed(4)),
                fgAlpha: Number(fgParsed.rgba[3].toFixed(4)),
                hasTranslucentFg: fgParsed.rgba[3] < 0.999 || info.cumulativeOpacity < 0.999,
                hasTranslucentBg: info.hasTranslucentBg,
                hasComplexBg: info.hasComplexBg,
                hasComplexCompositing: info.hasComplexCompositing,
              });
              continue;
            }

            const effectiveFgAlpha = fgParsed.rgba[3] * info.cumulativeOpacity;
            const hasTextFillOverride = Boolean(
              st.webkitTextFillColor &&
                st.color &&
                String(st.webkitTextFillColor).trim() !== '' &&
                String(st.webkitTextFillColor).trim().toLowerCase() !== String(st.color).trim().toLowerCase(),
            );
            const hasComplexCompositing = info.hasComplexCompositing || hasTextFillOverride;

            // 3. 已发现可读性问题：完全透明业务正文（color:transparent / rgba(...,0) / 祖先 opacity:0），严禁静默跳过！
            if (effectiveFgAlpha <= 0.001) {
              contrastSamples.push({
                selector,
                classification: 'readability_issue',
                issueKind: 'transparent_business_text',
                rawColor: fgParsed.raw,
                fgHex: toHex(bgInfo.rgb),
                bgHex: toHex(bgInfo.rgb),
                isLargeText,
                cumulativeOpacity: Number(info.cumulativeOpacity.toFixed(4)),
                fgAlpha: Number(fgParsed.rgba[3].toFixed(4)),
                hasTranslucentFg: true,
                hasTranslucentBg: info.hasTranslucentBg,
                hasComplexBg: info.hasComplexBg,
                hasComplexCompositing,
              });
              continue;
            }

            const rect = el.getBoundingClientRect();
            const boxCollapsedOrOffscreen = Boolean(
              !rect ||
                rect.width <= 0.5 ||
                rect.height <= 0.5 ||
                rect.right <= 0 ||
                rect.left >= innerWidth ||
                (rect.bottom !== undefined && rect.bottom <= 0),
            );
            // 4. 证据不足：非隐藏业务正文尺寸塌陷或移出视口外（如 font-size:0 / top:-9999px / left:-9999px），禁止静默跳过！
            if (boxCollapsedOrOffscreen) {
              contrastSamples.push({
                selector,
                classification: 'needs_manual_review',
                issueKind: 'collapsed_or_offscreen_box',
                fgHex: toHex([fgParsed.rgba[0], fgParsed.rgba[1], fgParsed.rgba[2]]),
                bgHex: toHex(bgInfo.rgb),
                isLargeText,
                cumulativeOpacity: Number(info.cumulativeOpacity.toFixed(4)),
                fgAlpha: Number(fgParsed.rgba[3].toFixed(4)),
                hasTranslucentFg: fgParsed.rgba[3] < 0.999 || info.cumulativeOpacity < 0.999,
                hasTranslucentBg: info.hasTranslucentBg,
                hasComplexBg: info.hasComplexBg,
                hasComplexCompositing,
              });
              continue;
            }

            const attenuatedFg = [fgParsed.rgba[0], fgParsed.rgba[1], fgParsed.rgba[2], effectiveFgAlpha];
            const fgRgb = blend(attenuatedFg, bgInfo.rgb);
            const hasTranslucentFg = fgParsed.rgba[3] < 0.999 || info.cumulativeOpacity < 0.999;
            contrastSamples.push({
              selector,
              classification: 'evaluable',
              fgHex: toHex(fgRgb),
              bgHex: toHex(bgInfo.rgb),
              isLargeText,
              cumulativeOpacity: Number(info.cumulativeOpacity.toFixed(4)),
              fgAlpha: Number(fgParsed.rgba[3].toFixed(4)),
              hasTranslucentFg,
              hasTranslucentBg: info.hasTranslucentBg,
              hasComplexBg: info.hasComplexBg,
              hasComplexCompositing,
            });
          }

          return {
            innerWidth,
            clientWidth,
            scrollWidth,
            overflowCulprit,
            headingMissingOrClipped,
            excludedTextCarrierCount,
            totalTextCandidateCount,
            uninspectedCandidateCount,
            contrastSamples,
          };
        })()
      `)) as BrowserViewportProbeResult;

      let viewportPassedCarrierCount = 0;
      let viewportReadabilityIssueCount = 0;
      let viewportNeedsManualReviewCount = probe.uninspectedCandidateCount;

      if (probe.innerWidth !== vp) {
        allViewportsPositivelyPassed = false;
        findings.push({
          ruleId: 'browser-viewport-mismatch',
          severity: 'warn',
          file: 'index.html',
          line: 1,
          selector: `window @${vp}px`,
          measuredValue: `期望内部视口 ${vp}px，实测 ${probe.innerWidth}px`,
          plainExplanation: `真实浏览器在切换至 ${vp}px 档位时未能取得精确视口宽度，无法将该档位判为已通过。`,
          plainFix: '请检查预览窗口尺寸限制或设备视口模拟状态后重新运行排版检查。',
        });
      }

      if (probe.scrollWidth > probe.clientWidth + 1) {
        allViewportsPositivelyPassed = false;
        const culprit = probe.overflowCulprit;
        findings.push({
          ruleId: vp <= 390 ? 'mobile-320-overflow' : 'browser-responsive-overflow',
          severity: 'warn',
          file: 'index.html',
          line: 1,
          selector: `${culprit ? culprit.selector : 'body'} @${vp}px`.slice(0, 160),
          measuredValue: `视口 ${vp}px 下页面内容总宽 ${probe.scrollWidth}px（超出 ${probe.scrollWidth - probe.clientWidth}px）`,
          plainExplanation: `真实 Chromium 在 ${vp}px 内部视口渲染时出现横向滚动溢出${culprit ? `（${culprit.selector} 实测右边界 ${culprit.right}px）` : ''}，访客浏览需要左右拖动。`,
          plainFix: '请将该区域宽度改为 max-width: 100% 或在小屏断点下改为单列纵向换行排布。',
        });
      }

      if (probe.headingMissingOrClipped) {
        allViewportsPositivelyPassed = false;
        findings.push({
          ruleId: 'browser-usability-heading',
          severity: 'warn',
          file: 'index.html',
          line: 1,
          selector: `h1 @${vp}px`,
          measuredValue: `视口 ${vp}px 下主标题隐藏、不可见或被裁切`,
          plainExplanation: `在 ${vp}px 视口下未检测到真实可见的页面主标题（h1），影响访客首屏识别。`,
          plainFix: '请保留非空且可见（非 display:none / visibility:hidden / opacity:0）的 h1 主标题。',
        });
      }

      if (probe.uninspectedCandidateCount > 0) {
        allViewportsPositivelyPassed = false;
        findings.push({
          ruleId: 'browser-partial-coverage',
          severity: 'warn',
          file: 'index.html',
          line: 1,
          selector: `body @${vp}px`,
          measuredValue: `页面共有 ${probe.totalTextCandidateCount} 个待检文本节点，尚有 ${probe.uninspectedCandidateCount} 个未覆盖`,
          plainExplanation: `在 ${vp}px 视口下页面文本节点超出单次确定性核验上限，存在未覆盖文本样本，不能宣称全页面确定性达标。`,
          plainFix: '请精简单页超长元素或拆分独立详情页后重新执行可读性检查。',
        });
      }

      for (const sample of probe.contrastSamples) {
        if (sample.classification === 'readability_issue') {
          viewportReadabilityIssueCount += 1;
          const dedupeKey = `trans|${sample.selector}|${sample.cumulativeOpacity}|${sample.fgAlpha}`;
          if (!seenContrastKeys.has(dedupeKey)) {
            seenContrastKeys.add(dedupeKey);
            findings.push({
              ruleId: 'wcag-computed-contrast',
              severity: 'warn',
              file: 'styles.css',
              line: 1,
              selector: `${sample.selector} @${vp}px`.slice(0, 160),
              measuredValue: `1:1（完全透明业务文本，累计不透明度 ${sample.cumulativeOpacity}，前景色 alpha=${sample.fgAlpha}，原始值 ${sample.rawColor ?? 'transparent'}）`,
              plainExplanation: `真实浏览器在 ${vp}px 视口下检测到「${sample.selector}」的正文为完全透明状态（不可见），访客无法阅读该段业务文字。`,
              plainFix: '请移除 color: transparent 或过低/为零的祖先 opacity，为正文设置清晰不透明颜色；若为刻意隐藏内容请使用 display: none 或折叠元素。',
            });
          }
          continue;
        }

        if (sample.classification === 'needs_manual_review') {
          viewportNeedsManualReviewCount += 1;
          if (sample.issueKind === 'unparsed_fg_color' || sample.issueKind === 'unparsed_bg_color') {
            const colorRole = sample.issueKind === 'unparsed_fg_color' ? '前景色' : '背景色';
            const dedupeKey = `unparsed|${sample.issueKind}|${sample.selector}|${sample.rawColor ?? ''}`;
            if (!seenContrastKeys.has(dedupeKey)) {
              seenContrastKeys.add(dedupeKey);
              findings.push({
                ruleId: 'browser-unparsed-color',
                severity: 'warn',
                file: 'styles.css',
                line: 1,
                selector: `${sample.selector} @${vp}px`.slice(0, 160),
                measuredValue: `无法可靠解析的${colorRole}格式：${sample.rawColor ?? 'unknown'}（需人工确认对比度）`,
                plainExplanation: `元素「${sample.selector}」使用了当前静态换算未覆盖的现代色彩表达式（${sample.rawColor ?? 'unknown'}），无法自动证明对比度达标，禁止误报为确定性通过。`,
                plainFix: '请改用标准 sRGB 十六进制或 rgb() 纯色以通过自动核验，或在真机预览中人工确认文字清晰可读。',
              });
            }
          } else if (sample.issueKind === 'collapsed_or_offscreen_box') {
            const dedupeKey = `offbox|${sample.selector}|${vp}`;
            if (!seenContrastKeys.has(dedupeKey)) {
              seenContrastKeys.add(dedupeKey);
              findings.push({
                ruleId: 'browser-partial-coverage',
                severity: 'warn',
                file: 'index.html',
                line: 1,
                selector: `${sample.selector} @${vp}px`.slice(0, 160),
                measuredValue: `文本盒尺寸过小或位于 ${vp}px 可视区域之外，检查证据不足`,
                plainExplanation: `元素「${sample.selector}」包含正文文本，但在 ${vp}px 视口下盒尺寸为零或被移出可视区，无法完成确定性可读核验。`,
                plainFix: '请检查是否存在 font-size: 0、高度塌陷或负定位移出屏幕的文字样式，或在预览中人工确认。',
              });
            }
          } else {
            const dedupeKey = `comp|${sample.issueKind ?? 'other'}|${sample.selector}`;
            if (!seenContrastKeys.has(dedupeKey)) {
              seenContrastKeys.add(dedupeKey);
              findings.push({
                ruleId: 'browser-translucent-or-complex-contrast',
                severity: 'warn',
                file: 'styles.css',
                line: 1,
                selector: `${sample.selector} @${vp}px`.slice(0, 160),
                measuredValue:
                  sample.issueKind === 'svg_text_fill'
                    ? '内联 SVG 文本使用 fill 绘制，需人工确认对比度'
                    : '存在滤镜、混合模式或文本填充覆盖，需人工确认对比度',
                plainExplanation: `元素「${sample.selector}」采用了特殊绘制或合成模式，无法仅凭单点 RGB 合成保证确定性可读，需人工复核。`,
                plainFix: '请优先使用常规不透明纯色 HTML 文本并人工确认实际显示清晰度。',
              });
            }
          }
          continue;
        }

        // classification === 'evaluable'
        const ratio =
          sample.bgHex && sample.fgHex ? measureContrastRatio(sample.bgHex, sample.fgHex) : 1;
        const minRequired = sample.isLargeText ? 3.0 : 4.5;
        let sampleFailed = false;
        if (ratio < minRequired) {
          sampleFailed = true;
          viewportReadabilityIssueCount += 1;
          const dedupeKey = `low|${sample.selector}|${sample.fgHex}|${sample.bgHex}|${sample.cumulativeOpacity}`;
          if (!seenContrastKeys.has(dedupeKey)) {
            seenContrastKeys.add(dedupeKey);
            findings.push({
              ruleId: sample.selector === 'body' ? 'wcag-body-contrast' : 'wcag-computed-contrast',
              severity: 'warn',
              file: 'styles.css',
              line: 1,
              selector: `${sample.selector} @${vp}px`.slice(0, 160),
              measuredValue: `${ratio}:1（累计不透明度 ${sample.cumulativeOpacity}，计算前景 ${sample.fgHex} / 背景 ${sample.bgHex}，最低要求 ${minRequired}:1）`,
              plainExplanation: `真实浏览器在 ${vp}px 视口下计算出「${sample.selector}」的文字与背景对比度偏低（${ratio}:1），户外或弱光屏幕阅读吃力。`,
              plainFix: '请加深文字颜色、移除过低的不透明度（opacity）或调亮卡片底色，确保正文对比度不低于 4.5:1（大号标题不低于 3.0:1）。',
            });
          }
        }
        if (
          sample.hasTranslucentFg ||
          sample.hasTranslucentBg ||
          sample.hasComplexBg ||
          sample.hasComplexCompositing
        ) {
          sampleFailed = true;
          viewportNeedsManualReviewCount += 1;
          const uncertKey = `uncert|${sample.selector}|${sample.cumulativeOpacity}|${sample.fgAlpha}|${sample.hasTranslucentBg ? 'tbg' : 'sbg'}|${sample.hasComplexBg ? 'cbg' : 'ncbg'}|${sample.hasComplexCompositing ? 'cc' : 'nc'}`;
          if (!seenContrastKeys.has(uncertKey)) {
            seenContrastKeys.add(uncertKey);
            const reasonVal = sample.hasComplexBg
              ? '叠加渐变或背景图片（background-image）'
              : sample.hasComplexCompositing
                ? '存在滤镜、混合模式或文本填充覆盖（mix-blend-mode/filter/text-fill-color）'
                : sample.hasTranslucentBg
                  ? '半透明背景色（rgba alpha < 1）'
                  : `半透明前景或元素不透明度（opacity=${sample.cumulativeOpacity}, alpha=${sample.fgAlpha}）`;
            findings.push({
              ruleId: 'browser-translucent-or-complex-contrast',
              severity: 'warn',
              file: 'styles.css',
              line: 1,
              selector: `${sample.selector} @${vp}px`.slice(0, 160),
              measuredValue: reasonVal,
              plainExplanation: `元素「${sample.selector}」存在半透明前景/背景、渐变背景或复杂合成，单点合成不能保证所有区域确定性可读，禁止误报为确定性达标。`,
              plainFix: '请为正文与标题使用不透明纯色前景与纯色底（alpha=1, opacity=1）并人工复核文字清晰度。',
            });
          }
        }
        if (!sampleFailed) {
          viewportPassedCarrierCount += 1;
        }
      }

      if (
        viewportPassedCarrierCount === 0 &&
        viewportReadabilityIssueCount === 0 &&
        viewportNeedsManualReviewCount === 0
      ) {
        allViewportsPositivelyPassed = false;
        findings.push({
          ruleId: 'browser-no-readable-text',
          severity: 'warn',
          file: 'index.html',
          line: 1,
          selector: `body @${vp}px`,
          measuredValue: `视口 ${vp}px 下有效可见文本对比度样本数为 0（合法排除 ${probe.excludedTextCarrierCount} 个）`,
          plainExplanation: `在 ${vp}px 视口下未提取到任何可见正文或标题样本，无法判为可读对比度已达标。`,
          plainFix: '请检查页面正文与标题是否被隐藏、透明化或移出可视区域。',
        });
      }

      if (
        viewportPassedCarrierCount === 0 ||
        viewportReadabilityIssueCount > 0 ||
        viewportNeedsManualReviewCount > 0
      ) {
        allViewportsPositivelyPassed = false;
      }
    }

    if (allViewportsPositivelyPassed && !findings.some((f) => f.severity === 'warn')) {
      findings.push({
        ruleId: 'browser-4vp-verified',
        severity: 'info',
        file: 'index.html',
        line: 1,
        selector: 'html @320/390/768/1440px',
        measuredValue: '320 / 390 / 768 / 1440 四档真实视口零横向溢出、零覆盖缺口且全部待检文本对比度达标',
        plainExplanation: '已通过真实 Chromium 渲染引擎在 320px、390px、768px、1440px 四档精确内部视口完成布局可用性与全量计算样式对比度核验。',
        plainFix: '当前四档响应式排版与可读性表现良好，无需调整。',
      });
    }
    return findings;
  } finally {
    if (dbgAttached && win && !win.isDestroyed()) {
      try {
        win.webContents.debugger.detach();
      } catch {
        // ignore detach error on teardown
      }
    }
    if (win && !win.isDestroyed()) {
      win.destroy();
    }
    if (ephemeralServer) {
      await ephemeralServer.stop().catch(() => undefined);
    }
  }
}

async function createController(dir: string): Promise<TaskController> {
  const found = await resolveHostTools(TOOLS);
  setSupplementalPath(found.supplementalDirs);
  const codexPath = found.tools.codex?.path ?? 'codex';
  const devPersonalEnabled = !app.isPackaged && process.env[DEV_PERSONAL_ENV] === '1';
  const standalone = await getStandaloneSandbox();
  return new TaskController({
    repo: dir,
    makeExecutor: () => new CodexExecutor({ command: codexPath }),
    getVerifiedChannels: async (opts) =>
      (await getVerifiedChannelsForMain(codexPath, true, { strictProbes: opts?.strict === true })).channels,
    getVerifiedExecutors: async (opts) =>
      (await getVerifiedChannelsForMain(codexPath, true, { strictProbes: opts?.strict === true })).verified,
    ...(standalone.runner ? { fallbackSandboxRunner: standalone.runner } : {}),
    resolveExecutor: async (executorId?: string) => {
      const target = executorId ?? (await aiSettingsStore().getDefaultExecutor());
      if (target === 'unset') {
        throw new Error('当前执行者未设置（原配置已删除或已停用），请先在「设置 → AI 与角色」重新选择执行者。');
      }
      if (!target || target === 'codex') {
        return { executor: new CodexExecutor({ command: codexPath }) };
      }
      if (target.startsWith('sub:')) {
        const cliIdRaw = target.slice(4);
        if (!isSubscriptionCliId(cliIdRaw)) {
          throw new Error(`未知的本机订阅 CLI 标识：${target}`);
        }
        const store = subscriptionCliStore();
        const rec = await store.getRiskRecord(cliIdRaw);
        const spec = findSubscriptionCliSpec(cliIdRaw)!;
        if (!rec?.enabled || !rec.riskAcknowledgedAt || rec.acknowledgedRiskVersion !== spec.riskVersion) {
          throw new Error(`「${spec.name}」尚未确认风险说明并启用，请前往「设置 → AI 与角色」先完成风险确认。`);
        }
        const foundTool = await resolveTool(spec.binaryName, {});
        const command = foundTool?.path ?? spec.binaryName;
        const model = typeof rec.model === 'string' && rec.model.trim() ? rec.model.trim() : undefined;
        const sandboxRunner = await resolveNonCodexSandboxRunner(codexPath, !!found.tools.codex);
        const executor =
          cliIdRaw === 'claude_cli'
            ? new ClaudeCodeExecutor({
                command,
                model,
                riskGate: store,
                ...(sandboxRunner ? { sandboxRunner } : {}),
              })
            : cliIdRaw === 'gemini_cli'
              ? new GeminiCliExecutor({
                  command,
                  model,
                  riskGate: store,
                  ...(sandboxRunner ? { sandboxRunner } : {}),
                })
              : new AcpExecutor({
                  cliId: cliIdRaw,
                  command,
                  model,
                  riskGate: store,
                  ...(sandboxRunner ? { sandboxRunner } : {}),
                });
        return {
          executor,
          ...(sandboxRunner ? { sandboxRunner } : {}),
        };
      }
      if (!target.startsWith('api:')) {
        throw new Error(`未知的执行者标识：${target}`);
      }
      const profileId = target.slice(4);
      const profile = await providerProfileStore().getProfile(profileId);
      if (!profile || !profile.executorReady) {
        throw new Error('所选 API 执行者不可用或尚未通过连接测试，请前往「设置 → AI 与角色」重新验证连接。');
      }
      const sandboxRunner = await resolveNonCodexSandboxRunner(codexPath, !!found.tools.codex);
      return {
        executor: new ApiAgentExecutor({
          id: target,
          displayName: `${profile.label}（API）`,
          presetId: profile.presetId,
          protocol: profile.protocol,
          endpoint: profile.endpoint,
          model: profile.model,
          requiresKey: profile.requiresKey,
          getSecret: () => providerProfileStore().getSecret(profileId),
          budgetGuard: getBudgetGuard(),
          ...(sandboxRunner ? { sandboxRunner } : {}),
        }),
        ...(sandboxRunner ? { sandboxRunner } : {}),
      };
    },
    makeThinkers: (preset) => {
      if (preset === 'dev-personal') {
        if (!devPersonalEnabled) throw new Error('未启用开发者预设（STUDIO_DEV_PERSONAL_CLAUDE=1）。');
        return {
          preset,
          planner: new ClaudeCliThinker({ isPackaged: app.isPackaged }),
          reviewer: new CodexThinker({ command: codexPath }),
          single: false,
        };
      }
      return {
        preset: 'codex-single',
        planner: new CodexThinker({ command: codexPath }),
        single: true,
      };
    },
    devPersonalEnabled,
    aiSettings: aiSettingsStore(),
    makeThinkerByChannel: (channelId) => buildThinkerForChannel(channelId, codexPath),
    pickDirectory: async () => {
      const r = await showOpenDialogForMain({ properties: ['openDirectory'], title: '选择允许 AI 修改的另一个文件夹' });
      return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
    },
    pickReportFile: async () => {
      const r = await showOpenDialogForMain({
        properties: ['openFile'],
        title: '选择外部工具生成的任务报告',
        filters: [{ name: '任务报告（.md / .txt）', extensions: ['md', 'txt'] }],
      });
      return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
    },
    pickZipSavePath: async (suggestedArchiveName: string) => {
      const r = await showSaveDialogForMain({
        title: '导出纯静态网站 ZIP 包',
        defaultPath: suggestedArchiveName,
        filters: [{ name: '静态网站压缩包（.zip）', extensions: ['zip'] }],
      });
      return r.canceled || !r.filePath ? null : r.filePath;
    },
    pickImageFiles: async () => {
      const r = await showOpenDialogForMain({
        properties: ['openFile', 'multiSelections'],
        title: '选择要导入项目素材库的图片',
        filters: [{ name: '图片（PNG / JPG / WebP / GIF）', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
      });
      return r.canceled || r.filePaths.length === 0 ? null : r.filePaths;
    },
    pickCsvFile: async () => {
      const r = await showOpenDialogForMain({
        properties: ['openFile'],
        title: '选择 CSV 表格文件（用于逐行校对导入）',
        filters: [{ name: 'CSV 表格（.csv / .txt）', extensions: ['csv', 'txt'] }],
      });
      return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
    },
    pickBackupSavePath: async (suggestedArchiveName: string) => {
      const r = await showSaveDialogForMain({
        title: '导出脱敏私有项目备份包（不含任何密钥与会话）',
        defaultPath: suggestedArchiveName,
        filters: [{ name: 'AISS 私有项目备份（.zip）', extensions: ['zip'] }],
      });
      return r.canceled || !r.filePath ? null : r.filePath;
    },
    pickBackupOpenPath: async () => {
      const r = await showOpenDialogForMain({
        properties: ['openFile'],
        title: '选择要恢复到当前空白项目的 AISS 备份包',
        filters: [{ name: 'AISS 私有项目备份（.zip）', extensions: ['zip'] }],
      });
      return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
    },
    budgetGuard: getBudgetGuard(),
    globalInspirationStore: getGlobalInspirationStore(),
    inspectSiteInRealBrowser: (targetRoot) => inspectSiteInRealBrowser(targetRoot),
    invokeContentTextModel: async ({ systemPrompt, userPrompt }) => {
      const profiles = await providerProfileStore().listProfiles();
      const ready = profiles.find((p) => p.available);
      if (!ready) {
        throw new Error('当前尚未连接可用的文字生成 AI 通道，请先使用「本地规则建议」或在「设置 → AI 与角色」连接模型密钥。');
      }
      const rawProfile = await providerProfileStore().getProfile(ready.id);
      if (!rawProfile) {
        throw new Error('所选 AI 服务商配置不可用。');
      }
      const secret = rawProfile.requiresKey ? await providerProfileStore().getSecret(ready.id) : null;
      const res = await callProviderModel({
        protocol: rawProfile.protocol,
        endpoint: rawProfile.endpoint,
        model: rawProfile.model,
        secret,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }],
        maxTokens: 1024,
        timeoutMs: 45_000,
      });
      if (!res.ok) {
        throw new Error(redactApiSecrets(res.message, secret));
      }
      const firstBrace = res.text.indexOf('{');
      const lastBrace = res.text.lastIndexOf('}');
      if (firstBrace < 0 || lastBrace <= firstBrace) {
        throw new Error('模型返回格式无法解析为结构化候选建议，原稿未做任何改动。');
      }
      return {
        modelLabel: `${rawProfile.label}（${res.model || rawProfile.model}）`,
        rawJson: redactApiSecrets(res.text.slice(firstBrace, lastBrace + 1), secret),
      };
    },
    invokeContentVisionModel: async ({ systemPrompt, userPrompt, image }) => {
      const [profiles, explicitChief, codexAvail] = await Promise.all([
        providerProfileStore().listProfiles(),
        aiSettingsStore().getExplicitChiefSelection(dir),
        detectCodexAvailability(codexPath),
      ]);
      const decision = resolveAuthorizedVisionChannel({
        profiles,
        explicitChief,
        codexAvailable: codexAvail.available,
      });
      if (decision.kind === 'codex') {
        return new CodexThinker({ command: codexPath }).extractVisionJson({
          systemPrompt,
          userPrompt,
          image,
        });
      }
      const rawProfile = await providerProfileStore().getProfile(decision.profileId);
      if (!rawProfile) {
        throw new Error('所选 AI 服务商配置不可用。');
      }
      const secret = rawProfile.requiresKey ? await providerProfileStore().getSecret(decision.profileId) : null;
      const res = await callProviderModel({
        protocol: rawProfile.protocol,
        endpoint: rawProfile.endpoint,
        model: rawProfile.model,
        secret,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt, images: [image] }],
        maxTokens: 1500,
        timeoutMs: 60_000,
      });
      if (!res.ok) {
        const cleanMsg = redactApiSecrets(res.message, secret);
        if (
          res.status === 400 ||
          res.status === 422 ||
          /image|vision|multimodal|content.*array|deserialize/i.test(cleanMsg)
        ) {
          throw new Error(
            `当前已连接的模型「${rawProfile.label}（${rawProfile.model}）」不支持图片多模态识别（${cleanMsg}）。请在「设置 → AI 与角色」连接支持识图的多模态模型（如 Gemini 2.5 Flash、GPT-4o-mini 或 Claude Sonnet）后再试。`,
          );
        }
        throw new Error(cleanMsg);
      }
      const firstBrace = res.text.indexOf('{');
      const lastBrace = res.text.lastIndexOf('}');
      if (firstBrace < 0 || lastBrace <= firstBrace) {
        throw new Error('多模态模型返回格式无法解析为结构化候选列表，原稿未做任何改动。');
      }
      return {
        modelLabel: `${rawProfile.label}（${res.model || rawProfile.model}）`,
        rawJson: redactApiSecrets(res.text.slice(firstBrace, lastBrace + 1), secret),
      };
    },
    requireDisclosureAccepted: () => disclosureStore().requireAccepted(),
    cloudflareConfigStore: getCloudflarePagesConfigStore(),
    prefs: new TaskPrefs(dataDir(), STORE_OPTS),
    storeOptions: STORE_OPTS,
    openPreview: async ({ kind, targetPath }) => {
      if (kind === 'web') {
        await shell.openExternal(pathToFileURL(targetPath).href);
      } else {
        const err = await shell.openPath(targetPath);
        if (err) throw new Error(err);
      }
    },
    revealPath: async (targetPath: string) => {
      shell.showItemInFolder(targetPath);
    },
    onSaveProgress: (ev) => {
      const entry = openProjects.findByPath(dir);
      const win = windowState.getActiveWindow();
      if (win) {
        win.webContents.send('acceptance:saveProgress', {
          ...ev,
          ...(entry ? { projectId: entry.id } : {}),
        });
      }
    },
    onSiteSessionSynced: async (patch) => {
      const entry = openProjects.findByPath(dir);
      if (!entry) return;
      await projectSessions()
        .saveSessionPatch(entry.id, patch, entry.name)
        .catch(() => undefined);
    },
  });
}

type ProjectStatusTarget = {
  id: string;
  path: string;
  name: string;
  controller: TaskController;
};

async function buildProjectStatus(entry: ProjectStatusTarget) {
  const dir = entry.path;
  const repo = await G.isRepo(dir);
  const taskList = repo ? await entry.controller.listTasksRaw() : [];
  const byMerge = new Map(taskList.filter((t) => t.saveRecord?.mergeCommit).map((t) => [t.saveRecord!.mergeCommit, t.saveRecord!]));
  const savePoints = repo
    ? (await G.savePoints(dir, 20)).map((sp) => {
        const rec = byMerge.get(sp.sha);
        if (!rec) return sp;
        const checked = rec.checked === true;
        return { ...sp, checked, checksText: (checked ? '检查通过' : '未检查') as '检查通过' | '未检查' };
      })
    : [];
  return {
    id: entry.id,
    path: dir,
    name: entry.name,
    isRepo: repo,
    uncommitted: repo ? await G.uncommittedCount(dir) : 0,
    savePoints,
    tasks: taskList,
  };
}

async function projectStatus(projectId: unknown) {
  const entry = openProjects.setActive(projectId);
  return buildProjectStatus(entry);
}

type OpenResult =
  | { kind: 'opened'; status: Awaited<ReturnType<typeof projectStatus>> }
  | { kind: 'needs_init'; name: string; path: string }
  | { kind: 'rejected'; reason: string }
  | { kind: 'cancelled' }
  | { kind: 'declined' };

type OpenRequestGuard = { ownerWin: BrowserWindow; reqEpoch: number };
const inFlightRepoOpens = new Map<string, { count: number; store?: RecordStore }>();

async function registerOpenedRepo(dir: string, guard?: OpenRequestGuard): Promise<OpenResult> {
  const isStale = () => Boolean(guard && !windowState.isCurrentPendingInitRequest(guard.reqEpoch, guard.ownerWin));
  if (isStale()) return { kind: 'cancelled' };

  const existing = openProjects.findByPath(dir);
  if (existing) {
    await recent().record(dir);
    if (isStale()) return { kind: 'cancelled' };
    let status: Awaited<ReturnType<typeof buildProjectStatus>>;
    try {
      status = await buildProjectStatus(existing);
    } catch (e) {
      if (isStale()) return { kind: 'cancelled' };
      throw e;
    }
    if (isStale()) return { kind: 'cancelled' };
    if (!openProjects.has(existing.id)) return { kind: 'cancelled' };
    openProjects.setActive(existing.id);
    return { kind: 'opened', status };
  }

  const ctrl = await createController(dir);
  if (isStale()) return { kind: 'cancelled' };

  const prevInFlight = inFlightRepoOpens.get(dir);
  const inFlightState = prevInFlight ?? { count: 0 };
  inFlightState.count += 1;
  inFlightRepoOpens.set(dir, inFlightState);
  let recordStore: RecordStore | undefined;
  let adopted = false;
  try {
    try {
      recordStore = await ctrl.openRecordStore();
      inFlightState.store = recordStore;
    } catch (e) {
      if (isStale()) return { kind: 'cancelled' };
      // 数据目录不在本地 APFS，或被另一个写入者占用：不打开这个项目，如实说明（不写任何数据）
      if (e instanceof VolumeNotSupportedError || e instanceof WriterLockedError) {
        return { kind: 'rejected', reason: e.message };
      }
      throw e;
    }
    if (isStale()) return { kind: 'cancelled' };

    const rec = await recent().record(dir);
    if (isStale()) return { kind: 'cancelled' };

    let status: Awaited<ReturnType<typeof buildProjectStatus>>;
    try {
      status = await buildProjectStatus({
        id: rec.id,
        path: dir,
        name: path.basename(dir),
        controller: ctrl,
      });
    } catch (e) {
      if (isStale()) return { kind: 'cancelled' };
      throw e;
    }
    if (isStale()) return { kind: 'cancelled' };

    const racedExisting = openProjects.findByPath(dir);
    if (racedExisting) {
      if (racedExisting.recordStore === recordStore) adopted = true;
      openProjects.setActive(racedExisting.id);
      return { kind: 'opened', status: { ...status, id: racedExisting.id, name: racedExisting.name } };
    }

    openProjects.open({
      id: rec.id,
      path: dir,
      name: path.basename(dir),
      controller: ctrl,
      recordStore,
    });
    adopted = true;
    return { kind: 'opened', status };
  } finally {
    inFlightState.count -= 1;
    const remaining = inFlightState.count;
    const candidateStore = recordStore ?? inFlightState.store;
    if (remaining <= 0) inFlightRepoOpens.delete(dir);
    if (candidateStore && !adopted) {
      const owned = openProjects.findByPath(dir);
      const stillShared = (owned && owned.recordStore === candidateStore) || remaining > 0;
      if (!stillShared) {
        await candidateStore.close().catch(() => undefined);
      }
    }
  }
}

async function validateAndOpenProject(input: string, ownerWin: BrowserWindow, reqEpoch: number): Promise<OpenResult> {
  if (!windowState.isCurrentPendingInitRequest(reqEpoch, ownerWin)) return { kind: 'cancelled' };
  const v = await validateProjectPath(input);
  if (!windowState.isCurrentPendingInitRequest(reqEpoch, ownerWin)) return { kind: 'cancelled' };
  if (!v.ok) return { kind: 'rejected', reason: v.reason };
  if (!(await resolveTool('git', {}))) return { kind: 'rejected', reason: '没有找到 Git，请先在“你的电脑准备好了吗”里按提示安装 Git。' };
  if (!windowState.isCurrentPendingInitRequest(reqEpoch, ownerWin)) return { kind: 'cancelled' };
  const root = await G.repoRoot(v.path);
  if (!windowState.isCurrentPendingInitRequest(reqEpoch, ownerWin)) return { kind: 'cancelled' };
  if (root && root !== v.path) {
    return { kind: 'rejected', reason: `这个文件夹在另一个版本记录（${path.basename(root)}）的内部。请选择项目的最外层文件夹。` };
  }
  if (!root) {
    if (!windowState.commitPendingInit(reqEpoch, ownerWin, v.path)) {
      return { kind: 'cancelled' };
    }
    return { kind: 'needs_init', name: path.basename(v.path), path: v.path };
  }
  return registerOpenedRepo(v.path, { ownerWin, reqEpoch });
}

/** 校验 → 判断是否 Git 项目 → 打开或进入“等待确认创建版本记录”。所有入口（对话框、最近项目）都经过这里。 */
async function openValidated(input: string): Promise<OpenResult> {
  const ctx = openRequestContext.getStore();
  if (!ctx) return { kind: 'cancelled' };
  return validateAndOpenProject(input, ctx.ownerWin, ctx.reqEpoch);
}

async function health(): Promise<HealthReport & { firstRun?: boolean }> {
  subProbeCache.clear();
  standaloneSandboxCache = null;
  const appStore = new AppStore(dataDir(), STORE_OPTS);
  if (onboardingInSession === null) {
    onboardingInSession = !(await appStore.isEnvOnboardingDone());
    if (onboardingInSession) await appStore.markEnvOnboardingDone();
  }
  const activeEntry = openProjects.find(openProjects.activeId);
  const activeDir = activeEntry?.path ?? null;
  const tools = await resolveHostTools(TOOLS);
  setSupplementalPath(tools.supplementalDirs);
  const codexTool = tools.tools.codex;
  const exec = codexTool ? new CodexExecutor({ command: codexTool.path }) : null;
  const probe = exec ? { detect: () => exec.detect(), preflight: () => exec.preflight(activeDir ?? dataDir()) } : null;
  const report = await runHealthCheck({
    tools,
    processPath: process.env.PATH ?? '',
    projectDir: activeDir,
    executor: 'codex',
    codex: probe,
    verifiedCodexVersion: VERIFIED_CODEX_VERSION,
  });
  const res = { ...report, project: activeDir ? { name: path.basename(activeDir) } : null, firstRun: onboardingInSession };
  latestHealth = res;
  healthUpdatedAt = new Date().toISOString();
  return res;
}

async function disclosure() {
  await ensureLegacyClaudeMigrated();
  const [codex, profiles, subscriptions] = await Promise.all([
    resolveTool('codex', {}),
    providerProfileStore().listProfiles().catch(() => []),
    subscriptionCliStore()
      .listViews((cliId) => probeSubscriptionCli(cliId, { onlyIfEnabled: true }))
      .catch(() => []),
  ]);
  const apiServices = [
    ...profiles
      .filter((p) => p.available)
      .map((p) => ({
        name: `${p.presetName}（${p.endpointOrigin}）`,
        role: p.executorReady
          ? '可担任首席/复核思考者，也可担任后台执行者读取并修改你指定任务副本中的文件'
          : '已配置 API 连接（可担任首席/复核思考者）',
      })),
    ...subscriptions
      .filter((s) => s.enabled)
      .map((s) => ({
        name: s.displayName,
        role: `本机订阅 CLI（风险自担${s.model ? `，模型 ${s.model}` : ''}）：可担任首席/复核思考者或后台执行者；按本机登录账号额度计费`,
      })),
  ];
  const content = buildDisclosure({
    codexInstalled: !!codex,
    devPersonalClaude: process.env[DEV_PERSONAL_ENV] === '1' && !app.isPackaged,
    apiServices,
  });
  return { content, accepted: await disclosureStore().get() };
}

async function noviceEnvSummary(): Promise<NoviceEnvSummary> {
  await ensureLegacyClaudeMigrated();
  const bundledBinDir = resolveBundledBinDir();
  const activeEntry = openProjects.find(openProjects.activeId);
  const activeDir = activeEntry?.path ?? null;
  const tools = await resolveHostTools(['git', 'node', 'npm'], {
    ...(bundledBinDir ? { bundledBinDir } : {}),
  });
  const report = await runHealthCheck({
    tools,
    processPath: process.env.PATH ?? '',
    projectDir: activeDir,
    executor: 'codex',
    codex: null,
    verifiedCodexVersion: VERIFIED_CODEX_VERSION,
  });
  const [profiles, subs, cfView] = await Promise.all([
    providerProfileStore().listProfiles().catch(() => null),
    subscriptionCliStore()
      .listViews((cliId) => probeSubscriptionCli(cliId, { onlyIfEnabled: true }))
      .catch(() => []),
    getCloudflarePagesConfigStore().getView().catch(() => null),
  ]);
  const installedExternalClis = subs.filter((s) => s.enabled && s.installed).length;
  return buildNoviceEnvSummary({
    healthItems: report.items,
    providerProfiles: profiles,
    projectOpen: activeDir !== null,
    dataDir: dataDir(),
    installedExternalClis,
    onlinePublishConfigured: Boolean(cfView?.configured && cfView?.available),
  });
}

ipcMain.handle('env:detect', () => health());
ipcMain.handle('novice:envSummary', () => noviceEnvSummary());
ipcMain.handle('novice:getEntryMode', () => entryModeStore().getMode());
ipcMain.handle('novice:setEntryMode', (_e, mode: unknown) => entryModeStore().setMode(mode));
ipcMain.handle('novice:listTemplates', () => listNoviceTemplates());
ipcMain.handle('novice:getRequirementDraft', (_e, projectId: unknown) => controllerFor(projectId).getRequirementDraft());
ipcMain.handle('novice:saveRequirementDraft', (_e, projectId: unknown, patch: unknown) => controllerFor(projectId).saveRequirementDraft(patch));
ipcMain.handle('novice:freezeRequirementSpec', (_e, projectId: unknown) => controllerFor(projectId).freezeRequirementSpec());
ipcMain.handle('novice:siteGetWorkspace', (_e, projectId: unknown) => controllerFor(projectId).siteGetWorkspace());
ipcMain.handle('novice:siteMutateContent', (_e, projectId: unknown, input: unknown) => controllerFor(projectId).siteMutateContent(input));
ipcMain.handle('novice:inspirationGetGlobal', (_e, category: unknown) => {
  const parsed = InspirationCategorySchema.safeParse(category);
  const cat: InspirationCategory = parsed.success ? parsed.data : 'service_pricing';
  return getGlobalInspirationStore().getView(cat);
});
ipcMain.handle('novice:inspirationMutateGlobal', (_e, input: unknown) => getGlobalInspirationStore().executeGlobalMutation(input));
ipcMain.handle('novice:inspirationGetProject', (_e, projectId: unknown, category: unknown) => controllerFor(projectId).inspirationGetProject(category));
ipcMain.handle('novice:inspirationMutateProject', (_e, projectId: unknown, input: unknown) => controllerFor(projectId).inspirationMutateProject(input));
ipcMain.handle('novice:demoGetState', (_e, projectId: unknown) => controllerFor(projectId).demoGetState());
ipcMain.handle('novice:demoBootstrap', (_e, projectId: unknown, input: unknown) => controllerFor(projectId).demoBootstrap(input));
ipcMain.handle('novice:demoStartPreview', (_e, projectId: unknown) => controllerFor(projectId).demoStartPreview());
ipcMain.handle('novice:demoStopPreview', (_e, projectId: unknown) => controllerFor(projectId).demoStopPreview());
ipcMain.handle('novice:demoSubmitAnnotation', (_e, projectId: unknown, input: unknown) => controllerFor(projectId).demoSubmitAnnotation(input));
async function handleSaveCloudflareConfig(raw: unknown) {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (obj?.verify === true) {
    await disclosureStore().requireAccepted();
  }
  return getCloudflarePagesConfigStore().saveConfig(raw);
}

ipcMain.handle('novice:demoRunAcceptance', (_e, projectId: unknown, input: unknown) => controllerFor(projectId).demoRunAcceptance(input));
ipcMain.handle('novice:demoRevertSnapshot', (_e, projectId: unknown, id: unknown) => controllerFor(projectId).demoRevertSnapshot(id));
ipcMain.handle('novice:publishGetCloudflareConfig', () => getCloudflarePagesConfigStore().getView());
ipcMain.handle('novice:publishSaveCloudflareConfig', (_e, input: unknown) => handleSaveCloudflareConfig(input));
ipcMain.handle('novice:publishClearCloudflareConfig', () => getCloudflarePagesConfigStore().clearConfig());
ipcMain.handle('novice:publishGetState', (_e, projectId: unknown) => controllerFor(projectId).publishGetState());
ipcMain.handle('novice:publishRunPreflight', (_e, projectId: unknown) => controllerFor(projectId).publishRunPreflight());
ipcMain.handle('novice:publishSaveDomain', (_e, projectId: unknown, input: unknown) => controllerFor(projectId).publishSaveDomain(input));
ipcMain.handle('novice:publishProbeDns', (_e, projectId: unknown, input: unknown) => controllerFor(projectId).publishProbeDns(input));
ipcMain.handle('novice:publishExportStaticZip', (_e, projectId: unknown) => controllerFor(projectId).publishExportStaticZip());
ipcMain.handle('novice:publishDeployCloudflare', (_e, projectId: unknown, input: unknown) => controllerFor(projectId).publishDeployCloudflare(input));
ipcMain.handle('novice:publishRollback', (_e, projectId: unknown, input: unknown) => controllerFor(projectId).publishRollback(input));
ipcMain.handle('budget:get', () => getBudgetGuard().getStatus());
ipcMain.handle('budget:save', (_e, input: unknown) => getBudgetGuard().updateConfig(input));
ipcMain.handle('projects:listOpen', () => openProjects.listSummaries());
ipcMain.handle('projects:close', (_e, projectId: unknown) => openProjects.close(projectId));
ipcMain.handle('workbench:get', () => openProjects.getWorkbench());
ipcMain.handle('tasks:list', (_e, projectId: unknown) => controllerFor(projectId).list());
ipcMain.handle('tasks:create', (_e, projectId: unknown, request: unknown) => controllerFor(projectId).create(request));
ipcMain.handle('tasks:get', (_e, projectId: unknown, id: unknown) => controllerFor(projectId).get(id));
ipcMain.handle('tasks:savePlan', (_e, projectId: unknown, id: unknown, plan: unknown) => controllerFor(projectId).savePlan(id, plan));
ipcMain.handle('tasks:addExtraDir', (_e, projectId: unknown, id: unknown) => controllerFor(projectId).addExtraDir(id));
ipcMain.handle('tasks:removeExtraDir', (_e, projectId: unknown, id: unknown, key: unknown) => controllerFor(projectId).removeExtraDir(id, key));
ipcMain.handle('tasks:start', (_e, projectId: unknown, id: unknown, ack: unknown) => controllerFor(projectId).start(id, ack));
ipcMain.handle('tasks:exportExternal', (_e, projectId: unknown, id: unknown, ack: unknown) => controllerFor(projectId).exportExternalTask(id, ack));
ipcMain.handle('tasks:importExternal', (_e, projectId: unknown, id: unknown) => controllerFor(projectId).importExternalReport(id));
ipcMain.handle('tasks:revealHandoff', (_e, projectId: unknown, id: unknown, target: unknown) => controllerFor(projectId).revealHandoff(id, target));
ipcMain.handle('tasks:stop', (_e, projectId: unknown, id: unknown) => controllerFor(projectId).stop(id));
ipcMain.handle('tasks:continue', (_e, projectId: unknown, id: unknown) => controllerFor(projectId).continueTask(id));
ipcMain.handle('tasks:rework', (_e, projectId: unknown, id: unknown, feedback: unknown) => controllerFor(projectId).reworkTask(id, feedback));
ipcMain.handle('tasks:reworkExternal', (_e, projectId: unknown, id: unknown, feedback: unknown) => controllerFor(projectId).reworkExternalTask(id, feedback));
ipcMain.handle('tasks:editReworkPermissions', (_e, projectId: unknown, id: unknown, feedback: unknown) => controllerFor(projectId).editReworkPermissions(id, feedback));
// 阶段 5：讨论与流程引擎驱动（先校验 projectId 属于已打开项目表，再交对应项目的控制器处理）。
ipcMain.handle('discussion:get', (_e, projectId: unknown, id: unknown) => controllerFor(projectId).getDiscussionView(id));
ipcMain.handle('discussion:start', (_e, projectId: unknown, id: unknown, preset: unknown) => controllerFor(projectId).startDiscussion(id, preset));
ipcMain.handle('discussion:consent', (_e, projectId: unknown, id: unknown, service: unknown, allow: unknown) => controllerFor(projectId).confirmDiscussionSend(id, service, allow));
ipcMain.handle('discussion:confirmReqs', (_e, projectId: unknown, id: unknown, edits: unknown) => controllerFor(projectId).confirmDiscussionRequirements(id, edits));
ipcMain.handle('discussion:resolveFailure', (_e, projectId: unknown, id: unknown, choice: unknown, note: unknown) => controllerFor(projectId).resolveDiscussionFailure(id, choice, note));
ipcMain.handle('discussion:adjudicate', (_e, projectId: unknown, id: unknown, kind: unknown, key: unknown, decision: unknown, reason: unknown) => controllerFor(projectId).adjudicateDiscussion(id, kind, key, decision, reason));
ipcMain.handle('discussion:approve', (_e, projectId: unknown, id: unknown, decision: unknown) => controllerFor(projectId).decideDiscussionApproval(id, decision));
ipcMain.handle('discussion:modifyReqs', (_e, projectId: unknown, id: unknown, newRequest: unknown) => controllerFor(projectId).modifyDiscussionRequirements(id, newRequest));
ipcMain.handle('discussion:chat', (_e, projectId: unknown, id: unknown, target: unknown, message: unknown) => controllerFor(projectId).sendDiscussionChat(id, target, message));
ipcMain.handle('discussion:skip', (_e, projectId: unknown, id: unknown) => controllerFor(projectId).skipDiscussion(id));
// B4-2 + 阶段 2 多项目：验收、保存、放弃、撤销。先校验 projectId 属于已打开项目表，再交对应项目的控制器处理。
ipcMain.handle('acceptance:get', (_e, projectId: unknown, id: unknown) => controllerFor(projectId).getAcceptanceView(id));
ipcMain.handle('acceptance:openPreview', (_e, projectId: unknown, id: unknown, version: unknown) => controllerFor(projectId).openPreview(id, version));
ipcMain.handle('acceptance:skipPreview', (_e, projectId: unknown, id: unknown, version: unknown) => controllerFor(projectId).skipPreview(id, version));
ipcMain.handle('acceptance:confirmCriterion', (_e, projectId: unknown, id: unknown, itemId: unknown, version: unknown) => controllerFor(projectId).confirmCriterion(id, itemId, version));
ipcMain.handle('acceptance:rejectCriterion', (_e, projectId: unknown, id: unknown, itemId: unknown, version: unknown, reason: unknown) => controllerFor(projectId).rejectCriterion(id, itemId, version, reason));
ipcMain.handle('acceptance:confirmOverall', (_e, projectId: unknown, id: unknown, version: unknown) => controllerFor(projectId).confirmOverall(id, version));
ipcMain.handle('acceptance:ackDenied', (_e, projectId: unknown, id: unknown, itemId: unknown, version: unknown) => controllerFor(projectId).ackDenied(id, itemId, version));
ipcMain.handle('acceptance:recheck', (_e, projectId: unknown, id: unknown) => controllerFor(projectId).recheck(id));
ipcMain.handle('acceptance:confirm-scope-change', (_e, projectId: unknown, id: unknown, version: unknown) => controllerFor(projectId).confirmScopeChange(id, version));
ipcMain.handle('acceptance:save', (_e, projectId: unknown, id: unknown, version: unknown) => controllerFor(projectId).saveTask(id, version));
ipcMain.handle('acceptance:saveUnchecked', (_e, projectId: unknown, id: unknown, version: unknown) => controllerFor(projectId).saveUncheckedTask(id, version));
ipcMain.handle('acceptance:discard', (_e, projectId: unknown, id: unknown) => controllerFor(projectId).discardTask(id));
ipcMain.handle('acceptance:undo', (_e, projectId: unknown, id: unknown) => controllerFor(projectId).undoSave(id));
ipcMain.handle('acceptance:retryCleanup', (_e, projectId: unknown, id: unknown) => controllerFor(projectId).retryCleanup(id));
ipcMain.handle('acceptance:reworkConflict', (_e, projectId: unknown, id: unknown) => controllerFor(projectId).reworkConflictTask(id));
// 项目状态异常时的只读出口：在访达中显示当前项目。没有参数——位置永远是用户选定的项目，渲染进程不能指定。
ipcMain.handle('project:reveal', () => {
  shell.showItemInFolder(requireProject());
});
ipcMain.handle('project:createBlank', async (_e): Promise<OpenResult> => {
  const ownerWin = BrowserWindow.fromWebContents(_e.sender);
  if (!ownerWin) return { kind: 'cancelled' };
  const reqEpoch = windowState.beginPendingInitRequest(ownerWin);
  if (reqEpoch === null) return { kind: 'cancelled' };
  return openRequestContext.run({ ownerWin, reqEpoch }, async () => {
    const r = await showOpenDialogForMain(
      {
        properties: ['openDirectory', 'createDirectory'],
        title: '选择或新建一个空文件夹来存放新网站',
      },
      ownerWin,
    );
    if (r.canceled || !r.filePaths[0]) return { kind: 'cancelled' };
    if (!windowState.isCurrentPendingInitRequest(reqEpoch, ownerWin)) return { kind: 'cancelled' };
    const v = await validateProjectPath(r.filePaths[0]);
    if (!v.ok) return { kind: 'rejected', reason: v.reason };
    if (!(await resolveTool('git', {}))) {
      return {
        kind: 'rejected',
        reason: '本机尚未安装 Git（用于自动保存每个修改版本并支持随时撤回）。安装 Git 后即可离线新建站点。',
      };
    }
    const existingRoot = await G.repoRoot(v.path);
    if (existingRoot) {
      return {
        kind: 'rejected',
        reason:
          existingRoot === v.path
            ? '所选文件夹已经是一个现有项目。为保护既有项目不被覆盖，请新建一个空文件夹，或使用「打开已有项目」。原文件夹未做任何改动。'
            : `这个文件夹位于另一个项目（${path.basename(existingRoot)}）的内部，请选择外部新建的空文件夹。原文件夹未做任何改动。`,
      };
    }
    const blankCheck = await inspectBlankProjectDirectory(v.path);
    if (!blankCheck.ok) {
      return { kind: 'rejected', reason: blankCheck.reason };
    }
    if (!windowState.isCurrentPendingInitRequest(reqEpoch, ownerWin)) return { kind: 'cancelled' };
    await G.initRepo(blankCheck.realPath);
    if (!windowState.isCurrentPendingInitRequest(reqEpoch, ownerWin)) return { kind: 'cancelled' };
    const opened = await registerOpenedRepo(blankCheck.realPath, { ownerWin, reqEpoch });
    if (opened.kind === 'opened') {
      await projectSessions()
        .saveSessionPatch(
          opened.status.id,
          {
            entryMode: 'novice',
            lastScreen: 'novice_wizard',
            lastWizardStep: 1,
            siteName: opened.status.name,
            stateKind: 'blank',
            latestDraftSummary: '已创建空白站点，可离线填写建站想法与导入资料',
          },
          opened.status.name,
        )
        .catch(() => undefined);
    }
    return opened;
  });
});
ipcMain.handle('project:listResumeCards', async () => {
  const recList = await recent().list();
  return projectSessions().buildResumeCards(recList);
});
ipcMain.handle('project:saveSession', async (_e, id: unknown, input: unknown) => {
  if (typeof id !== 'string' || !id.trim()) throw new Error('无效的项目编号。');
  const resolved = await recent().resolve(id);
  const folderFallback = resolved.ok ? path.basename(resolved.path) : '未命名站点';
  const patch = (input && typeof input === 'object' ? input : {}) as ProjectSessionPatch;
  return projectSessions().saveSessionPatch(id, patch, folderFallback);
});
ipcMain.handle('project:choose', async (_e): Promise<OpenResult> => {
  const ownerWin = BrowserWindow.fromWebContents(_e.sender);
  if (!ownerWin) return { kind: 'cancelled' };
  const reqEpoch = windowState.beginPendingInitRequest(ownerWin);
  if (reqEpoch === null) return { kind: 'cancelled' };
  return openRequestContext.run({ ownerWin, reqEpoch }, async () => {
    const r = await showOpenDialogForMain({ properties: ['openDirectory'], title: '选择你的项目文件夹' }, ownerWin);
    if (r.canceled || !r.filePaths[0]) return { kind: 'cancelled' };
    return openValidated(r.filePaths[0]);
  });
});
ipcMain.handle('project:recent', () => recent().list());
ipcMain.handle('project:openRecent', async (_e, id: unknown): Promise<OpenResult> => {
  const ownerWin = BrowserWindow.fromWebContents(_e.sender);
  if (!ownerWin) return { kind: 'cancelled' };
  const reqEpoch = windowState.beginPendingInitRequest(ownerWin);
  if (reqEpoch === null) return { kind: 'cancelled' };
  return openRequestContext.run({ ownerWin, reqEpoch }, async () => {
    const r = await recent().resolve(id);
    if (!r.ok) return { kind: 'rejected', reason: r.reason };
    return openValidated(r.path);
  });
});
ipcMain.handle('project:status', (_e, projectId: unknown) => projectStatus(projectId));
ipcMain.handle('project:saveHistory', (_e, projectId: unknown) => controllerFor(projectId).getSaveHistory());
ipcMain.handle('project:undoHistory', (_e, projectId: unknown, id: unknown) => controllerFor(projectId).undoFromHistory(id));
ipcMain.handle('project:getBrief', (_e, projectId: unknown) => controllerFor(projectId).getProjectBrief());
ipcMain.handle('project:saveBrief', (_e, projectId: unknown, brief: unknown) => controllerFor(projectId).saveProjectBrief(brief));
ipcMain.handle('project:getRoles', (_e, projectId: unknown) => controllerFor(projectId).getProjectRoles());
ipcMain.handle('project:saveRoles', (_e, projectId: unknown, mode: unknown, chief: unknown, reviewer: unknown) => controllerFor(projectId).saveProjectRoles(mode, chief, reviewer));
ipcMain.handle('project:saveExecutor', (_e, projectId: unknown, mode: unknown, id: unknown) => controllerFor(projectId).saveProjectExecutor(mode, id));
ipcMain.handle('tasks:setExecutor', (_e, projectId: unknown, id: unknown, executorId: unknown) => controllerFor(projectId).setTaskExecutor(id, executorId));
ipcMain.handle('project:init', async (_e, consent: unknown): Promise<OpenResult> => {
  const callerWin = BrowserWindow.fromWebContents(_e.sender);
  if (!callerWin) throw new Error('无法确认发起确认请求的窗口。');
  const target = windowState.consumePendingInit(callerWin);
  if (!target) throw new Error('没有等待确认的文件夹。');
  if (consent !== true) return { kind: 'declined' };
  const reqEpoch = windowState.beginPendingInitRequest(callerWin);
  if (reqEpoch === null) return { kind: 'cancelled' };
  await G.initRepo(target);
  if (!windowState.isCurrentPendingInitRequest(reqEpoch, callerWin)) return { kind: 'cancelled' };
  return registerOpenedRepo(target, { ownerWin: callerWin, reqEpoch });
});
ipcMain.handle('disclosure:get', () => disclosure());
ipcMain.handle('disclosure:accept', async () => {
  await disclosureStore().accept((await disclosure()).content);
  return disclosure();
});
ipcMain.handle('settings:getAi', () => getGlobalAiView());
ipcMain.handle('settings:saveAiRoles', async (_e, chief: unknown, reviewer: unknown) => {
  const { channels } = await getVerifiedChannelsForMain();
  await aiSettingsStore().saveGlobalRoles({ chief, reviewer }, channels);
  return getGlobalAiView();
});

async function handleFetchModels(raw: unknown) {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const presetId = typeof obj.presetId === 'string' ? obj.presetId : '';
  const preset = findProviderPreset(presetId);
  if (!preset) return { ok: false, message: '未识别的服务商。' };
  const endpointRaw = typeof obj.endpoint === 'string' && obj.endpoint.trim() ? obj.endpoint : preset.defaultEndpoint;
  const norm = normalizeApiEndpoint(endpointRaw);
  if (!norm.ok) return { ok: false, message: norm.reason };
  let secret: string | null = typeof obj.secret === 'string' && obj.secret.trim() ? obj.secret.trim() : null;
  if (!secret && typeof obj.savedId === 'string' && PROVIDER_PROFILE_ID_RE.test(obj.savedId)) {
    secret = await providerProfileStore().getSecret(obj.savedId).catch(() => null);
  }
  return fetchProviderModels({
    protocol: preset.protocol,
    endpoint: norm.endpoint,
    secret,
    budgetGuard: getBudgetGuard(),
  });
}

async function handleSaveProvider(raw: unknown) {
  const obj = (raw ?? {}) as Record<string, unknown>;
  if (typeof obj.presetId !== 'string' || typeof obj.model !== 'string') {
    throw new Error('无效的服务商配置参数。');
  }
  const secret = typeof obj.secret === 'string' ? obj.secret : undefined;
  if (secret && secret.length > 512) throw new Error('API Key 长度超出限制。');
  const input: SaveProviderProfileInput = {
    presetId: obj.presetId as SaveProviderProfileInput['presetId'],
    model: obj.model,
    ...(typeof obj.id === 'string' && obj.id ? { id: obj.id } : {}),
    ...(typeof obj.label === 'string' && obj.label ? { label: obj.label } : {}),
    ...(typeof obj.endpoint === 'string' ? { endpoint: obj.endpoint } : {}),
    ...(secret !== undefined ? { secret } : {}),
  };
  return providerProfileStore().saveAndTest(input);
}

ipcMain.handle('providers:catalog', () => API_PROVIDER_CATALOG);
ipcMain.handle('providers:list', () => providerProfileStore().listProfiles());
ipcMain.handle('providers:models', (_e, input: unknown) => handleFetchModels(input));
ipcMain.handle('providers:saveAndTest', (_e, input: unknown) => handleSaveProvider(input));
ipcMain.handle('providers:delete', async (_e, id: unknown) => {
  await providerProfileStore().deleteProfile(typeof id === 'string' ? id : '', (pid) =>
    aiSettingsStore().onProviderProfileDeleted(pid),
  );
  return getGlobalAiView();
});
ipcMain.handle('settings:saveDefaultExecutor', async (_e, id: unknown) => {
  const { channels } = await getVerifiedChannelsForMain();
  await aiSettingsStore().saveDefaultExecutor(id, channels);
  return getGlobalAiView();
});
ipcMain.handle('subscriptions:list', () =>
  subscriptionCliStore().listViews((cliId) => probeSubscriptionCli(cliId)),
);
ipcMain.handle('subscriptions:testAndEnable', async (_e, input: unknown) => {
  const obj = (input ?? {}) as Record<string, unknown>;
  const cliId = typeof obj.cliId === 'string' ? obj.cliId : '';
  const riskAck = obj.riskAck === true;
  const model = typeof obj.model === 'string' ? obj.model : undefined;
  subProbeCache.delete(cliId as SubscriptionCliId);
  return subscriptionCliStore().testAndEnable(
    { cliId, riskAck, ...(model ? { model } : {}) },
    (id) => probeSubscriptionCli(id, { refresh: true }),
  );
});
ipcMain.handle('subscriptions:disable', async (_e, id: unknown) => {
  const cliId = typeof id === 'string' ? id : '';
  if (isSubscriptionCliId(cliId)) subProbeCache.delete(cliId);
  await subscriptionCliStore().disable(cliId, (disabledId) =>
    aiSettingsStore().onSubscriptionDisabled(disabledId),
  );
  return getGlobalAiView();
});

// 单实例（ADR 0005）：第二个实例只唤起已有窗口，不启动，更不会写数据——所有写入都来自同一个主进程。
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const activeWin = windowState.getActiveWindow();
    if (activeWin) {
      if (activeWin.isMinimized()) activeWin.restore();
      activeWin.focus();
    }
  });
  app.whenReady().then(() => {
    createWindow();
    app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
  });
}
// 退出时通过防重入异步清理等待释放预览端口与数据目录租约（附带超时兜底，防止永久挂起）
const willQuit = createWillQuitHandler({
  stopPreviewServers: () => stopAllDemoPreviewServers(),
  closeAll: () => RecordStore.closeAll(),
  quit: () => app.quit(),
  timeoutMs: 5_000,
});
app.on('will-quit', (event) => {
  willQuit.handleWillQuit(event);
});
app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit());
