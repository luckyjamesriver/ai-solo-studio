import { supportsVisionRecognition } from '../env/runtime-tiers.js';
import type { ApiProviderPreset } from '../executor/api/catalog.js';
import { isSubscriptionCliId, type SubscriptionCliId } from '../executor/cli/subscriptions.js';
import type { StandaloneSandboxStatus } from '../executor/sandbox/index.js';
import { AppStore, type AppStoreOptions } from './app-store.js';
import { PROVIDER_PROFILE_ID_RE, type ProviderProfileView } from './provider-profiles.js';
import type { SubscriptionCliView } from './subscription-clis.js';

export type AiChannelId = 'codex' | `api:${string}` | `sub:${SubscriptionCliId}` | 'unset';
export type ConcreteAiChannelId = Exclude<AiChannelId, 'unset'>;
export type ChiefRoleChoice = AiChannelId;
export type ReviewerRoleChoice = AiChannelId | 'none';
export type ProjectRoleMode = 'global' | 'custom';
export type ExecutorChoice = AiChannelId;

export interface VerifiedAiChannel {
  id: ConcreteAiChannelId;
  label: string;
  kind: 'codex' | 'api' | 'subscription';
  canThink: boolean;
  canExecute: boolean;
  cliId?: SubscriptionCliId;
  presetId?: string;
  presetName?: string;
  model?: string;
  endpointOrigin?: string;
  officialEndpoint: boolean;
  isolationSummary?: string;
  riskAcknowledgedAt?: string;
}

/** 兼容旧命名：指向统一通道池中的可用条目（执行者入口应过滤 `canExecute === true`）。 */
export type VerifiedExecutorOption = VerifiedAiChannel;

export interface EffectiveExecutorResult {
  source: 'project' | 'global';
  sourceLabel: string;
  id: string;
  label: string;
  problem: string | null;
}

export interface ProjectExecutorConfig {
  mode: ProjectRoleMode;
  executor: string;
}

export interface GlobalAiRoles {
  chief: AiChannelId;
  reviewer: AiChannelId | 'none';
}

export interface ProjectAiRolesConfig {
  mode: ProjectRoleMode;
  chief: ChiefRoleChoice;
  reviewer: ReviewerRoleChoice;
}

export interface ExplicitChiefSelection {
  /** 用户是否已主动在当前项目或全局设置中持久化保存了首席通道（严格区分于未保存时的系统默认 'codex'） */
  explicitlySaved: boolean;
  source: 'project' | 'global' | 'none';
  chief: ChiefRoleChoice;
}

export type AuthorizedVisionChannelDecision =
  | { kind: 'api'; profileId: string }
  | { kind: 'codex' };

export interface EffectiveRolesResult {
  source: 'project' | 'global';
  sourceLabel: string;
  chief: ChiefRoleChoice;
  reviewer: ReviewerRoleChoice;
  chiefLabel: string;
  reviewerLabel: string;
  sameAi: boolean;
  single: boolean;
  problem: string | null;
}

export interface GlobalAiSettingsView {
  codex: {
    available: boolean;
    statusLabel: string;
    detail: string;
  };
  roles: GlobalAiRoles;
  sameAiNotice: string | null;
  executorPresets?: readonly ApiProviderPreset[];
  providerProfiles?: ProviderProfileView[];
  subscriptionClis?: SubscriptionCliView[];
  verifiedChannels?: VerifiedAiChannel[];
  verifiedExecutors?: VerifiedAiChannel[];
  defaultExecutor?: string;
  executorProblem?: string | null;
  standaloneSandbox?: StandaloneSandboxStatus;
}

export interface ProjectRolesView {
  mode: ProjectRoleMode;
  chief: ChiefRoleChoice;
  reviewer: ReviewerRoleChoice;
  globalRoles: GlobalAiRoles;
  effective: EffectiveRolesResult;
  codexAvailable: boolean;
  sameAiNotice: string | null;
  executorMode?: ProjectRoleMode;
  projectExecutor?: string;
  effectiveExecutor?: EffectiveExecutorResult;
  verifiedChannels?: VerifiedAiChannel[];
  verifiedExecutors?: VerifiedAiChannel[];
}

