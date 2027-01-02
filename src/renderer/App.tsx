import { startPolling } from './polling.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { EnvOnboarding } from './EnvOnboarding.js';
import { NoviceDemoPage } from './NoviceDemoPage.js';
import { NovicePublishPage } from './NovicePublishPage.js';
import { NoviceSetupPage } from './NoviceSetupPage.js';
import { NoviceWizardPage, type WizardLeaveGuard, type WizardStepNumber } from './NoviceWizardPage.js';
import { ProjectBoard, type ProjectBoardTab } from './ProjectBoard.js';
import { Disclosure, SettingsPage, type SettingsTab } from './SettingsPage.js';
import { Sidebar, type SidebarActive } from './Sidebar.js';
import { TaskPage } from './TaskPage.js';
import { Workbench } from './Workbench.js';
import { InspirationDrawer } from './novice/InspirationDrawer.js';
import {
  studio,
  type BudgetGuardPatch,
  type BudgetGuardStatus,
  type DisclosureState,
  type EntryMode,
  type GlobalAiSettingsView,
  type HealthReport,
  type NoviceEnvSummary,
  type OpenResult,
  type ProjectResumeCardView,
  type ProjectStatus,
  type RecentProject,
  type TaskView,
  type WorkbenchEntry,
  type WorkbenchView,
} from './api.js';

const BUSY = ['running', 'exec_succeeded', 'exec_failed', 'stopped', 'timed_out'];

const EMPTY_WORKBENCH: WorkbenchView = {
  needsDecision: [],
  running: [],
  recentEnded: [],
  counts: { needsDecision: 0, running: 0, recentEnded: 0 },
  projects: [],
};

export type AppScreen =
  | { kind: 'onboarding' }
  | { kind: 'novice_setup' }
  | { kind: 'novice_wizard'; projectId: string | null; initialStep?: WizardStepNumber }
  | { kind: 'novice_demo'; projectId: string | null }
  | { kind: 'novice_publish'; projectId: string | null }
  | { kind: 'workbench' }
  | { kind: 'project'; projectId: string; tab: ProjectBoardTab }
  | { kind: 'task'; projectId: string; taskId: string }
  | { kind: 'settings'; tab: SettingsTab };

