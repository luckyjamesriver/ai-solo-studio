import crypto from 'node:crypto';
import path from 'node:path';
import { AppStore, type AppStoreOptions } from '../app/app-store.js';
import type { SecretVault } from '../app/secret-vault.js';
import {
  CLOUDFLARE_ACCOUNT_ID_RE,
  CLOUDFLARE_DEPLOYMENT_ID_RE,
  CLOUDFLARE_PROJECT_NAME_RE,
  validatePublishCloudflareConfigInput,
  type PublishCloudflareConfigInput,
} from './publish-state.js';
import type { StaticBundleEntry } from './static-zip.js';

/** 唯一硬编码官方 Cloudflare API 基址，严禁从外部传入或覆盖 endpoint */
export const CLOUDFLARE_API_BASE = 'https://api.cloudflare.com/client/v4';

const CF_CONFIG_RECORD_ID = 'cloudflare-pages-config';
const CF_SECRET_RECORD_ID = 'cloudflare-pages-secret';

export interface CloudflareCredentials {
  accountId: string;
  projectName: string;
  apiToken: string;
}

export interface CloudflareConfigView {
  configured: boolean;
  available: boolean;
  hasToken: boolean;
  tokenLast4: string | null;
  accountId: string;
  projectName: string;
  verifiedAt: string | null;
  unavailableReason: string | null;
}

export type SaveCloudflareConfigResult =
  | { ok: true; config: CloudflareConfigView; message: string }
  | { ok: false; message: string };

export interface CloudflareEnsureProjectResult {
  projectName: string;
  subdomain: string;
  created: boolean;
}

export type CloudflareDeploymentStageStatus =
  | 'success'
  | 'active'
  | 'idle'
  | 'queued'
  | 'failure'
  | 'canceled'
  | 'unknown';

export type CloudflareDeploymentOutcome = 'succeeded' | 'in_progress' | 'accepted';

export class CloudflareDeploymentFailedError extends Error {
  constructor(
    message: string,
    readonly deploymentId: string,
    readonly stageName: string,
    readonly stageStatus: CloudflareDeploymentStageStatus,
  ) {
    super(message);
    this.name = 'CloudflareDeploymentFailedError';
  }
}

export class CloudflareDeploymentPendingError extends Error {
  constructor(
    message: string,
    readonly deploymentId: string,
    readonly deploymentDomain: string,
    readonly stageName: string,
    readonly stageStatus: CloudflareDeploymentStageStatus,
    readonly outcome: 'in_progress' | 'accepted',
  ) {
    super(message);
    this.name = 'CloudflareDeploymentPendingError';
  }
}

export interface CloudflareDeployResult {
  deploymentId: string;
  deploymentDomain: string;
  projectName: string;
  stageName: string;
  stageStatus: CloudflareDeploymentStageStatus;
  deploymentOutcome: CloudflareDeploymentOutcome;
}

export interface CloudflareRollbackResult {
  deploymentId: string;
  deploymentDomain: string;
  projectName: string;
}

interface StoredCloudflareConfig {
  accountId: string;
  projectName: string;
  hasToken: boolean;
  tokenLast4: string | null;
  verifiedAt: string | null;
  updatedAt: string;
}

/**
 * 强脱敏函数：从任何错误消息、HTTP 响应摘录中彻底抹除 Cloudflare Bearer Token 原文及其 URL 编码变体。
 */
