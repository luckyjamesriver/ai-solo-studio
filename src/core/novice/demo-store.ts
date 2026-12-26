import fsp from 'node:fs/promises';
import path from 'node:path';
import type { TaskView } from '../app/task-view.js';
import {
  runProjectChecks,
  scriptsDigest,
  type SandboxCommandRunner,
} from '../checks/scripts.js';
import * as G from '../git/git.js';
import { withProjectWriteLock } from '../git/project-lock.js';
import {
  RecordStore,
  StateConflictError,
  type CollectionDef,
  type Stored,
} from '../persistence/index.js';
import type { Task } from '../task/model.js';
import {
  globalDemoPreviewRegistry,
  type DemoPreviewRegistry,
  type DemoPreviewSessionInfo,
} from './demo-preview-server.js';
import {
  applyUserTrackPatch,
  buildDualTrackAcceptance,
  createDemoDiffSnapshot,
  createDemoEntityId,
  createInitialMachineTrack,
  createInitialNoviceDemoRecord,
  DEMO_ENTITY_ID_RE,
  DemoStageSchema,
  evaluateMachineTrackAcceptance,
  formatVisualAnnotationTaskRequest,
  getDemoStageHonesty,
  HEX40_SHA_RE,
  listAllDemoStageHonesty,
  NoviceDemoRecordSchema,
  resolveNextDemoStage,
  runStaticSiteInspection,
  validateDemoAcceptanceInput,
  validateDemoBootstrapInput,
  validateVisualAnnotationInput,
  type DemoDiffSnapshot,
  type DemoStage,
  type DemoStageHonestyMeta,
  type DualTrackAcceptance,
  type NoviceDemoRecord,
  type VisualAnnotation,
} from './demo-state.js';
import {
  DemoSpecNotFrozenError,
  hasVerifiedFrozenSpec,
  scaffoldNoviceSite,
  verifyAuthenticScaffoldScripts,
} from './site-scaffold.js';

export const NOVICE_DEMO_COLLECTION: CollectionDef<NoviceDemoRecord> = {
  name: 'novice-demo',
  schemaVersion: 1,
  schema: NoviceDemoRecordSchema,
};

export const DEFAULT_NOVICE_DEMO_RECORD_ID = 'site-demo';
const DEMO_STORE_RUN_ID = 'novice-demo';

export class DemoRevertForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DemoRevertForbiddenError';
  }
}

export interface DemoPreviewView extends DemoPreviewSessionInfo {
  readonly stage: DemoStage | null;
  readonly honestyMeta: DemoStageHonestyMeta | null;
}

/**
 * 面向渲染进程与控制层的 Demo 状态视图（严格零宿主路径字段，诚实标签一律由硬编码常量注入）。
 */
export interface NoviceDemoStateView {
  initialized: boolean;
  specFrozen: boolean;
  currentStage: DemoStage | null;
  honestyMeta: DemoStageHonestyMeta | null;
  allStagesMeta: DemoStageHonestyMeta[];
  siteName: string;
  specVersion: string | null;
  templateId: string | null;
  contactFormEnabled: boolean;
  baselineCommitSha: string | null;
  currentCommitSha: string | null;
  preview: DemoPreviewView;
  annotations: VisualAnnotation[];
  snapshots: DemoDiffSnapshot[];
  acceptance: DualTrackAcceptance;
  revision: number;
}

export interface SubmitDemoAnnotationResult {
  state: NoviceDemoStateView;
  annotation: VisualAnnotation;
  task: TaskView;
}

export interface RevertDemoSnapshotResult {
  state: NoviceDemoStateView;
  targetSnapshotId: string;
  revertedToBeforeSha: string;
  newHeadCommitSha: string;
}

export interface RequirementFreezeSnapshot {
  reopenedDraft: boolean;
  approvedVersion: string | null;
}

export interface DemoStoreOptions {
  projectRoot: string;
  /**
   * 复用调用方（如 TaskController.openRecordStore）已打开的同一个 RecordStore，
   * 写入 `.studio/records/novice-demo/`，严禁新开第二个 RecordStore 造成租约冲突。
   */
  getRecordStore: () => Promise<RecordStore>;
  /** 100% 复用现有 TaskController.createTask 在独立 worktree 创建施工任务 */
  createTask: (request: string) => Promise<TaskView>;
  /** 读取当前项目任务列表，用于自动回填已保存批注任务的真实 mergeCommit 与对比快照 */
  listTasks?: () => Promise<Task[]>;
  /** 复用 TaskController / TaskRunner 的受限沙箱命令运行器，绝不宿主直跑脚本 */
  getSandboxRunner: () => Promise<SandboxCommandRunner | undefined>;
  /** 检查项目是否存在施工中任务或 manualReview 异常锁定 */
  checkProjectBlockingReason?: () => Promise<string | null>;
  /** 读取六步需求向导当前冻结状态与最新批准版本号（如 v1.0 / v1.1） */
  resolveRequirementFreezeState?: () => Promise<RequirementFreezeSnapshot>;
  previewRegistry?: DemoPreviewRegistry;
  recordId?: string;
}

