import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  RecordStore,
  StateConflictError,
  type CollectionDef,
  type Stored,
} from '../persistence/index.js';
import { createOwnedDir, readOwnedFile, verifyOwnedDir, type OwnedDir } from '../persistence/owned-dir.js';
import { writeWorktreeTextFile, type FileIdentity } from '../persistence/worktree-fs.js';
import { isInsideRoot } from '../executor/path-guard.js';
import {
  applyRequirementDraftPatch,
  buildBusinessPlanCard,
  createDefaultRequirementDraft,
  MAX_OWNED_FREEZE_HASHES,
  renderFrozenSpec,
  RequirementDraftSchema,
  validateRequirementDraftPatch,
  type BusinessPlanCard,
  type RequirementDraft,
} from './requirements-schema.js';
import { findNoviceTemplate, type NoviceTemplate } from './template-catalog.js';

export const REQUIREMENTS_COLLECTION: CollectionDef<RequirementDraft> = {
  name: 'requirements',
  schemaVersion: 1,
  schema: RequirementDraftSchema,
};

export const DEFAULT_REQUIREMENT_RECORD_ID = 'site-requirements';
const REQUIREMENTS_RUN_ID = 'novice-requirements';
const MAX_FROZEN_SPEC_BYTES = 2 * 1024 * 1024;

export class RequirementFreezeBlockedError extends Error {
  constructor(readonly blockingIssues: readonly string[]) {
    super(
      `无法冻结需求方案，仍有 ${blockingIssues.length} 项阻断问题未解决：\n${blockingIssues.map((i) => `- ${i}`).join('\n')}`,
    );
    this.name = 'RequirementFreezeBlockedError';
  }
}

export class RequirementFrozenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RequirementFrozenError';
  }
}

export class RequirementPathEscapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RequirementPathEscapeError';
  }
}

export interface RequirementsStoreOptions {
  projectRoot: string;
  /**
   * 复用调用方（如 TaskController.openRecordStore）已打开的同一个 RecordStore，
   * 严禁单独再打开第二个 RecordStore 造成目录租约锁冲突。
   */
  getRecordStore: () => Promise<RecordStore>;
  recordId?: string;
}

export interface RequirementDraftView {
  draft: RequirementDraft;
  revision: number;
  businessPlanCard: BusinessPlanCard;
  selectedTemplate: NoviceTemplate | null;
}

export interface RequirementFreezeSnapshot {
  reopenedDraft: boolean;
  approvedVersion: string | null;
  expectedSpecJsonSha256?: string | null;
  expectedSpecMdSha256?: string | null;
  expectedTemplateId?: string | null;
}

export interface FreezeRequirementResult {
  ok: true;
  draft: RequirementDraft;
  revision: number;
  businessPlanCard: BusinessPlanCard;
  frozenVersion: string;
  frozenAt: string;
  specJsonRelativePath: string;
  specMdRelativePath: string;
  specJsonSha256: string;
  specMdSha256: string;
}

function isEnoent(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as NodeJS.ErrnoException).code === 'ENOENT';
}

function toView(stored: Stored<RequirementDraft>): RequirementDraftView {
  const selectedTemplate = findNoviceTemplate(stored.value.step4.templateId);
  return {
    draft: stored.value,
    revision: stored.revision,
    businessPlanCard: buildBusinessPlanCard(stored.value, selectedTemplate),
    selectedTemplate,
  };
}

function computeNextFrozenVersion(draft: RequirementDraft): string {
  const count = draft.step6.frozenHistory.length;
  return count === 0 ? 'v1.0' : `v1.${count}`;
}

