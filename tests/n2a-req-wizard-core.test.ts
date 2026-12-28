import { describe, it, expect, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  assertValidTemplateCatalog,
  findNoviceTemplate,
  listNoviceTemplates,
  NOVICE_TEMPLATE_CATALOG,
  validateTemplateCatalog,
  type NoviceTemplate,
} from '../src/core/novice/template-catalog.js';
import {
  applyRequirementDraftPatch,
  buildBusinessPlanCard,
  createDefaultRequirementDraft,
  renderFrozenSpec,
  validateRequirementDraftPatch,
} from '../src/core/novice/requirements-schema.js';
import {
  DEFAULT_REQUIREMENT_RECORD_ID,
  RequirementFreezeBlockedError,
  RequirementFrozenError,
  RequirementPathEscapeError,
  RequirementsStore,
} from '../src/core/novice/requirements-store.js';
import {
  DEFAULT_ENTRY_MODE,
  ENTRY_MODE_RECORD_ID,
  EntryModeStore,
} from '../src/core/novice/entry-mode.js';
import { RecordStore } from '../src/core/persistence/index.js';
import { TaskController } from '../src/core/app/task-controller.js';
import { TaskPrefs } from '../src/core/app/prefs.js';
import { FakeExecutor } from '../src/core/executor/adapters/fake.js';
import { makeRepo, tmpDir } from './helpers.js';

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function buildCompleteDraftPatches() {
  return [
    {
      currentStep: 1,
      step1: {
        siteName: '光影瞬间摄影馆',
        oneLinePositioning: '为城市独立人像与纪实摄影客户提供极简作品展示与在线咨询预约',
        siteType: 'portfolio' as const,
        coreGoals: ['展示精选摄影作品集', '收集潜在客户拍摄咨询'],
        targetVisitors: '有个人写真、商业人像拍摄需求的年轻职场与独立创作者',
        successCriteria: '上线首月获得 10 条有效咨询留言',
      },
    },
    {
      currentStep: 2,
      step2: {
        visitorRoles: ['潜在拍摄客户', '合作机构联系人'],
        primaryDevices: ['mobile' as const, 'desktop' as const],
        coreUserJourney: '进入首页浏览精选画廊 → 查看服务价格与简介 → 进入联系页填写拍摄意向留言 → 收到确认提示',
        contactFormEnabled: true,
        contactFormDelivery: '通过 Formspree 表单网关转发至 studio@example.com（https://formspree.io/f/mphotodemo）',
        involvesTransactionsOrAdmin: true,
        transactionOrAdminNote: '未来希望支持定金预约，首期仅做咨询引流',
      },
    },
    {
      currentStep: 3,
      step3: {
        pages: ['首页画廊', '作品详情', '关于摄影师', '预约与联系'],
        mustHaveFeatures: ['暗色调自适应作品画廊', '拍摄服务套餐说明', '留言咨询表单'],
        niceToHaveFeatures: ['双语切换'],
        outOfScope: ['在线支付与购物车', '独立会员后台'],
        acceptanceChecklist: [
          '桌面端与手机竖屏排版美观无遮挡',
          '精选画廊与页面跳转无死链',
          '留言表单提交后真实邮箱可收到测试邮件',
        ],
      },
    },
    {
      currentStep: 4,
      step4: {
        visualStyle: '暗黑极简杂志画廊风格，留白克制',
        colorTone: 'dark' as const,
        templateId: 'astro-portfolio-minimal',
        copyAssetsStatus: 'ready' as const,
        imageAssetsStatus: 'partial' as const,
        brandNotes: 'Logo 使用纯白矢量文字标识',
      },
    },
    {
      currentStep: 5,
      step5: {
        deployPlatform: 'cloudflare_pages' as const,
        staticZipFallback: true,
        customDomainPlan: 'have_domain' as const,
        customDomainName: 'lightmoment.example.com',
        mainlandChinaAccessConcern: true,
        budgetPreference: 'Cloudflare Pages 免费层为主',
        maintenancePreference: '每季度更新一次作品照片',
        privacyAndDataNote: '仅在访客提交咨询时转发姓名、邮箱与拍摄需求，不落库敏感证件信息',
      },
    },
    {
      currentStep: 6,
      step6: {
        openQuestions: [
          {
            id: 'Q1',
            question: '留言表单最终使用哪一家第三方无服务网关？',
            blocking: true,
            answer: '已确定使用 Formspree 免费层并绑定摄影师常用邮箱',
          },
          {
            id: 'Q2',
            question: '是否需要放作品 EXIF 参数？',
            blocking: false,
          },
        ],
        assumptions: [
          {
            id: 'A1',
            statement: '第一版严格聚焦纯展示型站点与留言咨询表单，不含在线支付或复杂后台',
            confirmed: true,
          },
          {
            id: 'A2',
            statement: '默认部署至 Cloudflare Pages 并保留纯静态 ZIP 保底导出',
            confirmed: true,
          },
        ],
      },
    },
  ];
}