export const DEFAULT_GLOBAL_AI_ROLES: GlobalAiRoles = {
  chief: 'codex',
  reviewer: 'none',
};

const GLOBAL_ROLES_RECORD_ID = 'ai-roles';
const PROJECT_ROLES_RECORD_ID = 'project-ai-roles';

export function isConcreteChannelId(raw: unknown): raw is ConcreteAiChannelId {
  if (typeof raw !== 'string') return false;
  if (raw === 'codex') return true;
  if (raw.startsWith('api:')) return PROVIDER_PROFILE_ID_RE.test(raw.slice(4));
  if (raw.startsWith('sub:')) return isSubscriptionCliId(raw.slice(4));
  return false;
}

export function channelDisplayName(
  id: ChiefRoleChoice | ReviewerRoleChoice,
  channels: readonly VerifiedAiChannel[] = [],
): string {
  if (id === 'none') return '不复核';
  if (id === 'unset') return '未设置';
  const hit = channels.find((c) => c.id === id);
  if (hit) return hit.label;
  if (id === 'codex') return 'Codex（本机）';
  return id;
}

export function buildSameAiNotice(
  chief: ChiefRoleChoice,
  reviewer: ReviewerRoleChoice,
  channels: readonly VerifiedAiChannel[] = [],
): string | null {
  if (chief !== 'unset' && reviewer !== 'none' && reviewer !== 'unset' && chief === reviewer) {
    const label = channelDisplayName(chief, channels);
    return `「首席」与「复核」都选择了 ${label}：由于不是两个独立的 AI，讨论将按单思考者模式运行，并标记「未经独立评审」。`;
  }
  return null;
}

function parseChief(raw: unknown, allowUnset: boolean): ChiefRoleChoice {
  if (isConcreteChannelId(raw)) return raw;
  if (raw === 'claude') return 'unset';
  if (allowUnset && raw === 'unset') return 'unset';
  return 'codex';
}

function parseReviewer(raw: unknown, allowUnset: boolean): ReviewerRoleChoice {
  if (raw === 'none') return 'none';
  if (isConcreteChannelId(raw)) return raw;
  if (raw === 'claude') return 'unset';
  if (allowUnset && raw === 'unset') return 'unset';
  return 'none';
}

function assertThinkChannelReady(
  roleLabel: string,
  choice: ConcreteAiChannelId,
  channels: readonly VerifiedAiChannel[],
): void {
  const hit = channels.find((c) => c.id === choice);
  if (!hit || !hit.canThink) {
    if (choice === 'codex') {
      throw new Error(`角色「${roleLabel}」所选 Codex 尚未接入或未登录，请先在终端完成 Codex 登录后再保存。`);
    }
    if (choice.startsWith('sub:')) {
      throw new Error(`角色「${roleLabel}」所选本机订阅 CLI 尚未确认风险并启用，请先在通道池完成启用后再保存。`);
    }
    throw new Error(`角色「${roleLabel}」所选 AI 通道尚未连接测试通过或已不可用，请先在下方通道池配置并测试后再保存。`);
  }
}

/**
 * 全局 AI 角色配置与项目级角色覆盖存储（userData AppStore）。
 * - 所有已验证可用的 AI（Codex、API 通道、已启用订阅 CLI）统一纳入通道池，均可自由分配给首席/复核/执行；
 * - 选了未就绪的通道不允许保存；
 * - 删除 API 配置或停用订阅 CLI 后，全局及各项目中引用该通道的首席、复核、执行统一安全回退为 `unset`。
 */
export class AiSettingsStore {
  private readonly app: AppStore;

  constructor(dataDir: string, storeOpts: AppStoreOptions = {}) {
    this.app = new AppStore(dataDir, storeOpts);
  }

  async getGlobalRoles(): Promise<GlobalAiRoles> {
    const raw = await this.app.read(GLOBAL_ROLES_RECORD_ID);
    if (!raw) return { ...DEFAULT_GLOBAL_AI_ROLES };
    return {
      chief: parseChief(raw.chief, true),
      reviewer: parseReviewer(raw.reviewer, true),
    };
  }

