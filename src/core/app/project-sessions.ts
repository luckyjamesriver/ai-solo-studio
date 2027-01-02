import { SerialGate } from '../proc/serial-gate.js';
import { AppStore, type AppStoreOptions } from './app-store.js';
import type { RecentView } from './recent.js';

/**
 * 项目六态生命周期与上次续作位置记忆（A1 · APP-02 / APP-04 / APP-05）：
 * - 存储在 userData 应用记录库（`project-sessions`），按 projectId 严格隔离；
 * - 覆盖“空白、处理中、出错、恢复、待确认、已有版本”六种状态与明确下一步动作；
 * - 严格遵守诚实原则：未经过公网实测部署的项目绝不显示“运行正常”。
 */
export type ProjectLifecycleState =
  | 'blank'
  | 'processing'
  | 'error'
  | 'recovering'
  | 'needs_confirmation'
  | 'has_version';

export type ProjectResumeScreen =
  | 'novice_wizard'
  | 'novice_demo'
  | 'novice_publish'
  | 'project';

export interface ProjectSessionRecord {
  projectId: string;
  entryMode: 'novice' | 'pro';
  lastScreen: ProjectResumeScreen;
  lastWizardStep: 1 | 2 | 3 | 4 | 5 | 6;
  siteName: string;
  siteTypeLabel: string;
  templateName: string | null;
  stateKind: ProjectLifecycleState;
  latestDraftSummary: string;
  latestVerifiedVersion: string | null;
  lastVerifiedAt: string | null;
  onlineDeploymentVerified: boolean;
  errorHint: string | null;
  updatedAt: string;
}

export interface ProjectSessionPatch {
  entryMode?: 'novice' | 'pro';
  lastScreen?: ProjectResumeScreen;
  lastWizardStep?: 1 | 2 | 3 | 4 | 5 | 6;
  siteName?: string;
  siteTypeLabel?: string;
  templateName?: string | null;
  stateKind?: ProjectLifecycleState;
  latestDraftSummary?: string;
  latestVerifiedVersion?: string | null;
  lastVerifiedAt?: string | null;
  onlineDeploymentVerified?: boolean;
  errorHint?: string | null;
}

export interface ProjectResumeCardView {
  projectId: string;
  folderName: string;
  exists: boolean;
  lastOpened: string;
  entryMode: 'novice' | 'pro';
  lastScreen: ProjectResumeScreen;
  lastWizardStep: 1 | 2 | 3 | 4 | 5 | 6;
  siteName: string;
  siteTypeLabel: string;
  templateName: string | null;
  stateKind: ProjectLifecycleState;
  stateBadge: string;
  honestOnlineStatus: string;
  primaryActionLabel: string;
  latestDraftSummary: string;
  latestVerifiedVersion: string | null;
  lastVerifiedAt: string | null;
  errorHint: string | null;
}

const RECORD_ID = 'project-sessions';
const PROJECT_ID_RE = /^[a-zA-Z0-9-]{1,64}$/;

export function describeProjectLifecycleState(
  stateKind: ProjectLifecycleState,
  opts: {
    entryMode: 'novice' | 'pro';
    latestVerifiedVersion?: string | null;
    onlineDeploymentVerified?: boolean;
  },
): {
  stateBadge: string;
  honestOnlineStatus: string;
  primaryActionLabel: string;
} {
  const honestOnlineStatus = opts.onlineDeploymentVerified
    ? '已登记线上部署（外网访问与收信以你本人实测为准）'
    : '本地项目（尚未公开上线）';

  if (opts.entryMode === 'pro') {
    if (stateKind === 'processing') {
      return { stateBadge: '处理中', honestOnlineStatus, primaryActionLabel: '回到专业看板查看进度' };
    }
    if (stateKind === 'error') {
      return { stateBadge: '出错待处理', honestOnlineStatus, primaryActionLabel: '回到专业看板处理问题' };
    }
    if (stateKind === 'recovering') {
      return { stateBadge: '待恢复确认', honestOnlineStatus, primaryActionLabel: '回到专业看板确认恢复' };
    }
    return { stateBadge: '专业工作台项目', honestOnlineStatus, primaryActionLabel: '继续专业工作台项目' };
  }

  switch (stateKind) {
    case 'blank':
      return {
        stateBadge: '空白新站',
        honestOnlineStatus,
        primaryActionLabel: '继续填写建站想法',
      };
    case 'processing':
      return {
        stateBadge: '处理中',
        honestOnlineStatus,
        primaryActionLabel: '查看正在处理的修改',
      };
    case 'error':
      return {
        stateBadge: '出错待处理',
        honestOnlineStatus,
        primaryActionLabel: '查看原因并恢复继续',
      };
    case 'recovering':
      return {
        stateBadge: '待恢复核对',
        honestOnlineStatus,
        primaryActionLabel: '核对上次草稿并继续',
      };
    case 'needs_confirmation':
      return {
        stateBadge: '草稿待确认',
        honestOnlineStatus,
        primaryActionLabel: '继续编辑内容与预览',
      };
    case 'has_version':
      return {
        stateBadge: opts.latestVerifiedVersion
          ? `已有可用版本（${opts.latestVerifiedVersion}）`
          : '已有可用版本',
        honestOnlineStatus,
        primaryActionLabel: '继续预览或准备发布',
      };
  }
}