afterEach(async () => {
  await RecordStore.closeAll().catch(() => undefined);
});

describe('N2A：合规开源模板目录（template-catalog.ts）', () => {
  it('内置 6 个展示型模板，覆盖全部 5 类场景，且全部满足 MIT/Apache-2.0 许可、署名与安全离线预览不变量', () => {
    const templates = listNoviceTemplates();
    expect(templates.length).toBeGreaterThanOrEqual(5);
    expect(templates.length).toBeLessThanOrEqual(6);
    expect(() => assertValidTemplateCatalog(templates)).not.toThrow();

    const categories = new Set(templates.map((t) => t.category));
    expect(categories).toEqual(new Set(['portfolio', 'studio', 'showcase', 'landing', 'blog']));

    const licenses = new Set(templates.map((t) => t.license));
    expect([...licenses].every((l) => l === 'MIT' || l === 'Apache-2.0')).toBe(true);
    expect(licenses.has('MIT')).toBe(true);
    expect(licenses.has('Apache-2.0')).toBe(true);

    for (const tpl of templates) {
      expect(tpl.author.trim().length).toBeGreaterThan(0);
      expect(tpl.copyrightNotice.trim().length).toBeGreaterThan(0);
      expect(tpl.repoUrl.startsWith('https://')).toBe(true);
      expect(tpl.pages.length).toBeGreaterThanOrEqual(3);
      expect(tpl.previewLayout.supportsMobileStack).toBe(true);
      expect(tpl.previewLayout.sections.length).toBeGreaterThan(0);
    }

    // 返回副本不可反向污染静态目录
    templates[0]!.name = '篡改名称';
    expect(findNoviceTemplate(NOVICE_TEMPLATE_CATALOG[0]!.id)!.name).toBe(NOVICE_TEMPLATE_CATALOG[0]!.name);
  });

  it('校验函数拦截非 MIT/Apache-2.0 许可、缺署名、非 HTTPS 仓库、重复 ID 及外链脚本预览数据', () => {
    const base = listNoviceTemplates()[0]!;
    const badLicense = { ...base, id: 'bad-gpl', license: 'GPL-3.0' as unknown as NoviceTemplate['license'] };
    const missingAuthor = { ...base, id: 'no-author', author: '   ', copyrightNotice: '' };
    const insecureUrl = { ...base, id: 'http-repo', repoUrl: 'http://example.com/repo' };
    const unsafePreview: NoviceTemplate = {
      ...base,
      id: 'unsafe-preview',
      previewLayout: {
        ...base.previewLayout,
        heroSubtitle: '<script>alert(1)</script> https://cdn.evil.test/x.js',
      },
    };

    const res = validateTemplateCatalog([base, base, badLicense, missingAuthor, insecureUrl, unsafePreview]);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes('id 重复'))).toBe(true);
    expect(res.errors.some((e) => e.includes('许可证不合规'))).toBe(true);
    expect(res.errors.some((e) => e.includes('缺少原作者署名'))).toBe(true);
    expect(res.errors.some((e) => e.includes('缺少规范版权声明'))).toBe(true);
    expect(res.errors.some((e) => e.includes('有效的 https://'))).toBe(true);
    expect(res.errors.some((e) => e.includes('不安全的脚本或外链引用'))).toBe(true);
  });
});

