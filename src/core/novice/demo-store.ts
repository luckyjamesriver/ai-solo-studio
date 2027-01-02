import { SerialGate } from '../proc/serial-gate.js';
import { TaskStore } from '../task/store.js';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { TaskView } from '../app/task-view.js';
import {
  runProjectChecks,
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
  AnnotationActionSchema,
  applyUserTrackPatch,
  buildDualTrackAcceptance,
  createDemoDiffSnapshot,
  createDemoEntityId,
  createInitialDualTrackAcceptance,
  createInitialMachineTrack,
  createInitialNoviceDemoRecord,
  createInitialUserTrack,
  DEMO_ENTITY_ID_RE,
  DemoStageSchema,
  evaluateMachineTrackAcceptance,
  formatVisualAnnotationTaskRequest,
  getDemoStageHonesty,
  HEX40_SHA_RE,
  listAllDemoStageHonesty,
  MAX_VISUAL_ANNOTATIONS,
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
import type { RequirementFreezeSnapshot } from './requirements-store.js';
import type { ManualEditConflict, SiteContentRecord } from './content-schema.js';
import { MAX_SITE_TEXT_FILE_BYTES } from '../persistence/project-assets.js';
import {
  DemoSpecNotFrozenError,
  hasVerifiedFrozenSpec,
  scaffoldNoviceSite,
  managedPackageDigest,
  verifyAuthenticScaffoldScripts,
} from './site-scaffold.js';

export type { RequirementFreezeSnapshot };

export const NOVICE_DEMO_COLLECTION: CollectionDef<NoviceDemoRecord> = {
  name: 'novice-demo',
  schemaVersion: 1,
  schema: NoviceDemoRecordSchema,
};

export const DEFAULT_NOVICE_DEMO_RECORD_ID = 'site-demo';
const DEMO_STORE_RUN_ID = 'novice-demo';
const MAX_DEMO_SNAPSHOTS = 500;

function boundSnapshots(snapshots: readonly DemoDiffSnapshot[]): DemoDiffSnapshot[] {
  return snapshots.length > MAX_DEMO_SNAPSHOTS
    ? snapshots.slice(-MAX_DEMO_SNAPSHOTS)
    : [...snapshots];
}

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
  specSyncRequired?: boolean;
  contentSyncRequired?: boolean;
  appliedContentVersion?: number | null;
  recoverableAnnotationIds?: string[];
  linkedAnnotationIds?: string[];
  unknownTaskAnnotationIds?: string[];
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

export interface SubmitDemoAnnotationResult<T = TaskView> {
  state: NoviceDemoStateView;
  annotation: VisualAnnotation;
  task: T;
}

export interface RevertDemoSnapshotResult {
  state: NoviceDemoStateView;
  targetSnapshotId: string;
  revertedToBeforeSha: string;
  newHeadCommitSha: string;
}

export interface DemoStoreOptions {
  projectRoot: string;
  /**
   * 复用调用方（如 TaskController.openRecordStore）已打开的同一个 RecordStore，
   * 写入 `.studio/records/novice-demo/`，严禁新开第二个 RecordStore 造成租约冲突。
   */
  getRecordStore: () => Promise<RecordStore>;
  /** 100% 复用现有 TaskController.createTask 在独立 worktree 创建施工任务 */
  createTask: (request: string, taskId: string) => Promise<TaskView>;
  /** 只有明确读到 null 才是缺失。读取异常不得当作任务不存在。 */
  getTask?: (id: string) => Promise<Task | null>;
  /** 复用 TaskController / TaskRunner 的受限沙箱命令运行器，绝不宿主直跑脚本 */
  getSandboxRunner: () => Promise<SandboxCommandRunner | undefined>;
  /** 检查项目是否存在施工中任务或 manualReview 异常锁定 */
  checkProjectBlockingReason?: () => Promise<string | null>;
  /** 读取六步需求向导当前冻结状态与最新批准版本号（如 v1.0 / v1.1） */
  resolveRequirementFreezeState?: () => Promise<RequirementFreezeSnapshot>;
  /** 只读查询结构化经营内容版本（用于 V3 双版式生成及内容/照片修改后自动使旧验收失效） */
  peekSiteContent?: () => Promise<SiteContentRecord | null>;
  /** 写回重生成时检测到的三方手工编辑冲突清单（APP-34） */
  saveManualConflicts?: (conflicts: ManualEditConflict[]) => Promise<void>;
  previewRegistry?: DemoPreviewRegistry;
  recordId?: string;
}

async function detectStageFromIndexHtml(projectRoot: string): Promise<DemoStage | null> {
  try {
    const realRoot = await fsp.realpath(projectRoot);
    const indexAbs = path.join(realRoot, 'index.html');
    const st = await fsp.lstat(indexAbs);
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_SITE_TEXT_FILE_BYTES) return null;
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
  private readonly createTaskFn: (request: string, taskId: string) => Promise<TaskView>;
  private readonly getTask: DemoStoreOptions['getTask'];
  private readonly getSandboxRunner: () => Promise<SandboxCommandRunner | undefined>;
  private readonly checkProjectBlockingReason: (() => Promise<string | null>) | undefined;
  private readonly resolveRequirementFreezeState:
    | (() => Promise<RequirementFreezeSnapshot>)
    | undefined;
  private readonly peekSiteContent: (() => Promise<SiteContentRecord | null>) | undefined;
  private readonly saveManualConflicts:
    | ((conflicts: ManualEditConflict[]) => Promise<void>)
    | undefined;
  private readonly previewRegistry: DemoPreviewRegistry;
  private readonly recordId: string;
  private readonly gate = new SerialGate();
  private disposed = false;

  hasActiveOperations(): boolean {
    return this.gate.hasActive();
  }

  constructor(opts: DemoStoreOptions) {
    this.projectRoot = opts.projectRoot;
    this.getRecordStore = opts.getRecordStore;
    this.createTaskFn = opts.createTask;
    this.getTask = opts.getTask;
    this.getSandboxRunner = opts.getSandboxRunner;
    this.checkProjectBlockingReason = opts.checkProjectBlockingReason;
    this.resolveRequirementFreezeState = opts.resolveRequirementFreezeState;
    this.peekSiteContent = opts.peekSiteContent;
    this.saveManualConflicts = opts.saveManualConflicts;
    this.previewRegistry = opts.previewRegistry ?? globalDemoPreviewRegistry;
    this.recordId = opts.recordId ?? DEFAULT_NOVICE_DEMO_RECORD_ID;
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

  private async annotationTasks(rec: NoviceDemoRecord) {
    const tasks = new Map<string, Task | null>();
    if (!this.getTask) return tasks;
    for (const { linkedTaskId: id } of rec.annotations) {
      if (!id || tasks.has(id)) continue;
      try {
        tasks.set(id, await this.getTask(id));
      } catch {
        // 保持未知，展示批注但不允许重派或忽略。
      }
    }
    return tasks;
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
    snapshot?: Map<string, Task | null>,
  ): Promise<Stored<NoviceDemoRecord>> {
    const cur = stored.value;
    if (!cur.initialized || !cur.currentStage) {
      return stored;
    }

    let mutated = false;
    const nextAnnotations = cur.annotations.map((a) => ({ ...a }));
    const nextSnapshots = cur.snapshots.map((s) => ({ ...s }));
    let nextCurrentSha = cur.currentCommitSha;
    let nextAcceptance = cur.acceptance;

    const taskById = snapshot ?? await this.annotationTasks(cur);
    for (const ann of nextAnnotations) {
      if (!ann.linkedTaskId) continue;
      const matched = taskById.get(ann.linkedTaskId);
      if (!matched) continue;

      const mergeSha = matched.saveRecord?.mergeCommit;
      if (matched.state === 'saved' && mergeSha && HEX40_SHA_RE.test(mergeSha)) {
        if (ann.resolvedCommitSha !== mergeSha || ann.status !== 'resolved') {
          ann.resolvedCommitSha = mergeSha;
          ann.status = 'resolved';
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
      } else if (
        matched.state === 'discarded' ||
        matched.state === 'discard_cleanup_pending'
      ) {
        // 关联任务已放弃：批注标记为已放弃，不再永久阻断发布确认
        if (ann.status !== 'discarded' || ann.resolvedCommitSha !== null) {
          ann.status = 'discarded';
          ann.resolvedCommitSha = null;
          mutated = true;
        }
      } else if (matched.state === 'undone') {
        // 已保存的关联任务被撤销：重新打开批注为 pending，避免冒充已解决
        if (ann.resolvedCommitSha !== null || ann.status !== 'pending') {
          ann.resolvedCommitSha = null;
          ann.status = 'pending';
          mutated = true;
          nextAcceptance = buildDualTrackAcceptance(
            nextAcceptance.machineTrack,
            applyUserTrackPatch(
              nextAcceptance.userTrack,
              { confirmations: { annotationsResolved: false } },
              {
                contactFormEnabled: cur.contactFormEnabled,
                hasPendingAnnotations: true,
                currentCommitSha: nextCurrentSha,
                currentStage: cur.currentStage,
                now,
              },
            ),
          );
        }
      }
    }

    const [liveHead, workspaceClean] = await Promise.all([
      G.headSha(this.projectRoot).catch(() => null),
      G.isClean(this.projectRoot).catch(() => false),
    ]);
    if (liveHead && HEX40_SHA_RE.test(liveHead)) {
      if (nextCurrentSha !== liveHead) {
        nextCurrentSha = liveHead;
        mutated = true;
      }
      const machineDrifted =
        nextAcceptance.machineTrack.checkedCommitSha !== null &&
        nextAcceptance.machineTrack.checkedCommitSha !== liveHead;
      const userHasConfirm =
        nextAcceptance.userTrack.status !== 'pending' ||
        Object.values(nextAcceptance.userTrack.confirmations).some(Boolean);
      const userDrifted =
        (nextAcceptance.userTrack.confirmedCommitSha !== null &&
          nextAcceptance.userTrack.confirmedCommitSha !== liveHead) ||
        (userHasConfirm && nextAcceptance.userTrack.confirmedCommitSha === null);
      const userStageDrifted =
        nextAcceptance.userTrack.confirmedStage !== null &&
        nextAcceptance.userTrack.confirmedStage !== cur.currentStage;
      const shouldResetMachine =
        (machineDrifted || !workspaceClean) && nextAcceptance.machineTrack.status !== 'not_run';
      const shouldResetUser =
        (machineDrifted || userDrifted || userStageDrifted || !workspaceClean) && userHasConfirm;

      if (shouldResetMachine || shouldResetUser) {
        nextAcceptance = buildDualTrackAcceptance(
          shouldResetMachine ? createInitialMachineTrack() : nextAcceptance.machineTrack,
          shouldResetUser
            ? createInitialUserTrack(cur.contactFormEnabled)
            : nextAcceptance.userTrack,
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
      snapshots: boundSnapshots(nextSnapshots),
      acceptance: nextAcceptance,
      updatedAt: now.toISOString(),
    };
    return this.commitRecordLocked(store, stored.revision, updated, 'novice_demo_reconcile');
  }

  private annotationLinks(rec: NoviceDemoRecord, tasks: Map<string, Task | null>) {
    const linkedAnnotationIds: string[] = [];
    const unknownTaskAnnotationIds: string[] = [];
    const recoverableAnnotationIds: string[] = [];
    for (const a of rec.annotations) {
      const task = a.linkedTaskId ? tasks.get(a.linkedTaskId) : null;
      if (task) linkedAnnotationIds.push(a.id);
      if (task === undefined) unknownTaskAnnotationIds.push(a.id);
      if (!a.resolvedCommitSha && a.status !== 'discarded' && (task === null || task?.state === 'undone')) {
        recoverableAnnotationIds.push(a.id);
      }
    }
    return { linkedAnnotationIds, unknownTaskAnnotationIds, recoverableAnnotationIds };
  }

  private needsSync(rec: NoviceDemoRecord, snap: RequirementFreezeSnapshot): boolean {
    return rec.initialized && !!snap.approvedVersion && (
      rec.specVersion !== snap.approvedVersion ||
      (!!snap.expectedSpecJsonSha256 && rec.appliedJsonSha256 !== snap.expectedSpecJsonSha256) ||
      (!!snap.expectedSpecMdSha256 && rec.appliedMdSha256 !== snap.expectedSpecMdSha256)
    );
  }

  private needsContentSync(rec: NoviceDemoRecord, siteContent: SiteContentRecord | null | undefined): boolean {
    if (!rec.initialized || !siteContent || !siteContent.enabled) return false;
    return (rec.appliedContentVersion ?? null) !== siteContent.contentVersion;
  }

  private async toStateView(stored: Stored<NoviceDemoRecord>, snapshot?: Map<string, Task | null>): Promise<NoviceDemoStateView> {
    const rec = stored.value;
    const [freezeSnap, latestContent] = await Promise.all([
      this.queryFreezeSnapshot(),
      this.peekSiteContent ? this.peekSiteContent().catch(() => null) : Promise.resolve(null),
    ]);
    const specFrozen = freezeSnap.reopenedDraft
      ? false
      : await hasVerifiedFrozenSpec(
          this.projectRoot,
          freezeSnap.approvedVersion ?? rec.specVersion,
          {
            expectedSpecJsonSha256: freezeSnap.expectedSpecJsonSha256 ?? null,
            expectedSpecMdSha256: freezeSnap.expectedSpecMdSha256 ?? null,
            expectedTemplateId: freezeSnap.expectedTemplateId ?? null,
          },
        );
    const honestyMeta = rec.currentStage ? getDemoStageHonesty(rec.currentStage) : null;
    const previewInfo = this.previewRegistry.getInfo(this.projectRoot);
    const contentSyncRequired = this.needsContentSync(rec, latestContent);
    const rawAcceptance = buildDualTrackAcceptance(
      rec.acceptance.machineTrack,
      rec.acceptance.userTrack,
    );
    const enforcedAcceptance = contentSyncRequired
      ? { ...rawAcceptance, publishUnlocked: false }
      : rawAcceptance;

    return {
      initialized: rec.initialized,
      specFrozen,
      specSyncRequired: this.needsSync(rec, freezeSnap),
      contentSyncRequired,
      appliedContentVersion: rec.appliedContentVersion ?? null,
      ...this.annotationLinks(rec, snapshot ?? await this.annotationTasks(rec)),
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
    return annotations.some(
      (a) => a.linkedTaskId !== null && a.resolvedCommitSha === null && a.status !== 'discarded',
    );
  }

  async getState(now: Date = new Date()): Promise<NoviceDemoStateView> {
    return this.gate.run(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const snapshot = await this.annotationTasks(stored.value);
      const reconciled = await this.reconcileLocked(store, stored, now, snapshot);
      return this.toStateView(reconciled, snapshot);
    });
  }

  async bootstrap(rawInput?: unknown, now: Date = new Date()): Promise<NoviceDemoStateView> {
    const parsedInput = validateDemoBootstrapInput(rawInput);
    return this.gate.runTracked(() =>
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
        const specChanged = this.needsSync(current, freezeSnap);
        const latestContent = this.peekSiteContent ? await this.peekSiteContent() : null;

        const scaffolded = await scaffoldNoviceSite({
          projectRoot: this.projectRoot,
          stage: targetStage,
          preferredSpecVersion: targetSpecVersion,
          expectedSpecDigest: {
            expectedSpecJsonSha256: freezeSnap.expectedSpecJsonSha256 ?? null,
            expectedSpecMdSha256: freezeSnap.expectedSpecMdSha256 ?? null,
            expectedTemplateId: freezeSnap.expectedTemplateId ?? null,
          },
          preserveCustomizations: current.initialized,
          previousSpec: current.specVersion && current.currentStage
            ? { version: current.specVersion, stage: current.currentStage, digest: current.appliedJsonSha256 }
            : undefined,
          allowExistingManagedFiles: current.initialized,
          confirmedConflictSignature: parsedInput.confirmedConflictSignature,
          ...(parsedInput.confirmOverwriteExisting !== undefined
            ? { confirmOverwriteExisting: parsedInput.confirmOverwriteExisting }
            : {}),
          siteContent: latestContent,
          previousRenderedIndexHtml: current.lastRenderedIndexHtml ?? null,
          previousGeneratedFileDigests: current.generatedFileDigests ?? null,
        });

        if (scaffolded.detectedManualConflicts && this.saveManualConflicts) {
          await this.saveManualConflicts(scaffolded.detectedManualConflicts);
        }

        const approvedDigest = await managedPackageDigest(this.projectRoot);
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

        const stageOrCommitChanged =
          specChanged || scaffolded.committed || targetStage !== current.currentStage || !current.initialized;
        const nextUserTrack = stageOrCommitChanged
          ? createInitialUserTrack(scaffolded.contactFormEnabled)
          : applyUserTrackPatch(current.acceptance.userTrack, undefined, {
              contactFormEnabled: scaffolded.contactFormEnabled,
              hasPendingAnnotations: this.hasPendingAnnotations(current.annotations),
              currentCommitSha: scaffolded.afterCommitSha,
              currentStage: targetStage,
              now,
            });
        const nextMachineTrack = stageOrCommitChanged
          ? createInitialMachineTrack()
          : current.acceptance.machineTrack;
        const nextAcceptance = buildDualTrackAcceptance(nextMachineTrack, nextUserTrack);

        const nextRecord: NoviceDemoRecord = {
          ...current,
          initialized: true,
          currentStage: targetStage,
          specVersion: scaffolded.specVersion,
          appliedJsonSha256: freezeSnap.expectedSpecJsonSha256 ?? null,
          appliedMdSha256: freezeSnap.expectedSpecMdSha256 ?? null,
          appliedContentVersion: scaffolded.appliedContentVersion ?? null,
          lastRenderedIndexHtml: scaffolded.renderedIndexHtml ?? null,
          ...(scaffolded.generatedFileDigests
            ? { generatedFileDigests: scaffolded.generatedFileDigests }
            : current.generatedFileDigests
              ? { generatedFileDigests: current.generatedFileDigests }
              : {}),
          templateId: scaffolded.template.id,
          siteName: scaffolded.siteName,
          contactFormEnabled: scaffolded.contactFormEnabled,
          contactFormDelivery: scaffolded.contactFormDelivery,
          authorizedScriptsDigest: approvedDigest,
          scaffoldScriptsDigest: scaffolded.scaffoldScriptsDigest,
          baselineCommitSha: current.baselineCommitSha ?? scaffolded.afterCommitSha,
          currentCommitSha: scaffolded.afterCommitSha,
          snapshots: boundSnapshots(nextSnapshots),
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
    );
  }

  async startPreview(now: Date = new Date()): Promise<DemoPreviewView> {
    return this.gate.run(async () => {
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
    return this.gate.run(async () => {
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
    await this.gate.run(async () => {
      await this.previewRegistry.stopForProject(this.projectRoot).catch(() => undefined);
    });
  }

  async submitAnnotation(
    rawInput: unknown,
    now: Date = new Date(),
  ): Promise<SubmitDemoAnnotationResult<TaskView | null>> {
    return this.gate.runTracked(() =>
      withProjectWriteLock(this.projectRoot, async () => {
        const { store, stored } = await this.loadOrCreateLocked(now);
        const snapshot = await this.annotationTasks(stored.value);
        const reconciled = await this.reconcileLocked(store, stored, now, snapshot);
        const cur = reconciled.value;
        if (!cur.initialized || !cur.currentStage) {
          throw new Error('请先初始化站点 Demo 后，再提交视觉点选批注。');
        }

        const action = AnnotationActionSchema.safeParse(rawInput);
        const request = action.success ? action.data : null;
        const dismiss = request && 'dismissAnnotationId' in request;
        const id = request && ('dismissAnnotationId' in request ? request.dismissAnnotationId : request.replaceAnnotationId);
        const existing = cur.annotations.find(a => a.id === id);
        if (request && (!existing || !this.annotationLinks(cur, snapshot).recoverableAnnotationIds.includes(existing.id))) {
          throw new Error('该批注已处理或仍有关联任务，请刷新后查看。');
        }
        if (!existing && cur.annotations.length >= MAX_VISUAL_ANNOTATIONS) {
          throw new Error('当前项目的视觉批注记录已达到上限，已拒绝新增，未创建孤儿任务。');
        }

        // 先保存关联，再按预留编号建任务。若第二步中断，缺少任务的批注仍可重派或忽略。
        const iso = now.toISOString();
        const reservedId = dismiss ? null : TaskStore.newId();
        const annotation: VisualAnnotation = {
          ...(existing ?? validateVisualAnnotationInput(rawInput, cur.currentStage)),
          id: existing?.id ?? createDemoEntityId('ann'),
          demoStage: cur.currentStage,
          createdAt: existing?.createdAt ?? iso,
          linkedTaskId: reservedId,
          resolvedCommitSha: null,
          status: dismiss ? 'discarded' : 'pending',
        };
        const nextAnnotations = existing
          ? cur.annotations.map(a => a.id === existing.id ? annotation : a)
          : [...cur.annotations, annotation];
        const nextUserTrack = applyUserTrackPatch(
          cur.acceptance.userTrack,
          { confirmations: { annotationsResolved: false } },
          {
            contactFormEnabled: cur.contactFormEnabled,
            hasPendingAnnotations: this.hasPendingAnnotations(nextAnnotations),
            currentCommitSha: cur.currentCommitSha,
            currentStage: cur.currentStage,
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

        // 在持久化前完成所有可能失败的视图查询，成功建任务后只补回已知的关联。
        const state = await this.toStateView({ ...reconciled, value: nextRecord }, snapshot);
        const saved = await this.commitRecordLocked(
          store,
          reconciled.revision,
          nextRecord,
          'novice_demo_submit_annotation',
        );
        const createdTask = reservedId
          ? await this.createTaskFn(formatVisualAnnotationTaskRequest(annotation, { siteName: cur.siteName }), reservedId)
          : null;
        await store.appendEvent(dismiss ? 'novice_demo_annotation_dismissed' : 'novice_demo_annotation_submitted', {
          recordId: this.recordId,
          annotationId: annotation.id,
          linkedTaskId: reservedId,
          demoStage: annotation.demoStage,
          pagePath: annotation.pagePath,
          selector: annotation.selector,
        });

        return {
          state: {
            ...state, revision: saved.revision,
            unknownTaskAnnotationIds: state.unknownTaskAnnotationIds?.filter(id => id !== annotation.id),
            linkedAnnotationIds: createdTask ? [...(state.linkedAnnotationIds ?? []), annotation.id] : state.linkedAnnotationIds,
          },
          annotation: { ...annotation, boundingBox: { ...annotation.boundingBox } },
          task: createdTask,
        };
      }),
    );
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
    return this.gate.runTracked(async () => {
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
        snapshots: boundSnapshots([...cur.snapshots, snap]),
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
    const mode = userPatch?.mode ?? 'full';
    const hasUserInput = mode === 'user_only' || userPatch?.confirmations !== undefined || userPatch?.rejectedReason !== undefined;
    return this.gate.runTracked(() =>
      withProjectWriteLock(this.projectRoot, async () => {
        const { store, stored } = await this.loadOrCreateLocked(now);
        const reconciled = await this.reconcileLocked(store, stored, now);
        const cur = reconciled.value;
        if (!cur.initialized || !cur.currentStage) {
          throw new Error('请先初始化站点 Demo 后，再运行双轨阶段验收。');
        }

        if (this.needsSync(cur, await this.queryFreezeSnapshot())) {
          throw new Error('请先按最新冻结规格同步更新 Demo，再重新验收。');
        }
        const latestContent = this.peekSiteContent ? await this.peekSiteContent() : null;
        if (this.needsContentSync(cur, latestContent)) {
          throw new Error('经营内容或图片素材已发生变更，旧验收不再有效；请先刷新站点预览生成最新版本后再重新验收。');
        }
        const pendingHotspotReviews =
          latestContent?.enabled
            ? latestContent.assets.reduce(
                (sum, a) => sum + a.hotspots.filter((h) => h.needsReviewAfterReplace).length,
                0,
              )
            : 0;
        if (pendingHotspotReviews > 0) {
          throw new Error(
            `存在 ${pendingHotspotReviews} 个图片替换后尚未复核确认的部位定位点，请先在图片定位编辑器中复核位置并确认后再验收。`,
          );
        }
        const [headSha, workspaceClean] = await Promise.all([
          G.headSha(this.projectRoot),
          G.isClean(this.projectRoot),
        ]);
        const effectiveCommitSha = workspaceClean ? headSha : null;
        const hasPending = this.hasPendingAnnotations(cur.annotations);

        if (hasUserInput && !workspaceClean) {
          throw new Error('站点目录存在未保存改动，请先保存或清理改动后再完成人工体验确认。');
        }
        if (hasUserInput && (userPatch?.expectedCommitSha !== headSha || userPatch?.expectedStage !== cur.currentStage)) {
          throw new Error('请刷新并核对当前版本和阶段后，再提交人工体验确认。');
        }

        let machineTrack = cur.acceptance.machineTrack;
        if (mode === 'user_only') {
          // 仅更新人工体验确认：不重复执行整套机器构建/测试检查，按同一干净提交版本核验已有机器检查结果是否仍有效
          const machineStillValid =
            workspaceClean &&
            cur.acceptance.machineTrack.checkedCommitSha === headSha &&
            cur.acceptance.machineTrack.status !== 'not_run';
          if (!machineStillValid) {
            machineTrack = createInitialMachineTrack();
          }
        } else {
          const [sandboxRunner, authenticScaffoldTestScript, testedTree] = await Promise.all([
            this.getSandboxRunner(),
            verifyAuthenticScaffoldScripts(this.projectRoot, cur.currentStage, cur.templateId, cur.contactFormEnabled),
            G.treeOf(this.projectRoot, headSha).catch(() => ''),
          ]);

          // 严格传入 bootstrap 固化的 authorizedScriptsDigest，绝不在运行前一刻现场自签，防止未经授权的篡改脚本绕过门禁
          const checksOutcome = await runProjectChecks(this.projectRoot, sandboxRunner, {
            ...(cur.authorizedScriptsDigest && cur.authorizedScriptsDigest === await managedPackageDigest(this.projectRoot).catch(() => null)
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

          machineTrack = evaluateMachineTrackAcceptance({
            demoStage: cur.currentStage,
            checksOutcome,
            staticInspection,
            checkedCommitSha: effectiveCommitSha,
            workspaceClean,
            authenticScaffoldTestScript,
            now,
          });
        }

        if (hasUserInput && mode !== 'user_only' &&
            (await G.headSha(this.projectRoot) !== headSha || !(await G.isClean(this.projectRoot)))) {
          throw new Error('检查期间版本或工作区已变化，请刷新后重新确认。');
        }
        const baseUserTrack =
          !workspaceClean || cur.acceptance.userTrack.confirmedCommitSha !== effectiveCommitSha
            ? createInitialUserTrack(cur.contactFormEnabled)
            : cur.acceptance.userTrack;

        const effectiveUserPatch = mode === 'machine_only' ? undefined : userPatch;
        const userTrack = applyUserTrackPatch(baseUserTrack, effectiveUserPatch, {
          contactFormEnabled: cur.contactFormEnabled,
          hasPendingAnnotations: hasPending,
          currentCommitSha: effectiveCommitSha,
          currentStage: cur.currentStage,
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
          mode === 'user_only' ? 'novice_demo_user_acceptance' : 'novice_demo_run_acceptance',
        );
        await store.appendEvent('novice_demo_acceptance_ran', {
          recordId: this.recordId,
          mode,
          checkedCommitSha: effectiveCommitSha,
          workspaceClean,
          machineStatus: machineTrack.status,
          userStatus: userTrack.status,
          publishUnlocked: acceptance.publishUnlocked,
        });
        return this.toStateView(saved);
      }),
    );
  }

  async revertSnapshot(
    rawSnapshotIdOrSha: unknown,
    now: Date = new Date(),
  ): Promise<RevertDemoSnapshotResult> {
    if (typeof rawSnapshotIdOrSha !== 'string' || !rawSnapshotIdOrSha.trim()) {
      throw new DemoRevertForbiddenError('请指定要恢复的快照编号或基线 Commit SHA。');
    }
    // 既有 IPC 仅接受一个字符串，版本化编号为 snapshotId@确认时的完整提交号。
    const [key, expectedCurrentHeadSha, extra] = rawSnapshotIdOrSha.trim().split('@');
    if (!key || (!DEMO_ENTITY_ID_RE.test(key) && !HEX40_SHA_RE.test(key)) ||
        extra !== undefined || (expectedCurrentHeadSha !== undefined && !HEX40_SHA_RE.test(expectedCurrentHeadSha))) {
      throw new DemoRevertForbiddenError('无效的快照标识格式。');
    }

    return this.gate.runTracked(async () => {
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
        const actualHead = await G.headSha(this.projectRoot);
        if (actualHead !== (expectedCurrentHeadSha ?? preRevertHead)) {
          throw new DemoRevertForbiddenError('等待期间项目已有新保存成果，请刷新核对后再确认回退。');
        }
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
      const indexExists = await fsp
        .lstat(path.join(this.projectRoot, 'index.html'))
        .then((st) => st.isFile() && !st.isSymbolicLink(), () => false);
      const revertedBeforeInit = !indexExists && detectedStage === null;

      const nextStage: DemoStage | null = revertedBeforeInit
        ? null
        : detectedStage ?? cur.currentStage;
      const nextSnapshots = cur.snapshots.map((s) => ({ ...s }));
      if (newHeadCommitSha !== preRevertHead) {
        const changedFiles = await G.changedFilesBetween(
          this.projectRoot,
          preRevertHead,
          newHeadCommitSha,
        );
        if (changedFiles.length > 0 && cur.currentStage) {
          nextSnapshots.push(
            createDemoDiffSnapshot({
              demoStage: nextStage ?? cur.currentStage,
              beforeCommitSha: preRevertHead,
              afterCommitSha: newHeadCommitSha,
              changedFiles,
              summary: revertedBeforeInit
                ? `一键恢复至初始化前基线 ${resolvedBefore.slice(0, 7)}`
                : `一键恢复至快照 ${resolvedBefore.slice(0, 7)}`,
              annotationIds: [],
              createdAt: iso,
            }),
          );
        }
      }

      // 回滚后无论是否回到建站前，均同时重置机器轨道与人工确认，杜绝沿用旧版本人工验收通过状态；
      // 保留 bootstrap 固化的 authorizedScriptsDigest（不盲目重签 package.json，防止篡改脚本借回滚绕过授权）。
      const nextAcceptance = revertedBeforeInit
        ? createInitialDualTrackAcceptance(false)
        : buildDualTrackAcceptance(
            createInitialMachineTrack(),
            createInitialUserTrack(cur.contactFormEnabled),
          );
      const preservedDigest = revertedBeforeInit ? null : cur.authorizedScriptsDigest;

      const nextRecord: NoviceDemoRecord = {
        ...cur,
        initialized: !revertedBeforeInit,
        currentStage: nextStage,
        baselineCommitSha: revertedBeforeInit ? null : cur.baselineCommitSha,
        authorizedScriptsDigest: preservedDigest,
        scaffoldScriptsDigest: revertedBeforeInit ? null : cur.scaffoldScriptsDigest,
        currentCommitSha: newHeadCommitSha,
        snapshots: boundSnapshots(nextSnapshots),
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