export function App() {
  const [screen, setScreen] = useState<AppScreen>({ kind: 'onboarding' });
  const [collapsed, setCollapsed] = useState(false);
  const [env, setEnv] = useState<HealthReport | null>(null);
  const [workbench, setWorkbench] = useState<WorkbenchView>(EMPTY_WORKBENCH);
  const [filterProjectId, setFilterProjectId] = useState<string>('all');
  const [projectsById, setProjectsById] = useState<Record<string, ProjectStatus>>({});
  const [tasksByProject, setTasksByProject] = useState<Record<string, { tasks: TaskView[]; preferredMode: 'standard' | 'full_trust' }>>({});
  const [pendingInit, setPendingInit] = useState<{ name: string; path: string } | null>(null);
  const [recent, setRecent] = useState<RecentProject[]>([]);
  const [resumeCards, setResumeCards] = useState<ProjectResumeCardView[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [disc, setDisc] = useState<DisclosureState | null>(null);
  const [showDisc, setShowDisc] = useState(false);
  const [showGlobalInspiration, setShowGlobalInspiration] = useState(false);
  const [aiSettings, setAiSettings] = useState<GlobalAiSettingsView | null>(null);
  const [noviceEnv, setNoviceEnv] = useState<NoviceEnvSummary | null>(null);
  const [noviceRefreshing, setNoviceRefreshing] = useState(false);
  const [budgetGuard, setBudgetGuard] = useState<BudgetGuardStatus | null>(null);
  const [entryMode, setEntryMode] = useState<EntryMode>('novice');
  const [entryModeBusy, setEntryModeBusy] = useState(false);

  const leaveGuardRef = useRef<WizardLeaveGuard>(null);
  const requestLeave: WizardLeaveGuard = (leave) => {
    if (leaveGuardRef.current) leaveGuardRef.current(leave);
    else leave();
  };
  const mountedRef = useRef(true);
  const refreshSeqRef = useRef<Record<string, number>>({});
  const projectStatusSeqRef = useRef<Record<string, number>>({});
  const resumeCardsSeqRef = useRef(0);
  const aiSettingsSeqRef = useRef(0);
  const noviceEnvSeqRef = useRef(0);
  const budgetSeqRef = useRef(0);
  const entryModeSeqRef = useRef(0);
  const entryModeBusyRef = useRef(false);
  const userNavigatedRef = useRef(false);

  const navigate = useCallback((next: AppScreen) => {
    userNavigatedRef.current = true;
    setNotice(null);
    setError(null);
    setScreen(next);
  }, []);

  const refreshAiSettings = useCallback(() => {
    const seq = ++aiSettingsSeqRef.current;
    studio()
      .getAiSettings()
      .then((s) => {
        if (!mountedRef.current || aiSettingsSeqRef.current !== seq) return;
        setAiSettings(s);
      })
      .catch((e: Error) => {
        if (mountedRef.current && aiSettingsSeqRef.current === seq) setError(e.message);
      });
  }, []);

  const refreshNoviceEnv = useCallback(async () => {
    if (typeof studio().getNoviceEnvSummary !== 'function') return;
    const seq = ++noviceEnvSeqRef.current;
    setNoviceRefreshing(true);
    try {
      const s = await studio().getNoviceEnvSummary();
      if (mountedRef.current && noviceEnvSeqRef.current === seq) {
        setNoviceEnv(s);
      }
    } catch (e) {
      if (mountedRef.current && noviceEnvSeqRef.current === seq) {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      if (mountedRef.current && noviceEnvSeqRef.current === seq) {
        setNoviceRefreshing(false);
      }
    }
  }, []);

  const refreshBudgetGuard = useCallback(async () => {
    if (typeof studio().getBudgetGuard !== 'function') return;
    const seq = ++budgetSeqRef.current;
    try {
      const b = await studio().getBudgetGuard();
      if (mountedRef.current && budgetSeqRef.current === seq) {
        setBudgetGuard(b);
      }
    } catch (e) {
      if (mountedRef.current && budgetSeqRef.current === seq) {
        setError(e instanceof Error ? e.message : String(e));
      }
    }
  }, []);

  const refreshNoviceAll = useCallback(async () => {
    refreshAiSettings();
    await Promise.all([refreshNoviceEnv(), refreshBudgetGuard()]);
  }, [refreshAiSettings, refreshNoviceEnv, refreshBudgetGuard]);

  const refreshDisclosure = useCallback(() => {
    studio()
      .getDisclosure()
      .then((d) => {
        if (mountedRef.current) setDisc(d);
      })
      .catch(() => undefined);
  }, []);

  const workbenchSeq = useRef(0);
  const refreshWorkbench = useCallback(async (alive?: () => boolean) => {
    const seq = ++workbenchSeq.current;
    const current = () => mountedRef.current && seq === workbenchSeq.current && (!alive || alive());
    try {
      const wb = await studio().getWorkbench();
      if (current()) setWorkbench(wb);
    } catch (e) {
      if (current()) setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const refreshEnv = useCallback((initial = false) => {
    setEnv(null);
    studio()
      .detectEnvironment()
      .then((r) => {
        if (!mountedRef.current) return;
        setEnv(r);
        if (initial && !userNavigatedRef.current) {
          setScreen(r.firstRun ? { kind: 'onboarding' } : { kind: 'workbench' });
        }
        refreshWorkbench();
      })
      .catch((e: Error) => {
        if (mountedRef.current) setError(e.message);
      });
  }, [refreshWorkbench]);

  const refreshResumeCards = useCallback(() => {
    if (typeof studio().listResumeCards !== 'function') return;
    const seq = ++resumeCardsSeqRef.current;
    studio()
      .listResumeCards()
      .then((cards) => {
        if (mountedRef.current && resumeCardsSeqRef.current === seq) {
          setResumeCards(cards);
        }
      })
      .catch(() => undefined);
  }, []);

  const refreshRecent = useCallback(() => {
    studio()
      .recentProjects()
      .then((r) => {
        if (mountedRef.current) setRecent(r);
      })
      .catch((e: Error) => {
        if (mountedRef.current) setError(e.message);
      });
    refreshResumeCards();
  }, [refreshResumeCards]);

  const refreshProjectTasks = useCallback((projectId: string, alive?: () => boolean) => {
    const seq = (refreshSeqRef.current[projectId] ?? 0) + 1;
    refreshSeqRef.current[projectId] = seq;
    return studio()
      .listTasks(projectId)
      .then((r) => {
        if (!mountedRef.current || (alive && !alive()) || refreshSeqRef.current[projectId] !== seq) return;
        setTasksByProject((prev) => ({ ...prev, [projectId]: r }));
        setScreen((cur) => {
          if (cur.kind === 'task' && cur.projectId === projectId && !r.tasks.some((t) => t.id === cur.taskId)) {
            return { kind: 'project', projectId, tab: 'tasks' };
          }
          return cur;
        });
      })
      .catch((e: Error) => {
        if (!mountedRef.current || (alive && !alive()) || refreshSeqRef.current[projectId] !== seq) return;
        setError(e.message);
      });
  }, []);

  const loadProjectData = useCallback((projectId: string) => {
    const seq = (projectStatusSeqRef.current[projectId] ?? 0) + 1;
    projectStatusSeqRef.current[projectId] = seq;
    studio()
      .projectStatus(projectId)
      .then((status) => {
        if (mountedRef.current && projectStatusSeqRef.current[projectId] === seq) {
          setProjectsById((prev) => ({ ...prev, [projectId]: status }));
        }
      })
      .catch((e: Error) => {
        if (mountedRef.current && projectStatusSeqRef.current[projectId] === seq) {
          setError(e.message);
        }
      });
    refreshProjectTasks(projectId);
  }, [refreshProjectTasks]);

  useEffect(() => {
    mountedRef.current = true;
    refreshEnv(true);
    refreshRecent();
    refreshWorkbench();
    refreshAiSettings();
    void refreshNoviceEnv();
    if (typeof studio().getEntryMode === 'function') {
      const modeSeq = ++entryModeSeqRef.current;
      studio()
        .getEntryMode()
        .then((m) => {
          if (mountedRef.current && entryModeSeqRef.current === modeSeq) {
            setEntryMode(m);
          }
        })
        .catch(() => undefined);
    }
    studio()
      .getDisclosure()
      .then((d) => {
        if (!mountedRef.current) return;
        setDisc(d);
        if (!d.accepted) setShowDisc(true);
      })
      .catch((e: Error) => {
        if (mountedRef.current) setError(e.message);
      });
    return () => {
      mountedRef.current = false;
    };
  }, [refreshEnv, refreshRecent, refreshWorkbench, refreshAiSettings, refreshNoviceEnv]);

  const activeProjectId =
    screen.kind === 'project' || screen.kind === 'task'
      ? screen.projectId
      : screen.kind === 'novice_wizard' ||
          screen.kind === 'novice_demo' ||
          screen.kind === 'novice_publish'
        ? screen.projectId
        : null;
  const activeTaskList = activeProjectId ? tasksByProject[activeProjectId]?.tasks ?? [] : [];
  const activeTask = screen.kind === 'task' ? activeTaskList.find((t) => t.id === screen.taskId) ?? null : null;

  useEffect(() => {
    if (screen.kind === 'novice_setup') {
      void refreshNoviceAll();
    } else if (screen.kind === 'settings' && screen.tab === 'ai') {
      void refreshBudgetGuard();
    }
  }, [screen, refreshNoviceAll, refreshBudgetGuard]);

  useEffect(() => {
    const handleRefresh = () => {
      refreshWorkbench();
      if (activeProjectId) loadProjectData(activeProjectId);
    };
    window.addEventListener('studio:refresh', handleRefresh);
    return () => window.removeEventListener('studio:refresh', handleRefresh);
  }, [activeProjectId, loadProjectData, refreshWorkbench]);

  const shouldPoll =
    workbench.counts.running > 0 ||
    activeTaskList.some((t) => t.running || t.layer.isRunning || BUSY.includes(t.state));

  useEffect(() => {
    if (!shouldPoll) return;
    return startPolling(600, async alive => {
      await Promise.all([
        refreshWorkbench(alive),
        activeProjectId && refreshProjectTasks(activeProjectId, alive),
      ]);
    });
  }, [shouldPoll, activeProjectId, refreshProjectTasks, refreshWorkbench]);

  const handleOpenResult = (
    p: Promise<OpenResult>,
    opts?: {
      openInWizard?: boolean;
      openInDemo?: boolean;
      openInPublish?: boolean;
      wizardStep?: WizardStepNumber;
      restoreEntryMode?: EntryMode;
    },
  ) =>
    p.then((r) => {
      setError(null);
      setNotice(null);
      if (r.kind === 'opened') {
        userNavigatedRef.current = true;
        setPendingInit(null);
        setProjectsById((prev) => ({ ...prev, [r.status.id]: r.status }));
        if (opts?.restoreEntryMode && opts.restoreEntryMode !== entryMode) {
          setEntryMode(opts.restoreEntryMode);
          if (typeof studio().setEntryMode === 'function') {
            void studio().setEntryMode(opts.restoreEntryMode).catch(() => undefined);
          }
        }
        if (opts?.openInPublish) {
          setScreen({ kind: 'novice_publish', projectId: r.status.id });
        } else if (opts?.openInDemo) {
          setScreen({ kind: 'novice_demo', projectId: r.status.id });
        } else if (opts?.openInWizard) {
          setScreen({
            kind: 'novice_wizard',
            projectId: r.status.id,
            ...(opts.wizardStep !== undefined ? { initialStep: opts.wizardStep } : {}),
          });
        } else {
          setScreen({ kind: 'project', projectId: r.status.id, tab: 'tasks' });
        }
        refreshProjectTasks(r.status.id);
        refreshRecent();
        refreshEnv();
        refreshWorkbench();
      } else if (r.kind === 'needs_init') {
        userNavigatedRef.current = true;
        setPendingInit({ name: r.name, path: r.path });
        setScreen({ kind: 'workbench' });
      } else if (r.kind === 'rejected') {
        setNotice(r.reason);
      } else if (r.kind === 'declined') {
        setPendingInit(null);
        setNotice('你没有同意创建版本记录，所以没有打开这个文件夹。你的文件没有任何改动。');
      }
    }).catch((e: Error) => setError(e.message));

  const handleCreateBlankSite = () => {
    if (typeof studio().createBlankProject !== 'function') return;
    void handleOpenResult(studio().createBlankProject(), {
      openInWizard: true,
      wizardStep: 1,
      restoreEntryMode: 'novice',
    });
  };

  const handleContinueProjectCard = (card: ProjectResumeCardView) => {
    if (!card.exists) {
      void handleOpenResult(studio().chooseProject(), {
        openInWizard: card.entryMode === 'novice' && card.lastScreen === 'novice_wizard',
        openInDemo: card.entryMode === 'novice' && card.lastScreen === 'novice_demo',
        openInPublish: card.entryMode === 'novice' && card.lastScreen === 'novice_publish',
        restoreEntryMode: card.entryMode,
      });
      return;
    }
    void handleOpenResult(studio().openRecent(card.projectId), {
      openInWizard: card.entryMode === 'novice' && card.lastScreen === 'novice_wizard',
      openInDemo: card.entryMode === 'novice' && card.lastScreen === 'novice_demo',
      openInPublish: card.entryMode === 'novice' && card.lastScreen === 'novice_publish',
      wizardStep: card.lastWizardStep,
      restoreEntryMode: card.entryMode,
    });
  };

  useEffect(() => {
    if (!activeProjectId || typeof studio().saveProjectSession !== 'function') return;
    if (
      screen.kind !== 'novice_wizard' &&
      screen.kind !== 'novice_demo' &&
      screen.kind !== 'novice_publish' &&
      screen.kind !== 'project'
    ) {
      return;
    }
    const modeForSession: EntryMode = screen.kind === 'project' ? 'pro' : 'novice';
    void studio()
      .saveProjectSession(activeProjectId, {
        entryMode: modeForSession,
        lastScreen: screen.kind,
        ...(screen.kind === 'novice_wizard' && screen.initialStep
          ? { lastWizardStep: screen.initialStep }
          : {}),
      })
      .then(() => refreshResumeCards())
      .catch(() => undefined);
  }, [activeProjectId, screen, refreshResumeCards]);

  const handleSaveAiRoles = async (chief: string, reviewer: string): Promise<GlobalAiSettingsView> => {
    const seq = ++aiSettingsSeqRef.current;
    const updated = await studio().saveAiRoles(chief, reviewer);
    if (mountedRef.current && aiSettingsSeqRef.current === seq) {
      setAiSettings(updated);
    }
    return updated;
  };

  const handleSaveAndTestProvider = async (input: {
    id?: string;
    presetId: string;
    label?: string;
    endpoint: string;
    model: string;
    secret?: string;
  }) => {
    const res = await studio().saveAndTestProvider(input);
    if (res.ok && mountedRef.current) {
      refreshAiSettings();
      refreshDisclosure();
      if (noviceEnv !== null) void refreshNoviceEnv();
    }
    return res;
  };

  const handleDeleteProviderProfile = async (id: string) => {
    const seq = ++aiSettingsSeqRef.current;
    const updated = await studio().deleteProviderProfile(id);
    if (mountedRef.current && aiSettingsSeqRef.current === seq) {
      setAiSettings(updated);
      refreshDisclosure();
      if (noviceEnv !== null) void refreshNoviceEnv();
    }
    return updated;
  };

  const handleSaveDefaultExecutor = async (id: string) => {
    const seq = ++aiSettingsSeqRef.current;
    const updated = await studio().saveDefaultExecutor(id);
    if (mountedRef.current && aiSettingsSeqRef.current === seq) {
      setAiSettings(updated);
      refreshDisclosure();
      if (noviceEnv !== null) void refreshNoviceEnv();
    }
    return updated;
  };

  const handleSaveBudgetGuard = async (patch: BudgetGuardPatch): Promise<BudgetGuardStatus> => {
    const seq = ++budgetSeqRef.current;
    const updated = await studio().saveBudgetGuard(patch);
    if (mountedRef.current && budgetSeqRef.current === seq) {
      setBudgetGuard(updated);
    }
    return updated;
  };

  const handleEnableSubscriptionCli = async (input: { cliId: string; riskAck: boolean; model?: string }) => {
    const res = await studio().enableSubscriptionCli(input);
    if (res.ok && mountedRef.current) {
      refreshAiSettings();
      refreshDisclosure();
    }
    return res;
  };

  const handleDisableSubscriptionCli = async (id: string) => {
    const seq = ++aiSettingsSeqRef.current;
    const updated = await studio().disableSubscriptionCli(id);
    if (mountedRef.current && aiSettingsSeqRef.current === seq) {
      setAiSettings(updated);
      refreshDisclosure();
    }
    return updated;
  };

  const handleFetchProviderModels = async (input: {
    presetId: string;
    endpoint: string;
    secret?: string;
    savedId?: string;
  }) => studio().fetchProviderModels(input);

  const openNoviceWizard = useCallback(
    (preferredProjectId?: string | null, initialStep?: WizardStepNumber) => {
      const targetId = preferredProjectId ?? activeProjectId ?? workbench.projects[0]?.id ?? null;
      navigate({
        kind: 'novice_wizard',
        projectId: targetId,
        ...(initialStep !== undefined ? { initialStep } : {}),
      });
    },
    [activeProjectId, workbench.projects, navigate],
  );

  const openNoviceDemo = useCallback(
    (preferredProjectId?: string | null) => {
      const targetId = preferredProjectId ?? activeProjectId ?? workbench.projects[0]?.id ?? null;
      navigate({ kind: 'novice_demo', projectId: targetId });
    },
    [activeProjectId, workbench.projects, navigate],
  );

  const openNovicePublish = useCallback(
    (preferredProjectId?: string | null) => {
      const targetId = preferredProjectId ?? activeProjectId ?? workbench.projects[0]?.id ?? null;
      navigate({ kind: 'novice_publish', projectId: targetId });
    },
    [activeProjectId, workbench.projects, navigate],
  );

  const handleSwitchEntryMode = useCallback(
    async (nextMode: EntryMode) => {
      if (entryModeBusyRef.current) return;
      entryModeBusyRef.current = true;
      const seq = ++entryModeSeqRef.current;
      setEntryModeBusy(true);
      setError(null);
      try {
        const persisted =
          typeof studio().setEntryMode === 'function'
            ? await studio().setEntryMode(nextMode)
            : nextMode;
        if (!mountedRef.current || entryModeSeqRef.current !== seq) return;
        setEntryMode(persisted);
        if (persisted === 'novice') {
          openNoviceWizard();
        } else {
          navigate({ kind: 'workbench' });
          refreshWorkbench();
        }
      } catch (e) {
        if (mountedRef.current && entryModeSeqRef.current === seq) {
          setError(e instanceof Error ? e.message : String(e));
        }
      } finally {
        entryModeBusyRef.current = false;
        if (mountedRef.current && entryModeSeqRef.current === seq) {
          setEntryModeBusy(false);
        }
      }
    },
    [navigate, openNoviceWizard, refreshWorkbench],
  );

  const acceptDisclosure = () =>
    studio()
      .acceptDisclosure()
      .then((d) => {
        setDisc(d);
        setShowDisc(false);
      })
      .catch((e: Error) => setError(e.message));

  const selectProject = (projectId: string, tab: ProjectBoardTab = 'tasks') => {
    navigate({ kind: 'project', projectId, tab });
    loadProjectData(projectId);
  };

  const openTaskPage = (projectId: string, taskId: string) => {
    navigate({ kind: 'task', projectId, taskId });
    loadProjectData(projectId);
  };

  const handleWorkbenchAction = (entry: WorkbenchEntry) => {
    const a = entry.nextAction;
    if (a.kind === 'open_task') openTaskPage(a.projectId, a.taskId);
    else if (a.kind === 'open_history') selectProject(a.projectId, 'history');
    else {
      navigate({ kind: 'settings', tab: 'health' });
      refreshEnv();
    }
  };

  const upsertTask = (projectId: string, t: TaskView) => {
    refreshSeqRef.current[projectId] = (refreshSeqRef.current[projectId] ?? 0) + 1;
    setTasksByProject((prev) => {
      const cur = prev[projectId] ?? { tasks: [], preferredMode: 'standard' as const };
      const tasks = cur.tasks.some((x) => x.id === t.id)
        ? cur.tasks.map((x) => (x.id === t.id ? t : x))
        : [t, ...cur.tasks];
      return { ...prev, [projectId]: { ...cur, tasks } };
    });
  };

  const createTask = async (projectId: string, req: string) => {
    setError(null);
    const t = await studio().createTask(projectId, req);
    upsertTask(projectId, t);
    setScreen({ kind: 'task', projectId, taskId: t.id });
    refreshWorkbench();
  };

  const stopTask = async (projectId: string, taskId: string) => {
    try {
      const updated = await studio().stopTask(projectId, taskId);
      upsertTask(projectId, updated);
      refreshWorkbench();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const closeProject = async (projectId: string) => {
    try {
      const res = await studio().closeProject(projectId);
      if (!res.ok) {
        setNotice(res.reason);
        return;
      }
      setNotice(null);
      setProjectsById((prev) => {
        const copy = { ...prev };
        delete copy[projectId];
        return copy;
      });
      setTasksByProject((prev) => {
        const copy = { ...prev };
        delete copy[projectId];
        return copy;
      });
      if (filterProjectId === projectId) setFilterProjectId('all');
      navigate({ kind: 'workbench' });
      refreshEnv();
      refreshWorkbench();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const sidebarActive: SidebarActive =
    screen.kind === 'project' || screen.kind === 'task'
      ? { kind: 'project', projectId: screen.projectId }
      : screen.kind === 'settings'
        ? { kind: 'settings' }
        : screen.kind === 'onboarding'
          ? { kind: 'onboarding' }
          : screen.kind === 'novice_setup'
            ? { kind: 'novice_setup' }
            : screen.kind === 'novice_wizard'
              ? { kind: 'novice_wizard' }
              : screen.kind === 'novice_demo'
                ? { kind: 'novice_demo' }
                : screen.kind === 'novice_publish'
                  ? { kind: 'novice_publish' }
                  : { kind: 'workbench' };

  const currentProjectStatus =
    activeProjectId
      ? projectsById[activeProjectId] ??
        (() => {
          const sum = workbench.projects.find((p) => p.id === activeProjectId);
          return sum ? { id: sum.id, path: sum.path, name: sum.name, isRepo: true, uncommitted: 0, savePoints: [], tasks: [] } : null;
        })()
      : null;

  return (
    <div className="app">
      <Sidebar
        active={sidebarActive}
        collapsed={collapsed}
        projects={workbench.projects}
        needsDecisionCount={workbench.counts.needsDecision}
        hasAbnormalDecision={workbench.needsDecision.some((x) => x.isAbnormal)}
        onToggleCollapse={() => setCollapsed((c) => !c)}
        onSelectWorkbench={() => requestLeave(() => {
          navigate({ kind: 'workbench' });
          refreshWorkbench();
        })}
        onSelectNoviceSetup={() => requestLeave(() => {
          navigate({ kind: 'novice_setup' });
        })}
        onSelectNoviceWizard={() => {
          if (screen.kind === 'novice_wizard') return;
          requestLeave(() => openNoviceWizard());
        }}
        onSelectNoviceDemo={() => requestLeave(() => openNoviceDemo())}
        onSelectNovicePublish={() => requestLeave(() => openNovicePublish())}
        onSelectProject={(id) => requestLeave(() => selectProject(id, 'tasks'))}
        onOpenProject={() => requestLeave(() => handleOpenResult(studio().chooseProject()))}
        onSelectSettings={() => requestLeave(() => {
          navigate({ kind: 'settings', tab: 'ai' });
          refreshEnv();
          refreshAiSettings();
        })}
      />

      <div className="main-scroll">
        <header className="app-topbar" data-testid="app-topbar" aria-label="界面模式切换">
          <div className="app-topbar-inner">
            <span className="muted">
              当前模式：<strong>{entryMode === 'novice' ? '新手建站模式' : '专业工作台'}</strong>
            </span>
            <div
              className="mode-switcher"
              role="group"
              aria-label="切换新手模式或专业工作台"
              data-testid="entry-mode-switcher"
              data-mode={entryMode}
            >
              <button
                type="button"
                className={`mode-switch-btn${entryMode === 'novice' ? ' on' : ' secondary'}`}
                data-testid="entry-mode-novice"
                aria-pressed={entryMode === 'novice'}
                disabled={entryModeBusy}
                onClick={() => {
                  if (entryMode === 'novice' && screen.kind === 'novice_wizard') return;
                  requestLeave(() => void handleSwitchEntryMode('novice'));
                }}
              >
                新手模式
              </button>
              <button
                type="button"
                className={`mode-switch-btn${entryMode === 'pro' ? ' on' : ' secondary'}`}
                data-testid="entry-mode-pro"
                aria-pressed={entryMode === 'pro'}
                disabled={entryModeBusy}
                onClick={() => requestLeave(() => void handleSwitchEntryMode('pro'))}
              >
                专业工作台
              </button>
            </div>
          </div>
        </header>

        {screen.kind === 'onboarding' && (
          <EnvOnboarding
            env={env}
            resumeCards={resumeCards}
            capabilityMatrix={noviceEnv?.capabilityMatrix ?? null}
            notice={notice}
            error={error}
            onRefresh={() => refreshEnv()}
            onContinue={() => navigate({ kind: 'workbench' })}
            onEnterNoviceMode={() => navigate({ kind: 'novice_setup' })}
            onCreateBlankSite={() => requestLeave(handleCreateBlankSite)}
            onContinueProject={(card) => requestLeave(() => handleContinueProjectCard(card))}
            onOpenExistingProject={() => requestLeave(() => handleOpenResult(studio().chooseProject()))}
            onOpenInspirationLibrary={() => setShowGlobalInspiration(true)}
          />
        )}

        {screen.kind === 'novice_setup' && (
          <NoviceSetupPage
            summary={noviceEnv}
            aiSettings={aiSettings}
            budget={budgetGuard}
            refreshing={noviceRefreshing}
            error={error}
            notice={notice}
            onRefresh={refreshNoviceAll}
            onStartWizard={() => openNoviceWizard()}
            onCreateBlankSite={() => requestLeave(handleCreateBlankSite)}
            onSwitchToPro={() => {
              void handleSwitchEntryMode('pro');
            }}
            onOpenAdvancedSettings={() => {
              navigate({ kind: 'settings', tab: 'ai' });
              refreshAiSettings();
              void refreshBudgetGuard();
            }}
            onSaveAndTestProvider={handleSaveAndTestProvider}
            onSaveDefaultExecutor={handleSaveDefaultExecutor}
            onSaveBudget={handleSaveBudgetGuard}
          />
        )}

        {screen.kind === 'novice_wizard' && (
          <NoviceWizardPage
            leaveGuardRef={leaveGuardRef}
            switchingMode={entryModeBusy}
            projectId={screen.projectId}
            projects={workbench.projects}
            {...(screen.initialStep !== undefined ? { initialStep: screen.initialStep } : {})}
            onSelectProject={(pid) => navigate({ kind: 'novice_wizard', projectId: pid })}
            onChooseProject={() => handleOpenResult(studio().chooseProject(), { openInWizard: true })}
            onCreateBlankProject={handleCreateBlankSite}
            onOpenProjectBoard={(pid) => selectProject(pid, 'tasks')}
            onOpenDemoStudio={(pid) => openNoviceDemo(pid)}
            onBackToSetup={() => navigate({ kind: 'novice_setup' })}
          />
        )}

        {screen.kind === 'novice_demo' && (
          <NoviceDemoPage
            key={screen.projectId ?? 'none'}
            projectId={screen.projectId}
            projects={workbench.projects}
            onSelectProject={(pid) => navigate({ kind: 'novice_demo', projectId: pid })}
            onChooseProject={() => handleOpenResult(studio().chooseProject(), { openInDemo: true })}
            onJumpToWizardStep6={(pid) => openNoviceWizard(pid, 6)}
            onOpenTask={(pid, tid) => openTaskPage(pid, tid)}
            onOpenProjectBoard={(pid) => selectProject(pid, 'tasks')}
            onOpenPublishStudio={(pid) => openNovicePublish(pid)}
            onTasksChanged={(pid) => {
              refreshProjectTasks(pid);
              refreshWorkbench();
            }}
          />
        )}

        {screen.kind === 'novice_publish' && (
          <NovicePublishPage
            key={screen.projectId ?? workbench.projects[0]?.id ?? 'none'}
            projectId={screen.projectId}
            projects={workbench.projects}
            disclosureAccepted={Boolean(disc?.accepted)}
            onSelectProject={(pid) => navigate({ kind: 'novice_publish', projectId: pid })}
            onChooseProject={() => handleOpenResult(studio().chooseProject(), { openInPublish: true })}
            onBackToDemo={(pid) => openNoviceDemo(pid)}
            onOpenDisclosure={() => setShowDisc(true)}
            onOpenProjectBoard={(pid) => selectProject(pid, 'tasks')}
          />
        )}

        {screen.kind === 'workbench' && (
          <Workbench
            workbench={workbench}
            recent={recent}
            resumeCards={resumeCards}
            capabilityMatrix={noviceEnv?.capabilityMatrix ?? null}
            filterProjectId={filterProjectId}
            entryMode={entryMode}
            notice={notice}
            error={error}
            pendingInit={pendingInit}
            onFilterChange={setFilterProjectId}
            onAction={handleWorkbenchAction}
            onOpenProject={() => handleOpenResult(studio().chooseProject())}
            onOpenRecent={(id) => handleOpenResult(studio().openRecent(id))}
            onCreateBlankSite={handleCreateBlankSite}
            onContinueProject={handleContinueProjectCard}
            onNewTask={(pid) => selectProject(pid, 'tasks')}
            onInitConsent={(consent) => handleOpenResult(studio().initProject(consent))}
            onEnterNoviceMode={() => navigate({ kind: 'novice_setup' })}
            onOpenWizard={() => openNoviceWizard()}
            onOpenDemoStudio={() => openNoviceDemo()}
            onOpenPublishStudio={() => openNovicePublish()}
            onOpenInspirationLibrary={() => setShowGlobalInspiration(true)}
          />
        )}

        {screen.kind === 'project' && currentProjectStatus && (
          <ProjectBoard
            project={currentProjectStatus}
            tasks={tasksByProject[screen.projectId]?.tasks ?? []}
            preferredMode={
              tasksByProject[screen.projectId]?.preferredMode ??
              workbench.projects.find((p) => p.id === screen.projectId)?.preferredMode ??
              'standard'
            }
            tab={screen.tab}
            disclosure={disc}
            error={error}
            notice={notice}
            onTabChange={(tab) => setScreen({ kind: 'project', projectId: screen.projectId, tab })}
            onCreateTask={(req) => createTask(screen.projectId, req)}
            onOpenTask={(tid) => openTaskPage(screen.projectId, tid)}
            onHistoryChanged={() => {
              loadProjectData(screen.projectId);
              refreshWorkbench();
            }}
            onOpenWizard={() => openNoviceWizard(screen.projectId)}
            onOpenDemoStudio={() => openNoviceDemo(screen.projectId)}
            onOpenPublishStudio={() => openNovicePublish(screen.projectId)}
            onRevealProject={() => studio().revealProject().catch((e: Error) => setError(e.message))}
            onCloseProject={() => closeProject(screen.projectId)}
            onOpenDisclosure={() => setShowDisc(true)}
          />
        )}

        {screen.kind === 'task' && activeTask && (
          <TaskPage
            projectId={screen.projectId}
            projectName={currentProjectStatus?.name ?? screen.projectId}
            task={activeTask}
            preferredMode={tasksByProject[screen.projectId]?.preferredMode ?? 'standard'}
            error={error}
            onBackToProject={() => selectProject(screen.projectId, 'tasks')}
            onStop={() => stopTask(screen.projectId, activeTask.id)}
            onTaskChanged={(t) => {
              upsertTask(screen.projectId, t);
              refreshProjectTasks(screen.projectId);
              refreshWorkbench();
            }}
            onTaskReplaced={(nextTask) => {
              upsertTask(screen.projectId, nextTask);
              setScreen({ kind: 'task', projectId: screen.projectId, taskId: nextTask.id });
              refreshProjectTasks(screen.projectId);
              refreshWorkbench();
            }}
            onAcceptanceChanged={() => {
              refreshProjectTasks(screen.projectId);
              loadProjectData(screen.projectId);
              refreshWorkbench();
            }}
            onOpenAiSettings={() => {
              navigate({ kind: 'settings', tab: 'ai' });
              refreshEnv();
              refreshAiSettings();
            }}
            onOpenHistory={() => selectProject(screen.projectId, 'history')}
            onOpenTask={(tid) => openTaskPage(screen.projectId, tid)}
          />
        )}

        {screen.kind === 'settings' && (
          <SettingsPage
            tab={screen.tab}
            disc={disc}
            env={env}
            aiSettings={aiSettings}
            budgetGuard={budgetGuard}
            error={error}
            onTabChange={(tab) => {
              setScreen({ kind: 'settings', tab });
              if (tab === 'ai') {
                refreshAiSettings();
                void refreshBudgetGuard();
              }
            }}
            onShowDisclosure={() => setShowDisc(true)}
            onRefreshEnv={() => {
              refreshEnv();
              refreshAiSettings();
            }}
            onSaveAiRoles={handleSaveAiRoles}
            onSaveAndTestProvider={handleSaveAndTestProvider}
            onDeleteProviderProfile={handleDeleteProviderProfile}
            onSaveDefaultExecutor={handleSaveDefaultExecutor}
            onFetchProviderModels={handleFetchProviderModels}
            onEnableSubscriptionCli={handleEnableSubscriptionCli}
            onDisableSubscriptionCli={handleDisableSubscriptionCli}
            onSaveBudgetGuard={handleSaveBudgetGuard}
          />
        )}
      </div>

      {showDisc && disc && (
        <Disclosure
          state={disc}
          {...(disc.accepted ? {} : { onAccept: acceptDisclosure })}
          onClose={() => setShowDisc(false)}
        />
      )}

      <InspirationDrawer
        open={showGlobalInspiration}
        projectId={'projectId' in screen && screen.projectId ? screen.projectId : workbench.projects[0]?.id ?? null}
        onClose={() => setShowGlobalInspiration(false)}
      />
    </div>
  );
}