  /**
   * APP-47：查询用户是否真正主动保存过项目级或全局首席通道选择。
   * 当持久化记录不存在时严格返回 `{ explicitlySaved: false, source: 'none', chief: 'unset' }`，
   * 绝不把系统默认 `DEFAULT_GLOBAL_AI_ROLES.chief === 'codex'` 冒充为用户显式选择的图片外发通道。
   */
  async getExplicitChiefSelection(projectRoot?: string): Promise<ExplicitChiefSelection> {
    if (projectRoot) {
      const rawProj = await this.app.read(PROJECT_ROLES_RECORD_ID);
      const projects = rawProj?.projects;
      if (projects && typeof projects === 'object' && !Array.isArray(projects)) {
        const hit = (projects as Record<string, unknown>)[projectRoot];
        if (hit && typeof hit === 'object' && !Array.isArray(hit)) {
          const entry = hit as Record<string, unknown>;
          if (entry.mode === 'custom') {
            return {
              explicitlySaved: true,
              source: 'project',
              chief: isConcreteChannelId(entry.chief) ? entry.chief : 'unset',
            };
          }
        }
      }
    }
    const rawGlobal = await this.app.read(GLOBAL_ROLES_RECORD_ID);
    if (!rawGlobal) {
      return {
        explicitlySaved: false,
        source: 'none',
        chief: 'unset',
      };
    }
    return {
      explicitlySaved: true,
      source: 'global',
      chief: isConcreteChannelId(rawGlobal.chief) ? rawGlobal.chief : 'unset',
    };
  }

  async saveGlobalRoles(
    input: { chief: unknown; reviewer: unknown },
    channels: readonly VerifiedAiChannel[],
  ): Promise<GlobalAiRoles> {
    if (!isConcreteChannelId(input.chief)) {
      throw new Error('请先为默认「首席」选择一个已接入且可用的 AI 通道。');
    }
    if (input.reviewer !== 'none' && !isConcreteChannelId(input.reviewer)) {
      throw new Error('请先为默认「复核」选择一个已接入且可用的 AI 通道，或选择「不复核」。');
    }
    assertThinkChannelReady('首席', input.chief, channels);
    if (input.reviewer !== 'none') {
      assertThinkChannelReady('复核', input.reviewer, channels);
    }

    const next: GlobalAiRoles = {
      chief: input.chief,
      reviewer: input.reviewer,
    };
    await this.app.update(
      GLOBAL_ROLES_RECORD_ID,
      {},
      () => ({ ...next, updatedAt: new Date().toISOString() }),
      'ai-roles-save',
    );
    return next;
  }

  private async readProjectMap(): Promise<Record<string, ProjectAiRolesConfig>> {
    const raw = await this.app.read(PROJECT_ROLES_RECORD_ID);
    const projects = raw?.projects;
    if (!projects || typeof projects !== 'object' || Array.isArray(projects)) return {};
    const out: Record<string, ProjectAiRolesConfig> = {};
    for (const [key, val] of Object.entries(projects as Record<string, unknown>)) {
      if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
      const v = val as Record<string, unknown>;
      out[key] = {
        mode: v.mode === 'custom' ? 'custom' : 'global',
        chief: parseChief(v.chief, true),
        reviewer: parseReviewer(v.reviewer, true),
      };
    }
    return out;
  }

  async getProjectRoles(projectRoot: string): Promise<ProjectAiRolesConfig> {
    const map = await this.readProjectMap();
    const hit = map[projectRoot];
    if (hit) return hit;
    const global = await this.getGlobalRoles();
    return {
      mode: 'global',
      chief: global.chief,
      reviewer: global.reviewer,
    };
  }

