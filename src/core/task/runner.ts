import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import * as G from '../git/git.js';
import { withProjectWriteLock } from '../git/project-lock.js';
import { exportTask, importReport, saveImportRecord, type ImportResult } from '../thinking/handoff/index.js';
import { next, canFire, type TaskEvent } from './state.js';
import { MESSAGES, uncheckedReasonText } from './messages.js';
import { saveBlockers } from './save-rules.js';
import { TaskStore, type SaveOptions } from './store.js';
import { RecordStore, StaleRunError, type OpenOptions } from '../persistence/index.js';
import { resolveCapabilities, type Capabilities } from '../capabilities/model.js';
import {
  acceptanceVersion,
  type ConflictInfo,
  type LastSaveSnapshot,
  type OpLog,
  type Plan,
  type SaveProgressEvent,
  type SaveProgressStep,
  type StoredCheckProof,
  type Task,
  type TaskRound,
  type TimelineEntry,
} from './model.js';
import type { Decision, DeniedOperation, Executor, ExecutorEvent, ExecutorRun, PermissionRequest } from '../executor/types.js';
import { assess, canAutoApprove, type AutoApproveRule, type RiskAssessment } from '../policy/risk.js';
import {
  collectApprovedScopeBaseline,
  currentScopeSnapshot,
  detectScripts,
  runCheck,
  runProjectChecks,
  scriptsDigest,
  type CheckName,
  type CheckResult,
  type EvidenceIdentityContext,
  type ProjectChecksOutcome,
  type SandboxCommandRunner,
  type UnavailableReason,
  type UncheckedKind,
} from '../checks/scripts.js';
import type { CheckUnknownReason, HostCheckEvidence } from '../evidence/model.js';
import { configFingerprintKey, pathIdentityHash } from '../evidence/model.js';
import { configFingerprintProblems, evidenceIdentityProblem, hasTrustedBuildPass, hasTrustedTestPass } from '../evidence/validate.js';
import { adjudicateCheckResult, adjudicateStoredProof, adjudicateTaskEvidence, adjudicateTrialEvidenceSet } from '../evidence/adjudicate.js';
import { detectTestRunner, readConfigFingerprints, readPackageLockDigest } from '../evidence/inventory.js';
import { buildCard, blockedCard } from '../acceptance/card.js';
import { filterProofOutput, parseTestCases } from '../acceptance/proof.js';
import { extractConflictSnippet, PREVIEW_LIMITS } from '../acceptance/snippets.js';
import { deniedText, safeRelPath, scrubAiText } from '../acceptance/texts.js';
import { validateExtraDir } from '../executor/extra-dirs.js';
import { normalizePathForCompare } from '../executor/path-guard.js';
import { recordProcess, verifyNoLiveExecutor, type ProcessProbe } from './process-check.js';

export type OpFailReason =
  | 'busy'
  | 'not_ready'
  | 'not_allowed'
  | 'repo_changed'
  | 'branch_changed'
  | 'dirty_main'
  | 'external_driver'
  | 'acceptance_invalid'
  | 'conflict'
  | 'checks_failed'
  | 'acceptance_inconsistent'
  | 'evidence_invalid'
  | 'evidence_scope_unconfirmed'
  | 'unchecked_needs_confirm'
  | 'project_changed'
  | 'failed_restored'
  | 'project_locked'
  | 'abnormal'
  | 'undo_refused'
  | 'cleanup_pending'
  | 'failed';

export interface BlockingSave {
  taskId?: string;
  goal: string;
  savedAt: string;
  mergeCommit: string;
}

/** 保存 / 撤销 / 重试清理的失败返回：detail 是给用户看的中文原因（核心层文案常量），files 是相关文件清单 */
export interface OpFail {
  ok: false;
  reason: OpFailReason;
  detail: string;
  files?: string[];
  /** checks_failed 时未通过的检查项 */
  failedChecks?: CheckName[];
  /** checks_failed 时各检查失败数量与总失败数 */
  failedCheckCounts?: { build?: number; test?: number };
  totalFailedItems?: number;
  /** unchecked_needs_confirm 时未检查的类型与具体原因 */
  uncheckedKind?: UncheckedKind;
  unavailableReason?: UnavailableReason;
  /** project_locked 时正处于 manualReview 的阻塞任务编号与名称 */
  blockingTaskId?: string;
  blockingTask?: string;
  /** undo_refused 时挡住当前撤销的后续保存列表 */
  blockingSaves?: BlockingSave[];
}
export interface SaveTaskOptions {
  /** 用户明确确认在“未检查”状态下仍然保存（仅放行未检查，不跳过其他任何安全门禁） */
  confirmUnchecked?: boolean;
}
export type SaveResult = { ok: true; task: Task; message: string; cleanup: G.CleanupResult; checked: boolean } | OpFail;
export type DiscardResult = { ok: true; task: Task; message: string; cleanup: G.CleanupResult } | OpFail;
export type UndoResult = { ok: true; task: Task; message: string } | OpFail;
export type RetryCleanupResult = { ok: true; task: Task; message: string; cleanup: G.CleanupResult } | OpFail;

export interface ReconcileEntry {
  taskId: string;
  action: string;
}

/** 启动核对第一步（只读识别）的结果 */
export type ReconcileFinding =
  | { kind: 'idle' }
  | { kind: 'cleanup_gone' }
  | { kind: 'save_merged'; merged: string; phase?: OpLog['phase'] }
  | { kind: 'save_not_merged'; phase?: OpLog['phase'] }
  | { kind: 'discard_resume' }
  | { kind: 'undo_not_happened' }
  | { kind: 'undo_done'; head: string }
  | { kind: 'manual'; reason: string }
  /** 任务记录还停在“施工中”，但本进程没有这次运行（应用退出或崩溃过）：需要换掉运行编号、按失败收尾 */
  | { kind: 'run_interrupted' };

export interface PendingPermission {
  taskId: string;
  request: PermissionRequest;
  risk: RiskAssessment;
}

export interface ResolvedExecutor {
  executor: Executor;
  sandboxRunner?: SandboxCommandRunner;
}

export interface RunnerOptions {
  repo: string;
  executor: Executor;
  /** 按执行者编号动态构造执行体（缺省退回 executor；允许非 Codex 执行体独立携带沙箱运行器） */
  resolveExecutor?: (executorId?: string) => Promise<ResolvedExecutor>;
  autoApprove?: AutoApproveRule;
  timeoutMs?: number;
  /** 测试中可关闭检查 */
  runChecks?: boolean;
  /**
   * 运行项目脚本（build/test）的沙箱运行器。缺省使用执行体自带的（Codex：command/exec，与施工同一权限配置档）；
   * 两者都没有时，检查结果为“未检查”，绝不在宿主上直接运行。
   */
  sandboxRunner?: SandboxCommandRunner;
  /** 当所选执行体（如 API / 本地订阅 CLI / 外部交接）未自带沙箱或 Codex 未安装时的独立受限检查沙箱兜底（阶段 8C） */
  fallbackSandboxRunner?: SandboxCommandRunner;
  /** 启动核对用的进程探测（测试里可替换；缺省探测真实进程） */
  processProbe?: ProcessProbe;
  /** 记录库的打开选项（数据目录所在卷检查、租约等待时间；主进程里传入，测试里缺省） */
  storeOptions?: OpenOptions;
}

/**
 * 任务编排器：把状态机、Git 隔离、执行体、权限策略、检查、验收卡串起来。
 * 事件：'update'(task) / 'permission'(PendingPermission)
 */
export class TaskRunner extends EventEmitter {
  readonly store: TaskStore;
  private runs = new Map<string, ExecutorRun>();
  private interruptedRuns = new Map<string, string>();

  isLiveRunning(t: Task): boolean {
    return t.state === 'running' && (!t.runId || this.interruptedRuns.get(t.id) !== t.runId);
  }

  /** 持续写盘失败时只投影到读视图，保留磁盘记录供下次启动核对。 */
  decorateTask(t: Task): Task {
    if (t.state !== 'running' || this.isLiveRunning(t) || t.manualReview) return t;
    return { ...t, manualReview: { reason: '执行中断，未能保存结束状态，请重新打开项目核对。', at: t.updatedAt } };
  }
  private taskSandboxes = new Map<string, SandboxCommandRunner | undefined>();
  /** start() 已进入、尚未结束的任务；停止请求只要落在这个窗口内就必须生效。 */
  private starting = new Set<string>();
  /** 在执行体登记之前收到的停止请求 */
  private stopRequested = new Set<string>();

  constructor(private readonly opts: RunnerOptions) {
    super();
    if (opts.runChecks === false && process.env.VITEST !== 'true' && process.env.NODE_ENV !== 'test') {
      throw new Error('关闭自动检查的选项仅限测试使用');
    }
    this.store = new TaskStore(opts.repo, opts.storeOptions);
  }

  private async pickExecutorForTask(preferredId?: string): Promise<ResolvedExecutor> {
    if (this.opts.resolveExecutor) return this.opts.resolveExecutor(preferredId);
    return {
      executor: this.opts.executor,
      ...(this.opts.sandboxRunner ?? this.opts.executor.sandboxRunner
        ? { sandboxRunner: this.opts.sandboxRunner ?? this.opts.executor.sandboxRunner }
        : {}),
    };
  }

  private async sandboxForTask(t: Task): Promise<SandboxCommandRunner | undefined> {
    if (this.opts.sandboxRunner) return this.opts.sandboxRunner;
    if (this.taskSandboxes.has(t.id)) return this.taskSandboxes.get(t.id);
    if (this.opts.resolveExecutor) {
      if (t.executorId === 'external' && this.opts.fallbackSandboxRunner) {
        this.taskSandboxes.set(t.id, this.opts.fallbackSandboxRunner);
        return this.opts.fallbackSandboxRunner;
      }
      const lookupId = !t.executorId || t.executorId === 'external' || t.executorId === 'unset' ? 'codex' : t.executorId;
      try {
        const picked = await this.opts.resolveExecutor(lookupId);
        const sr =
          picked.sandboxRunner ??
          picked.executor.sandboxRunner ??
          this.opts.fallbackSandboxRunner ??
          this.opts.executor.sandboxRunner;
        this.taskSandboxes.set(t.id, sr);
        return sr;
      } catch {
        return this.opts.fallbackSandboxRunner ?? this.opts.executor.sandboxRunner;
      }
    }
    return this.opts.fallbackSandboxRunner ?? this.opts.executor.sandboxRunner;
  }

  /** 解析项目级自动检查（如新手建站双轨验收）使用的受限沙箱运行器；无可用沙箱时返回 undefined，绝不回退宿主直跑。 */
  async resolveProjectSandboxRunner(): Promise<SandboxCommandRunner | undefined> {
    if (this.opts.sandboxRunner) return this.opts.sandboxRunner;
    if (this.opts.fallbackSandboxRunner) return this.opts.fallbackSandboxRunner;
    if (this.opts.executor.sandboxRunner) return this.opts.executor.sandboxRunner;
    if (this.opts.resolveExecutor) {
      try {
        const picked = await this.opts.resolveExecutor('codex');
        return picked.sandboxRunner ?? picked.executor.sandboxRunner;
      } catch {
        return undefined;
      }
    }
    return undefined;
  }

  private log(task: Task, kind: TimelineEntry['kind'], text: string, source?: 'host') {
    task.timeline.push({ at: new Date().toISOString(), kind, text, ...(source ? { source } : {}) });
  }

  private async fire(task: Task, ev: TaskEvent, opts?: SaveOptions) {
    const from = task.state;
    task.state = next(task.state, ev);
    this.log(task, 'state', `${from} → ${task.state}`);
    await this.persist(task, opts);
  }

  /** 提交任务记录（带修订号 CAS 与运行编号校验）：冲突或运行过期会抛出 StateConflictError / StaleRunError，绝不静默覆盖 */
  private async persist(task: Task, opts?: SaveOptions) {
    await this.store.save(task, opts);
    this.emit('update', structuredClone(task));
  }

  private async load(id: string): Promise<Task> {
    const t = await this.store.get(id);
    if (!t) throw new Error(`找不到任务 ${id}`);
    // 兼容旧版本保存的任务
    t.denied ??= [];
    t.deniedAcks ??= t.denied.map(() => false);
    return t;
  }

  async create(request: string, initialExecutor?: { id: string; displayName: string }, reservedId?: string): Promise<Task> {
    if (!(await G.isRepo(this.opts.repo))) throw new Error('项目还不是 Git 仓库，请先在向导中初始化。');
    const now = new Date().toISOString();
    let executorId = initialExecutor?.id ?? this.opts.executor.id;
    let executorName = initialExecutor?.displayName ?? this.opts.executor.displayName;
    if (!initialExecutor && this.opts.resolveExecutor) {
      try {
        const picked = await this.pickExecutorForTask();
        executorId = picked.executor.id;
        executorName = picked.executor.displayName;
      } catch {
        // 允许在尚未配置执行者时先创建草稿任务与开展讨论
      }
    }
    const task: Task = {
      id: reservedId ?? TaskStore.newId(),
      request,
      state: 'draft',
      executorId,
      executorName,
      criteria: [],
      denied: [],
      deniedAcks: [],
      previewed: false,
      previewSkipped: false,
      timeline: [],
      createdAt: now,
      updatedAt: now,
    };
    this.log(task, 'state', '创建任务');
    await this.persist(task);
    return task;
  }

  /** 允许用户在未开工阶段为当前任务单独指定执行者。 */
  async setTaskExecutor(id: string, executorId: string, executorName: string): Promise<Task> {
    const t = await this.load(id);
    if (!['draft', 'clarifying', 'planned', 'approved'].includes(t.state)) {
      throw new Error('当前阶段不能切换执行者，请等待本轮结束或新建任务。');
    }
    t.executorId = executorId;
    t.executorName = executorName;
    if (t.state === 'approved') {
      t.state = 'planned';
      t.reapproveNotice = '已更换本次任务的执行者，请重新确认后再开工。';
    }
    this.log(t, 'state', `指定执行者：${executorName}`);
    await this.persist(t);
    return t;
  }

  async setPlan(
    id: string,
    input: Omit<Plan, 'capabilities'> & { capabilities?: Partial<Capabilities> },
    opts: { preserveApprovedOrigin?: boolean } = {},
  ): Promise<Task> {
    const t = await this.load(id);
    const prevCriteria = t.criteria.map((c) => c.text);
    const capabilities = resolveCapabilities(input.capabilities);
    // 额外可写目录的完整校验（存在、是目录、真实路径同样合规、不在 .studio 内、不含项目本身）；通过后保存真实路径
    const dirs: string[] = [];
    for (const d of capabilities.extraWritableDirs) {
      const r = await validateExtraDir(d, { repo: this.opts.repo });
      if (!r.ok) throw new Error(`不能让 AI 修改“${d}”：${r.reason}`);
      dirs.push(r.dir);
    }
    const plan: Plan = { ...input, capabilities: { ...capabilities, extraWritableDirs: [...new Set(dirs)] } };
    const criteriaChanged =
      prevCriteria.length !== plan.criteria.length || prevCriteria.some((c, i) => c !== plan.criteria[i]);
    const wasApproved = t.state === 'approved';
    t.plan = plan;
    if (!opts.preserveApprovedOrigin) {
      // 手工保存或修改计划后，不再沿用旧讨论的独立评审归属，明确标记为未经独立评审
      delete t.approvedPlanPath;
      t.planUnreviewed = true;
    }
    delete t.fullTrustConfirmedAt; // 确认只对“被批准的那一版计划”有效：计划一改就必须重新确认
    delete t.checkAuth;
    if (wasApproved && criteriaChanged) t.reapproveNotice = '改了验收标准，需要重新确认后才能开工';
    else if (!criteriaChanged && wasApproved) delete t.reapproveNotice;
    t.criteria = plan.criteria.map((text) => ({ text }));
    await this.fire(t, t.state === 'draft' || t.state === 'clarifying' ? 'plan' : 'edit_plan');
    return t;
  }

  async approve(id: string): Promise<Task> {
    const t = await this.load(id);
    if (!t.plan) throw new Error('没有计划，不能批准。');
    // 批准同时授权“将运行的脚本”：记录当前 package.json 中 build/test（含 pre/post）脚本的内容摘要；
    // 之后脚本内容变化（包括被 AI 改动）则授权失效，对应检查标“未检查”。
    const digest = await scriptsDigest(this.opts.repo);
    if (digest) {
      // 同时记录测试范围基线（批准那一刻的测试清单 / 配置 / 运行器 / 锁文件指纹），
      // 之后执行体削弱测试范围或替换验证基础设施时，自动通过会被阻断并要求明确重新确认。
      let scope: Awaited<ReturnType<typeof collectApprovedScopeBaseline>> | undefined;
      try {
        scope = await collectApprovedScopeBaseline(this.opts.repo);
      } catch {
        scope = undefined;
      }
      t.checkAuth = { digest, at: new Date().toISOString(), ...(scope ? { scope } : {}) };
    } else delete t.checkAuth;
    delete t.reapproveNotice;
    await this.fire(t, 'approve');
    return t;
  }

  /**
   * 本任务的完全信任确认（每个任务单独确认；只有计划声明了完全信任模式、且已批准的任务才能确认）。
   * 确认标记写进任务记录，是门禁函数 requireFullTrustConfirmed 读取的唯一依据。
   */
  async confirmFullTrust(id: string): Promise<Task> {
    const t = await this.load(id);
    if (t.plan?.capabilities.constructionMode !== 'full_trust') throw new Error('这个任务的计划没有选择完全信任模式。');
    if (t.state !== 'approved') throw new Error('任务必须先经你批准，才能确认完全信任。');
    t.fullTrustConfirmedAt = new Date().toISOString();
    this.log(t, 'message', '你已确认：本任务以完全信任模式运行。');
    await this.persist(t);
    return t;
  }

  /** 开工（或在验收后发起修复）。返回时执行已结束并生成验收卡。 */
  async start(id: string, prompt?: string): Promise<Task> {
    // 必须同步登记：之后任何 await 的间隙里到来的 stop() 都能被看到
    this.starting.add(id);
    this.stopRequested.delete(id);
    try {
      return await this.runTask(id, prompt);
    } catch (e) {
      if (e instanceof StaleRunError) return this.load(id); // 本次运行已被取代，不改任何东西
      throw e;
    } finally {
      this.taskSandboxes.delete(id);
      this.starting.delete(id);
      this.stopRequested.delete(id);
    }
  }

