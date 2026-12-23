import dnsPromises from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';
import {
  CLOUDFLARE_PROJECT_NAME_RE,
  DnsProbeSnapshotSchema,
  type DnsProbeSnapshot,
  type DnsProbeState,
  type DnsRecordGuide,
} from './publish-state.js';

export interface DnsResolverLike {
  resolveCname(hostname: string): Promise<string[]>;
  resolve4(hostname: string): Promise<string[]>;
  resolve6(hostname: string): Promise<string[]>;
}

const DEFAULT_DNS_RESOLVER: DnsResolverLike = {
  resolveCname: (h) => dnsPromises.resolveCname(h),
  resolve4: (h) => dnsPromises.resolve4(h),
  resolve6: (h) => dnsPromises.resolve6(h),
};

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD_RE = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;
const FORBIDDEN_DOMAIN_SUFFIXES = new Set([
  'localhost',
  'local',
  'internal',
  'localdomain',
  'home.arpa',
  'lan',
  'intranet',
  'invalid',
  'test',
  'corp',
  'home',
  'localnet',
]);
const SECOND_LEVEL_CCTLDS = new Set([
  'com.cn',
  'net.cn',
  'org.cn',
  'gov.cn',
  'edu.cn',
  'co.uk',
  'org.uk',
  'com.hk',
  'com.tw',
  'com.sg',
  'com.au',
  'co.jp',
]);

/**
 * 严格校验自定义域名（RFC 1123）：
 * 拒绝协议头、端口、路径、空白字符、IPv4/IPv6 字面量、`localhost` 与 `.local`/`.internal` 等内网保留后缀。
 */
export function validateCustomDomain(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) {
    throw new Error('域名不能为空。');
  }
  if (trimmed.length > 253) {
    throw new Error('域名长度不能超过 253 个字符。');
  }
  if (
    /[\s\r\n\0/?#:@\\]/.test(trimmed) ||
    trimmed.includes('://') ||
    trimmed.startsWith('.') ||
    trimmed.endsWith('.')
  ) {
    throw new Error('域名格式无效：请仅填写纯域名（如 studio.example.com），不要包含 http://、端口或路径。');
  }
  if (net.isIP(trimmed) !== 0 || /^\d+(?:\.\d+)*$/.test(trimmed)) {
    throw new Error('不允许填写 IP 地址，请填写合法的公网域名。');
  }

  const labels = trimmed.split('.');
  if (labels.length < 2) {
    throw new Error('域名格式无效：必须包含有效顶级域名后缀（例如 example.com）。');
  }

  for (const suffix of FORBIDDEN_DOMAIN_SUFFIXES) {
    if (trimmed === suffix || trimmed.endsWith(`.${suffix}`)) {
      throw new Error(`不允许绑定本机或内网保留域名（${trimmed}）。`);
    }
  }

  for (const label of labels) {
    if (!LABEL_RE.test(label)) {
      throw new Error(`域名包含非法标签「${label}」：仅允许字母、数字与非首尾连字符。`);
    }
  }
  const tld = labels[labels.length - 1]!;
  if (!TLD_RE.test(tld)) {
    throw new Error(`域名顶级后缀无效（.${tld}）。`);
  }

  return trimmed;
}

function resolveDnsHostLabel(domain: string): string {
  const labels = domain.split('.');
  const lastTwo = labels.slice(-2).join('.');
  const apexLabelCount = SECOND_LEVEL_CCTLDS.has(lastTwo) ? 3 : 2;
  return labels.length <= apexLabelCount
    ? '@'
    : labels.slice(0, labels.length - apexLabelCount).join('.');
}

/**
 * 为绑定域名生成清晰的 DNS 解析指引表（主机记录、记录类型 CNAME、目标 `<projectName>.pages.dev`）。
 */
