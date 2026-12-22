import type { OpenProjectSummary } from './api.js';
import { COPY } from './copy.js';

export type SidebarActive =
  | { kind: 'workbench' }
  | { kind: 'novice_setup' }
  | { kind: 'project'; projectId: string }
  | { kind: 'settings' }
  | { kind: 'onboarding' }
  | { kind: 'chatgpt_web' };

interface SidebarProps {
  active: SidebarActive;
  collapsed: boolean;
  projects: OpenProjectSummary[];
  needsDecisionCount: number;
  hasAbnormalDecision: boolean;
  onToggleCollapse: () => void;
  onSelectWorkbench: () => void;
  onSelectNoviceSetup?: () => void;
  onSelectProject: (projectId: string) => void;
  onOpenProject: () => void;
  onSelectSettings: () => void;
  onSelectChatGPTWeb?: () => void;
}

/** 侧栏项目角标只计需要用户决定的任务数（不含运行中任务）。 */
export function projectBadgeCount(project: Pick<OpenProjectSummary, 'needsAttentionCount'>): number {
  return project.needsAttentionCount;
}

/** 固定宽度可收起侧栏（UI v2.1 第 1 节，不放尚未实现的额度行）。 */
export function Sidebar({
  active,
  collapsed,
  projects,
  needsDecisionCount,
  hasAbnormalDecision,
  onToggleCollapse,
  onSelectWorkbench,
  onSelectNoviceSetup,
  onSelectProject,
  onOpenProject,
  onSelectSettings,
  onSelectChatGPTWeb,
}: SidebarProps) {
  return (
    <nav
      className={`side${collapsed ? ' collapsed' : ''}`}
      aria-label="主导航"
      data-testid="sidebar"
      data-collapsed={collapsed}
    >
      <button
        type="button"
        className={`nav${active.kind === 'workbench' ? ' on' : ''}`}
        data-testid="nav-workbench"
        aria-label={COPY.navWorkbench}
        title={COPY.navWorkbench}
        onClick={onSelectWorkbench}
      >
        <span className="nav-label">{collapsed ? '待' : COPY.navWorkbench}</span>
        {needsDecisionCount > 0 && (
          <span
            className={hasAbnormalDecision ? 'cntw' : 'cnt'}
            data-testid="workbench-badge"
            data-abnormal={hasAbnormalDecision}
          >
            {needsDecisionCount}
          </span>
        )}
      </button>

      {onSelectNoviceSetup && (
        <button
          type="button"
          className={`nav${active.kind === 'novice_setup' ? ' on' : ''}`}
          data-testid="nav-novice-setup"
          aria-label="新手建站引导"
          title="新手建站引导"
          onClick={onSelectNoviceSetup}
        >
          <span className="nav-label">{collapsed ? '新' : '新手建站引导'}</span>
        </button>
      )}

      {!collapsed && <div className="grp">{COPY.navProjectsGroup}</div>}

      {projects.map((p) => {
        const badgeCount = projectBadgeCount(p);
        const abnormal = p.hasAbnormal || p.manualReviewLocked;
        const isOn = active.kind === 'project' && active.projectId === p.id;
        return (
          <button
            key={p.id}
            type="button"
            className={`nav${isOn ? ' on' : ''}`}
            data-testid={`nav-project-${p.id}`}
            aria-label={p.name}
            title={p.name}
            onClick={() => onSelectProject(p.id)}
          >
            <span className="nav-label">{collapsed ? p.name.slice(0, 1).toUpperCase() : p.name}</span>
            {badgeCount > 0 && (
              <span
                className={abnormal ? 'cntw' : 'cnt'}
                data-testid={`project-badge-${p.id}`}
                data-abnormal={abnormal}
              >
                {badgeCount}
              </span>
            )}
          </button>
        );
      })}

      <button
        type="button"
        className="nav"
        data-testid="nav-open-project"
        aria-label="打开项目文件夹"
        title="打开项目文件夹"
        onClick={onOpenProject}
      >
        <span className="nav-label">
          <span aria-hidden="true">＋</span>
          {!collapsed && ' 打开项目文件夹'}
        </span>
      </button>

      <div className="side-spacer" />

      {onSelectChatGPTWeb && (
        <button
          type="button"
          className={`nav${active.kind === 'chatgpt_web' ? ' on' : ''}`}
          data-testid="nav-chatgpt-web"
          aria-label="ChatGPT 网页"
          title="ChatGPT.com 官方网页对讲"
          onClick={onSelectChatGPTWeb}
        >
          <span className="nav-label">{collapsed ? 'GPT' : 'ChatGPT 网页'}</span>
        </button>
      )}

      <button
        type="button"
        className={`nav${active.kind === 'settings' ? ' on' : ''}`}
        data-testid="nav-settings"
        aria-label={COPY.navSettings}
        title={COPY.navSettings}
        onClick={onSelectSettings}
      >
        <span className="nav-label">{collapsed ? '设' : COPY.navSettings}</span>
      </button>

      <button
        type="button"
        className="secondary side-toggle"
        data-testid="sidebar-toggle"
        aria-label={collapsed ? '展开侧栏' : '收起侧栏'}
        onClick={onToggleCollapse}
      >
        {collapsed ? COPY.sidebarExpand : COPY.sidebarCollapse}
      </button>
    </nav>
  );
}