  private async runTask(id: string, prompt?: string): Promise<Task> {
    const t = await this.load(id);
    if (t.state !== 'approved') throw new Error('任务必须先经你批准才能开工。');
    // 完全信任：本任务没有确认标记就不开工（核心层门禁；执行体适配器里还有第二道 requireFullTrustConfirmed）
    if (t.plan?.capabilities.constructionMode === 'full_trust' && !t.fullTrustConfirmedAt) throw new Error('这个任务选择了完全信任模式，必须先确认风险才能开工。');
    // 全部可前置核验（能力合法性、额外目录物理身份一致性、执行者解析）统一在创建 worktree 之前完成，杜绝残留孤儿工作树与分支
    const resolvedCaps = resolveCapabilities(t.plan?.capabilities);
    const verifyExtraDirs = async (worktreePath: string): Promise<string[]> => {
      const verified: string[] = [];
      for (const d of resolvedCaps.extraWritableDirs) {
        const v = await validateExtraDir(d, { repo: this.opts.repo, worktree: worktreePath });
        if (!v.ok) throw new Error(`不能让 AI 修改“${d}”：${v.reason}`);
        const samePhysicalDir =
          process.platform === 'win32'
            ? normalizePathForCompare(v.dir) === normalizePathForCompare(d)
            : v.dir === d;
        if (!samePhysicalDir) {
          throw new Error(`额外可写目录“${d}”的物理路径已变更为“${v.dir}”，与任务授权记录不一致，已拒绝开工。`);
        }
        verified.push(v.dir);
      }
      return [...new Set(verified)];
    };
    const plannedWorktreePath = t.worktree?.path ?? path.join(this.opts.repo, '.studio', 'worktrees', t.id);
    const preVerifiedExtraDirs = await verifyExtraDirs(plannedWorktreePath);
    const picked = await this.pickExecutorForTask(t.executorId);
    if (!t.worktree) {
      // 创建副本（checkout）本身会触发 smudge 驱动：必须先确认项目没有使用外部驱动
      const drivers = await G.detectExternalDrivers(this.opts.repo);
      if (!drivers.supported) throw new Error(`${MESSAGES.externalDriver}（${drivers.drivers.join('；')}）`);
      t.worktree = await G.createWorktree(this.opts.repo, t.id);
    }
    // createWorktree 后再次复核额外目录物理身份，收口建副本窗口内的符号链接改向竞争
    const verifiedExtraDirs =
      preVerifiedExtraDirs.length > 0 ? await verifyExtraDirs(t.worktree.path) : preVerifiedExtraDirs;
    const effectiveCaps: Capabilities = {
      ...resolvedCaps,
      extraWritableDirs: verifiedExtraDirs,
    };
    const activeExecutor = picked.executor;
    const activeSandbox = this.opts.sandboxRunner ?? picked.sandboxRunner ?? activeExecutor.sandboxRunner;
    // 绑定开工时的仓库路径、分支名、基线 HEAD（只记录一次，之后的修复轮次不改）
    t.binding ??= { repoPath: await fs.realpath(this.opts.repo), branch: await G.currentBranch(this.opts.repo), baseHead: t.worktree.baseSha };
    this.taskSandboxes.set(t.id, activeSandbox);
    t.executionKind = 'internal';
    t.executorId = activeExecutor.id;
    t.executorName = activeExecutor.displayName;
    // 报告绑定 Git 状态：记录开始时的主线 HEAD、工作树路径与其 HEAD
    t.gitStart = {
      mainHeadAtStart: await G.headSha(this.opts.repo),
      worktreeHeadAtStart: await G.headSha(t.worktree.path),
      worktreePath: t.worktree.path,
    };
    delete t.gitBinding;
    t.runId = RecordStore.newRunId(); // 每次开工是新的一次运行：之后旧运行的任何回传都会被拒绝
    const roundNo = t.currentRound ?? 1;
    t.currentRound = roundNo;
    t.roundStartedAt = new Date().toISOString();
    delete t.roundEndedAt;
    const roundFeedback = t.pendingFeedback;
    delete t.pendingFeedback;
    const effectivePrompt = prompt ?? (roundFeedback ? `${buildPrompt(t)}\n\n上一次结果需要修改：${roundFeedback}` : buildPrompt(t));
    this.upsertRound(t, {
      round: roundNo,
      startedAt: t.roundStartedAt,
      executionKind: 'internal',
      ...(roundFeedback ? { feedback: roundFeedback } : {}),
      ...(t.plan?.capabilities ? { capabilities: structuredClone(effectiveCaps) } : {}),
      ...(t.executorId ? { executorId: t.executorId } : {}),
      ...(t.executorName ? { executorName: t.executorName } : {}),
      denied: [],
      deniedAcks: [],
      criteria: t.criteria.map((c) => ({ text: c.text })),
      checks: [],
      aiMessages: [],
    });
    await this.fire(t, 'start', { startRun: true });

    // 准备阶段收到停止：不启动执行体，直接进入 stopped 并照常验收
    if (this.stopRequested.has(id)) {
      this.log(t, 'message', '准备阶段收到停止请求，未启动 AI。');
      t.exit = { kind: 'stopped' };
      await this.fire(t, 'stop');
      return this.review(t);
    }

    delete t.effectivePermissions; // 每次开工重新记录实际生效的权限，不沿用上一次
    delete t.execProc;
    t.isolationWarnings = [];
    t.denied = [];
    t.deniedAcks = [];
    const liveDenied: DeniedOperation[] = [];
    let run: ExecutorRun;
    try {
      run = activeExecutor.start({
        cwd: t.worktree.path,
        prompt: effectivePrompt,
        timeoutMs: this.opts.timeoutMs ?? 20 * 60_000,
        capabilities: effectiveCaps,
        taskId: t.id,
        fullTrustRecords: this.store,
      });
    } catch (startErr) {
      const msg = startErr instanceof Error ? startErr.message : String(startErr);
      t.exit = { kind: 'spawn_error', message: msg };
      this.log(t, 'message', `启动执行体失败：${msg}`, 'host');
      await this.fire(t, 'exec_exit_fail').catch(() => undefined);
      throw startErr;
    }
    this.interruptedRuns.delete(id);
    let stopping: Promise<void> | undefined;
    const stopOnce = () => stopping ??= Promise.resolve().then(() => run.stop());
    const handle = { events: run.events, respond: run.respond.bind(run), stop: stopOnce };
    this.runs.set(id, handle);
    let iterator: AsyncIterator<ExecutorEvent> | undefined;
    let persistFailure: Promise<never> | undefined;
    // 同一任务仅有一个在途写入。写盘期间暂停消费，避免修改正在持久化的对象和修订号。
    let pending: NodeJS.Timeout | undefined;
    let writing: Promise<void> | undefined;
    const flush = async () => {
      if (pending) {
        clearTimeout(pending);
        pending = undefined;
        writing = this.persist(t);
      }
      if (writing) {
        await writing;
        writing = undefined;
        persistFailure = undefined;
      }
    };
    const schedule = () => {
      if (pending) return;
      // 每个批次独立唤醒，避免在长任务上永久累积 race 回调。
      persistFailure = new Promise<never>((_, reject) => {
        pending = setTimeout(() => {
          pending = undefined;
          writing = this.persist(t);
          void writing.catch(reject);
        }, 100);
      });
    };
    try {
      if (this.stopRequested.has(id)) await stopOnce();
      const rule = this.opts.autoApprove ?? { autoLow: false };
      iterator = run.events[Symbol.asyncIterator]();
      for (;;) {
        const step = persistFailure ? await Promise.race([iterator.next(), persistFailure]) : await iterator.next();
        if (step.done) break;
        const ev = step.value;
        const bufferable = ev.type === 'message' || ev.type === 'tool';
        const firstPid = !t.execProc && run.pid;
        if (ev.type === 'log' && !firstPid) continue;
        if (writing || firstPid || !bufferable) await flush();
        // 执行体进程一旦启动就记下它的进程号与可执行文件名，供启动核对判断它是否仍在运行
        if (firstPid) t.execProc = await recordProcess(firstPid, this.opts.processProbe);
        if (ev.type === 'message') this.log(t, 'message', ev.text, ev.source);
        else if (ev.type === 'isolation') {
          if (ev.info.permissions) t.effectivePermissions = ev.info.permissions; // 以启动后核验得到的实际生效权限为准
          t.isolationWarnings = [...(t.isolationWarnings ?? []), ...ev.info.warnings];
          if (ev.info.model) t.model = ev.info.model;
          this.log(t, 'isolation', `隔离已核验：审批=${ev.info.approvalPolicy}，沙箱=${ev.info.sandbox}，模型=${ev.info.model ?? '未知'}，授予的 MCP=${ev.info.grantedMcp.join('、') || '无'}，指令来源=${ev.info.instructionSources.join('、') || '无'}${ev.info.permissions ? `；权限：${ev.info.permissions.summary}` : ''}${ev.info.warnings.length ? `；警告：${ev.info.warnings.join('；')}` : ''}`);
        }
        else if (ev.type === 'tool') this.log(t, 'tool', `${ev.name}: ${ev.summary}`);
        else if (ev.type === 'blocked') {
          liveDenied.push(ev.operation);
          t.denied = [...liveDenied];
          t.deniedAcks = t.denied.map(() => false);
          this.log(t, 'permission', `已拦下：${deniedText(ev.operation)}`);
        }
        else if (ev.type === 'permission_request') {
          const risk = assess(ev.request, t.worktree.path);
          if (canAutoApprove(risk, rule)) {
            this.log(t, 'permission', `自动允许（低风险）：${ev.request.description}`);
            await this.persist(t);
            await run.respond(ev.request.id, 'allow');
          } else {
            this.log(t, 'permission', `等待你决定：${ev.request.description}`);
            await this.persist(t);
            this.emit('permission', { taskId: t.id, request: ev.request, risk } satisfies PendingPermission);
          }
          continue;
        } else if (ev.type === 'exit') {
          t.exit = ev.outcome;
          t.denied = ev.denied?.length ? ev.denied : liveDenied;
          t.deniedAcks = t.denied.map(() => false);
        }
        if (bufferable && !firstPid) schedule();
        else await this.persist(t);
      }
      await flush();
      const o = t.exit ?? { kind: 'spawn_error', message: '执行体未报告结束状态' };
      t.exit = o;
      const ev: TaskEvent =
        o.kind === 'exited' ? (o.code === 0 ? 'exec_exit_ok' : 'exec_exit_fail') : o.kind === 'stopped' ? 'stop' : o.kind === 'timed_out' ? 'timeout' : 'exec_exit_fail';
      await this.fire(t, ev);
    } catch (err) {
      clearTimeout(pending);
      let deadline: NodeJS.Timeout | undefined;
      const stopped = await Promise.race([
        stopOnce().then(() => true, () => false),
        new Promise<false>(resolve => { deadline = setTimeout(() => resolve(false), 1500); }),
      ]);
      clearTimeout(deadline);
      void Promise.resolve().then(() => iterator?.return?.()).catch(() => undefined);
      await writing?.catch(() => undefined);
      if (!(err instanceof StaleRunError)) {
        try {
          const disk = await this.load(id);
          if (disk.runId === t.runId && disk.state === 'running') {
            // 同修订号保留最后一批事件，遇并发更新时以最新记录为准。
            const failed = disk.revision === t.revision && this.isLiveRunning(t) ? t : disk;
            const message = `执行中断：${err instanceof Error ? err.message : String(err)}`;
            failed.exit = { kind: 'spawn_error', message };
            if (!stopped) failed.manualReview = { reason: '执行中断，未能确认执行体已停止。', at: new Date().toISOString() };
            this.log(failed, 'message', message, 'host');
            await this.fire(failed, 'exec_exit_fail');
          }
        } catch {
          this.interruptedRuns.set(id, t.runId);
        }
      }
      throw err;
    } finally {
      if (this.runs.get(id) === handle) this.runs.delete(id);
    }
    return this.review(t);
  }

  /**
   * 交给外部工具执行（Stage 7）：
   * 创建或复用独立任务副本（worktree），使用 exportTask 生成 .studio/handoff/<taskId>/task.md 与绑定清单，
   * 状态进入 waiting_external（「外部执行中（等待导入报告）」）。
   */
  async exportExternal(
    id: string,
    input: {
      plan: { path: string; text: string; sha256: string; artifactVersion: number };
      requirements: { id: string; text: string }[];
      criteria?: string[];
      single: boolean;
      threadId: string;
    },
  ): Promise<Task> {
    if (!this.enter(id)) throw new Error(MESSAGES.busy);
    try {
      const t = await this.load(id);
      if (t.manualReview) throw new Error(MESSAGES.abnormal);
      if (!t.plan) throw new Error('没有施工计划，不能交给外部工具执行。');
      if (t.state !== 'planned' && t.state !== 'approved') throw new Error('当前状态不能交给外部工具执行。');
      if (!t.worktree) {
        const drivers = await G.detectExternalDrivers(this.opts.repo);
        if (!drivers.supported) throw new Error(`${MESSAGES.externalDriver}（${drivers.drivers.join('；')}）`);
        t.worktree = await G.createWorktree(this.opts.repo, t.id);
      }
      t.binding ??= {
        repoPath: await fs.realpath(this.opts.repo),
        branch: await G.currentBranch(this.opts.repo),
        baseHead: t.worktree.baseSha,
      };
      if (!t.checkAuth) {
        const digest = await scriptsDigest(this.opts.repo);
        if (digest) t.checkAuth = { digest, at: new Date().toISOString() };
      }
      t.executionKind = 'external';
      t.executorId = 'external';
      t.executorName = '外部工具';
      delete t.model;
      delete t.reapproveNotice;
      t.gitStart = {
        mainHeadAtStart: await G.headSha(this.opts.repo),
        worktreeHeadAtStart: await G.headSha(t.worktree.path),
        worktreePath: t.worktree.path,
      };
      delete t.gitBinding;
      const roundNo = t.currentRound ?? 1;
      t.currentRound = roundNo;
      t.roundStartedAt = new Date().toISOString();
      delete t.roundEndedAt;
      const roundFeedback = t.pendingFeedback;
      delete t.pendingFeedback;

      const planText = roundFeedback
        ? `${input.plan.text}\n\n## 第 ${roundNo} 轮修改要求\n${roundFeedback}`
        : input.plan.text;
      const ex = await exportTask({
        projectRoot: this.opts.repo,
        worktreeDir: t.worktree.path,
        taskId: t.id,
        threadId: input.threadId,
        exportDir: path.join(this.opts.repo, '.studio', 'handoff', t.id),
        taskFileName: 'task.md',
        overwrite: !!t.handoff || roundNo > 1,
        plan: { ...input.plan, text: planText },
        requirements: input.requirements,
        criteria: input.criteria ?? t.plan.criteria,
        single: input.single,
      });

      t.handoff = {
        exportedAt: ex.manifest.exportedAt,
        worktreePath: ex.manifest.worktreePath,
        branch: ex.manifest.branch,
        baseSha: ex.manifest.startHead,
        taskFilePath: ex.taskFile,
        taskFileRelPath: path.relative(this.opts.repo, ex.taskFile),
        manifestFilePath: ex.manifestFile,
        singleThinker: ex.manifest.singleThinker,
        planPath: ex.manifest.plan.path,
        round: roundNo,
      };
      this.upsertRound(t, {
        round: roundNo,
        startedAt: t.roundStartedAt,
        executionKind: 'external',
        ...(roundFeedback ? { feedback: roundFeedback } : {}),
        ...(t.plan?.capabilities ? { capabilities: structuredClone(t.plan.capabilities) } : {}),
        executorId: 'external',
        executorName: '外部工具',
        denied: [],
        deniedAcks: [],
        criteria: t.criteria.map((c) => ({ text: c.text })),
        checks: [],
        aiMessages: [],
      });
      this.log(t, 'message', `已导出给外部工具执行（第 ${roundNo} 轮）：${t.handoff.taskFileRelPath}`, 'host');
      await this.fire(t, 'export_external');
      return t;
    } finally {
      this.leave(id);
    }
  }

  /**
   * 导入外部工具报告并按实际工作树状态核对（Stage 7 提交②）：
   * - 使用 importReport 进行三档绑定核对（bound / mismatch / unverified），每次都用 saveImportRecord 落盘留存。
   * - 同时实际检查任务副本（实际分支、HEAD 是否从导出 baseSha 延伸、是否存在未提交改动）。
   * - 若报告绑定为 bound 但副本实际分支/HEAD 脱离导出基线，升级为 mismatch（只读，不进验收）。
   * - 若发现未提交/未跟踪改动，记录与报告声明的差异并以工作树实际为准，自动暂存并提交到任务副本分支后进入验收（run Studio 自有检查）。
   * - 不调用 reviewImportedReport（避免外部审查阻塞本地验收主流程）。
   */
  async importExternalReport(
    id: string,
    input: { reportPath: string },
  ): Promise<{ ok: boolean; verdict: 'bound' | 'mismatch' | 'unverified'; task: Task }> {
    if (!this.enter(id)) throw new Error(MESSAGES.busy);
    try {
      const t = await this.load(id);
      if (t.manualReview) throw new Error(MESSAGES.abnormal);
      if (t.state !== 'waiting_external' || !t.worktree || !t.handoff) {
        throw new Error('只有「外部执行中」的任务才能导入外部工具报告。');
      }
      if (!/\.(md|txt)$/i.test(input.reportPath)) {
        throw new Error('只支持导入 .md 或 .txt 格式的任务报告。');
      }
      const stat = await fs.stat(input.reportPath).catch(() => null);
      if (!stat || !stat.isFile()) throw new Error('找不到选择的报告文件。');
      if (stat.size > 2 * 1024 * 1024) throw new Error('报告文件过大（超过 2 MB），请精简后重试。');

      const repo = this.opts.repo;
      const reportText = await fs.readFile(input.reportPath, 'utf8');
      const imported: ImportResult = await importReport({
        projectRoot: repo,
        reportPath: input.reportPath,
        taskId: t.id,
      });

      const wt = t.worktree;
      const actualBranch = await G.currentBranch(wt.path);
      const rawActualHead = await G.headSha(wt.path);
      const extendsBase = await G.isAncestor(repo, t.handoff.baseSha, rawActualHead);

      if (imported.verdict === 'bound') {
        if (actualBranch !== wt.branch) {
          const msg = `任务副本当前分支为 ${actualBranch}，期望 ${wt.branch}`;
          imported.checks.push({ item: '副本实际分支', ok: false, detail: msg });
          imported.mismatches.push(`副本实际分支：${msg}`);
        }
        if (!extendsBase) {
          const msg = `副本实际 HEAD ${rawActualHead.slice(0, 8)} 不是导出起点 ${t.handoff.baseSha.slice(0, 8)} 的后代`;
          imported.checks.push({ item: '副本实际 HEAD', ok: false, detail: msg });
          imported.mismatches.push(`副本实际 HEAD：${msg}`);
        }
        if (imported.mismatches.length > 0) {
          imported.verdict = 'mismatch';
          imported.canReview = false;
          imported.readOnlyNotice =
            '只读查看：报告或任务副本的实际 Git 状态与任务清单不符，不能进入验收，不能保存或继续。';
        }
      }

      const recordFile = await saveImportRecord(repo, imported);
      const nowIso = new Date().toISOString();
      const reportName = path.basename(input.reportPath);

      if (imported.verdict !== 'bound') {
        t.handoff.lastImport = {
          at: nowIso,
          reportName,
          verdict: imported.verdict,
          checks: imported.checks,
          mismatches: imported.mismatches,
          unverifiedReasons: imported.unverifiedReasons,
          notes: imported.notes,
          ...(imported.readOnlyNotice ? { readOnlyNotice: imported.readOnlyNotice } : {}),
          claimed: imported.claimed,
          worktreeStatus: {
            branch: actualBranch,
            head: rawActualHead,
            extendsBase,
            dirty: imported.worktree.dirty,
            untracked: imported.worktree.untracked,
            ...(imported.worktree.error ? { error: imported.worktree.error } : {}),
          },
          recordFile,
        };
        this.log(
          t,
          'message',
          `导入外部工具报告（${reportName}）核对未通过（${imported.verdict === 'mismatch' ? '不符' : '来源未核实'}），保持只读等待。`,
          'host',
        );
        await this.persist(t);
        return { ok: false, verdict: imported.verdict, task: t };
      }

      // 已绑定：核对报告自述与工作树实际状态的差异（以工作树实际为准）
      const discrepancies: string[] = [];
      const claimedEndFull = imported.claimed.endHead ? await G.resolveCommit(wt.path, imported.claimed.endHead) : null;
      if (claimedEndFull && claimedEndFull !== rawActualHead) {
        discrepancies.push(
          `报告声称结束 HEAD 为 ${claimedEndFull.slice(0, 8)}，但任务副本当前实际 HEAD 为 ${rawActualHead.slice(0, 8)}；已以任务副本实际状态为准。`,
        );
      }

      const pendingCount = imported.worktree.dirty.length + imported.worktree.untracked.length;
      let autoCommitted = false;
      let actualHead = rawActualHead;
      if (pendingCount > 0) {
        const claimsCommitted =
          /已提交|新增提交|git commit/i.test(reportText) ||
          (!!claimedEndFull && claimedEndFull !== t.handoff.baseSha && rawActualHead === t.handoff.baseSha);
        if (claimsCommitted) {
          discrepancies.push(
            `报告声称已提交或给出了新的提交，但任务副本实际仍有 ${pendingCount} 项未提交改动（HEAD ${rawActualHead.slice(0, 8)}）；已以工作树实际内容为准并自动暂存提交到任务分支。`,
          );
        } else {
          discrepancies.push(
            `检测到任务副本中有 ${pendingCount} 项未提交改动，已自动暂存并提交到任务分支，以副本实际代码为准。`,
          );
        }
        actualHead = await G.snapshotWorktreePending(
          repo,
          wt,
          `studio: 导入外部报告时暂存任务 ${t.id} 的未提交改动`,
        );
        autoCommitted = true;
      } else if (rawActualHead === t.handoff.baseSha) {
        discrepancies.push('任务副本实际 HEAD 与导出起点相同且工作区无未提交改动（没有任何文件变化，已以工作树实际为准）。');
      }

      const summary = summarizeExternalReport(reportText);
      t.handoff.importedReportSummary = summary;
      t.handoff.lastImport = {
        at: nowIso,
        reportName,
        verdict: 'bound',
        checks: imported.checks,
        mismatches: [],
        unverifiedReasons: [],
        notes: imported.notes,
        claimed: imported.claimed,
        worktreeStatus: {
          branch: actualBranch,
          head: actualHead,
          extendsBase,
          dirty: imported.worktree.dirty,
          untracked: imported.worktree.untracked,
          autoCommitted,
        },
        recordFile,
        ...(discrepancies.length > 0 ? { realityDiscrepancies: discrepancies } : {}),
      };

      const roundNo = t.currentRound ?? t.handoff.round ?? 1;
      const prevRound = t.rounds?.find((r) => r.round === roundNo);
      this.upsertRound(t, {
        ...(prevRound ?? {
          round: roundNo,
          startedAt: t.roundStartedAt ?? t.handoff.exportedAt,
          denied: [],
          deniedAcks: [],
          criteria: t.criteria.map((c) => ({ text: c.text })),
          checks: [],
          aiMessages: [],
        }),
        executionKind: 'external',
        executorId: 'external',
        executorName: '外部工具',
        importedReportSummary: summary,
        ...(discrepancies.length > 0 ? { realityDiscrepancies: discrepancies } : {}),
      });

      t.exit = { kind: 'exited', code: 0 };
      t.denied = [];
      t.deniedAcks = [];
      delete t.isolationWarnings;
      this.log(t, 'message', `已导入外部工具报告（${reportName}，已绑定），开始运行本应用自动检查。`, 'host');
      await this.review(t);
      return { ok: true, verdict: 'bound', task: t };
    } finally {
      this.leave(id);
    }
  }