export function buildDnsRecordGuide(
  rawDomain: string,
  rawProjectName: string,
): DnsRecordGuide[] {
  const domain = validateCustomDomain(rawDomain);
  const projectName = rawProjectName.trim().toLowerCase();
  if (!CLOUDFLARE_PROJECT_NAME_RE.test(projectName)) {
    throw new Error('Cloudflare Pages 项目名无效，无法生成解析目标。');
  }
  const target = `${projectName}.pages.dev`;
  const host = resolveDnsHostLabel(domain);

  return [
    {
      host,
      type: 'CNAME',
      value: target,
      ttlHint: '自动 / 300 秒',
      note:
        host === '@'
          ? '根域名（@）若部分域名商不支持直接添加 CNAME，请使用其提供的 ALIAS / ANAME / CNAME 拉平功能，或先改用 www 子域名。'
          : `在域名服务商 DNS 控制台添加主机记录「${host}」的 CNAME 解析指向 ${target}。`,
    },
  ];
}

// ───────────────────────── 防 SSRF 私网 / 回环 / 过渡 / 保留 IP 校验 ─────────────────────────

function parseIpv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    if (p.length > 1 && p.startsWith('0')) return null;
    const n = Number(p);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    value = (value * 256 + n) >>> 0;
  }
  return value >>> 0;
}

function isBlockedIpv4Uint32(ip: number): boolean {
  const a = (ip >>> 24) & 0xff;
  const b = (ip >>> 16) & 0xff;
  const c = (ip >>> 8) & 0xff;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 (6to4 relay)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return false;
}

function parseIpv6ToBigInt(rawIp: string): bigint | null {
  // 任何带 %zone 的地址一律视为非法并由外层 fail-closed 拦截
  if (rawIp.includes('%')) return null;
  const lowered = rawIp.toLowerCase();
  if (!lowered.includes(':')) return null;

  const doubleColonParts = lowered.split('::');
  if (doubleColonParts.length > 2) return null;

  const expandSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]!;
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4ToUint32(tok);
        if (v4 === null) return null;
        groups.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        groups.push(parseInt(tok, 16));
      }
    }
    return groups;
  };

  const left = expandSide(doubleColonParts[0]!);
  if (left === null) return null;
  let full: number[];
  if (doubleColonParts.length === 1) {
    if (left.length !== 8) return null;
    full = left;
  } else {
    const right = expandSide(doubleColonParts[1]!);
    if (right === null) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    full = [...left, ...Array<number>(missing).fill(0), ...right];
  }

  let acc = 0n;
  for (const g of full) {
    acc = (acc << 16n) | BigInt(g);
  }
  return acc;
}

/**
 * 判断 IPv4 / IPv6 地址是否命中回环、私网、链路本地、CGNAT、过渡隧道（6to4/Teredo/NAT64）、文档或保留段
 * （fail-closed：非法地址及含 `%zone` 后缀的地址一律拦截）。
 */
