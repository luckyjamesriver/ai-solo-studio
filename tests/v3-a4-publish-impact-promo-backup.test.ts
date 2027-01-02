import { afterEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { TaskPrefs } from '../src/core/app/prefs.js';
import { TaskController } from '../src/core/app/task-controller.js';
import { FakeExecutor } from '../src/core/executor/adapters/fake.js';
import * as G from '../src/core/git/git.js';
import { PublishForbiddenError } from '../src/core/novice/publish-store.js';
import { inspectDeterministicZip } from '../src/core/novice/static-zip.js';
import { RecordStore } from '../src/core/persistence/index.js';
import { testSandboxRunner } from './helpers.js';

const tmpDirs: string[] = [];
async function makeTmp(prefix: string): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `aiss-v3-a4-${prefix}-`)));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await RecordStore.closeAll().catch(() => undefined);
  for (const d of tmpDirs.splice(0)) {
    await fs.rm(d, { recursive: true, force: true }).catch(() => undefined);
  }
});

function makePngWithPrivateComment(
  width: number,
  height: number,
  rgb: [number, number, number],
  privateComment: string,
): Buffer {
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
    for (let x = 0; x < width; x++) {
      raw[row + 1 + x * 3] = rgb[0];
      raw[row + 1 + x * 3 + 1] = rgb[1];
      raw[row + 1 + x * 3 + 2] = rgb[2];
    }
  }
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('tEXt', Buffer.from(`Comment\0${privateComment}`, 'utf8')),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function completeDemo3Acceptance(ctl: TaskController) {
  await ctl.demoBootstrap({ stage: 'demo_3_candidate' });
  const afterMachine = await ctl.demoRunAcceptance({ mode: 'machine_only' });
  expect(afterMachine.acceptance.machineTrack.status).toBe('passed');
  const full = await ctl.demoRunAcceptance({
    mode: 'user_only',
    expectedCommitSha: afterMachine.currentCommitSha,
    expectedStage: 'demo_3_candidate',
    userConfirmations: {
      layoutResponsive: true,
      coreFlow: true,
      copyAndAssets: true,
      annotationsResolved: true,
    },
  });
  expect(full.acceptance.publishUnlocked).toBe(true);
  return full;
}