function clampStep(step: unknown): 1 | 2 | 3 | 4 | 5 | 6 {
  const n = Number(step);
  if (!Number.isInteger(n) || n < 1) return 1;
  if (n > 6) return 6;
  return n as 1 | 2 | 3 | 4 | 5 | 6;
}

function createDefaultSession(projectId: string, folderName: string, nowIso: string): ProjectSessionRecord {
  return {
    projectId,
    entryMode: 'novice',
    lastScreen: 'novice_wizard',
    lastWizardStep: 1,
    siteName: folderName || '未命名新站点',
    siteTypeLabel: '展示站点',
    templateName: null,
    stateKind: 'blank',
    latestDraftSummary: '空白草稿（尚未录入正式内容）',
    latestVerifiedVersion: null,
    lastVerifiedAt: null,
    onlineDeploymentVerified: false,
    errorHint: null,
    updatedAt: nowIso,
  };
}

function normalizeMap(raw: Record<string, unknown> | null): Record<string, ProjectSessionRecord> {
  const out: Record<string, ProjectSessionRecord> = {};
  if (!raw || typeof raw.sessions !== 'object' || raw.sessions === null || Array.isArray(raw.sessions)) {
    return out;
  }
  for (const [k, v] of Object.entries(raw.sessions as Record<string, unknown>)) {
    if (!PROJECT_ID_RE.test(k) || !v || typeof v !== 'object' || Array.isArray(v)) continue;
    const obj = v as Record<string, unknown>;
    const entryMode = obj.entryMode === 'pro' ? 'pro' : 'novice';
    const lastScreen: ProjectResumeScreen =
      obj.lastScreen === 'novice_demo' ||
      obj.lastScreen === 'novice_publish' ||
      obj.lastScreen === 'project'
        ? obj.lastScreen
        : entryMode === 'pro'
          ? 'project'
          : 'novice_wizard';
    const stateKind: ProjectLifecycleState =
      obj.stateKind === 'processing' ||
      obj.stateKind === 'error' ||
      obj.stateKind === 'recovering' ||
      obj.stateKind === 'needs_confirmation' ||
      obj.stateKind === 'has_version'
        ? obj.stateKind
        : 'blank';
    out[k] = {
      projectId: k,
      entryMode,
      lastScreen,
      lastWizardStep: clampStep(obj.lastWizardStep),
      siteName: typeof obj.siteName === 'string' && obj.siteName.trim() ? obj.siteName.trim().slice(0, 120) : k,
      siteTypeLabel:
        typeof obj.siteTypeLabel === 'string' && obj.siteTypeLabel.trim()
          ? obj.siteTypeLabel.trim().slice(0, 60)
          : '展示站点',
      templateName:
        typeof obj.templateName === 'string' && obj.templateName.trim()
          ? obj.templateName.trim().slice(0, 120)
          : null,
      stateKind,
      latestDraftSummary:
        typeof obj.latestDraftSummary === 'string' && obj.latestDraftSummary.trim()
          ? obj.latestDraftSummary.trim().slice(0, 240)
          : '本地草稿',
      latestVerifiedVersion:
        typeof obj.latestVerifiedVersion === 'string' && obj.latestVerifiedVersion.trim()
          ? obj.latestVerifiedVersion.trim().slice(0, 64)
          : null,
      lastVerifiedAt:
        typeof obj.lastVerifiedAt === 'string' && obj.lastVerifiedAt.trim()
          ? obj.lastVerifiedAt.trim().slice(0, 64)
          : null,
      onlineDeploymentVerified: obj.onlineDeploymentVerified === true,
      errorHint:
        typeof obj.errorHint === 'string' && obj.errorHint.trim()
          ? obj.errorHint.trim().slice(0, 240)
          : null,
      updatedAt:
        typeof obj.updatedAt === 'string' && obj.updatedAt.trim()
          ? obj.updatedAt
          : new Date(0).toISOString(),
    };
  }
  return out;
}

export class ProjectSessionStore {
  private readonly app: AppStore;
  private readonly gate = new SerialGate();

  constructor(dir: string, storeOpts: AppStoreOptions = {}) {
    this.app = new AppStore(dir, storeOpts);
  }

  async getSession(projectId: string): Promise<ProjectSessionRecord | null> {
    if (!PROJECT_ID_RE.test(projectId)) return null;
    const all = normalizeMap(await this.app.read(RECORD_ID));
    return all[projectId] ?? null;
  }