  async respond(id: string, requestId: string, decision: Decision): Promise<void> {
    const run = this.runs.get(id);
    if (!run) throw new Error('该任务当前没有在执行。');
    await run.respond(requestId, decision);
  }

  async stop(id: string): Promise<void> {
    const run = this.runs.get(id);
    if (run) await run.stop();
    else if (this.starting.has(id)) this.stopRequested.add(id);
  }

  private cardNotes(t: Task): string[] {
    return t.customCommitChecks ? [MESSAGES.skippedCommitChecks] : [];
  }

  /**
   * 生成验收证据（验收卡、冻结的验收内容）。顺序很重要：
   * 先检测外部驱动（命中则不读取任何内容、不运行检查）→ 算 tree（冻结）→ 跑检查 → 再算 tree；
   * 检查改动了文件则检查结果作废，并把检查之后的内容作为新的验收内容（改动清单如实列出，用户看到的就是将要保存的）。
   */
  /** 统一证据身份上下文：验收卡/试检查/保存门禁都用它做同一套身份校验。 */
  private evidenceContextFor(t: Task) {
    const round = t.currentRound ?? 1;
    return {
      taskId: t.id,
      round,
      ...(t.acceptanceRev !== undefined ? { acceptanceRev: t.acceptanceRev } : {}),
      ...(t.acceptanceRev !== undefined && t.acceptedTree ? { acceptanceVersion: `${t.acceptedTree.slice(0, 12)}-${t.acceptanceRev}` } : {}),
      ...(t.acceptedTree ? { acceptedTree: t.acceptedTree } : {}),
      ...(t.binding?.repoPath ? { projectRoot: t.binding.repoPath } : {}),
      ...(t.worktree?.path ? { worktreePath: t.worktree.path } : {}),
      ...(t.evidenceInvalid?.reason ? { deepInvalidReason: t.evidenceInvalid.reason } : {}),
      ...(t.scopeReview ? { scopeReview: t.scopeReview } : {}),
    };
  }

  private async buildEvidence(t: Task, opts: { acceptCurrentScope?: boolean } = {}): Promise<void> {
    const wt = t.worktree!;
    const repo = this.opts.repo;
    const start = t.gitStart ?? { mainHeadAtStart: await G.headSha(repo), worktreeHeadAtStart: await G.headSha(wt.path), worktreePath: wt.path };
    t.gitBinding = { ...start, mainHeadAtEnd: await G.headSha(repo), worktreeHeadAtEnd: await G.headSha(wt.path) };
    this.log(t, 'state', `Git：主线 ${t.gitBinding.mainHeadAtStart.slice(0, 8)}→${t.gitBinding.mainHeadAtEnd.slice(0, 8)}，工作树 ${t.gitBinding.worktreeHeadAtStart.slice(0, 8)}→${t.gitBinding.worktreeHeadAtEnd.slice(0, 8)}`);
    delete t.acceptedTree;
    delete t.checksVoid;
    delete t.uncheckedConfirm;
    delete t.evidenceInvalid;
    t.acceptanceRev = (t.acceptanceRev ?? 0) + 1; // 每次生成验收证据（含重新检查）版本加一：旧版本的确认请求一律作废

    let drivers = await G.detectExternalDrivers(wt.path);
    if (drivers.supported) drivers = await G.detectExternalDrivers(repo);
    if (!drivers.supported) {
      this.log(t, 'error', `${drivers.reason}：${drivers.drivers.join('；')}`, 'host');
      t.card = blockedCard(drivers.reason, drivers.drivers, t.gitBinding);
      return;
    }
    t.customCommitChecks = await G.hasCustomCommitChecks(repo);

    let changes = await G.diffSummary(wt);
    const tree1 = await G.computeTree(repo, wt.path);
    const checkEnv: 'sandbox' | 'local' = t.plan?.capabilities.constructionMode === 'full_trust' ? 'local' : 'sandbox';
    const roundNo = t.currentRound ?? 1;
    t.roundEndedAt = new Date().toISOString();
    // 证据身份：任务 / 轮次 / 验收版本 / 被验收内容 tree / 任务基线提交（用于核对测试范围是否被削弱）
    const identity: EvidenceIdentityContext = {
      projectRoot: repo,
      taskId: t.id,
      round: roundNo,
      acceptanceRev: t.acceptanceRev,
      testedTree: tree1,
      baselineRev: wt.baseSha,
      ...(t.checkAuth?.scope ? { approvedScope: t.checkAuth.scope } : {}),
    };
    let checks: CheckResult[] = [];
    let checkProofs: StoredCheckProof[] = [];
    if (this.opts.runChecks !== false) {
      const checkSandbox = await this.sandboxForTask(t);
      for (const name of ['build', 'test'] as const) {
        const c = await runCheck(wt.path, name, checkSandbox, {
          authorizedDigest: t.checkAuth?.digest,
          ...(t.plan?.capabilities ? { capabilities: t.plan.capabilities } : {}),
          taskId: t.id,
          fullTrustRecords: this.store,
          identity,
          ...(checkSandbox?.kind ? { sandboxKind: checkSandbox.kind } : {}),
          ...(opts.acceptCurrentScope ? { acceptCurrentScope: true } : {}),
        });
        this.log(t, 'check', `${name}: ${c.status}${c.status === 'unverified' ? `（${c.unknownReason}）` : ''}`);
        checks.push(c);
      }
      checkProofs = toStoredCheckProofs(checks, checkEnv, new Date().toISOString());
    }
    let tree = tree1;
    if (checks.length) {
      const tree2 = await G.computeTree(repo, wt.path);
      if (tree2 !== tree1) {
        // 检查期间被测源码被改动：检查结果作废（证据失效），绝不当作通过
        t.checksVoid = MESSAGES.checksModified;
        this.log(t, 'check', MESSAGES.checksModified, 'host');
        checks = checks.map((c): CheckResult => ({
          name: c.name,
          status: 'unverified',
          unknownReason: 'source_changed_during_check',
          reason: MESSAGES.checksModified,
          output: '',
          durationMs: 0,
          ...(c.evidence ? { evidence: { ...c.evidence, verdict: 'unverified', valid: false, invalidReason: 'source_changed_during_check' } } : {}),
        }));
        checkProofs = checkProofs.map((p): StoredCheckProof => ({
          ...p,
          status: 'unverified',
          unavailableReason: MESSAGES.checksModified,
          ...(p.evidence ? { evidence: { ...p.evidence, verdict: 'unverified', valid: false, invalidReason: 'source_changed_during_check' } } : {}),
        }));
        changes = await G.diffSummary(wt);
        tree = tree2;
      }
    }
    // 测试范围被削弱 / 内容变化 / 验证基础设施被修改：记录复核要求，自动通过被阻断，等待用户明确重新确认。
    const testProof = checkProofs.find((p) => p.name === 'test');
    const scopeKind = testProof?.evidence?.scope.kind;
    t.currentChecks = checkProofs;
    t.acceptedTree = tree;
    if (!opts.acceptCurrentScope && testProof?.evidence && (scopeKind === 'assessed_weakened' || scopeKind === 'assessed_needs_review')) {
      const key = testProof.evidence.scope.fingerprint ?? configFingerprintKey(testProof.evidence.config);
      const execKey = testProof.evidence.scope.executionFingerprint;
      const prev = t.scopeReview;
      // 用户确认必须绑定「其实际查看的内容 + 静态范围 + 实际执行清单」：任一变化都会让旧确认失效。
      const stillSame = !!prev?.confirmedAt && prev.scopeFingerprint === key
        && (prev.executionFingerprint ?? '') === (execKey ?? '')
        && prev.contentFingerprint === tree && prev.acceptanceVersion === acceptanceVersion(t);
      if (!stillSame) {
        t.scopeReview = {
          kind: scopeKind === 'assessed_weakened' ? 'weakened' : 'changed',
          reasons: testProof.evidence.scope.reasons,
          scopeFingerprint: key,
          ...(execKey ? { executionFingerprint: execKey } : {}),
          contentFingerprint: tree,
          acceptanceVersion: acceptanceVersion(t),
          detectedAt: new Date().toISOString(),
        };
      }
    } else if (!opts.acceptCurrentScope) {
      delete t.scopeReview;
    }
    const savedRoundRef = await G.saveRoundRef(repo, {
      taskId: t.id,
      round: roundNo,
      tree,
      parent: wt.baseSha,
    });
    t.card = buildCard({
      exit: t.exit!,
      changes,
      checks,
      criteria: t.criteria,
      previewed: t.previewed,
      denied: t.denied,
      deniedAcks: t.deniedAcks,
      git: t.gitBinding,
      acceptedTree: tree,
      overallConfirmed: t.overallConfirmed === true,
      notes: this.cardNotes(t),
      ...(t.checksVoid ? { checksVoid: t.checksVoid } : {}),
      evidenceContext: this.evidenceContextFor(t),
    });
    this.syncCurrentRound(t, {
      roundBaseSha: wt.baseSha,
      roundCommit: savedRoundRef.commit,
      roundRef: savedRoundRef.ref,
    });
  }

  private async review(t: Task): Promise<Task> {
    await this.buildEvidence(t);
    await this.fire(t, 'review');
    return t;
  }

  /**
   * 重新检查：副本内容在确认之后变了（验收失效），或用户想重新核对。
   * 清空此前的全部确认，按当前内容重新生成验收证据；之后必须重新确认。
   */
  async recheck(id: string): Promise<Task> {
    if (!this.enter(id)) throw new Error(MESSAGES.busy);
    try {
      const t = await this.load(id);
      if (!['reviewing', 'save_failed_unmerged'].includes(t.state) || !t.worktree) throw new Error('任务不在验收阶段。');
      t.criteria.forEach((c) => {
        delete c.decision;
        delete c.note;
      });
      t.previewed = false;
      t.previewSkipped = false;
      t.overallConfirmed = false;
      delete t.overallDecision;
      delete t.overallNote;
      delete t.lastSave;
      delete t.trialChecks;
      delete t.scopeReview;
      delete t.evidenceInvalid;
      t.deniedAcks = t.denied.map(() => false);
      await this.buildEvidence(t);
      await this.persist(t);
      return t;
    } finally {
      this.leave(id);
    }
  }

  /**
   * 用户明确确认「已知晓测试范围被削弱 / 验证基础设施被修改，仍按当前范围验收」。
   * 只有用户主动操作才会走到这里；自动反馈闭环不得调用本方法。
   * 确认会绑定当前验收版本与测试范围指纹，内容和验收版本变化后自动失效。
   */
  async confirmScopeChange(id: string): Promise<Task> {
    if (!this.enter(id)) throw new Error(MESSAGES.busy);
    try {
      const t = await this.load(id);
      if (t.state !== 'reviewing' && t.state !== 'save_failed_unmerged') throw new Error('任务不在验收阶段。');
      if (!t.scopeReview || t.scopeReview.confirmedAt) throw new Error('这个任务没有需要重新确认的测试范围变化。');
      if (!t.worktree) throw new Error('任务副本不存在，不能重新确认范围。');
      // 1) 确认必须绑定「用户实际查看的内容」：版本、内容 tree、范围指纹任一变化都拒绝旧确认
      if (t.scopeReview.acceptanceVersion !== acceptanceVersion(t)) throw new Error('验收版本已经变化，请重新检查后再确认。');
      const currentTree = await G.computeTree(this.opts.repo, t.worktree.path);
      if (!t.acceptedTree || currentTree !== t.acceptedTree || t.scopeReview.contentFingerprint !== currentTree) {
        throw new Error('你查看之后任务内容又发生了变化，旧的确认已失效，请重新检查后再确认。');
      }
      const testProof = (t.currentChecks ?? []).find((c) => c.name === 'test');
      const snap = await currentScopeSnapshot(t.worktree.path, testProof?.evidence?.report?.execution);
      const staticSame = snap.scopeFingerprint === t.scopeReview.scopeFingerprint;
      const executionSame = (snap.executionFingerprint ?? '') === (t.scopeReview.executionFingerprint ?? '');
      if (!staticSame || !executionSame) {
        throw new Error('测试范围（含实际执行的测试用例清单）在你查看之后又发生了变化，请重新检查后再确认。');
      }
      const reasons = [...t.scopeReview.reasons];
      // R4-03：记录“用户实际查看/确认”的绑定快照，重新执行后必须逐项复核
      const reviewedTree = currentTree;
      const reviewedStatic = t.scopeReview.scopeFingerprint;
      const reviewedExecution = t.scopeReview.executionFingerprint;
      // 2) 重新确认前清空旧的验收决定（确认针对的是新的范围/内容，旧确认不能沿用）
      t.criteria.forEach((c) => {
        delete c.decision;
        delete c.note;
      });
      t.previewed = false;
      t.previewSkipped = false;
      delete t.overallConfirmed;
      delete t.overallDecision;
      delete t.overallNote;
      delete t.lastSave;
      delete t.trialChecks;
      delete t.evidenceInvalid;
      delete t.uncheckedConfirm;
      t.deniedAcks = t.denied.map(() => false);
      // 3) 按用户确认的当前范围重新生成证据
      await this.buildEvidence(t, { acceptCurrentScope: true });
      // 4) 绑定确认：新验收版本 + 新内容指纹 + 已核对的静态范围与实际执行清单（保存/试合并会消费它）
      const newTest = (t.currentChecks ?? []).find((c) => c.name === 'test');
      // R4-LAST-DELTA：重新执行必须产生**有效的新证据与执行清单**；缺失时不得用旧指纹回填。
      const newStatic = newTest?.evidence?.scope.fingerprint;
      const newExecution = newTest?.evidence?.scope.executionFingerprint;
      const missingNewEvidence = !newTest?.evidence || !newStatic || !newExecution;
      // CLOSEOUT-01 修订二：只凭 evidence 对象 / 静态指纹 / 执行指纹“存在”不能认定重跑证据有效。
      // 新的 test 证据必须通过与保存门禁完全相同的统一裁决（失败优先、身份、报告完整性、
      // stdout 交叉核对、范围确认）才算有效；裁决不过就继续待确认，并继续阻断保存。
      const rerunAdj = adjudicateTaskEvidence(t);
      const newTestTrusted = newTest !== undefined && rerunAdj.test?.status === 'verified';
      // R4-03：重新执行的结果必须与用户查看时的内容/静态范围/实际执行清单完全一致；
      // 任何变化（含缺少有效新证据或证据未通过裁决）都重新进入待确认，绝不把新结果自动登记为用户已授权。
      const rerunChanged = missingNewEvidence
        || !newTestTrusted
        || (t.acceptedTree ?? '') !== reviewedTree
        || newStatic !== reviewedStatic
        || (newExecution ?? '') !== (reviewedExecution ?? '');
      if (rerunChanged) {
        t.scopeReview = {
          kind: 'changed',
          reasons: [
            ...reasons,
            missingNewEvidence
              ? '确认后重新执行检查没有取得有效的测试证据或实际执行清单'
              : !newTestTrusted
                ? '确认后重新执行检查没有取得经统一裁决可信的测试结果（报告完整性或 stdout 交叉核对未通过）'
                : '确认后重新执行检查时，内容/静态范围/实际执行的测试清单发生了变化',
          ],
          scopeFingerprint: newStatic ?? reviewedStatic,
          ...(newExecution ?? reviewedExecution ? { executionFingerprint: newExecution ?? reviewedExecution } : {}),
          contentFingerprint: t.acceptedTree ?? reviewedTree,
          acceptanceVersion: acceptanceVersion(t),
          detectedAt: new Date().toISOString(),
        };
        await this.persist(t);
        throw new Error('确认后重新执行检查时没有取得有效证据或内容/范围发生变化，请重新检查后再确认。');
      }
      t.scopeReview = {
        kind: 'changed',
        reasons,
        scopeFingerprint: newStatic,
        ...(newExecution ? { executionFingerprint: newExecution } : {}),
        contentFingerprint: t.acceptedTree ?? currentTree,
        acceptanceVersion: acceptanceVersion(t),
        detectedAt: t.scopeReview?.detectedAt ?? new Date().toISOString(),
        confirmedAt: new Date().toISOString(),
      };
      this.log(t, 'message', `你已确认：已知晓测试范围/内容变化（${reasons.join('；')}），并按当前范围重新验收。`, 'host');
      await this.persist(t);
      return t;
    } finally {
      this.leave(id);
    }
  }

  /** 用户对验收标准逐条确认/否决，或标记已试用。只改用户输入，不改自动检查结果。 */
  async confirm(id: string, update: { criterion?: number; decision?: 'confirmed' | 'rejected'; note?: string; previewed?: boolean; previewSkipped?: boolean; deniedAck?: number; overall?: boolean; overallDecision?: 'confirmed' | 'rejected' }) {
    if (!this.enter(id)) throw new Error(MESSAGES.busy); // 与保存/放弃/撤销/重新检查互斥，避免同时改同一份记录
    try {
      return await this.confirmInner(id, update);
    } finally {
      this.leave(id);
    }
  }

  private async confirmInner(id: string, update: { criterion?: number; decision?: 'confirmed' | 'rejected'; note?: string; previewed?: boolean; previewSkipped?: boolean; deniedAck?: number; overall?: boolean; overallDecision?: 'confirmed' | 'rejected' }) {
    const t = await this.load(id);
    if (t.state !== 'reviewing' || !t.card) throw new Error('任务不在验收阶段。');
    if (t.card.items.some((i) => i.key === 'drivers')) throw new Error(MESSAGES.externalDriver);
    if (update.overall !== undefined || update.overallDecision !== undefined) {
      if (t.criteria.length > 0) throw new Error('这个任务有验收标准，请逐条确认。');
      const dec = update.overallDecision ?? (update.overall ? 'confirmed' : undefined);
      if (dec === 'confirmed') {
        t.overallConfirmed = true;
        t.overallDecision = 'confirmed';
        delete t.overallNote;
      } else if (dec === 'rejected') {
        t.overallConfirmed = false;
        t.overallDecision = 'rejected';
        const note = update.note?.trim();
        if (note) t.overallNote = note;
        else delete t.overallNote;
      } else {
        t.overallConfirmed = update.overall;
        if (!t.overallConfirmed) delete t.overallDecision;
      }
    }
    if (update.criterion !== undefined) {
      const c = t.criteria[update.criterion];
      if (!c || !update.decision) throw new Error('无效的验收标准。');
      c.decision = update.decision;
      if (update.decision === 'confirmed') {
        delete c.note;
      } else {
        const note = update.note?.trim();
        if (note) c.note = note;
        else delete c.note;
      }
    }
    if (update.previewed !== undefined) {
      t.previewed = update.previewed;
      if (update.previewed) t.previewSkipped = false;
    }
    if (update.previewSkipped !== undefined) {
      t.previewSkipped = update.previewSkipped;
      if (update.previewSkipped) t.previewed = false;
    }
    if (update.deniedAck !== undefined) {
      if (!t.denied[update.deniedAck]) throw new Error('无效的被拒绝操作。');
      t.deniedAcks[update.deniedAck] = true;
    }
    const prev = t.card;
    // 用存储的宿主证据重建检查结果：用户确认只改用户输入，绝不把人工确认变成「自动检查通过」
    const checks = checkResultsFromStored(t.currentChecks);
    t.card = buildCard({
      exit: t.exit!,
      changes: prev.changes,
      checks,
      criteria: t.criteria,
      previewed: t.previewed,
      denied: t.denied,
      deniedAcks: t.deniedAcks,
      overallConfirmed: t.overallConfirmed === true,
      notes: this.cardNotes(t),
      ...(t.acceptedTree ? { acceptedTree: t.acceptedTree } : {}),
      ...(t.checksVoid ? { checksVoid: t.checksVoid } : {}),
      ...(t.evidenceInvalid ? { evidenceInvalid: t.evidenceInvalid.reason } : {}),
      ...(t.gitBinding ? { git: t.gitBinding } : {}),
      evidenceContext: this.evidenceContextFor(t),
    });
    this.syncCurrentRound(t);
    await this.persist(t);
    return t;
  }