describe('N2A：6 步需求模型、业务方案卡与确定性冻结渲染（requirements-schema.ts）', () => {
  it('默认草稿锁定 cloudflare_pages 与静态 ZIP 保底；补丁校验拒绝伪造状态、非法平台与未知模板', () => {
    const draft = createDefaultRequirementDraft(new Date('2026-12-23T08:00:00.000Z'));
    expect(draft.currentStep).toBe(1);
    expect(draft.step5.deployPlatform).toBe('cloudflare_pages');
    expect(draft.step5.staticZipFallback).toBe(true);
    expect(draft.step6.status).toBe('draft');

    expect(() => validateRequirementDraftPatch({ step5: { deployPlatform: 'vercel' } })).toThrow(/校验失败/);
    expect(() => validateRequirementDraftPatch({ step4: { templateId: 'nonexistent-tpl' } })).toThrow(/不存在或未通过许可审核/);
    expect(() => validateRequirementDraftPatch({ step6: { status: 'approved' } })).toThrow(/校验失败/);
    expect(() => validateRequirementDraftPatch({ unknownField: 123 })).toThrow(/校验失败/);
  });

  it('业务方案卡准确列出阻断项与范围提醒，全部清零后 canFreeze=true 且渲染 0–15 章确定性规格', () => {
    const fixedNow = new Date('2026-12-23T09:00:00.000Z');
    let draft = createDefaultRequirementDraft(fixedNow);

    // 初始草稿不可冻结
    const initialCard = buildBusinessPlanCard(draft, null);
    expect(initialCard.canFreeze).toBe(false);
    expect(initialCard.blockingIssues.length).toBeGreaterThan(5);

    // 逐步骤应用补丁（含勾选交易/后台、留言表单、中国大陆备案关注）
    for (const p of buildCompleteDraftPatches()) {
      draft = applyRequirementDraftPatch(draft, validateRequirementDraftPatch(p), fixedNow);
    }
    const tpl = findNoviceTemplate(draft.step4.templateId)!;
    const readyCard = buildBusinessPlanCard(draft, tpl);

    expect(readyCard.canFreeze).toBe(true);
    expect(readyCard.blockingIssues).toEqual([]);
    expect(readyCard.risksAndBoundaries.some((r) => r.includes('N1–N4'))).toBe(true);
    expect(readyCard.risksAndBoundaries.some((r) => r.includes('Formspree'))).toBe(true);
    expect(readyCard.risksAndBoundaries.some((r) => r.includes('ICP 备案'))).toBe(true);
    expect(readyCard.templateSummary?.license).toBe('MIT');
    expect(readyCard.templateSummary?.author).toBe(tpl.author);

    // 若新增未回答阻断问题，canFreeze 立刻变为 false
    const withBlockingQ = applyRequirementDraftPatch(
      draft,
      validateRequirementDraftPatch({
        step6: {
          openQuestions: [
            ...draft.step6.openQuestions,
            { id: 'Q3', question: '是否确定公开联系电话？', blocking: true },
          ],
        },
      }),
      fixedNow,
    );
    const blockedCard = buildBusinessPlanCard(withBlockingQ, tpl);
    expect(blockedCard.canFreeze).toBe(false);
    expect(blockedCard.blockingIssues).toContain('Step 6：待确认阻断问题未回答（Q3：是否确定公开联系电话？）');

    // 确定性渲染：两次调用逐字节一致，包含 0–15 章、模板许可署名与验收清单
    const r1 = renderFrozenSpec(draft, tpl, { version: 'v1.0', frozenAt: '2026-12-23T09:30:00.000Z' });
    const r2 = renderFrozenSpec(draft, tpl, { version: 'v1.0', frozenAt: '2026-12-23T09:30:00.000Z' });
    expect(r1.jsonText).toBe(r2.jsonText);
    expect(r1.mdText).toBe(r2.mdText);
    expect(r1.specJsonSha256).toBe(r2.specJsonSha256);
    expect(r1.specMdSha256).toBe(r2.specMdSha256);

    const parsedJson = JSON.parse(r1.jsonText) as { chapters: Record<string, unknown> };
    expect(Object.keys(parsedJson.chapters)).toHaveLength(16);
    for (let ch = 0; ch <= 15; ch++) {
      expect(r1.mdText).toContain(`## 第 ${ch} 章：`);
    }
    expect(r1.mdText).toContain(tpl.license);
    expect(r1.mdText).toContain(tpl.author);
    expect(r1.mdText).toContain(tpl.copyrightNotice);
    expect(r1.mdText).toContain('- [ ] 留言表单提交后真实邮箱可收到测试邮件');
  });
});