  async saveProjectRoles(
    projectRoot: string,
    input: { mode: unknown; chief?: unknown; reviewer?: unknown },
    channels: readonly VerifiedAiChannel[],
  ): Promise<ProjectAiRolesConfig> {
    if (input.mode !== 'global' && input.mode !== 'custom') {
      throw new Error('无效的角色来源设置，请选择「跟随全局设置」或「本项目单独设置」。');
    }

    const prev = await this.getProjectRoles(projectRoot);
    let chief: ChiefRoleChoice = prev.chief;
    let reviewer: ReviewerRoleChoice = prev.reviewer;

    if (input.mode === 'custom') {
      if (!isConcreteChannelId(input.chief)) {
        throw new Error('请为本项目的「首席」选择一个已接入且可用的 AI 通道。');
      }
      if (input.reviewer !== 'none' && !isConcreteChannelId(input.reviewer)) {
        throw new Error('请为本项目的「复核」选择一个已接入且可用的 AI 通道，或选择「不复核」。');
      }
      assertThinkChannelReady('首席', input.chief, channels);
      if (input.reviewer !== 'none') {
        assertThinkChannelReady('复核', input.reviewer, channels);
      }
      chief = input.chief;
      reviewer = input.reviewer;
    }

    const next: ProjectAiRolesConfig = {
      mode: input.mode,
      chief,
      reviewer,
    };
    await this.app.update(
      PROJECT_ROLES_RECORD_ID,
      {},
      (cur) => ({
        projects: {
          ...((cur.projects && typeof cur.projects === 'object' && !Array.isArray(cur.projects)
            ? cur.projects
            : {}) as Record<string, unknown>),
          [projectRoot]: next,
        },
      }),
      'project-ai-roles-save',
    );
    return next;
  }

  /** 将历史记录中的 `'claude'` 角色平滑映射为新的 `api:<profileId>` 或 `'unset'`，并清理旧 `claudeModel` 字段。 */
  async migrateLegacyClaudeRoles(replacementChannelId: AiChannelId): Promise<void> {
    const rawGlobal = await this.app.read(GLOBAL_ROLES_RECORD_ID);
    if (
      rawGlobal &&
      (rawGlobal.chief === 'claude' || rawGlobal.reviewer === 'claude' || 'claudeModel' in rawGlobal)
    ) {
      const nextChief = rawGlobal.chief === 'claude' ? replacementChannelId : parseChief(rawGlobal.chief, true);
      const nextReviewer =
        rawGlobal.reviewer === 'claude' ? replacementChannelId : parseReviewer(rawGlobal.reviewer, true);
      await this.app.update(
        GLOBAL_ROLES_RECORD_ID,
        {},
        () => ({
          chief: nextChief,
          reviewer: nextReviewer,
          updatedAt: new Date().toISOString(),
        }),
        'ai-roles-migrate-claude',
      );
    }

    const rawProj = await this.app.read(PROJECT_ROLES_RECORD_ID);
    const projects = rawProj?.projects;
    if (projects && typeof projects === 'object' && !Array.isArray(projects)) {
      let changed = false;
      const nextMap: Record<string, ProjectAiRolesConfig> = {};
      for (const [proj, val] of Object.entries(projects as Record<string, unknown>)) {
        if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
        const v = val as Record<string, unknown>;
        if (v.chief === 'claude' || v.reviewer === 'claude') {
          changed = true;
          nextMap[proj] = {
            mode: v.mode === 'custom' ? 'custom' : 'global',
            chief: v.chief === 'claude' ? replacementChannelId : parseChief(v.chief, true),
            reviewer: v.reviewer === 'claude' ? replacementChannelId : parseReviewer(v.reviewer, true),
          };
        } else {
          nextMap[proj] = {
            mode: v.mode === 'custom' ? 'custom' : 'global',
            chief: parseChief(v.chief, true),
            reviewer: parseReviewer(v.reviewer, true),
          };
        }
      }
      if (changed) {
        await this.app.update(
          PROJECT_ROLES_RECORD_ID,
          {},
          () => ({ projects: nextMap }),
          'project-ai-roles-migrate-claude',
        );
      }
    }
  }