  private latestRunAiMessages(timeline: TimelineEntry[]): string[] {
    let startIdx = 0;
    for (let i = timeline.length - 1; i >= 0; i--) {
      const e = timeline[i]!;
      if (e.kind === 'state' && e.text.endsWith('→ running')) {
        startIdx = i;
        break;
      }
    }
    return timeline
      .slice(startIdx)
      .filter((e) => {
        const { source: origin } = e;
        return e.kind === 'message' && origin !== 'host';
      })
      .map((e) => e.text);
  }

  private upsertRound(t: Task, nextRound: TaskRound): void {
    const rounds = [...(t.rounds ?? [])];
    const idx = rounds.findIndex((r) => r.round === nextRound.round);
    if (idx >= 0) rounds[idx] = nextRound;
    else rounds.push(nextRound);
    rounds.sort((a, b) => a.round - b.round);
    t.rounds = rounds;
  }

  /** 将当前轮次的完整成果与确认记录写入 Task.rounds 对应条目（不得覆盖历史轮次）。 */
  private syncCurrentRound(
    t: Task,
    roundGit?: { roundBaseSha: string; roundCommit: string; roundRef: string },
  ): void {
    const roundNo = t.currentRound ?? 1;
    t.currentRound = roundNo;
    const prev = t.rounds?.find((r) => r.round === roundNo);
    const snap: TaskRound = {
      round: roundNo,
      startedAt: prev?.startedAt ?? t.roundStartedAt ?? t.createdAt,
      ...(t.roundEndedAt ? { endedAt: t.roundEndedAt } : prev?.endedAt ? { endedAt: prev.endedAt } : {}),
      ...(prev?.feedback ? { feedback: prev.feedback } : {}),
      ...(prev?.executionKind ? { executionKind: prev.executionKind } : t.executionKind ? { executionKind: t.executionKind } : {}),
      ...(t.plan?.capabilities ? { capabilities: structuredClone(t.plan.capabilities) } : prev?.capabilities ? { capabilities: prev.capabilities } : {}),
      ...(t.executorId ? { executorId: t.executorId } : {}),
      ...(t.executorName ? { executorName: t.executorName } : {}),
      ...(t.model ? { model: t.model } : {}),
      ...(t.effectivePermissions ? { effectivePermissions: structuredClone(t.effectivePermissions) } : {}),
      ...(t.exit ? { exit: structuredClone(t.exit) } : {}),
      ...(t.gitBinding ? { gitBinding: structuredClone(t.gitBinding) } : {}),
      ...(t.acceptedTree ? { acceptedTree: t.acceptedTree } : {}),
      ...(roundGit?.roundBaseSha ? { roundBaseSha: roundGit.roundBaseSha } : prev?.roundBaseSha ? { roundBaseSha: prev.roundBaseSha } : {}),
      ...(roundGit?.roundCommit ? { roundCommit: roundGit.roundCommit } : prev?.roundCommit ? { roundCommit: prev.roundCommit } : {}),
      ...(roundGit?.roundRef ? { roundRef: roundGit.roundRef } : prev?.roundRef ? { roundRef: prev.roundRef } : {}),
      ...(t.checksVoid ? { checksVoid: t.checksVoid } : {}),
      denied: structuredClone(t.denied ?? []),
      deniedAcks: [...(t.deniedAcks ?? [])],
      criteria: t.criteria.map((c) => ({
        text: c.text,
        ...(c.decision ? { decision: c.decision } : {}),
        ...(c.note ? { note: c.note } : {}),
      })),
      ...(t.overallConfirmed !== undefined ? { overallConfirmed: t.overallConfirmed } : {}),
      ...(t.overallDecision ? { overallDecision: t.overallDecision } : {}),
      ...(t.overallNote ? { overallNote: t.overallNote } : {}),
      checks: structuredClone(t.currentChecks ?? []),
      ...(t.card ? { card: structuredClone(t.card) } : {}),
      aiMessages: this.latestRunAiMessages(t.timeline),
      ...(prev?.importedReportSummary ? { importedReportSummary: prev.importedReportSummary } : {}),
      ...(prev?.realityDiscrepancies ? { realityDiscrepancies: prev.realityDiscrepancies } : {}),
    };
    this.upsertRound(t, snap);
  }

  /** 若任务停在 stopped / timed_out / exec_failed / exec_succeeded（尚未进入 reviewing），先补齐验收态以便继续或放弃。 */
  async ensureReviewed(id: string): Promise<Task> {
    const t = await this.load(id);
    if (canFire(t.state, 'review')) return this.review(t);
    return t;
  }

  /**
   * 准备继续执行或退回修改：保留原 task.worktree 与历史 rounds，清空当前轮次工作区确认字段并将状态迁移至 approved（或可进一步退回 planned 调整权限）。
   */
  async prepareContinue(id: string, instruction: string, opts: { transitionToPlanned?: boolean } = {}): Promise<{ task: Task; prompt: string }> {
    const t = await this.ensureReviewed(id);
    if (t.manualReview) throw new Error(MESSAGES.abnormal);
    if (t.card?.items.some((i) => i.key === 'drivers')) throw new Error(MESSAGES.externalDriver);
    if (t.card) this.syncCurrentRound(t);

    const nextRound = Math.max(t.currentRound ?? 1, ...(t.rounds ?? []).map((r) => r.round)) + 1;
    t.currentRound = nextRound;
    t.pendingFeedback = instruction;

    t.criteria.forEach((c) => {
      delete c.decision;
      delete c.note;
    });
    t.previewed = false;
    t.previewSkipped = false;
    t.overallConfirmed = false;
    delete t.overallDecision;
    delete t.overallNote;
    delete t.acceptedTree;
    delete t.checksVoid;
    delete t.uncheckedConfirm;
    delete t.lastSave;
    delete t.trialChecks;
    delete t.conflict;
    delete t.card;
    delete t.exit;
    delete t.currentChecks;
    delete t.roundStartedAt;
    delete t.roundEndedAt;
    t.denied = [];
    t.deniedAcks = [];
    this.log(t, 'message', `第 ${nextRound} 轮修改说明：${instruction}`, 'host');
    await this.fire(t, 'request_fix'); // fire 会持久化，必须在清空之后
    if (opts.transitionToPlanned) {
      delete t.checkAuth;
      delete t.fullTrustConfirmedAt;
      t.reapproveNotice = `修改权限后，需要重新点击「批准并开工」才能开始第 ${nextRound} 轮`;
      await this.fire(t, 'edit_plan');
    }
    return { task: t, prompt: `${buildPrompt(t)}\n\n上一次结果需要修改：${instruction}` };
  }

  async requestFix(id: string, instruction: string): Promise<Task> {
    const { prompt } = await this.prepareContinue(id, instruction);
    return this.start(id, prompt);
  }

  /**
   * 阶段 6：冲突后「让 AI 在最新项目上重做这部分」。
   * 先通过独立临时 worktree 验证非冲突改动可合并到当前主项目，再干净更新任务副本并清空冲突标记；
   * 若更新过程中发现新冲突或异常，立即中止并保持原副本原样，绝不遗留冲突标记直接开工。
   */
  async prepareConflictRedo(
    id: string,
  ): Promise<{ ok: true; task: Task; prompt: string } | { ok: false; message: string; files?: string[] }> {
    if (!this.enter(id)) return { ok: false, message: MESSAGES.busy };
    try {
      const t = await this.load(id);
      const repo = this.opts.repo;
      if (t.manualReview) return { ok: false, message: MESSAGES.abnormal };
      if (t.state !== 'save_failed_unmerged' || !t.worktree || !t.binding) {
        return { ok: false, message: '这个任务当前没有可重做的保存冲突。' };
      }
      if (t.card?.items.some((i) => i.key === 'drivers')) return { ok: false, message: MESSAGES.externalDriver };
      for (const dir of [t.worktree.path, repo]) {
        const d = await G.detectExternalDrivers(dir);
        if (!d.supported) return { ok: false, message: MESSAGES.externalDriver, files: d.drivers };
      }
      if ((await fs.realpath(repo)) !== t.binding.repoPath) return { ok: false, message: MESSAGES.repoChanged };
      if ((await G.currentBranch(repo)) !== t.binding.branch) return { ok: false, message: MESSAGES.branchChanged };
      const dirty = await G.dirtyFiles(repo);
      if (dirty.length > 0) {
        return { ok: false, message: MESSAGES.dirtyMain, files: dirty };
      }

      const mainHead = await G.headSha(repo);
      const taskTree = t.acceptedTree ?? (await G.computeTree(repo, t.worktree.path));
      const knownFiles = t.conflict?.files ?? [];
      const againstHead = t.conflict?.againstHead ?? mainHead;
      const conflictRefsText = await this.buildConflictRedoReferences(
        repo,
        t.worktree.baseSha,
        taskTree,
        againstHead,
        knownFiles,
      );

      const upd = await G.prepareWorktreeRedoOnMain(repo, t.worktree, {
        taskId: t.id,
        taskTree,
        mainHead,
        knownConflictFiles: knownFiles,
        againstHead,
      });
      if (!upd.ok) {
        return {
          ok: false,
          message: upd.detail,
          ...(upd.conflictFiles.length ? { files: upd.conflictFiles } : {}),
        };
      }

      const conflictTarget = t.conflict?.otherGoal
        ? `与已保存的任务「${t.conflict.otherGoal}」的改动发生冲突`
        : '与项目里后来的改动发生冲突';
      const fileText = knownFiles.length ? knownFiles.join('、') : '部分文件';
      const baseInstruction = `上一次保存时，${fileText} ${conflictTarget}。现已将任务副本更新到主项目最新版本，请基于最新代码重新修改这部分，不要覆盖主项目里新合入的改动。`;
      const instruction = conflictRefsText
        ? `${baseInstruction}\n\n这是你上一轮的版本，与项目里新的改动冲突了，请在最新版本的基础上重新实现这部分：\n\n${conflictRefsText}`
        : baseInstruction;

      t.worktree.baseSha = mainHead;
      t.binding.baseHead = mainHead;
      delete t.conflict;
      this.log(t, 'message', '已将任务副本更新到主项目最新版本，准备进入新一轮修改。', 'host');
      await this.persist(t);

      const prepared = await this.prepareContinue(t.id, instruction);
      return { ok: true, ...prepared };
    } finally {
      this.leave(id);
    }
  }

  /**
   * 仅针对发生冲突的文件读取上一轮提交/tree 的版本，供冲突重做反馈参考：
   * - 总行数 <= 200 附完整内容；
   * - 总行数 > 200 仅截取与主线变动碰撞的冲突相关片段。
   */
  private async buildConflictRedoReferences(
    repo: string,
    baseSha: string,
    taskTree: string,
    againstHead: string,
    conflictFiles: string[],
  ): Promise<string> {
    if (!conflictFiles.length) return '';
    const maxBytes = PREVIEW_LIMITS.maxBytes * 2;
    const blocks: string[] = [];
    for (const file of conflictFiles.slice(0, PREVIEW_LIMITS.maxFiles)) {
      const prevBlob = await G.readBlob(repo, taskTree, file, maxBytes).catch(() => ({ kind: 'missing' as const }));
      if (prevBlob.kind === 'missing') {
        blocks.push(`### ${file}\n（你在上一轮删除了该文件，而主项目后续修改了它）`);
        continue;
      }
      if (prevBlob.kind === 'too_large' || prevBlob.text.includes('\0') || prevBlob.text.includes('\uFFFD')) {
        blocks.push(`### ${file}\n（上一轮版本为二进制或过大文件，未附原文）`);
        continue;
      }
      const baseBlob = await G.readBlob(repo, baseSha, file, maxBytes).catch(() => ({ kind: 'missing' as const }));
      const mainBlob = await G.readBlob(repo, againstHead, file, maxBytes).catch(() => ({ kind: 'missing' as const }));
      const extract = extractConflictSnippet(
        baseBlob.kind === 'ok' ? baseBlob.text : null,
        prevBlob.text,
        mainBlob.kind === 'ok' ? mainBlob.text : null,
      );
      if (!extract.truncated) {
        blocks.push(`### ${file}（共 ${extract.totalLines} 行，上一轮完整内容）\n\`\`\`\n${extract.sections[0]?.text ?? ''}\n\`\`\``);
      } else {
        const snippetParts = extract.sections
          .map((s) => `第 ${s.startLine}–${s.endLine} 行：\n\`\`\`\n${s.text}\n\`\`\``)
          .join('\n');
        blocks.push(`### ${file}（共 ${extract.totalLines} 行，超过 200 行，仅截取冲突相关片段）\n${snippetParts}`);
      }
    }
    return blocks.join('\n\n');
  }

  // ───────────────────────── 保存 / 放弃 / 撤销 / 清理（B4） ─────────────────────────

  /** 同一任务的保存/放弃/撤销/清理互斥：进行中再次调用被拒绝（必须在第一个 await 之前同步登记） */
  private busy = new Set<string>();
  private enter(id: string): boolean {
    if (this.busy.has(id)) return false;
    this.busy.add(id);
    return true;
  }
  private leave(id: string): void {
    this.taskSandboxes.delete(id);
    this.busy.delete(id);
  }
  private busyFail(): OpFail {
    return { ok: false, reason: 'busy', detail: MESSAGES.busy };
  }

  private beginOp(t: Task, kind: OpLog['kind'], extra: Partial<OpLog> = {}): void {
    t.op = { kind, startedAt: new Date().toISOString(), phase: 'started', steps: [], ...extra };
  }
  private opStep(t: Task, name: string, ok: boolean, detail?: string): void {
    t.op?.steps.push({ at: new Date().toISOString(), name, ok, ...(detail ? { detail } : {}) });
  }
  /** 进入下一阶段并立即落盘 */
  private async opPhase(t: Task, phase: OpLog['phase'], patch: Partial<OpLog> = {}): Promise<void> {
    if (!t.op) return;
    Object.assign(t.op, patch, { phase });
    await this.persist(t);
  }
  private endOp(t: Task, phase: 'finished' | 'interrupted'): void {
    if (!t.op) return;
    t.op.phase = phase;
    t.op.finishedAt = new Date().toISOString();
  }
  private recordCleanup(t: Task, c: G.CleanupResult): void {
    t.cleanup = { at: new Date().toISOString(), steps: c.steps };
    for (const s of c.steps) this.opStep(t, `清理：${s.step}`, s.ok, s.error);
  }

  private async findProjectLock(excludeTaskId: string): Promise<Task | null> {
    for (const listed of await this.store.list()) {
      if (listed.id === excludeTaskId) continue;
      const task = this.decorateTask(listed);
      if (task.manualReview) return task;
    }
    return null;
  }

  private emitSaveProgress(taskId: string, saveSteps: SaveProgressStep[], finished: boolean): void {
    this.emit('save_progress', {
      taskId,
      saveSteps: saveSteps.map((s) => ({ ...s })),
      finished,
    } satisfies SaveProgressEvent);
  }

  private async describeProjectMovement(
    repo: string,
    baseHead: string,
    currentHead: string,
    excludeTaskId: string,
  ): Promise<string> {
    if (baseHead === currentHead) return '没有新的改动';
    const commits = await G.firstParentCommitsAfter(repo, baseHead).catch(() => null);
    if (!commits || commits.length === 0) return '有：项目里后来的改动';
    const latest = commits[0]!;
    const tasks = await this.store.list();
    const owner = tasks.find((x) => x.id !== excludeTaskId && x.saveRecord?.mergeCommit === latest.sha);
    if (owner) {
      const name = scrubAiText(owner.plan?.goal ?? owner.request);
      return commits.length === 1 ? `有：「${name}」刚保存过` : `有：「${name}」等 ${commits.length} 次改动`;
    }
    const saveMsg = latest.message.match(/^studio: 保存「(.+)」$/);
    if (saveMsg) {
      const name = scrubAiText(saveMsg[1]!);
      return commits.length === 1 ? `有：「${name}」刚保存过` : `有：「${name}」等 ${commits.length} 次改动`;
    }
    const undoMsg = latest.message.match(/^studio: 撤销「(.+)」$/);
    if (undoMsg) {
      return `有：刚刚撤销了「${scrubAiText(undoMsg[1]!)}」`;
    }
    return commits.length === 1 ? '有：项目里后来的改动' : `有：项目里后来的 ${commits.length} 次改动`;
  }

  /**
   * 从主线保存记录里查找冲突位置（conflictFiles）对应哪个已保存任务。
   * 仅匹配确定与冲突文件有交集且能关联到已保存任务（或工作台保存提交）的记录，找不到则省略。
   */
  private async findConflictSource(
    repo: string,
    baseHead: string,
    conflictFiles: string[],
    excludeTaskId: string,
  ): Promise<Omit<ConflictInfo, 'files' | 'againstHead' | 'at'>> {
    const commits = await G.firstParentCommitsAfter(repo, baseHead).catch(() => null);
    if (!commits || !commits.length) return {};
    const tasks = await this.store.list();
    const targetSet = new Set(conflictFiles);
    for (const c of commits) {
      if (targetSet.size > 0) {
        const touched = await G.changedFilesInCommit(repo, c.sha).catch(() => []);
        if (!touched.some((f) => targetSet.has(f))) continue;
      }
      const owner = tasks.find((x) => x.id !== excludeTaskId && x.saveRecord?.mergeCommit === c.sha);
      if (owner) {
        return {
          otherTaskId: owner.id,
          otherGoal: scrubAiText(owner.plan?.goal ?? owner.request),
          ...(owner.saveRecord?.savedAt ? { otherSavedAt: owner.saveRecord.savedAt } : {}),
        };
      }
      const saveMsg = c.message.match(/^studio: 保存「(.+)」$/);
      if (saveMsg) {
        return {
          otherGoal: scrubAiText(saveMsg[1]!),
          ...(c.date ? { otherSavedAt: c.date } : {}),
        };
      }
    }
    return {};
  }

  private projectLockFail(blocker: Task): OpFail {
    const goal = blocker.plan?.goal ?? blocker.request;
    return {
      ok: false,
      reason: 'project_locked',
      detail: `项目中有任务「${goal}」处于异常状态（恢复未确认），请先处理那个任务后再保存或撤销。`,
      blockingTaskId: blocker.id,
      blockingTask: goal,
    };
  }

  private async clearUncheckedConfirm(t: Task): Promise<void> {
    if (!t.uncheckedConfirm) return;
    delete t.uncheckedConfirm;
    await this.persist(t);
  }

  private async runTrialChecks(t: Task, trialPath: string, testedTree: string, trialCommit: string): Promise<ProjectChecksOutcome> {
    if (this.opts.runChecks === false) {
      const detected = await detectScripts(trialPath);
      const hasScripts = Object.keys(detected).length > 0;
      return hasScripts
        ? {
            kind: 'unavailable',
            unavailableReason: 'other',
            reasonText: uncheckedReasonText('unavailable', 'other'),
            results: [],
            checked: false,
            summary: { passed: 0, failed: 0 },
            failed: [],
            unverified: [],
          }
        : {
            kind: 'none',
            reasonText: uncheckedReasonText('none'),
            results: [],
            checked: false,
            summary: { passed: 0, failed: 0 },
            failed: [],
            unverified: [],
          };
    }
    // R4-02：普通验收与人工重新确认都必须绑定“实际执行清单”。
    // 期望值优先取用户确认的范围；否则取本次验收的真实测试证据（普通验收路径）。
    const acceptedTest = (t.currentChecks ?? []).find((p) => p.name === 'test')?.evidence;
    const expectedScopeFingerprint = t.scopeReview?.confirmedAt ? t.scopeReview.scopeFingerprint : acceptedTest?.scope.fingerprint;
    const expectedExecutionFingerprint = t.scopeReview?.confirmedAt
      ? t.scopeReview.executionFingerprint
      : acceptedTest?.scope.executionFingerprint;
    return runProjectChecks(trialPath, await this.sandboxForTask(t), {
      authorizedDigest: t.checkAuth?.digest,
      ...(t.plan?.capabilities ? { capabilities: t.plan.capabilities } : {}),
      taskId: t.id,
      fullTrustRecords: this.store,
      identity: {
        projectRoot: this.opts.repo,
        taskId: t.id,
        round: t.currentRound ?? 1,
        acceptanceRev: t.acceptanceRev ?? 0,
        testedTree,
        trialCommit,
        baselineRev: t.worktree?.baseSha ?? '',
        ...(t.checkAuth?.scope ? { approvedScope: t.checkAuth.scope } : {}),
        ...(expectedScopeFingerprint ? { expectedScopeFingerprint } : {}),
        ...(expectedExecutionFingerprint ? { expectedExecutionFingerprint } : {}),
      },
    });
  }

