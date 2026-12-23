import { describe, it, expect } from 'vitest';
import {
  APPROVED_EXTERNAL_SERVICES,
  DEEPSEEK_API_ENDPOINT,
  DEEPSEEK_PLATFORM_URL,
  validateApprovedExternalUrl,
} from '../src/renderer/externalServices.js';

describe('外部服务配置与可信来源校验机制', () => {
  it('正确配置批准的外部服务清单（已移除 ChatGPT 网页，仅保留 DeepSeek）', () => {
    expect('chatgpt' in APPROVED_EXTERNAL_SERVICES).toBe(false);
    expect(APPROVED_EXTERNAL_SERVICES.deepseek).toBeDefined();
    expect(DEEPSEEK_PLATFORM_URL).toBe('https://platform.deepseek.com');
    expect(DEEPSEEK_API_ENDPOINT).toBe('https://api.deepseek.com');
  });

  it('合法的官方来源校验通过', () => {
    const validUrls = [
      'https://platform.deepseek.com',
      'https://platform.deepseek.com/api_keys',
      'https://api.deepseek.com',
    ];

    for (const u of validUrls) {
      const res = validateApprovedExternalUrl(u);
      expect(res.ok, `URL ${u} 应该校验通过`).toBe(true);
      expect(res.origin).toBeDefined();
    }
  });

  it('负向测试：非安全协议 (http:, javascript:, file:) 被严格拒绝', () => {
    const rejectedProtocols = [
      'http://chatgpt.com',
      'http://chatgpt.com/test',
      'http://platform.deepseek.com',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'data:text/html,<html></html>',
    ];

    for (const u of rejectedProtocols) {
      const res = validateApprovedExternalUrl(u);
      expect(res.ok, `非安全协议 ${u} 必须被拒绝`).toBe(false);
      expect(res.reason).toMatch(/拒绝不安全协议|URL 格式不合法/);
    }
  });

  it('负向测试：未批准的外部来源 (含已下线的 chatgpt.com 及钓鱼/攻击/第三方) 被严格拒绝', () => {
    const unauthorizedOrigins = [
      'https://chatgpt.com',
      'https://evil.example.com',
      'https://chatgpt.evil.com',
      'https://not-chatgpt.com',
      'https://api.openai.com.attacker.com',
      'https://deepseek.com.evil.com',
      'https://my-proxy.internal:8080',
    ];

    for (const u of unauthorizedOrigins) {
      const res = validateApprovedExternalUrl(u);
      expect(res.ok, `未授权来源 ${u} 必须被拒绝`).toBe(false);
      expect(res.reason).toMatch(/未授权的外部来源/);
    }
  });

  it('异常输入：空值、非字符串、非法格式优雅处理', () => {
    // @ts-ignore
    expect(validateApprovedExternalUrl(null).ok).toBe(false);
    // @ts-ignore
    expect(validateApprovedExternalUrl(undefined).ok).toBe(false);
    expect(validateApprovedExternalUrl('').ok).toBe(false);
    expect(validateApprovedExternalUrl('not-a-valid-url').ok).toBe(false);
  });
});