  /** 删除 API Profile 或停用订阅 CLI 时调用：全局及各项目中引用该通道的首席、复核、执行统一回退为 `unset`。 */
  async onChannelRemoved(channelId: string): Promise<void> {
    const global = await this.getGlobalRoles();
    if (global.chief === channelId || global.reviewer === channelId) {
      await this.app.update(
        GLOBAL_ROLES_RECORD_ID,
        {},
        () => ({
          chief: global.chief === channelId ? 'unset' : global.chief,
          reviewer: global.reviewer === channelId ? 'unset' : global.reviewer,
          updatedAt: new Date().toISOString(),
        }),
        'ai-roles-channel-removed',
      );
    }

    const projMap = await this.readProjectMap();
    let rolesChanged = false;
    const nextRolesMap: Record<string, ProjectAiRolesConfig> = {};
    for (const [proj, cfg] of Object.entries(projMap)) {
      if (cfg.chief === channelId || cfg.reviewer === channelId) {
        rolesChanged = true;
        nextRolesMap[proj] = {
          mode: cfg.mode,
          chief: cfg.chief === channelId ? 'unset' : cfg.chief,
          reviewer: cfg.reviewer === channelId ? 'unset' : cfg.reviewer,
        };
      } else {
        nextRolesMap[proj] = cfg;
      }
    }
    if (rolesChanged) {
      await this.app.update(
        PROJECT_ROLES_RECORD_ID,
        {},
        () => ({ projects: nextRolesMap }),
        'project-ai-roles-channel-removed',
      );
    }

    const defExec = await this.getDefaultExecutor();
    if (defExec === channelId) {
      await this.app.update(
        'ai-executor',
        {},
        () => ({ executor: 'unset', updatedAt: new Date().toISOString() }),
        'ai-executor-channel-removed',
      );
    }

    const execMap = await this.readProjectExecutorMap();
    let execChanged = false;
    const nextExecMap: Record<string, ProjectExecutorConfig> = {};
    for (const [k, v] of Object.entries(execMap)) {
      if (v.mode === 'custom' && v.executor === channelId) {
        execChanged = true;
        nextExecMap[k] = { mode: 'custom', executor: 'unset' };
      } else {
        nextExecMap[k] = v;
      }
    }
    if (execChanged) {
      await this.app.update(
        'project-ai-executors',
        {},
        () => ({ projects: nextExecMap }),
        'project-ai-executor-channel-removed',
      );
    }
  }

  /** 当某条 API 服务商配置被删除后，引用它的全局/项目首席、复核与执行者统一回退为 unset。 */
  async onProviderProfileDeleted(profileId: string): Promise<void> {
    await this.onChannelRemoved(`api:${profileId}`);
  }

  /** 当某条本机订阅 CLI 执行者被停用后，引用它的全局/项目首席、复核与执行者统一回退为 unset。 */
  async onSubscriptionDisabled(cliId: SubscriptionCliId): Promise<void> {
    await this.onChannelRemoved(`sub:${cliId}`);
  }

  /** 按「项目设置 → 全局设置」解析当前项目讨论应使用的角色与问题提示。 */
  async resolveEffectiveRoles(
    projectRoot: string,
    channels?: readonly VerifiedAiChannel[],
  ): Promise<EffectiveRolesResult> {
    const [global, project] = await Promise.all([
      this.getGlobalRoles(),
      this.getProjectRoles(projectRoot),
    ]);
    const useProject = project.mode === 'custom';
    const chief = useProject ? project.chief : global.chief;
    const reviewer = useProject ? project.reviewer : global.reviewer;
    const sameAi = chief !== 'unset' && reviewer !== 'none' && reviewer !== 'unset' && chief === reviewer;
    const single = sameAi || reviewer === 'none';

    let problem: string | null = null;
    if (chief === 'unset') {
      problem = '「首席」角色已回退为「未设置」（原 AI 通道已删除或停用），请先在「设置 → AI 与角色」重新指定。';
    } else if (reviewer === 'unset') {
      problem = '「复核」角色已回退为「未设置」（原 AI 通道已删除或停用），请先在「设置 → AI 与角色」重新指定或改为「不复核」。';
    } else if (channels) {
      const chiefHit = channels.find((c) => c.id === chief && c.canThink);
      if (!chiefHit) {
        problem = `当前「首席」角色（${channelDisplayName(chief, channels)}）尚未就绪或不可用，请前往「设置 → AI 与角色」检查后再开始讨论。`;
      } else if (reviewer !== 'none') {
        const reviewerHit = channels.find((c) => c.id === reviewer && c.canThink);
        if (!reviewerHit) {
          problem = `当前「复核」角色（${channelDisplayName(reviewer, channels)}）尚未就绪或不可用，请前往「设置 → AI 与角色」检查或改为「不复核」。`;
        }
      }
    }

    return {
      source: useProject ? 'project' : 'global',
      sourceLabel: useProject ? '本项目单独设置' : '跟随全局设置',
      chief,
      reviewer,
      chiefLabel: channelDisplayName(chief, channels),
      reviewerLabel: channelDisplayName(reviewer, channels),
      sameAi,
      single,
      problem,
    };
  }