async function inspectFrozenTarget(
  leafDir: string,
  fileName: string,
): Promise<{ target: string; identity: FileIdentity | null }> {
  if (fileName.includes('/') || fileName.includes('\\') || fileName === '.' || fileName === '..') {
    throw new RequirementPathEscapeError(`非法的冻结规格文件名：${fileName}`);
  }
  const target = path.join(leafDir, fileName);
  try {
    const st = await fsp.lstat(target);
    if (st.isSymbolicLink()) {
      throw new RequirementPathEscapeError(`拒绝写入：目标规格文件是符号链接（docs/requirements/${fileName}），禁止越出授权目录。`);
    }
    if (!st.isFile()) {
      throw new RequirementPathEscapeError(`拒绝写入：目标路径不是普通文件（docs/requirements/${fileName}）。`);
    }
    if (st.nlink !== 1) {
      throw new RequirementPathEscapeError(`拒绝写入：目标规格文件存在硬链接（docs/requirements/${fileName}）。`);
    }
    return { target, identity: { dev: st.dev, ino: st.ino } };
  } catch (err) {
    if (isEnoent(err)) return { target, identity: null };
    throw err;
  }
}

/**
 * 新手建站 6 步需求向导持久化与受控冻结落盘服务（N2A）：
 * - 草稿读写 100% 经项目 RecordStore（`.studio/records/requirements/`），与 TaskController 共享同一租约锁；
 * - 冻结落盘 `<projectRoot>/docs/requirements/spec.v1.0.{json,md}` 经由 `owned-dir` 与 `worktree-fs` 原子写入，
 *   做物理路径与符号链接防逃逸校验并二次读盘校验 SHA-256。
 */
export class RequirementsStore {
  private readonly projectRoot: string;
  private readonly getRecordStore: () => Promise<RecordStore>;
  private readonly recordId: string;
  private gate: Promise<void> = Promise.resolve();
  private active = 0;

  constructor(opts: RequirementsStoreOptions) {
    this.projectRoot = opts.projectRoot;
    this.getRecordStore = opts.getRecordStore;
    this.recordId = opts.recordId ?? DEFAULT_REQUIREMENT_RECORD_ID;
  }

  hasActiveOperations(): boolean {
    return this.active > 0;
  }