  /** 保存（B4-plan 第 3 节 + 阶段 1 安全保存）：先在临时 worktree 试合并与试检查，再写入主项目；未检查时须确认后才能写入。 */
  async save(id: string, opts: SaveTaskOptions = {}): Promise<SaveResult> {
    if (!this.enter(id)) return this.busyFail();
    try {
      return await withProjectWriteLock(this.opts.repo, () => this.doSave(id, opts));
    } finally {
      this.leave(id);
    }
  }

  /**
   * 保存核心门禁：主动裁决当前证据。证据失效 / 范围未确认 / 真实失败一律在此拦截，
   * 不能依赖界面是否禁用了保存按钮。返回 null 表示可以继续保存流程。
   */
  private evidenceSaveGate(t: Task): SaveResult | null {
    const adj = adjudicateTaskEvidence(t);
    if (adj.hasInvalidated) {
      return { ok: false, reason: 'evidence_invalid', detail: '检查证据已失效（内容、验收版本、项目/副本身份或检查配置发生变化），请重新检查后再保存。' };
    }
    if (adj.needsScopeConfirm) {
      return { ok: false, reason: 'evidence_scope_unconfirmed', detail: '测试范围发生了无法静态证明安全的变化，请先核对并明确重新确认后再保存。' };
    }
    if (adj.hasFailed) {
      return { ok: false, reason: 'not_ready', detail: '还有自动检查没有通过，请先修复或退回修改。' };
    }
    return null;
  }

