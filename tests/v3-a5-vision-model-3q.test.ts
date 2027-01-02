import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { TaskPrefs } from '../src/core/app/prefs.js';
import { TaskController } from '../src/core/app/task-controller.js';
import { supportsVisionRecognition } from '../src/core/env/runtime-tiers.js';
import { FakeExecutor } from '../src/core/executor/adapters/fake.js';
import { callProviderModel } from '../src/core/executor/api/client.js';
import * as G from '../src/core/git/git.js';
import { computeApprovedPublicManifest } from '../src/core/novice/content-schema.js';
import { SiteContentStore } from '../src/core/novice/content-store.js';
import { DemoStore } from '../src/core/novice/demo-store.js';
import { runApprovedResponsiveAuditTool } from '../src/core/novice/inspiration-engine.js';
import {
  GlobalInspirationStore,
  ProjectInspirationStore,
} from '../src/core/novice/inspiration-store.js';
import { RequirementsStore } from '../src/core/novice/requirements-store.js';
import { RecordStore } from '../src/core/persistence/index.js';
import {
  AssetValidationError,
  buildSanitizedPublicImageBuffer,
  inspectImageBuffer,
  sampleImageRegionVisuals,
} from '../src/core/persistence/project-assets.js';

const tmpDirs: string[] = [];
async function makeTmp(prefix: string): Promise<string> {
  const dir = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), `aiss-v3-a5-${prefix}-`)),
  );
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
  ihdr[8] = 8;
  ihdr[9] = 2;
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
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