async function detectStageFromIndexHtml(projectRoot: string): Promise<DemoStage | null> {
  try {
    const realRoot = await fsp.realpath(projectRoot);
    const indexAbs = path.join(realRoot, 'index.html');
    const st = await fsp.lstat(indexAbs);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 1024 * 1024) return null;
    const html = await fsp.readFile(indexAbs, 'utf8');
    const m = html.match(/\bdata-demo-stage=["']([a-z0-9_]+)["']/i);
    if (!m) return null;
    const parsed = DemoStageSchema.safeParse(m[1]);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * 新手建站三级 Demo 同锁持久化与验收/快照编排存储（N3A）：
 * - 持久化于 `.studio/records/novice-demo/`（ADR 0005），不污染 Git；
 * - 视觉批注 100% 委托 `TaskController.createTask`；
 * - 机器验收 100% 复用 `runProjectChecks`（绑定固化的 `authorizedScriptsDigest` 与受控脚手架脚本 SHA-256）+ 确定性静态 A11y/密钥扫描；
 * - 快照回退前强制核验 `beforeCommitSha` 归属当前项目历史后调用 `G.restoreTo` 无损回滚。
 */
export class DemoStore {
  private readonly projectRoot: string;
  private readonly getRecordStore: () => Promise<RecordStore>;
  private readonly createTaskFn: (request: string) => Promise<TaskView>;
  private readonly listTasksFn: (() => Promise<Task[]>) | undefined;
  private readonly getSandboxRunner: () => Promise<SandboxCommandRunner | undefined>;
  private readonly checkProjectBlockingReason: (() => Promise<string | null>) | undefined;
  private readonly resolveRequirementFreezeState:
    | (() => Promise<RequirementFreezeSnapshot>)
    | undefined;
  private readonly previewRegistry: DemoPreviewRegistry;
  private readonly recordId: string;
  private gate: Promise<void> = Promise.resolve();
  private disposed = false;
  private activeOperations = 0;

  hasActiveOperations(): boolean {
    return this.activeOperations > 0;
  }

  private trackActiveOperation<T>(fn: () => Promise<T>): Promise<T> {
    this.activeOperations += 1;
    return fn().finally(() => {
      this.activeOperations -= 1;
    });
  }

  constructor(opts: DemoStoreOptions) {
    this.projectRoot = opts.projectRoot;
    this.getRecordStore = opts.getRecordStore;
    this.createTaskFn = opts.createTask;
    this.listTasksFn = opts.listTasks;
    this.getSandboxRunner = opts.getSandboxRunner;
    this.checkProjectBlockingReason = opts.checkProjectBlockingReason;
    this.resolveRequirementFreezeState = opts.resolveRequirementFreezeState;
    this.previewRegistry = opts.previewRegistry ?? globalDemoPreviewRegistry;
    this.recordId = opts.recordId ?? DEFAULT_NOVICE_DEMO_RECORD_ID;
  }

  private withGate<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.gate.then(fn, fn);
    this.gate = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async queryFreezeSnapshot(): Promise<RequirementFreezeSnapshot> {
    if (!this.resolveRequirementFreezeState) {
      return { reopenedDraft: false, approvedVersion: null };
    }
    return this.resolveRequirementFreezeState();
  }

  private async loadOrCreateLocked(
    now: Date,
  ): Promise<{ store: RecordStore; stored: Stored<NoviceDemoRecord> }> {
    const store = await this.getRecordStore();
    const repo = store.repo(NOVICE_DEMO_COLLECTION);
    const existing = await repo.get(this.recordId);
    if (existing) {
      return { store, stored: existing };
    }
    const initial = createInitialNoviceDemoRecord(now);
    const committed = await repo.commit(
      this.recordId,
      {
        runId: DEMO_STORE_RUN_ID,
        attemptId: RecordStore.newAttemptId(),
        expectedRevision: 0,
        note: 'novice_demo_init',
      },
      initial,
    );
    if (committed.ok) {
      return {
        store,
        stored: { id: this.recordId, value: committed.value, revision: committed.revision },
      };
    }
    if (committed.reason === 'conflict') {
      const raced = await repo.get(this.recordId);
      if (raced) return { store, stored: raced };
      throw new StateConflictError(
        NOVICE_DEMO_COLLECTION.name,
        this.recordId,
        committed.expected,
        committed.actual,
      );
    }
    throw new Error('初始化新手 Demo 状态记录失败：记录运行身份已过期。');
  }

  private async commitRecordLocked(
    store: RecordStore,
    expectedRevision: number,
    nextRecord: NoviceDemoRecord,
    note: string,
  ): Promise<Stored<NoviceDemoRecord>> {
    const validated = NoviceDemoRecordSchema.parse(nextRecord);
    const repo = store.repo(NOVICE_DEMO_COLLECTION);
    const outcome = await repo.commit(
      this.recordId,
      {
        runId: DEMO_STORE_RUN_ID,
        attemptId: RecordStore.newAttemptId(),
        expectedRevision,
        note,
      },
      validated,
    );
    if (!outcome.ok) {
      if (outcome.reason === 'conflict') {
        throw new StateConflictError(
          NOVICE_DEMO_COLLECTION.name,
          this.recordId,
          outcome.expected,
          outcome.actual,
        );
      }
      throw new Error('更新新手 Demo 状态记录失败：记录运行身份已过期。');
    }
    return {
      id: this.recordId,
      value: outcome.value,
      revision: outcome.revision,
    };
  }

  /**
   * 自动对账：
   * 1. 若某条视觉批注关联的 Task 已保存合入主线（`state === 'saved'` 且具备真实 40 位 `mergeCommit`），
   *    自动写入 `resolvedCommitSha` 并生成绑定真实 Git SHA 的 `DemoDiffSnapshot`；
   * 2. 若仓库当前 HEAD 已偏离机器验收时的 `checkedCommitSha`，或工作区出现任何未提交改动（`!isClean`），
   *    立即将机器轨道重置为 `not_run` 并锁定发布，杜绝代码变动后沿用过期验收结论。
   */
  private async reconcileLocked(
    store: RecordStore,
    stored: Stored<NoviceDemoRecord>,
    now: Date,
  ): Promise<Stored<NoviceDemoRecord>> {
    const cur = stored.value;
    if (!cur.initialized || !cur.currentStage) {
      return stored;
    }

    let mutated = false;
    const nextAnnotations = cur.annotations.map((a) => ({ ...a }));
    const nextSnapshots = cur.snapshots.map((s) => ({ ...s }));
    let nextCurrentSha = cur.currentCommitSha;

    const unresolvedWithTask = nextAnnotations.filter(
      (a) => a.linkedTaskId !== null && a.resolvedCommitSha === null,
    );
    if (unresolvedWithTask.length > 0 && this.listTasksFn) {
      const tasks = await this.listTasksFn().catch(() => []);
      const taskById = new Map(tasks.map((t) => [t.id, t]));
      for (const ann of nextAnnotations) {
        if (!ann.linkedTaskId || ann.resolvedCommitSha !== null) continue;
        const matched = taskById.get(ann.linkedTaskId);
        const mergeSha = matched?.saveRecord?.mergeCommit;
        if (matched?.state === 'saved' && mergeSha && HEX40_SHA_RE.test(mergeSha)) {
          ann.resolvedCommitSha = mergeSha;
          mutated = true;
          nextCurrentSha = mergeSha;
          const parentSha =
            (await G.resolveCommit(this.projectRoot, `${mergeSha}^1`)) ??
            matched.worktree?.baseSha ??
            cur.currentCommitSha;
          if (
            parentSha &&
            HEX40_SHA_RE.test(parentSha) &&
            parentSha !== mergeSha &&
            !nextSnapshots.some((s) => s.afterCommitSha === mergeSha)
          ) {
            const changedFiles = await G.changedFilesBetween(
              this.projectRoot,
              parentSha,
              mergeSha,
            );
            if (changedFiles.length > 0) {
              nextSnapshots.push(
                createDemoDiffSnapshot({
                  demoStage: ann.demoStage,
                  beforeCommitSha: parentSha,
                  afterCommitSha: mergeSha,
                  changedFiles,
                  summary: `完成视觉批注修改：${ann.comment.slice(0, 80)}`,
                  annotationIds: [ann.id],
                  createdAt: now.toISOString(),
                }),
              );
            }
          }
        }
      }
    }

    const [liveHead, workspaceClean] = await Promise.all([
      G.headSha(this.projectRoot).catch(() => null),
      G.isClean(this.projectRoot).catch(() => false),
    ]);
    let nextAcceptance = cur.acceptance;
    if (liveHead && HEX40_SHA_RE.test(liveHead)) {
      if (nextCurrentSha !== liveHead) {
        nextCurrentSha = liveHead;
        mutated = true;
      }
      const headDrifted =
        cur.acceptance.machineTrack.checkedCommitSha !== null &&
        cur.acceptance.machineTrack.checkedCommitSha !== liveHead;
      if (
        (headDrifted || !workspaceClean) &&
        cur.acceptance.machineTrack.status !== 'not_run'
      ) {
        nextAcceptance = buildDualTrackAcceptance(
          createInitialMachineTrack(),
          cur.acceptance.userTrack,
        );
        mutated = true;
      }
    }

    if (!mutated) {
      return stored;
    }

    const updated: NoviceDemoRecord = {
      ...cur,
      currentCommitSha: nextCurrentSha,
      annotations: nextAnnotations,
      snapshots: nextSnapshots,
      acceptance: nextAcceptance,
      updatedAt: now.toISOString(),
    };
    return this.commitRecordLocked(store, stored.revision, updated, 'novice_demo_reconcile');
  }

  private async toStateView(stored: Stored<NoviceDemoRecord>): Promise<NoviceDemoStateView> {
    const rec = stored.value;
    const freezeSnap = await this.queryFreezeSnapshot();
    const specFrozen = freezeSnap.reopenedDraft
      ? false
      : await hasVerifiedFrozenSpec(
          this.projectRoot,
          freezeSnap.approvedVersion ?? rec.specVersion,
        );
    const honestyMeta = rec.currentStage ? getDemoStageHonesty(rec.currentStage) : null;
    const previewInfo = this.previewRegistry.getInfo(this.projectRoot);
    const enforcedAcceptance = buildDualTrackAcceptance(
      rec.acceptance.machineTrack,
      rec.acceptance.userTrack,
    );

    return {
      initialized: rec.initialized,
      specFrozen,
      currentStage: rec.currentStage,
      honestyMeta,
      allStagesMeta: listAllDemoStageHonesty(),
      siteName: rec.siteName,
      specVersion: rec.specVersion,
      templateId: rec.templateId,
      contactFormEnabled: rec.contactFormEnabled,
      baselineCommitSha: rec.baselineCommitSha,
      currentCommitSha: rec.currentCommitSha,
      preview: {
        active: previewInfo.active,
        port: previewInfo.port,
        previewOrigin: previewInfo.previewOrigin,
        stage: rec.currentStage,
        honestyMeta,
      },
      annotations: rec.annotations.map((a) => ({
        ...a,
        boundingBox: { ...a.boundingBox },
      })),
      snapshots: rec.snapshots.map((s) => ({
        ...s,
        changedFiles: [...s.changedFiles],
        annotationIds: [...s.annotationIds],
      })),
      acceptance: enforcedAcceptance,
      revision: stored.revision,
    };
  }

  private async assertProjectReadyForWrite(): Promise<void> {
    if (!this.checkProjectBlockingReason) return;
    const reason = await this.checkProjectBlockingReason();
    if (reason) {
      throw new Error(reason);
    }
  }

  private hasPendingAnnotations(annotations: readonly VisualAnnotation[]): boolean {
    return annotations.some((a) => a.linkedTaskId !== null && a.resolvedCommitSha === null);
  }

  async getState(now: Date = new Date()): Promise<NoviceDemoStateView> {
    return this.withGate(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const reconciled = await this.reconcileLocked(store, stored, now);
      return this.toStateView(reconciled);
    });
  }

  async bootstrap(rawInput?: unknown, now: Date = new Date()): Promise<NoviceDemoStateView> {
    const parsedInput = validateDemoBootstrapInput(rawInput);
    return this.trackActiveOperation(() =>
      this.withGate(() =>
      withProjectWriteLock(this.projectRoot, async () => {
        await this.assertProjectReadyForWrite();
        const freezeSnap = await this.queryFreezeSnapshot();
        if (freezeSnap.reopenedDraft) {
          throw new DemoSpecNotFrozenError(
            '当前需求方案处于修订草稿态（尚未重新冻结），请先完成确认并冻结最新规格后再初始化或升级 Demo 阶段。',
          );
        }

        const { store, stored } = await this.loadOrCreateLocked(now);
        const reconciled = await this.reconcileLocked(store, stored, now);
        const current = reconciled.value;
        const targetStage = parsedInput.stage ?? resolveNextDemoStage(current.currentStage);
        const targetSpecVersion = freezeSnap.approvedVersion ?? current.specVersion;
        const specChanged =
          current.initialized &&
          targetSpecVersion !== null &&
          current.specVersion !== null &&
          targetSpecVersion !== current.specVersion;

        const scaffolded = await scaffoldNoviceSite({
          projectRoot: this.projectRoot,
          stage: targetStage,
          preferredSpecVersion: targetSpecVersion,
          preserveCustomizations: current.initialized && !specChanged,
          allowExistingManagedFiles: current.initialized,
          ...(parsedInput.confirmOverwriteExisting !== undefined
            ? { confirmOverwriteExisting: parsedInput.confirmOverwriteExisting }
            : {}),
        });

        const approvedDigest = await scriptsDigest(this.projectRoot);
        const iso = now.toISOString();
        const nextSnapshots = current.snapshots.map((s) => ({ ...s }));
        if (
          scaffolded.committed &&
          scaffolded.beforeCommitSha !== scaffolded.afterCommitSha &&
          scaffolded.changedFiles.length > 0
        ) {
          const honesty = getDemoStageHonesty(targetStage);
          nextSnapshots.push(
            createDemoDiffSnapshot({
              demoStage: targetStage,
              beforeCommitSha: scaffolded.beforeCommitSha,
              afterCommitSha: scaffolded.afterCommitSha,
              changedFiles: scaffolded.changedFiles,
              summary: current.initialized
                ? `阶段切换至 ${honesty.title}`
                : `初始化生成 ${honesty.title}`,
              annotationIds: [],
              createdAt: iso,
            }),
          );
        }

        const nextUserTrack = applyUserTrackPatch(current.acceptance.userTrack, undefined, {
          contactFormEnabled: scaffolded.contactFormEnabled,
          hasPendingAnnotations: this.hasPendingAnnotations(current.annotations),
          now,
        });
        const nextMachineTrack = scaffolded.committed
          ? createInitialMachineTrack()
          : current.acceptance.machineTrack;
        const nextAcceptance = buildDualTrackAcceptance(nextMachineTrack, nextUserTrack);

        const nextRecord: NoviceDemoRecord = {
          ...current,
          initialized: true,
          currentStage: targetStage,
          specVersion: scaffolded.specVersion,
          templateId: scaffolded.template.id,
          siteName: scaffolded.siteName,
          contactFormEnabled: scaffolded.contactFormEnabled,
          contactFormDelivery: scaffolded.contactFormDelivery,
          authorizedScriptsDigest: approvedDigest ?? null,
          scaffoldScriptsDigest: scaffolded.scaffoldScriptsDigest,
          baselineCommitSha: current.baselineCommitSha ?? scaffolded.afterCommitSha,
          currentCommitSha: scaffolded.afterCommitSha,
          snapshots: nextSnapshots,
          acceptance: nextAcceptance,
          updatedAt: iso,
        };

        const saved = await this.commitRecordLocked(
          store,
          reconciled.revision,
          nextRecord,
          'novice_demo_bootstrap',
        );
        await store.appendEvent('novice_demo_bootstrapped', {
          recordId: this.recordId,
          stage: targetStage,
          specVersion: scaffolded.specVersion,
          templateId: scaffolded.template.id,
          beforeCommitSha: scaffolded.beforeCommitSha,
          afterCommitSha: scaffolded.afterCommitSha,
        });
        return this.toStateView(saved);
      }),
    ));
  }

  async startPreview(now: Date = new Date()): Promise<DemoPreviewView> {
    return this.withGate(async () => {
      if (this.disposed) {
        throw new Error('当前项目已关闭，无法启动本地预览服务。');
      }
      const { store, stored } = await this.loadOrCreateLocked(now);
      const reconciled = await this.reconcileLocked(store, stored, now);
      const cur = reconciled.value;
      if (!cur.initialized || !cur.currentStage) {
        throw new Error('请先初始化站点 Demo 后，再启动本地预览服务。');
      }
      if (this.disposed) {
        throw new Error('当前项目已关闭，无法启动本地预览服务。');
      }
      const info = await this.previewRegistry.startForProject(this.projectRoot);
      if (this.disposed) {
        await this.previewRegistry.stopForProject(this.projectRoot).catch(() => undefined);
        throw new Error('当前项目已关闭，预览端口已自动释放。');
      }
      const honestyMeta = getDemoStageHonesty(cur.currentStage);
      return {
        ...info,
        stage: cur.currentStage,
        honestyMeta,
      };
    });
  }

  async stopPreview(): Promise<DemoPreviewView> {
    return this.withGate(async () => {
      const info = await this.previewRegistry.stopForProject(this.projectRoot);
      return {
        ...info,
        stage: null,
        honestyMeta: null,
      };
    });
  }

  /** 项目关闭生命周期释放钩子：立即置位 disposed 并经串行队列排空关闭预览服务，杜绝并发启动遗留孤儿端口。 */
  async dispose(): Promise<void> {
    this.disposed = true;
    await this.previewRegistry.stopForProject(this.projectRoot).catch(() => undefined);
    await this.withGate(async () => {
      await this.previewRegistry.stopForProject(this.projectRoot).catch(() => undefined);
    });
  }

  async submitAnnotation(
    rawInput: unknown,
    now: Date = new Date(),
  ): Promise<SubmitDemoAnnotationResult> {
    return this.withGate(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const reconciled = await this.reconcileLocked(store, stored, now);
      const cur = reconciled.value;
      if (!cur.initialized || !cur.currentStage) {
        throw new Error('请先初始化站点 Demo 后，再提交视觉点选批注。');
      }

      const validated = validateVisualAnnotationInput(rawInput, cur.currentStage);
      const annotationId = createDemoEntityId('ann');
      const taskRequest = formatVisualAnnotationTaskRequest(
        {
          id: annotationId,
          ...validated,
        },
        { siteName: cur.siteName },
      );

      // 100% 复用现有 TaskController.createTask，不建立平行执行引擎
      const createdTask = await this.createTaskFn(taskRequest);
      const iso = now.toISOString();

      const annotation: VisualAnnotation = {
        id: annotationId,
        demoStage: validated.demoStage,
        pagePath: validated.pagePath,
        selector: validated.selector,
        elementText: validated.elementText,
        boundingBox: validated.boundingBox,
        comment: validated.comment,
        createdAt: iso,
        linkedTaskId: createdTask.id,
        resolvedCommitSha: null,
      };

      const nextAnnotations = [...cur.annotations, annotation];
      const nextUserTrack = applyUserTrackPatch(
        cur.acceptance.userTrack,
        { confirmations: { annotationsResolved: false } },
        {
          contactFormEnabled: cur.contactFormEnabled,
          hasPendingAnnotations: this.hasPendingAnnotations(nextAnnotations),
          now,
        },
      );
      const nextAcceptance = buildDualTrackAcceptance(
        cur.acceptance.machineTrack,
        nextUserTrack,
      );

      const nextRecord: NoviceDemoRecord = {
        ...cur,
        annotations: nextAnnotations,
        acceptance: nextAcceptance,
        updatedAt: iso,
      };

      const saved = await this.commitRecordLocked(
        store,
        reconciled.revision,
        nextRecord,
        'novice_demo_submit_annotation',
      );
      await store.appendEvent('novice_demo_annotation_submitted', {
        recordId: this.recordId,
        annotationId: annotation.id,
        linkedTaskId: createdTask.id,
        demoStage: annotation.demoStage,
        pagePath: annotation.pagePath,
        selector: annotation.selector,
      });

      return {
        state: await this.toStateView(saved),
        annotation: { ...annotation, boundingBox: { ...annotation.boundingBox } },
        task: createdTask,
      };
    });
  }

  /**
   * 绑定真实 Git 前后提交记录对比快照：
   * 强制在当前仓库内核验 `beforeCommitSha` 与 `afterCommitSha` 真实存在且有实际文件差异。
   */
  async recordCommitSnapshot(
    input: {
      beforeCommitSha: string;
      afterCommitSha: string;
      summary: string;
      annotationIds?: readonly string[];
      demoStage?: DemoStage;
    },
    now: Date = new Date(),
  ): Promise<DemoDiffSnapshot> {
    return this.withGate(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const cur = stored.value;
      if (!cur.initialized || !cur.currentStage) {
        throw new Error('Demo 尚未初始化，无法登记版本对比快照。');
      }
      const resolvedBefore = await G.resolveCommit(this.projectRoot, input.beforeCommitSha);
      const resolvedAfter = await G.resolveCommit(this.projectRoot, input.afterCommitSha);
      if (
        !resolvedBefore ||
        !resolvedAfter ||
        resolvedBefore !== input.beforeCommitSha.trim().toLowerCase() ||
        resolvedAfter !== input.afterCommitSha.trim().toLowerCase()
      ) {
        throw new Error('拒绝登记快照：beforeCommitSha 或 afterCommitSha 在当前项目 Git 仓库中不存在。');
      }
      const changedFiles = await G.changedFilesBetween(
        this.projectRoot,
        resolvedBefore,
        resolvedAfter,
      );
      const snap = createDemoDiffSnapshot({
        demoStage: input.demoStage ?? cur.currentStage,
        beforeCommitSha: resolvedBefore,
        afterCommitSha: resolvedAfter,
        changedFiles,
        summary: input.summary,
        ...(input.annotationIds ? { annotationIds: input.annotationIds } : {}),
        createdAt: now.toISOString(),
      });

      const resolvedSet = new Set(snap.annotationIds);
      const nextAnnotations = cur.annotations.map((a) =>
        resolvedSet.has(a.id) && a.resolvedCommitSha === null
          ? { ...a, resolvedCommitSha: resolvedAfter }
          : a,
      );

      const nextRecord: NoviceDemoRecord = {
        ...cur,
        currentCommitSha: resolvedAfter,
        annotations: nextAnnotations,
        snapshots: [...cur.snapshots, snap],
        updatedAt: now.toISOString(),
      };
      await this.commitRecordLocked(store, stored.revision, nextRecord, 'novice_demo_record_snapshot');
      return snap;
    });
  }

  async runAcceptance(
    rawInput?: unknown,
    now: Date = new Date(),
  ): Promise<NoviceDemoStateView> {
    const userPatch = validateDemoAcceptanceInput(rawInput);
    return this.withGate(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const reconciled = await this.reconcileLocked(store, stored, now);
      const cur = reconciled.value;
      if (!cur.initialized || !cur.currentStage) {
        throw new Error('请先初始化站点 Demo 后，再运行双轨阶段验收。');
      }

      const [headSha, workspaceClean, sandboxRunner, authenticScaffoldTestScript] =
        await Promise.all([
          G.headSha(this.projectRoot),
          G.isClean(this.projectRoot),
          this.getSandboxRunner(),
          verifyAuthenticScaffoldScripts(this.projectRoot, cur.currentStage, cur.templateId),
        ]);
      const testedTree = await G.treeOf(this.projectRoot, headSha).catch(() => '');

      // 严格传入 bootstrap 固化的 authorizedScriptsDigest，绝不在运行前一刻现场自签，防止未经授权的篡改脚本绕过门禁
      const checksOutcome = await runProjectChecks(this.projectRoot, sandboxRunner, {
        ...(cur.authorizedScriptsDigest
          ? { authorizedDigest: cur.authorizedScriptsDigest }
          : {}),
        identity: {
          projectRoot: this.projectRoot,
          taskId: 'novice-demo-acceptance',
          round: 1,
          acceptanceRev: reconciled.revision,
          testedTree,
        },
      });
      const staticInspection = await runStaticSiteInspection(this.projectRoot);

      const machineTrack = evaluateMachineTrackAcceptance({
        demoStage: cur.currentStage,
        checksOutcome,
        staticInspection,
        checkedCommitSha: workspaceClean ? headSha : null,
        workspaceClean,
        authenticScaffoldTestScript,
        now,
      });
      const userTrack = applyUserTrackPatch(cur.acceptance.userTrack, userPatch, {
        contactFormEnabled: cur.contactFormEnabled,
        hasPendingAnnotations: this.hasPendingAnnotations(cur.annotations),
        now,
      });
      const acceptance = buildDualTrackAcceptance(machineTrack, userTrack);

      const nextRecord: NoviceDemoRecord = {
        ...cur,
        currentCommitSha: headSha,
        acceptance,
        updatedAt: now.toISOString(),
      };

      const saved = await this.commitRecordLocked(
        store,
        reconciled.revision,
        nextRecord,
        'novice_demo_run_acceptance',
      );
      await store.appendEvent('novice_demo_acceptance_ran', {
        recordId: this.recordId,
        checkedCommitSha: workspaceClean ? headSha : null,
        workspaceClean,
        machineStatus: machineTrack.status,
        userStatus: userTrack.status,
        publishUnlocked: acceptance.publishUnlocked,
      });
      return this.toStateView(saved);
    });
  }

  async revertSnapshot(
    rawSnapshotIdOrSha: unknown,
    now: Date = new Date(),
  ): Promise<RevertDemoSnapshotResult> {
    if (typeof rawSnapshotIdOrSha !== 'string' || !rawSnapshotIdOrSha.trim()) {
      throw new DemoRevertForbiddenError('请指定要恢复的快照编号或基线 Commit SHA。');
    }
    const key = rawSnapshotIdOrSha.trim();
    if (!DEMO_ENTITY_ID_RE.test(key) && !HEX40_SHA_RE.test(key)) {
      throw new DemoRevertForbiddenError('无效的快照标识格式。');
    }

    return this.withGate(async () => {
      await this.assertProjectReadyForWrite();
      const { store, stored } = await this.loadOrCreateLocked(now);
      const reconciled = await this.reconcileLocked(store, stored, now);
      const cur = reconciled.value;
      if (!cur.initialized || cur.snapshots.length === 0) {
        throw new DemoRevertForbiddenError('当前项目尚无任何可恢复的 Demo 版本对比快照。');
      }

      // 按最新优先匹配当前项目已登记的快照（按 id 或 beforeCommitSha）
      const targetSnap = [...cur.snapshots]
        .reverse()
        .find((s) => s.id === key || s.beforeCommitSha === key);
      if (!targetSnap) {
        throw new DemoRevertForbiddenError(
          '拒绝回滚：目标快照或 beforeCommitSha 不属于当前项目的已登记快照列表。',
        );
      }

      const resolvedBefore = await G.resolveCommit(
        this.projectRoot,
        targetSnap.beforeCommitSha,
      );
      if (!resolvedBefore || resolvedBefore !== targetSnap.beforeCommitSha) {
        throw new DemoRevertForbiddenError(
          '拒绝回滚：目标 beforeCommitSha 在当前项目 Git 仓库中不存在。',
        );
      }

      const belongsToCurrentBranch = await G.isAncestor(
        this.projectRoot,
        resolvedBefore,
        'HEAD',
      );
      if (!belongsToCurrentBranch) {
        throw new DemoRevertForbiddenError(
          '拒绝回滚：目标提交不属于当前项目分支历史，禁止越权检出非祖先提交。',
        );
      }

      const drivers = await G.detectExternalDrivers(this.projectRoot);
      if (!drivers.supported) {
        throw new Error(`${G.EXTERNAL_DRIVER_MESSAGE}（${drivers.drivers.join('；')}）`);
      }

      if (!(await G.isClean(this.projectRoot))) {
        throw new Error('主项目中存在未保存的改动，为防止丢失数据，请先处理后再执行快照回滚。');
      }

      const preRevertBranch = await G.currentBranch(this.projectRoot);
      const preRevertHead = await G.headSha(this.projectRoot);
      const newHeadCommitSha = await withProjectWriteLock(this.projectRoot, async () => {
        if (!(await G.isClean(this.projectRoot))) {
          throw new Error('主项目中存在未保存的改动，为防止丢失数据，请先处理后再执行快照回滚。');
        }
        return G.restoreTo(
          this.projectRoot,
          resolvedBefore,
          `studio(novice-demo): 无损恢复至快照版本 ${resolvedBefore.slice(0, 7)}`,
          { branch: preRevertBranch, headSha: preRevertHead },
        );
      });

      const iso = now.toISOString();
      const detectedStage = await detectStageFromIndexHtml(this.projectRoot);
      const nextStage = detectedStage ?? cur.currentStage;
      const nextSnapshots = cur.snapshots.map((s) => ({ ...s }));
      if (newHeadCommitSha !== preRevertHead) {
        const changedFiles = await G.changedFilesBetween(
          this.projectRoot,
          preRevertHead,
          newHeadCommitSha,
        );
        if (changedFiles.length > 0 && nextStage) {
          nextSnapshots.push(
            createDemoDiffSnapshot({
              demoStage: nextStage,
              beforeCommitSha: preRevertHead,
              afterCommitSha: newHeadCommitSha,
              changedFiles,
              summary: `一键恢复至快照 ${resolvedBefore.slice(0, 7)}`,
              annotationIds: [],
              createdAt: iso,
            }),
          );
        }
      }

      const nextAcceptance = buildDualTrackAcceptance(
        createInitialMachineTrack(),
        cur.acceptance.userTrack,
      );

      const nextRecord: NoviceDemoRecord = {
        ...cur,
        currentStage: nextStage,
        currentCommitSha: newHeadCommitSha,
        snapshots: nextSnapshots,
        acceptance: nextAcceptance,
        updatedAt: iso,
      };

      const saved = await this.commitRecordLocked(
        store,
        reconciled.revision,
        nextRecord,
        'novice_demo_revert_snapshot',
      );
      await store.appendEvent('novice_demo_reverted', {
        recordId: this.recordId,
        targetSnapshotId: targetSnap.id,
        revertedToBeforeSha: resolvedBefore,
        previousHeadSha: preRevertHead,
        newHeadCommitSha,
      });

      return {
        state: await this.toStateView(saved),
        targetSnapshotId: targetSnap.id,
        revertedToBeforeSha: resolvedBefore,
        newHeadCommitSha,
      };
    });
  }
}
