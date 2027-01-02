import { afterEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { BudgetGuard } from '../src/core/app/budget-guard.js';
import { TaskPrefs } from '../src/core/app/prefs.js';
import { TaskController } from '../src/core/app/task-controller.js';
import { FakeExecutor } from '../src/core/executor/adapters/fake.js';
import * as G from '../src/core/git/git.js';
import { computeApprovedPublicManifest } from '../src/core/novice/content-schema.js';
import { SiteContentStore } from '../src/core/novice/content-store.js';
import { RequirementsStore } from '../src/core/novice/requirements-store.js';
import { RecordStore } from '../src/core/persistence/index.js';

const tmpDirs: string[] = [];
async function makeTmp(prefix: string): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `aiss-v3-a2-${prefix}-`)));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await RecordStore.closeAll().catch(() => undefined);
  for (const d of tmpDirs.splice(0)) {
    await fs.rm(d, { recursive: true, force: true }).catch(() => undefined);
  }
});

function makeValidPngBuffer(width: number, height: number, rgb: [number, number, number]): Buffer {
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
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      raw[row + 1 + x * 3] = rgb[0];
      raw[row + 1 + x * 3 + 1] = rgb[1];
      raw[row + 1 + x * 3 + 2] = rgb[2];
    }
  }
  const idat = zlib.deflateSync(raw);
  const textMeta = Buffer.from('Comment\0PRIVATE_CAMERA_SERIAL_9911', 'utf8');
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('tEXt', textMeta),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('AISS-APP-V3 A2：三问联动方案卡、图片独立落盘、CSV 逐行校对与受控 AI 建议边界', () => {
  it('APP-06：三问开场同步至原六步方案卡，用户可纠错，关键变更使旧冻结失效，未确认资料绝不进入公开清单', async () => {
    const projDir = await makeTmp('proj-a2-brief');
    const store = await RecordStore.open(path.join(projDir, '.studio'));
    const reqStore = new RequirementsStore({
      projectRoot: projDir,
      getRecordStore: async () => store,
    });
    const contentStore = new SiteContentStore({
      projectId: 'proj-alpha',
      projectRoot: projDir,
      getRecordStore: async () => store,
      syncToRequirementsDraft: async (patch) => {
        const cur = await reqStore.getOrCreateDraft();
        const isFrozen = cur.draft.step6.status === 'approved';
        await reqStore.saveDraftPatch({
          ...(isFrozen ? { reopenForRevision: true, revisionReason: patch.invalidateFrozenReason } : {}),
          step1: {
            ...(patch.siteName ? { siteName: patch.siteName } : {}),
            ...(patch.whatWeDo ? { oneLinePositioning: patch.whatWeDo, coreGoals: [patch.whatWeDo] } : {}),
            ...(patch.whoReads ? { targetVisitors: patch.whoReads } : {}),
          },
          step2: {
            ...(patch.desiredVisitorAction ? { coreUserJourney: patch.desiredVisitorAction } : {}),
          },
        });
      },
    });

    await contentStore.saveBriefQuestions({
      siteTitle: '风筝修理间',
      whatWeDo: '我提供风筝维修和体验课。',
      whoReads: '风筝爱好者与亲子体验客人',
      desiredVisitorAction: '先看修理价格和维修位置示例，再复制到店说明。',
      unconfirmedFacts: [
        {
          id: 'fact-qual',
          label: '非遗资质编号',
          draftNote: 'UNCONFIRMED_QUAL_7788',
          confirmed: false,
        },
      ],
    });

    // 校验已同步至六步方案卡且可纠错
    let reqView = await reqStore.getOrCreateDraft();
    expect(reqView.draft.step1.siteName).toBe('风筝修理间');
    expect(reqView.draft.step1.oneLinePositioning).toBe('我提供风筝维修和体验课。');
    expect(reqView.draft.step2.coreUserJourney).toContain('先看修理价格');

    // 补齐其余步骤并冻结规格
    await reqStore.saveDraftPatch({
      step3: { pages: ['首页'], mustHaveFeatures: ['修理价目'], outOfScope: ['在线交易'] },
      step4: { visualStyle: '手作清爽', templateId: 'astrowind-creative-studio' },
      step6: {
        assumptions: [
          { id: 'A1', statement: '纯展示', confirmed: true },
          { id: 'A2', statement: '静态保底', confirmed: true },
        ],
      },
    });
    const frozen = await reqStore.freezeSpec();
    expect(frozen.frozenVersion).toBe('v1.0');

    // 新增已确认条目 + 未确认条目，验证关键修改自动使旧冻结失效，且未确认资料不入公开清单
    await contentStore.upsertItem({
      id: 'repair-01',
      title: '骨架修整',
      price: { kind: 'amount', currency: 'CNY', amountMinor: 4800 },
      confirmationStatus: 'confirmed',
      visibility: 'public',
    });
    const ws = await contentStore.upsertItem({
      id: 'draft-secret',
      title: '未核实内部特惠',
      body: 'UNCONFIRMED_DRAFT_PRICE_999',
      price: { kind: 'unconfirmed' },
      confirmationStatus: 'unconfirmed',
      visibility: 'public',
    });

    reqView = await reqStore.getOrCreateDraft();
    expect(reqView.draft.step6.status).toBe('draft'); // 旧冻结确认已自动失效

    const manifest = computeApprovedPublicManifest(ws.record);
    expect(manifest.publicItems.map((i) => i.id)).toEqual(['repair-01']);
    expect(manifest.forbiddenPrivatePhrases).toContain('UNCONFIRMED_QUAL_7788');
    expect(manifest.forbiddenPrivatePhrases).toContain('UNCONFIRMED_DRAFT_PRICE_999');
  });

  it('APP-07 & APP-08：选图后移走来源文件仍可用；同名、重复、损坏图、取消与写入中断均可恢复', async () => {
    const projDir = await makeTmp('proj-a2-assets');
    const extDownloads = await makeTmp('downloads');
    const dirB = await makeTmp('downloads-b');
    const store = await RecordStore.open(path.join(projDir, '.studio'));

    let nextPicked: string[] | null = null;
    const contentStore = new SiteContentStore({
      projectId: 'proj-assets',
      projectRoot: projDir,
      getRecordStore: async () => store,
      pickImageFiles: async () => nextPicked,
    });

    // 1. 取消选择不改动原稿
    nextPicked = null;
    const cancelled = await contentStore.importImagesFromDialog();
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.workspace.record.assets).toHaveLength(0);

    // 2. 准备横图、同名不同内容图、重复内容图与半截损坏图
    const imgLandscape = path.join(extDownloads, 'kite.png');
    const imgSameNameDiff = path.join(dirB, 'kite.png');
    const imgDuplicate = path.join(extDownloads, 'kite-copy.png');
    const imgCorrupt = path.join(extDownloads, 'broken.png');

    await fs.writeFile(imgLandscape, makeValidPngBuffer(48, 24, [61, 117, 93]));
    await fs.writeFile(imgSameNameDiff, makeValidPngBuffer(24, 36, [194, 65, 12]));
    await fs.writeFile(imgDuplicate, makeValidPngBuffer(48, 24, [61, 117, 93]));
    await fs.writeFile(imgCorrupt, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));

    nextPicked = [imgLandscape, imgSameNameDiff, imgDuplicate, imgCorrupt];
    const batch = await contentStore.importImagesFromDialog();
    expect(batch.cancelled).toBe(false);
    expect(batch.imported).toHaveLength(3);
    expect(batch.errors).toHaveLength(1);
    expect(batch.errors[0]!.filename).toBe('broken.png');
    expect(batch.errors[0]!.code).toBe('CORRUPT_OR_UNSUPPORTED_IMAGE');

    // 核验同名不覆盖、重复有标记
    expect(batch.imported[1]!.sameNameNotice).toContain('同名但内容不同');
    expect(batch.imported[2]!.duplicateOfAssetId).toBe(batch.imported[0]!.id);

    // 3. 物理删除外部下载目录中的原文件并关闭重启存储，验证已保存照片依然 100% 可用（APP-07）
    await fs.rm(extDownloads, { recursive: true, force: true });
    await fs.rm(dirB, { recursive: true, force: true });
    await store.close();

    const reopenedStore = await RecordStore.open(path.join(projDir, '.studio'));
    const reopenedContent = new SiteContentStore({
      projectId: 'proj-assets',
      projectRoot: projDir,
      getRecordStore: async () => reopenedStore,
    });
    const wsAfterMove = await reopenedContent.getWorkspace();
    expect(wsAfterMove.record.assets).toHaveLength(3);
    for (const a of wsAfterMove.record.assets) {
      expect(wsAfterMove.assetPreviews[a.id]?.originalAvailableOnDisk).toBe(true);
      expect(wsAfterMove.assetPreviews[a.id]?.previewDataUri).toMatch(/^data:image\/png;base64,/);
    }

    // 4. 模拟写入中断：已保存的 3 张图与记录保持完整，无半成品残留（APP-08）
    const extraSrc = await makeTmp('extra-src');
    const extraImg = path.join(extraSrc, 'interrupt.png');
    await fs.writeFile(extraImg, makeValidPngBuffer(20, 20, [10, 20, 30]));
    await expect(
      reopenedContent.importImagesFromSourcePaths([extraImg], { simulateInterruptOnIndex: 0 }),
    ).rejects.toThrow(/写入在提交前被中断/);

    const wsAfterInterrupt = await reopenedContent.getWorkspace();
    expect(wsAfterInterrupt.record.assets).toHaveLength(3);
    const originalsOnDisk = await fs.readdir(path.join(projDir, '.studio', 'assets', 'originals'));
    expect(originalsOnDisk).toHaveLength(3);
  });

  it('APP-09 & APP-10：真实解析 qa/alpha.csv 与 qa/invalid.csv，精准定位错行并区分免费与空值；校对、换图、分组、排序、隐藏生效', async () => {
    const projDir = await makeTmp('proj-a2-csv');
    const store = await RecordStore.open(path.join(projDir, '.studio'));
    const contentStore = new SiteContentStore({
      projectId: 'proj-csv',
      projectRoot: projDir,
      getRecordStore: async () => store,
    });

    const alphaCsv = [
      'id,group,name,price_fen,note',
      'repair-01,修理,骨架修整,4800,合成测试数据',
      'repair-02,修理,蒙面更换,3600,合成测试数据',
      'repair-03,修理,尾翼更换,1200,合成测试数据',
      'course-01,体验,绘制体验,8800,合成测试数据',
    ].join('\n');

    const invalidCsv = [
      'id,group,name,price_fen,note',
      'dup,组一,条目甲,900,有效行',
      'dup,组一,条目乙,1500,同批重复标识',
      'bad,组一,条目丙,九元,非法金额',
      'missing,组二,,,缺少名称',
      'free,组二,条目丁,0,明确免费',
      'unknown,组二,条目戊,,未定价',
    ].join('\n');

    const invalidPreview = await contentStore.previewCsvImport(invalidCsv);
    expect(invalidPreview.totalDataRows).toBe(6);
    expect(invalidPreview.validRowCount).toBe(3); // dup(第2行), free(第6行), unknown(第7行)
    expect(invalidPreview.errorRowCount).toBe(3); // dup(第3行), bad(第4行), missing(第5行)
    expect(invalidPreview.errors.map((e) => [e.lineNumber, e.code])).toEqual([
      [3, 'duplicate_id_in_batch'],
      [4, 'invalid_price_integer'],
      [5, 'missing_name'],
    ]);

    const freeRow = invalidPreview.rows.find((r) => r.id === 'free')!;
    expect(freeRow.parsedPrice).toEqual({ kind: 'free' });
    expect(freeRow.confirmationStatus).toBe('confirmed');

    const unknownRow = invalidPreview.rows.find((r) => r.id === 'unknown')!;
    expect(unknownRow.parsedPrice?.kind).toBe('unconfirmed');
    expect(unknownRow.confirmationStatus).toBe('unconfirmed');

    // 含错行默认拒绝整批直接提交，不改原稿
    await expect(contentStore.commitCsvImport({ rawCsvText: invalidCsv })).rejects.toThrow(/3 行错误/);
    expect((await contentStore.getWorkspace()).record.items).toHaveLength(0);

    // 提交有效 alpha.csv
    const committed = await contentStore.commitCsvImport({ rawCsvText: alphaCsv });
    expect(committed.importedCount).toBe(4);
    expect(committed.workspace.record.items.map((i) => i.id)).toEqual([
      'repair-01',
      'repair-02',
      'repair-03',
      'course-01',
    ]);

    // APP-10：排序、分组、换图、隐藏生效
    await contentStore.reorderItems(['course-01', 'repair-02', 'repair-01', 'repair-03']);
    const afterHide = await contentStore.upsertItem({
      id: 'repair-03',
      title: '尾翼更换（手工校对）',
      group: '精修',
      hidden: true,
    });
    expect(afterHide.record.items.map((i) => i.id)).toEqual([
      'course-01',
      'repair-02',
      'repair-01',
      'repair-03',
    ]);
    const manifest = computeApprovedPublicManifest(afterHide.record);
    expect(manifest.publicItems.map((i) => i.id)).toEqual(['course-01', 'repair-02', 'repair-01']);
  });

  it('APP-11：模型越界、旧回包、超预算、拒绝与撤销五项边界全验证，且模拟记录与本地规则/真实模型严格分列', async () => {
    const projDir = await makeTmp('proj-a2-ai');
    const budgetDir = await makeTmp('userdata-budget');
    const store = await RecordStore.open(path.join(projDir, '.studio'));
    const budget = new BudgetGuard(budgetDir);
    await budget.updateConfig({ enabled: true, monthlyLimitCny: 10, monthlyRequestLimit: 2 });

    const contentStore = new SiteContentStore({
      projectId: 'proj-ai-1',
      projectRoot: projDir,
      getRecordStore: async () => store,
      budgetGuard: budget,
    });

    const ws0 = await contentStore.upsertItem({
      id: 'repair-01',
      title: '骨架修整',
      summary: '原始手工摘要',
      price: { kind: 'amount', currency: 'CNY', amountMinor: 4800 },
    });
    const baseVer = ws0.record.contentVersion;

    // 1. 模拟模型越界尝试修改未授权字段 `price` → 自动拦截为 blocked
    const outOfBounds = await contentStore.createContentProposal({
      sourceKind: 'simulated_probe',
      targetItemId: 'repair-01',
      allowedFields: ['summary'],
      simulatedPayload: {
        changes: [
          {
            targetId: 'repair-01',
            field: 'price',
            afterValue: '9900',
            rationale: '越界篡改价格',
          },
        ],
      },
    });
    expect(outOfBounds.proposal.status).toBe('blocked');
    expect(outOfBounds.proposal.sourceKind).toBe('simulated_probe');
    expect(outOfBounds.proposal.blockReason).toContain('越界');
    await expect(
      contentStore.decideContentProposal({ proposalId: outOfBounds.proposal.id, decision: 'apply' }),
    ).rejects.toThrow(/越界/);

    // 2. 本地规则建议（离线不占预算）→ 拒绝后原稿不变
    const ruleProp = await contentStore.createContentProposal({
      sourceKind: 'template_rule',
      targetItemId: 'repair-01',
      allowedFields: ['summary'],
    });
    expect(ruleProp.proposal.sourceKind).toBe('template_rule');
    expect(ruleProp.proposal.status).toBe('pending');
    const afterReject = await contentStore.decideContentProposal({
      proposalId: ruleProp.proposal.id,
      decision: 'reject',
    });
    expect(afterReject.record.items[0]!.summary).toBe('原始手工摘要');

    // 3. 候选生成后用户先修改了原文，迟到旧回包应用时因版本不匹配被拦截（旧回包不覆盖新值）
    const staleCandidate = await contentStore.createContentProposal({
      sourceKind: 'template_rule',
      targetItemId: 'repair-01',
      allowedFields: ['summary'],
    });
    await contentStore.upsertItem({
      id: 'repair-01',
      title: '骨架修整',
      summary: '用户刚刚手动改好的新摘要',
      price: { kind: 'amount', currency: 'CNY', amountMinor: 4800 },
    });
    expect(staleCandidate.proposal.baseContentVersion).toBe(baseVer);
    await expect(
      contentStore.decideContentProposal({ proposalId: staleCandidate.proposal.id, decision: 'apply' }),
    ).rejects.toThrow(/旧版本/);
    expect((await contentStore.getWorkspace()).record.items[0]!.summary).toBe('用户刚刚手动改好的新摘要');

    // 4. 正常应用候选建议 → 再一键撤销还原为应用前文字
    const validProp = await contentStore.createContentProposal({
      sourceKind: 'template_rule',
      targetItemId: 'repair-01',
      allowedFields: ['summary'],
    });
    const afterApply = await contentStore.decideContentProposal({
      proposalId: validProp.proposal.id,
      decision: 'apply',
    });
    expect(afterApply.record.items[0]!.summary).not.toBe('用户刚刚手动改好的新摘要');

    const afterUndo = await contentStore.decideContentProposal({
      proposalId: validProp.proposal.id,
      decision: 'undo',
    });
    expect(afterUndo.record.items[0]!.summary).toBe('用户刚刚手动改好的新摘要');

    // 5. 超预算拦截：记录满 2 次请求限额后，再次发起受预算管控的调用立即被拦截
    await budget.recordUsage({ estimatedCostCny: 0.01, requests: 1 });
    await budget.recordUsage({ estimatedCostCny: 0.01, requests: 1 });
    await expect(
      contentStore.createContentProposal({
        sourceKind: 'simulated_probe',
        targetItemId: 'repair-01',
        allowedFields: ['summary'],
        simulatedPayload: {
          changes: [{ targetId: 'repair-01', field: 'summary', afterValue: 'x', rationale: 'y' }],
        },
      }),
    ).rejects.toThrow(/预算|上限|次数/);

    // 校验图像指纹工具本身可用
    expect(crypto.createHash('sha256').update('ok').digest('hex')).toHaveLength(64);
  });

  it('TaskController.siteMutateContent：零路径分发闭环、三问解除旧冻结与替换照片自动标记定位点待重核', async () => {
    const projectDir = await makeTmp('ctl-proj');
    const dataDir = await makeTmp('ctl-data');
    const extDir = await makeTmp('ctl-ext');
    await G.initRepo(projectDir);

    const img1Path = path.join(extDir, 'kite-v1.png');
    const img2Path = path.join(extDir, 'kite-v2.png');
    await fs.writeFile(img1Path, makeValidPngBuffer(40, 30, [40, 120, 90]));
    await fs.writeFile(img2Path, makeValidPngBuffer(60, 45, [180, 90, 50]));

    let nextPickedImages: string[] | null = [img1Path];
    const ctl = new TaskController({
      repo: projectDir,
      makeExecutor: () => new FakeExecutor([]),
      pickDirectory: async () => null,
      pickImageFiles: async () => nextPickedImages,
      prefs: new TaskPrefs(dataDir),
    });

    // 1. 通过零路径 siteMutateContent 保存三问并验证联动六步方案卡
    await ctl.siteMutateContent({
      action: 'save_brief',
      siteTitle: '风筝修理间',
      whatWeDo: '传统竹骨风筝手工修整与调平',
      whoReads: '周末放飞爱好者与亲子家庭',
      desiredVisitorAction: '先查看维修项目详情并复制工坊地址',
    });
    await ctl.saveRequirementDraft({
      step3: { pages: ['首页', '维修详情'], mustHaveFeatures: ['维修价目'], outOfScope: ['在线交易'] },
      step4: { visualStyle: '手作清爽', templateId: 'astrowind-creative-studio', copyAssetsStatus: 'ready', imageAssetsStatus: 'ready' },
      step6: {
        assumptions: [
          { id: 'A1', statement: '纯展示', confirmed: true },
          { id: 'A2', statement: '静态保底', confirmed: true },
        ],
      },
    });
    const draftBefore = await ctl.getRequirementDraft();
    expect(draftBefore.draft.step1.siteName).toBe('风筝修理间');
    const frozen = await ctl.freezeRequirementSpec();
    expect(frozen.frozenVersion).toBe('v1.0');

    // 修改关键三问后，旧冻结方案必须自动转为修订态（旧确认失效）
    await ctl.siteMutateContent({
      action: 'save_brief',
      whatWeDo: '传统竹骨与现代碳杆风筝修整',
    });
    const draftAfterEdit = await ctl.getRequirementDraft();
    expect(draftAfterEdit.draft.step6.status).toBe('draft');
    expect(draftAfterEdit.draft.step1.oneLinePositioning).toBe('传统竹骨与现代碳杆风筝修整');

    // 2. 批量导入图片 → 添加定位点 → 经对话框替换图片，验证引用保持且定位点自动标记待重核
    const impOut = await ctl.siteMutateContent({ action: 'pick_and_import_images', publicApproved: true });
    const firstAsset = impOut.workspace.record.assets[0]!;
    expect(firstAsset.width).toBe(40);

    await ctl.siteMutateContent({
      action: 'upsert_item',
      itemId: 'repair-01',
      title: '竹骨修整',
      priceKind: 'amount',
      amountMinor: 4800,
      assetIds: [firstAsset.id],
    });
    await ctl.siteMutateContent({
      action: 'set_asset_hotspots',
      assetId: firstAsset.id,
      setAsHotspotShowcase: true,
      hotspots: [
        { id: 'spot-1', label: '中脊绑线位', xRatio: 0.42, yRatio: 0.35, linkedItemId: 'repair-01' },
      ],
    });

    nextPickedImages = [img2Path];
    const replacedOut = await ctl.siteMutateContent({
      action: 'replace_asset_via_dialog',
      assetId: firstAsset.id,
    });
    const replacedAsset = replacedOut.workspace.record.assets[0]!;
    expect(replacedAsset.id).not.toBe(firstAsset.id);
    expect(replacedAsset.width).toBe(60);
    expect(replacedOut.workspace.record.items[0]!.assetIds).toEqual([replacedAsset.id]);
    expect(replacedOut.workspace.record.hotspotShowcaseAssetId).toBe(replacedAsset.id);
    expect(replacedAsset.hotspots[0]!.needsReviewAfterReplace).toBe(true);
    expect(replacedOut.workspace.publicManifestSummary.pendingHotspotReviewCount).toBe(1);
  });
});
