/** 主进程注入的安全加密存储接口（Electron safeStorage），使 core 层保持纯 Node 可测，不直接依赖 electron（ADR 0006）。 */
export interface SecretVault {
  isAvailable(): Promise<{ ok: boolean; reason?: string }>;
  encrypt(plaintext: string): Promise<string>;
  decrypt(ciphertextBase64: string): Promise<string>;
}
