import { AppStore, type AppStoreOptions } from '../app/app-store.js';

export type EntryMode = 'novice' | 'pro';

export const ENTRY_MODE_RECORD_ID = 'ui-entry-mode';
export const DEFAULT_ENTRY_MODE: EntryMode = 'novice';

export interface EntryModeState {
  mode: EntryMode;
  updatedAt: string | null;
}

export function isEntryMode(value: unknown): value is EntryMode {
  return value === 'novice' || value === 'pro';
}

/**
 * 默认入口模式偏好（N0 裁决 #5）：
 * - 基于 AppStore（userData，记录 ID `'ui-entry-mode'`）持久化 `'novice' | 'pro'`；
 * - 未设置或损坏回退默认 `'novice'`（新手向导为主入口，专业工作台可一键切换）。
 */
export class EntryModeStore {
  private readonly app: AppStore;

  constructor(dataDir: string, storeOpts: AppStoreOptions = {}) {
    this.app = new AppStore(dataDir, storeOpts);
  }

  async getState(): Promise<EntryModeState> {
    const rec = await this.app.read(ENTRY_MODE_RECORD_ID);
    const mode: EntryMode = rec?.mode === 'pro' ? 'pro' : DEFAULT_ENTRY_MODE;
    const updatedAt = typeof rec?.updatedAt === 'string' && rec.updatedAt.trim() ? rec.updatedAt : null;
    return { mode, updatedAt };
  }

  async getMode(): Promise<EntryMode> {
    return (await this.getState()).mode;
  }

  async setMode(rawMode: unknown, now: Date = new Date()): Promise<EntryMode> {
    if (!isEntryMode(rawMode)) {
      throw new Error('无效的入口模式：仅支持 novice 或 pro。');
    }
    const iso = now.toISOString();
    const saved = await this.app.update(
      ENTRY_MODE_RECORD_ID,
      { mode: DEFAULT_ENTRY_MODE, updatedAt: iso },
      () => ({ mode: rawMode, updatedAt: iso }),
      'ui-entry-mode-update',
    );
    return saved.mode === 'pro' ? 'pro' : DEFAULT_ENTRY_MODE;
  }
}