export function isBlockedPrivateOrSpecialIp(ip: string): boolean {
  const trimmed = ip.trim();
  if (!trimmed || trimmed.includes('%')) return true;

  const v4 = parseIpv4ToUint32(trimmed);
  if (v4 !== null) {
    return isBlockedIpv4Uint32(v4);
  }

  const v6 = parseIpv6ToBigInt(trimmed);
  if (v6 === null) {
    return true;
  }

  // ::/128 (unspecified) and ::1/128 (loopback)
  if (v6 === 0n || v6 === 1n) return true;
  // IPv4-mapped ::ffff:0:0/96 -> inspect embedded IPv4
  if (v6 >> 32n === 0xffffn) {
    return isBlockedIpv4Uint32(Number(v6 & 0xffffffffn));
  }
  // IPv4-translated ::ffff:0:0:0/96 (RFC 2765) -> block / inspect embedded IPv4
  if (v6 >> 32n === 0xffff0000n) {
    return true;
  }
  // IPv4-compatible ::0:0/96
  if (v6 >> 32n === 0n) {
    return isBlockedIpv4Uint32(Number(v6 & 0xffffffffn));
  }
  // NAT64 well-known prefix 64:ff9b::/96 -> inspect embedded IPv4
  if (v6 >> 32n === 0x0064ff9b0000000000000000n) {
    return isBlockedIpv4Uint32(Number(v6 & 0xffffffffn));
  }
  // Local-Use NAT64 64:ff9b:1::/48 (RFC 8215)
  if (v6 >> 80n === 0x0064ff9b0001n) return true;
  // Discard-Only 100::/64 (RFC 6666)
  if (v6 >> 64n === 0x0100000000000000n) return true;
  // Teredo 2001::/32
  if (v6 >> 96n === 0x20010000n) return true;
  // Benchmarking 2001:2::/48
  if (v6 >> 80n === 0x200100020000n) return true;
  // ORCHID / ORCHIDv2 2001:10::/28 and 2001:20::/28
  if (v6 >> 100n === 0x2001001n || v6 >> 100n === 0x2001002n) return true;
  // Documentation 2001:db8::/32
  if (v6 >> 96n === 0x20010db8n) return true;
  // 6to4 2002::/16 (embeds arbitrary IPv4)
  if (v6 >> 112n === 0x2002n) return true;
  // fc00::/7 (Unique Local Address)
  if (v6 >> 121n === 0x7en) return true;
  // fe80::/10 (Link-Local)
  if (v6 >> 118n === 0x3fan) return true;
  // fec0::/10 (Deprecated Site-Local)
  if (v6 >> 118n === 0x3fbn) return true;
  // ff00::/8 (Multicast)
  if (v6 >> 120n === 0xffn) return true;

  return false;
}

const DNS_STATE_BADGES: Readonly<Record<DnsProbeState, string>> = Object.freeze({
  not_detected: '【未检测到解析】',
  partial_or_propagating: '【已检测到记录，全球节点或 HTTPS 仍在同步中】',
  active: '【解析与 HTTPS 访问已生效】',
});

async function safeResolveList(fn: () => Promise<string[]>): Promise<string[]> {
  try {
    const res = await fn();
    return Array.isArray(res) ? res.map((x) => String(x).trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

interface PinnedIp {
  address: string;
  family: 4 | 6;
}

function toPinnedIp(ip: string): PinnedIp | null {
  const family = net.isIP(ip);
  if (family === 4 || family === 6) {
    return { address: ip, family };
  }
  return null;
}

/**
 * 连接级 IP 钉死的默认 HTTPS HEAD 探测器：
 * 通过 `node:https` 自定义 `lookup` 回调直接连接已通过 SSRF 校验的公网 IP，
 * 同时保留 TLS SNI（`servername: domain`）与证书主机名验证、不跟随重定向，
 * 从传输层彻底根除 DNS Rebinding 与 `/etc/hosts` 分歧风险。
 */
async function probeHttpsPinnedIp(
  domain: string,
  pinned: PinnedIp,
  timeoutMs: number,
): Promise<{ reachable: boolean; statusCode: number | null }> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (reachable: boolean, statusCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ reachable, statusCode });
    };

    const pinnedLookup: net.LookupFunction = (_hostname, options, callback) => {
      const wantsAll =
        typeof options === 'object' &&
        options !== null &&
        (options as { all?: boolean }).all === true;
      if (wantsAll) {
        callback(null, [{ address: pinned.address, family: pinned.family }]);
      } else {
        callback(null, pinned.address, pinned.family);
      }
    };

    const req = https.request(
      {
        host: domain,
        port: 443,
        path: '/',
        method: 'HEAD',
        servername: domain,
        headers: { Host: domain },
        lookup: pinnedLookup,
      },
      (res) => {
        const code = res.statusCode ?? null;
        res.resume();
        finish(code !== null && code >= 200 && code < 400, code);
      },
    );

    const timer = setTimeout(() => {
      req.destroy(new Error('HTTPS probe timeout'));
      finish(false, null);
    }, Math.max(500, timeoutMs));

    req.on('error', () => {
      finish(false, null);
    });
    req.end();
  });
}