  async getDefaultExecutor(): Promise<string> {
    const raw = await this.app.read('ai-executor');
    if (raw && typeof raw.executor === 'string' && raw.executor.trim()) {
      return raw.executor.trim();
    }
    return 'codex';
  }

  async saveDefaultExecutor(
    executorId: unknown,
    channels: readonly VerifiedAiChannel[],
  ): Promise<string> {
    if (typeof executorId !== 'string' || !executorId.trim()) {
      throw new Error('请选择一个已验证的执行者。');
    }
    const id = executorId.trim();
    const verified = channels.filter((c) => c.canExecute);
    if (!verified.some((v) => v.id === id)) {
      throw new Error(
        id === 'codex'
          ? 'Codex 尚未就绪（未安装或未登录），请先在终端登录 Codex 或选用已测通的 API 执行者。'
          : id.startsWith('sub:')
            ? '所选本机订阅 CLI 尚未确认风险说明并启用（或未安装/未登录），请先在下方「本机 CLI 工具」完成启用后再设为执行者。'
            : '所选 API 通道尚未通过连接测试或不支持工具调用（Tool Calling），暂不能担任执行者。',
      );
    }
    await this.app.update('ai-executor', {}, () => ({ executor: id, updatedAt: new Date().toISOString() }), 'ai-executor-save');
    return id;
  }

  private async readProjectExecutorMap(): Promise<Record<string, ProjectExecutorConfig>> {
    const raw = await this.app.read('project-ai-executors');
    const projects = raw?.projects;
    if (!projects || typeof projects !== 'object' || Array.isArray(projects)) return {};
    const out: Record<string, ProjectExecutorConfig> = {};
    for (const [k, v] of Object.entries(projects as Record<string, unknown>)) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
      const cfg = v as Record<string, unknown>;
      out[k] = {
        mode: cfg.mode === 'custom' ? 'custom' : 'global',
        executor: typeof cfg.executor === 'string' && cfg.executor.trim() ? cfg.executor.trim() : 'codex',
      };
    }
    return out;
  }

  async getProjectExecutor(projectRoot: string): Promise<ProjectExecutorConfig> {
    const map = await this.readProjectExecutorMap();
    if (map[projectRoot]) return map[projectRoot]!;
    return { mode: 'global', executor: await this.getDefaultExecutor() };
  }

  async saveProjectExecutor(
    projectRoot: string,
    mode: unknown,
    executorId: unknown,
    channels: readonly VerifiedAiChannel[],
  ): Promise<ProjectExecutorConfig> {
    if (mode !== 'global' && mode !== 'custom') {
      throw new Error('无效的执行者来源设置，请选择「跟随全局设置」或「本项目单独设置」。');
    }
    let nextExec = await this.getDefaultExecutor();
    if (mode === 'custom') {
      if (typeof executorId !== 'string' || !executorId.trim()) {
        throw new Error('请为本项目选择一个已通过连接测试的执行者。');
      }
      nextExec = executorId.trim();
      if (!channels.some((v) => v.id === nextExec && v.canExecute)) {
        throw new Error('所选执行者尚未通过工具调用连接测试或已不可用，不能指定为本项目执行者。');
      }
    }
    const next: ProjectExecutorConfig = { mode, executor: nextExec };
    await this.app.update(
      'project-ai-executors',
      {},
      (cur) => ({
        projects: {
          ...((cur.projects && typeof cur.projects === 'object' && !Array.isArray(cur.projects)
            ? cur.projects
            : {}) as Record<string, unknown>),
          [projectRoot]: next,
        },
      }),
      'project-ai-executor-save',
    );
    return next;
  }

  async resolveEffectiveExecutor(
    projectRoot: string,
    channels: readonly VerifiedAiChannel[],
  ): Promise<EffectiveExecutorResult> {
    const [def, proj] = await Promise.all([this.getDefaultExecutor(), this.getProjectExecutor(projectRoot)]);
    const useProj = proj.mode === 'custom';
    const id = useProj ? proj.executor : def;
    const hit = channels.find((v) => v.id === id && v.canExecute);
    const label = hit?.label ?? (id === 'codex' ? 'Codex' : id === 'unset' ? '未设置' : id);
    let problem: string | null = null;
    if (id === 'unset') {
      problem = '执行者已回退为「未设置」（原配置已删除或已停用），请先在设置中重新指定执行者。';
    } else if (!hit) {
      problem = `当前选定的执行者（${label}）尚未就绪或未通过工具调用连接测试，请前往「设置 → AI 与角色」检查后再开工。`;
    }
    return {
      source: useProj ? 'project' : 'global',
      sourceLabel: useProj ? '本项目单独设置' : '跟随全局设置',
      id,
      label,
      problem,
    };
  }
}

