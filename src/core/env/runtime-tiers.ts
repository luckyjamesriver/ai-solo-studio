import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import { findProviderPreset } from '../executor/api/catalog.js';
import type { HealthItem } from './health.js';
import type { ToolLocation } from './path.js';

/**
 * 新手建站模式 N1 三类运行环境体检模型与校验原语（AISS-N1A）：
 * - Type A：App 便携 / 本地基础运行环境（git / node / npm + 磁盘与预览端口探测）
 * - Type B：受控外部 AI CLI 适配器校验契约（SHA-256 常量时间校验 + 平台支持检查）
 * - Type C：云端 API 通道就绪汇总（主选 DeepSeek deepseek-chat，其余归入高级通道）
 *
 * 诚实原则：所有状态均基于真实探测，不可判断必须标 unknown，绝不伪造 pass。
 */

export type CheckState = 'pass' | 'fail' | 'unknown';

export type TypeAToolSource = 'bundled' | 'host' | 'none';

export interface TypeAToolSummary {
  id: 'git' | 'node' | 'npm';
  label: string;
  state: CheckState;
  source: TypeAToolSource;
  version?: string;
  advice?: string;
}

export interface PreviewPortProbeResult {
  range: readonly [number, number];
  availablePort: number | null;
  status: CheckState;
  note: string;
}

export interface SystemDiagnostics {
  platform: NodeJS.Platform;
  arch: string;
  osRelease: string;
  diskFreeBytes: number | null;
  diskStatus: CheckState;
  diskNote: string;
  previewPorts: PreviewPortProbeResult;
}

export interface TypeASummary {
  state: CheckState;
  tools: TypeAToolSummary[];
  system: SystemDiagnostics;
  advice: string[];
}

export type Sha256VerifyResult =
  | { ok: true; actualSha256: string }
  | { ok: false; reason: 'invalid_expected_hash' | 'file_unreadable' | 'hash_mismatch'; actualSha256?: string; message: string };

export interface ExternalCliPlatformSupport {
  supported: boolean;
  state: CheckState;
  platform: string;
  arch: string;
  osRelease: string;
  reason: string;
}

export interface TypeBSummary {
  platformSupport: ExternalCliPlatformSupport;
  sha256VerificationReady: true;
  installedExternalClis: number;
  note: string;
}

export interface PrimaryChannelSummary {
  id: 'deepseek';
  configured: boolean;
  ready: boolean;
  label: string;
  defaultModel: 'deepseek-chat';
}

export interface TypeCSummary {
  state: CheckState;
  primaryChannel: PrimaryChannelSummary;
  readyChannelCount: number;
  advancedConfiguredCount: number;
  note: string;
}

export interface NoviceEnvSummary {
  readyForNovice: boolean;
  primaryChannel: PrimaryChannelSummary;
  tiers: {
    typeA: TypeASummary;
    typeB: TypeBSummary;
    typeC: TypeCSummary;
  };
  guidance: string[];
  checkedAt: string;
}

export interface ProviderProfileBrief {
  presetId: string;
  configured: boolean;
  available: boolean;
  executorReady: boolean;
}

export interface NoviceEnvSummaryInput {
  /** 来自 runHealthCheck 的工具体检项（至少涵盖 git / node / npm） */
  healthItems: readonly HealthItem[];
  /** 来自 ProviderProfileStore.listProfiles() 的已配置 API 通道；若读取失败可传 null 标 unknown */
  providerProfiles: readonly ProviderProfileBrief[] | null;
  /** 可选：当前是否已打开项目（默认 false；无已打开项目时不因项目级 node.compatible=unknown 阻断新手就绪态） */
  projectOpen?: boolean;
  /** 可选：数据目录路径，用于探测磁盘可用空间 */
  dataDir?: string;
  /** 可选：已安装并启用的外部 CLI 数量 */
  installedExternalClis?: number;
  /** 可选：系统信息覆盖（便于测试） */
  platform?: NodeJS.Platform;
  arch?: string;
  osRelease?: string;
  /** 可选：预览端口探测范围（默认 [4321, 4330]） */
  previewPortRange?: readonly [number, number];
  /** 可选：磁盘探测函数注入（便于测试） */
  diskProbe?: (dir: string) => Promise<number | null>;
  /** 可选：预览端口探测函数注入（便于测试） */
  portProbe?: (range: readonly [number, number]) => Promise<PreviewPortProbeResult>;
  now?: Date;
}