export interface ProbeDomainDnsOptions {
  domain: string;
  projectName: string;
  checkHttps?: boolean;
  timeoutMs?: number;
  dnsResolver?: DnsResolverLike;
  fetchFn?: typeof fetch;
  now?: Date;
}

/**
 * 域名与 DNS / HTTPS 真实三态探测器（PRD §2.1 & §3.6）：
 * - 默认调用 `node:dns/promises` 查询真实 CNAME / A / AAAA 记录；
 * - 发起 HTTPS 探测前严格 Fail-Closed：必须拿到至少 1 个公网 IP 且全部解析结果均无私网/回环/过渡段，
 *   默认连接级钉死已校验公网 IP（`node:https` + 自定义 `lookup` + SNI + 无重定向 + 超时中止）；
 * - 如实输出三态：`not_detected` / `partial_or_propagating` / `active`，严禁任何虚假百分比，
 *   且不为未指向目标的旧网站 A/AAAA 记录误报 `active`。
 */
export async function probeDomainDns(
  opts: ProbeDomainDnsOptions,
): Promise<DnsProbeSnapshot> {
  const domain = validateCustomDomain(opts.domain);
  const projectName = opts.projectName.trim().toLowerCase();
  if (!CLOUDFLARE_PROJECT_NAME_RE.test(projectName)) {
    throw new Error('Cloudflare Pages 项目名无效，无法执行 DNS 探测。');
  }
  const expectedTarget = `${projectName}.pages.dev`;
  const recordsGuide = buildDnsRecordGuide(domain, projectName);
  const isApexDomain = resolveDnsHostLabel(domain) === '@';
  const resolver = opts.dnsResolver ?? DEFAULT_DNS_RESOLVER;
  const checkHttps = opts.checkHttps !== false;
  const timeoutMs = opts.timeoutMs ?? 6_000;
  const checkedAt = (opts.now ?? new Date()).toISOString();

  const [rawCnames, rawV4, rawV6] = await Promise.all([
    safeResolveList(() => resolver.resolveCname(domain)),
    safeResolveList(() => resolver.resolve4(domain)),
    safeResolveList(() => resolver.resolve6(domain)),
  ]);

  const observedCnames = [
    ...new Set(rawCnames.map((c) => c.toLowerCase().replace(/\.$/, '')).filter(Boolean)),
  ].slice(0, 20);
  const observedAddresses = [...new Set([...rawV4, ...rawV6])].slice(0, 32);

  if (observedAddresses.some((ip) => isBlockedPrivateOrSpecialIp(ip))) {
    return DnsProbeSnapshotSchema.parse({
      domain,
      expectedTarget,
      state: 'not_detected',
      stateBadge: DNS_STATE_BADGES.not_detected,
      plainExplanation:
        '检测到当前域名解析指向本机回环或内网保留地址，已按安全策略拦截对外 HTTPS 探测，请检查域名 DNS 记录是否指向 Cloudflare Pages 公网目标。',
      observedCnames,
      observedAddresses,
      httpsChecked: false,
      httpsReachable: null,
      httpsStatusCode: null,
      ssrfBlockedReason: '解析结果命中本机回环或内网保留 IP 段，已阻止发起对外 HTTPS 请求。',
      checkedAt,
      recordsGuide,
    });
  }

  const cnameMatchesTarget = observedCnames.includes(expectedTarget);
  const hasWrongCname = observedCnames.length > 0 && !cnameMatchesTarget;
  const hasPublicAddresses = observedAddresses.length > 0;

  if (!cnameMatchesTarget && !hasPublicAddresses && !hasWrongCname) {
    return DnsProbeSnapshotSchema.parse({
      domain,
      expectedTarget,
      state: 'not_detected',
      stateBadge: DNS_STATE_BADGES.not_detected,
      plainExplanation: `当前尚未检测到 ${domain} 的公开 DNS 解析记录，请按下方解析指引表在域名服务商后台添加 CNAME 记录指向 ${expectedTarget} 后稍候重试。`,
      observedCnames,
      observedAddresses,
      httpsChecked: false,
      httpsReachable: null,
      httpsStatusCode: null,
      ssrfBlockedReason: null,
      checkedAt,
      recordsGuide,
    });
  }

  if (hasWrongCname) {
    return DnsProbeSnapshotSchema.parse({
      domain,
      expectedTarget,
      state: 'partial_or_propagating',
      stateBadge: DNS_STATE_BADGES.partial_or_propagating,
      plainExplanation: `已检测到 ${domain} 的 CNAME 记录指向 ${observedCnames.join('、')}，尚未指向目标 ${expectedTarget}；若刚修改解析，请等待域名商同步完成后重新探测。`,
      observedCnames,
      observedAddresses,
      httpsChecked: false,
      httpsReachable: null,
      httpsStatusCode: null,
      ssrfBlockedReason: null,
      checkedAt,
      recordsGuide,
    });
  }

  // 非根域名未观测到指向 expectedTarget 的 CNAME 时，绝不为旧站 A/AAAA 误报 active
  if (!isApexDomain && !cnameMatchesTarget) {
    return DnsProbeSnapshotSchema.parse({
      domain,
      expectedTarget,
      state: 'partial_or_propagating',
      stateBadge: DNS_STATE_BADGES.partial_or_propagating,
      plainExplanation: `已检测到 ${domain} 存在 A/AAAA 记录，但尚未检测到指向 ${expectedTarget} 的 CNAME 记录（可能仍指向旧站点或同步中），请核对解析记录后重新探测。`,
      observedCnames,
      observedAddresses,
      httpsChecked: false,
      httpsReachable: null,
      httpsStatusCode: null,
      ssrfBlockedReason: null,
      checkedAt,
      recordsGuide,
    });
  }

  // 解析 expectedTarget 的公网 IP：既用于 CNAME 复核与 Fail-Closed IP 钉死，也用于根域名 CNAME 拉平归属核验
  let targetIps: string[] = [];
  if (observedAddresses.length === 0 || (isApexDomain && !cnameMatchesTarget)) {
    const [targetV4, targetV6] = await Promise.all([
      safeResolveList(() => resolver.resolve4(expectedTarget)),
      safeResolveList(() => resolver.resolve6(expectedTarget)),
    ]);
    targetIps = [...new Set([...targetV4, ...targetV6])];
    if (targetIps.some((ip) => isBlockedPrivateOrSpecialIp(ip))) {
      return DnsProbeSnapshotSchema.parse({
        domain,
        expectedTarget,
        state: 'not_detected',
        stateBadge: DNS_STATE_BADGES.not_detected,
        plainExplanation:
          '目标解析结果命中本机回环或内网保留地址，已按安全策略拦截对外 HTTPS 探测。',
        observedCnames,
        observedAddresses,
        httpsChecked: false,
        httpsReachable: null,
        httpsStatusCode: null,
        ssrfBlockedReason: 'CNAME 目标解析命中本机回环或内网保留 IP 段，已阻止对外请求。',
        checkedAt,
        recordsGuide,
      });
    }
  }

  // 根域名仅存在 A/AAAA 记录时，必须核实至少一个 IP 与 expectedTarget 一致，防止为旧站点误报 active
  if (isApexDomain && !cnameMatchesTarget) {
    const targetIpSet = new Set(targetIps);
    const apexMatchesTarget = observedAddresses.some((ip) => targetIpSet.has(ip));
    if (!apexMatchesTarget) {
      return DnsProbeSnapshotSchema.parse({
        domain,
        expectedTarget,
        state: 'partial_or_propagating',
        stateBadge: DNS_STATE_BADGES.partial_or_propagating,
        plainExplanation: `已检测到根域名 ${domain} 的 A/AAAA 记录，但尚未与目标 ${expectedTarget} 节点一致（可能仍指向旧托管商或正在全球同步），暂不判定为已生效。`,
        observedCnames,
        observedAddresses,
        httpsChecked: false,
        httpsReachable: null,
        httpsStatusCode: null,
        ssrfBlockedReason: null,
        checkedAt,
        recordsGuide,
      });
    }
  }

  if (!checkHttps) {
    return DnsProbeSnapshotSchema.parse({
      domain,
      expectedTarget,
      state: 'partial_or_propagating',
      stateBadge: DNS_STATE_BADGES.partial_or_propagating,
      plainExplanation: `已检测到 ${domain} 指向 ${expectedTarget} 的 DNS 解析记录，本次未执行 HTTPS 握手连通性探测，建议开启 HTTPS 探测确认证书与访问完全生效。`,
      observedCnames,
      observedAddresses,
      httpsChecked: false,
      httpsReachable: null,
      httpsStatusCode: null,
      ssrfBlockedReason: null,
      checkedAt,
      recordsGuide,
    });
  }

  // 严格 Fail-Closed：发起 HTTPS 探测前必须拿到至少 1 个合法且已通过 SSRF 校验的公网 IP
  const candidateIps = (observedAddresses.length > 0 ? observedAddresses : targetIps)
    .filter((ip) => !isBlockedPrivateOrSpecialIp(ip))
    .map(toPinnedIp)
    .filter((p): p is PinnedIp => p !== null);

  if (candidateIps.length === 0) {
    return DnsProbeSnapshotSchema.parse({
      domain,
      expectedTarget,
      state: 'partial_or_propagating',
      stateBadge: DNS_STATE_BADGES.partial_or_propagating,
      plainExplanation: `已检测到 ${domain} 的 CNAME 记录指向 ${expectedTarget}，但尚未解析到可验证的公网 IP 地址，按安全策略暂不发起 HTTPS 探测，请稍候重试。`,
      observedCnames,
      observedAddresses,
      httpsChecked: false,
      httpsReachable: null,
      httpsStatusCode: null,
      ssrfBlockedReason: null,
      checkedAt,
      recordsGuide,
    });
  }

  let httpsReachable = false;
  let httpsStatusCode: number | null = null;

  if (opts.fetchFn) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(500, timeoutMs));
    try {
      const res = await opts.fetchFn(`https://${domain}/`, {
        method: 'HEAD',
        redirect: 'manual',
        signal: controller.signal,
      });
      httpsStatusCode = res.status;
      httpsReachable = res.status >= 200 && res.status < 400;
    } catch {
      httpsReachable = false;
      httpsStatusCode = null;
    } finally {
      clearTimeout(timer);
    }
  } else {
    const probeRes = await probeHttpsPinnedIp(domain, candidateIps[0]!, timeoutMs);
    httpsReachable = probeRes.reachable;
    httpsStatusCode = probeRes.statusCode;
  }

  if (httpsReachable) {
    return DnsProbeSnapshotSchema.parse({
      domain,
      expectedTarget,
      state: 'active',
      stateBadge: DNS_STATE_BADGES.active,
      plainExplanation: `已检测到 ${domain} 指向 ${expectedTarget} 的公网解析记录，且 HTTPS 访问返回有效响应（HTTP ${httpsStatusCode}），解析与 HTTPS 证书已生效。`,
      observedCnames,
      observedAddresses,
      httpsChecked: true,
      httpsReachable: true,
      httpsStatusCode,
      ssrfBlockedReason: null,
      checkedAt,
      recordsGuide,
    });
  }

  return DnsProbeSnapshotSchema.parse({
    domain,
    expectedTarget,
    state: 'partial_or_propagating',
    stateBadge: DNS_STATE_BADGES.partial_or_propagating,
    plainExplanation: `已检测到 ${domain} 的 DNS 解析记录，但 HTTPS 证书签发或全球边缘节点尚未就绪${httpsStatusCode ? `（HTTP ${httpsStatusCode}）` : ''}，请稍候再次点击刷新探测。`,
    observedCnames,
    observedAddresses,
    httpsChecked: true,
    httpsReachable: false,
    httpsStatusCode,
    ssrfBlockedReason: null,
    checkedAt,
    recordsGuide,
  });
}
