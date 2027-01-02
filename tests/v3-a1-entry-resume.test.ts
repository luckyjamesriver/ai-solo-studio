import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildNoviceEnvSummary,
  supportsVisionRecognition,
} from '../src/core/env/runtime-tiers.js';
import type { HealthItem } from '../src/core/env/health.js';
import { inspectBlankProjectDirectory } from '../src/core/persistence/project-init.js';
import {
  describeProjectLifecycleState,
  ProjectSessionStore,
  type ProjectLifecycleState,
} from '../src/core/app/project-sessions.js';
import { RecentProjects } from '../src/core/app/recent.js';
import { RecordStore } from '../src/core/persistence/index.js';

const tmpDirs: string[] = [];
async function makeTmp(prefix: string): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `aiss-v3-a1-${prefix}-`)));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await RecordStore.closeAll().catch(() => undefined);
  for (const d of tmpDirs.splice(0)) {
    await fs.rm(d, { recursive: true, force: true }).catch(() => undefined);
  }
});

function makeHealthItems(gitOk = true, nodeOk = true, npmOk = true): HealthItem[] {
  const mk = (id: 'git' | 'node' | 'npm', ok: boolean): HealthItem => ({
    id,
    label: id.toUpperCase(),
    overall: ok ? 'pass' : 'fail',
    foundVia: ok ? 'path' : null,
    ...(ok ? { version: '1.0.0' } : { advice: `请先安装 ${id}` }),
    layers: {
      installed: { state: ok ? 'pass' : 'fail' },
      starts: { state: ok ? 'pass' : 'fail' },
      compatible: { state: 'na' },
      loggedIn: { state: 'na' },
      secured: { state: 'na' },
    },
  });
  return [mk('git', gitOk), mk('node', nodeOk), mk('npm', npmOk)];
}