describe('AISS-APP-V3 A4：公开清单交集导出、私有草稿与原图指纹防泄漏、改价影响、双渠道草稿、三档恢复与私有备份', () => {
  it('APP-38 / APP-39 / APP-40：缺联系说明如实阻断、已提交私有草稿 AISS_PRIVATE_ONLY_61DQ 与原图指纹零泄漏、取消不损旧包、内容或图片修改使旧预检立即失效', async () => {
    const repoDir = await makeTmp('repo-a4');
    const dataDir = await makeTmp('data-a4');
    const outDir = await makeTmp('out-a4');
    const extDir = await makeTmp('ext-a4');
    await G.initRepo(repoDir);

    const publicOrigBuf = makePngWithPrivateComment(80, 60, [50, 120, 90], 'PUBLIC_ORIG_CAMERA_SN_8801');
    const privateOrigBuf = makePngWithPrivateComment(80, 60, [180, 40, 40], 'PRIVATE_DRAFT_PHOTO_SN_9999');
    const publicOrigSha = crypto.createHash('sha256').update(publicOrigBuf).digest('hex');
    const privateOrigSha = crypto.createHash('sha256').update(privateOrigBuf).digest('hex');

    const pubImgPath = path.join(extDir, 'public-kite.png');
    const privImgPath = path.join(extDir, 'private-draft.png');
    await fs.writeFile(pubImgPath, publicOrigBuf);
    await fs.writeFile(privImgPath, privateOrigBuf);

    let nextPickedImages: string[] = [pubImgPath];
    let nextZipTarget: string | null = path.join(outDir, 'release-1.zip');

    const ctl = new TaskController({
      repo: repoDir,
      makeExecutor: () => {
        const ex = new FakeExecutor([{ do: 'exit', code: 0 }]);
        (ex as unknown as { sandboxRunner: unknown }).sandboxRunner = testSandboxRunner();
        return ex;
      },
      fallbackSandboxRunner: testSandboxRunner(),
      pickDirectory: async () => null,
      pickImageFiles: async () => nextPickedImages,
      pickZipSavePath: async () => nextZipTarget,
      prefs: new TaskPrefs(dataDir),
    });

    // 1. 先构造开启了公开联系区块但未填写联系说明的草稿，验证 APP-38 缺项如实阻断
    await ctl.siteMutateContent({
      action: 'save_brief',
      siteTitle: '风筝修理间',
      whatWeDo: '风筝骨架修整与伞布拼补',
      whoReads: '风筝爱好者',
      desiredVisitorAction: '查看维修明细',
      showPublicContactSection: true,
      publicContactNotice: '',
      unconfirmedFacts: [
        { id: 'fact-unconf', label: '内部未定折扣', draftNote: 'UNCONFIRMED_SECRET_DISCOUNT_4411', confirmed: false },
      ],
    });
    await ctl.saveRequirementDraft({
      step2: { contactFormEnabled: false },
      step3: { pages: ['首页', '详情'], mustHaveFeatures: ['维修清单'], outOfScope: ['在线支付'] },
      step4: { visualStyle: '清爽', templateId: 'astrowind-creative-studio', copyAssetsStatus: 'ready', imageAssetsStatus: 'ready' },
      step6: {
        assumptions: [
          { id: 'A1', statement: '纯展示', confirmed: true },
          { id: 'A2', statement: '静态保底', confirmed: true },
        ],
      },
    });
    await ctl.freezeRequirementSpec();

    const impPub = await ctl.siteMutateContent({ action: 'pick_and_import_images', publicApproved: true });
    const pubAssetId = impPub.workspace.record.assets[0]!.id;

    nextPickedImages = [privImgPath];
    const impPriv = await ctl.siteMutateContent({ action: 'pick_and_import_images', publicApproved: false });
    const privAssetId = impPriv.workspace.record.assets[1]!.id;

    await ctl.siteMutateContent({
      action: 'upsert_item',
      itemId: 'repair-01',
      title: '骨架修整',
      summary: '更换折断竹骨',
      body: '骨架修整完整工艺流程说明。',
      priceKind: 'amount',
      amountMinor: 4800,
      assetIds: [pubAssetId],
      hasDetailPage: true,
      visibility: 'public',
    });

    // 写入带唯一标记的私有草稿条目 + 绑定未授权私有照片
    await ctl.siteMutateContent({
      action: 'upsert_item',
      itemId: 'draft-secret',
      title: '晚云草稿 8KR3',
      summary: 'AISS_PRIVATE_ONLY_61DQ',
      body: '内部成本底价备忘 AISS_PRIVATE_ONLY_61DQ 绝不公开',
      priceKind: 'unconfirmed',
      assetIds: [privAssetId],
      hasDetailPage: true,
      visibility: 'private_draft',
    });

    // 额外反例：模拟仓库历史中甚至已经提交了一个含私有草稿字样的静态网页文件 `drafts/committed-private.html`！
    await fs.mkdir(path.join(repoDir, 'drafts'), { recursive: true });
    await fs.writeFile(
      path.join(repoDir, 'drafts', 'committed-private.html'),
      '<!doctype html><html lang="zh-CN"><body><p>AISS_PRIVATE_ONLY_61DQ</p></body></html>',
      'utf8',
    );
    await G.commitPaths(repoDir, ['drafts/committed-private.html'], 'committed private draft html');

    await completeDemo3Acceptance(ctl);

    // 验证 APP-38：缺公开联系说明时，预检与导出均被诚实阻断，不编造联系方式
    const blockedPf = await ctl.publishRunPreflight();
    expect(blockedPf.preflight.status).toBe('blocked');
    expect(blockedPf.preflight.blockingReasons.join('；')).toContain('尚未填写已核实的联系方式');
    await expect(ctl.publishExportStaticZip()).rejects.toThrow(PublishForbiddenError);

    // 补齐真实联系说明或关闭未核实联系区后重新生成并验收
    await ctl.siteMutateContent({
      action: 'save_brief',
      showPublicContactSection: true,
      publicContactNotice: '周六下午请至柳林河岸工坊 3 号木门当面咨询。',
    });
    // save_brief 触发了方案卡修订态，重新确认冻结并完成 Demo 3 验收
    await ctl.freezeRequirementSpec();
    await completeDemo3Acceptance(ctl);

    const readyPf = await ctl.publishRunPreflight();
    expect(readyPf.preflight.status).toBe('ready');

    // 2. 正常导出第一版 ZIP 并解包逐项核验 APP-39（清单交集 + 零私有字样 + 零原图指纹泄漏）
    const exp1 = await ctl.publishExportStaticZip();
    expect(exp1.cancelled).toBe(false);
    expect(exp1.release?.releaseTag).toBe('release-v1.0-1');

    const zip1Bytes = await fs.readFile(path.join(outDir, 'release-1.zip'));
    const zip1Entries = inspectDeterministicZip(zip1Bytes);
    const zip1Paths = zip1Entries.map((e) => e.relativePath);

    expect(zip1Paths).toContain('index.html');
    expect(zip1Paths).toContain('details/repair-01.html');
    expect(zip1Paths).toContain('404.html');
    expect(zip1Paths).not.toContain('drafts/committed-private.html');
    expect(zip1Paths).not.toContain('details/draft-secret.html');

    for (const entry of zip1Entries) {
      const sha = crypto.createHash('sha256').update(entry.content).digest('hex');
      expect(sha, `${entry.relativePath} 不得等于公开发布图的未脱敏原图指纹`).not.toBe(publicOrigSha);
      expect(sha, `${entry.relativePath} 不得等于私有图片指纹`).not.toBe(privateOrigSha);

      const asText = entry.content.toString('utf8');
      expect(asText).not.toContain('AISS_PRIVATE_ONLY_61DQ');
      expect(asText).not.toContain('晚云草稿 8KR3');
      expect(asText).not.toContain('UNCONFIRMED_SECRET_DISCOUNT_4411');
      expect(asText).not.toContain('PUBLIC_ORIG_CAMERA_SN_8801');
      expect(asText).not.toContain('PRIVATE_DRAFT_PHOTO_SN_9999');
    }

    // 3. APP-38：取消第二次导出不破坏已有旧压缩包和已发 Tag
    nextZipTarget = null;
    const cancelledExp = await ctl.publishExportStaticZip();
    expect(cancelledExp.cancelled).toBe(true);
    const zip1AfterCancel = await fs.readFile(path.join(outDir, 'release-1.zip'));
    expect(zip1AfterCancel.equals(zip1Bytes)).toBe(true);
    expect((await ctl.publishGetState()).releaseTags).toEqual(['release-v1.0-1']);

    // 4. APP-40：预检通过后修改一处正文（尚未刷新预览），旧确认与旧预检立即失效，直接导出必须被阻断！
    nextZipTarget = path.join(outDir, 'should-block.zip');
    await ctl.siteMutateContent({
      action: 'upsert_item',
      itemId: 'repair-01',
      title: '骨架修整',
      summary: '预检通过后刚改过的一句新说明',
      priceKind: 'amount',
      amountMinor: 4800,
    });
    const stalePubState = await ctl.publishGetState();
    expect(stalePubState.publishUnlocked).toBe(false);
    expect(stalePubState.lastPreflight).toBeNull();
    await expect(ctl.publishExportStaticZip()).rejects.toThrow(PublishForbiddenError);
  });

  it('APP-35 / APP-36 / APP-37 / APP-41：单次改价影响清单（保留手改稿与历史包）、双渠道草稿诚实状态、三档恢复差异与脱敏私有备份跨项目恢复演练', async () => {
    const repoA = await makeTmp('repo-impact-a');
    const repoB = await makeTmp('repo-restore-b');
    const dataDir = await makeTmp('data-impact');
    const outDir = await makeTmp('out-impact');
    const extDir = await makeTmp('ext-impact');
    await G.initRepo(repoA);
    await G.initRepo(repoB);

    const imgBuf = makePngWithPrivateComment(64, 48, [60, 100, 140], 'BACKUP_ORIG_PHOTO');
    const imgPath = path.join(extDir, 'studio-work.png');
    await fs.writeFile(imgPath, imgBuf);

    const releaseZipPath = path.join(outDir, 'v1-published.zip');
    const backupZipPath = path.join(outDir, 'sanitized-private-backup.zip');

    const makeCtl = (repo: string) =>
      new TaskController({
        repo,
        makeExecutor: () => {
          const ex = new FakeExecutor([{ do: 'exit', code: 0 }]);
          (ex as unknown as { sandboxRunner: unknown }).sandboxRunner = testSandboxRunner();
          return ex;
        },
        fallbackSandboxRunner: testSandboxRunner(),
        pickDirectory: async () => null,
        pickImageFiles: async () => [imgPath],
        pickZipSavePath: async () => releaseZipPath,
        pickBackupSavePath: async () => backupZipPath,
        pickBackupOpenPath: async () => backupZipPath,
        prefs: new TaskPrefs(dataDir),
      });

    const ctlA = makeCtl(repoA);
    await ctlA.siteMutateContent({
      action: 'save_brief',
      siteTitle: '风筝修理间',
      whatWeDo: '手工修整风筝与亲子体验课',
      whoReads: '周末放飞家庭',
      desiredVisitorAction: '查看价目与课程说明',
    });
    await ctlA.saveRequirementDraft({
      step2: { contactFormEnabled: false },
      step3: { pages: ['首页', '详情'], mustHaveFeatures: ['价目'], outOfScope: ['支付'] },
      step4: { visualStyle: '清爽', templateId: 'astrowind-creative-studio', copyAssetsStatus: 'ready', imageAssetsStatus: 'ready' },
      step6: {
        assumptions: [
          { id: 'A1', statement: '纯展示', confirmed: true },
          { id: 'A2', statement: '静态保底', confirmed: true },
        ],
      },
    });
    await ctlA.freezeRequirementSpec();

    const imp = await ctlA.siteMutateContent({ action: 'pick_and_import_images', publicApproved: true });
    const assetId = imp.workspace.record.assets[0]!.id;

    await ctlA.siteMutateContent({
      action: 'upsert_item',
      itemId: 'repair-01',
      title: '骨架修整',
      summary: '传统竹骨校平',
      priceKind: 'amount',
      amountMinor: 4800,
      assetIds: [assetId],
      hasDetailPage: true,
    });
    await ctlA.siteMutateContent({
      action: 'upsert_item',
      itemId: 'priv-memo',
      title: '内部备忘',
      summary: 'PRIVATE_MEMO_DO_NOT_PROMOTE',
      visibility: 'private_draft',
    });

    // 先导出一版历史发布包（锁定旧价 48 元）
    await completeDemo3Acceptance(ctlA);
    await ctlA.publishExportStaticZip();
    const historicalZipBytes = await fs.readFile(releaseZipPath);

    // APP-36：生成两种渠道草稿（小红书图文 + 公众号导读），验证不含私有草稿、不编造网址、不标“已发”
    const withPromos = await ctlA.siteMutateContent({ action: 'generate_promo_drafts' });
    expect(withPromos.workspace.record.promotionDrafts).toHaveLength(2);
    for (const draft of withPromos.workspace.record.promotionDrafts) {
      expect(draft.status).toBe('internal_draft');
      expect(draft.honestLinkNote).toContain('尚未公网发布');
      expect(draft.body).not.toContain('PRIVATE_MEMO_DO_NOT_PROMOTE');
      expect(draft.body).not.toMatch(/https?:\/\//);
    }

    // 人工编辑小红书草稿
    await ctlA.siteMutateContent({
      action: 'save_promo_draft',
      channel: 'xiaohongshu_note',
      headline: '手改版小红书标题：周末修风筝指南',
      body: '我亲手写的文案：骨架修整目前还是 48 元一次，欢迎周六来河岸工坊。',
      markReadyToCopy: true,
    });

    // APP-35：单次把 repair-01 价格从 4800 分（48 元）改为 5600 分（56 元）
    const afterPriceEdit = await ctlA.siteMutateContent({
      action: 'upsert_item',
      itemId: 'repair-01',
      title: '骨架修整',
      summary: '传统竹骨校平',
      priceKind: 'amount',
      amountMinor: 5600,
      assetIds: [assetId],
      hasDetailPage: true,
    });

    const impacts = afterPriceEdit.workspace.record.lastChangeImpacts;
    expect(impacts.some((i) => i.targetKind === 'managed_page' && i.effectSummary.includes('56 元'))).toBe(true);
    expect(impacts.some((i) => i.targetKind === 'detail_page')).toBe(true);
    expect(
      impacts.some((i) => i.targetKind === 'promotion_draft_conflict' && i.label.includes('人工修改稿')),
    ).toBe(true);
    expect(
      impacts.some((i) => i.targetKind === 'published_release_immutable' && i.targetId === 'release-v1.0-1'),
    ).toBe(true);

    // 验证手改小红书草稿正文未被静默覆盖，且已挂上冲突提醒；历史已导出 ZIP 字节分毫不差（仍为 48 元）
    const xhsDraft = afterPriceEdit.workspace.record.promotionDrafts.find(
      (d) => d.channel === 'xiaohongshu_note',
    )!;
    expect(xhsDraft.body).toContain('48 元一次');
    expect(xhsDraft.staleImpactNotice).toContain('56 元');
    const historicalEntries = inspectDeterministicZip(await fs.readFile(releaseZipPath));
    const histIndex = historicalEntries.find((e) => e.relativePath === 'index.html')!.content.toString('utf8');
    expect(histIndex).toContain('48 元');
    expect(histIndex).not.toContain('56 元');
    expect((await fs.readFile(releaseZipPath)).equals(historicalZipBytes)).toBe(true);

    // APP-37：验证三档范围精确恢复
    // ① 切换布局为 content_first 后执行「只恢复版式（restore_layout_only）」：版式回到 action_first，但新价格 5600 分保留不变！
    await ctlA.siteMutateContent({
      action: 'set_layout_and_actions',
      layoutVariant: 'content_first',
    });
    const afterLayoutOnlyRestore = await ctlA.siteMutateContent({
      action: 'restore_by_scope',
      restoreScope: 'restore_layout_only',
    });
    expect(afterLayoutOnlyRestore.workspace.record.layoutVariant).toBe('action_first');
    expect(
      afterLayoutOnlyRestore.workspace.record.items.find((i) => i.id === 'repair-01')!.price,
    ).toEqual({ kind: 'amount', currency: 'CNY', amountMinor: 5600 });

    // ② 再改一次标题后执行「撤销本次修改（undo_last_edit）」：只撤销刚改的标题，价格仍为 5600
    await ctlA.siteMutateContent({
      action: 'upsert_item',
      itemId: 'repair-01',
      title: '临时误改标题',
      priceKind: 'amount',
      amountMinor: 5600,
    });
    const afterUndoLast = await ctlA.siteMutateContent({
      action: 'restore_by_scope',
      restoreScope: 'undo_last_edit',
    });
    expect(afterUndoLast.workspace.record.items.find((i) => i.id === 'repair-01')!.title).toBe('骨架修整');
    expect(afterUndoLast.workspace.record.items.find((i) => i.id === 'repair-01')!.price).toEqual({
      kind: 'amount',
      currency: 'CNY',
      amountMinor: 5600,
    });

    // APP-41：导出脱敏私有项目备份包（含私有草稿与照片原件，严格排除任何密钥、会话与留言），并在全新空白项目 B 恢复后继续编辑
    const backupOut = await ctlA.siteMutateContent({ action: 'export_sanitized_backup' });
    expect(backupOut.cancelled).toBe(false);
    const backupZipBuf = await fs.readFile(backupZipPath);
    const backupEntries = inspectDeterministicZip(backupZipBuf);
    const manifestJson = backupEntries
      .find((e) => e.relativePath === 'aiss-backup-v3.json')!
      .content.toString('utf8');
    expect(manifestJson).toContain('"excludesSecretsAndSessions": true');
    expect(manifestJson).not.toMatch(/cipherB64|apiKey|cloudflare|token/i);
    // 私有草稿保留在私有备份包中以便换机续写
    expect(manifestJson).toContain('PRIVATE_MEMO_DO_NOT_PROMOTE');

    const ctlB = makeCtl(repoB);
    const restoredB = await ctlB.siteMutateContent({ action: 'restore_sanitized_backup' });
    expect(restoredB.cancelled).toBe(false);
    expect(restoredB.restoredSummary?.restoredItemCount).toBe(2);
    expect(restoredB.restoredSummary?.restoredAssetCount).toBe(1);

    // 验证在恢复后的新项目 B 中立即可继续编辑并读取照片原件
    const editedInB = await ctlB.siteMutateContent({
      action: 'upsert_item',
      itemId: 'repair-01',
      title: '恢复后继续编辑的骨架修整',
      priceKind: 'amount',
      amountMinor: 5800,
    });
    expect(editedInB.workspace.record.items.find((i) => i.id === 'repair-01')!.title).toBe(
      '恢复后继续编辑的骨架修整',
    );
    expect(editedInB.workspace.assetPreviews[assetId]?.originalAvailableOnDisk).toBe(true);
  });
});