describe('AISS-APP-V3 A5 增补：多模态识图核对（APP-47）、真实模型设计消化反驳重排（APP-50）与三问直达冻结闭环', () => {
  it('多模态协议编码：openai_compat / anthropic / gemini 正确序列化图片载荷，纯文本调用保持原字符串结构', async () => {
    const captured: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      captured.push({ url, body });
      if (url.includes('generateContent')) {
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] }),
          { status: 200 },
        );
      }
      if (url.includes('/messages')) {
        return new Response(
          JSON.stringify({ content: [{ type: 'text', text: '{"ok":true}' }] }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }),
        { status: 200 },
      );
    };

    // 1. 纯文本 OpenAI 兼容（如 DeepSeek）保持 string content
    await callProviderModel({
      protocol: 'openai_compat',
      endpoint: 'https://api.example.test/v1',
      model: 'deepseek-chat',
      secret: 'test-token',
      messages: [{ role: 'user', content: '你好' }],
      fetchImpl: fakeFetch,
    });
    const textMsg = (captured[0]!.body.messages as Array<Record<string, unknown>>)[0]!;
    expect(textMsg.content).toBe('你好');

    // 2. 多模态 OpenAI 兼容（image_url）
    await callProviderModel({
      protocol: 'openai_compat',
      endpoint: 'https://api.example.test/v1',
      model: 'gpt-4o-mini',
      secret: 'test-token',
      messages: [
        {
          role: 'user',
          content: '提取价目表',
          images: [{ mimeType: 'image/png', base64Data: 'QUJD' }],
        },
      ],
      fetchImpl: fakeFetch,
    });
    const oaiVisionParts = (captured[1]!.body.messages as Array<Record<string, unknown>>)[0]!
      .content as Array<Record<string, unknown>>;
    expect(Array.isArray(oaiVisionParts)).toBe(true);
    expect(oaiVisionParts[1]).toEqual({
      type: 'image_url',
      image_url: { url: 'data:image/png;base64,QUJD' },
    });

    // 3. 多模态 Anthropic（base64 image block）
    await callProviderModel({
      protocol: 'anthropic',
      endpoint: 'https://api.anthropic.example/v1',
      model: 'claude-3-5-sonnet',
      secret: 'test-token',
      messages: [
        {
          role: 'user',
          content: '提取价目表',
          images: [{ mimeType: 'image/jpeg', base64Data: 'REVG' }],
        },
      ],
      fetchImpl: fakeFetch,
    });
    const claudeParts = (captured[2]!.body.messages as Array<Record<string, unknown>>)[0]!
      .content as Array<Record<string, unknown>>;
    expect(claudeParts[0]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data: 'REVG' },
    });

    // 4. 多模态 Gemini（inlineData）
    await callProviderModel({
      protocol: 'gemini',
      endpoint: 'https://generativelanguage.example/v1beta',
      model: 'gemini-2.5-flash',
      secret: 'test-token',
      messages: [
        {
          role: 'user',
          content: '提取价目表',
          images: [{ mimeType: 'image/png', base64Data: 'R0hJ' }],
        },
      ],
      fetchImpl: fakeFetch,
    });
    const gemParts = (captured[3]!.body.contents as Array<{ parts: unknown[] }>)[0]!.parts;
    expect(gemParts).toEqual([
      { text: '提取价目表' },
      { inlineData: { mimeType: 'image/png', data: 'R0hJ' } },
    ]);
  });

  it('APP-47：图片识别候选必须经人工核对才入库，并精确输出原样准确、错项修正、漏项补录与误识剔除报告', async () => {
    const projDir = await makeTmp('proj-app47');
    const extDir = await makeTmp('ext-app47');
    const boardPng = path.join(extDir, 'price-board.png');
    await fs.writeFile(boardPng, makeValidPngBuffer(120, 90, [210, 195, 175]));

    const store = await RecordStore.open(path.join(projDir, '.studio'));

    // 反向探针：未连接多模态模型时诚实报错，绝不伪造 OCR 结果
    const noVisionStore = new SiteContentStore({
      projectId: 'proj-47-novision',
      projectRoot: projDir,
      getRecordStore: async () => store,
      pickImageFiles: async () => [boardPng],
    });
    const imported = await noVisionStore.executeMutation({
      action: 'pick_and_import_images',
      publicApproved: true,
    });
    const assetId = imported.workspace.record.assets[0]!.id;
    await expect(
      noVisionStore.executeMutation({ action: 'extract_vision_candidates', assetId }),
    ).rejects.toThrow(/多模态/);

    // 连接多模态提取器：返回 1 条准确、1 条价格错识（999）、1 条噪点多认，且漏认了「尾翼更换 12 元」
    let receivedImageBase64Len = 0;
    const visionStore = new SiteContentStore({
      projectId: 'proj-47-vision',
      projectRoot: projDir,
      getRecordStore: async () => store,
      invokeVisionModel: async ({ image }) => {
        receivedImageBase64Len = image.base64Data.length;
        return {
          modelLabel: 'VisionTest · gemini-2.5-flash',
          rawJson: JSON.stringify({
            candidates: [
              { title: '骨架修整', group: '修理', priceYuan: '48', summary: '传统竹骨调平' },
              { title: '蒙面更换', group: '修理', priceYuan: '999', summary: '识别有误的高价' },
              { title: '墙面反光噪点字', group: '', priceYuan: '', summary: '误识非价目文字' },
            ],
          }),
        };
      },
    });

    const extracted = await visionStore.executeMutation({
      action: 'extract_vision_candidates',
      assetId,
    });
    expect(receivedImageBase64Len).toBeGreaterThan(40);
    // 人工核对前正式条目仍为 0（严禁未经核对自动入库）
    expect(extracted.workspace.record.items.length).toBe(0);
    expect(extracted.visionBatch?.candidates.length).toBe(3);

    const committed = await visionStore.executeMutation({
      action: 'commit_vision_proofread',
      batchId: extracted.visionBatch!.batchId,
      verifiedRows: [
        {
          rowId: 'vrow-1',
          decision: 'accept',
          title: '骨架修整',
          group: '修理',
          rawPriceYuan: '48',
          summary: '传统竹骨调平',
        },
        {
          rowId: 'vrow-2',
          decision: 'accept',
          title: '蒙面更换',
          group: '修理',
          rawPriceYuan: '36',
          summary: '手工宣纸蒙面更换',
        },
        {
          rowId: 'vrow-3',
          decision: 'discard',
          title: '墙面反光噪点字',
        },
        {
          decision: 'added_missed',
          title: '尾翼更换',
          group: '修理',
          rawPriceYuan: '12',
          summary: '补齐平衡尾翼',
        },
      ],
    });

    expect(committed.visionReport).toBeDefined();
    expect(committed.visionReport!.extractedCount).toBe(3);
    expect(committed.visionReport!.exactAcceptedCount).toBe(1);
    expect(committed.visionReport!.correctedWrongItems.length).toBe(1);
    expect(committed.visionReport!.correctedWrongItems[0]).toContain('999→36');
    expect(committed.visionReport!.addedMissedItems).toEqual(['尾翼更换（模型漏认，人工补录）']);
    expect(committed.visionReport!.discardedExtraItems.length).toBe(1);
    expect(committed.workspace.record.items.map((i) => [i.title, i.price])).toEqual([
      ['骨架修整', { kind: 'amount', currency: 'CNY', amountMinor: 4800 }],
      ['蒙面更换', { kind: 'amount', currency: 'CNY', amountMinor: 3600 }],
      ['尾翼更换', { kind: 'amount', currency: 'CNY', amountMinor: 1200 }],
    ]);
  });

  it('APP-50：真实模型消化未见过的设计资料与反驳重排，与本地规则试排严格分开记录且遵守用色锁与对比度门禁', async () => {
    const dataDir = await makeTmp('global-insp-50');
    const projA = await makeTmp('proj-a-50');
    const projB = await makeTmp('proj-b-50');
    const storeA = await RecordStore.open(path.join(projA, '.studio'));
    const storeB = await RecordStore.open(path.join(projB, '.studio'));

    const globalStore = new GlobalInspirationStore({ dataDir });
    const contentA = new SiteContentStore({
      projectId: 'proj-a',
      projectRoot: projA,
      getRecordStore: async () => storeA,
    });
    await contentA.saveBriefQuestions({
      siteTitle: '竹骨风筝坊',
      whatWeDo: '手工风筝修缮与小班课',
    });
    await contentA.upsertItem({
      id: 'item-1',
      title: '骨架修整',
      summary: '锁定的本人摘要',
      body: '锁定的本人正文',
      price: { kind: 'amount', currency: 'CNY', amountMinor: 4800 },
    });

    const promptsSeen: string[] = [];
    const inspA = new ProjectInspirationStore({
      projectId: 'proj-a',
      projectRoot: projA,
      getRecordStore: async () => storeA,
      globalStore,
      siteContentStore: contentA,
      invokeTextModel: async ({ userPrompt }) => {
        promptsSeen.push(userPrompt);
        const payload = JSON.parse(userPrompt) as { userRebuttal?: string };
        if (payload.userRebuttal) {
          return {
            modelLabel: 'DeepSeek · deepseek-chat（deepseek-chat）',
            rawJson: JSON.stringify({
              summaryTitle: '器物展签式舒展留白版',
              spacingScale: 'airy',
              headingHierarchy: 'calm',
              cardImageRatio: '4:3',
              motionIntensity: 'none',
              layoutVariant: 'content_first',
              customPalette: {
                background: '#FFFDF9',
                surface: '#F6F2EA',
                accent: '#993322',
                text: '#1F2328',
              },
              changedFactsNote: '回应反驳：取消高对比促销大标题，改为温和字阶与舒展留白',
              tradeoffCostNote: '首屏更安静，需向下轻滑半屏查看完整列表',
            }),
          };
        }
        return {
          modelLabel: 'DeepSeek · deepseek-chat（deepseek-chat）',
          rawJson: JSON.stringify({
            summaryTitle: '首屏强对比直达价目版',
            spacingScale: 'compact',
            headingHierarchy: 'bold_contrast',
            cardImageRatio: '16:10',
            motionIntensity: 'subtle',
            layoutVariant: 'action_first',
            customPalette: null,
            changedFactsNote: '首版模型建议采用紧凑强对比标题突出行动入口',
            tradeoffCostNote: '信息密度较高，留白较少',
          }),
        };
      },
    });

    // 1. 先跑一条本地规则试排，验证来源标识严格分开
    const ruleRes = await inspA.executeProjectMutation({
      action: 'run_principle_digest',
      principleText: '保持克制阅读层级',
    });
    expect(ruleRes.trial?.recommendationOrigin ?? 'local_rule').toBe('local_rule');

    // 2. 开启用色锁后，让模型消化一段全新未见过的设计资料
    await inspA.setFieldLocks({ lockPalette: true });
    const firstModelRes = await inspA.executeProjectMutation({
      action: 'run_model_design_digest',
      designMaterialText:
        '全新设计观察手记：周末市集摊主的小站像一张递给熟客的折页，先让人一眼看清修补门类，不必堆砌复杂导航。',
    });
    expect(firstModelRes.trial?.recommendationOrigin).toBe('real_model');
    expect(firstModelRes.trial?.modelLabel).toContain('deepseek-chat');
    expect(firstModelRes.trial?.afterStyle.headingHierarchy).toBe('bold_contrast');
    expect(firstModelRes.trial?.afterStyle.spacingScale).toBe('compact');

    // 3. 用户反驳「太像促销海报，不要高对比大标题，改成安静舒展留白」 -> 模型理解并重排，且用色锁拦截模型换色
    const rebuttalRes = await inspA.executeProjectMutation({
      action: 'run_model_design_digest',
      rebuttalOfTrialId: firstModelRes.trial!.id,
      userRebuttal: '太像促销海报，不要高对比大标题，改成安静舒展留白',
    });
    expect(promptsSeen.length).toBe(2);
    expect(promptsSeen[1]).toContain('太像促销海报');
    expect(rebuttalRes.trial?.recommendationOrigin).toBe('real_model');
    expect(rebuttalRes.trial?.rebuttalOfTrialId).toBe(firstModelRes.trial!.id);
    expect(rebuttalRes.trial?.afterStyle.headingHierarchy).toBe('calm');
    expect(rebuttalRes.trial?.afterStyle.spacingScale).toBe('airy');
    // 因 lockPalette === true，模型尝试返回的 customPalette 被拦截，保持原 null
    expect(rebuttalRes.trial?.afterStyle.customPalette).toBeNull();
    // 本项目自动记录排除偏好，但绝不污染新项目 B
    expect(
      rebuttalRes.view.projectRecord.projectPreferences.some((p) =>
        p.userQuote.includes('太像促销海报'),
      ),
    ).toBe(true);

    // 4. 应用重排方案并一键撤销，锁定正文与价格分毫未改
    const applied = await inspA.applyTrialToSite(rebuttalRes.trial!.id);
    expect(applied.contentWorkspace.record.styleOverrides.spacingScale).toBe('airy');
    expect(applied.contentWorkspace.record.items[0]!.body).toBe('锁定的本人正文');
    const undone = await inspA.undoAppliedTrial(rebuttalRes.trial!.id);
    expect(undone.contentWorkspace.record.styleOverrides.spacingScale).toBe('balanced');

    const contentB = new SiteContentStore({
      projectId: 'proj-b',
      projectRoot: projB,
      getRecordStore: async () => storeB,
    });
    const inspB = new ProjectInspirationStore({
      projectId: 'proj-b',
      projectRoot: projB,
      getRecordStore: async () => storeB,
      globalStore,
      siteContentStore: contentB,
    });
    const viewB = await inspB.getView();
    expect(viewB.projectRecord.projectPreferences.length).toBe(0);
  });

  it('纯 GUI 三问闭环：仅保存三问开场并勾选第 6 步假设即可直接冻结方案卡，无需手工绕行补填第 3/4 步', async () => {
    const repo = await makeTmp('repo-3q-freeze');
    await G.initRepo(repo);
    const prefsDir = await makeTmp('prefs-3q');
    const ctrl = new TaskController({
      repo,
      makeExecutor: () => new FakeExecutor([]),
      pickDirectory: async () => null,
      prefs: new TaskPrefs(prefsDir),
    });

    await ctrl.siteMutateContent({
      action: 'save_brief',
      siteTitle: '竹溪器物修缮室',
      whatWeDo: '提供陶瓷锔钉修缮与周末器物养护分享',
      whoReads: '喜爱日常茶器与手作器物的访客',
      desiredVisitorAction: '浏览修缮价目说明并复制到访预约须知',
    });

    const draftAfterBrief = await ctrl.getRequirementDraft();
    expect(draftAfterBrief.draft.step1.siteName).toBe('竹溪器物修缮室');
    expect(draftAfterBrief.draft.step3.mustHaveFeatures.length).toBeGreaterThanOrEqual(1);
    expect(draftAfterBrief.draft.step4.templateId).toBe('astrowind-creative-studio');
    // 仅剩 Step 6 假设待用户本人勾选确认
    expect(
      draftAfterBrief.businessPlanCard.blockingIssues.every((msg) => msg.startsWith('Step 6：')),
    ).toBe(true);

    await ctrl.saveRequirementDraft({
      step6: {
        assumptions: draftAfterBrief.draft.step6.assumptions.map((a) => ({
          ...a,
          confirmed: true,
        })),
      },
    });
    const frozen = await ctrl.freezeRequirementSpec();
    expect(frozen.frozenVersion).toBe('v1.0');
  });

  it('Codex 独审回归探针（B01 / B03 / B05 / M08 / M09）：GIF 与 WebP 原图脱敏指纹隔离、禁外发照片阻断识图、拒绝哈希伪采样、Gemini 纯文本排除与备份原件完整性', async () => {
    // B01：构造含私密注释的合法 GIF 与含 EXIF 块的合法 VP8X WebP
    const secretGifComment = Buffer.from('SECRET_GIF_AUTHOR_8811', 'ascii');
    const validGif = Buffer.concat([
      Buffer.from('GIF89a', 'ascii'),
      Buffer.from([0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00]), // 1x1 + GCT
      Buffer.from([0xff, 0xff, 0xff, 0x00, 0x00, 0x00]),
      Buffer.from([0x21, 0xfe, secretGifComment.length]),
      secretGifComment,
      Buffer.from([0x00]),
      Buffer.from([0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00]),
      Buffer.from([0x3b]),
    ]);
    const gifInfo = inspectImageBuffer(validGif);
    expect(gifInfo.format).toBe('gif');
    const sanitizedGif = buildSanitizedPublicImageBuffer(validGif, 'gif');
    expect(inspectImageBuffer(sanitizedGif).sha256).not.toBe(gifInfo.sha256);
    expect(sanitizedGif.toString('ascii')).not.toContain('SECRET_GIF_AUTHOR_8811');

    // 构造合法 VP8X WebP（带 EXIF 隐私块）
    const vp8xPayload = Buffer.alloc(10);
    vp8xPayload[0] = 0x08; // EXIF bit set
    vp8xPayload.writeUIntLE(15, 4, 3); // width 16
    vp8xPayload.writeUIntLE(15, 7, 3); // height 16
    const exifPayload = Buffer.from('PRIVATE_EXIF_GPS_9922!', 'ascii'); // 22 bytes
    const mkChunk = (cc: string, data: Buffer) => {
      const h = Buffer.alloc(8);
      h.write(cc, 0, 'ascii');
      h.writeUInt32LE(data.length, 4);
      return Buffer.concat([h, data]);
    };
    const webpBody = Buffer.concat([
      Buffer.from('WEBP', 'ascii'),
      mkChunk('VP8X', vp8xPayload),
      mkChunk('EXIF', exifPayload),
    ]);
    const riffHdr = Buffer.alloc(8);
    riffHdr.write('RIFF', 0, 'ascii');
    riffHdr.writeUInt32LE(webpBody.length, 4);
    const validWebp = Buffer.concat([riffHdr, webpBody]);
    const webpInfo = inspectImageBuffer(validWebp);
    expect(webpInfo.format).toBe('webp');
    const sanitizedWebp = buildSanitizedPublicImageBuffer(validWebp, 'webp');
    expect(inspectImageBuffer(sanitizedWebp).sha256).not.toBe(webpInfo.sha256);
    expect(sanitizedWebp.toString('ascii')).not.toContain('PRIVATE_EXIF_GPS_9922');

    // 验证公开清单对所有格式（含已批准公开的 GIF 与 WebP）均将其原图 SHA-256 列入禁止外泄集合
    const projDir = await makeTmp('proj-b01-b03');
    const extDir = await makeTmp('ext-b01-b03');
    const gifPath = path.join(extDir, 'anim.gif');
    const privatePngPath = path.join(extDir, 'private-ref.png');
    await fs.writeFile(gifPath, validGif);
    await fs.writeFile(privatePngPath, makeValidPngBuffer(40, 40, [100, 120, 140]));

    const store = await RecordStore.open(path.join(projDir, '.studio'));
    let pickedFiles = [gifPath];
    let visionCalls = 0;
    const contentStore = new SiteContentStore({
      projectId: 'proj-b01',
      projectRoot: projDir,
      getRecordStore: async () => store,
      pickImageFiles: async () => pickedFiles,
      invokeVisionModel: async () => {
        visionCalls += 1;
        return { modelLabel: 'Vision', rawJson: '{"candidates":[]}' };
      },
    });

    const gifImp = await contentStore.executeMutation({
      action: 'pick_and_import_images',
      publicApproved: true,
    });
    const gifAsset = gifImp.workspace.record.assets[0]!;
    await contentStore.upsertItem({
      id: 'gif-item',
      title: '动图演示项',
      assetIds: [gifAsset.id],
    });
    const wsAfterGif = await contentStore.getWorkspace();
    const manifest = computeApprovedPublicManifest(wsAfterGif.record);
    expect(manifest.publicAssets.map((a) => a.id)).toContain(gifAsset.id);
    expect(manifest.forbiddenOriginalAssetSha256s.has(gifAsset.originalSha256)).toBe(true);

    // B03：仅本地参考（publicApproved: false）的照片主进程硬阻断发往云端识图模型
    pickedFiles = [privatePngPath];
    const privImp = await contentStore.executeMutation({
      action: 'pick_and_import_images',
      publicApproved: false,
    });
    const privAsset = privImp.workspace.record.assets.find((a) => !a.publicApproved)!;
    await expect(
      contentStore.executeMutation({ action: 'extract_vision_candidates', assetId: privAsset.id }),
    ).rejects.toThrow(/仅本地参考（禁外发）/);
    expect(visionCalls).toBe(0);

    // B05：非 PNG 图片（如 GIF）执行局部像素采样时拒绝哈希伪造，诚实抛出 PIXEL_SAMPLING_UNSUPPORTED
    expect(() =>
      sampleImageRegionVisuals(validGif, { xRatio: 0, yRatio: 0, widthRatio: 1, heightRatio: 0.5 }),
    ).toThrowError(AssetValidationError);
    const pngSample = sampleImageRegionVisuals(makeValidPngBuffer(60, 40, [240, 240, 240]), {
      xRatio: 0,
      yRatio: 0,
      widthRatio: 0.5,
      heightRatio: 0.5,
    });
    expect(pngSample.sampledFormat).toBe('png');
    expect(pngSample.sampledPixelCount).toBe(30 * 20);

    // M08：Gemini 纯文本/embedding 模型不再误判为支持识图
    expect(supportsVisionRecognition('gemini', 'text-only')).toBe(false);
    expect(supportsVisionRecognition('gemini', 'text-embedding-004')).toBe(false);
    expect(supportsVisionRecognition('gemini', 'gemini-2.5-flash')).toBe(true);

    // M09：非空白目标项目默认拒绝被备份恢复静默覆盖
    const backupZipPath = path.join(extDir, 'good-backup.zip');
    await contentStore.exportSanitizedBackup(backupZipPath);
    await expect(contentStore.restoreSanitizedBackup(backupZipPath)).rejects.toThrow(/防止误覆盖/);
  });

  it('Codex 独审回归探针（B02 / B06 / M02 / M03 / M04 / M05）：连续三次再生成不丢手改、自有详情页不误删、倒序撤销保护、this_time 不落盘与 @media 零误报', async () => {
    const repo = await makeTmp('repo-b02-b06');
    await G.initRepo(repo);
    const store = await RecordStore.open(path.join(repo, '.studio'));
    const reqStore = new RequirementsStore({ projectRoot: repo, getRecordStore: async () => store });
    const contentStore = new SiteContentStore({
      projectId: 'proj-b02',
      projectRoot: repo,
      getRecordStore: async () => store,
    });
    const demoStore = new DemoStore({
      projectRoot: repo,
      getRecordStore: async () => store,
      createTask: async () => {
        throw new Error('not needed');
      },
      getTask: async () => null,
      getSandboxRunner: async () => undefined,
      checkProjectBlockingReason: async () => null,
      resolveRequirementFreezeState: () => reqStore.getFreezeSnapshot(),
      peekSiteContent: () => contentStore.peekRecord(),
      saveManualConflicts: (conflicts) => contentStore.setManualConflicts(conflicts).then(() => undefined),
    });

    await reqStore.saveDraftPatch({
      step1: {
        siteName: '松风摄影社',
        oneLinePositioning: '黑白银盐与胶片冲扫',
        coreGoals: ['作品展示'],
        targetVisitors: '摄影爱好者',
      },
      step2: { visitorRoles: ['访客'], coreUserJourney: '查看冲扫价格', contactFormEnabled: false },
      step3: { pages: ['首页'], mustHaveFeatures: ['冲扫价目'], outOfScope: ['支付'] },
      step4: { visualStyle: '极简', templateId: 'astro-portfolio-minimal' },
      step6: {
        assumptions: [
          { id: 'A1', statement: '纯静态', confirmed: true },
          { id: 'A2', statement: 'ZIP 导出', confirmed: true },
        ],
      },
    });
    await reqStore.freezeSpec();

    await contentStore.saveBriefQuestions({
      siteTitle: '松风摄影社',
      whatWeDo: '黑白银盐与胶片冲扫',
    });
    await contentStore.upsertItem({
      id: 'c41-dev',
      title: '135 彩负冲扫',
      summary: '诺日士高清扫描',
      body: '独立详情正文说明',
      hasDetailPage: true,
      price: { kind: 'amount', currency: 'CNY', amountMinor: 3800 },
    });
    await contentStore.upsertItem({
      id: 'temp-auto',
      title: '待自动回收详情项',
      summary: '未手改的系统生成详情页',
      body: '稍后删除此条目时系统应自动清理该未手改文件',
      hasDetailPage: true,
    });

    // 首次生成站点
    await demoStore.bootstrap({ stage: 'demo_1_visual' });
    expect(await fs.readFile(path.join(repo, 'details', 'temp-auto.html'), 'utf8')).toContain('待自动回收详情项');

    // 用户手工修改 index.html 的 hero_title 槽位、手工定制 details/c41-dev.html 并新增自有 details/user-own-story.html，然后提交进项目 Git
    const origIndex = await fs.readFile(path.join(repo, 'index.html'), 'utf8');
    const customIndex = origIndex.replace(
      '<!-- __AISS_SLOT_START__:hero_title -->松风摄影社<!-- __AISS_SLOT_END__:hero_title -->',
      '<!-- __AISS_SLOT_START__:hero_title -->松风银盐暗房（手工精修标题）<!-- __AISS_SLOT_END__:hero_title -->',
    );
    await fs.writeFile(path.join(repo, 'index.html'), customIndex, 'utf8');
    await fs.writeFile(
      path.join(repo, 'details', 'c41-dev.html'),
      '<!doctype html><html lang="zh-CN"><body><h1>用户手工精修详情页</h1></body></html>',
      'utf8',
    );
    await fs.writeFile(
      path.join(repo, 'details', 'user-own-story.html'),
      '<!doctype html><html lang="zh-CN"><body><h1>用户自建独立暗房故事页</h1></body></html>',
      'utf8',
    );
    await G.commitPaths(
      repo,
      ['index.html', 'details/c41-dev.html', 'details/user-own-story.html'],
      'user: custom hero title, edited detail page, and own story page',
    );

    // 同时在内容库删除 temp-auto（测试未手改系统详情页可正常回收，而用户自建/手改详情页绝不误删或覆盖）
    await contentStore.deleteItem('temp-auto');

    // B02 + B06：连续执行第 1 次、第 2 次、第 3 次再生成！
    await demoStore.bootstrap({ stage: 'demo_2_interactive' });
    await demoStore.bootstrap({ stage: 'demo_3_candidate' });
    await contentStore.saveBriefQuestions({ whatWeDo: '黑白银盐手工放大与胶片冲扫' });
    await demoStore.bootstrap({ stage: 'demo_3_candidate' });

    const after3GenIndex = await fs.readFile(path.join(repo, 'index.html'), 'utf8');
    expect(after3GenIndex).toContain('松风银盐暗房（手工精修标题）');
    const after3GenEditedDetail = await fs.readFile(path.join(repo, 'details', 'c41-dev.html'), 'utf8');
    expect(after3GenEditedDetail).toContain('用户手工精修详情页');
    const after3GenOwnPage = await fs.readFile(path.join(repo, 'details', 'user-own-story.html'), 'utf8');
    expect(after3GenOwnPage).toContain('用户自建独立暗房故事页');
    // 未手改且已删除条目的系统生成文件 temp-auto.html 被干净清理
    await expect(fs.stat(path.join(repo, 'details', 'temp-auto.html'))).rejects.toThrow();
    const wsConflicts = (await contentStore.getWorkspace()).record.manualConflicts;
    expect(wsConflicts.some((c) => c.slotKey === 'hero_title')).toBe(true);

    // M05：@media (min-width: 768px) 零误报，未声明颜色的 CSS 零虚假默认对比度归因
    const mediaOnlyFindings = runApprovedResponsiveAuditTool({
      'test.css': '@media (min-width: 768px) {\n  .a { display: flex; }\n}',
    });
    expect(mediaOnlyFindings).toEqual([]);

    // M02 + M03 + M04：偏好 this_time 不落盘、all_projects 不重复加权、乱序撤销拦截、反驳无变化拦截
    const globalDataDir = await makeTmp('global-m02');
    const globalStore = new GlobalInspirationStore({ dataDir: globalDataDir });
    let returnUnchangedOnRebuttal = true;
    const inspStore = new ProjectInspirationStore({
      projectId: 'proj-b02',
      projectRoot: repo,
      getRecordStore: async () => store,
      globalStore,
      siteContentStore: contentStore,
      invokeTextModel: async () => ({
        modelLabel: 'TestLLM',
        rawJson: JSON.stringify({
          summaryTitle: '固定参数方案',
          spacingScale: returnUnchangedOnRebuttal ? 'compact' : 'airy',
          headingHierarchy: 'bold_contrast',
          cardImageRatio: '16:10',
          motionIntensity: 'none',
          layoutVariant: 'action_first',
          customPalette: null,
        }),
      }),
    });

    const ephemeralView = await inspStore.savePreference({
      dimension: 'spacing',
      polarity: 'like',
      userQuote: '仅本次看看留白',
      scope: 'this_time',
    });
    expect(ephemeralView.projectRecord.projectPreferences).toHaveLength(0);

    const allProjView = await inspStore.savePreference({
      dimension: 'spacing',
      polarity: 'like',
      userQuote: '全局偏好舒展留白',
      scope: 'all_projects',
    });
    expect(allProjView.projectRecord.projectPreferences).toHaveLength(0);
    expect(allProjView.globalView.library.globalPreferences).toHaveLength(1);

    // M04：反驳后模型若原样返回未改参数，严格拒绝冒充有效重排
    const llm1 = await inspStore.runRealModelDesignDigest({
      designMaterialText: '测试设计语料',
    });
    await expect(
      inspStore.runRealModelDesignDigest({
        rebuttalOfTrialId: llm1.trial.id,
        userRebuttal: '不要紧凑，改成舒展留白',
      }),
    ).rejects.toThrow(/完全相同/);

    // M02：应用试排 A -> 应用试排 B -> 乱序直接撤销 A 被拦截，不误覆盖 B；先撤销 B 再撤销 A 精确还原
    const trialA = await inspStore.runPrincipleDigest({ principleText: '舒展留白 airy' });
    await inspStore.applyTrialToSite(trialA.trial.id);
    const trialB = await inspStore.runPrincipleDigest({ principleText: '紧凑一屏 compact' });
    await inspStore.applyTrialToSite(trialB.trial.id);

    await expect(inspStore.undoAppliedTrial(trialA.trial.id)).rejects.toThrow(/按倒序撤销/);
    await inspStore.undoAppliedTrial(trialB.trial.id);
    const restoredOrigin = await inspStore.undoAppliedTrial(trialA.trial.id);
    expect(restoredOrigin.contentWorkspace.record.styleOverrides.spacingScale).toBe('balanced');
  });
});