  private withGate<T>(fn: () => Promise<T>): Promise<T> {
    this.active++;
    const run = this.gate.then(fn, fn).finally(() => { this.active--; });
    this.gate = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async loadOrCreateLocked(now: Date): Promise<{ store: RecordStore; stored: Stored<RequirementDraft> }> {
    const store = await this.getRecordStore();
    const repo = store.repo(REQUIREMENTS_COLLECTION);
    const existing = await repo.get(this.recordId);
    if (existing) {
      return { store, stored: existing };
    }
    const initial = createDefaultRequirementDraft(now);
    const committed = await repo.commit(
      this.recordId,
      {
        runId: REQUIREMENTS_RUN_ID,
        attemptId: RecordStore.newAttemptId(),
        expectedRevision: 0,
        note: 'requirements_init',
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
      throw new StateConflictError(REQUIREMENTS_COLLECTION.name, this.recordId, committed.expected, committed.actual);
    }
    throw new Error('初始化需求草稿失败：记录运行身份已过期。');
  }

  async getOrCreateDraft(now: Date = new Date()): Promise<RequirementDraftView> {
    return this.withGate(async () => {
      const { stored } = await this.loadOrCreateLocked(now);
      return toView(stored);
    });
  }

  /**
   * 需求冻结状态的唯一权威只读快照（供 DemoStore 与 PublishStore 共用，消除重复读取与口径分歧）：
   * 同时返回最新批准版本号、双文件 SHA-256 指纹与已批准模板 ID，供下游逐字节核验磁盘规格完整性。
   */
  async getFreezeSnapshot(): Promise<RequirementFreezeSnapshot> {
    const store = await this.getRecordStore();
    const existing = await store.repo(REQUIREMENTS_COLLECTION).get(this.recordId);
    if (!existing) {
      return {
        reopenedDraft: false,
        approvedVersion: null,
        expectedSpecJsonSha256: null,
        expectedSpecMdSha256: null,
        expectedTemplateId: null,
      };
    }
    const s6 = existing.value.step6;
    if (s6.status !== 'approved') {
      return {
        reopenedDraft: Boolean(s6.pendingFreeze) || s6.frozenHistory.length > 0,
        approvedVersion: null,
        expectedSpecJsonSha256: null,
        expectedSpecMdSha256: null,
        expectedTemplateId: null,
      };
    }
    return {
      reopenedDraft: false,
      approvedVersion: s6.frozenVersion ?? 'v1.0',
      expectedSpecJsonSha256: s6.specJsonSha256,
      expectedSpecMdSha256: s6.specMdSha256,
      expectedTemplateId: existing.value.step4.templateId,
    };
  }

  async saveDraftPatch(rawPatch: unknown, now: Date = new Date()): Promise<RequirementDraftView> {
    const patch = validateRequirementDraftPatch(rawPatch);
    return this.withGate(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const wasApproved = stored.value.step6.status === 'approved';
      const prevVersion = stored.value.step6.frozenVersion;
      const nextDraft = applyRequirementDraftPatch(stored.value, patch, now);
      const repo = store.repo(REQUIREMENTS_COLLECTION);
      const outcome = await repo.commit(
        this.recordId,
        {
          runId: REQUIREMENTS_RUN_ID,
          attemptId: RecordStore.newAttemptId(),
          expectedRevision: stored.revision,
          note: wasApproved ? 'requirements_reopen' : 'requirements_patch',
        },
        nextDraft,
      );
      if (!outcome.ok) {
        if (outcome.reason === 'conflict') {
          throw new StateConflictError(REQUIREMENTS_COLLECTION.name, this.recordId, outcome.expected, outcome.actual);
        }
        throw new Error('保存需求草稿失败：记录运行身份已过期。');
      }
      if (wasApproved) {
        await store.appendEvent('requirements_reopened', {
          recordId: this.recordId,
          previousVersion: prevVersion,
          reopenedAt: now.toISOString(),
          ...(patch.revisionReason?.trim() ? { revisionReason: patch.revisionReason.trim() } : {}),
        });
      }
      return toView({
        id: this.recordId,
        value: outcome.value,
        revision: outcome.revision,
      });
    });
  }

  async freezeSpec(now: Date = new Date()): Promise<FreezeRequirementResult> {
    return this.withGate(async () => {
      const { store, stored } = await this.loadOrCreateLocked(now);
      const current = stored.value;

      if (current.step6.status === 'approved') {
        throw new RequirementFrozenError(
          `当前需求方案已冻结（${current.step6.frozenVersion ?? 'v1.0'}），不可重复覆盖已冻结规格文件；如需修订，请先显式开启修订模式后再冻结新版本。`,
        );
      }

      const template = findNoviceTemplate(current.step4.templateId);
      const planCard = buildBusinessPlanCard(current, template);
      if (!planCard.canFreeze || !template) {
        throw new RequirementFreezeBlockedError(planCard.blockingIssues);
      }

      const nextVersion = computeNextFrozenVersion(current);
      const recorded = current.step6.pendingFreeze;
      const pending = recorded?.version === nextVersion && !recorded.preExistingJson && !recorded.preExistingMd
        ? recorded : null;
      const prior = pending
        ? renderFrozenSpec(current, template, { version: nextVersion, frozenAt: pending.startedAt })
        : null;
      const resume = pending && prior && pending.specJsonSha256 === prior.specJsonSha256 &&
        pending.specMdSha256 === prior.specMdSha256 ? pending : null;
      const frozenAt = resume?.startedAt ?? now.toISOString();
      const rendered = resume && prior ? prior : renderFrozenSpec(current, template, { version: nextVersion, frozenAt });
      const jsonFileName = `spec.${nextVersion}.json`;
      const mdFileName = `spec.${nextVersion}.md`;
      const specJsonRelativePath = `docs/requirements/${jsonFileName}`;
      const specMdRelativePath = `docs/requirements/${mdFileName}`;

      // 物理路径与符号链接防逃逸校验：逐级校验 docs 与 docs/requirements，严禁越出 <projectRoot>/docs/requirements
      let realProjectRoot: string;
      try {
        realProjectRoot = await fsp.realpath(this.projectRoot);
      } catch (err) {
        throw new RequirementPathEscapeError(`无法解析项目物理根目录：${(err as Error).message}`);
      }
      const expectedLeafDir = path.join(realProjectRoot, 'docs', 'requirements');

      let owned: OwnedDir;
      try {
        owned = await createOwnedDir(realProjectRoot, path.join('docs', 'requirements'));
      } catch (err) {
        throw new RequirementPathEscapeError(
          `拒绝冻结落盘：docs/requirements 路径安全校验失败（${(err as Error).message}）`,
        );
      }
      const leafDir = owned.chain[owned.chain.length - 1]!.path;
      if (leafDir !== expectedLeafDir || !isInsideRoot(leafDir, realProjectRoot)) {
        throw new RequirementPathEscapeError('拒绝冻结落盘：目标目录真实路径偏离项目 docs/requirements 边界。');
      }

      const conflict = () => new RequirementFrozenError(
        `已有规格文件无法确认为本次冻结所写，已保留原件。请核对 docs/requirements/spec.${nextVersion} 及其配套文件。`,
      );
      if (current.step6.frozenHistory.some(h => h.version === nextVersion)) throw conflict();
      const writes: Array<
        | { mode: 'create'; target: string; text: string }
        | { mode: 'replace_owned'; target: string; text: string; name: string; expectedIdentity: FileIdentity; expectedHash: string }
      > = [];
      const readHash = async (name: string, identity: FileIdentity) => {
        const disk = await readOwnedFile(owned, name, { maxBytes: MAX_FROZEN_SPEC_BYTES });
        if (disk.stat.dev !== BigInt(identity.dev) || disk.stat.ino !== BigInt(identity.ino) || disk.stat.nlink !== 1n) {
          throw conflict();
        }
        return disk.sha256;
      };
      const planTarget = async (name: string, text: string, hash: string, previous?: string, history: string[] = []) => {
        const { target, identity } = await inspectFrozenTarget(leafDir, name);
        const known = new Set(previous ? [previous, ...history] : []);
        const keep = [hash];
        if (!identity) {
          writes.push({ mode: 'create', target, text });
        } else {
          if (!pending) throw conflict();
          const diskHash = await readHash(name, identity);
          if (!known.has(diskHash)) throw conflict();
          keep.push(diskHash);
          if (!resume || diskHash !== hash) {
            writes.push({ mode: 'replace_owned', target, text, name, expectedIdentity: identity, expectedHash: diskHash });
          }
        }
        // 替换前后都可能中断，裁剪历史时必须保留新目标和仍在磁盘上的旧内容。
        return [...new Set([...keep, ...known])].slice(0, MAX_OWNED_FREEZE_HASHES);
      };
      const ownedJsonSha256s = await planTarget(jsonFileName, rendered.jsonText, rendered.specJsonSha256,
        pending?.specJsonSha256, pending?.ownedJsonSha256s);
      const ownedMdSha256s = await planTarget(mdFileName, rendered.mdText, rendered.specMdSha256,
        pending?.specMdSha256, pending?.ownedMdSha256s);

      const intent = resume ?? {
        attemptId: RecordStore.newAttemptId(), version: nextVersion, startedAt: frozenAt,
        specJsonSha256: rendered.specJsonSha256, specMdSha256: rendered.specMdSha256,
        ownedJsonSha256s, ownedMdSha256s,
        preExistingJson: false, preExistingMd: false,
      };
      const repo = store.repo(REQUIREMENTS_COLLECTION);
      let expectedRevision = stored.revision;
      if (!resume) {
        const prepared = await repo.commit(
          this.recordId,
          { runId: REQUIREMENTS_RUN_ID, attemptId: RecordStore.newAttemptId(), expectedRevision, note: 'requirements_freeze_pending' },
          { ...current, step6: { ...current.step6, pendingFreeze: intent } },
        );
        if (!prepared.ok) {
          if (prepared.reason === 'conflict') {
            throw new StateConflictError(REQUIREMENTS_COLLECTION.name, this.recordId, prepared.expected, prepared.actual);
          }
          throw new Error('记录冻结事务失败：记录运行身份已过期。');
        }
        expectedRevision = prepared.revision;
      }

      // 先持久化两份文件的归属，再独占创建或按原身份替换。中断时不回删目标。
      try {
        for (const item of writes) {
          if (item.mode === 'create') {
            await writeWorktreeTextFile(item.target, item.text, { allowedRoots: [leafDir], createOnly: true });
          } else {
            // 提交意图期间用户可能原位编辑，文件身份不变也要重新验证字节。
            if (await readHash(item.name, item.expectedIdentity) !== item.expectedHash) throw conflict();
            await writeWorktreeTextFile(item.target, item.text, { allowedRoots: [leafDir], expectedIdentity: item.expectedIdentity });
          }
        }
      } catch (err) {
        if (err instanceof RequirementFrozenError) throw err;
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'EEXIST' || code === 'IDENTITY_MISMATCH') throw conflict();
        throw new RequirementPathEscapeError(`冻结规格原子写入失败：${(err as Error).message}`);
      }

      const postProblem = await verifyOwnedDir(owned);
      if (postProblem) {
        throw new RequirementPathEscapeError(`冻结写入后目录安全复核失败：${postProblem.detail}`);
      }

      // 二次读盘核验真实字节 SHA-256，确保落盘文件与记录指纹完全一致
      const [diskJson, diskMd] = await Promise.all([
        readOwnedFile(owned, jsonFileName, { maxBytes: MAX_FROZEN_SPEC_BYTES }),
        readOwnedFile(owned, mdFileName, { maxBytes: MAX_FROZEN_SPEC_BYTES }),
      ]);
      if (diskJson.sha256 !== rendered.specJsonSha256 || diskMd.sha256 !== rendered.specMdSha256) {
        throw new Error('冻结规格落盘后 SHA-256 校验不一致，已中止状态流转。');
      }

      const approvedDraft: RequirementDraft = RequirementDraftSchema.parse({
        ...current,
        currentStep: 6,
        step6: {
          ...current.step6,
          status: 'approved',
          pendingFreeze: null,
          frozenVersion: nextVersion,
          frozenAt,
          specJsonSha256: rendered.specJsonSha256,
          specMdSha256: rendered.specMdSha256,
        },
        updatedAt: frozenAt,
      });

      const committed = await repo.commit(
        this.recordId,
        {
          runId: REQUIREMENTS_RUN_ID,
          attemptId: intent.attemptId,
          expectedRevision,
          note: 'requirements_freeze',
        },
        approvedDraft,
      );
      if (!committed.ok) {
        if (committed.reason === 'conflict') {
          throw new StateConflictError(REQUIREMENTS_COLLECTION.name, this.recordId, committed.expected, committed.actual);
        }
        throw new Error('更新冻结状态失败：记录运行身份已过期。');
      }
      const committedValue = committed.value;
      const committedRevision = committed.revision;

      await store.appendEvent('requirements_frozen', {
        recordId: this.recordId,
        version: nextVersion,
        frozenAt,
        specJsonRelativePath,
        specMdRelativePath,
        specJsonSha256: rendered.specJsonSha256,
        specMdSha256: rendered.specMdSha256,
        templateId: template.id,
        templateLicense: template.license,
      });

      return {
        ok: true,
        draft: committedValue,
        revision: committedRevision,
        businessPlanCard: buildBusinessPlanCard(committedValue, template),
        frozenVersion: nextVersion,
        frozenAt,
        specJsonRelativePath,
        specMdRelativePath,
        specJsonSha256: rendered.specJsonSha256,
        specMdSha256: rendered.specMdSha256,
      };
    });
  }
}