  async saveSessionPatch(
    projectId: string,
    patch: ProjectSessionPatch,
    folderNameFallback = '未命名站点',
    now: Date = new Date(),
  ): Promise<ProjectSessionRecord> {
    if (!PROJECT_ID_RE.test(projectId)) {
      throw new Error('无效的项目编号，无法记录续作状态。');
    }
    return this.gate.run(async () => {
      const iso = now.toISOString();
      let updated!: ProjectSessionRecord;
      await this.app.update(
        RECORD_ID,
        { version: 1, sessions: {} },
        (cur) => {
          const map = normalizeMap(cur);
          const prev = map[projectId] ?? createDefaultSession(projectId, folderNameFallback, iso);
          const nextMode = patch.entryMode ?? prev.entryMode;
          const nextScreen =
            patch.lastScreen ??
            (patch.entryMode && patch.entryMode !== prev.entryMode
              ? patch.entryMode === 'pro'
                ? 'project'
                : 'novice_wizard'
              : prev.lastScreen);
          updated = {
            ...prev,
            entryMode: nextMode,
            lastScreen: nextScreen,
            lastWizardStep: patch.lastWizardStep ? clampStep(patch.lastWizardStep) : prev.lastWizardStep,
            siteName:
              patch.siteName !== undefined && patch.siteName.trim()
                ? patch.siteName.trim().slice(0, 120)
                : prev.siteName,
            siteTypeLabel:
              patch.siteTypeLabel !== undefined && patch.siteTypeLabel.trim()
                ? patch.siteTypeLabel.trim().slice(0, 60)
                : prev.siteTypeLabel,
            templateName:
              patch.templateName !== undefined
                ? patch.templateName
                  ? patch.templateName.trim().slice(0, 120)
                  : null
                : prev.templateName,
            stateKind: patch.stateKind ?? prev.stateKind,
            latestDraftSummary:
              patch.latestDraftSummary !== undefined && patch.latestDraftSummary.trim()
                ? patch.latestDraftSummary.trim().slice(0, 240)
                : prev.latestDraftSummary,
            latestVerifiedVersion:
              patch.latestVerifiedVersion !== undefined ? patch.latestVerifiedVersion : prev.latestVerifiedVersion,
            lastVerifiedAt: patch.lastVerifiedAt !== undefined ? patch.lastVerifiedAt : prev.lastVerifiedAt,
            onlineDeploymentVerified:
              patch.onlineDeploymentVerified !== undefined
                ? patch.onlineDeploymentVerified
                : prev.onlineDeploymentVerified,
            errorHint: patch.errorHint !== undefined ? patch.errorHint : prev.errorHint,
            updatedAt: iso,
          };
          return {
            version: 1,
            sessions: {
              ...map,
              [projectId]: updated,
            },
          };
        },
        'project_session_patch',
      );
      return updated;
    });
  }

  async buildResumeCards(recentList: readonly RecentView[]): Promise<ProjectResumeCardView[]> {
    const map = normalizeMap(await this.app.read(RECORD_ID));
    return recentList.map((r) => {
      const saved = map[r.id];
      // 若没有任何新手记录但曾在最近项目出现，默认记忆为历史专业工作台项目（兼容旧项目回归习惯）
      const entryMode = saved?.entryMode ?? 'pro';
      const lastScreen = saved?.lastScreen ?? (entryMode === 'pro' ? 'project' : 'novice_wizard');
      const stateKind: ProjectLifecycleState = !r.exists
        ? 'error'
        : saved?.stateKind ?? (entryMode === 'pro' ? 'needs_confirmation' : 'blank');
      const latestVerifiedVersion = saved?.latestVerifiedVersion ?? null;
      const onlineDeploymentVerified = saved?.onlineDeploymentVerified === true;
      const meta = describeProjectLifecycleState(stateKind, {
        entryMode,
        latestVerifiedVersion,
        onlineDeploymentVerified,
      });
      return {
        projectId: r.id,
        folderName: r.name,
        exists: r.exists,
        lastOpened: r.lastOpened,
        entryMode,
        lastScreen,
        lastWizardStep: saved?.lastWizardStep ?? 1,
        siteName: saved?.siteName || r.name,
        siteTypeLabel: saved?.siteTypeLabel || (entryMode === 'pro' ? '专业开发项目' : '展示站点'),
        templateName: saved?.templateName ?? null,
        stateKind,
        stateBadge: !r.exists ? '文件夹已移动或缺失' : meta.stateBadge,
        honestOnlineStatus: meta.honestOnlineStatus,
        primaryActionLabel: !r.exists ? '重新选择文件夹位置' : meta.primaryActionLabel,
        latestDraftSummary: !r.exists
          ? '原项目文件夹不存在，请确认磁盘是否已挂载或重新打开文件夹'
          : saved?.latestDraftSummary ?? '点击可回到上次工作位置继续',
        latestVerifiedVersion,
        lastVerifiedAt: saved?.lastVerifiedAt ?? null,
        errorHint: !r.exists ? '找不到原文件夹位置' : saved?.errorHint ?? null,
      };
    });
  }
}