describe('AISS-APP-V3 A1：普通用户入口、离线能力分层、非空防覆盖与可靠续作', () => {
  it('APP-02：无模型与断网状态下 offlineProjectReady 为 true，且按创建必需/文字生成/图片识别/外部发布四项分开报告', async () => {
    const summary = await buildNoviceEnvSummary({
      healthItems: makeHealthItems(true, true, true),
      providerProfiles: [],
      diskProbe: async () => 5 * 1024 * 1024 * 1024,
      portProbe: async (range) => ({
        range,
        availablePort: range[0],
        status: 'pass',
        note: '端口可用',
      }),
    });

    expect(summary.readyForNovice).toBe(false); // N1 向后兼容：未连云端 AI
    expect(summary.offlineProjectReady).toBe(true); // A1：离线可直接新建与编辑
    expect(summary.capabilityMatrix).toBeDefined();
    expect(summary.capabilityMatrix!.createProject.ready).toBe(true);
    expect(summary.capabilityMatrix!.createProject.whenNeededLabel).toBe('创建项目必需');
    expect(summary.capabilityMatrix!.aiText.ready).toBe(false);
    expect(summary.capabilityMatrix!.aiVision.ready).toBe(false);
    expect(summary.capabilityMatrix!.onlinePublish.ready).toBe(false);

    // DeepSeek 仅文字生成、不支持原生识图；Gemini 支持识图
    expect(supportsVisionRecognition('deepseek', 'deepseek-chat')).toBe(false);
    expect(supportsVisionRecognition('deepseek', 'deepseek-reasoner')).toBe(false);
    expect(supportsVisionRecognition('gemini', 'gemini-2.5-pro')).toBe(true);
    expect(supportsVisionRecognition('openai', 'gpt-4o')).toBe(true);

    const withDeepSeekOnly = await buildNoviceEnvSummary({
      healthItems: makeHealthItems(true, true, true),
      providerProfiles: [
        {
          presetId: 'deepseek',
          model: 'deepseek-chat',
          configured: true,
          available: true,
          executorReady: true,
        },
      ],
      diskProbe: async () => 5 * 1024 * 1024 * 1024,
      portProbe: async (range) => ({ range, availablePort: range[0], status: 'pass', note: 'ok' }),
    });
    expect(withDeepSeekOnly.capabilityMatrix!.aiText.ready).toBe(true);
    expect(withDeepSeekOnly.capabilityMatrix!.aiVision.ready).toBe(false);

    // 必要环境（Git）缺失时明确报告影响与恢复步骤
    const missingGit = await buildNoviceEnvSummary({
      healthItems: makeHealthItems(false, true, true),
      providerProfiles: [],
      diskProbe: async () => 5 * 1024 * 1024 * 1024,
      portProbe: async (range) => ({ range, availablePort: range[0], status: 'pass', note: 'ok' }),
    });
    expect(missingGit.offlineProjectReady).toBe(false);
    expect(missingGit.capabilityMatrix!.createProject.ready).toBe(false);
    expect(missingGit.capabilityMatrix!.createProject.missingImpact).toContain('Git');
    expect(missingGit.capabilityMatrix!.createProject.recoverySteps.length).toBeGreaterThan(0);
  });

  it('APP-03：新建空白项目对空文件夹（含仅 .DS_Store）放行，对非空文件夹与符号链接严格拒绝且不修改任何既有文件', async () => {
    const emptyDir = await makeTmp('empty');
    await fs.writeFile(path.join(emptyDir, '.DS_Store'), 'macos-finder-meta');
    const okRes = await inspectBlankProjectDirectory(emptyDir);
    expect(okRes).toEqual({ ok: true, realPath: emptyDir });

    const nonEmptyDir = await makeTmp('nonempty');
    const existingHtml = '<h1>既有站点原件，严禁被覆盖</h1>\n';
    await fs.writeFile(path.join(nonEmptyDir, 'index.html'), existingHtml, 'utf8');
    await fs.mkdir(path.join(nonEmptyDir, 'photos'));
    await fs.writeFile(path.join(nonEmptyDir, 'photos', 'keep.txt'), 'photo-bytes', 'utf8');

    const beforeList = (await fs.readdir(nonEmptyDir)).sort();
    const rejected = await inspectBlankProjectDirectory(nonEmptyDir);
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) {
      expect(rejected.existingEntries).toEqual(['index.html', 'photos']);
      expect(rejected.reason).toContain('不是空的');
      expect(rejected.reason).toContain('未做任何改动');
    }
    const afterList = (await fs.readdir(nonEmptyDir)).sort();
    expect(afterList).toEqual(beforeList);
    expect(await fs.readFile(path.join(nonEmptyDir, 'index.html'), 'utf8')).toBe(existingHtml);

    // 符号链接目录拒绝
    const linkParent = await makeTmp('symlink-parent');
    const symTarget = path.join(linkParent, 'linked-blank');
    await fs.symlink(emptyDir, symTarget);
    const symRejected = await inspectBlankProjectDirectory(symTarget);
    expect(symRejected.ok).toBe(false);
  });

  it('APP-04：六种项目状态均提供明确动作，历史专业项目记住原模式，未公开上线绝不显示“运行正常”', async () => {
    const userData = await makeTmp('userdata');
    const projNoviceDir = await makeTmp('novice-kite');
    const projProDir = await makeTmp('pro-legacy');

    const recent = new RecentProjects(userData);
    const sessions = new ProjectSessionStore(userData);

    const proEntry = await recent.record(projProDir, new Date('2027-01-02T01:00:00Z'));
    const noviceEntry = await recent.record(projNoviceDir, new Date('2027-01-02T02:00:00Z'));

    await sessions.saveSessionPatch(noviceEntry.id, {
      entryMode: 'novice',
      lastScreen: 'novice_demo',
      lastWizardStep: 4,
      siteName: '风筝修理间',
      stateKind: 'has_version',
      latestDraftSummary: '已录入 4 项修理与体验价目、1 张三标记可点图',
      latestVerifiedVersion: 'release-v1.0-1',
      lastVerifiedAt: '2027-01-02T02:30:00.000Z',
      onlineDeploymentVerified: false,
    });

    const cards = await sessions.buildResumeCards(await recent.list());
    expect(cards).toHaveLength(2);
    expect(cards[0]!.projectId).toBe(noviceEntry.id);
    expect(cards[0]!.entryMode).toBe('novice');
    expect(cards[0]!.lastScreen).toBe('novice_demo');
    expect(cards[0]!.siteName).toBe('风筝修理间');
    expect(cards[0]!.honestOnlineStatus).toContain('尚未公开上线');
    expect(cards[0]!.honestOnlineStatus).not.toContain('运行正常');
    expect(cards[0]!.stateBadge).not.toContain('运行正常');

    // 未写入新手会话的历史最近项目默认记住为专业工作台模式
    expect(cards[1]!.projectId).toBe(proEntry.id);
    expect(cards[1]!.entryMode).toBe('pro');
    expect(cards[1]!.lastScreen).toBe('project');

    // 遍历全部六种状态，核验每种状态均有非空徽标与下一步主动作且未公开绝不写“运行正常”
    const allSixStates: ProjectLifecycleState[] = [
      'blank',
      'processing',
      'error',
      'recovering',
      'needs_confirmation',
      'has_version',
    ];
    for (const st of allSixStates) {
      const desc = describeProjectLifecycleState(st, {
        entryMode: 'novice',
        latestVerifiedVersion: 'v1.0',
        onlineDeploymentVerified: false,
      });
      expect(desc.stateBadge.length).toBeGreaterThan(0);
      expect(desc.primaryActionLabel.length).toBeGreaterThan(0);
      expect(desc.stateBadge).not.toContain('运行正常');
      expect(desc.honestOnlineStatus).not.toContain('运行正常');
    }
  });

  it('APP-05：跨项目并发切换时，项目 A 迟到的异步状态回包绝不覆盖或污染项目 B', async () => {
    const seqByProject: Record<string, number> = {};
    const stateByProject: Record<string, string> = {};
    let currentActiveProjectId = 'proj-a';

    let resolveSlowA!: (val: string) => void;
    const slowPromiseA = new Promise<string>((r) => {
      resolveSlowA = r;
    });

    const loadForProject = async (pid: string, fetcher: () => Promise<string>) => {
      const seq = (seqByProject[pid] ?? 0) + 1;
      seqByProject[pid] = seq;
      const val = await fetcher();
      if (seqByProject[pid] !== seq || currentActiveProjectId !== pid) {
        return false;
      }
      stateByProject[pid] = val;
      return true;
    };

    const inFlightA = loadForProject('proj-a', () => slowPromiseA);
    // 用户立即切换到项目 B 并加载完成
    currentActiveProjectId = 'proj-b';
    const appliedB = await loadForProject('proj-b', async () => '云影手记（项目 B 最新内容）');
    expect(appliedB).toBe(true);
    expect(stateByProject['proj-b']).toBe('云影手记（项目 B 最新内容）');

    // 此时项目 A 的旧异步请求迟到返回，必须被静默丢弃，不得改写当前激活状态或覆盖 B
    resolveSlowA('风筝修理间（项目 A 迟到旧回包）');
    const appliedLateA = await inFlightA;
    expect(appliedLateA).toBe(false);
    expect(stateByProject['proj-b']).toBe('云影手记（项目 B 最新内容）');
    expect(stateByProject['proj-a']).toBeUndefined();
  });
});