/** 构造统一 AI 通道池：所有已验证可用 API 通道（含 chat-only）、就绪 Codex、已启用订阅 CLI 均入池。 */
export function buildVerifiedAiChannels(
  codexAvailable: boolean,
  profiles: ProviderProfileView[],
  subscriptions: SubscriptionCliView[] = [],
): VerifiedAiChannel[] {
  const out: VerifiedAiChannel[] = [];
  if (codexAvailable) {
    out.push({
      id: 'codex',
      label: 'Codex（本机）',
      kind: 'codex',
      canThink: true,
      canExecute: true,
      officialEndpoint: true,
    });
  }
  for (const p of profiles) {
    if (!p.configured || !p.available) continue;
    out.push({
      id: `api:${p.id}`,
      label: `${p.label}（API）`,
      kind: 'api',
      canThink: true,
      canExecute: p.executorReady,
      presetId: p.presetId,
      presetName: p.presetName,
      model: p.model,
      endpointOrigin: p.endpointOrigin,
      officialEndpoint: p.officialEndpoint,
    });
  }
  for (const s of subscriptions) {
    if (!s.executorReady) continue;
    out.push({
      id: `sub:${s.id}`,
      label: s.model ? `${s.name} · ${s.model}（本机订阅）` : s.displayName,
      kind: 'subscription',
      canThink: true,
      canExecute: true,
      cliId: s.id,
      model: s.model || undefined,
      officialEndpoint: true,
      isolationSummary: s.isolationHonesty,
      riskAcknowledgedAt: s.riskAcknowledgedAt ?? undefined,
    });
  }
  return out;
}

/** 兼容入口：返回统一通道池中具备执行能力的通道列表（`canExecute === true`）。 */
export function buildVerifiedExecutorOptions(
  codexAvailable: boolean,
  profiles: ProviderProfileView[],
  subscriptions: SubscriptionCliView[] = [],
): VerifiedAiChannel[] {
  return buildVerifiedAiChannels(codexAvailable, profiles, subscriptions).filter((c) => c.canExecute);
}

/**
 * APP-47 / M08：图片多模态识图通道显式选择与可用性裁决（唯一事实源）：
 * - 必须使用用户明确选择并已通过连接测试验证的通道；
 * - 严禁在从未保存首席设置、首席为 unset、或已配置 API 不可用（`available === false`）时隐式回退默认 Codex 或其他未选通道；
 * - 已选或唯一已测通的纯文本 API 继续返回 M08 纯文本不支持识图提示。
 */