export function redactCloudflareToken(
  message: string,
  tokens?: string | null | readonly (string | null | undefined)[],
): string {
  let out = message || '请求 Cloudflare Pages 接口失败。';
  const tokenList = Array.isArray(tokens) ? tokens : [tokens];
  for (const token of tokenList) {
    if (typeof token === 'string' && token.length >= 6) {
      out = out.split(token).join('[REDACTED_TOKEN]');
      const encoded = encodeURIComponent(token);
      if (encoded !== token) {
        out = out.split(encoded).join('[REDACTED_TOKEN]');
      }
    }
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED_TOKEN]');
  out = out.replace(
    /("?(?:api[_-]?token|authorization|token|secret|jwt)"?\s*[:=]\s*["']?)([A-Za-z0-9._~+/=-]{12,})(["']?)/gi,
    '$1[REDACTED_TOKEN]$3',
  );
  return out.slice(0, 600);
}

function assertValidCredentials(creds: CloudflareCredentials): void {
  if (!CLOUDFLARE_ACCOUNT_ID_RE.test(creds.accountId)) {
    throw new Error('Cloudflare Account ID 格式无效。');
  }
  if (!CLOUDFLARE_PROJECT_NAME_RE.test(creds.projectName)) {
    throw new Error('Cloudflare Pages 项目名格式无效。');
  }
  if (!creds.apiToken || creds.apiToken.length < 16 || /[\s\r\n\0]/.test(creds.apiToken)) {
    throw new Error('Cloudflare API Token 无效。');
  }
}

function extractSafeHostname(rawUrl: unknown, fallbackHost: string): string {
  if (typeof rawUrl === 'string' && rawUrl.trim()) {
    try {
      const parsed = new URL(rawUrl.trim());
      if (parsed.protocol === 'https:' && parsed.hostname) {
        return parsed.hostname.toLowerCase();
      }
    } catch {
      // fall through
    }
  }
  return fallbackHost;
}

/**
 * Cloudflare Pages 官方 Direct Upload 资产哈希：
 * `blake3/sha256` 32 位十六进制摘要（基于 base64 内容与扩展名），用作 `/pages/assets/*` 与 `manifest` 资产键。
 */
function computeCloudflareAssetKey(entry: StaticBundleEntry): string {
  const ext = path.extname(entry.relativePath).replace(/^\./, '').toLowerCase();
  const b64 = entry.content.toString('base64');
  return crypto.createHash('sha256').update(`${b64}${ext}`).digest('hex').slice(0, 32);
}

interface CloudflareApiEnvelope<T> {
  success?: boolean;
  result?: T;
  errors?: { code?: number; message?: string }[];
}

export interface CloudflarePagesClientOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  /** 当部署处于 active/queued/idle 时轮询状态查询间隔（毫秒，默认 1500；测试可设为 0） */
  pollIntervalMs?: number;
  /** 轮询最大次数（默认 6；0 表示不轮询） */
  maxPollAttempts?: number;
}

interface CloudflareDeploymentStagePayload {
  name?: string;
  status?: string;
}

interface CloudflareDeploymentPayload {
  id?: string;
  url?: string;
  aliases?: string[];
  latest_stage?: CloudflareDeploymentStagePayload;
  stages?: CloudflareDeploymentStagePayload[];
}

function normalizeStageStatus(raw: unknown): CloudflareDeploymentStageStatus {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (
    s === 'success' ||
    s === 'active' ||
    s === 'idle' ||
    s === 'queued' ||
    s === 'failure' ||
    s === 'canceled'
  ) {
    return s;
  }
  if (s === 'failed' || s === 'error') return 'failure';
  if (s === 'cancelled') return 'canceled';
  return 'unknown';
}

function evaluateDeploymentPayload(payload: CloudflareDeploymentPayload | undefined): {
  outcome: 'succeeded' | 'failed' | 'in_progress' | 'accepted';
  stageName: string;
  stageStatus: CloudflareDeploymentStageStatus;
} {
  const stages = Array.isArray(payload?.stages) ? payload.stages : [];
  const latest = payload?.latest_stage;

  // 1. 任何阶段或 latest_stage 出现 failure / canceled 立即判定失败
  const latestStatus = normalizeStageStatus(latest?.status);
  const latestName = (typeof latest?.name === 'string' && latest.name.trim()) || 'deploy';
  if (latestStatus === 'failure' || latestStatus === 'canceled') {
    return { outcome: 'failed', stageName: latestName, stageStatus: latestStatus };
  }
  for (const st of stages) {
    const s = normalizeStageStatus(st?.status);
    if (s === 'failure' || s === 'canceled') {
      return {
        outcome: 'failed',
        stageName: (typeof st?.name === 'string' && st.name.trim()) || latestName,
        stageStatus: s,
      };
    }
  }

  // 2. 只有明确确认 deploy 阶段（或未提供阶段名时的 latest_stage）为 success，且 stages 中 deploy 阶段已成功，才算正式上线成功
  const deployStage = stages.find((st) => st?.name?.trim().toLowerCase() === 'deploy');
  if (deployStage) {
    const ds = normalizeStageStatus(deployStage.status);
    if (ds === 'success') {
      return { outcome: 'succeeded', stageName: 'deploy', stageStatus: 'success' };
    }
    if (ds === 'active' || ds === 'idle' || ds === 'queued') {
      return { outcome: 'in_progress', stageName: 'deploy', stageStatus: ds };
    }
    return { outcome: 'accepted', stageName: 'deploy', stageStatus: ds };
  }

  if (latestStatus === 'success') {
    const lowerName = latestName.toLowerCase();
    if (lowerName === 'deploy' || !latest?.name) {
      return { outcome: 'succeeded', stageName: latestName, stageStatus: 'success' };
    }
    // 前置阶段（如 queued / initialize / clone_repo / build）成功不代表生产已上线
    return { outcome: 'in_progress', stageName: latestName, stageStatus: 'active' };
  }

  if (latestStatus === 'active' || latestStatus === 'idle' || latestStatus === 'queued') {
    return { outcome: 'in_progress', stageName: latestName, stageStatus: latestStatus };
  }

  return { outcome: 'accepted', stageName: latestName, stageStatus: 'unknown' };
}

/**
 * 受控 Cloudflare Pages 官方 API 适配器：
 * - 固定通信官方基址 `https://api.cloudflare.com/client/v4` 并强制 `redirect: 'error'`（杜绝重定向泄露 Bearer 头）；
 * - 按 Cloudflare Pages 官方 Direct Upload 协议执行：`upload-token` → `check-missing` → `upload` → `upsert-hashes` → `deployments(manifest)`；
 * - 严格核验 `latest_stage` 与 `stages` 部署状态：失败/取消直接报错，处理中轮询确认，未确认生产上线成功绝不伪造成功；
 * - 一切异常消息均经 `redactCloudflareToken` 脱敏，绝不回显 API Token 或短期上传 JWT。
 */
export class CloudflarePagesClient {
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly maxPollAttempts: number;

  constructor(opts: CloudflarePagesClientOptions = {}) {
    this.fetchFn = opts.fetchFn ?? globalThis.fetch;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.pollIntervalMs = opts.pollIntervalMs ?? 1_500;
    this.maxPollAttempts = opts.maxPollAttempts ?? 6;
  }

  private async requestJson<T>(
    apiPath: string,
    bearerToken: string,
    init: { method: 'GET' | 'POST'; body?: string | FormData; contentType?: string },
    extraSecretsToRedact: readonly string[] = [],
  ): Promise<{ status: number; data: CloudflareApiEnvelope<T> }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1_000, this.timeoutMs));
    const redactList = [bearerToken, ...extraSecretsToRedact];
    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${bearerToken}`,
        Accept: 'application/json',
      };
      if (init.contentType) {
        headers['Content-Type'] = init.contentType;
      }
      const res = await this.fetchFn(`${CLOUDFLARE_API_BASE}${apiPath}`, {
        method: init.method,
        headers,
        redirect: 'error',
        ...(init.body !== undefined ? { body: init.body } : {}),
        signal: controller.signal,
      });
      const text = await res.text();
      let parsed: CloudflareApiEnvelope<T> = {};
      if (text) {
        try {
          parsed = JSON.parse(text) as CloudflareApiEnvelope<T>;
        } catch {
          parsed = { success: false, errors: [{ message: text.slice(0, 200) }] };
        }
      }
      return { status: res.status, data: parsed };
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      throw new Error(redactCloudflareToken(`连接 Cloudflare Pages API 失败：${rawMsg}`, redactList));
    } finally {
      clearTimeout(timer);
    }
  }

  private formatApiError(
    prefix: string,
    status: number,
    data: CloudflareApiEnvelope<unknown>,
    secrets: readonly string[],
  ): Error {
    const firstErr = data.errors?.[0]?.message;
    const detail = firstErr ? `${firstErr}（HTTP ${status}）` : `HTTP ${status}`;
    return new Error(redactCloudflareToken(`${prefix}：${detail}`, secrets));
  }

  async verifyCredentials(
    creds: CloudflareCredentials,
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    assertValidCredentials(creds);
    try {
      const { status, data } = await this.requestJson<unknown[]>(
        `/accounts/${creds.accountId}/pages/projects?per_page=1`,
        creds.apiToken,
        { method: 'GET' },
      );
      if (status >= 200 && status < 300 && data.success === true) {
        return { ok: true };
      }
      const err = this.formatApiError(
        'Cloudflare API Token 或 Account ID 校验失败',
        status,
        data,
        [creds.apiToken],
      );
      return { ok: false, message: err.message };
    } catch (err) {
      return {
        ok: false,
        message: redactCloudflareToken(
          err instanceof Error ? err.message : String(err),
          [creds.apiToken],
        ),
      };
    }
  }

  async ensureProject(creds: CloudflareCredentials): Promise<CloudflareEnsureProjectResult> {
    assertValidCredentials(creds);
    const getRes = await this.requestJson<{ name?: string; subdomain?: string }>(
      `/accounts/${creds.accountId}/pages/projects/${creds.projectName}`,
      creds.apiToken,
      { method: 'GET' },
    );
    if (getRes.status >= 200 && getRes.status < 300 && getRes.data.success === true) {
      return {
        projectName: creds.projectName,
        subdomain: getRes.data.result?.subdomain || `${creds.projectName}.pages.dev`,
        created: false,
      };
    }
    if (getRes.status !== 404) {
      throw this.formatApiError(
        '查询 Cloudflare Pages 项目失败',
        getRes.status,
        getRes.data,
        [creds.apiToken],
      );
    }

    const createRes = await this.requestJson<{ name?: string; subdomain?: string }>(
      `/accounts/${creds.accountId}/pages/projects`,
      creds.apiToken,
      {
        method: 'POST',
        contentType: 'application/json',
        body: JSON.stringify({
          name: creds.projectName,
          production_branch: 'main',
        }),
      },
    );
    if (createRes.status < 200 || createRes.status >= 300 || createRes.data.success !== true) {
      throw this.formatApiError(
        '自动创建 Cloudflare Pages 项目失败',
        createRes.status,
        createRes.data,
        [creds.apiToken],
      );
    }
    return {
      projectName: creds.projectName,
      subdomain: createRes.data.result?.subdomain || `${creds.projectName}.pages.dev`,
      created: true,
    };
  }

  async deployDirectUpload(
    creds: CloudflareCredentials,
    entries: readonly StaticBundleEntry[],
  ): Promise<CloudflareDeployResult> {
    assertValidCredentials(creds);
    if (entries.length === 0) {
      throw new Error('静态产物包为空，无法上传至 Cloudflare Pages。');
    }

    const project = await this.ensureProject(creds);

    // 1. 获取短期 Direct Upload JWT
    const tokenRes = await this.requestJson<{ jwt?: string }>(
      `/accounts/${creds.accountId}/pages/projects/${creds.projectName}/upload-token`,
      creds.apiToken,
      { method: 'GET' },
    );
    const uploadJwt = tokenRes.data.result?.jwt?.trim();
    if (
      tokenRes.status < 200 ||
      tokenRes.status >= 300 ||
      tokenRes.data.success !== true ||
      !uploadJwt
    ) {
      throw this.formatApiError(
        '获取 Cloudflare Pages Direct Upload 临时凭证失败',
        tokenRes.status,
        tokenRes.data,
        [creds.apiToken],
      );
    }

    const secrets = [creds.apiToken, uploadJwt];
    const manifest: Record<string, string> = {};
    const assetsByHash = new Map<
      string,
      { key: string; value: string; metadata: { contentType: string }; base64: true }
    >();

    for (const entry of entries) {
      const normalized = entry.relativePath.replace(/^\/+/, '');
      const hash = computeCloudflareAssetKey(entry);
      manifest[`/${normalized}`] = hash;
      if (!assetsByHash.has(hash)) {
        assetsByHash.set(hash, {
          key: hash,
          value: entry.content.toString('base64'),
          metadata: { contentType: entry.contentType },
          base64: true,
        });
      }
    }
    const allHashes = [...assetsByHash.keys()];

    // 2. 查询缺失资产哈希（/pages/assets/check-missing）
    const checkMissingRes = await this.requestJson<string[]>(
      '/pages/assets/check-missing',
      uploadJwt,
      {
        method: 'POST',
        contentType: 'application/json',
        body: JSON.stringify({ hashes: allHashes }),
      },
      [creds.apiToken],
    );
    if (
      checkMissingRes.status < 200 ||
      checkMissingRes.status >= 300 ||
      checkMissingRes.data.success !== true
    ) {
      throw this.formatApiError(
        '校验 Cloudflare Pages 缺失静态资产失败',
        checkMissingRes.status,
        checkMissingRes.data,
        secrets,
      );
    }
    const missingHashes = Array.isArray(checkMissingRes.data.result)
      ? checkMissingRes.data.result
      : allHashes;

    // 3. 批量上传缺失静态资产（/pages/assets/upload）
    if (missingHashes.length > 0) {
      const payload = missingHashes
        .map((h) => assetsByHash.get(h))
        .filter((a): a is NonNullable<typeof a> => Boolean(a));
      if (payload.length > 0) {
        const uploadRes = await this.requestJson<unknown>(
          '/pages/assets/upload',
          uploadJwt,
          {
            method: 'POST',
            contentType: 'application/json',
            body: JSON.stringify(payload),
          },
          [creds.apiToken],
        );
        if (uploadRes.status < 200 || uploadRes.status >= 300 || uploadRes.data.success !== true) {
          throw this.formatApiError(
            '上传 Cloudflare Pages 静态资产失败',
            uploadRes.status,
            uploadRes.data,
            secrets,
          );
        }
      }
    }

    // 4. 登记全部资产哈希（/pages/assets/upsert-hashes）
    const upsertRes = await this.requestJson<unknown>(
      '/pages/assets/upsert-hashes',
      uploadJwt,
      {
        method: 'POST',
        contentType: 'application/json',
        body: JSON.stringify({ hashes: allHashes }),
      },
      [creds.apiToken],
    );
    if (upsertRes.status < 200 || upsertRes.status >= 300 || upsertRes.data.success !== true) {
      throw this.formatApiError(
        '登记 Cloudflare Pages 静态资产清单失败',
        upsertRes.status,
        upsertRes.data,
        secrets,
      );
    }

    // 5. 提交仅含 manifest 的部署创建请求（/accounts/{accountId}/pages/projects/{projectName}/deployments）
    const form = new FormData();
    form.append('manifest', JSON.stringify(manifest));

    const res = await this.requestJson<CloudflareDeploymentPayload>(
      `/accounts/${creds.accountId}/pages/projects/${creds.projectName}/deployments`,
      creds.apiToken,
      { method: 'POST', body: form },
      [uploadJwt],
    );

    if (res.status < 200 || res.status >= 300 || res.data.success !== true || !res.data.result?.id) {
      throw this.formatApiError('Cloudflare Pages 部署创建失败', res.status, res.data, secrets);
    }

    const deploymentId = res.data.result.id.trim();
    if (!CLOUDFLARE_DEPLOYMENT_ID_RE.test(deploymentId)) {
      throw new Error('Cloudflare Pages 返回了格式异常的部署编号。');
    }

    let latestPayload: CloudflareDeploymentPayload = res.data.result;
    let evaluation = evaluateDeploymentPayload(latestPayload);

    // 若接口已返回失败或取消，立即拒绝登记成功
    if (evaluation.outcome === 'failed') {
      throw new CloudflareDeploymentFailedError(
        `Cloudflare Pages 部署失败（部署编号 ${deploymentId}，阶段 ${evaluation.stageName}，状态 ${evaluation.stageStatus}），未登记为成功发布版本。`,
        deploymentId,
        evaluation.stageName,
        evaluation.stageStatus,
      );
    }

    // 若尚未确认上线成功（active / idle / queued / accepted），轮询官方部署状态接口等待进入终态
    if (evaluation.outcome !== 'succeeded' && this.maxPollAttempts > 0) {
      for (let attempt = 0; attempt < this.maxPollAttempts; attempt++) {
        if (this.pollIntervalMs > 0) {
          await new Promise((r) => setTimeout(r, this.pollIntervalMs));
        }
        const statusRes = await this.requestJson<CloudflareDeploymentPayload>(
          `/accounts/${creds.accountId}/pages/projects/${creds.projectName}/deployments/${deploymentId}`,
          creds.apiToken,
          { method: 'GET' },
          [uploadJwt],
        ).catch(() => null);
        if (!statusRes || statusRes.status < 200 || statusRes.status >= 300 || statusRes.data.success !== true || !statusRes.data.result) {
          break;
        }
        latestPayload = statusRes.data.result;
        evaluation = evaluateDeploymentPayload(latestPayload);
        if (evaluation.outcome === 'failed') {
          throw new CloudflareDeploymentFailedError(
            `Cloudflare Pages 部署失败（部署编号 ${deploymentId}，阶段 ${evaluation.stageName}，状态 ${evaluation.stageStatus}），未登记为成功发布版本。`,
            deploymentId,
            evaluation.stageName,
            evaluation.stageStatus,
          );
        }
        if (evaluation.outcome === 'succeeded') {
          break;
        }
      }
    }

    const deploymentDomain = extractSafeHostname(latestPayload.url, project.subdomain);
    return {
      deploymentId,
      deploymentDomain,
      projectName: creds.projectName,
      stageName: evaluation.stageName,
      stageStatus: evaluation.stageStatus,
      deploymentOutcome: evaluation.outcome,
    };
  }

  async rollbackDeployment(
    creds: CloudflareCredentials,
    deploymentId: string,
  ): Promise<CloudflareRollbackResult> {
    assertValidCredentials(creds);
    const cleanId = deploymentId.trim();
    if (!CLOUDFLARE_DEPLOYMENT_ID_RE.test(cleanId)) {
      throw new Error('无效的 Cloudflare Pages 部署编号。');
    }

    const res = await this.requestJson<CloudflareDeploymentPayload>(
      `/accounts/${creds.accountId}/pages/projects/${creds.projectName}/deployments/${cleanId}/rollback`,
      creds.apiToken,
      { method: 'POST' },
    );
    if (res.status < 200 || res.status >= 300 || res.data.success !== true) {
      throw this.formatApiError(
        'Cloudflare Pages 部署回滚失败',
        res.status,
        res.data,
        [creds.apiToken],
      );
    }

    const activeId = res.data.result?.id?.trim() || cleanId;
    if (!CLOUDFLARE_DEPLOYMENT_ID_RE.test(activeId)) {
      throw new Error('Cloudflare Pages 回滚响应包含非法的部署编号。');
    }
    if (res.data.result) {
      const evaluation = evaluateDeploymentPayload(res.data.result);
      if (evaluation.outcome === 'failed') {
        throw new CloudflareDeploymentFailedError(
          `Cloudflare Pages 部署回滚失败（部署编号 ${activeId}，阶段 ${evaluation.stageName}，状态 ${evaluation.stageStatus}）。`,
          activeId,
          evaluation.stageName,
          evaluation.stageStatus,
        );
      }
    }
    const deploymentDomain = extractSafeHostname(
      res.data.result?.url,
      `${creds.projectName}.pages.dev`,
    );
    return {
      deploymentId: activeId,
      deploymentDomain,
      projectName: creds.projectName,
    };
  }
}

/**
 * 应用级 Cloudflare Pages 加密凭证仓库（存放在 `userData` AppStore，绝不落盘至项目 `.studio/` 或 Git）：
 * - 密钥密文单独存放在 `cloudflare-pages-secret`，强制要求主进程 `SecretVault`（Electron `safeStorage`）可用；
 * - 写操作经内部串行门控（gate）保护，防止双记录并发写入错位；
 * - 对外仅暴露 `hasToken`、`tokenLast4`、`accountId`、`projectName` 等脱敏元数据。
 */
export class CloudflarePagesConfigStore {
  private readonly app: AppStore;
  private gate: Promise<void> = Promise.resolve();

  constructor(
    dataDir: string,
    private readonly vault: SecretVault,
    storeOpts: AppStoreOptions = {},
  ) {
    this.app = new AppStore(dataDir, storeOpts);
  }

  private withGate<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.gate.then(fn, fn);
    this.gate = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async readStoredConfig(): Promise<StoredCloudflareConfig | null> {
    const raw = await this.app.read(CF_CONFIG_RECORD_ID);
    if (!raw || typeof raw.accountId !== 'string' || typeof raw.projectName !== 'string') {
      return null;
    }
    const accountId = raw.accountId.trim().toLowerCase();
    const projectName = raw.projectName.trim().toLowerCase();
    if (!CLOUDFLARE_ACCOUNT_ID_RE.test(accountId) || !CLOUDFLARE_PROJECT_NAME_RE.test(projectName)) {
      return null;
    }
    return {
      accountId,
      projectName,
      hasToken: raw.hasToken === true,
      tokenLast4: typeof raw.tokenLast4 === 'string' ? raw.tokenLast4 : null,
      verifiedAt: typeof raw.verifiedAt === 'string' ? raw.verifiedAt : null,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
    };
  }

  private async readCipher(): Promise<string | null> {
    const raw = await this.app.read(CF_SECRET_RECORD_ID);
    return typeof raw?.cipherB64 === 'string' && raw.cipherB64 ? raw.cipherB64 : null;
  }

  async getView(): Promise<CloudflareConfigView> {
    const [cfg, cipher, vaultAvail] = await Promise.all([
      this.readStoredConfig(),
      this.readCipher(),
      this.vault.isAvailable(),
    ]);
    if (!cfg) {
      return {
        configured: false,
        available: false,
        hasToken: false,
        tokenLast4: null,
        accountId: '',
        projectName: '',
        verifiedAt: null,
        unavailableReason: vaultAvail.ok ? null : (vaultAvail.reason ?? '系统安全加密存储不可用。'),
      };
    }
    const hasToken = cfg.hasToken && Boolean(cipher);
    const configured = hasToken && Boolean(cfg.accountId) && Boolean(cfg.projectName);
    const available = configured && vaultAvail.ok;
    let unavailableReason: string | null = null;
    if (!hasToken) unavailableReason = '已保存的 Cloudflare API Token 密文缺失，请重新输入保存。';
    else if (!vaultAvail.ok) unavailableReason = vaultAvail.reason ?? '系统安全加密存储不可用。';

    return {
      configured,
      available,
      hasToken,
      tokenLast4: hasToken ? cfg.tokenLast4 : null,
      accountId: cfg.accountId,
      projectName: cfg.projectName,
      verifiedAt: cfg.verifiedAt,
      unavailableReason,
    };
  }

  /** 仅主进程与 PublishStore 内部按需即时解密凭证，严禁通过 IPC 返回渲染层。 */
  async getCredentials(projectNameOverride?: string): Promise<CloudflareCredentials> {
    const [cfg, cipher, vaultAvail] = await Promise.all([
      this.readStoredConfig(),
      this.readCipher(),
      this.vault.isAvailable(),
    ]);
    if (!cfg || !cfg.hasToken || !cipher) {
      throw new Error('尚未配置 Cloudflare Pages 部署凭证，请先填写 Account ID、项目名与 API Token。');
    }
    if (!vaultAvail.ok) {
      throw new Error(vaultAvail.reason ?? '当前系统安全加密存储（safeStorage）不可用，无法解密 Cloudflare API Token。');
    }
    let apiToken: string;
    try {
      apiToken = (await this.vault.decrypt(cipher)).trim();
    } catch {
      throw new Error('Cloudflare API Token 解密失败，请重新输入并保存。');
    }
    if (!apiToken) {
      throw new Error('Cloudflare API Token 解密失败，请重新输入并保存。');
    }
    const projectName = projectNameOverride?.trim().toLowerCase() || cfg.projectName;
    if (!CLOUDFLARE_PROJECT_NAME_RE.test(projectName)) {
      throw new Error('Cloudflare Pages 项目名格式无效。');
    }
    return {
      accountId: cfg.accountId,
      projectName,
      apiToken,
    };
  }

  async saveConfig(
    rawInput: unknown,
    opts: { client?: CloudflarePagesClient; fetchFn?: typeof fetch; now?: Date } = {},
  ): Promise<SaveCloudflareConfigResult> {
    let parsed: PublishCloudflareConfigInput;
    try {
      parsed = validatePublishCloudflareConfigInput(rawInput);
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }

    return this.withGate(async () => {
      const avail = await this.vault.isAvailable();
      if (!avail.ok) {
        return {
          ok: false,
          message: avail.reason ?? '当前系统安全加密存储（safeStorage）不可用，拒绝明文保存 Cloudflare API Token。',
        };
      }

      const existingCfg = await this.readStoredConfig();
      const tokenProvided = Boolean(parsed.token);
      let plainToken = parsed.token ?? null;
      if (!plainToken && existingCfg?.hasToken) {
        const existingCipher = await this.readCipher();
        if (existingCipher) {
          try {
            plainToken = (await this.vault.decrypt(existingCipher)).trim() || null;
          } catch {
            return {
              ok: false,
              message: '已保存的 Cloudflare API Token 无法解密（系统密钥环可能已变更），请重新输入 Token。',
            };
          }
        }
      }
      if (!plainToken) {
        return { ok: false, message: '请填写有效的 Cloudflare Pages API Token。' };
      }

      const now = (opts.now ?? new Date()).toISOString();
      const credentialsUnchanged =
        Boolean(existingCfg) &&
        !tokenProvided &&
        existingCfg!.accountId === parsed.accountId &&
        existingCfg!.projectName === parsed.projectName;

      let verifiedAt: string | null = credentialsUnchanged ? (existingCfg?.verifiedAt ?? null) : null;
      if (parsed.verify === true) {
        const client =
          opts.client ?? new CloudflarePagesClient({ ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}) });
        const check = await client.verifyCredentials({
          accountId: parsed.accountId,
          projectName: parsed.projectName,
          apiToken: plainToken,
        });
        if (!check.ok) {
          return { ok: false, message: redactCloudflareToken(check.message, [plainToken]) };
        }
        verifiedAt = now;
      }

      const cipherB64 = await this.vault.encrypt(plainToken);
      if (!cipherB64 || cipherB64 === plainToken) {
        return {
          ok: false,
          message: '加密存储返回了无效密文，已拒绝落盘。',
        };
      }

      const tokenLast4 = plainToken.length > 6 ? plainToken.slice(-4) : '****';

      await this.app.update(
        CF_SECRET_RECORD_ID,
        {},
        () => ({ cipherB64, updatedAt: now }),
        'cloudflare-secret-save',
      );
      await this.app.update(
        CF_CONFIG_RECORD_ID,
        {},
        () => ({
          accountId: parsed.accountId,
          projectName: parsed.projectName,
          hasToken: true,
          tokenLast4,
          verifiedAt,
          updatedAt: now,
        }),
        'cloudflare-config-save',
      );

      const view = await this.getView();
      return {
        ok: true,
        config: view,
        message: parsed.verify
          ? 'Cloudflare Pages 凭证校验通过并已加密保存。'
          : 'Cloudflare Pages 凭证已加密保存。',
      };
    });
  }

  async clearConfig(): Promise<CloudflareConfigView> {
    return this.withGate(async () => {
      const now = new Date().toISOString();
      await this.app.update(CF_SECRET_RECORD_ID, {}, () => ({ clearedAt: now }), 'cloudflare-secret-clear');
      await this.app.update(CF_CONFIG_RECORD_ID, {}, () => ({ clearedAt: now }), 'cloudflare-config-clear');
      return this.getView();
    });
  }
}
