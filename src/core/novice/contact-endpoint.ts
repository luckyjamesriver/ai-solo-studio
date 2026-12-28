import net from 'node:net';

export const PLACEHOLDER_DELIVERY_RE = /^(?:tbd|todo|placeholder|待定|待填|未配置|none|null)$/i;
const FORM_ENDPOINT_CANDIDATE_RE = /https:\/\/[^\s<>"'()（）[\]【】,，。;；]+/gi;
const LOCAL_OR_PRIVATE_HOST_RE =
  /^(?:localhost|.*\.localhost|.*\.local|.*\.internal|.*\.home\.arpa|.*\.lan)$/i;
const PLACEHOLDER_ENDPOINT_RE =
  /(?:your[-_]?form[-_]?id|placeholder|xxx{2,}|replace[-_]?me|待填写|待配置)/i;

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!clean || LOCAL_OR_PRIVATE_HOST_RE.test(clean)) return true;
  if (/(?:^|\.)(?:example\.(?:com|org|net)|example|invalid|test)$/.test(clean)) return true;
  const ipVer = net.isIP(clean);
  if (ipVer === 4) {
    const parts = clean.split('.').map(Number);
    const [a = 0, b = 0] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (ipVer === 6) {
    if (clean === '::1' || clean === '::' || clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd') || clean.includes('127.0.0.1')) {
      return true;
    }
    return false;
  }
  return !clean.includes('.');
}

/**
 * 从需求方案配置的「留言接收方式」文本中提取并严格校验可用于真实表单投递的 HTTPS 网关地址：
 * - 必须为 `https://` 协议，禁止内嵌账密凭据、回环/私网地址与占位符；
 * - 仅填写纯文字或邮箱地址（无真实 HTTPS 接口）时返回 `null`，由 Pre-flight 与打包器硬阻断发布。
 */
export function extractValidContactFormEndpoint(rawDelivery: string): string | null {
  const trimmed = rawDelivery.trim();
  if (!trimmed || PLACEHOLDER_DELIVERY_RE.test(trimmed)) return null;
  const matches = trimmed.match(FORM_ENDPOINT_CANDIDATE_RE);
  if (!matches || matches.length === 0) return null;
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;:!?。，；：！？）)]+$/, '');
    if (PLACEHOLDER_ENDPOINT_RE.test(cleaned)) continue;
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol !== 'https:') continue;
      if (parsed.username || parsed.password) continue;
      if (isPrivateOrLoopbackHost(parsed.hostname)) continue;
      return parsed.toString();
    } catch {
      continue;
    }
  }
  return null;
}