  private async doSave(id: string, opts: SaveTaskOptions = {}): Promise<SaveResult> {
    const t = await this.load(id);
    const repo = this.opts.repo;
    // R1-03/R1-04：保存核心门禁主动调用统一证据裁决（不依赖 UI 状态、不依赖可能过期的卡片）。
    const evidenceGate = this.evidenceSaveGate(t);
    if (evidenceGate) return evidenceGate;
    const prevPendingPreHead = t.uncheckedConfirm && t.uncheckedConfirm.version === acceptanceVersion(t) ? t.uncheckedConfirm.preHead : undefined;
    const saveSteps = initialSaveSteps();
    const recordSnapshot = (
      reason: LastSaveSnapshot['reason'],
      extra: Omit<LastSaveSnapshot, 'reason' | 'at' | 'saveSteps'> = {},
    ): LastSaveSnapshot => {
      const snap: LastSaveSnapshot = {
        reason,
        at: new Date().toISOString(),
        saveSteps: saveSteps.map((s) => ({ ...s })),
        ...extra,
      };
      t.lastSave = snap;
      return snap;
    };
    const skipRemaining = (fromIdx: number) => {
      for (let i = fromIdx; i < saveSteps.length; i++) {
        saveSteps[i] = { ...saveSteps[i]!, status: 'skipped' };
      }
    };
    const failEarly = async (fail: OpFail, stepDetail?: string, persistSnap = true): Promise<OpFail> => {
      await this.clearUncheckedConfirm(t);
      if (stepDetail) {
        saveSteps[0] = { ...saveSteps[0]!, status: 'failed', detail: stepDetail };
        skipRemaining(1);
        this.emitSaveProgress(t.id, saveSteps, true);
      }
      if (persistSnap && ['reviewing', 'save_failed_unmerged'].includes(t.state)) {
        recordSnapshot(fail.reason, {
          ...(fail.files ? { files: fail.files.map(safeRelPath).filter((x): x is string => !!x) } : {}),
          ...(fail.failedChecks ? { failedChecks: fail.failedChecks } : {}),
          ...(fail.failedCheckCounts ? { failedCheckCounts: fail.failedCheckCounts } : {}),
          ...(fail.totalFailedItems !== undefined ? { totalFailedItems: fail.totalFailedItems } : {}),
          ...(fail.uncheckedKind ? { uncheckedKind: fail.uncheckedKind } : {}),
          ...(fail.unavailableReason ? { unavailableReason: fail.unavailableReason } : {}),
          ...(fail.blockingTaskId ? { blockingTaskId: fail.blockingTaskId } : {}),
          ...(fail.blockingTask ? { blockingTaskGoal: fail.blockingTask } : {}),
        });
        await this.persist(t);
      }
      return fail;
    };
    if (t.manualReview) return failEarly({ ok: false, reason: 'abnormal', detail: MESSAGES.abnormal }, undefined, false);
    if (this.runs.has(id) || this.starting.has(id)) return failEarly({ ok: false, reason: 'not_ready', detail: '任务还在执行，请先停止。' }, undefined, false);
    if (!['reviewing', 'save_failed_unmerged'].includes(t.state)) return failEarly({ ok: false, reason: 'not_ready', detail: MESSAGES.notReady }, undefined, false);
    const blockers = saveBlockers(t);
    const wt = t.worktree;
    const binding = t.binding;
    if (blockers.length || !wt || !binding || !t.acceptedTree) {
      return failEarly({ ok: false, reason: 'not_ready', detail: blockers.length ? blockers.join('') : MESSAGES.notReady }, undefined, false);
    }

    saveSteps[0] = { ...saveSteps[0]!, status: 'running', detail: '正在核对项目状态…' };
    this.emitSaveProgress(t.id, saveSteps, false);

    const lock = await this.findProjectLock(id);
    if (lock) {
      const f = this.projectLockFail(lock);
      return failEarly(f, `「${f.blockingTask}」的保存出了问题还没处理`);
    }

    // 外部驱动检测：任务副本与主项目都要过；命中即停，副本保留，不关闭驱动后继续
    for (const dir of [wt.path, repo]) {
      const d = await G.detectExternalDrivers(dir);
      if (!d.supported) return failEarly({ ok: false, reason: 'external_driver', detail: MESSAGES.externalDriver, files: d.drivers }, '项目使用了暂不支持的文件类型');
    }
    if ((await fs.realpath(repo)) !== binding.repoPath) return failEarly({ ok: false, reason: 'repo_changed', detail: MESSAGES.repoChanged }, '项目位置与开工时不一致');
    if ((await G.currentBranch(repo)) !== binding.branch) return failEarly({ ok: false, reason: 'branch_changed', detail: MESSAGES.branchChanged }, '项目所在分支与开工时不同');
    const dirty = await G.dirtyFiles(repo);
    if (dirty.length) return failEarly({ ok: false, reason: 'dirty_main', detail: MESSAGES.dirtyMain, files: dirty }, `有未保存的改动（${dirty.length} 个文件）`);

    // 验收内容冻结：重新计算副本内容，必须与验收时的 acceptedTree 完全一致
    const tree = await G.computeTree(repo, wt.path);
    if (tree !== t.acceptedTree) {
      this.log(t, 'error', MESSAGES.acceptanceInvalid, 'host');
      delete t.uncheckedConfirm;
      saveSteps[0] = { ...saveSteps[0]!, status: 'failed', detail: '验收后任务副本内容有变动，请重新检查' };
      skipRemaining(1);
      this.emitSaveProgress(t.id, saveSteps, true);
      recordSnapshot('acceptance_invalid');
      await this.persist(t);
      return { ok: false, reason: 'acceptance_invalid', detail: MESSAGES.acceptanceInvalid };
    }

    const goal = t.plan?.goal ?? t.request;
    const preHead = await G.headSha(repo);
    const movementDetail = await this.describeProjectMovement(repo, binding.baseHead, preHead, t.id);
    saveSteps[0] = { ...saveSteps[0]!, status: 'done', detail: movementDetail };
    saveSteps[1] = { ...saveSteps[1]!, status: 'running', detail: '正在临时副本中尝试合并…' };
    this.emitSaveProgress(t.id, saveSteps, false);

    this.beginOp(t, 'save', { preHead });
    await this.persist(t);

    // 任务提交 = 冻结的 tree（父 = 任务基线），不再 add -A；提交内容就是验收内容
    const taskCommit = await G.commitTree(wt.path, t.acceptedTree, wt.baseSha, `studio: ${goal}`);
    this.opStep(t, '生成任务提交', true, taskCommit);
    await this.opPhase(t, 'task_committed', { taskCommit });

    await G.ensureIdentity(repo);

    const trialPath = G.trialWorktreePath(repo, t.id);
    let trialActive = true;
    const cleanupTrial = async (): Promise<void> => {
      if (!trialActive) return;
      trialActive = false;
      const r = await G.removeTrialWorktree(repo, trialPath).catch((err) => ({ ok: false as const, error: String(err) }));
      this.opStep(t, '清理临时副本', r.ok, r.ok ? undefined : r.error);
    };

    await this.opPhase(t, 'trial_merging', { trialWorktreePath: trialPath });
    let checked = false;
    let checkedFinal = false;
    let uncheckedKind: UncheckedKind | undefined;
    let unavailableReason: UnavailableReason | undefined;
    let uncheckedConfirmedAt: string | undefined;
    try {
      await G.createTrialWorktree(repo, trialPath, preHead);
      this.opStep(t, '创建临时副本', true, trialPath);

      // a. 在临时 worktree 里用 --no-ff 合并 taskCommit，得到 trialCommit（主项目完全不被触碰）
      let trialCommit = '';
      try {
        await G.git(trialPath, ['merge', '--no-ff', '-m', `studio: 保存「${goal}」`, taskCommit]);
        trialCommit = await G.headSha(trialPath);
        this.opStep(t, '试合并', true, trialCommit);
        await this.opPhase(t, 'trial_merged', { trialCommit });
      } catch (e) {
        const stderr = e instanceof G.GitError ? e.stderr : String(e);
        const inConflict = await G.mergeInProgress(trialPath).catch(() => false);
        const rawConflictFiles = inConflict ? await G.conflictedFiles(trialPath) : [];
        const conflictFiles = rawConflictFiles.map(safeRelPath).filter((x): x is string => !!x);
        await G.git(trialPath, ['merge', '--abort']).catch(() => undefined);
        this.opStep(t, '试合并', false, inConflict ? 'conflict' : stderr.trim().slice(0, 500));
        const postDirty = await G.dirtyFiles(repo).catch(() => ['?']);
        const intact = (await G.headSha(repo).catch(() => '')) === preHead
          && postDirty.length === 0
          && !(await G.mergeInProgress(repo).catch(() => true));
        this.opStep(t, '合并失败后核验主项目', intact);
        delete t.uncheckedConfirm;
        await cleanupTrial();
        if (!intact) {
          const affected = postDirty.filter((x) => x !== '?').map(safeRelPath).filter((x): x is string => !!x);
          saveSteps[1] = { ...saveSteps[1]!, status: 'failed', detail: '合并出错且主项目状态未能确认' };
          skipRemaining(2);
          this.emitSaveProgress(t.id, saveSteps, true);
          t.manualReview = {
            reason: '试合并失败核验时发现主项目与保存前不一致。',
            at: new Date().toISOString(),
            ...(affected.length ? { files: affected } : {}),
          };
          recordSnapshot('abnormal', { ...(affected.length ? { files: affected } : {}) });
          this.endOp(t, 'interrupted');
          await this.persist(t);
          return { ok: false, reason: 'abnormal', detail: MESSAGES.abnormal, ...(affected.length ? { files: affected } : {}) };
        }
        saveSteps[1] = { ...saveSteps[1]!, status: 'failed', detail: inConflict ? '改了同一处，无法自动合并' : '试合并未成功，主项目未改动' };
        skipRemaining(2);
        this.emitSaveProgress(t.id, saveSteps, true);
        recordSnapshot(inConflict ? 'conflict' : 'failed', { ...(conflictFiles.length ? { files: conflictFiles } : {}) });
        this.endOp(t, 'interrupted');
        if (inConflict) {
          const srcInfo = await this.findConflictSource(repo, binding.baseHead, conflictFiles, t.id);
          t.conflict = {
            files: conflictFiles,
            againstHead: preHead,
            ...srcInfo,
            at: new Date().toISOString(),
          };
          await this.fire(t, 'save_conflict');
          return { ok: false, reason: 'conflict', detail: MESSAGES.conflict, ...(conflictFiles.length ? { files: conflictFiles } : {}) };
        }
        await this.persist(t);
        return { ok: false, reason: 'failed', detail: stderr.trim() || '试合并失败，本次没有保存。' };
      }

      saveSteps[1] = {
        ...saveSteps[1]!,
        status: 'done',
        detail: preHead === binding.baseHead ? '已完成合并（项目期间无其他改动）' : '改的是不同文件，已自动合并',
      };
      saveSteps[2] = { ...saveSteps[2]!, status: 'running', detail: '正在合并后的结果上运行自动检查…' };
      this.emitSaveProgress(t.id, saveSteps, false);

      // b. 在临时 worktree 里运行项目的自动检查（复用 checks/scripts.ts 的识别结果）
      let checkOutcomeRef: ProjectChecksOutcome | undefined;
      let checksSummary = { passed: 0, failed: 0 };
      let checkedAt: string | undefined;
      let checkEnv: 'sandbox' | 'local' = t.plan?.capabilities.constructionMode === 'full_trust' ? 'local' : 'sandbox';
      let ranTime = new Date().toISOString();
      let trialCommitTree = '';
      let expectedChecks: ('build' | 'test')[] = [];
      try {
        const trialTreeBefore = await G.computeTree(repo, trialPath);
        // R4-04：试检查证据必须绑定本次 trialCommit 及其 tree；工作区内容与提交 tree 不同就说明
        // 试检查跑的不是这次合并结果，证据不能算数。
        trialCommitTree = (await G.treeOf(repo, trialCommit)).trim();
        if (trialCommitTree !== trialTreeBefore) {
          await cleanupTrial();
          delete t.uncheckedConfirm;
          t.lastSave = { reason: 'failed', at: new Date().toISOString(), saveSteps };
          this.endOp(t, 'interrupted');
          await this.persist(t);
          return { ok: false, reason: 'acceptance_inconsistent', detail: '试合并提交的内容与试检查工作区不一致，试检查结果已作废。请重新检查后再保存。' };
        }
        const detectedForSave = await detectScripts(trialPath);
        expectedChecks = (['build', 'test'] as const).filter((n) => typeof detectedForSave[n] === 'string');
        const checkOutcome = await this.runTrialChecks(t, trialPath, trialTreeBefore, trialCommit);
        checkOutcomeRef = checkOutcome;
        const trialTreeAfter = await G.computeTree(repo, trialPath);
        if (trialTreeAfter !== trialTreeBefore) {
          // 试检查期间内容被改动：证据作废，阻断保存并要求重新检查
          await cleanupTrial();
          delete t.uncheckedConfirm;
          t.lastSave = { reason: 'failed', at: new Date().toISOString(), saveSteps };
          this.endOp(t, 'interrupted');
          await this.persist(t);
          return { ok: false, reason: 'acceptance_inconsistent', detail: '合并后检查期间内容发生了变化，试检查结果已作废。请重新检查后再保存。' };
        }
        checked = checkOutcome.checked;
        checksSummary = checkOutcome.summary;
        checkedAt = checkOutcome.checkedAt;
        checkEnv = t.plan?.capabilities.constructionMode === 'full_trust' ? 'local' : 'sandbox';
        ranTime = checkedAt ?? new Date().toISOString();
        const trialSummary = summarizeTrialChecks(checkOutcome.results, { repoPath: repo, worktreePath: trialPath });
        // 保存前试合并结果必须与原验收证据一致；不一致则阻断保存并要求重新验收
        if (checkOutcome.failed.length > 0) {
          const failedNames = checkOutcome.failed.map((c) => c.name);
          delete t.uncheckedConfirm;
          t.trialChecks = toStoredCheckProofs(checkOutcome.results, checkEnv, ranTime);
          this.opStep(t, '试检查', false, failedNames.join(','));
          await cleanupTrial();
          saveSteps[2] = { ...saveSteps[2]!, status: 'failed', detail: `有 ${trialSummary.totalFailedItems} 项检查没通过` };
          skipRemaining(3);
          this.emitSaveProgress(t.id, saveSteps, true);
          recordSnapshot('checks_failed', {
            failedChecks: failedNames,
            failedCheckCounts: trialSummary.failedCheckCounts,
            totalFailedItems: trialSummary.totalFailedItems,
          });
          this.endOp(t, 'interrupted');
          await this.persist(t);
          const labels = failedNames.map((n) => (n === 'build' ? '构建' : '测试'));
          return {
            ok: false,
            reason: 'checks_failed',
            detail: `合并后自动检查未通过（${labels.join('、')}），本次没有保存，你的项目保持原样。`,
            failedChecks: failedNames,
            failedCheckCounts: trialSummary.failedCheckCounts,
            totalFailedItems: trialSummary.totalFailedItems,
          };
        }
        const inconsistent = trialEvidenceInconsistency(t, checkOutcome.results);
        if (inconsistent) {
          delete t.uncheckedConfirm;
          this.opStep(t, '试检查', false, `inconsistent:${inconsistent}`);
          await cleanupTrial();
          saveSteps[2] = { ...saveSteps[2]!, status: 'failed', detail: '合并后检查结果与原验收证据不一致' };
          skipRemaining(3);
          this.emitSaveProgress(t.id, saveSteps, true);
          recordSnapshot('failed');
          this.endOp(t, 'interrupted');
          await this.persist(t);
          return { ok: false, reason: 'acceptance_inconsistent', detail: '合并后的检查结果与原验收证据不一致，本次没有保存。请重新检查后再保存。' };
        }
        // 试合并阶段的「范围变化/证据失效」属于硬阻断：不能用「仍要保存」的人工确认绕过
        const scopeBlocked = checkOutcome.unverified.some((c) =>
          c.status === 'unverified' && (c.unknownReason === 'test_scope_weakened' || c.unknownReason === 'test_scope_changed'),
        );
        if (scopeBlocked) {
          delete t.uncheckedConfirm;
          await cleanupTrial();
          this.opStep(t, '试检查', false, 'scope_blocked');
          saveSteps[2] = { ...saveSteps[2]!, status: 'failed', detail: '合并后的测试范围与已确认范围不一致' };
          skipRemaining(3);
          this.emitSaveProgress(t.id, saveSteps, true);
          recordSnapshot('failed');
          this.endOp(t, 'interrupted');
          await this.persist(t);
          return { ok: false, reason: 'evidence_scope_unconfirmed', detail: '合并后的测试范围与已确认的范围不一致，本次没有保存。请重新检查并重新确认后再保存。' };
        }
        // 未检查（none / unavailable / 无可信证据）：未传 confirmUnchecked 时不写入主项目，清理临时副本并返回待确认
        if (!checkOutcome.checked) {
          const kind: UncheckedKind = checkOutcome.kind === 'none' ? 'none' : checkOutcome.kind === 'unverified' ? 'unverified' : 'unavailable';
          const reasonText = checkOutcome.reasonText ?? uncheckedReasonText(kind, checkOutcome.unavailableReason);
          if (!opts.confirmUnchecked) {
            this.opStep(t, '试检查', false, `needs_confirm:${kind}${checkOutcome.unavailableReason ? `:${checkOutcome.unavailableReason}` : ''}`);
            await cleanupTrial();
            saveSteps[2] = {
              ...saveSteps[2]!,
              status: 'skipped',
              detail: kind === 'none' ? '未检查（项目没有配置检查脚本）' : kind === 'unverified' ? '未检查（没有取得可信测试证据）' : '未检查（自动检查未能运行）',
            };
            skipRemaining(3);
            this.emitSaveProgress(t.id, saveSteps, true);
            recordSnapshot('unchecked_needs_confirm', {
              uncheckedKind: kind,
              ...(checkOutcome.unavailableReason ? { unavailableReason: checkOutcome.unavailableReason } : {}),
            });
            this.endOp(t, 'interrupted');
            t.uncheckedConfirm = {
              version: acceptanceVersion(t),
              preHead,
              kind,
              ...(checkOutcome.unavailableReason ? { unavailableReason: checkOutcome.unavailableReason } : {}),
              reasonText,
              at: new Date().toISOString(),
            };
            await this.persist(t);
            return {
              ok: false,
              reason: 'unchecked_needs_confirm',
              detail: reasonText,
              uncheckedKind: kind,
              ...(checkOutcome.unavailableReason ? { unavailableReason: checkOutcome.unavailableReason } : {}),
            };
          }
          uncheckedKind = kind;
          unavailableReason = checkOutcome.unavailableReason;
          uncheckedConfirmedAt = new Date().toISOString();
        }
        delete t.trialChecks;
        saveSteps[2] = {
          ...saveSteps[2]!,
          status: checked ? 'done' : 'skipped',
          detail: checked ? trialSummary.passedText : '未检查（你已确认仍然保存）',
        };
        saveSteps[3] = { ...saveSteps[3]!, status: 'running', detail: '写入前再确认项目没有新的改动…' };
        this.emitSaveProgress(t.id, saveSteps, false);

        this.opStep(t, '试检查', true, checked ? `passed=${checksSummary.passed}` : `unchecked_confirmed:${uncheckedKind}`);
        const opTrialProofs = checkOutcomeRef ? toStoredCheckProofs(checkOutcomeRef.results, checkEnv, ranTime) : undefined;
        const opTrialEvIds = this.collectEvidenceIds(checkOutcomeRef);
        await this.opPhase(t, 'trial_checked', {
          checked,
          checksSummary,
          ...(checkedAt ? { checkedAt } : {}),
          ...(opTrialProofs?.length ? { trialChecks: opTrialProofs } : {}),
          ...(opTrialEvIds.build || opTrialEvIds.test ? { trialEvidenceIds: opTrialEvIds } : {}),
          ...(expectedChecks.length ? { expectedChecks } : {}),
          ...(!checked && uncheckedKind
            ? {
                uncheckedKind,
                ...(unavailableReason ? { unavailableReason } : {}),
                ...(uncheckedConfirmedAt ? { uncheckedConfirmedAt } : {}),
              }
            : {}),
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        delete t.uncheckedConfirm;
        this.opStep(t, '试检查', false, msg.slice(0, 500));
        await cleanupTrial();
        saveSteps[2] = { ...saveSteps[2]!, status: 'failed', detail: '合并后检查出错，本次没有保存' };
        skipRemaining(3);
        this.emitSaveProgress(t.id, saveSteps, true);
        recordSnapshot('failed');
        this.endOp(t, 'interrupted');
        await this.persist(t);
        return { ok: false, reason: 'failed', detail: msg || '合并后检查出错，本次没有保存。' };
      }

      // c. 写入前再核对：主项目 HEAD 仍等于 preHead（且未在待确认两次保存之间推进）、工作区干净、分支未变
      const currentHead = await G.headSha(repo).catch(() => '');
      const currentDirty = await G.dirtyFiles(repo).catch(() => ['?']);
      const currentBr = await G.currentBranch(repo).catch(() => '');
      const currentInMerge = await G.mergeInProgress(repo).catch(() => true);
      const headChangedBetweenCalls = !!opts.confirmUnchecked && prevPendingPreHead !== undefined && currentHead !== prevPendingPreHead;
      if (currentHead !== preHead || headChangedBetweenCalls || currentDirty.length > 0 || currentBr !== binding.branch || currentInMerge) {
        const diffs: string[] = [];
        if (currentHead !== preHead || headChangedBetweenCalls) diffs.push('head_changed');
        if (currentDirty.length > 0) diffs.push('dirty');
        if (currentBr !== binding.branch) diffs.push('branch_changed');
        if (currentInMerge) diffs.push('merge_in_progress');
        delete t.uncheckedConfirm;
        this.opStep(t, '写入前核对项目未变', false, diffs.join(','));
        await cleanupTrial();
        saveSteps[3] = { ...saveSteps[3]!, status: 'failed', detail: '检查期间项目又有新的改动，没有保存' };
        this.emitSaveProgress(t.id, saveSteps, true);
        recordSnapshot('project_changed');
        this.endOp(t, 'interrupted');
        await this.persist(t);
        return { ok: false, reason: 'project_changed', detail: MESSAGES.projectChanged };
      }
      this.opStep(t, '写入前核对项目未变', true);

      // CLOSEOUT-01 修订一：完整证据集合裁决必须在 `git merge --ff-only` 写入主项目之前完成。
      // 写入前用“即将写入的试合并提交”作为期望的 merge 身份；写入后仍强制核对实际 HEAD 与它严格相等，
      // 两者都不成立就不能当作保存成功。这里复用唯一的 adjudicateTrialEvidenceSet（正常保存/持久化/恢复同一口径）。
      const trialEvidenceIds = this.collectEvidenceIds(checkOutcomeRef);
      const trialProofsToPersist = checkOutcomeRef ? toStoredCheckProofs(checkOutcomeRef.results, checkEnv, ranTime) : undefined;
      const setCheck = adjudicateTrialEvidenceSet({
        taskId: t.id,
        round: t.currentRound ?? 1,
        acceptanceRev: t.acceptanceRev,
        trialCommit,
        trialCommitTree,
        mergeCommit: trialCommit,
        projectRootHash: pathIdentityHash(repo),
        trialWorktreePathHash: pathIdentityHash(trialPath),
        expectedChecks,
        evidenceIds: trialEvidenceIds,
        checks: trialProofsToPersist ?? [],
      });
      // 真实失败 / 身份失效（含集合不一致）是既定硬阻断：即使调用方带着「未检查也保存」的用户确认也不得绕过。
      // 合法的未检查保存（证据缺项但身份自洽）仍由前面的用户明确确认机制放行，不在这里额外放行或额外阻断。
      const setHardBlock = checkOutcomeRef !== undefined && (setCheck.status === 'failed' || setCheck.status === 'invalidated');
      if (setHardBlock || (checked && !setCheck.ok)) {
        delete t.uncheckedConfirm;
        this.opStep(t, '试检查证据集合', false, (setCheck.problems.join('；') || setCheck.status).slice(0, 500));
        await cleanupTrial();
        saveSteps[2] = { ...saveSteps[2]!, status: 'failed', detail: '试检查证据集合未通过核对，没有写入项目' };
        skipRemaining(3);
        this.emitSaveProgress(t.id, saveSteps, true);
        recordSnapshot('failed');
        this.endOp(t, 'interrupted');
        await this.persist(t);
        return {
          ok: false,
          reason: 'evidence_invalid',
          detail: '试检查证据集合未通过核对（缺项、重复、身份或提交绑定不一致），本次没有保存，你的项目保持原样。请重新检查后再保存。',
        };
      }
      await this.opPhase(t, 'writing');

      // d. 写入：主项目执行 git merge --ff-only trialCommit
      try {
        await G.git(repo, ['merge', '--ff-only', trialCommit]);
      } catch (e) {
        const stderr = e instanceof G.GitError ? e.stderr : String(e);
        await G.git(repo, ['merge', '--abort']).catch(() => undefined);
        const postDirty = await G.dirtyFiles(repo).catch(() => ['?']);
        const intact = (await G.headSha(repo).catch(() => '')) === preHead
          && postDirty.length === 0
          && (await G.currentBranch(repo).catch(() => '')) === binding.branch
          && !(await G.mergeInProgress(repo).catch(() => true));
        delete t.uncheckedConfirm;
        this.opStep(t, '合并失败后核验主项目', intact, stderr.trim().slice(0, 500));
        await cleanupTrial();
        const affected = postDirty.filter((x) => x !== '?').map(safeRelPath).filter((x): x is string => !!x);
        if (!intact) {
          saveSteps[3] = { ...saveSteps[3]!, status: 'failed', detail: '写入中途出错，无法确认项目是否完好' };
          this.emitSaveProgress(t.id, saveSteps, true);
          t.manualReview = {
            reason: '合并失败后，主项目的版本或文件与合并前不一致。',
            at: new Date().toISOString(),
            ...(affected.length ? { files: affected } : {}),
          };
          recordSnapshot('abnormal', { ...(affected.length ? { files: affected } : {}) });
          this.endOp(t, 'interrupted');
          await this.persist(t);
          return {
            ok: false,
            reason: 'abnormal',
            detail: MESSAGES.abnormal,
            ...(affected.length ? { files: affected } : {}),
          };
        }
        saveSteps[3] = { ...saveSteps[3]!, status: 'failed', detail: '写入时出错，已安全恢复并核对与保存前一致' };
        this.emitSaveProgress(t.id, saveSteps, true);
        recordSnapshot('failed_restored');
        this.endOp(t, 'interrupted');
        await this.persist(t);
        return { ok: false, reason: 'failed_restored', detail: MESSAGES.failedRestored };
      }

      const mergeCommit = await G.headSha(repo);
      // R3-04：--ff-only 成功时 HEAD 必须就是本次 trialCommit；否则本次写入身份不可确认，绝不能继续当作保存成功。
      if (mergeCommit !== trialCommit) {
        await cleanupTrial();
        const postDirty = await G.dirtyFiles(repo).catch(() => ['?']);
        const intact = postDirty.length === 0 && (await G.currentBranch(repo).catch(() => '')) === binding.branch;
        this.opStep(t, '写入后核对提交身份', false, `head=${mergeCommit} trial=${trialCommit}`);
        t.manualReview = {
          reason: `写入主项目后，项目 HEAD（${mergeCommit}）不是本次试合并提交（${trialCommit}），无法确认保存内容归属，已停止自动处理。`,
          at: new Date().toISOString(),
          ...(intact ? {} : { files: postDirty.filter((x) => x !== '?') }),
        };
        saveSteps[3] = { ...saveSteps[3]!, status: 'failed', detail: '写入后无法确认提交身份，需要人工处理' };
        this.emitSaveProgress(t.id, saveSteps, true);
        recordSnapshot('abnormal');
        this.endOp(t, 'interrupted');
        await this.persist(t);
        return { ok: false, reason: 'abnormal', detail: MESSAGES.abnormal };
      }
      // R1 数据完整性：真实保存后核对「任务内容被完整应用」——任务改动过的路径在合并结果里必须与冻结的验收内容逐字节一致。
      // 发现漂移就恢复到保存前并如实返回 failed_restored（绝不静默保留一个与验收内容不同的结果）。
      const drift = await this.verifySavedTaskContent(repo, t, mergeCommit);
      if (drift.length) {
        await cleanupTrial();
        // R2-04：恢复前必须核验当前分支、HEAD、工作区状态，确保恢复安全
        const curHead = await G.headSha(repo).catch(() => '');
        const curBranch = await G.currentBranch(repo).catch(() => '');
        const dirty = await G.dirtyFiles(repo).catch(() => ['?']);
        const canSafelyRestore = curHead === mergeCommit && curBranch === binding.branch && dirty.length === 0;

        if (!canSafelyRestore) {
          // 发现外部有其他合法提交或状态不明确，转入人工接管，严禁强行覆盖
          t.manualReview = {
            reason: `保存后核对发现任务内容漂移，且主项目在尝试自动恢复前状态已发生变动（HEAD=${curHead}，分支=${curBranch}，修改文件数=${dirty.length}），为保护主项目数据已暂停自动恢复。`,
            at: new Date().toISOString(),
            files: drift,
          };
          this.opStep(t, '保存后核对任务内容漂移且恢复受阻', false, `无法安全恢复: ${drift.join(',')}`);
          saveSteps[3] = { ...saveSteps[3]!, status: 'failed', detail: '保存后核对发现改动漂移，且主项目状态变动，需人工处理' };
          this.emitSaveProgress(t.id, saveSteps, true);
          recordSnapshot('abnormal', { files: drift });
          this.endOp(t, 'interrupted');
          await this.persist(t);
          return { ok: false, reason: 'abnormal', detail: MESSAGES.abnormal, files: drift };
        }

        await G.restoreTo(
          repo,
          preHead,
          `studio: 保存后核对失败，已恢复「${t.plan?.goal ?? t.request}」`,
          { branch: binding.branch, headSha: mergeCommit },
        );
        delete t.uncheckedConfirm;
        delete t.trialChecks;
        this.opStep(t, '保存后核对任务内容', false, drift.join(','));
        saveSteps[3] = { ...saveSteps[3]!, status: 'failed', detail: '保存后核对发现任务内容与验收内容不一致，已恢复' };
        this.emitSaveProgress(t.id, saveSteps, true);
        recordSnapshot('failed_restored', { files: drift });
        this.endOp(t, 'interrupted');
        await this.persist(t);
        return { ok: false, reason: 'failed_restored', detail: MESSAGES.failedRestored, files: drift };
      }
      delete t.uncheckedConfirm;
      delete t.trialChecks;
      delete t.conflict;
      delete t.scopeReview;
      saveSteps[3] = { ...saveSteps[3]!, status: 'done', detail: '期间没有新的改动，已写入主项目' };
      this.emitSaveProgress(t.id, saveSteps, true);
      recordSnapshot('saved');

      const execName = t.executorName ?? (t.executorId === 'fake' ? '模拟执行体（测试用）' : 'Codex');
      const executorText = t.model ? `${execName} · ${t.model}` : execName;
      // CLOSEOUT-01 修订一：集合裁决已在写入前完成（见上），这里复用同一结果落盘，
      // 配合上面「写入后实际 HEAD 必须等于 trialCommit」的核对，不再存在“先写后判”的窗口。
      checkedFinal = checked && setCheck.ok;
      t.saveRecord = {
        preMergeHead: preHead,
        taskCommit,
        mergeCommit,
        branch: binding.branch,
        savedAt: new Date().toISOString(),
        checked: checkedFinal,
        ...(!checkedFinal && uncheckedKind
          ? {
              uncheckedKind,
              ...(unavailableReason ? { unavailableReason } : {}),
              ...(uncheckedConfirmedAt ? { uncheckedConfirmedAt } : {}),
            }
          : {}),
        checksSummary,
        ...(checkedAt ? { checkedAt } : {}),
        savedRound: t.currentRound ?? 1,
        executorText,
        trialCommit,
        ...(trialCommitTree ? { trialCommitTree } : {}),
        ...(t.acceptanceRev !== undefined ? { acceptanceRev: t.acceptanceRev } : {}),
        projectRootHash: pathIdentityHash(repo),
        trialWorktreePathHash: pathIdentityHash(trialPath),
        expectedChecks,
        ...(trialEvidenceIds.build || trialEvidenceIds.test ? { evidenceIds: trialEvidenceIds } : {}),
        ...(trialProofsToPersist?.length ? { trialChecks: trialProofsToPersist } : {}),
      };
      this.opStep(t, '合并到项目', true, mergeCommit);
      await this.opPhase(t, 'merged', { mergeCommit }); // 合并完成立刻落盘，之后即使中断也能据此核对

      // e. 无论结果如何都清理临时 worktree；清理失败只记录，不影响保存成功判断
      await cleanupTrial();
    } finally {
      if (trialActive) {
        await cleanupTrial();
        await this.persist(t).catch(() => undefined);
      }
    }

    return this.finishSave(t, false, checkedFinal);
  }

  /**
   * R3-04：核对“写入主项目的提交”是否就是本任务本次试合并产生的提交：
   * 第一个父提交 = 保存前版本，第二个父提交 = 任务提交；有 trialCommit 时必须严格相等。
   */
  private async verifyMergeIdentity(repo: string, op: { preHead?: string | undefined; taskCommit?: string | undefined; trialCommit?: string | undefined }, merged: string): Promise<string | undefined> {
    if (!op.preHead || !op.taskCommit) return '保存记录缺少合并前版本或任务提交，无法核对写入身份。';
    let line: string;
    try {
      line = (await G.git(repo, ['rev-list', '--parents', '-n', '1', merged])).trim();
    } catch (e) {
      return `无法读取写入提交的父提交：${(e as Error).message}`;
    }
    const [commit, first, second] = line.split(' ');
    if (commit !== merged) return `写入提交对象不一致（${commit}）。`;
    if (first !== op.preHead) return `写入提交的第一个父提交不是保存前版本（${first}）。`;
    if (second !== op.taskCommit) return `写入提交的第二个父提交不是本任务提交（${second}）。`;
    if (op.trialCommit && merged !== op.trialCommit) return `写入提交不是本次试合并提交（${merged} ≠ ${op.trialCommit}）。`;
    return undefined;
  }

  /** 保存的收尾：清理副本与分支，再迁移到 saved / saved_cleanup_pending。保存与启动核对共用。 */
  /**
   * 保存后核对：任务改动过的全部路径在合并结果里必须与冻结的验收内容（acceptedTree）完全逐字节一致。
   * R2-04 取消前 500 个路径抽样限制，采用全量分批比较（每批 200 个），严格使用字面路径语义。
   */
  private async verifySavedTaskContent(repo: string, t: Task, mergeCommit: string): Promise<string[]> {
    if (!t.acceptedTree || !t.worktree) return [];
    const taskCommit = await G.commitTree(repo, t.acceptedTree, t.worktree.baseSha, `verify: ${t.id}`);
    const taskTree = await G.treeOf(repo, taskCommit);
    if (taskTree !== t.acceptedTree) return ['accepted_tree_mismatch'];
    const taskPaths = await G.diffTreePaths(repo, t.worktree.baseSha, t.acceptedTree);
    if (!taskPaths.length) return [];
    const mergedTree = await G.treeOf(repo, mergeCommit);

    const changedPaths: string[] = [];
    const BATCH_SIZE = 200;
    for (let i = 0; i < taskPaths.length; i += BATCH_SIZE) {
      const batch = taskPaths.slice(i, i + BATCH_SIZE);
      const changed = await G.diffTreePaths(repo, t.acceptedTree, mergedTree, batch);
      if (changed.length) {
        changedPaths.push(...changed);
        if (changedPaths.length >= 20) break;
      }
    }
    return changedPaths.slice(0, 20);
  }

  /** 收集本次试检查的结构化证据 id（用于保存记录区分“当时有证据”与“历史未核实”）。 */
  private collectEvidenceIds(outcome: { results: { name: 'build' | 'test'; evidence?: { identity: { evidenceId: string } } }[] } | undefined): { build?: string; test?: string } {
    const ids: { build?: string; test?: string } = {};
    for (const r of outcome?.results ?? []) {
      if (r.evidence?.identity.evidenceId) ids[r.name] = r.evidence.identity.evidenceId;
    }
    return ids;
  }

  private async finishSave(t: Task, fromReconcile = false, checked = false): Promise<SaveResult> {
    let cleanup: G.CleanupResult;
    if (fromReconcile) {
      // 启动核对中的收尾：先核实任务归属与执行体进程，核实不过就不删除
      const r = await this.reconcileCleanup(t);
      cleanup = 'blocked' in r ? { ok: false, steps: [{ step: 'check', ok: false, error: r.blocked }] } : r.cleanup;
    } else {
      cleanup = await G.removeWorktree(this.opts.repo, t.worktree!);
    }
    this.recordCleanup(t, cleanup);
    if (t.lastSave?.reason === 'saved' && !cleanup.ok) {
      t.lastSave.cleanupPending = true;
    }
    this.endOp(t, 'finished');
    await this.fire(t, cleanup.ok ? 'save' : 'save_cleanup_pending');
    return { ok: true, task: t, message: cleanup.ok ? MESSAGES.saved : `${MESSAGES.saved}${MESSAGES.saveCleanupPending}`, cleanup, checked };
  }

  /** 放弃：删除副本与任务分支，主项目不受影响。清理失败不吞错，进入 discard_cleanup_pending。 */
  async discard(id: string): Promise<DiscardResult> {
    if (!this.enter(id)) return this.busyFail();
    try {
      const t = await this.load(id);
      if (this.runs.has(id)) throw new Error('请先停止正在执行的任务。');
      if (!canFire(t.state, 'discard')) return { ok: false, reason: 'not_allowed', detail: '这个任务现在不能放弃。' };
      delete t.uncheckedConfirm;
      t.discardedAt = new Date().toISOString();
      this.beginOp(t, 'discard');
      await this.persist(t);
      const cleanup: G.CleanupResult = t.worktree ? await G.removeWorktree(this.opts.repo, t.worktree) : { ok: true, steps: [] };
      this.recordCleanup(t, cleanup);
      this.endOp(t, 'finished');
      await this.fire(t, cleanup.ok ? 'discard' : 'discard_cleanup_pending');
      const caps = t.plan?.capabilities;
      const extra = !!caps && (caps.extraWritableDirs.length > 0 || caps.constructionMode === 'full_trust');
      const message = cleanup.ok ? (extra ? `${MESSAGES.discardDone}${MESSAGES.discardExtra}` : MESSAGES.discardDone) : MESSAGES.discardCleanupPending;
      return { ok: true, task: t, message, cleanup };
    } finally {
      this.leave(id);
    }
  }

  private async findBlockingSaves(t: Task): Promise<BlockingSave[]> {
    const rec = t.saveRecord;
    if (!rec) return [];
    const commits = await G.firstParentCommitsAfter(this.opts.repo, rec.preMergeHead).catch(() => null);
    if (!commits || commits.length === 0) return [];
    const afterMerge: G.SavePoint[] = [];
    for (const c of commits) {
      if (c.sha === rec.mergeCommit) break;
      afterMerge.push(c);
    }
    const tasks = await this.store.list();
    const byMerge = new Map<string, Task>();
    for (const x of tasks) {
      if (x.id !== t.id && x.saveRecord?.mergeCommit) byMerge.set(x.saveRecord.mergeCommit, x);
    }
    const out: BlockingSave[] = [];
    for (const c of [...afterMerge].reverse()) {
      const owner = byMerge.get(c.sha);
      if (owner) {
        out.push({
          taskId: owner.id,
          goal: owner.plan?.goal ?? owner.request,
          savedAt: owner.saveRecord!.savedAt,
          mergeCommit: c.sha,
        });
      } else {
        const m = c.message.match(/^studio: 保存「(.+)」$/);
        if (m) {
          out.push({ goal: m[1]!, savedAt: c.date, mergeCommit: c.sha });
        }
      }
    }
    return out;
  }

  private async undoHeadMismatchFail(t: Task): Promise<OpFail> {
    const blockingSaves = await this.findBlockingSaves(t);
    if (blockingSaves.length > 0) {
      const items = blockingSaves.map((b) => `「${b.goal}」（${formatShortTime(b.savedAt)}）`).join('、');
      return {
        ok: false,
        reason: 'undo_refused',
        detail: `在这次保存之后，还有后来的保存挡住了它，暂时不能只撤销这一项：${items}。`,
        blockingSaves,
      };
    }
    return { ok: false, reason: 'undo_refused', detail: MESSAGES.undoRefused };
  }

  /** 撤销这次保存（B4-plan 第 5 节）：只在“合并提交仍是当前分支 HEAD、分支一致、工作区干净”时，用新提交恢复到合并前。 */
  async undo(id: string): Promise<UndoResult> {
    if (!this.enter(id)) return this.busyFail();
    try {
      return await withProjectWriteLock(this.opts.repo, async () => {
        const t = await this.load(id);
        const repo = this.opts.repo;
        if (t.manualReview) return { ok: false, reason: 'abnormal', detail: MESSAGES.abnormal };
        const rec = t.saveRecord;
        if (!['saved', 'undo_failed'].includes(t.state) || !rec) return { ok: false, reason: 'not_allowed', detail: '这个任务没有可以撤销的保存。' };
        const lock = await this.findProjectLock(id);
        if (lock) return this.projectLockFail(lock);
        const d = await G.detectExternalDrivers(repo);
        if (!d.supported) return { ok: false, reason: 'external_driver', detail: MESSAGES.externalDriver, files: d.drivers };
        const branch = await G.currentBranch(repo);
        if (branch !== rec.branch) return { ok: false, reason: 'undo_refused', detail: MESSAGES.undoRefused };
        if ((await G.headSha(repo)) !== rec.mergeCommit) return this.undoHeadMismatchFail(t);
        const dirty = await G.dirtyFiles(repo);
        if (dirty.length) return { ok: false, reason: 'undo_refused', detail: MESSAGES.undoRefused, files: dirty };

        // R3-04：恢复前核实“要撤销的这次写入”确实是本任务的保存提交（父提交身份 + trialCommit 绑定）
        const writeIdentity = await this.verifyMergeIdentity(repo, {
          ...(rec.preMergeHead ? { preHead: rec.preMergeHead } : {}),
          ...(rec.taskCommit ? { taskCommit: rec.taskCommit } : {}),
          ...(rec.trialCommit ? { trialCommit: rec.trialCommit } : {}),
        }, rec.mergeCommit);
        if (writeIdentity) return { ok: false, reason: 'undo_refused', detail: MESSAGES.undoRefused };
        this.beginOp(t, 'undo', { preHead: rec.mergeCommit });
        await this.persist(t);
        try {
          const undoCommit = await G.restoreTo(
            repo,
            rec.preMergeHead,
            `studio: 撤销「${t.plan?.goal ?? t.request}」`,
            { branch: rec.branch, headSha: rec.mergeCommit },
          );
          this.opStep(t, '恢复到保存之前', true, undoCommit);
          this.endOp(t, 'finished');
          t.op!.undoCommit = undoCommit;
          t.undoRecord = { commit: undoCommit, undoneAt: new Date().toISOString() };
          await this.fire(t, 'undo');
          return { ok: true, task: t, message: MESSAGES.undone };
        } catch (e) {
          const postDirty = await G.dirtyFiles(repo).catch(() => ['?']);
          const intact = (await G.headSha(repo).catch(() => '')) === rec.mergeCommit && postDirty.length === 0;
          const affected = postDirty.filter((x) => x !== '?').map(safeRelPath).filter((x): x is string => !!x);
          this.opStep(t, '撤销失败', false, e instanceof G.GitError ? e.stderr.trim().slice(0, 500) : String(e));
          this.endOp(t, 'interrupted');
          if (!intact) {
            t.manualReview = {
              reason: '撤销失败后，主项目的版本或文件与撤销前不一致。',
              at: new Date().toISOString(),
              ...(affected.length ? { files: affected } : {}),
            };
          }
          await this.fire(t, 'undo_failed');
          return intact
            ? { ok: false, reason: 'failed', detail: '撤销没有成功，项目保持原样。你可以稍后重试。' }
            : { ok: false, reason: 'abnormal', detail: MESSAGES.abnormal, ...(affected.length ? { files: affected } : {}) };
        }
      });
    } finally {
      this.leave(id);
    }
  }

  /** 重试清理（saved_cleanup_pending / discard_cleanup_pending）。只清理本任务的副本目录与任务分支。 */
  async retryCleanup(id: string): Promise<RetryCleanupResult> {
    if (!this.enter(id)) return this.busyFail();
    try {
      const t = await this.load(id);
      if (!['saved_cleanup_pending', 'discard_cleanup_pending'].includes(t.state) || !t.worktree) return { ok: false, reason: 'not_allowed', detail: '这个任务没有需要清理的临时文件。' };
      const saving = t.state === 'saved_cleanup_pending';
      this.beginOp(t, 'cleanup');
      // 与启动核对同一条安全路径：归属 → 执行体进程核实 → removeWorktree（内含路径校验）；核实不了就不删除
      const guarded = await this.reconcileCleanup(t);
      if ('blocked' in guarded) {
        this.opStep(t, '清理前核实未通过，没有删除', false, guarded.blocked);
        this.endOp(t, 'interrupted');
        await this.persist(t);
        return { ok: false, reason: 'cleanup_pending', detail: MESSAGES.cleanupBusy };
      }
      const cleanup = guarded.cleanup;
      this.recordCleanup(t, cleanup);
      if (!cleanup.ok) {
        this.endOp(t, 'interrupted');
        await this.persist(t);
        return { ok: false, reason: 'cleanup_pending', detail: saving ? MESSAGES.saveCleanupPending : MESSAGES.discardCleanupPending };
      }
      this.endOp(t, 'finished');
      await this.fire(t, 'cleanup_done');
      return { ok: true, task: t, message: saving ? MESSAGES.saved : MESSAGES.discardDone, cleanup };
    } finally {
      this.leave(id);
    }
  }

  // ───────────────────────── 启动核对（B4-plan 第 6 节；B4-2 拆成“识别”与“安全收尾”两步） ─────────────────────────

  /** 第一步（只读）：按 Git 真实状态识别一个任务的中断情况。不写任务记录、不动任何目录。 */
  async inspectTask(t: Task): Promise<ReconcileFinding> {
    const repo = this.opts.repo;
    const op = t.op;
    if (t.state === 'running' && (!this.isLiveRunning(t) || (!this.runs.has(t.id) && !this.starting.has(t.id)))) return { kind: 'run_interrupted' };
    if (!op || op.phase === 'finished' || op.phase === 'interrupted') {
      // 清理待办但副本与分支其实已经没有了（例如被人工清理）：只需把记录改为清理完成
      if (['saved_cleanup_pending', 'discard_cleanup_pending'].includes(t.state) && t.worktree && (await G.worktreeGone(repo, t.worktree))) return { kind: 'cleanup_gone' };
      return { kind: 'idle' };
    }
    if (op.kind === 'save') {
      const pre = op.preHead;
      if (!pre) return { kind: 'manual', reason: '保存中断，且没有记录合并前的版本。' };
      if (t.state !== 'reviewing' && t.state !== 'save_failed_unmerged') return { kind: 'manual', reason: '保存中断，但任务状态已经不是验收阶段。' };
      const head = await G.headSha(repo);
      const inMerge = await G.mergeInProgress(repo);
      if (op.trialCommit) {
        // R3-04：保存写入的就是本次试合并提交；只有 HEAD 仍严格等于它时才能确认“这次保存仍然有效”。
        if (!inMerge && head === op.trialCommit) return { kind: 'save_merged', merged: op.trialCommit, phase: op.phase };
        if (!inMerge && head !== pre) {
          return { kind: 'manual', reason: '保存已经写入，但之后项目又有新的提交（或写入提交无法确认），不能自动当作本次保存有效。' };
        }
      } else {
        // 旧记录没有 trialCommit：退回按合并提交查找，但只接受“它仍是当前 HEAD”的情况
        const merged = op.taskCommit ? await G.findMergeCommit(repo, pre, op.taskCommit) : null;
        if (merged && !inMerge) {
          if (merged === head) return { kind: 'save_merged', merged, phase: op.phase };
          return { kind: 'manual', reason: '保存已经写入，但之后项目又有新的提交，不能自动当作本次保存有效。' };
        }
      }
      if (!inMerge && head === pre && (await G.dirtyFiles(repo)).length === 0) return { kind: 'save_not_merged', phase: op.phase };
      return { kind: 'manual', reason: '保存中断后，项目的版本或文件状态无法判定。' };
    }
    if (op.kind === 'discard') {
      if (!t.worktree) return { kind: 'manual', reason: '放弃中断，但没有记录任务副本。' };
      return { kind: 'discard_resume' };
    }
    if (op.kind === 'undo') {
      const rec = t.saveRecord;
      if (!rec) return { kind: 'manual', reason: '撤销中断，但没有保存记录。' };
      const head = await G.headSha(repo);
      const dirty = await G.dirtyFiles(repo);
      if (head === rec.mergeCommit && dirty.length === 0) return { kind: 'undo_not_happened' };
      if (head !== rec.mergeCommit && dirty.length === 0 && (await G.isAncestor(repo, rec.mergeCommit, head)) && (await G.treeOf(repo, head)) === (await G.treeOf(repo, rec.preMergeHead))) return { kind: 'undo_done', head };
      return { kind: 'manual', reason: '撤销中断后，项目的版本或文件状态无法判定。' };
    }
    return { kind: 'manual', reason: '清理中断。' };
  }

  /** 第一步（只读）：识别全部任务，返回需要处理的。 */
  async identifyTasks(): Promise<{ taskId: string; finding: ReconcileFinding }[]> {
    const out: { taskId: string; finding: ReconcileFinding }[] = [];
    for (const listed of await this.store.list()) {
      const t = await this.load(listed.id);
      const finding = await this.inspectTask(t);
      if (finding.kind !== 'idle') out.push({ taskId: listed.id, finding });
    }
    return out;
  }

  /**
   * 安全清理（只用于启动核对）：删除前依次核实 任务归属 → 没有本应用记录的执行体进程仍在运行 → 路径校验（removeWorktree 内部再做一次）。
   * 任一项确认不了就不删除，返回 blocked（调用方把任务标为“清理待处理”，由用户点“重试清理”）。
   */
  private async reconcileCleanup(t: Task): Promise<{ blocked: string } | { cleanup: G.CleanupResult }> {
    const wt = t.worktree!;
    const owner = G.worktreeOwnershipProblem(this.opts.repo, wt, t.id);
    if (owner) return { blocked: owner };
    const proc = await verifyNoLiveExecutor(t, this.opts.processProbe);
    if (!proc.ok) return { blocked: proc.reason };
    return { cleanup: await G.removeWorktree(this.opts.repo, wt) };
  }

  private markReconciled(t: Task, note: string): void {
    t.reconciled = { at: new Date().toISOString(), note };
  }

  /**
   * 启动时的证据深度复核（AISS-A1）：应用异常重启后，核对验收记录里的宿主证据是否仍然成立。
   * - 身份（任务/轮次/验收版本/被测内容）必须一致；
   * - 检查脚本 / 测试配置 / 运行器 / 锁文件必须在验收之后没有被改动。
   * 不一致时记录事实（evidenceInvalid），界面显示「证据失效」并阻断保存；不改写任何历史轮次记录。
   */
  private async revalidateEvidence(t: Task): Promise<boolean> {
    if (!['reviewing', 'save_failed_unmerged'].includes(t.state)) return false;
    const proofs = (t.currentChecks ?? []).filter((p) => p.evidence);
    if (!proofs.length || !t.worktree) return false;
    const identity = { taskId: t.id, round: t.currentRound ?? 1, ...(t.acceptanceRev !== undefined ? { acceptanceRev: t.acceptanceRev } : {}), ...(t.acceptedTree ? { acceptedTree: t.acceptedTree } : {}) };
    const problems: string[] = [];
    const dir = t.worktree.path;
    let scripts: string | undefined;
    let configFiles: { path: string; sha256: string }[] = [];
    let lock: string | undefined;
    try {
      scripts = await scriptsDigest(dir);
      configFiles = await readConfigFingerprints(dir);
      lock = await readPackageLockDigest(dir);
    } catch {
      return false;
    }
    const detected = await detectScripts(dir).catch(() => ({} as Partial<Record<CheckName, string>>));
    const runner = detected.test ? await detectTestRunner(dir, detected.test).catch(() => undefined) : undefined;
    for (const p of proofs) {
      const ev = p.evidence!;
      if (evidenceIdentityProblem(ev, identity)) continue; // 身份已失效：界面按失效展示，无需深度复核
      // 「未检查」的检查项没有真实运行，也没有完整配置指纹：深度复核只针对真实运行过的证据
      if (ev.verdict === 'not_available' || ev.trust === 'none') continue;
      problems.push(
        ...configFingerprintProblems(ev, {
          scriptsDigest: scripts,
          configFiles,
          ...(lock ? { packageLockDigest: lock } : {}),
          runnerPackage: runner ? { name: runner.name, version: runner.version, packageJsonSha256: runner.packageJsonSha256 } : undefined,
          ...(runner?.entry ? { runnerEntry: runner.entry } : {}),
          ...(runner?.deps ? { deps: runner.deps } : {}),
        }),
      );
    }
    if (!problems.length) {
      if (t.evidenceInvalid) {
        delete t.evidenceInvalid;
        return true;
      }
      return false;
    }
    const reason = `重建后复核发现检查配置已被改动（${[...new Set(problems)].join('；')}），原检查证据已失效，请重新检查。`;
    if (t.evidenceInvalid?.reason === reason) return false;
    t.evidenceInvalid = { reason, at: new Date().toISOString() };
    this.log(t, 'check', reason, 'host');
    return true;
  }

  /** 启动核对前的证据复核（每个任务一次；单个任务失败不影响其他任务）。 */
  private async revalidateStoredEvidence(): Promise<void> {
    let listed: { id: string }[] = [];
    try {
      listed = await this.store.list();
    } catch {
      return;
    }
    for (const item of listed) {
      if (!this.enter(item.id)) continue;
      try {
        const t = await this.load(item.id);
        if (await this.revalidateEvidence(t)) await this.persist(t);
      } catch {
        // 复核失败不影响启动；不伪造任何结论
      } finally {
        this.leave(item.id);
      }
    }
  }

  /** 第二步（有写入）：按识别结果安全收尾，并清理超过 30 天的已放弃任务轮次 Git 引用。 */
  async reconcileTasks(now = new Date()): Promise<ReconcileEntry[]> {
    await this.revalidateStoredEvidence().catch(() => undefined);
    const out: ReconcileEntry[] = [];
    for (const { taskId: id, finding: first } of await this.identifyTasks()) {
      if (!this.enter(id)) continue;
      try {
        const t = await this.load(id);
        // 加锁后重新识别：识别到应用之间任务可能已变化
        const f = await this.inspectTask(t);
        if (f.kind !== first.kind) continue;
        const repo = this.opts.repo;
        if (f.kind === 'cleanup_gone') {
          this.markReconciled(t, '副本与分支已经不存在，清理已记为完成。');
          await this.fire(t, 'cleanup_done');
          out.push({ taskId: id, action: '副本与分支已不存在，清理待办已记为完成' });
        } else if (f.kind === 'run_interrupted') {
          // 先换掉运行编号（fence）：旧运行之后的任何回传都会被拒绝；再核实执行体进程，最后按失败收尾
          const proc = await verifyNoLiveExecutor(t, this.opts.processProbe);
          t.runId = RecordStore.newRunId();
          if (!proc.ok) {
            t.manualReview = { reason: '上次执行被中断，无法确认执行体已经停止。', at: new Date().toISOString() };
            this.markReconciled(t, '上次执行因应用退出而中断，无法确认 AI 已经停止，为安全起见已停止，请不要继续操作。');
            await this.persist(t, { startRun: true, note: 'fence' });
            out.push({ taskId: id, action: `需要人工查看：${proc.reason}` });
          } else {
            t.exit = { kind: 'signaled', signal: 'APP_RESTART' };
            t.denied ??= [];
            t.deniedAcks ??= [];
            this.markReconciled(t, '上次执行因应用退出而中断，已按失败处理；AI 的成果仍在任务副本里，可以查看后保存或放弃。');
            await this.fire(t, 'exec_exit_fail', { startRun: true, note: 'fence' });
            try {
              await this.review(t);
            } catch {
              t.manualReview = { reason: '执行中断后无法生成验收内容。', at: new Date().toISOString() };
              await this.persist(t);
            }
            out.push({ taskId: id, action: '执行被中断，已换掉运行编号并按失败收尾' });
          }
        } else if (f.kind === 'manual') {
          t.manualReview = { reason: f.reason, at: new Date().toISOString() };
          this.markReconciled(t, '上次操作中断，无法确定项目的状态，为安全起见已停止，请不要继续操作。');
          await this.persist(t);
          out.push({ taskId: id, action: `需要人工查看：${f.reason}` });
        } else if (f.kind === 'save_merged') {
          // 合并已经落在分支上：先核实写入身份与内容完整性，再补记合并结果并收尾
          const op = t.op!;
          const identityProblem = await this.verifyMergeIdentity(repo, op, f.merged);
          if (identityProblem) {
            t.manualReview = { reason: `保存中断后的恢复未通过提交身份核对：${identityProblem}`, at: new Date().toISOString() };
            this.opStep(t, '启动核对：提交身份核对', false, identityProblem);
            this.markReconciled(t, '上次保存的写入提交无法确认归属，需要人工查看。');
            await this.persist(t);
            out.push({ taskId: id, action: `需要人工查看：${identityProblem}` });
            continue;
          }
          const drift = await this.verifySavedTaskContent(repo, t, f.merged);
          if (drift.length) {
            t.manualReview = {
              reason: `保存中断后的恢复发现：合并结果里任务改动内容与验收冻结内容不一致（${drift.slice(0, 5).join('、')}），已停止自动恢复。`,
              at: new Date().toISOString(),
              files: drift,
            };
            this.opStep(t, '启动核对：保存内容完整性', false, drift.slice(0, 5).join(','));
            this.markReconciled(t, '上次保存写入的内容与验收内容不一致，需要人工处理。');
            await this.persist(t);
            out.push({ taskId: id, action: '保存内容与验收内容不一致，已转入人工处理' });
            continue;
          }
          if (op.trialWorktreePath) {
            const tc = await G.removeTrialWorktree(repo, op.trialWorktreePath).catch((err) => ({ ok: false as const, error: String(err) }));
            this.opStep(t, '清理临时副本', tc.ok, tc.error);
          }
          // R4-04：试检查结论必须重新经过统一裁决，并且必须绑定本次 trialCommit 及其 tree；
          // 没有试检查证据时绝不能沿用 op.checked 记成“检查通过”。
          let recoveredTrialTree = '';
          try {
            recoveredTrialTree = (await G.treeOf(repo, f.merged)).trim();
          } catch {
            recoveredTrialTree = '';
          }
          const recoveredSet = adjudicateTrialEvidenceSet({
            taskId: t.id,
            round: t.currentRound ?? 1,
            acceptanceRev: t.acceptanceRev,
            trialCommit: op.trialCommit,
            trialCommitTree: recoveredTrialTree || undefined,
            mergeCommit: f.merged,
            projectRootHash: pathIdentityHash(repo),
            trialWorktreePathHash: op.trialWorktreePath ? pathIdentityHash(op.trialWorktreePath) : undefined,
            expectedChecks: op.expectedChecks,
            evidenceIds: op.trialEvidenceIds,
            checks: op.trialChecks ?? [],
          });
          const recoveredChecked = op.checked === true && recoveredSet.ok;
          const recoveredUnchecked = op.checked === true && !recoveredChecked;
          t.saveRecord ??= {
            preMergeHead: op.preHead!,
            taskCommit: op.taskCommit!,
            mergeCommit: f.merged,
            branch: t.binding?.branch ?? (await G.currentBranch(repo)),
            savedAt: new Date().toISOString(),
            checked: recoveredChecked,
            ...(recoveredUnchecked ? { uncheckedKind: 'unverified' as const } : {}),
            ...(!recoveredChecked && op.uncheckedKind
              ? {
                  uncheckedKind: op.uncheckedKind,
                  ...(op.unavailableReason ? { unavailableReason: op.unavailableReason } : {}),
                  ...(op.uncheckedConfirmedAt ? { uncheckedConfirmedAt: op.uncheckedConfirmedAt } : {}),
                }
              : {}),
            checksSummary: op.checksSummary ?? { passed: 0, failed: 0 },
            ...(op.checkedAt ? { checkedAt: op.checkedAt } : {}),
            savedRound: t.currentRound ?? 1,
            executorText: t.model
              ? `${t.executorName ?? (t.executorId === 'fake' ? '模拟执行体（测试用）' : 'Codex')} · ${t.model}`
              : (t.executorName ?? (t.executorId === 'fake' ? '模拟执行体（测试用）' : 'Codex')),
            ...(op.trialCommit ? { trialCommit: op.trialCommit } : {}),
            ...(recoveredTrialTree ? { trialCommitTree: recoveredTrialTree } : {}),
            ...(t.acceptanceRev !== undefined ? { acceptanceRev: t.acceptanceRev } : {}),
            projectRootHash: pathIdentityHash(repo),
            ...(op.trialWorktreePath ? { trialWorktreePathHash: pathIdentityHash(op.trialWorktreePath) } : {}),
            ...(op.expectedChecks?.length ? { expectedChecks: op.expectedChecks } : {}),
            ...(op.trialEvidenceIds ? { evidenceIds: op.trialEvidenceIds } : {}),
            ...(op.trialChecks?.length ? { trialChecks: op.trialChecks } : {}),
          };
          delete t.uncheckedConfirm;
          this.opStep(t, '启动核对：合并已在分支上', true, f.merged);
          op.mergeCommit = f.merged;
          this.markReconciled(t, '上次保存在写入项目后中断，核对后确认内容已经保存到项目。');
          await this.opPhase(t, 'merged');
          const r = await this.finishSave(t, true, t.saveRecord?.checked === true);
          out.push({ taskId: id, action: r.ok && r.task.state === 'saved' ? '已修正为 saved' : '已修正为 saved_cleanup_pending' });
        } else if (f.kind === 'save_not_merged') {
          const op = t.op!;
          delete t.uncheckedConfirm;
          if (op.trialWorktreePath) {
            const tc = await G.removeTrialWorktree(repo, op.trialWorktreePath).catch((err) => ({ ok: false as const, error: String(err) }));
            this.opStep(t, '清理临时副本', tc.ok, tc.error);
          }
          const stageMap: Partial<Record<OpLog['phase'], string>> = {
            started: '准备保存阶段',
            task_committed: '生成任务提交后',
            trial_merging: '试合并阶段',
            trial_merged: '试检查阶段',
            trial_checked: '写入前核对阶段',
            writing: '写入主项目前',
          };
          const stage = (f.phase && stageMap[f.phase]) || '合并前';
          this.opStep(t, `启动核对：在${stage}中断，合并没有发生，项目保持原样`, true);
          this.endOp(t, 'interrupted');
          this.markReconciled(t, `上次保存在${stage}中断，项目保持原样，可以重新保存。`);
          await this.persist(t);
          out.push({ taskId: id, action: `保存在${stage}中断，项目保持原样；可以重新保存` });
        } else if (f.kind === 'discard_resume') {
          // 放弃的意图已明确：继续清理（只针对本任务的副本与分支，且必须先核实）
          const r = await this.reconcileCleanup(t);
          if ('blocked' in r) {
            this.opStep(t, '启动核对：清理前核实未通过，没有删除', false, r.blocked);
            this.endOp(t, 'interrupted');
            this.markReconciled(t, '上次放弃在清理时中断；无法确认可以安全删除任务副本，需要你点“重试清理”。');
            if (canFire(t.state, 'discard_cleanup_pending')) await this.fire(t, 'discard_cleanup_pending');
            else await this.persist(t);
            out.push({ taskId: id, action: '放弃的清理未执行（核实未通过），记为 discard_cleanup_pending' });
          } else {
            this.recordCleanup(t, r.cleanup);
            this.endOp(t, 'finished');
            this.markReconciled(t, '上次放弃在清理时中断，核对后已完成清理。');
            const ev = r.cleanup.ok ? 'discard' : 'discard_cleanup_pending';
            if (canFire(t.state, ev)) await this.fire(t, ev);
            else await this.persist(t);
            out.push({ taskId: id, action: r.cleanup.ok ? '放弃已完成清理' : '放弃的清理未完成，记为 discard_cleanup_pending' });
          }
        } else if (f.kind === 'undo_not_happened') {
          this.opStep(t, '启动核对：撤销没有发生，项目保持原样', true);
          this.endOp(t, 'interrupted');
          this.markReconciled(t, '上次撤销在开始前中断，项目保持原样，可以重新撤销。');
          await this.persist(t);
          out.push({ taskId: id, action: '撤销在开始前中断，项目保持原样；可以重新撤销' });
        } else if (f.kind === 'undo_done') {
          t.op!.undoCommit = f.head;
          t.undoRecord ??= { commit: f.head, undoneAt: new Date().toISOString() };
          this.endOp(t, 'finished');
          this.markReconciled(t, '上次撤销已经生效，核对后记录已更新为“已撤销”。');
          await this.fire(t, 'undo');
          out.push({ taskId: id, action: '撤销已在分支上，已修正为 undone' });
        }
      } finally {
        this.leave(id);
      }
    }
    await this.pruneExpiredDiscardedRoundRefs(now, out);
    return out;
  }

  /**
   * 各轮代码引用（refs/studio/rounds/<taskId>/<n>）清理规则：
   * - 已保存 / 已撤销等任务永久保留作为历史；
   * - 已放弃（discarded）任务自放弃起保留 30 天，到期后在 reconcileTasks 中自动删除其 refs/studio/rounds/<taskId>/* 引用。
   */
  private async pruneExpiredDiscardedRoundRefs(now: Date, out: ReconcileEntry[]): Promise<void> {
    const retentionMs = ROUND_REF_RETENTION_DAYS * 24 * 60 * 60 * 1000;
    for (const listed of await this.store.list()) {
      if (listed.state !== 'discarded' || listed.roundRefsPrunedAt) continue;
      const refTime = Date.parse(listed.discardedAt ?? listed.updatedAt);
      if (!Number.isFinite(refTime) || now.getTime() - refTime < retentionMs) continue;
      if (!this.enter(listed.id)) continue;
      try {
        const latest = await this.load(listed.id);
        if (latest.state !== 'discarded' || latest.roundRefsPrunedAt) continue;
        const ts = Date.parse(latest.discardedAt ?? latest.updatedAt);
        if (!Number.isFinite(ts) || now.getTime() - ts < retentionMs) continue;
        const removed = await G.deleteRoundRefs(this.opts.repo, latest.id);
        latest.roundRefsPrunedAt = now.toISOString();
        if (removed > 0) {
          this.log(latest, 'state', `放弃已超过 ${ROUND_REF_RETENTION_DAYS} 天，已清理 ${removed} 个历史轮次 Git 引用`, 'host');
          out.push({ taskId: latest.id, action: `已清理超过 ${ROUND_REF_RETENTION_DAYS} 天的废弃轮次 Git 引用（${removed} 条）` });
        }
        await this.persist(latest);
      } finally {
        this.leave(listed.id);
      }
    }
  }

  // ───────────────────────── 只读预判（界面显示按钮是否可用；真正操作时核心层会再判一次） ─────────────────────────

  /** 同一任务是否有保存/放弃/撤销/清理/重新检查/确认正在进行 */
  isBusy(id: string): boolean {
    return this.busy.has(id) || this.runs.has(id) || this.starting.has(id);
  }

  /**
   * 保存的只读预判：与 save 的检查顺序一致（外部驱动 → 仓库与分支 → 主项目干净 → 验收内容未变），但不写任何记录。
   * 返回第一个不满足的原因，null 表示目前可以保存。
   */
  async previewSave(t: Task): Promise<OpFail | null> {
    const repo = this.opts.repo;
    if (t.manualReview) return { ok: false, reason: 'abnormal', detail: MESSAGES.abnormal };
    const gate = this.evidenceSaveGate(t);
    if (gate && !gate.ok) return { ok: false, reason: gate.reason, detail: gate.detail };
    const lock = await this.findProjectLock(t.id);
    if (lock) return this.projectLockFail(lock);
    const wt = t.worktree;
    const binding = t.binding;
    if (!wt || !binding || !t.acceptedTree) return { ok: false, reason: 'not_ready', detail: MESSAGES.notReady };
    for (const dir of [wt.path, repo]) {
      const d = await G.detectExternalDrivers(dir);
      if (!d.supported) return { ok: false, reason: 'external_driver', detail: MESSAGES.externalDriver };
    }
    if ((await fs.realpath(repo)) !== binding.repoPath) return { ok: false, reason: 'repo_changed', detail: MESSAGES.repoChanged };
    if ((await G.currentBranch(repo)) !== binding.branch) return { ok: false, reason: 'branch_changed', detail: MESSAGES.branchChanged };
    const dirty = await G.dirtyFiles(repo);
    if (dirty.length) return { ok: false, reason: 'dirty_main', detail: MESSAGES.dirtyMain, files: dirty };
    if ((await G.computeTree(repo, wt.path)) !== t.acceptedTree) return { ok: false, reason: 'acceptance_invalid', detail: MESSAGES.acceptanceInvalid };
    return null;
  }

  /** 撤销的只读预判：与 undo 的前置检查一致。null 表示目前可以撤销。 */
  async previewUndo(t: Task): Promise<OpFail | null> {
    const repo = this.opts.repo;
    if (t.manualReview) return { ok: false, reason: 'abnormal', detail: MESSAGES.abnormal };
    const rec = t.saveRecord;
    if (!['saved', 'undo_failed'].includes(t.state) || !rec) return { ok: false, reason: 'not_allowed', detail: '这个任务没有可以撤销的保存。' };
    const lock = await this.findProjectLock(t.id);
    if (lock) return this.projectLockFail(lock);
    const d = await G.detectExternalDrivers(repo);
    if (!d.supported) return { ok: false, reason: 'external_driver', detail: MESSAGES.externalDriver };
    if ((await G.currentBranch(repo)) !== rec.branch) return { ok: false, reason: 'undo_refused', detail: MESSAGES.undoRefused };
    if ((await G.headSha(repo)) !== rec.mergeCommit) return this.undoHeadMismatchFail(t);
    const dirty = await G.dirtyFiles(repo);
    if (dirty.length) return { ok: false, reason: 'undo_refused', detail: MESSAGES.undoRefused, files: dirty };
    return null;
  }

  /** 为任务绑定唯一讨论线程编号并持久化。 */
  async bindThread(id: string, threadId: string): Promise<Task> {
    const t = await this.load(id);
    t.threadId = threadId;
    await this.store.save(t);
    return t;
  }

  /** 把已批准的讨论结论（风险、未复核标记、方案路径）与施工计划一并写入任务。 */
  async applyApprovedDiscussion(
    id: string,
    payload: {
      goal: string;
      criteria: string[];
      rejectedRisks: { title: string; reason: string; at: string }[];
      planUnreviewed: boolean;
      approvedPlanPath: string;
      capabilities: Capabilities;
    },
  ): Promise<Task> {
    const t = await this.load(id);
    t.acceptedRisks = payload.rejectedRisks;
    t.planUnreviewed = payload.planUnreviewed;
    t.approvedPlanPath = payload.approvedPlanPath;
    await this.store.save(t);
    return this.setPlan(
      t.id,
      {
        goal: payload.goal,
        inScope: [],
        outOfScope: [],
        criteria: payload.criteria,
        risks: [],
        irreversible: [],
        capabilities: payload.capabilities,
      },
      { preserveApprovedOrigin: true },
    );
  }
}

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function buildPrompt(t: Task): string {
  const p = t.plan;
  if (!p) return t.request;
  const list = (title: string, xs: string[]) => (xs.length ? `\n${title}：\n${xs.map((x) => `- ${x}`).join('\n')}` : '');
  return [
    `用户需求：${t.request}`,
    `目标：${p.goal}`,
    list('要做', p.inScope),
    list('不要做', p.outOfScope),
    list('验收标准', p.criteria),
    `\n只在当前目录内修改文件。不要提交 Git、不要推送、不要修改当前目录以外的任何文件。不要读取或列出当前目录以外的任何文件或目录。`,
  ].join('\n');
}

export const ROUND_REF_RETENTION_DAYS = 30;

function initialSaveSteps(): SaveProgressStep[] {
  return [
    { key: 'check_changes', label: '检查项目在验收期间是否有变化', status: 'pending' },
    { key: 'trial_merge', label: '合并两边的改动', status: 'pending' },
    { key: 'trial_checks', label: '合并后重新运行检查', status: 'pending' },
    { key: 'final_verify', label: '写入前再确认一次', status: 'pending' },
  ];
}

function toStoredCheckProofs(checks: CheckResult[], env: 'sandbox' | 'local', ranAt: string): StoredCheckProof[] {
  return checks.map((c): StoredCheckProof => {
    if (c.status === 'not_available') {
      return { name: c.name, status: 'not_available', env, unavailableReason: c.reason, ...(c.evidence ? { evidence: c.evidence } : {}) };
    }
    if (c.status === 'unverified') {
      return {
        name: c.name,
        status: 'unverified',
        ranAt,
        durationMs: c.durationMs,
        env,
        rawOutput: c.output,
        unavailableReason: c.reason,
        ...(c.outcome ? { exitKind: c.outcome.kind, ...(c.outcome.kind === 'exited' ? { exitCode: c.outcome.code } : {}) } : {}),
        ...(c.evidence ? { evidence: c.evidence } : {}),
      };
    }
    return {
      name: c.name,
      status: c.status,
      ranAt,
      durationMs: c.durationMs,
      env,
      rawOutput: c.output,
      exitKind: c.outcome.kind,
      ...(c.outcome.kind === 'exited' ? { exitCode: c.outcome.code } : {}),
      ...(c.evidence ? { evidence: c.evidence } : {}),
    };
  });
}

/** 从任务记录里的宿主证据恢复检查结果（用于重新生成验收卡，不重跑进程）。 */
function checkResultsFromStored(proofs: StoredCheckProof[] | undefined): CheckResult[] {
  return (proofs ?? []).map((p): CheckResult => {
    if (p.status === 'not_available') {
      return {
        name: p.name,
        status: 'not_available',
        unknownReason: (p.evidence?.invalidReason as CheckUnknownReason | undefined) ?? (p.evidence?.reason as CheckUnknownReason | undefined) ?? 'no_script',
        reason: p.unavailableReason ?? '未检查。',
        ...(p.evidence ? { evidence: p.evidence } : {}),
      };
    }
    if (p.status === 'unverified') {
      return {
        name: p.name,
        status: 'unverified',
        unknownReason: (p.evidence?.invalidReason as CheckUnknownReason | undefined) ?? (p.evidence?.reason as CheckUnknownReason | undefined) ?? 'no_structured_evidence',
        reason: p.unavailableReason ?? '未取得可信证据。',
        output: p.rawOutput ?? '',
        durationMs: p.durationMs ?? 0,
        ...(p.evidence ? { evidence: p.evidence } : {}),
      };
    }
    return {
      name: p.name,
      status: p.status === 'passed' ? 'passed' : 'failed',
      outcome: { kind: 'exited', code: p.exitCode ?? (p.status === 'passed' ? 0 : 1) },
      output: p.rawOutput ?? '',
      durationMs: p.durationMs ?? 0,
      ...(p.evidence ? { evidence: p.evidence } : {}),
    };
  });
}

/**
 * R3-02：保存前试合并结果与原验收证据是否一致 —— 必须消费统一裁决，而不是 status 字符串。
 * 原验收“可信通过”的检查项，试检查也必须是可信通过（trust / 完整性 / 真实退出状态 / 范围全部成立）。
 */
function trialEvidenceInconsistency(t: Task, trialResults: CheckResult[]): string | undefined {
  if (!t.currentChecks?.length) return undefined;
  const round = t.currentRound ?? 1;
  const acceptedCtx = {
    taskId: t.id,
    round,
    ...(t.acceptanceRev !== undefined ? { acceptanceRev: t.acceptanceRev } : {}),
    ...(t.acceptanceRev !== undefined && t.acceptedTree ? { acceptanceVersion: `${t.acceptedTree.slice(0, 12)}-${t.acceptanceRev}` } : {}),
    ...(t.acceptedTree ? { acceptedTree: t.acceptedTree } : {}),
    ...(t.binding?.repoPath ? { projectRoot: t.binding.repoPath } : {}),
    ...(t.worktree?.path ? { worktreePath: t.worktree.path } : {}),
    ...(t.scopeReview ? { scopeReview: t.scopeReview } : {}),
  } as const;
  const acceptedAdj = t.currentChecks.map((p) => adjudicateStoredProof(p, acceptedCtx));
  const trialAdj = trialResults.map((c) =>
    adjudicateCheckResult(c, {
      taskId: t.id,
      round,
      ...(t.acceptanceRev !== undefined ? { acceptanceRev: t.acceptanceRev } : {}),
      // 试检查在合并结果上运行：以该证据自己的被测 tree 作为上下文，避免把“不同 tree”误判成失效
      ...(c.evidence?.identity.testedTree ? { acceptedTree: c.evidence.identity.testedTree } : {}),
      ...(t.scopeReview ? { scopeReview: t.scopeReview } : {}),
    }),
  );
  for (const name of ['build', 'test'] as const) {
    const a = acceptedAdj.find((x) => x.name === name);
    const tr = trialAdj.find((x) => x.name === name);
    if (!a || !tr) continue;
    if (a.status === 'invalidated') return `${name}:accepted_invalidated`;
    if (a.status === 'verified' && tr.status !== 'verified') {
      return `${name}:accepted_verified_trial_${tr.status}${tr.reason ? `:${tr.reason}` : ''}`;
    }
    if (tr.status === 'failed' && a.status !== 'failed') return `${name}:trial_failed`;
    if (a.status === 'unverified' && tr.status === 'failed') return `${name}:accepted_unverified_trial_failed`;
  }
  return undefined;
}

function summarizeTrialChecks(
  results: CheckResult[],
  filterOpts: { repoPath: string; worktreePath: string },
): {
  passedText: string;
  failedCheckCounts: { build?: number; test?: number };
  totalFailedItems: number;
} {
  const buildRes = results.find((r) => r.name === 'build');
  const testRes = results.find((r) => r.name === 'test');
  let testPassedCount = 0;
  let testFailedCount = 0;
  let hasExplicitTestCount = false;
  if (testRes && testRes.status !== 'not_available') {
    // 数量只取真正的可信来源（结构化报告 > stdout 显式数字摘要）；取不到就是未知，绝不默认生成
    const counts = testRes.evidence?.report?.counts;
    if (counts) {
      testPassedCount = counts.passed;
      testFailedCount = Math.max(counts.failed, testRes.status === 'failed' ? 1 : 0);
      hasExplicitTestCount = true;
    } else {
      const filtered = filterProofOutput('output' in testRes ? testRes.output : '', filterOpts);
      const parsed = parseTestCases(filtered);
      if (parsed.counts) {
        testPassedCount = parsed.counts.passed;
        testFailedCount = Math.max(parsed.counts.failed, testRes.status === 'failed' ? 1 : 0);
        hasExplicitTestCount = true;
      }
    }
  }
  const buildFailCount = buildRes?.status === 'failed' ? 1 : 0;
  const totalFailedItems = buildFailCount + (testRes?.status === 'failed' ? testFailedCount : 0);
  const failedCheckCounts: { build?: number; test?: number } = {
    ...(buildFailCount > 0 ? { build: buildFailCount } : {}),
    ...(testRes?.status === 'failed' && testFailedCount > 0 ? { test: testFailedCount } : {}),
  };

  // 结论文案必须来自可信证据（verdict/trust/完整性），不得只凭 status 字符串
  const buildOk = hasTrustedBuildPass(buildRes?.evidence);
  const testOk = hasTrustedTestPass(testRes?.evidence);
  let passedText = '检查通过';
  if (buildOk && testOk) {
    passedText = hasExplicitTestCount ? `构建与 ${testPassedCount} 项测试通过` : '构建与测试通过';
  } else if (buildOk) {
    passedText = '构建通过';
  } else if (testOk) {
    passedText = hasExplicitTestCount ? `${testPassedCount} 项测试通过` : '自动测试通过';
  }
  return { passedText, failedCheckCounts, totalFailedItems };
}

function summarizeExternalReport(reportText: string): string {
  const normalized = reportText.replace(/\r\n/g, '\n').trim();
  if (!normalized) return '（外部工具未在报告中填写正文内容）';
  return normalized.length > 3500 ? `${normalized.slice(0, 3500)}\n…（报告较长，已截断）` : normalized;
}