describe('N2A：RecordStore 持久化、受控冻结与防逃逸（requirements-store.ts）', () => {
  it('分步保存经 RecordStore 落盘 .studio/records/requirements/ 并可关闭重开后完整回读', async () => {
    const repo = await makeRepo({ 'README.md': '# demo\n' });
    const studioDir = path.join(repo, '.studio');
    const store1 = await RecordStore.open(studioDir);
    const reqStore1 = new RequirementsStore({
      projectRoot: repo,
      getRecordStore: async () => store1,
    });

    const created = await reqStore1.getOrCreateDraft();
    expect(created.revision).toBe(1);
    expect(created.draft.step6.status).toBe('draft');

    let latest = created;
    for (const patch of buildCompleteDraftPatches()) {
      latest = await reqStore1.saveDraftPatch(patch);
    }
    expect(latest.revision).toBe(7);
    expect(latest.businessPlanCard.canFreeze).toBe(true);

    // 验证物理文件位于 .studio/records/requirements/<id>.json
    const recordFile = path.join(studioDir, 'records', 'requirements', `${DEFAULT_REQUIREMENT_RECORD_ID}.json`);
    expect(fs.existsSync(recordFile)).toBe(true);

    // 关闭 RecordStore 后重新打开回读，全部 6 步字段完整一致
    await RecordStore.closeAll();
    const store2 = await RecordStore.open(studioDir);
    const reqStore2 = new RequirementsStore({
      projectRoot: repo,
      getRecordStore: async () => store2,
    });
    const reloaded = await reqStore2.getOrCreateDraft();
    expect(reloaded.revision).toBe(7);
    expect(reloaded.draft.step1.siteName).toBe('光影瞬间摄影馆');
    expect(reloaded.draft.step4.templateId).toBe('astro-portfolio-minimal');
    expect(reloaded.draft.step6.openQuestions).toHaveLength(2);
    expect(reloaded.businessPlanCard.canFreeze).toBe(true);
  });

  it('存在未解决阻断项或未确认假设时拒绝 freezeSpec() 且不写任何 docs/requirements 文件', async () => {
    const repo = await makeRepo({ 'README.md': '# demo\n' });
    const store = await RecordStore.open(path.join(repo, '.studio'));
    const reqStore = new RequirementsStore({
      projectRoot: repo,
      getRecordStore: async () => store,
    });

    // 保存前 5 步，但保留未回答的阻断项与未确认假设
    const patches = buildCompleteDraftPatches().slice(0, 5);
    for (const patch of patches) {
      await reqStore.saveDraftPatch(patch);
    }
    await reqStore.saveDraftPatch({
      step6: {
        openQuestions: [{ id: 'Q-BLOCK', question: '接收邮箱是什么？', blocking: true }],
        assumptions: [{ id: 'A-UNCONFIRMED', statement: '确认不包含支付功能', confirmed: false }],
      },
    });

    let caught: unknown;
    try {
      await reqStore.freezeSpec();
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(RequirementFreezeBlockedError);
    const blocked = caught as RequirementFreezeBlockedError;
    expect(blocked.blockingIssues.some((i) => i.includes('Q-BLOCK'))).toBe(true);
    expect(blocked.blockingIssues.some((i) => i.includes('A-UNCONFIRMED'))).toBe(true);
    expect(fs.existsSync(path.join(repo, 'docs', 'requirements'))).toBe(false);
  });

  it('freezeSpec() 成功原子落盘 spec.v1.0.json 与 spec.v1.0.md、SHA-256 一致、追加审计事件，且冻结后防静默覆盖支持显式修订升版 v1.1', async () => {
    const repo = await makeRepo({ 'README.md': '# demo\n' });
    const store = await RecordStore.open(path.join(repo, '.studio'));
    const reqStore = new RequirementsStore({
      projectRoot: repo,
      getRecordStore: async () => store,
    });

    for (const patch of buildCompleteDraftPatches()) {
      await reqStore.saveDraftPatch(patch);
    }

    const frozen = await reqStore.freezeSpec(new Date('2026-12-23T10:00:00.000Z'));
    expect(frozen.ok).toBe(true);
    expect(frozen.frozenVersion).toBe('v1.0');
    expect(frozen.specJsonRelativePath).toBe('docs/requirements/spec.v1.0.json');
    expect(frozen.specMdRelativePath).toBe('docs/requirements/spec.v1.0.md');
    expect(frozen.draft.step6.status).toBe('approved');
    expect(frozen.draft.step6.specJsonSha256).toBe(frozen.specJsonSha256);
    expect(frozen.draft.step6.specMdSha256).toBe(frozen.specMdSha256);

    const jsonDisk = path.join(repo, 'docs', 'requirements', 'spec.v1.0.json');
    const mdDisk = path.join(repo, 'docs', 'requirements', 'spec.v1.0.md');
    expect(sha256File(jsonDisk)).toBe(frozen.specJsonSha256);
    expect(sha256File(mdDisk)).toBe(frozen.specMdSha256);
    const v1JsonBefore = fs.readFileSync(jsonDisk, 'utf8');

    // 验证 RecordStore 审计事件已落盘
    const events = await store.events();
    const freezeEv = events.find((e) => e.type === 'requirements_frozen');
    expect(freezeEv).toBeDefined();
    expect(freezeEv?.detail).toMatchObject({
      version: 'v1.0',
      specJsonSha256: frozen.specJsonSha256,
      specMdSha256: frozen.specMdSha256,
    });

    // 冻结后禁止直接覆盖修改或重复冻结
    await expect(
      reqStore.saveDraftPatch({ step1: { siteName: '静默覆盖测试' } }),
    ).rejects.toThrow(/禁止直接覆盖/);
    await expect(reqStore.freezeSpec()).rejects.toBeInstanceOf(RequirementFrozenError);

    // 显式开启修订模式后允许修改并冻结为 v1.1，且 v1.0 历史文件毫发无损
    const reopened = await reqStore.saveDraftPatch({
      reopenForRevision: true,
      revisionReason: '补充品牌副标题',
      step1: { siteName: '光影瞬间摄影馆 · 修订版' },
    });
    expect(reopened.draft.step6.status).toBe('draft');
    expect(reopened.draft.step6.frozenHistory).toHaveLength(1);
    expect(reopened.draft.step6.frozenHistory[0]!.version).toBe('v1.0');

    const frozenV11 = await reqStore.freezeSpec(new Date('2026-12-23T11:00:00.000Z'));
    expect(frozenV11.frozenVersion).toBe('v1.1');
    expect(frozenV11.specJsonRelativePath).toBe('docs/requirements/spec.v1.1.json');
    expect(sha256File(path.join(repo, 'docs', 'requirements', 'spec.v1.1.json'))).toBe(frozenV11.specJsonSha256);
    // v1.0 原件保持原样不被破坏
    expect(fs.readFileSync(jsonDisk, 'utf8')).toBe(v1JsonBefore);
  });

  it('符号链接逃逸拒绝：docs、docs/requirements 或目标文件为符号链接时一律拒绝且不写外部目录', async () => {
    const outsideDir = await tmpDir('n2a-outside-');

    const prepareReadyRepo = async () => {
      const repo = await makeRepo({ 'README.md': '# demo\n' });
      const store = await RecordStore.open(path.join(repo, '.studio'));
      const reqStore = new RequirementsStore({
        projectRoot: repo,
        getRecordStore: async () => store,
      });
      for (const patch of buildCompleteDraftPatches()) {
        await reqStore.saveDraftPatch(patch);
      }
      return { repo, reqStore };
    };

    // 1) docs 本身指向仓外目录
    const case1 = await prepareReadyRepo();
    await fsp.symlink(outsideDir, path.join(case1.repo, 'docs'));
    await expect(case1.reqStore.freezeSpec()).rejects.toBeInstanceOf(RequirementPathEscapeError);
    expect(fs.readdirSync(outsideDir)).toEqual([]);

    // 2) docs/requirements 指向仓外目录
    const case2 = await prepareReadyRepo();
    await fsp.mkdir(path.join(case2.repo, 'docs'), { recursive: true });
    await fsp.symlink(outsideDir, path.join(case2.repo, 'docs', 'requirements'));
    await expect(case2.reqStore.freezeSpec()).rejects.toBeInstanceOf(RequirementPathEscapeError);
    expect(fs.readdirSync(outsideDir)).toEqual([]);

    // 3) docs/requirements/spec.v1.0.md 是指向仓外的符号链接 → 双目标预检直接拒绝，且不留下 spec.v1.0.json 半成品
    const case3 = await prepareReadyRepo();
    const reqDir3 = path.join(case3.repo, 'docs', 'requirements');
    await fsp.mkdir(reqDir3, { recursive: true });
    const outsideTarget = path.join(outsideDir, 'pwned.md');
    await fsp.writeFile(outsideTarget, 'ORIGINAL');
    await fsp.symlink(outsideTarget, path.join(reqDir3, 'spec.v1.0.md'));
    await expect(case3.reqStore.freezeSpec()).rejects.toBeInstanceOf(RequirementPathEscapeError);
    expect(fs.readFileSync(outsideTarget, 'utf8')).toBe('ORIGINAL');
    expect(fs.existsSync(path.join(reqDir3, 'spec.v1.0.json'))).toBe(false);
  });
});

describe('N2A：默认入口模式偏好（entry-mode.ts）', () => {
  it('默认返回 novice，经 AppStore(ui-entry-mode) 持久化切换并在重启后保留，拒绝非法模式值', async () => {
    const dataDir = await tmpDir('n2a-entry-mode-');
    const store1 = new EntryModeStore(dataDir);

    expect(await store1.getMode()).toBe(DEFAULT_ENTRY_MODE);
    expect(await store1.getMode()).toBe('novice');

    await expect(store1.setMode('admin')).rejects.toThrow(/无效的入口模式/);
    await expect(store1.setMode('')).rejects.toThrow(/无效的入口模式/);
    await expect(store1.setMode(null)).rejects.toThrow(/无效的入口模式/);

    expect(await store1.setMode('pro')).toBe('pro');
    expect(await store1.getMode()).toBe('pro');

    // 验证物理落盘位于 userData/records/app/ui-entry-mode.json
    const recordPath = path.join(dataDir, 'records', 'app', `${ENTRY_MODE_RECORD_ID}.json`);
    expect(fs.existsSync(recordPath)).toBe(true);

    // 关闭重开后仍为 pro，再切回 novice
    await RecordStore.closeAll();
    const store2 = new EntryModeStore(dataDir);
    expect(await store2.getMode()).toBe('pro');
    expect(await store2.setMode('novice')).toBe('novice');
    expect(await store2.getMode()).toBe('novice');
  });
});

describe('N2A：TaskController 集成路径（共享同一 RecordStore 租约锁）', () => {
  it('TaskController 与任务列表、需求草稿、冻结落盘共享同一 RecordStore 租约锁且无锁冲突', async () => {
    const repo = await makeRepo({ 'index.html': '<h1>v0</h1>\n' });
    const dataDir = await tmpDir('n2a-ctl-data-');
    const ctl = new TaskController({
      repo,
      makeExecutor: () => new FakeExecutor([]),
      pickDirectory: async () => null,
      prefs: new TaskPrefs(dataDir),
    });

    // 先打开 RecordStore 并创建一个普通任务，验证随后读写需求草稿与冻结不会触发第二把租约锁冲突
    const rs = await ctl.openRecordStore();
    const task = await ctl.create('测试共用租约锁的任务');
    expect(task.id).toBeTruthy();

    const draft0 = await ctl.getRequirementDraft();
    expect(draft0.draft.step6.status).toBe('draft');

    for (const patch of buildCompleteDraftPatches()) {
      await ctl.saveRequirementDraft(patch);
    }

    const frozen = await ctl.freezeRequirementSpec();
    expect(frozen.ok).toBe(true);
    expect(frozen.frozenVersion).toBe('v1.0');
    expect(fs.existsSync(path.join(repo, 'docs', 'requirements', 'spec.v1.0.json'))).toBe(true);
    expect(fs.existsSync(path.join(repo, 'docs', 'requirements', 'spec.v1.0.md'))).toBe(true);

    // 确认仍然是同一个 RecordStore 实例且任务列表完好
    expect(await ctl.openRecordStore()).toBe(rs);
    const { tasks } = await ctl.list();
    expect(tasks).toHaveLength(1);
  });
});