const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;
const MIN_FREE_DISK_BYTES = 500 * 1024 * 1024; // 500 MB
const DEFAULT_PREVIEW_PORT_RANGE: readonly [number, number] = [4321, 4330];
const MIN_SUPPORTED_DARWIN_MAJOR = 22; // macOS 13 Ventura+

/**
 * Type B 校验原语：流式计算文件 SHA-256 并使用常量时间比对。
 * - 拒绝非 64 位十六进制期望值（fail-closed）
 * - 大小写规范化后经 crypto.timingSafeEqual 比对
 */
export async function verifySha256File(filePath: string, expectedSha256: string): Promise<Sha256VerifyResult> {
  const normalizedExpected = typeof expectedSha256 === 'string' ? expectedSha256.trim().toLowerCase() : '';
  if (!SHA256_HEX_RE.test(normalizedExpected)) {
    return {
      ok: false,
      reason: 'invalid_expected_hash',
      message: '期望的 SHA-256 校验值格式无效（必须为 64 位十六进制字符），已拒绝放行。',
    };
  }
  if (!filePath || typeof filePath !== 'string') {
    return {
      ok: false,
      reason: 'file_unreadable',
      message: '待校验文件路径无效，无法完成完整性校验。',
    };
  }
  let actualSha256: string;
  try {
    actualSha256 = await new Promise<string>((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      const stream = createReadStream(filePath);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('error', reject);
      stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
    });
  } catch (err) {
    return {
      ok: false,
      reason: 'file_unreadable',
      message: `无法读取待校验文件：${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const actualBuf = Buffer.from(actualSha256, 'hex');
  const expectedBuf = Buffer.from(normalizedExpected, 'hex');
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return {
      ok: false,
      reason: 'hash_mismatch',
      actualSha256,
      message: '文件完整性校验未通过（SHA-256 不匹配），已拦截使用该文件。',
    };
  }
  return { ok: true, actualSha256 };
}

/**
 * Type B 平台支持检查：macOS Apple Silicon 首发支持（macOS 13 / Darwin 22+），
 * 明确拦截不支持的操作系统、架构或过旧系统版本并给出白话说明。
 */
export function checkExternalCliPlatformSupport(
  platform: string,
  arch: string,
  osRelease: string,
): ExternalCliPlatformSupport {
  if (platform === 'darwin') {
    if (arch !== 'arm64') {
      return {
        supported: false,
        state: 'fail',
        platform,
        arch,
        osRelease,
        reason: `当前设备为 Intel Mac（${arch}），新手模式首期优先支持 Apple Silicon（M 系列芯片），外部 CLI 受控下载暂不对此架构开放。`,
      };
    }
    const majorMatch = osRelease.trim().match(/^(\d+)/);
    if (!majorMatch) {
      return {
        supported: false,
        state: 'unknown',
        platform,
        arch,
        osRelease,
        reason: `无法识别当前 macOS 内核版本（${osRelease || '未知'}），为保证安全暂不放行外部 CLI 自动下载。`,
      };
    }
    const darwinMajor = Number(majorMatch[1]);
    if (!Number.isFinite(darwinMajor) || darwinMajor < MIN_SUPPORTED_DARWIN_MAJOR) {
      return {
        supported: false,
        state: 'fail',
        platform,
        arch,
        osRelease,
        reason: `当前 macOS 系统版本过旧（Darwin ${osRelease}），外部 CLI 受控安装需要 macOS 13 及以上版本。`,
      };
    }
    return {
      supported: true,
      state: 'pass',
      platform,
      arch,
      osRelease,
      reason: '当前设备为受支持的 macOS Apple Silicon，可按需受控校验并接入外部 AI CLI。',
    };
  }
  if (platform === 'win32') {
    return {
      supported: false,
      state: 'fail',
      platform,
      arch,
      osRelease,
      reason: 'Windows 平台属于后续规划路线，当前新手模式首期仅在 macOS Apple Silicon 上开放受控 CLI 接入。',
    };
  }
  return {
    supported: false,
    state: 'fail',
    platform,
    arch,
    osRelease,
    reason: `当前系统（${platform}/${arch}）暂未纳入新手模式首期支持范围，仅支持 macOS Apple Silicon。`,
  };
}

async function defaultDiskProbe(dir: string): Promise<number | null> {
  try {
    const stat = await fs.statfs(dir);
    const free = Number(stat.bavail) * Number(stat.bsize);
    return Number.isFinite(free) && free >= 0 ? free : null;
  } catch {
    return null;
  }
}

function tryListenPort(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => {
      server.close(() => resolve(true));
    });
  });
}

async function defaultPortProbe(range: readonly [number, number]): Promise<PreviewPortProbeResult> {
  const [start, end] = range;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1024 || end < start || end > 65535) {
    return {
      range,
      availablePort: null,
      status: 'unknown',
      note: '本地预览端口范围配置无效，无法完成端口探测。',
    };
  }
  try {
    for (let port = start; port <= end; port++) {
      if (await tryListenPort(port)) {
        return {
          range,
          availablePort: port,
          status: 'pass',
          note: `本机预览端口 ${port} 可用（探测范围 ${start}–${end}）。`,
        };
      }
    }
    return {
      range,
      availablePort: null,
      status: 'fail',
      note: `本机常用预览端口 ${start}–${end} 全部被占用，请关闭占用程序后重试。`,
    };
  } catch {
    return {
      range,
      availablePort: null,
      status: 'unknown',
      note: '无法探测本机预览端口占用状态。',
    };
  }
}

function sourceFromVia(via: ToolLocation['via'] | null | undefined): TypeAToolSource {
  if (via === 'bundled') return 'bundled';
  if (via === 'path' || via === 'fallback') return 'host';
  return 'none';
}

function formatMb(bytes: number): string {
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  return `${Math.floor(bytes / (1024 * 1024))} MB`;
}

/**
 * 汇总三类运行环境，生成面向新手模式 N1 的真实体检摘要。
 * 规则：仅当 git + node + npm 全部 pass 且至少有 1 个可用 AI 通道时 readyForNovice 才为 true。
 */
export async function buildNoviceEnvSummary(input: NoviceEnvSummaryInput): Promise<NoviceEnvSummary> {
  const platform = input.platform ?? process.platform;
  const arch = input.arch ?? process.arch;
  const osRelease = input.osRelease ?? os.release();
  const portRange = input.previewPortRange ?? DEFAULT_PREVIEW_PORT_RANGE;
  const diskDir = input.dataDir ?? os.tmpdir();

  const [diskFreeBytes, previewPorts] = await Promise.all([
    (input.diskProbe ?? defaultDiskProbe)(diskDir),
    (input.portProbe ?? defaultPortProbe)(portRange),
  ]);

  let diskStatus: CheckState;
  let diskNote: string;
  if (diskFreeBytes === null) {
    diskStatus = 'unknown';
    diskNote = '无法读取磁盘剩余空间，请确认数据目录可访问。';
  } else if (diskFreeBytes < MIN_FREE_DISK_BYTES) {
    diskStatus = 'fail';
    diskNote = `当前磁盘可用空间仅剩 ${formatMb(diskFreeBytes)}，建议至少保留 500 MB 以上空间。`;
  } else {
    diskStatus = 'pass';
    diskNote = `磁盘可用空间充足（剩余 ${formatMb(diskFreeBytes)}）。`;
  }

  const requiredIds: ReadonlyArray<'git' | 'node' | 'npm'> = ['git', 'node', 'npm'];
  const labels: Record<'git' | 'node' | 'npm', string> = {
    git: 'Git',
    node: 'Node.js',
    npm: 'npm',
  };
  const projectOpen = input.projectOpen === true;
  const itemById = new Map(input.healthItems.map((item) => [item.id, item]));
  const typeATools: TypeAToolSummary[] = requiredIds.map((id) => {
    const item = itemById.get(id);
    if (!item) {
      return {
        id,
        label: labels[id],
        state: 'unknown',
        source: 'none',
        advice: `尚未完成 ${labels[id]} 检测，请重新运行环境体检。`,
      };
    }
    let state: CheckState = item.overall;
    if (id === 'node' && !projectOpen) {
      const installed = item.layers.installed.state;
      const starts = item.layers.starts.state;
      state =
        installed === 'fail' || starts === 'fail'
          ? 'fail'
          : installed === 'pass' && starts === 'pass'
            ? 'pass'
            : 'unknown';
    }
    return {
      id,
      label: item.label,
      state,
      source: sourceFromVia(item.foundVia),
      ...(item.version ? { version: item.version } : {}),
      ...(item.advice ? { advice: item.advice } : {}),
    };
  });

  const typeAStates: CheckState[] = [...typeATools.map((t) => t.state), diskStatus, previewPorts.status];
  const typeAState: CheckState = typeAStates.includes('fail')
    ? 'fail'
    : typeAStates.includes('unknown')
      ? 'unknown'
      : 'pass';

  const typeAAdvice: string[] = [];
  for (const t of typeATools) {
    if (t.state !== 'pass' && t.advice) typeAAdvice.push(t.advice);
  }
  if (diskStatus !== 'pass') typeAAdvice.push(diskNote);
  if (previewPorts.status !== 'pass') typeAAdvice.push(previewPorts.note);

  const typeA: TypeASummary = {
    state: typeAState,
    tools: typeATools,
    system: {
      platform,
      arch,
      osRelease,
      diskFreeBytes,
      diskStatus,
      diskNote,
      previewPorts,
    },
    advice: typeAAdvice,
  };

  const platformSupport = checkExternalCliPlatformSupport(platform, arch, osRelease);
  const installedExternalClis = Math.max(0, Math.floor(input.installedExternalClis ?? 0));
  const typeB: TypeBSummary = {
    platformSupport,
    sha256VerificationReady: true,
    installedExternalClis,
    note: platformSupport.supported
      ? installedExternalClis > 0
        ? `已启用 ${installedExternalClis} 个受控外部 AI CLI 适配器（均需校验与知情确认）。`
        : '外部 AI CLI 为高级可选项，新手推荐直接使用云端 DeepSeek 通道。'
      : platformSupport.reason,
  };

  const deepseekPreset = findProviderPreset('deepseek');
  const primaryLabel = deepseekPreset ? `${deepseekPreset.name}（deepseek-chat）` : 'DeepSeek（deepseek-chat）';

  let typeC: TypeCSummary;
  if (input.providerProfiles === null) {
    const primaryChannel: PrimaryChannelSummary = {
      id: 'deepseek',
      configured: false,
      ready: false,
      label: primaryLabel,
      defaultModel: 'deepseek-chat',
    };
    typeC = {
      state: 'unknown',
      primaryChannel,
      readyChannelCount: 0,
      advancedConfiguredCount: 0,
      note: '无法读取已保存的云端 AI 通道配置，请稍后重试。',
    };
  } else {
    const deepseekProfiles = input.providerProfiles.filter((p) => p.presetId === 'deepseek');
    const primaryConfigured = deepseekProfiles.some((p) => p.configured && p.available);
    const primaryReady = deepseekProfiles.some((p) => p.configured && p.available && p.executorReady);
    const readyChannelCount = input.providerProfiles.filter(
      (p) => p.configured && p.available && p.executorReady,
    ).length;
    const advancedConfiguredCount = input.providerProfiles.filter(
      (p) => p.presetId !== 'deepseek' && p.configured && p.available,
    ).length;
    const primaryChannel: PrimaryChannelSummary = {
      id: 'deepseek',
      configured: primaryConfigured,
      ready: primaryReady,
      label: primaryLabel,
      defaultModel: 'deepseek-chat',
    };
    const state: CheckState = readyChannelCount > 0 ? 'pass' : 'fail';
    const note = primaryReady
      ? `默认主选通道 ${primaryLabel} 已连接并验证通过${advancedConfiguredCount > 0 ? `（另有 ${advancedConfiguredCount} 个高级通道）` : ''}。`
      : readyChannelCount > 0
        ? `已有 ${readyChannelCount} 个高级云端 AI 通道就绪；你也可随时接入默认推荐的 ${primaryLabel}。`
        : `尚未配置可用的云端 AI 通道，推荐优先接入 ${primaryLabel} 并完成连通测试。`;
    typeC = {
      state,
      primaryChannel,
      readyChannelCount,
      advancedConfiguredCount,
      note,
    };
  }

  const hasReadyAiChannel = typeC.readyChannelCount > 0;
  const readyForNovice = typeA.state === 'pass' && hasReadyAiChannel;

  const guidance: string[] = [];
  if (typeA.state !== 'pass') {
    if (typeA.advice.length > 0) {
      guidance.push(...typeA.advice);
    } else {
      guidance.push(...typeATools.filter((t) => t.state !== 'pass').map((t) => t.advice ?? `请先修复 ${t.label} 运行环境。`));
    }
  }
  if (!hasReadyAiChannel) {
    guidance.push(typeC.note);
  }
  if (readyForNovice && guidance.length === 0) {
    guidance.push('基础运行环境与 AI 通道均已就绪，可以开始新手建站向导。');
  }

  return {
    readyForNovice,
    primaryChannel: typeC.primaryChannel,
    tiers: { typeA, typeB, typeC },
    guidance,
    checkedAt: (input.now ?? new Date()).toISOString(),
  };
}