export function resolveAuthorizedVisionChannel(opts: {
  profiles: readonly ProviderProfileView[];
  explicitChief: ExplicitChiefSelection;
  codexAvailable: boolean;
}): AuthorizedVisionChannelDecision {
  const configuredProfiles = opts.profiles.filter((p) => p.configured !== false);

  if (opts.explicitChief.explicitlySaved) {
    const choice = opts.explicitChief.chief;
    if (choice === 'unset') {
      throw new Error(
        '当前首席 AI 通道为「未设置」，无法发起图片识别。请先在「设置 → AI 与角色」明确选择并验证支持识图的多模态通道后再试。',
      );
    }
    if (choice.startsWith('api:')) {
      const profileId = choice.slice(4);
      const hit = configuredProfiles.find((p) => p.id === profileId);
      if (!hit) {
        throw new Error(
          '当前已选定的 API 识图通道不存在或已被移除，系统禁止隐式回退到其他未选通道；请在「设置 → AI 与角色」重新选择并保存。',
        );
      }
      if (!hit.available) {
        throw new Error(
          `当前已选定的模型通道「${hit.label}（${hit.model}）」连接不可用或尚未通过连接测试，系统禁止隐式回退到默认 Codex 或其他通道；请先修复连接或主动切换其他可用识图通道。`,
        );
      }
      if (!supportsVisionRecognition(hit.presetId, hit.model)) {
        throw new Error(
          `当前已连接的模型「${hit.label}（${hit.model}）」仅支持文字生成，不支持图片多模态识别（Vision）。请在「设置 → AI 与角色」连接支持识图的多模态模型（如 Gemini 2.5 Flash、GPT-4o-mini 或 Claude Sonnet）后再试，系统不会将照片发往纯文本接口或伪造识图结果。`,
        );
      }
      return { kind: 'api', profileId: hit.id };
    }
    if (choice === 'codex') {
      if (!opts.codexAvailable) {
        throw new Error(
          '你选定的 Codex（本机）通道当前未就绪或未登录，系统禁止隐式回退到其他未选通道；请先完成 Codex 登录或主动切换其他可用多模态模型。',
        );
      }
      return { kind: 'codex' };
    }
    throw new Error(
      '当前选定的本机订阅 CLI 通道不支持受控结构化图片识别，请在「设置 → AI 与角色」主动切换支持识图的多模态 API 模型或已就绪的 Codex 通道。',
    );
  }

  // 用户尚未保存首席角色记录（explicitlySaved === false）：绝不隐式回退默认 Codex！
  const unavailableApi = configuredProfiles.find((p) => !p.available);
  if (unavailableApi) {
    throw new Error(
      `已配置的模型通道「${unavailableApi.label}（${unavailableApi.model}）」当前连接不可用或未通过连接测试，系统禁止隐式回退默认 Codex 或其他未选通道；请先在「设置 → AI 与角色」修复连接或明确选定可用识图通道并保存。`,
    );
  }

  const visionReady = configuredProfiles.filter(
    (p) => p.available && supportsVisionRecognition(p.presetId, p.model),
  );
  if (visionReady.length === 1) {
    return { kind: 'api', profileId: visionReady[0]!.id };
  }
  if (visionReady.length > 1) {
    throw new Error(
      '检测到多个可用的多模态 API 通道，请先在「设置 → AI 与角色」明确选定要用于识图的首席通道并保存，系统不会自动猜测通道。',
    );
  }

  const textOnly = configuredProfiles.find((p) => p.available);
  if (textOnly) {
    throw new Error(
      `当前已连接的模型「${textOnly.label}（${textOnly.model}）」仅支持文字生成，不支持图片多模态识别（Vision）。请在「设置 → AI 与角色」连接支持识图的多模态模型（如 Gemini 2.5 Flash、GPT-4o-mini 或 Claude Sonnet）后再试，系统不会将照片发往纯文本接口或伪造识图结果。`,
    );
  }

  throw new Error(
    '当前尚未明确选择图片多模态识别（Vision）通道。请在「设置 → AI 与角色」连接并选定支持识图的多模态模型（或明确保存启用本机 Codex 作为首席通道）后再试，系统禁止在未保存通道选择时隐式调用默认通道。',
  );
}
