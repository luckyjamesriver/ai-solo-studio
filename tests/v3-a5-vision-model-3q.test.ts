import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { AppStore } from '../src/core/app/app-store.js';
import {
  AiSettingsStore,
  resolveAuthorizedVisionChannel,
} from '../src/core/app/ai-settings.js';
import type { ProviderProfileView } from '../src/core/app/provider-profiles.js';
import { TaskPrefs } from '../src/core/app/prefs.js';
import { TaskController } from '../src/core/app/task-controller.js';
import { supportsVisionRecognition } from '../src/core/env/runtime-tiers.js';
import { FakeExecutor } from '../src/core/executor/adapters/fake.js';
import { callProviderModel } from '../src/core/executor/api/client.js';
import * as G from '../src/core/git/git.js';
import https from 'node:https';
import { computeApprovedPublicManifest } from '../src/core/novice/content-schema.js';
import { SiteContentStore } from '../src/core/novice/content-store.js';
import { DemoStore } from '../src/core/novice/demo-store.js';
import {
  discoverPublicGitHubTopN,
  fetchPublicInspirationPageSafely,
  isVerifiedImmutableResourceVersion,
  runApprovedResponsiveAuditTool,
} from '../src/core/novice/inspiration-engine.js';
import { DigestTrialRecordSchema, type InspirationCandidate } from '../src/core/novice/inspiration-schema.js';
import {
  GlobalInspirationStore,
  ProjectInspirationStore,
} from '../src/core/novice/inspiration-store.js';
import { RequirementsStore } from '../src/core/novice/requirements-store.js';
import { renderV3SiteArtifacts } from '../src/core/novice/site-renderer.js';
import { resolveScaffoldReadPolicy, scaffoldNoviceSite } from '../src/core/novice/site-scaffold.js';
import { listNoviceTemplates } from '../src/core/novice/template-catalog.js';
import { RecordStore } from '../src/core/persistence/index.js';
import {
  AssetValidationError,
  buildSanitizedPublicImageBuffer,
  inspectImageBuffer,
  resolveSitePurposeMaxBytes,
  sampleImageRegionVisuals,
} from '../src/core/persistence/project-assets.js';
import { DemoPreviewServer } from '../src/core/novice/demo-preview-server.js';
import { assembleProductionSiteBundle } from '../src/core/novice/static-zip.js';
import { testSandboxRunner } from './helpers.js';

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

function makePngBufferWithFilter(
  width: number,
  height: number,
  rgb: [number, number, number],
  filterByte: number,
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
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3);
    raw[row] = filterByte;
    for (let x = 0; x < width; x++) {
      raw[row + 1 + x * 3] = rgb[0];
      raw[row + 1 + x * 3 + 1] = rgb[1];
      raw[row + 1 + x * 3 + 2] = rgb[2];
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

function makeValidPngBuffer(width: number, height: number, rgb: [number, number, number]): Buffer {
  return makePngBufferWithFilter(width, height, rgb, 0);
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
    expect(committed.visionReport!.addedMissedItems).toEqual(['尾翼更换（人工核对补录）']);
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
      rebuttalRes.view?.projectRecord.projectPreferences.some((p) =>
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

  it('Codex 第 2 轮独审全部 11 项反例微探针（B02 纯基线自定义区分离 / B04 运行时严格拒绝与 Node 26 lookup({all:true}) / B05 非法滤波与单色实测分列 / B06 无历史摘要默认保护与删图零误删 / M01 无更新绝不伪造 -recheck / M02 同样式异资源乱序撤销阻断 / M04 严格来源校验 / M05 跨选择器零误合 / M06 空快照零回退 / N02 1% 边缘圈选）', async () => {
    // ── 1. M04：DigestTrialRecordSchema 严格拒绝缺失 recommendationOrigin ──
    expect(DigestTrialRecordSchema.shape.recommendationOrigin.safeParse(undefined).success).toBe(false);

    // ── 2. B05 + N02：1×1 纯红 PNG 无第二实测色（measuredSecondaryHex === null）、非法 filter=5 严格拒绝、100×100 最右侧 1% 精确采样 100 像素 ──
    const red1x1 = makePngBufferWithFilter(1, 1, [255, 0, 0], 0);
    const redSample = sampleImageRegionVisuals(red1x1, {
      xRatio: 0,
      yRatio: 0,
      widthRatio: 1,
      heightRatio: 1,
    });
    expect(redSample.measuredDominantHex).toBe('#FF0000');
    expect(redSample.measuredSecondaryHex).toBeNull();
    expect(redSample.measuredDistinctColorCount).toBe(1);
    expect(redSample.sampledPixelCount).toBe(1);

    const invalidFilter5Png = makePngBufferWithFilter(1, 1, [255, 0, 0], 5);
    expect(() =>
      sampleImageRegionVisuals(invalidFilter5Png, {
        xRatio: 0,
        yRatio: 0,
        widthRatio: 1,
        heightRatio: 1,
      }),
    ).toThrow(/filter=5/);

    const edge100x100 = makePngBufferWithFilter(100, 100, [32, 64, 96], 0);
    const edgeSample = sampleImageRegionVisuals(edge100x100, {
      xRatio: 0.99,
      yRatio: 0,
      widthRatio: 0.01,
      heightRatio: 1,
    });
    expect(edgeSample.cropPixelBounds).toEqual({ x: 99, y: 0, width: 1, height: 100 });
    expect(edgeSample.sampledPixelCount).toBe(100);

    // ── 3. M05：不同选择器 .a 与 .b 严禁跨块拼凑正文对比度；同块低对比准确检出；@media (min-width: 768px) 内桌面宽度不误报 320px 溢出 ──
    expect(
      runApprovedResponsiveAuditTool({
        'cross.css': '.a { color: #ffffff; }\n.b { background: #ffffff; }',
      }),
    ).toEqual([]);
    expect(
      runApprovedResponsiveAuditTool({
        'desktop-media.css': '@media (min-width: 768px) {\n  .desktop-panel { width: 640px; }\n}',
      }),
    ).toEqual([]);
    const sameBlockLowContrast = runApprovedResponsiveAuditTool({
      'same.css': '.badge { color: #ffffff; background: #ffffff; }',
    });
    expect(sameBlockLowContrast).toHaveLength(1);
    expect(sameBlockLowContrast[0]!.selector).toBe('.badge');

    // ── 4. B02：用户自定义区域插入 UNIQUE_CUSTOM 时，磁盘输出保留但 pureGeneratedIndexHtml 严格不包含 UNIQUE_CUSTOM ──
    const tpl = listNoviceTemplates()[0]!;
    const repo = await makeTmp('repo-r2-all');
    await G.initRepo(repo);
    const store = await RecordStore.open(path.join(repo, '.studio'));
    const reqStore = new RequirementsStore({ projectRoot: repo, getRecordStore: async () => store });
    const imgDir = await makeTmp('imgs-r2');
    const photoPath = path.join(imgDir, 'sample.png');
    await fs.writeFile(photoPath, makeValidPngBuffer(20, 20, [80, 100, 120]));
    const contentStore = new SiteContentStore({
      projectId: 'proj-r2',
      projectRoot: repo,
      getRecordStore: async () => store,
      pickImageFiles: async () => [photoPath],
    });
    await contentStore.saveBriefQuestions({ siteTitle: '澄怀暗房', whatWeDo: '银盐放大' });
    const imp = await contentStore.executeMutation({
      action: 'pick_and_import_images',
      publicApproved: true,
    });
    const asset = imp.workspace.record.assets[0]!;
    await contentStore.upsertItem({
      id: 'abc',
      title: '手工银盐',
      summary: '馆藏级相纸',
      body: '详情介绍',
      hasDetailPage: true,
      assetIds: [asset.id],
    });
    const rec = (await contentStore.getWorkspace()).record;

    const firstRender = renderV3SiteArtifacts({
      record: rec,
      fallbackSiteName: '澄怀暗房',
      fallbackPositioning: '银盐放大',
      privacyNote: '无',
      template: tpl,
      stage: 'demo_1_visual',
      specContactFormEnabled: false,
      specContactFormDelivery: '',
      baseStylesCss: ':root { --bg: #fff; }',
      previousRenderedIndexHtml: null,
      currentDiskIndexHtml: null,
    });
    const diskWithCustomZone = firstRender.indexHtml.replace(
      '<!-- __AISS_USER_CUSTOM_START__ --><!-- __AISS_USER_CUSTOM_END__ -->',
      '<!-- __AISS_USER_CUSTOM_START__ --><section>UNIQUE_CUSTOM_ZONE_99</section><!-- __AISS_USER_CUSTOM_END__ -->',
    );
    const secondRender = renderV3SiteArtifacts({
      record: rec,
      fallbackSiteName: '澄怀暗房',
      fallbackPositioning: '银盐放大',
      privacyNote: '无',
      template: tpl,
      stage: 'demo_1_visual',
      specContactFormEnabled: false,
      specContactFormDelivery: '',
      baseStylesCss: ':root { --bg: #fff; }',
      previousRenderedIndexHtml: firstRender.pureGeneratedIndexHtml,
      currentDiskIndexHtml: diskWithCustomZone,
    });
    expect(secondRender.indexHtml.includes('UNIQUE_CUSTOM_ZONE_99')).toBe(true);
    expect(secondRender.pureGeneratedIndexHtml.includes('UNIQUE_CUSTOM_ZONE_99')).toBe(false);

    // ── 5. B06 反例一 & 二：缺失历史 generatedFileDigests 时默认保留磁盘 styles.css / details / assets/published；deleteAsset 绝不删除工作区 assets/published/* ──
    await reqStore.saveDraftPatch({
      step1: {
        siteName: '澄怀暗房',
        oneLinePositioning: '银盐放大',
        coreGoals: ['作品展示'],
        targetVisitors: '摄影师',
      },
      step2: { visitorRoles: ['访客'], coreUserJourney: '查看说明', contactFormEnabled: false },
      step3: { pages: ['首页'], mustHaveFeatures: ['展示'], outOfScope: ['支付'] },
      step4: { visualStyle: '极简', templateId: 'astro-portfolio-minimal' },
      step6: {
        assumptions: [
          { id: 'A1', statement: '静态', confirmed: true },
          { id: 'A2', statement: 'ZIP', confirmed: true },
        ],
      },
    });
    await reqStore.freezeSpec();

    await scaffoldNoviceSite({
      projectRoot: repo,
      stage: 'demo_1_visual',
      siteContent: (await contentStore.getWorkspace()).record,
    });
    const pubAssetRel = path.join('assets', 'published', `${asset.id}${asset.ext}`);
    await fs.writeFile(path.join(repo, 'styles.css'), '/* MANUAL_CSS_LEGACY */ body { margin: 0; }', 'utf8');
    await fs.writeFile(path.join(repo, 'details', 'abc.html'), '<!doctype html><title>MANUAL_DETAIL_LEGACY</title>', 'utf8');
    const manualPubBytes = makeValidPngBuffer(12, 12, [10, 200, 30]);
    await fs.writeFile(path.join(repo, pubAssetRel), manualPubBytes);
    await G.commitPaths(repo, ['styles.css', 'details/abc.html', pubAssetRel], 'legacy manual edits without digest');

    // 传入 previousGeneratedFileDigests: null 模拟旧版本升级无历史摘要记录！
    await scaffoldNoviceSite({
      projectRoot: repo,
      stage: 'demo_2_interactive',
      preserveCustomizations: true,
      allowExistingManagedFiles: true,
      siteContent: (await contentStore.getWorkspace()).record,
      previousGeneratedFileDigests: null,
    });
    expect(await fs.readFile(path.join(repo, 'styles.css'), 'utf8')).toContain('MANUAL_CSS_LEGACY');
    expect(await fs.readFile(path.join(repo, 'details', 'abc.html'), 'utf8')).toContain('MANUAL_DETAIL_LEGACY');
    expect(Buffer.compare(await fs.readFile(path.join(repo, pubAssetRel)), manualPubBytes)).toBe(0);

    // B06 反例二：调用 deleteAsset 仅清理 .studio/assets/originals，绝不触碰工作区 assets/published/*
    await contentStore.deleteAsset(asset.id, { confirmReferencedDelete: true });
    await expect(
      fs.stat(path.join(repo, '.studio', 'assets', 'originals', `${asset.id}${asset.ext}`)),
    ).rejects.toThrow();
    expect(Buffer.compare(await fs.readFile(path.join(repo, pubAssetRel)), manualPubBytes)).toBe(0);

    // ── 6. B04 / 6.1：运行时 .strict() 拒绝已删除字段；rawText 零外部请求；Node 26 lookup({all:true}) 返回地址数组 ──
    const gDir = await makeTmp('global-r2');
    let networkCalls = 0;
    const gStore = new GlobalInspirationStore({
      dataDir: gDir,
      fetchFn: (async () => {
        networkCalls += 1;
        return new Response('ok', { status: 200 });
      }) as typeof fetch,
    });
    await gStore.updateSettings({ onlineDiscoveryMode: 'consented_online' });

    await expect(
      gStore.executeGlobalMutation({
        action: 'import_material',
        category: 'service_pricing',
        publicLinkText: 'https://example.invalid',
      }),
    ).rejects.toThrow();

    const pasteBareUrl = await gStore.executeGlobalMutation({
      action: 'import_material',
      category: 'service_pricing',
      rawText: 'https://example.com/some-external-article',
    });
    expect(networkCalls).toBe(0);
    expect(pasteBareUrl.restrictedCandidateId).toBeTruthy();

    // 验证 fetchPublicInspirationPageSafely 的 https.request lookup 回调在 options.all === true（Node 26 默认）下返回数组
    let capturedLookupAllResult: unknown = null;
    let capturedLookupSingleResult: unknown = null;
    const origHttpsRequest = https.request;
    (https as unknown as { request: typeof https.request }).request = ((
      _url: unknown,
      options: { lookup?: (h: string, o: unknown, cb: (...args: unknown[]) => void) => void },
    ) => {
      if (options?.lookup) {
        options.lookup('public.example.com', { all: true, family: 0 }, (_err, addrs) => {
          capturedLookupAllResult = addrs;
        });
        options.lookup('public.example.com', { all: false, family: 4 }, (_err, addr, fam) => {
          capturedLookupSingleResult = { addr, fam };
        });
      }
      throw new Error('abort_after_lookup_contract_probe');
    }) as unknown as typeof https.request;
    try {
      await fetchPublicInspirationPageSafely('https://public.example.com/article', {
        lookupFn: async () => ['93.184.216.34'],
      });
    } finally {
      (https as unknown as { request: typeof https.request }).request = origHttpsRequest;
    }
    expect(Array.isArray(capturedLookupAllResult)).toBe(true);
    expect(capturedLookupAllResult).toEqual([{ address: '93.184.216.34', family: 4 }]);
    expect(capturedLookupSingleResult).toEqual({ addr: '93.184.216.34', fam: 4 });

    // ── 7. M06：空快照（leaderboardIds = []）在 getView 中严格保持 popularLeaderboard = []，绝不回退全库 ──
    const baseCandidate = (id: string, stars: number | null): InspirationCandidate => ({
      id,
      stableRepoId: stars !== null ? `github:test/${id}` : null,
      repoSubpath: '',
      title: id,
      author: 'tester',
      category: 'service_pricing',
      resourceClass: 'design_principle',
      adaptStatus: 'ready_to_apply',
      extractionBucket: 'explicit',
      plainImprovementSummary: '留白呼吸感测试候选',
      targetSitePart: 'whole_site',
      suitableFor: '测试',
      notSuitableFor: '无',
      stars,
      language: 'TypeScript',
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
      principleRuleText: '保持舒展留白 airy',
      suggestedStylePatch: { spacingScale: 'airy' },
      approvedToolAdapterId: null,
      quarantinedCommands: [],
      evidenceMentions: [
        {
          sourceTitle: '测试源',
          sourceOrigin: `https://github.com/test/${id}`,
          excerpt: '测试',
          recordedAt: '2027-01-02T00:00:00.000Z',
        },
      ],
      reversibleScopeNote: '可一键撤销',
      checkedAt: '2027-01-02T00:00:00.000Z',
    });

    await gStore.seedCandidatesForVerification([baseCandidate('res-alpha', 50), baseCandidate('res-beta', 40)]);
    const emptyFetchStore = new GlobalInspirationStore({
      dataDir: gDir,
      fetchFn: (async () =>
        new Response(JSON.stringify({ total_count: 0, incomplete_results: false, items: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })) as typeof fetch,
    });
    const emptyView = await emptyFetchStore.discoverCategory({
      category: 'service_pricing',
      language: 'Haskell',
      forceRefresh: true,
    });
    expect(emptyView.latestQuerySnapshot?.leaderboardIds).toEqual([]);
    expect(emptyView.popularLeaderboard).toEqual([]);

    // ── 8. M01 & M02：不可变 sha256 版本身份；无新版本时绝不伪造 -recheck；相同样式绑定不同资源时严格阻断乱序撤销 ──
    const ghDiscovered = await discoverPublicGitHubTopN({
      category: 'service_pricing',
      topN: 5,
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            total_count: 1,
            incomplete_results: false,
            items: [
              {
                id: 9001,
                full_name: 'acme/immutable-grid',
                html_url: 'https://github.com/acme/immutable-grid',
                description: 'Minimal pricing layout',
                stargazers_count: 88,
                language: 'CSS',
                default_branch: 'main',
                pushed_at: '2026-12-01T00:00:00Z',
                size: 120,
                license: { spdx_id: 'MIT' },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as typeof fetch,
    });
    expect(ghDiscovered.candidates[0]!.verifiedVersion).toBe('unverified-head');

    const pInsp = new ProjectInspirationStore({
      projectId: 'proj-r2',
      projectRoot: repo,
      getRecordStore: async () => store,
      globalStore: gStore,
      siteContentStore: contentStore,
    });

    await expect(
      pInsp.executeProjectMutation({
        action: 'trial_upgrade_pinned_resource',
        candidateId: 'res-alpha',
        simulateIncompatibleBreakingChange: true,
      }),
    ).rejects.toThrow();

    const tA = await pInsp.runPrincipleDigest({
      candidateId: 'res-alpha',
      principleText: '舒展留白 airy',
    });
    await pInsp.applyTrialToSite(tA.trial.id);

    const noUpdateRes = await pInsp.trialUpgradePinnedResource({ candidateId: 'res-alpha' });
    expect(noUpdateRes.upgraded).toBe(false);
    expect(noUpdateRes.checkStatus).toBe('no_update_available');
    expect(noUpdateRes.binding.pinnedVersion).toBe('1.0.0');
    expect(noUpdateRes.binding.lastUpgradeStatus).toBe('no_update_available');

    const tB = await pInsp.runMixAndMatchTrial({
      spacingCandidateId: 'res-beta',
    });
    await pInsp.applyTrialToSite(tB.trial.id);
    expect((await pInsp.getView()).projectRecord.pinnedResources).toHaveLength(2);

    await expect(pInsp.undoAppliedTrial(tA.trial.id)).rejects.toThrow(/倒序撤销/);
    expect((await pInsp.getView()).projectRecord.pinnedResources).toHaveLength(2);

    await pInsp.undoAppliedTrial(tB.trial.id);
    expect((await pInsp.getView()).projectRecord.pinnedResources).toHaveLength(1);
    await pInsp.undoAppliedTrial(tA.trial.id);
    expect((await pInsp.getView()).projectRecord.pinnedResources).toHaveLength(0);
  });

  it('机制级简化与 R02 大图全生命周期探针（M01 主进程唯一版本事实源 / M06 在线查询+快照+个人库彻底分离 / M05 静态确定性+真实浏览器回调 / R02 >2.4MiB 真实大图片全链路）', async () => {
    // ── 1. M01：不可变版本判定、GitHub 无 commit SHA 诚实标 unverified-head（不随 description 波动伪造版本）、运行时严格拒绝调用方自报 newVersion/newCodeLicense ──
    expect(isVerifiedImmutableResourceVersion('1.2.3')).toBe(true);
    expect(isVerifiedImmutableResourceVersion('v2.0.1-rc.1')).toBe(true);
    expect(
      isVerifiedImmutableResourceVersion('commit:4b9a34a2d29b3eb7a6de37ecd8580cfb0e1b1124'),
    ).toBe(true);
    expect(isVerifiedImmutableResourceVersion('unverified-head')).toBe(false);
    expect(isVerifiedImmutableResourceVersion('clue-v1')).toBe(false);
    expect(isVerifiedImmutableResourceVersion('sha256:0123456789abcdef')).toBe(false);
    expect(isVerifiedImmutableResourceVersion('NOT_A_VERSION')).toBe(false);

    let descText = 'Initial description';
    let commitShaField: string | undefined;
    const ghFetch = (async () =>
      new Response(
        JSON.stringify({
          total_count: 1,
          incomplete_results: false,
          items: [
            {
              id: 7711,
              full_name: 'acme/editorial-type',
              html_url: 'https://github.com/acme/editorial-type',
              description: descText,
              stargazers_count: 66,
              language: 'CSS',
              default_branch: 'main',
              pushed_at: '2026-12-10T00:00:00Z',
              ...(commitShaField ? { default_branch_commit_sha: commitShaField } : {}),
              size: 80,
              license: { spdx_id: 'MIT' },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch;

    const gh1 = await discoverPublicGitHubTopN({ category: 'editorial_notes', topN: 5, fetchFn: ghFetch });
    descText = 'Edited description without commit sha';
    const gh2 = await discoverPublicGitHubTopN({ category: 'editorial_notes', topN: 5, fetchFn: ghFetch });
    expect(gh1.candidates[0]!.verifiedVersion).toBe('unverified-head');
    expect(gh2.candidates[0]!.verifiedVersion).toBe('unverified-head');

    commitShaField = '4b9a34a2d29b3eb7a6de37ecd8580cfb0e1b1124';
    const gh3 = await discoverPublicGitHubTopN({ category: 'editorial_notes', topN: 5, fetchFn: ghFetch });
    expect(gh3.candidates[0]!.verifiedVersion).toBe(
      'commit:4b9a34a2d29b3eb7a6de37ecd8580cfb0e1b1124',
    );

    // ── 2. M06：彻底分离在线查询结果、查询快照与个人资源库（空结果、缓存命中、强制刷新、分页、分类切换、自定义 Top N） ──
    const m06GlobalDir = await makeTmp('global-m06');
    let ghApiHits = 0;
    let ghMockTotal = 1;
    let ghMockItemsFactory = (page: number, perPage: number) =>
      page === 1
        ? [
            {
              id: 8101,
              full_name: 'studio/only-live-item',
              html_url: 'https://github.com/studio/only-live-item',
              description: 'Pricing cards layout',
              stargazers_count: 150,
              language: 'CSS',
              default_branch: 'main',
              pushed_at: '2026-12-15T00:00:00Z',
              size: 90,
              license: { spdx_id: 'MIT' },
            },
          ].slice(0, perPage)
        : [];

    const m06Global = new GlobalInspirationStore({
      dataDir: m06GlobalDir,
      fetchFn: (async (input: string | URL | Request) => {
        ghApiHits += 1;
        const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        const page = Number(u.searchParams.get('page') ?? '1');
        const perPage = Number(u.searchParams.get('per_page') ?? '30');
        return new Response(
          JSON.stringify({
            total_count: ghMockTotal,
            incomplete_results: false,
            items: ghMockItemsFactory(page, perPage),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });
    await m06Global.updateSettings({ onlineDiscoveryMode: 'consented_online', topN: 10 });

    // 先在个人资源库导入一条高赞参考素材，验证绝不会污染在线查询榜单
    await m06Global.executeGlobalMutation({
      action: 'import_material',
      category: 'service_pricing',
      rawText: '个人手工摘录的留白排版原则：保持高对比与清晰分组。',
      userNote: '个人库私藏',
    });

    // (a) 在线查询返回 1 条 -> 榜单仅含该 1 条（个人库与内置条目零混入）
    const liveOne = await m06Global.discoverCategory({
      category: 'service_pricing',
      forceRefresh: true,
    });
    expect(liveOne.popularLeaderboard.map((e) => e.id)).toEqual(['gh-studio-only-live-item']);
    const hitsAfterLiveOne = ghApiHits;

    // (b) 缓存命中 -> 零额外网络请求，榜单仍精确为 ['gh-studio-only-live-item']
    const cachedOne = await m06Global.discoverCategory({
      category: 'service_pricing',
      forceRefresh: false,
    });
    expect(ghApiHits).toBe(hitsAfterLiveOne);
    expect(cachedOne.popularLeaderboard.map((e) => e.id)).toEqual(['gh-studio-only-live-item']);

    // (c) 强制刷新返回 0 条 -> 榜单立即清空为 []，且后续缓存命中与 getView 保持 []（绝不回退 lib.candidates 历史候选）
    ghMockTotal = 0;
    ghMockItemsFactory = () => [];
    const liveEmpty = await m06Global.discoverCategory({
      category: 'service_pricing',
      forceRefresh: true,
    });
    expect(liveEmpty.popularLeaderboard).toEqual([]);
    const hitsAfterEmpty = ghApiHits;
    const cachedEmpty = await m06Global.discoverCategory({
      category: 'service_pricing',
      forceRefresh: false,
    });
    expect(ghApiHits).toBe(hitsAfterEmpty);
    expect(cachedEmpty.popularLeaderboard).toEqual([]);
    expect((await m06Global.getView('service_pricing')).popularLeaderboard).toEqual([]);

    // (d) 分类切换：切换到尚未执行在线查询的 gallery_portfolio -> 榜单为空（无跨分类污染）
    const galleryUnqueried = await m06Global.getView('gallery_portfolio');
    expect(galleryUnqueried.popularLeaderboard).toEqual([]);

    // (e) 分页拉取 + 自定义 Top N（Top 10 -> Top 5 命中缓存切片 -> Top 12 触发扩容拉取）
    ghMockTotal = 14;
    ghMockItemsFactory = (page, perPage) => {
      const all = Array.from({ length: 14 }, (_, idx) => ({
        id: 8200 + idx,
        full_name: `studio/grid-item-${idx + 1}`,
        html_url: `https://github.com/studio/grid-item-${idx + 1}`,
        description: `Responsive gallery card layout ${idx + 1}`,
        stargazers_count: 500 - idx * 10,
        language: 'CSS',
        default_branch: 'main',
        pushed_at: '2026-12-18T00:00:00Z',
        size: 100,
        license: { spdx_id: 'MIT' },
      }));
      const start = (page - 1) * perPage;
      return all.slice(start, start + perPage);
    };
    const top10Gallery = await m06Global.discoverCategory({
      category: 'gallery_portfolio',
      forceRefresh: true,
    });
    expect(top10Gallery.popularLeaderboard).toHaveLength(10);
    const hitsAfterTop10 = ghApiHits;

    // Top 10 -> Top 5：直接从本次查询快照 matchedCandidateIds 切片，零额外网络请求
    const top5Mut = await m06Global.executeGlobalMutation({
      action: 'update_settings',
      category: 'gallery_portfolio',
      topN: 5,
    });
    expect(top5Mut.view.popularLeaderboard).toHaveLength(5);
    const top5Cached = await m06Global.discoverCategory({
      category: 'gallery_portfolio',
      forceRefresh: false,
    });
    expect(top5Cached.popularLeaderboard).toHaveLength(5);
    expect(ghApiHits).toBe(hitsAfterTop10);

    // 扩大至自定义 Top 15（超过上次已缓存候选池 14 条上限时触发重拉）
    await m06Global.executeGlobalMutation({
      action: 'update_settings',
      category: 'gallery_portfolio',
      topN: 15,
    });
    const top15Fetched = await m06Global.discoverCategory({
      category: 'gallery_portfolio',
      forceRefresh: false,
    });
    expect(ghApiHits).toBeGreaterThan(hitsAfterTop10);
    expect(top15Fetched.popularLeaderboard).toHaveLength(14);
    // 切回 service_pricing 分类仍保持其自身空快照，互不串榜
    expect((await m06Global.getView('service_pricing')).popularLeaderboard).toEqual([]);

    // ── 3. M01 运行时反向验证 + M05 静态确定性规则与真实浏览器回调合并 ──
    const m01Repo = await makeTmp('repo-m01-m05');
    await G.initRepo(m01Repo);
    const m01Store = await RecordStore.open(path.join(m01Repo, '.studio'));
    const m01Content = new SiteContentStore({
      projectId: 'proj-m01',
      projectRoot: m01Repo,
      getRecordStore: async () => m01Store,
    });
    let browserAuditCalls = 0;
    const m01Insp = new ProjectInspirationStore({
      projectId: 'proj-m01',
      projectRoot: m01Repo,
      getRecordStore: async () => m01Store,
      globalStore: m06Global,
      siteContentStore: m01Content,
      inspectSiteInRealBrowser: async () => {
        browserAuditCalls += 1;
        return [
          {
            ruleId: 'browser-responsive-overflow',
            severity: 'warn',
            file: 'index.html',
            line: 1,
            selector: 'div.hero-banner @320px',
            measuredValue: '视口 320px 下内容总宽 480px（超出 160px）',
            plainExplanation: '真实浏览器在 320px 视口测出横向溢出。',
            plainFix: '改为流式宽度。',
          },
        ];
      },
    });

    // 绑定一个 unverified-head 在线候选：试升级必须诚实返回 unverified_version 且 upgraded === false
    const unverifiedCandId = 'gh-studio-grid-item-1';
    const unvTrial = await m01Insp.runPrincipleDigest({
      candidateId: unverifiedCandId,
      principleText: '舒展留白 airy',
    });
    await m01Insp.applyTrialToSite(unvTrial.trial.id);

    const unvUpgrade = await m01Insp.trialUpgradePinnedResource({ candidateId: unverifiedCandId });
    expect(unvUpgrade.upgraded).toBe(false);
    expect(unvUpgrade.checkStatus).toBe('unverified_version');
    expect(unvUpgrade.binding.lastUpgradeStatus).toBe('unverified_version');

    // 运行时反向验证：无论通过 executeProjectMutation 还是直接向 trialUpgradePinnedResource 注入 newVersion / newCodeLicense 均被 .strict() Zod 硬拒绝
    for (const forbiddenPayload of [
      { action: 'trial_upgrade_pinned_resource', candidateId: unverifiedCandId, newVersion: '9.9.9' },
      { action: 'trial_upgrade_pinned_resource', candidateId: unverifiedCandId, newCodeLicense: 'MIT' },
      {
        action: 'trial_upgrade_pinned_resource',
        candidateId: unverifiedCandId,
        newStylePatch: { spacingScale: 'compact' },
      },
      {
        action: 'trial_upgrade_pinned_resource',
        candidateId: unverifiedCandId,
        breakingChangeNote: 'forged',
      },
    ]) {
      await expect(m01Insp.executeProjectMutation(forbiddenPayload)).rejects.toThrow();
    }
    await expect(
      m01Insp.trialUpgradePinnedResource({
        candidateId: unverifiedCandId,
        newVersion: '9.9.9',
      } as unknown as { candidateId: string }),
    ).rejects.toThrow();

    // M05：min-width > 320px 即使同块写了 max-width: 100% 也绝不可被错误豁免；互斥 @media 绝不跨块拼凑对比度误报
    const minWidthTrap = runApprovedResponsiveAuditTool({
      'trap.css': '.wide-card { min-width: 640px; max-width: 100%; }',
    });
    expect(minWidthTrap).toHaveLength(1);
    expect(minWidthTrap[0]!.ruleId).toBe('mobile-320-overflow');

    const mutuallyExclusiveMedia = runApprovedResponsiveAuditTool({
      'media.css':
        '@media (max-width: 500px) { body { color: #ffffff; } }\n@media (min-width: 768px) { body { background: #ffffff; } }',
    });
    expect(mutuallyExclusiveMedia).toEqual([]);

    await fs.writeFile(
      path.join(m01Repo, 'index.html'),
      '<!doctype html><html lang="zh-CN"><body><h1>Browser Hook Test</h1></body></html>',
      'utf8',
    );
    const mergedAudit = await m01Insp.runApprovedToolAudit();
    expect(browserAuditCalls).toBe(1);
    expect(mergedAudit.trial.mobileCheckPassed).toBe(false);
    expect(
      mergedAudit.trial.toolFindings.some((f) => f.ruleId === 'browser-responsive-overflow'),
    ).toBe(true);

    // ── 4. R02：按文件用途统一大小限制（规格 2MiB / 脚手架文本 4MiB / 公开图片 10MiB）+ >2.4MiB 真实大图片完整生命周期验证 ──
    expect(resolveScaffoldReadPolicy('docs/requirements/SPEC.md').maxBytes).toBe(2 * 1024 * 1024);
    expect(resolveScaffoldReadPolicy('index.html').maxBytes).toBe(4 * 1024 * 1024);
    expect(resolveScaffoldReadPolicy('assets/published/hero.png').maxBytes).toBe(10 * 1024 * 1024);

    const makeLargeTruecolorPngWithPrivateText = (
      width: number,
      height: number,
      seedOffset: number,
      privateMarker: string,
    ): Buffer => {
      const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const crcTable = new Uint32Array(256);
      for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crcTable[i] = c >>> 0;
      }
      const crc32 = (buf: Buffer): number => {
        let c = 0xffffffff;
        for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
      };
      const chunk = (type: string, data: Buffer): Buffer => {
        const len = Buffer.alloc(4);
        len.writeUInt32BE(data.length, 0);
        const t = Buffer.from(type, 'ascii');
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
        return Buffer.concat([len, t, data, crc]);
      };
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(width, 0);
      ihdr.writeUInt32BE(height, 4);
      ihdr[8] = 8;
      ihdr[9] = 2; // truecolor RGB
      const rowStride = 1 + width * 3;
      const raw = Buffer.alloc(height * rowStride);
      let prng = (0x9e3779b9 ^ (seedOffset * 0x85ebca6b)) >>> 0;
      if (prng === 0) prng = 1;
      for (let y = 0; y < height; y++) {
        const rowStart = y * rowStride;
        raw[rowStart] = 0;
        for (let x = 0; x < width; x++) {
          const px = rowStart + 1 + x * 3;
          prng ^= prng << 13;
          prng ^= prng >>> 17;
          prng ^= prng << 5;
          raw[px] = prng & 0xff;
          raw[px + 1] = (prng >>> 8) & 0xff;
          raw[px + 2] = (prng >>> 16) & 0xff;
        }
      }
      // level: 0 生成标准 RFC1950 未压缩存储块，确保脱敏前后真实 PNG 体积均 > 2.4 MiB
      const idat = zlib.deflateSync(raw, { level: 0 });
      const textPayload = Buffer.concat([
        Buffer.from('Comment\0', 'ascii'),
        Buffer.from(privateMarker, 'ascii'),
      ]);
      return Buffer.concat([
        sig,
        chunk('IHDR', ihdr),
        chunk('tEXt', textPayload),
        chunk('IDAT', idat),
        chunk('IEND', Buffer.alloc(0)),
      ]);
    };

    const r02ExtDir = await makeTmp('r02-ext');
    const largeOrigPng = makeLargeTruecolorPngWithPrivateText(
      900,
      950,
      19,
      'R02_PRIVATE_CAMERA_SERIAL_8821',
    );
    expect(largeOrigPng.byteLength).toBeGreaterThan(2_400_000);
    const largeOrigPath = path.join(r02ExtDir, 'studio-work-large.png');
    await fs.writeFile(largeOrigPath, largeOrigPng);
    const exportedStaticZipPath = path.join(r02ExtDir, 'r02-static-site.zip');
    const exportedBackupZipPath = path.join(r02ExtDir, 'r02-project-backup.zip');

    const r02Repo = await makeTmp('r02-repo');
    await G.initRepo(r02Repo);
    const r02Prefs = await makeTmp('r02-prefs');
    const r02Ctrl = new TaskController({
      repo: r02Repo,
      makeExecutor: () => new FakeExecutor([]),
      fallbackSandboxRunner: testSandboxRunner(),
      pickDirectory: async () => null,
      pickImageFiles: async () => [largeOrigPath],
      pickZipSavePath: async () => exportedStaticZipPath,
      pickBackupSavePath: async () => exportedBackupZipPath,
      pickBackupOpenPath: async () => exportedBackupZipPath,
      prefs: new TaskPrefs(r02Prefs),
    });

    // 1) 导入 >2.4 MiB 真实大图并关联公开条目 + 独立详情页
    await r02Ctrl.siteMutateContent({
      action: 'save_brief',
      siteTitle: '山海银盐大画幅工坊',
      whatWeDo: '8x10 大画幅银盐接触印相与收藏装裱',
      whoReads: '画廊策展人与影像收藏者',
      desiredVisitorAction: '浏览巨幅作品细节并预约看片',
    });
    const impLarge = await r02Ctrl.siteMutateContent({
      action: 'pick_and_import_images',
      publicApproved: true,
    });
    const largeAsset = impLarge.workspace.record.assets[0]!;
    expect(largeAsset.byteSize).toBeGreaterThan(2_400_000);

    await r02Ctrl.siteMutateContent({
      action: 'upsert_item',
      id: 'contact-print-8x10',
      title: '8x10 铂金印相原作装裱',
      summary: '纯棉无酸水彩纸手工涂布印相',
      body: '每幅均附暗房冲印编号与无酸卡纸装裱说明。',
      hasDetailPage: true,
      assetIds: [largeAsset.id],
      priceKind: 'amount',
      amountMinor: 128000,
    });

    const draftForR02 = await r02Ctrl.getRequirementDraft();
    await r02Ctrl.saveRequirementDraft({
      step6: {
        assumptions: draftForR02.draft.step6.assumptions.map((a) => ({ ...a, confirmed: true })),
      },
    });
    await r02Ctrl.freezeRequirementSpec();

    // 2) 初次生成 -> 再生成（Demo 1 -> Demo 2 -> Demo 3），全程经 readSafeBytes 读取 >2.4MiB 公开派生图零报错
    await r02Ctrl.demoBootstrap({ stage: 'demo_1_visual' });
    const publishedImgPath = path.join(
      r02Repo,
      'assets',
      'published',
      `${largeAsset.id}${largeAsset.ext}`,
    );
    const publishedBytes1 = await fs.readFile(publishedImgPath);
    expect(publishedBytes1.byteLength).toBeGreaterThan(2_400_000);
    expect(publishedBytes1.toString('ascii')).not.toContain('R02_PRIVATE_CAMERA_SERIAL_8821');

    await r02Ctrl.demoBootstrap({ stage: 'demo_2_interactive' });
    await r02Ctrl.demoBootstrap({ stage: 'demo_3_candidate' });

    // 3) 用户手工替换 >2.4MiB 公开图片后再生成，验证手改大图同样无损保留
    const customRetouchedLargePng = buildSanitizedPublicImageBuffer(
      makeLargeTruecolorPngWithPrivateText(905, 955, 73, 'STRIP_ME'),
      'png',
    );
    expect(customRetouchedLargePng.byteLength).toBeGreaterThan(2_450_000);
    await fs.writeFile(publishedImgPath, customRetouchedLargePng);
    await G.commitPaths(
      r02Repo,
      [`assets/published/${largeAsset.id}${largeAsset.ext}`],
      'user: retouch high-res published png',
    );
    await r02Ctrl.demoBootstrap({ stage: 'demo_3_candidate' });
    expect(Buffer.compare(await fs.readFile(publishedImgPath), customRetouchedLargePng)).toBe(0);

    // 4) 双轨验收 -> 发布预检 -> 静态站点 ZIP 导出
    const machineAcc = await r02Ctrl.demoRunAcceptance({ mode: 'machine_only' });
    expect(machineAcc.acceptance.machineTrack.status).toBe('passed');
    const finalAcc = await r02Ctrl.demoRunAcceptance({
      mode: 'user_only',
      expectedCommitSha: machineAcc.currentCommitSha!,
      expectedStage: 'demo_3_candidate',
      userConfirmations: {
        layoutResponsive: true,
        coreFlow: true,
        copyAndAssets: true,
        annotationsResolved: true,
      },
    });
    expect(finalAcc.acceptance.publishUnlocked).toBe(true);

    const preflight = await r02Ctrl.publishRunPreflight();
    expect(preflight.preflight.status).toBe('ready');
    expect(preflight.preflight.blockingReasons).toEqual([]);
    const zipExport = await r02Ctrl.publishExportStaticZip();
    expect(zipExport.cancelled).toBe(false);
    const staticZipStat = await fs.stat(exportedStaticZipPath);
    expect(staticZipStat.size).toBeGreaterThan(2_400_000);
    const staticZipRaw = await fs.readFile(exportedStaticZipPath);
    expect(staticZipRaw.toString('latin1')).not.toContain('R02_PRIVATE_CAMERA_SERIAL_8821');

    // 5) 项目脱敏备份导出与恢复至空白新项目
    const backupRes = await r02Ctrl.siteMutateContent({ action: 'export_sanitized_backup' });
    expect(backupRes.cancelled).not.toBe(true);
    expect((await fs.stat(exportedBackupZipPath)).size).toBeGreaterThan(2_400_000);

    const restoredRepo = await makeTmp('r02-restored-repo');
    await G.initRepo(restoredRepo);
    const restoredCtrl = new TaskController({
      repo: restoredRepo,
      makeExecutor: () => new FakeExecutor([]),
      pickDirectory: async () => null,
      pickBackupOpenPath: async () => exportedBackupZipPath,
      prefs: new TaskPrefs(await makeTmp('r02-restored-prefs')),
    });
    const restoredWs = await restoredCtrl.siteMutateContent({ action: 'restore_sanitized_backup' });
    expect(restoredWs.workspace.record.assets).toHaveLength(1);
    expect(restoredWs.workspace.record.assets[0]!.byteSize).toBe(largeOrigPng.byteLength);
    const restoredOrigBytes = await fs.readFile(
      path.join(
        restoredRepo,
        '.studio',
        'assets',
        'originals',
        `${largeAsset.id}${largeAsset.ext}`,
      ),
    );
    expect(Buffer.compare(restoredOrigBytes, largeOrigPng)).toBe(0);

    // 6) 反向安全边界：冻结规格文件超过 2MiB 仍被严格拒绝，未因放宽图片上限而削弱规格文本上限保护
    await fs.writeFile(
      path.join(r02Repo, 'docs', 'requirements', 'spec.v1.0.json'),
      'x'.repeat(2 * 1024 * 1024 + 64),
      'utf8',
    );
    await G.commitPaths(r02Repo, ['docs/requirements/spec.v1.0.json'], 'test oversized spec');
    await expect(
      scaffoldNoviceSite({
        projectRoot: r02Repo,
        stage: 'demo_3_candidate',
        preserveCustomizations: true,
        allowExistingManagedFiles: true,
      }),
    ).rejects.toThrow(/冻结规格文件大小或链接属性异常/);
  });

  it('Codex 第 4 轮独审全部深层反例回归（M01 失败零写+当前样式锁+unverified禁升+跨版零继承 / M06 缓存保留离线限流部分结果+跨分类快照不可变 / M05 >50条不丢告警 / R02 预览与ZIP同步拦截>4MiB文本）', async () => {
    // ── 1. M01 深层反例 1～4：unverified-head 即使有登记更新仍拒绝升级、失败升级对内容零写入、成功升级保留手改与锁定配色、新目标版本不继承旧补丁 ──
    const r4GlobalDir = await makeTmp('r4-global');
    let r4HttpMode: 'ok_shared_pricing' | 'ok_shared_gallery' | 'offline' | 'rate_limited' | 'partial_12' =
      'ok_shared_pricing';
    const r4Global = new GlobalInspirationStore({
      dataDir: r4GlobalDir,
      fetchFn: (async () => {
        if (r4HttpMode === 'offline') {
          throw new Error('ECONNREFUSED simulated offline');
        }
        if (r4HttpMode === 'rate_limited') {
          return new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
            status: 429,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (r4HttpMode === 'partial_12') {
          return new Response(
            JSON.stringify({
              total_count: 12,
              incomplete_results: true,
              items: Array.from({ length: 12 }, (_, idx) => ({
                id: 9500 + idx,
                full_name: `studio/partial-item-${idx}`,
                html_url: `https://github.com/studio/partial-item-${idx}`,
                description: `Partial item ${idx}`,
                stargazers_count: 300 - idx * 5,
                language: 'CSS',
                default_branch: 'main',
                pushed_at: '2026-12-20T00:00:00Z',
                size: 80,
                license: { spdx_id: 'MIT' },
              })),
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        const isPricing = r4HttpMode === 'ok_shared_pricing';
        return new Response(
          JSON.stringify({
            total_count: 1,
            incomplete_results: false,
            items: [
              {
                id: 9400,
                full_name: 'studio/shared-cross-cat',
                html_url: 'https://github.com/studio/shared-cross-cat',
                description: isPricing ? 'Pricing view snapshot' : 'Gallery view snapshot',
                stargazers_count: isPricing ? 500 : 30,
                language: 'CSS',
                default_branch: 'main',
                pushed_at: '2026-12-20T00:00:00Z',
                size: 80,
                license: { spdx_id: 'MIT' },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });
    await r4Global.updateSettings({ onlineDiscoveryMode: 'consented_online', topN: 10 });

    // (M06 §6.3) 同一仓库跨分类查询：service_pricing 命中 500 星，随后 gallery_portfolio 命中 30 星 -> 读取 service_pricing 仍保持 500 星与 service_pricing 分类！
    const pricingSnap1 = await r4Global.discoverCategory({
      category: 'service_pricing',
      forceRefresh: true,
    });
    expect(pricingSnap1.popularLeaderboard[0]!.id).toBe('gh-studio-shared-cross-cat');
    expect(pricingSnap1.popularLeaderboard[0]!.category).toBe('service_pricing');
    expect(pricingSnap1.popularLeaderboard[0]!.stars).toBe(500);

    r4HttpMode = 'ok_shared_gallery';
    const gallerySnap1 = await r4Global.discoverCategory({
      category: 'gallery_portfolio',
      forceRefresh: true,
    });
    expect(gallerySnap1.popularLeaderboard[0]!.category).toBe('gallery_portfolio');
    expect(gallerySnap1.popularLeaderboard[0]!.stars).toBe(30);

    const pricingSnapAfterGallery = await r4Global.getView('service_pricing');
    expect(pricingSnapAfterGallery.popularLeaderboard[0]!.category).toBe('service_pricing');
    expect(pricingSnapAfterGallery.popularLeaderboard[0]!.stars).toBe(500);

    // (M06 §6.2) 离线 / 429 / partial_results / expired_cache 经再次非强刷查询绝不被篡改为 complete 或 shortage
    r4HttpMode = 'offline';
    const unqueriedEditorialOffline = await r4Global.discoverCategory({
      category: 'editorial_notes',
      forceRefresh: true,
    });
    expect(unqueriedEditorialOffline.latestQuerySnapshot?.completeness).toBe('offline');
    const editorialRetryOffline = await r4Global.discoverCategory({
      category: 'editorial_notes',
      forceRefresh: false,
    });
    expect(editorialRetryOffline.latestQuerySnapshot?.completeness).toBe('offline');

    r4HttpMode = 'rate_limited';
    const typoRateLimited = await r4Global.discoverCategory({
      category: 'chinese_typography',
      forceRefresh: true,
    });
    expect(typoRateLimited.latestQuerySnapshot?.completeness).toBe('rate_limited');
    const typoRetryRateLimited = await r4Global.discoverCategory({
      category: 'chinese_typography',
      forceRefresh: false,
    });
    expect(typoRetryRateLimited.latestQuerySnapshot?.completeness).toBe('rate_limited');

    r4HttpMode = 'partial_12';
    const partialInitial = await r4Global.discoverCategory({
      category: 'responsive_audit',
      forceRefresh: true,
    });
    expect(partialInitial.latestQuerySnapshot?.completeness).toBe('partial_results');
    const partialCacheHit = await r4Global.discoverCategory({
      category: 'responsive_audit',
      forceRefresh: false,
    });
    expect(partialCacheHit.latestQuerySnapshot?.completeness).toBe('partial_results');

    r4HttpMode = 'offline';
    const expiredFallback = await r4Global.discoverCategory({
      category: 'responsive_audit',
      forceRefresh: true,
    });
    expect(expiredFallback.latestQuerySnapshot?.completeness).toBe('expired_cache');
    const expiredRetryStillOffline = await r4Global.discoverCategory({
      category: 'responsive_audit',
      forceRefresh: false,
    });
    expect(expiredRetryStillOffline.latestQuerySnapshot?.completeness).toBe('expired_cache');

    // (M01 §5.3) unverified-head 绑定即使主进程后来写入了 40 位 commit 更新，也绝不报告 upgraded:true
    const r4Repo = await makeTmp('r4-repo');
    await G.initRepo(r4Repo);
    const r4Store = await RecordStore.open(path.join(r4Repo, '.studio'));
    const r4Content = new SiteContentStore({
      projectId: 'proj-r4',
      projectRoot: r4Repo,
      getRecordStore: async () => r4Store,
    });
    let browserWarnInjected = false;
    const r4Insp = new ProjectInspirationStore({
      projectId: 'proj-r4',
      projectRoot: r4Repo,
      getRecordStore: async () => r4Store,
      globalStore: r4Global,
      siteContentStore: r4Content,
      inspectSiteInRealBrowser: async () =>
        browserWarnInjected
          ? [
              {
                ruleId: 'browser-usability-heading',
                severity: 'warn',
                file: 'index.html',
                line: 1,
                selector: 'h1 @320px',
                measuredValue: 'h1 visibility:hidden',
                plainExplanation: '主标题被隐藏。',
                plainFix: '恢复可见。',
              },
            ]
          : [],
    });

    const unvPinTrial = await r4Insp.runPrincipleDigest({
      candidateId: 'gh-studio-shared-cross-cat',
      principleText: '舒展留白 airy',
    });
    await r4Insp.applyTrialToSite(unvPinTrial.trial.id);
    await r4Global.recordVerifiedCandidateUpdate({
      candidateId: 'gh-studio-shared-cross-cat',
      availableUpdateVersion: 'commit:ffffffffffffffffffffffffffffffffffffffff',
      pendingUpdateCodeLicense: 'MIT',
    });
    const revBeforeUnvUpg = (await r4Content.getWorkspace()).revision;
    const unvUpgAttempt = await r4Insp.trialUpgradePinnedResource({
      candidateId: 'gh-studio-shared-cross-cat',
    });
    expect(unvUpgAttempt.upgraded).toBe(false);
    expect(unvUpgAttempt.checkStatus).toBe('unverified_version');
    expect(unvUpgAttempt.contentWorkspace.revision).toBe(revBeforeUnvUpg);

    // (M01 §5.4 + §5.5 + §5.6) 固定可核实版本 1.0.0 -> 用户后续手改 spacing=compact + 锁定自定义配色 -> 失败升级零写 -> 合法升级保留手改与锁定配色 -> 新版本不继承旧补丁
    await r4Global.seedCandidatesForVerification([
      {
        ...pricingSnap1.popularLeaderboard[0]!,
        id: 'verified-sem-res',
        stableRepoId: 'github:studio/verified-sem-res',
        verifiedVersion: '1.0.0',
        originKind: 'test_fixture',
        suggestedStylePatch: { spacingScale: 'balanced', customPalette: null },
      },
    ]);
    const semTrial = await r4Insp.runPrincipleDigest({
      candidateId: 'verified-sem-res',
      principleText: '均衡留白 balanced',
    });
    await r4Insp.applyTrialToSite(semTrial.trial.id);

    const lockedUserPalette = {
      background: '#FFFFFF',
      surface: '#F4F6F8',
      accent: '#2F5C49',
      text: '#111111',
    };
    const afterUserManualStyle = await r4Content.setLayoutAndActions({
      styleOverrides: {
        spacingScale: 'compact',
        headingHierarchy: 'editorial',
        cardImageRatio: '4:3',
        motionIntensity: 'subtle',
        customPalette: lockedUserPalette,
      },
    });
    await r4Insp.setFieldLocks({ lockPalette: true });
    const revBeforeFailedUpgrade = afterUserManualStyle.revision;

    await r4Global.recordVerifiedCandidateUpdate({
      candidateId: 'verified-sem-res',
      availableUpdateVersion: '2.0.0',
      pendingUpdateCodeLicense: 'restricted',
    });
    const failedUpg = await r4Insp.trialUpgradePinnedResource({
      candidateId: 'verified-sem-res',
    });
    expect(failedUpg.upgraded).toBe(false);
    expect(failedUpg.checkStatus).toBe('rolled_back_on_failure');
    // 核心断言：失败升级对 SiteContentStore 零写入，用户后续手改 compact 与锁定配色分毫未变！
    expect(failedUpg.contentWorkspace.revision).toBe(revBeforeFailedUpgrade);
    expect(failedUpg.contentWorkspace.record.styleOverrides.spacingScale).toBe('compact');
    expect(failedUpg.contentWorkspace.record.styleOverrides.customPalette).toEqual(lockedUserPalette);

    // 登记 3.0.0（仅调整 headingHierarchy: 'calm'，不含 customPalette） -> 生成新旧比较试排预览（不自动改写站点样式），用户主动应用后升级至 3.0.0 且保留用户 compact 与锁定配色！
    await r4Global.recordVerifiedCandidateUpdate({
      candidateId: 'verified-sem-res',
      availableUpdateVersion: '3.0.0',
      pendingUpdateCodeLicense: 'MIT',
      pendingUpdateStylePatch: { headingHierarchy: 'calm' },
    });
    const previewUpg3 = await r4Insp.trialUpgradePinnedResource({
      candidateId: 'verified-sem-res',
    });
    expect(previewUpg3.upgraded).toBe(false);
    expect(previewUpg3.checkStatus).toBe('update_detected_pending');
    expect(previewUpg3.contentWorkspace.revision).toBe(revBeforeFailedUpgrade);
    expect(previewUpg3.trial?.status).toBe('preview_ready');
    const okUpg3 = await r4Insp.applyTrialToSite(previewUpg3.trial!.id);
    expect(okUpg3.contentWorkspace.record.styleOverrides.headingHierarchy).toBe('calm');
    expect(okUpg3.contentWorkspace.record.styleOverrides.spacingScale).toBe('compact');
    expect(okUpg3.contentWorkspace.record.styleOverrides.customPalette).toEqual(lockedUserPalette);

    // §5.6：先登记 3.1.0 附带 spacingScale: 'airy'，再登记 3.2.0 不附带补丁 -> 预览并主动应用升级至 3.2.0 时严禁继承 3.1.0 的 airy 补丁！
    await r4Global.recordVerifiedCandidateUpdate({
      candidateId: 'verified-sem-res',
      availableUpdateVersion: '3.1.0',
      pendingUpdateCodeLicense: 'MIT',
      pendingUpdateStylePatch: { spacingScale: 'airy' },
    });
    await r4Global.recordVerifiedCandidateUpdate({
      candidateId: 'verified-sem-res',
      availableUpdateVersion: '3.2.0',
      pendingUpdateCodeLicense: 'MIT',
    });
    const previewUpg32 = await r4Insp.trialUpgradePinnedResource({
      candidateId: 'verified-sem-res',
    });
    expect(previewUpg32.upgraded).toBe(false);
    expect(previewUpg32.checkStatus).toBe('update_detected_pending');
    const okUpg32 = await r4Insp.applyTrialToSite(previewUpg32.trial!.id);
    expect(
      okUpg32.view.projectRecord.pinnedResources.find((p) => p.candidateId === 'verified-sem-res')
        ?.pinnedVersion,
    ).toBe('3.2.0');
    expect(okUpg32.contentWorkspace.record.styleOverrides.spacingScale).toBe('compact');

    // ── 2. M05 §7.3：超过 50 条静态 info 规则时，排序前后结果一致且绝不截断丢弃末尾静态或真实浏览器 warn ──
    const fiftyFiveInfoBlocks = Array.from(
      { length: 55 },
      (_, i) => `body { background: #ffffff; color: #11111${(i % 9) + 1}; }`,
    ).join('\n');
    const orderA = runApprovedResponsiveAuditTool({
      'a.css': `${fiftyFiveInfoBlocks}\n.overflow-tail { min-width: 640px; }`,
    });
    const orderB = runApprovedResponsiveAuditTool({
      'b.css': `.overflow-tail { min-width: 640px; }\n${fiftyFiveInfoBlocks}`,
    });
    expect(orderA.filter((f) => f.severity === 'warn')).toHaveLength(1);
    expect(orderB.filter((f) => f.severity === 'warn')).toHaveLength(1);

    await fs.writeFile(
      path.join(r4Repo, 'index.html'),
      '<!doctype html><html lang="zh-CN"><body><h1>Hidden Check</h1></body></html>',
      'utf8',
    );
    await fs.writeFile(path.join(r4Repo, 'styles.css'), fiftyFiveInfoBlocks, 'utf8');
    browserWarnInjected = true;
    const auditWith55InfosAnd1BrowserWarn = await r4Insp.runApprovedToolAudit();
    expect(auditWith55InfosAnd1BrowserWarn.trial.mobileCheckPassed).toBe(false);
    expect(auditWith55InfosAnd1BrowserWarn.trial.toolFindings[0]!.ruleId).toBe(
      'browser-usability-heading',
    );

    // ── 3. R02 §8.4：预览服务与静态打包对 >4MiB HTML 文本同步拒绝，与 site-scaffold 100% 一致 ──
    expect(resolveSitePurposeMaxBytes('index.html')).toBe(4 * 1024 * 1024);
    expect(resolveSitePurposeMaxBytes('assets/published/photo.png')).toBe(10 * 1024 * 1024);
    expect(resolveSitePurposeMaxBytes('docs/requirements/spec.v1.0.json')).toBe(2 * 1024 * 1024);

    const r02TextDir = await makeTmp('r02-text-4m');
    await fs.writeFile(
      path.join(r02TextDir, 'index.html'),
      `<!doctype html><html lang="zh-CN"><body>${'a'.repeat(4 * 1024 * 1024 + 32)}</body></html>`,
      'utf8',
    );
    const previewSrv = new DemoPreviewServer(r02TextDir);
    const srvInfo = await previewSrv.start();
    try {
      const resp = await fetch(`${srvInfo.previewOrigin}/index.html`);
      expect(resp.status).toBe(413);
    } finally {
      await previewSrv.stop();
    }
    await expect(assembleProductionSiteBundle(r02TextDir)).rejects.toThrow(/超过用途体积上限（4MB）/);
  });

  it('修订版方案 B 九项关闭条件与 A/B/C 三组确定性并发反例（M01 零自动写+预期 revision 冲突保护+缺许可标未核实 / M05 空页零规则零样本失败关闭+>50 完整告警+半透明拦截 / M06 历史无冻结快照直接过期 / R02 公开目录超限文本统一拒绝 / APP-47 显式通道选择与 UI 人工统计分离）', async () => {
    const makeIsolatedStores = async (tag: string) => {
      const repoDir = await makeTmp(`planb-repo-${tag}`);
      const globalDir = await makeTmp(`planb-global-${tag}`);
      await G.initRepo(repoDir);
      const recordStore = await RecordStore.open(path.join(repoDir, '.studio'));
      const contentStore = new SiteContentStore({
        projectId: `proj-${tag}`,
        projectRoot: repoDir,
        getRecordStore: async () => recordStore,
      });
      const globalStore = new GlobalInspirationStore({ dataDir: globalDir });
      const inspStore = new ProjectInspirationStore({
        projectId: `proj-${tag}`,
        projectRoot: repoDir,
        getRecordStore: async () => recordStore,
        globalStore,
        siteContentStore: contentStore,
      });
      return { repoDir, globalDir, recordStore, contentStore, globalStore, inspStore };
    };

    // ── 反例 A：应用试排期间用户保存新样式 -> SiteContentStore SerialGate 内 expectedRevision 冲突拦截，用户最新修改不被覆盖 ──
    {
      const { contentStore, inspStore } = await makeIsolatedStores('conc-a');
      await contentStore.setLayoutAndActions({
        styleOverrides: { spacingScale: 'balanced', headingHierarchy: 'editorial' },
      });
      const { trial } = await inspStore.runPrincipleDigest({
        principleText: '采用舒展留白提升阅读呼吸感',
      });
      const origPeekWs = contentStore.peekWorkspace.bind(contentStore);
      let hooked = false;
      contentStore.peekWorkspace = async (...args) => {
        const ws = await origPeekWs(...args);
        if (!hooked) {
          hooked = true;
          await contentStore.setLayoutAndActions({
            styleOverrides: { headingHierarchy: 'calm' },
          });
        }
        return ws;
      };
      await expect(inspStore.applyTrialToSite(trial.id)).rejects.toThrow(/重新生成试排预览/);
      contentStore.peekWorkspace = origPeekWs;
      const finalWs = await contentStore.getWorkspace();
      expect(finalWs.record.styleOverrides.headingHierarchy).toBe('calm');
      expect(finalWs.record.styleOverrides.spacingScale).toBe('balanced');
      expect((await inspStore.getView()).projectRecord.trials.find((t) => t.id === trial.id)?.status).toBe(
        'preview_ready',
      );
    }

    // ── 反例 B：撤销试排期间用户保存新样式 -> SiteContentStore SerialGate 内 expectedRevision 冲突拦截，用户最新修改不被覆盖 ──
    {
      const { contentStore, inspStore } = await makeIsolatedStores('conc-b');
      await contentStore.setLayoutAndActions({
        styleOverrides: { spacingScale: 'balanced', headingHierarchy: 'editorial' },
      });
      const { trial } = await inspStore.runPrincipleDigest({
        principleText: '采用舒展留白提升阅读呼吸感',
      });
      await inspStore.applyTrialToSite(trial.id);

      const origPeekWs = contentStore.peekWorkspace.bind(contentStore);
      let hooked = false;
      contentStore.peekWorkspace = async (...args) => {
        const ws = await origPeekWs(...args);
        if (!hooked) {
          hooked = true;
          await contentStore.setLayoutAndActions({
            styleOverrides: { headingHierarchy: 'calm' },
          });
        }
        return ws;
      };
      await expect(inspStore.undoAppliedTrial(trial.id)).rejects.toThrow(/重新预览/);
      contentStore.peekWorkspace = origPeekWs;
      const finalWs = await contentStore.getWorkspace();
      expect(finalWs.record.styleOverrides.headingHierarchy).toBe('calm');
      expect(finalWs.record.styleOverrides.spacingScale).toBe('airy');
      expect((await inspStore.getView()).projectRecord.trials.find((t) => t.id === trial.id)?.status).toBe(
        'applied',
      );
    }

    // ── 反例 C：试排完成后用户修改页面（内容或样式），再应用过期试排 -> 拒绝覆盖用户最新修改并提示重新预览；跨项目样式并发写入同样受保护 ──
    {
      const { contentStore, inspStore } = await makeIsolatedStores('conc-c');
      await contentStore.setLayoutAndActions({
        styleOverrides: { spacingScale: 'balanced', headingHierarchy: 'editorial' },
      });
      const { trial: staleTrial1 } = await inspStore.runPrincipleDigest({
        principleText: '采用舒展留白提升阅读呼吸感',
      });
      // 用户仅修改页面文案与三问事实，未改样式 -> 试排基线 revision 已过期，应用时拒绝并保留新站名
      await contentStore.saveBriefQuestions({ siteTitle: '用户刚保存的最新页面标题' });
      await expect(inspStore.applyTrialToSite(staleTrial1.id)).rejects.toThrow(/已过期.*重新生成试排预览/);
      expect((await contentStore.getWorkspace()).record.brief.siteTitle).toBe('用户刚保存的最新页面标题');

      // 用户重新生成试排后又修改样式，再应用过期试排 -> 同样拒绝并保留最新样式
      const { trial: staleTrial2 } = await inspStore.runPrincipleDigest({
        principleText: '采用舒展留白提升阅读呼吸感',
      });
      await contentStore.setLayoutAndActions({
        styleOverrides: { headingHierarchy: 'calm' },
      });
      await expect(inspStore.applyTrialToSite(staleTrial2.id)).rejects.toThrow(/已过期.*重新生成试排预览/);
      expect((await contentStore.getWorkspace()).record.styleOverrides.headingHierarchy).toBe('calm');
      expect((await contentStore.getWorkspace()).record.styleOverrides.spacingScale).toBe('balanced');

      // 同类路径：applyCrossProjectStyleToProject 期间用户并发保存新配色 -> 冲突拒绝且保留用户新配色
      const { preset } = await inspStore.promoteCurrentStyleToGlobal({ name: '测试跨项目样式' });
      await inspStore.setFieldLocks({ lockPalette: true });
      const origPeekWs = contentStore.peekWorkspace.bind(contentStore);
      let crossHooked = false;
      const userNewPalette = {
        background: '#FAF8F5',
        surface: '#EFECE6',
        accent: '#355E3B',
        text: '#1B1B1B',
      };
      contentStore.peekWorkspace = async (...args) => {
        const ws = await origPeekWs(...args);
        if (!crossHooked) {
          crossHooked = true;
          await contentStore.setLayoutAndActions({
            styleOverrides: { customPalette: userNewPalette },
          });
        }
        return ws;
      };
      await expect(inspStore.applyCrossProjectStyleToProject(preset.id)).rejects.toThrow(/重新预览/);
      contentStore.peekWorkspace = origPeekWs;
      expect((await contentStore.getWorkspace()).record.styleOverrides.customPalette).toEqual(
        userNewPalette,
      );
    }

    // ── §15.2 #1（M01 + APP-26）：取消自动写样式、升级读取后用户并发保存新样式零覆盖、目标许可缺失标未核实、主动应用与一键撤销恢复闭环 ──
    {
      const { contentStore, globalStore, inspStore } = await makeIsolatedStores('m01-planb');
      const baseLib = await globalStore.readLibrary();
      await globalStore.seedCandidatesForVerification([
        {
          ...baseLib.candidates[0]!,
          id: 'pin-sem-1',
          stableRepoId: 'github:studio/pin-sem-1',
          verifiedVersion: '1.0.0',
          originKind: 'test_fixture',
          licenseAndCost: {
            ...baseLib.candidates[0]!.licenseAndCost,
            codeLicense: 'MIT',
          },
        },
      ]);
      const pinTrial = await inspStore.runPrincipleDigest({
        candidateId: 'pin-sem-1',
        principleText: '紧凑留白 compact',
      });
      await inspStore.applyTrialToSite(pinTrial.trial.id);

      // 目标版本 2.0.0 未登记 pendingUpdateCodeLicense -> 明确标记 unverified_version（严禁继承 1.0.0 的 MIT！）
      await globalStore.recordVerifiedCandidateUpdate({
        candidateId: 'pin-sem-1',
        availableUpdateVersion: '2.0.0',
        pendingUpdateStylePatch: { headingHierarchy: 'calm' },
      });
      const revBeforeMissingLic = (await contentStore.getWorkspace()).revision;
      const missingLicUpg = await inspStore.trialUpgradePinnedResource({ candidateId: 'pin-sem-1' });
      expect(missingLicUpg.upgraded).toBe(false);
      expect(missingLicUpg.checkStatus).toBe('unverified_version');
      expect(missingLicUpg.binding.pinnedVersion).toBe('1.0.0');
      expect(missingLicUpg.contentWorkspace.revision).toBe(revBeforeMissingLic);

      // 目标版本 3.0.0 登记已核实 MIT：在 trialUpgradePinnedResource 读取期间用户并发保存 spacingScale='airy'
      await globalStore.recordVerifiedCandidateUpdate({
        candidateId: 'pin-sem-1',
        availableUpdateVersion: '3.0.0',
        pendingUpdateCodeLicense: 'MIT',
        pendingUpdateStylePatch: { headingHierarchy: 'calm' },
      });
      const origReadLib = globalStore.readLibrary.bind(globalStore);
      let armed = true;
      globalStore.readLibrary = async (...args) => {
        const l = await origReadLib(...args);
        if (armed) {
          armed = false;
          await new Promise((r) => setTimeout(r, 10));
          await contentStore.setLayoutAndActions({
            styleOverrides: { spacingScale: 'airy' },
          });
        }
        return l;
      };
      const concurrentUpg = await inspStore.trialUpgradePinnedResource({ candidateId: 'pin-sem-1' });
      globalStore.readLibrary = origReadLib;
      // 1) trialUpgradePinnedResource 本身零自动写样式，用户并发保存的 airy 100% 保留！
      expect(concurrentUpg.upgraded).toBe(false);
      expect(concurrentUpg.checkStatus).toBe('update_detected_pending');
      expect((await contentStore.getWorkspace()).record.styleOverrides.spacingScale).toBe('airy');
      // 2) 因该试排预览生成在用户并发保存之前，若直接应用该过期升级预览亦被 expectedRevision 拦截！
      await expect(inspStore.applyTrialToSite(concurrentUpg.trial!.id)).rejects.toThrow(
        /重新生成试排预览/,
      );
      expect((await contentStore.getWorkspace()).record.styleOverrides.spacingScale).toBe('airy');

      // 3) 重新生成基于最新 airy 状态的升级对比预览 -> 主动应用升至 3.0.0 -> 一键撤销恢复回 1.0.0
      const freshUpg = await inspStore.trialUpgradePinnedResource({ candidateId: 'pin-sem-1' });
      expect(freshUpg.trial?.status).toBe('preview_ready');
      const applied3 = await inspStore.applyTrialToSite(freshUpg.trial!.id);
      expect(
        applied3.view.projectRecord.pinnedResources.find((p) => p.candidateId === 'pin-sem-1')
          ?.pinnedVersion,
      ).toBe('3.0.0');
      expect(applied3.contentWorkspace.record.styleOverrides.spacingScale).toBe('airy');
      expect(applied3.contentWorkspace.record.styleOverrides.headingHierarchy).toBe('calm');

      const undoneTo1 = await inspStore.undoAppliedTrial(freshUpg.trial!.id);
      expect(
        undoneTo1.view.projectRecord.pinnedResources.find((p) => p.candidateId === 'pin-sem-1')
          ?.pinnedVersion,
      ).toBe('1.0.0');
      expect(undoneTo1.contentWorkspace.record.styleOverrides.spacingScale).toBe('airy');
    }

    // ── §15.2 #2 & #3（M05）：空首页、零规则、零浏览器样本均不得通过；>50 条告警完整保留；半透明 0.02 文本不得误报确定性达标 ──
    {
      const { repoDir, recordStore, contentStore, globalStore } = await makeIsolatedStores('m05-planb');
      let mockBrowserResult: Array<{
        ruleId: string;
        severity: 'warn' | 'info';
        file: string;
        line: number;
        selector: string;
        measuredValue: string;
        plainExplanation: string;
        plainFix: string;
      }> = [];
      const inspAudit = new ProjectInspirationStore({
        projectId: 'proj-m05-planb',
        projectRoot: repoDir,
        getRecordStore: async () => recordStore,
        globalStore,
        siteContentStore: contentStore,
        inspectSiteInRealBrowser: async () => mockBrowserResult,
      });

      // (a) 空首页 index.html="" + 零有效规则 styles.css="body{margin:0}" -> 绝不可判通过！
      await fs.writeFile(path.join(repoDir, 'index.html'), '', 'utf8');
      await fs.writeFile(path.join(repoDir, 'styles.css'), 'body{margin:0}', 'utf8');
      const emptyAudit = await inspAudit.runApprovedToolAudit();
      expect(emptyAudit.trial.mobileCheckPassed).toBe(false);
      expect(
        emptyAudit.trial.toolFindings.some((f) => f.ruleId === 'audit-empty-or-missing-index'),
      ).toBe(true);
      expect(emptyAudit.trial.changedFactsNote).not.toContain('均符合');

      // (b) 非空首页但浏览器返回零样本（[]，无 browser-4vp-verified） -> 绝不可判通过！
      await fs.writeFile(
        path.join(repoDir, 'index.html'),
        '<!doctype html><html lang="zh-CN"><body><h1>Test</h1></body></html>',
        'utf8',
      );
      mockBrowserResult = [];
      const zeroBrowserSampleAudit = await inspAudit.runApprovedToolAudit();
      expect(zeroBrowserSampleAudit.trial.mobileCheckPassed).toBe(false);
      expect(
        zeroBrowserSampleAudit.trial.toolFindings.some((f) => f.ruleId === 'browser-evidence-missing'),
      ).toBe(true);

      // (c) 静态无浏览器模式下 styles.css="body{margin:0}" 零对比度规则 -> 绝不可判通过！
      const inspStaticOnly = new ProjectInspirationStore({
        projectId: 'proj-m05-static',
        projectRoot: repoDir,
        getRecordStore: async () => recordStore,
        globalStore,
        siteContentStore: contentStore,
      });
      const zeroRuleStaticAudit = await inspStaticOnly.runApprovedToolAudit();
      expect(zeroRuleStaticAudit.trial.mobileCheckPassed).toBe(false);
      expect(
        zeroRuleStaticAudit.trial.toolFindings.some((f) => f.ruleId === 'audit-insufficient-evidence'),
      ).toBe(true);

      // (d) 55 条静态溢出告警 + 1 条浏览器标题不可见告警 = 56 条告警全部完整保留在持久化 toolFindings 中！
      const fiftyFiveWarnsCss = Array.from(
        { length: 55 },
        (_, i) => `.wide-${i} { min-width: ${600 + i}px; }`,
      ).join('\n');
      await fs.writeFile(path.join(repoDir, 'styles.css'), fiftyFiveWarnsCss, 'utf8');
      mockBrowserResult = [
        {
          ruleId: 'browser-usability-heading',
          severity: 'warn',
          file: 'index.html',
          line: 1,
          selector: 'h1 @320px',
          measuredValue: 'h1 opacity 0.02',
          plainExplanation: '主标题近乎全透明不可见。',
          plainFix: '恢复不透明显示。',
        },
      ];
      const fullWarnsAudit = await inspAudit.runApprovedToolAudit();
      expect(fullWarnsAudit.trial.mobileCheckPassed).toBe(false);
      expect(fullWarnsAudit.trial.toolFindings.filter((f) => f.severity === 'warn')).toHaveLength(56);
      expect(
        fullWarnsAudit.trial.toolFindings.some((f) => f.ruleId === 'browser-usability-heading'),
      ).toBe(true);
      expect(
        fullWarnsAudit.trial.toolFindings.filter((f) => f.ruleId === 'mobile-320-overflow'),
      ).toHaveLength(55);

      // (e) src/main/index.ts 浏览器脚本核查：祖先 opacity: 0.02 累计不透明度与半透明对比度告警逻辑已就位
      const mainSrc = await fs.readFile(path.join(process.cwd(), 'src/main/index.ts'), 'utf8');
      expect(mainSrc).toContain('h1Info.cumulativeOpacity < 0.2');
      expect(mainSrc).toContain('fgParsed.rgba[3] * info.cumulativeOpacity');
      expect(mainSrc).toContain("ruleId: 'browser-translucent-or-complex-contrast'");
    }

    // ── §15.2 #4（M06）：缺少 snapshotCandidates 的历史非空快照直接标 expired_cache，禁止回退共享候选；保留合法空结果、收藏与自主添加资源 ──
    {
      const { globalDir } = await makeIsolatedStores('m06-planb');
      let mockStars = 500;
      let mockDesc = 'pricing-500';
      let mockItemsCount = 1;
      const gStore = new GlobalInspirationStore({
        dataDir: globalDir,
        fetchFn: (async () =>
          new Response(
            JSON.stringify({
              total_count: mockItemsCount,
              incomplete_results: false,
              items:
                mockItemsCount === 0
                  ? []
                  : [
                      {
                        id: 9912,
                        full_name: 'studio/legacy-no-freeze',
                        html_url: 'https://github.com/studio/legacy-no-freeze',
                        description: mockDesc,
                        stargazers_count: mockStars,
                        language: 'CSS',
                        default_branch: 'main',
                        pushed_at: '2026-12-22T00:00:00Z',
                        size: 72,
                        license: { spdx_id: 'MIT' },
                      },
                    ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )) as typeof fetch,
      });
      await gStore.updateSettings({ onlineDiscoveryMode: 'consented_online', topN: 10 });
      await gStore.discoverCategory({ category: 'service_pricing', forceRefresh: true });
      await gStore.executeGlobalMutation({
        action: 'toggle_bookmark',
        category: 'service_pricing',
        candidateId: 'gh-studio-legacy-no-freeze',
        bookmarked: true,
        userNote: '用户个人收藏笔记',
      });
      await gStore.executeGlobalMutation({
        action: 'import_material',
        category: 'service_pricing',
        rawText: '用户自主添加的设计手记：留白与字重克制平衡。',
        userNote: '自主添加资源',
      });

      // 另存一个合法空结果分类 editorial_notes
      mockItemsCount = 0;
      await gStore.discoverCategory({ category: 'editorial_notes', forceRefresh: true });

      // 剥离 service_pricing 历史非空快照的 snapshotCandidates 模拟旧格式记录
      const rawApp = new AppStore(globalDir);
      await rawApp.update(
        'global-inspiration-library-v3',
        {},
        (cur) => ({
          ...cur,
          querySnapshots: (cur.querySnapshots as Array<Record<string, unknown>>).map((s) => {
            if (s.category === 'service_pricing') {
              const copy = { ...s };
              delete copy.snapshotCandidates;
              return copy;
            }
            return s;
          }),
        }),
        'simulate-legacy-snapshot',
      );

      // 查询另一分类 gallery_portfolio（同仓库返回 30 星）
      mockItemsCount = 1;
      mockStars = 30;
      mockDesc = 'gallery-30';
      await gStore.discoverCategory({ category: 'gallery_portfolio', forceRefresh: true });

      // 重读历史 service_pricing：必须直接过期（expired_cache + 空榜），严禁回退使用 gallery_portfolio 的 30 星共享候选！
      const reloadedPricing = await gStore.getView('service_pricing');
      expect(reloadedPricing.latestQuerySnapshot?.completeness).toBe('expired_cache');
      expect(reloadedPricing.popularLeaderboard).toEqual([]);
      // 用户收藏与自主添加资源 100% 保留
      expect(
        reloadedPricing.myBookmarks.some((b) => b.id === 'gh-studio-legacy-no-freeze'),
      ).toBe(true);
      expect(
        reloadedPricing.library.candidates.some((c) => c.originKind === 'user_imported'),
      ).toBe(true);
      // 合法空结果分类 editorial_notes 保持正常 shortage 空快照，不被误判为损坏
      const reloadedEmpty = await gStore.getView('editorial_notes');
      expect(reloadedEmpty.latestQuerySnapshot?.completeness).toBe('shortage');
      expect(reloadedEmpty.popularLeaderboard).toEqual([]);
    }

    // ── §15.2 #5（R02）：根目录、详情目录和公开资源目录的超限文本统一按 4 MiB 拒绝，需求规格 2 MiB，合法大图 10 MiB 继续通过 ──
    {
      expect(resolveSitePurposeMaxBytes('docs/requirements/spec.v1.0.json')).toBe(2 * 1024 * 1024);
      expect(resolveSitePurposeMaxBytes('index.html')).toBe(4 * 1024 * 1024);
      expect(resolveSitePurposeMaxBytes('details/service-a.html')).toBe(4 * 1024 * 1024);
      expect(resolveSitePurposeMaxBytes('assets/published/page.html')).toBe(4 * 1024 * 1024);
      expect(resolveSitePurposeMaxBytes('assets/published/diagram.svg')).toBe(4 * 1024 * 1024);
      expect(resolveSitePurposeMaxBytes('assets/published/photo.png')).toBe(10 * 1024 * 1024);
      expect(resolveSitePurposeMaxBytes('assets/published/font.woff2')).toBe(10 * 1024 * 1024);

      const r02PubHtmlDir = await makeTmp('r02-pub-html');
      await fs.mkdir(path.join(r02PubHtmlDir, 'assets', 'published'), { recursive: true });
      await fs.mkdir(path.join(r02PubHtmlDir, 'details'), { recursive: true });
      const over4mHtml = `<!doctype html><html lang="zh-CN"><body>${'x'.repeat(4 * 1024 * 1024 + 16)}</body></html>`;
      await fs.writeFile(
        path.join(r02PubHtmlDir, 'index.html'),
        '<!doctype html><html lang="zh-CN"><body><h1>OK</h1></body></html>',
        'utf8',
      );
      await fs.writeFile(
        path.join(r02PubHtmlDir, 'assets', 'published', 'page.html'),
        over4mHtml,
        'utf8',
      );
      await fs.writeFile(path.join(r02PubHtmlDir, 'details', 'over.html'), over4mHtml, 'utf8');

      const srv = new DemoPreviewServer(r02PubHtmlDir);
      const info = await srv.start();
      try {
        const resPubHtml = await fetch(`${info.previewOrigin}/assets/published/page.html`);
        expect(resPubHtml.status).toBe(413);
        const resDetailHtml = await fetch(`${info.previewOrigin}/details/over.html`);
        expect(resDetailHtml.status).toBe(413);
      } finally {
        await srv.stop();
      }
      await expect(assembleProductionSiteBundle(r02PubHtmlDir)).rejects.toThrow(/超过用途体积上限（4MB）/);
    }

    // ── §15.2 #6 & #7（APP-47）：从未保存首席设置、明确选择 Codex、存在不可用 API 三种状态分别验证；UI 区分人工核对操作与客观识别准确率 ──
    {
      const aiDir = await makeTmp('app47-ai-settings');
      const aiStore = new AiSettingsStore(aiDir);

      // 1) 从未保存过首席设置（即使本机 codexAvailable === true 且无 API） -> 必须拒绝识图，禁止隐式调用默认 Codex！
      const unsavedSel = await aiStore.getExplicitChiefSelection();
      expect(unsavedSel.explicitlySaved).toBe(false);
      expect(() =>
        resolveAuthorizedVisionChannel({
          profiles: [],
          explicitChief: unsavedSel,
          codexAvailable: true,
        }),
      ).toThrow(/尚未明确选择.*禁止在未保存通道选择时隐式调用默认通道/);

      // 2) 存在已配置但不可用的 API（available: false，即使 codexAvailable === true） -> 明确报错连接不可用，禁止隐式回退 Codex！
      const brokenApiProfile: ProviderProfileView = {
        id: 'prof-broken',
        label: 'Gemini 视觉',
        presetId: 'gemini',
        presetName: 'Google Gemini',
        protocol: 'openai_compat',
        endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai',
        endpointOrigin: 'https://generativelanguage.googleapis.com',
        officialEndpoint: true,
        model: 'gemini-2.5-flash',
        requiresKey: true,
        configured: true,
        available: false,
        last4: '1234',
        verifiedAt: null,
        toolCallingSupported: false,
        executorReady: false,
        toolWarning: null,
        unavailableReason: '连接超时',
      };
      expect(() =>
        resolveAuthorizedVisionChannel({
          profiles: [brokenApiProfile],
          explicitChief: unsavedSel,
          codexAvailable: true,
        }),
      ).toThrow(/连接不可用.*禁止隐式回退默认 Codex/);

      // 3) 可用纯文本 API -> 继续保留 M08 纯文本不支持识图提示
      const textOnlyProfile: ProviderProfileView = {
        ...brokenApiProfile,
        id: 'prof-text',
        label: 'DeepSeek 文字',
        presetId: 'deepseek',
        presetName: 'DeepSeek',
        model: 'deepseek-chat',
        available: true,
      };
      expect(() =>
        resolveAuthorizedVisionChannel({
          profiles: [textOnlyProfile],
          explicitChief: unsavedSel,
          codexAvailable: true,
        }),
      ).toThrow(/仅支持文字生成，不支持图片多模态识别/);

      // 4) 用户主动在 AI 设置中保存 chief='codex' 且 Codex 可用 -> 允许返回 { kind: 'codex' }
      await aiStore.saveGlobalRoles({ chief: 'codex', reviewer: 'none' }, [
        {
          id: 'codex',
          label: 'Codex（本机）',
          kind: 'codex',
          canThink: true,
          canExecute: true,
          officialEndpoint: true,
        },
      ]);
      const savedCodexSel = await aiStore.getExplicitChiefSelection();
      expect(savedCodexSel.explicitlySaved).toBe(true);
      expect(savedCodexSel.chief).toBe('codex');
      expect(
        resolveAuthorizedVisionChannel({
          profiles: [],
          explicitChief: savedCodexSel,
          codexAvailable: true,
        }),
      ).toEqual({ kind: 'codex' });

      // 5) 产品界面文案核查：严格区分「原样采用 / 人工修改 / 人工补录 / 人工剔除」，不将人工核对动作冒充模型客观准确率
      const panelSrc = await fs.readFile(
        path.join(process.cwd(), 'src/renderer/novice/ContentManagerPanel.tsx'),
        'utf8',
      );
      expect(panelSrc).toContain('原样采用');
      expect(panelSrc).toContain('人工修改');
      expect(panelSrc).toContain('人工补录');
      expect(panelSrc).toContain('人工剔除');
      expect(panelSrc).not.toMatch(/原样准确|错项修正|漏项补录|误识剔除/);
    }

    // ── 第 6 轮独审 4 项边界收口回归（R6-01..R6-04）：>2000 条告警完整分页可追溯、无基线历史试排拒绝直接应用、site-content 缺失时试升级严格零初始化写入、浏览器第 65 节点/rgba 半透明/h1 子 span 透明阻断 ──
    {
      // R6-02：2001 条静态溢出告警 + 2 条信息项 = 2003 项全量分页持久化零丢失
      const { repoDir, recordStore, contentStore, globalStore, inspStore } =
        await makeIsolatedStores('r6-2001');
      await fs.writeFile(
        path.join(repoDir, 'index.html'),
        '<!doctype html><html lang="zh-CN"><body><h1>R6 Capacity Check</h1></body></html>',
        'utf8',
      );
      const css2001 = [
        ':root { --bg: #ffffff; --text: #111111; }',
        ...Array.from({ length: 2001 }, (_, i) => `.w-${i} { min-width: ${600 + (i % 400)}px; }`),
      ].join('\n');
      await fs.writeFile(path.join(repoDir, 'styles.css'), css2001, 'utf8');

      const r6Audit = await inspStore.runApprovedToolAudit();
      expect(r6Audit.trial.mobileCheckPassed).toBe(false);
      expect(r6Audit.trial.totalAuditWarnCount).toBe(2001);
      expect(r6Audit.trial.totalAuditFindingsCount).toBe(2003);
      expect(r6Audit.trial.toolFindings).toHaveLength(2000);
      expect(r6Audit.trial.overflowAuditPageIds).toHaveLength(1);

      const fullAudit = await inspStore.readFullTrialAuditFindings(r6Audit.trial.id);
      expect(fullAudit.unretainedCount).toBe(0);
      expect(fullAudit.totalPages).toBe(2);
      expect(fullAudit.findings).toHaveLength(2003);
      expect(fullAudit.findings.filter((f) => f.severity === 'warn')).toHaveLength(2001);
      expect(
        fullAudit.findings.some((f) => f.selector === '.w-2000' && f.line === 2002),
      ).toBe(true);
      const page1Only = await inspStore.readFullTrialAuditFindings(r6Audit.trial.id, { pageIndex: 1 });
      expect(page1Only.findings).toHaveLength(3);
      expect(page1Only.pageIndex).toBe(1);
      expect(page1Only.totalFindingsCount).toBe(2003);
      expect(page1Only.overflowPageCount).toBe(1);
      expect(page1Only.unretainedCount).toBe(0);
      expect(page1Only.findings.some((f) => f.selector === '.w-2000' && f.line === 2002)).toBe(true);

      // R7-02：经既有 inspirationMutateProject 通道执行严格只读分页查询（零写入 site-content 与 site-inspiration，不改版本号与灵感状态）
      const contentRevBeforePage = (await contentStore.getWorkspace()).revision;
      const inspRepoForR7 = recordStore.repo({
        name: 'site-inspiration',
        schemaVersion: 1,
        schema: (await import('../src/core/novice/inspiration-schema.js')).ProjectInspirationRecordSchema,
      });
      const inspBeforePage = (await inspRepoForR7.get('site-inspiration'))!;
      const ipcPage1 = await inspStore.executeProjectMutation({
        action: 'read_trial_audit_findings',
        trialId: r6Audit.trial.id,
        auditPageIndex: 1,
      });
      expect(ipcPage1.view).toBeUndefined();
      expect(ipcPage1.auditFindingsPage?.pageIndex).toBe(1);
      expect(ipcPage1.auditFindingsPage?.totalFindingsCount).toBe(2003);
      expect(ipcPage1.auditFindingsPage?.totalPages).toBe(2);
      expect(ipcPage1.auditFindingsPage?.overflowPageCount).toBe(1);
      expect(ipcPage1.auditFindingsPage?.unretainedCount).toBe(0);
      expect(ipcPage1.auditFindingsPage?.findings).toHaveLength(3);
      expect(
        ipcPage1.auditFindingsPage?.findings.some((f) => f.selector === '.w-2000' && f.line === 2002),
      ).toBe(true);
      expect((await contentStore.getWorkspace()).revision).toBe(contentRevBeforePage);
      const inspAfterPage = (await inspRepoForR7.get('site-inspiration'))!;
      expect(inspAfterPage.revision).toBe(inspBeforePage.revision);
      expect(inspAfterPage.value.updatedAt).toBe(inspBeforePage.value.updatedAt);

      // R7-02 反向探针：非法页码 / 错页（trialId 错位、pageIndex 错位、totalPages 不一致）/ 末页不完整 / 缺页，全量与单页均一致抛错，绝不返回空数组并声明零缺失！
      await expect(
        inspStore.readFullTrialAuditFindings(r6Audit.trial.id, { pageIndex: -1 }),
      ).rejects.toThrow(/超出范围/);
      await expect(
        inspStore.readFullTrialAuditFindings(r6Audit.trial.id, { pageIndex: 2 }),
      ).rejects.toThrow(/超出范围/);
      await expect(
        inspStore.readFullTrialAuditFindings(r6Audit.trial.id, { pageIndex: 1.5 }),
      ).rejects.toThrow(/超出范围/);
      await expect(
        inspStore.readFullTrialAuditFindings(r6Audit.trial.id, { pageIndex: Number.NaN }),
      ).rejects.toThrow(/超出范围/);

      const overflowRepoForR7 = recordStore.repo({
        name: 'site-inspiration-audit-overflow',
        schemaVersion: 1,
        schema: (await import('../src/core/novice/inspiration-schema.js')).ToolAuditOverflowPageSchema,
      });
      const overflowPageId = r6Audit.trial.overflowAuditPageIds![0]!;
      const origOverflowStored = (await overflowRepoForR7.get(overflowPageId))!;
      const origOverflowVal = structuredClone(origOverflowStored.value);
      let curOverflowRev = origOverflowStored.revision;

      // (a) 错页：trialId 归属错位
      const wrongTrialRes = await overflowRepoForR7.commit(
        overflowPageId,
        {
          runId: 'novice-site-inspiration',
          attemptId: RecordStore.newAttemptId(),
          expectedRevision: curOverflowRev,
          note: 'test_wrong_trial_id',
        },
        { ...origOverflowVal, trialId: 'trial-p3-other-0001' },
      );
      expect(wrongTrialRes.ok).toBe(true);
      if (wrongTrialRes.ok) curOverflowRev = wrongTrialRes.revision;
      await expect(inspStore.readFullTrialAuditFindings(r6Audit.trial.id)).rejects.toThrow(/归属错位/);
      await expect(
        inspStore.readFullTrialAuditFindings(r6Audit.trial.id, { pageIndex: 1 }),
      ).rejects.toThrow(/归属错位/);

      // (b) 错页：pageIndex 页码错位
      const wrongIdxRes = await overflowRepoForR7.commit(
        overflowPageId,
        {
          runId: 'novice-site-inspiration',
          attemptId: RecordStore.newAttemptId(),
          expectedRevision: curOverflowRev,
          note: 'test_wrong_page_index',
        },
        { ...origOverflowVal, pageIndex: 2 },
      );
      expect(wrongIdxRes.ok).toBe(true);
      if (wrongIdxRes.ok) curOverflowRev = wrongIdxRes.revision;
      await expect(inspStore.readFullTrialAuditFindings(r6Audit.trial.id)).rejects.toThrow(/页码错位/);
      await expect(
        inspStore.readFullTrialAuditFindings(r6Audit.trial.id, { pageIndex: 1 }),
      ).rejects.toThrow(/页码错位/);

      // (c) 错页：totalPages 总页数不一致
      const wrongTotalPagesRes = await overflowRepoForR7.commit(
        overflowPageId,
        {
          runId: 'novice-site-inspiration',
          attemptId: RecordStore.newAttemptId(),
          expectedRevision: curOverflowRev,
          note: 'test_wrong_total_pages',
        },
        { ...origOverflowVal, totalPages: 3 },
      );
      expect(wrongTotalPagesRes.ok).toBe(true);
      if (wrongTotalPagesRes.ok) curOverflowRev = wrongTotalPagesRes.revision;
      await expect(inspStore.readFullTrialAuditFindings(r6Audit.trial.id)).rejects.toThrow(/总页数不一致/);
      await expect(
        inspStore.readFullTrialAuditFindings(r6Audit.trial.id, { pageIndex: 1 }),
      ).rejects.toThrow(/总页数不一致/);

      // (d) 末页不完整：3 条被截断为 2 条
      const incompleteLastRes = await overflowRepoForR7.commit(
        overflowPageId,
        {
          runId: 'novice-site-inspiration',
          attemptId: RecordStore.newAttemptId(),
          expectedRevision: curOverflowRev,
          note: 'test_incomplete_last_page',
        },
        { ...origOverflowVal, findings: origOverflowVal.findings.slice(0, 2) },
      );
      expect(incompleteLastRes.ok).toBe(true);
      if (incompleteLastRes.ok) curOverflowRev = incompleteLastRes.revision;
      await expect(inspStore.readFullTrialAuditFindings(r6Audit.trial.id)).rejects.toThrow(
        /记录不完整（pageIndex=1，期望 3 条，实际 2 条）/,
      );
      await expect(
        inspStore.readFullTrialAuditFindings(r6Audit.trial.id, { pageIndex: 1 }),
      ).rejects.toThrow(/记录不完整（pageIndex=1，期望 3 条，实际 2 条）/);

      // (e) 缺页：物理移除溢出页后，全量、第 0 页、第 1 页与只读 IPC 均明确报缺失异常，严禁返回 [] 且 unretainedCount=0
      const overflowDir = path.join(repoDir, '.studio', 'records', 'site-inspiration-audit-overflow');
      for (const fname of await fs.readdir(overflowDir)) {
        if (fname.includes(overflowPageId)) {
          await fs.rm(path.join(overflowDir, fname), { force: true });
        }
      }
      await expect(inspStore.readFullTrialAuditFindings(r6Audit.trial.id)).rejects.toThrow(/审查溢出页缺失/);
      await expect(
        inspStore.readFullTrialAuditFindings(r6Audit.trial.id, { pageIndex: 0 }),
      ).rejects.toThrow(/审查溢出页缺失/);
      await expect(
        inspStore.readFullTrialAuditFindings(r6Audit.trial.id, { pageIndex: 1 }),
      ).rejects.toThrow(/审查溢出页缺失/);
      await expect(
        inspStore.executeProjectMutation({
          action: 'read_trial_audit_findings',
          trialId: r6Audit.trial.id,
          auditPageIndex: 1,
        }),
      ).rejects.toThrow(/审查溢出页缺失/);

      // R8-02：多溢出页（4001 条静态溢出告警 + 2 条信息项 = 4003 条，共 2 个溢出页）统一完整性校验
      const css4001 = [
        ':root { --bg: #ffffff; --text: #111111; }',
        ...Array.from({ length: 4001 }, (_, i) => `.w-${i} { min-width: ${600 + (i % 400)}px; }`),
      ].join('\n');
      await fs.writeFile(path.join(repoDir, 'styles.css'), css4001, 'utf8');
      const r8MultiAudit = await inspStore.runApprovedToolAudit();
      expect(r8MultiAudit.trial.totalAuditWarnCount).toBe(4001);
      expect(r8MultiAudit.trial.totalAuditFindingsCount).toBe(4003);
      expect(r8MultiAudit.trial.overflowAuditPageIds).toHaveLength(2);

      const multiFull = await inspStore.readFullTrialAuditFindings(r8MultiAudit.trial.id);
      const multiP0 = await inspStore.readFullTrialAuditFindings(r8MultiAudit.trial.id, { pageIndex: 0 });
      const multiP1 = await inspStore.readFullTrialAuditFindings(r8MultiAudit.trial.id, { pageIndex: 1 });
      const multiP2 = await inspStore.readFullTrialAuditFindings(r8MultiAudit.trial.id, { pageIndex: 2 });
      const multiIpcP2 = await inspStore.executeProjectMutation({
        action: 'read_trial_audit_findings',
        trialId: r8MultiAudit.trial.id,
        auditPageIndex: 2,
      });
      expect(multiFull.findings).toHaveLength(4003);
      expect(multiFull.unretainedCount).toBe(0);
      expect(multiP0.findings).toHaveLength(2000);
      expect(multiP1.findings).toHaveLength(2000);
      expect(multiP2.findings).toHaveLength(3);
      expect(multiP2.findings[0]?.selector).toBe('.w-4000');
      expect(multiIpcP2.auditFindingsPage?.findings).toEqual(multiP2.findings);
      expect([...multiP0.findings, ...multiP1.findings, ...multiP2.findings]).toEqual(multiFull.findings);

      // 篡改第 2 个溢出页首条 .w-4000 的 severity: 'warn' -> 'info'（保持总条数与页头元数据均合法），全量、单页（page 0/1/2）与只读 IPC 必须全部一致抛错！
      const multiPage2Id = r8MultiAudit.trial.overflowAuditPageIds![1]!;
      const multiP2Stored = (await overflowRepoForR7.get(multiPage2Id))!;
      const tamperedP2 = structuredClone(multiP2Stored.value);
      tamperedP2.findings[0] = { ...tamperedP2.findings[0]!, severity: 'info' };
      const tamperCommit = await overflowRepoForR7.commit(
        multiPage2Id,
        {
          runId: 'novice-site-inspiration',
          attemptId: RecordStore.newAttemptId(),
          expectedRevision: multiP2Stored.revision,
          note: 'r8_02_tamper_multi_overflow_warn_to_info',
        },
        tamperedP2,
      );
      expect(tamperCommit.ok).toBe(true);
      await expect(inspStore.readFullTrialAuditFindings(r8MultiAudit.trial.id)).rejects.toThrow(
        /告警数与主记录不一致/,
      );
      await expect(
        inspStore.readFullTrialAuditFindings(r8MultiAudit.trial.id, { pageIndex: 2 }),
      ).rejects.toThrow(/告警数与主记录不一致/);
      await expect(
        inspStore.readFullTrialAuditFindings(r8MultiAudit.trial.id, { pageIndex: 0 }),
      ).rejects.toThrow(/告警数与主记录不一致/);
      await expect(
        inspStore.executeProjectMutation({
          action: 'read_trial_audit_findings',
          trialId: r8MultiAudit.trial.id,
          auditPageIndex: 2,
        }),
      ).rejects.toThrow(/告警数与主记录不一致/);

      // R6-03：缺少 baseSiteRevision 的历史试排记录在文案变更后禁止直接应用，提示重新生成试排预览
      const { trial: histTrial } = await inspStore.runPrincipleDigest({
        principleText: '采用舒展留白提升阅读呼吸感',
      });
      const inspRepo = recordStore.repo({
        name: 'site-inspiration',
        schemaVersion: 1,
        schema: (await import('../src/core/novice/inspiration-schema.js')).ProjectInspirationRecordSchema,
      });
      const curInspStored = (await inspRepo.get('site-inspiration'))!;
      await inspRepo.commit(
        'site-inspiration',
        {
          runId: 'novice-site-inspiration',
          attemptId: RecordStore.newAttemptId(),
          expectedRevision: curInspStored.revision,
          note: 'simulate_legacy_trial_without_base_revision',
        },
        {
          ...curInspStored.value,
          trials: curInspStored.value.trials.map((t) => {
            if (t.id !== histTrial.id) return t;
            const copy = { ...t };
            delete copy.baseSiteRevision;
            return copy;
          }),
        },
      );
      await contentStore.saveBriefQuestions({ siteTitle: '文案变更后的新标题' });
      await expect(inspStore.applyTrialToSite(histTrial.id)).rejects.toThrow(
        /缺少生成时的页面版本基线证明.*重新生成试排预览/,
      );

      // R6-04：固定资源存在但 site-content 记录尚未创建时，trialUpgradePinnedResource 在所有分支均对 site-content 严格零写入（零隐式初始化）
      const r6ZeroDir = await makeTmp('r6-zero-init');
      await G.initRepo(r6ZeroDir);
      const r6ZeroRecordStore = await RecordStore.open(path.join(r6ZeroDir, '.studio'));
      const r6ZeroContent = new SiteContentStore({
        projectId: 'proj-r6-zero',
        projectRoot: r6ZeroDir,
        getRecordStore: async () => r6ZeroRecordStore,
      });
      const r6ZeroInsp = new ProjectInspirationStore({
        projectId: 'proj-r6-zero',
        projectRoot: r6ZeroDir,
        getRecordStore: async () => r6ZeroRecordStore,
        globalStore,
        siteContentStore: r6ZeroContent,
      });
      const baseCand = (await globalStore.readLibrary()).candidates[0]!;
      await globalStore.seedCandidatesForVerification([
        {
          ...baseCand,
          id: 'r6-pin-only',
          stableRepoId: 'github:studio/r6-pin-only',
          verifiedVersion: '1.0.0',
          originKind: 'test_fixture',
        },
      ]);
      // 直接在 site-inspiration 写入已固定资源，保持 site-content 完全不存在（null）
      const zeroInspRepo = r6ZeroRecordStore.repo({
        name: 'site-inspiration',
        schemaVersion: 1,
        schema: (await import('../src/core/novice/inspiration-schema.js')).ProjectInspirationRecordSchema,
      });
      await zeroInspRepo.commit(
        'site-inspiration',
        {
          runId: 'novice-site-inspiration',
          attemptId: RecordStore.newAttemptId(),
          expectedRevision: 0,
          note: 'seed_pinned_without_site_content',
        },
        {
          schemaVersion: 1,
          fieldLocks: { lockTitle: true, lockBody: true, lockPhotos: true, lockPalette: false },
          projectPreferences: [],
          trials: [],
          pinnedResources: [
            {
              candidateId: 'r6-pin-only',
              pinnedVersion: '1.0.0',
              pinnedCodeLicense: 'MIT',
              pinnedStyleSnapshot: {
                spacingScale: 'balanced',
                headingHierarchy: 'editorial',
                cardImageRatio: '16:10',
                motionIntensity: 'subtle',
                customPalette: null,
                appliedInspirationIds: ['r6-pin-only'],
              },
              lastUpgradeAttemptVersion: null,
              lastUpgradeStatus: 'none',
              lastUpgradeFailureReason: null,
              pinnedAt: '2027-01-02T00:00:00.000Z',
            },
          ],
          serendipityFragments: [],
          updatedAt: '2027-01-02T00:00:00.000Z',
        },
      );
      expect(await r6ZeroContent.peekRecord()).toBeNull();
      await globalStore.recordVerifiedCandidateUpdate({
        candidateId: 'r6-pin-only',
        availableUpdateVersion: '2.0.0',
      });
      const zeroUnvRes = await r6ZeroInsp.trialUpgradePinnedResource({ candidateId: 'r6-pin-only' });
      expect(zeroUnvRes.checkStatus).toBe('unverified_version');
      // 核心断言：site-content 记录仍严格为 null（零隐式初始化写入！）
      expect(await r6ZeroContent.peekRecord()).toBeNull();

      await globalStore.recordVerifiedCandidateUpdate({
        candidateId: 'r6-pin-only',
        availableUpdateVersion: '2.1.0',
        pendingUpdateCodeLicense: 'MIT',
        pendingUpdateStylePatch: { spacingScale: 'airy' },
      });
      const zeroPreviewRes = await r6ZeroInsp.trialUpgradePinnedResource({ candidateId: 'r6-pin-only' });
      expect(zeroPreviewRes.checkStatus).toBe('update_detected_pending');
      expect(await r6ZeroContent.peekRecord()).toBeNull();
      // 用户主动点击确认应用该升级预览时才正式创建并写入 site-content（expectedRevision: 0 -> 1）
      const zeroApplied = await r6ZeroInsp.applyTrialToSite(zeroPreviewRes.trial!.id);
      expect(zeroApplied.contentWorkspace.revision).toBe(1);
      expect(zeroApplied.contentWorkspace.record.styleOverrides.spacingScale).toBe('airy');

      // R6-01 / R7-01：直接提取并执行 src/main/index.ts 生产浏览器探针脚本，覆盖全部 7 组原反例 + 新增透明正文 / oklch 前后景 / 普通 disabled 容器 / fieldset disabled 正文 / 祖先透明度 / 百分比 alpha / 2001 节点容量反例
      const mainSrcAfterR7 = await fs.readFile(path.join(process.cwd(), 'src/main/index.ts'), 'utf8');
      expect(mainSrcAfterR7).not.toContain('.slice(0, 64)');
      expect(mainSrcAfterR7).toContain("ruleId: 'browser-partial-coverage'");
      expect(mainSrcAfterR7).toContain("ruleId: 'browser-unparsed-color'");
      expect(mainSrcAfterR7).toContain('isInsideRealDisabledControl');
      expect(mainSrcAfterR7).toContain('allViewportsPositivelyPassed');

      const scriptMatch = mainSrcAfterR7.match(
        /win\.webContents\.executeJavaScript\(`([\s\S]*?)`\)\)\s+as\s+BrowserViewportProbeResult/,
      );
      expect(scriptMatch).not.toBeNull();
      const rawProbeScript = scriptMatch![1]!.replace(/\\\\/g, '\\');

      interface MockNode {
        nodeType: number;
        tagName: string;
        id?: string;
        className?: string;
        textContent?: string;
        childNodes?: Array<{ nodeType: number; nodeValue?: string }>;
        parentElement: MockNode | null;
        children: MockNode[];
        attrs: Record<string, string>;
        style: Record<string, string>;
        rect: { width: number; height: number; left: number; right: number; top: number; bottom: number };
        disabled?: boolean;
        hasAttribute(name: string): boolean;
        getAttribute(name: string): string | null;
        matches(sel: string): boolean;
        getBoundingClientRect(): { width: number; height: number; left: number; right: number; top: number; bottom: number };
        querySelectorAll(sel: string): MockNode[];
      }

      const mkNode = (
        tag: string,
        opts: {
          text?: string;
          parent?: MockNode | null;
          style?: Record<string, string>;
          attrs?: Record<string, string>;
          rect?: Partial<MockNode['rect']>;
          disabled?: boolean;
          id?: string;
          className?: string;
        } = {},
      ): MockNode => {
        const node: MockNode = {
          nodeType: 1,
          tagName: tag.toUpperCase(),
          id: opts.id,
          className: opts.className,
          textContent: opts.text ?? '',
          childNodes: opts.text ? [{ nodeType: 3, nodeValue: opts.text }] : [],
          parentElement: opts.parent ?? null,
          children: [],
          attrs: opts.attrs ?? {},
          style: {
            display: 'block',
            visibility: 'visible',
            opacity: '1',
            color: 'rgb(17, 17, 17)',
            backgroundColor: 'rgba(0, 0, 0, 0)',
            backgroundImage: 'none',
            mixBlendMode: 'normal',
            filter: 'none',
            fontSize: tag.toLowerCase() === 'h1' ? '28px' : '16px',
            fontWeight: tag.toLowerCase() === 'h1' ? '700' : '400',
            ...(opts.style ?? {}),
          },
          rect: {
            width: 200,
            height: 24,
            left: 16,
            right: 216,
            top: 20,
            bottom: 44,
            ...(opts.rect ?? {}),
          },
          disabled: opts.disabled,
          hasAttribute(name: string) {
            return Object.prototype.hasOwnProperty.call(this.attrs, name);
          },
          getAttribute(name: string) {
            return this.hasAttribute(name) ? this.attrs[name]! : null;
          },
          matches(sel: string) {
            if (sel === ':disabled') {
              const nativeTags = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'OPTION', 'OPTGROUP']);
              return nativeTags.has(this.tagName) && (Boolean(this.disabled) || this.hasAttribute('disabled'));
            }
            return false;
          },
          getBoundingClientRect() {
            return this.rect;
          },
          querySelectorAll(sel: string) {
            const out: MockNode[] = [];
            const walk = (n: MockNode) => {
              for (const ch of n.children) {
                if (sel === '*' || ch.tagName.toLowerCase() === sel.toLowerCase()) out.push(ch);
                walk(ch);
              }
            };
            walk(this);
            return out;
          },
        };
        if (opts.parent) opts.parent.children.push(node);
        return node;
      };

      const runExtractedProbe = async (buildTree: (body: MockNode) => void) => {
        const htmlEl = mkNode('html', { style: { backgroundColor: 'rgb(255, 255, 255)' } });
        const body = mkNode('body', { parent: htmlEl, style: { backgroundColor: 'rgb(255, 255, 255)' } });
        buildTree(body);
        const allNodes = body.querySelectorAll('*');
        const h1s = allNodes.filter((n) => n.tagName === 'H1');
        const mockWindow = {
          innerWidth: 390,
          getComputedStyle: (el: MockNode) => el.style,
        };
        const mockDocument = {
          documentElement: { clientWidth: 390, scrollWidth: 390 },
          body: Object.assign(body, { scrollWidth: 390 }),
          querySelector: (sel: string) => (sel === 'h1' ? h1s[0] ?? null : null),
          querySelectorAll: (sel: string) => (sel === 'h1' ? h1s : [body, ...allNodes]),
        };
        const fn = new Function('window', 'document', `return (${rawProbeScript});`);
        return (await fn(mockWindow, mockDocument)) as {
          headingMissingOrClipped: boolean;
          excludedTextCarrierCount: number;
          totalTextCandidateCount: number;
          uninspectedCandidateCount: number;
          contrastSamples: Array<{
            selector: string;
            classification: string;
            issueKind?: string;
            rawColor?: string;
            hasTranslucentFg: boolean;
            hasTranslucentBg: boolean;
            hasComplexBg: boolean;
          }>;
        };
      };

      // (1) 透明业务正文：必须归类 readability_issue（transparent_business_text），严禁静默跳过
      const probeTransparent = await runExtractedProbe((body) => {
        mkNode('h1', { parent: body, text: '门店服务与价格' });
        mkNode('p', { parent: body, text: '透明正文', style: { color: 'rgba(0, 0, 0, 0)' } });
      });
      expect(probeTransparent.contrastSamples).toHaveLength(2);
      expect(
        probeTransparent.contrastSamples.some(
          (s) => s.classification === 'readability_issue' && s.issueKind === 'transparent_business_text',
        ),
      ).toBe(true);

      // (2) 无法解析的前景色 oklch(1 0 0)：必须归类 needs_manual_review（unparsed_fg_color），严禁默认为透明或跳过
      const probeOklchFg = await runExtractedProbe((body) => {
        mkNode('h1', { parent: body, text: '门店服务与价格' });
        mkNode('p', { parent: body, text: '现代色正文', style: { color: 'oklch(1 0 0)' } });
      });
      expect(
        probeOklchFg.contrastSamples.some(
          (s) =>
            s.classification === 'needs_manual_review' &&
            s.issueKind === 'unparsed_fg_color' &&
            s.rawColor === 'oklch(1 0 0)',
        ),
      ).toBe(true);

      // (3) 无法解析的背景色 oklch(0.15 0 0)：必须归类 needs_manual_review（unparsed_bg_color），严禁回退白底
      const probeOklchBg = await runExtractedProbe((body) => {
        mkNode('h1', { parent: body, text: '门店服务与价格' });
        const box = mkNode('div', { parent: body, style: { backgroundColor: 'oklch(0.15 0 0)' } });
        mkNode('p', { parent: box, text: '深底深字正文', style: { color: 'rgb(17, 17, 17)' } });
      });
      expect(
        probeOklchBg.contrastSamples.some(
          (s) =>
            s.classification === 'needs_manual_review' &&
            s.issueKind === 'unparsed_bg_color' &&
            s.rawColor === 'oklch(0.15 0 0)',
        ),
      ).toBe(true);

      // (4) 普通容器 <div disabled> / <section aria-disabled="true"> / <fieldset disabled><p> 均不得豁免正文；仅合法 <button disabled> 归入合法排除
      const probeDisabledDiv = await runExtractedProbe((body) => {
        mkNode('h1', { parent: body, text: '门店服务与价格' });
        const div = mkNode('div', { parent: body, attrs: { disabled: '' } });
        mkNode('p', { parent: div, text: '普通禁用容器正文', style: { color: 'rgb(255, 255, 255)' } });
        const sec = mkNode('section', { parent: body, attrs: { 'aria-disabled': 'true' } });
        mkNode('p', { parent: sec, text: '非交互区正文', style: { color: 'rgb(255, 255, 255)' } });
        const fsEl = mkNode('fieldset', { parent: body, attrs: { disabled: '' }, disabled: true });
        mkNode('p', { parent: fsEl, text: 'fieldset普通正文', style: { color: 'rgb(255, 255, 255)' } });
        const btn = mkNode('button', {
          parent: body,
          attrs: { disabled: '' },
          disabled: true,
          style: { opacity: '0.55' },
        });
        mkNode('span', { parent: btn, text: '禁用按钮文字' });
        mkNode('script', { parent: body, text: 'window.__ignoredScript = 1;' });
      });
      // h1 + 3 个不可豁免的 p = 4 个待检载体；禁用 button 内 span 与 script 合法排除 = 2
      expect(probeDisabledDiv.totalTextCandidateCount).toBe(4);
      expect(probeDisabledDiv.excludedTextCarrierCount).toBe(2);

      // (5) 百分比 alpha rgb(0 0 0 / 50%) 与祖先 opacity: 0 / 0.5
      const probeOpacity = await runExtractedProbe((body) => {
        mkNode('h1', { parent: body, text: '门店服务与价格' });
        mkNode('p', { parent: body, text: '百分比半透', style: { color: 'rgb(0 0 0 / 50%)' } });
        const zeroAnc = mkNode('div', { parent: body, style: { opacity: '0' } });
        mkNode('p', { parent: zeroAnc, text: '零透明祖先正文' });
        const halfAnc = mkNode('div', { parent: body, style: { opacity: '0.5' } });
        mkNode('p', { parent: halfAnc, text: '半透明祖先正文' });
      });
      expect(
        probeOpacity.contrastSamples.filter((s) => s.hasTranslucentFg).length,
      ).toBeGreaterThanOrEqual(3);
      expect(
        probeOpacity.contrastSamples.some(
          (s) => s.classification === 'readability_issue' && s.issueKind === 'transparent_business_text',
        ),
      ).toBe(true);

      // (6) 2001 个待检文本载体：超限记录 uninspectedCandidateCount = 1
      const probe2001 = await runExtractedProbe((body) => {
        mkNode('h1', { parent: body, text: '门店服务与价格' });
        for (let i = 0; i < 2000; i++) {
          mkNode('p', { parent: body, text: `正文 ${i}` });
        }
      });
      expect(probe2001.totalTextCandidateCount).toBe(2001);
      expect(probe2001.uninspectedCandidateCount).toBe(1);

      // (7) R8-01：visibility:hidden 祖先下显式恢复 visibility:visible 的正文不得被错误排除；且祖先未绘制背景不得掩盖白底白字；祖先 display:none 与继承 visibility:hidden 仍合法排除
      const probeVisVisibleWhite = await runExtractedProbe((body) => {
        mkNode('h1', { parent: body, text: '门店服务与价格' });
        const hiddenWrap = mkNode('div', {
          parent: body,
          style: { visibility: 'hidden', backgroundColor: 'rgb(0, 0, 0)' },
        });
        mkNode('p', {
          parent: hiddenWrap,
          text: '营业时间及退款说明',
          style: { visibility: 'visible', color: 'rgb(255, 255, 255)' },
        });
      });
      expect(probeVisVisibleWhite.totalTextCandidateCount).toBe(2);
      const visWhiteSample = probeVisVisibleWhite.contrastSamples.find((s) => s.selector === 'p') as
        | { fgHex: string | null; bgHex: string | null; classification: string }
        | undefined;
      expect(visWhiteSample?.classification).toBe('evaluable');
      expect(visWhiteSample?.fgHex).toBe('#FFFFFF');
      // 祖先 visibility:hidden 的黑色背景未绘制，实际底色仍为 #FFFFFF（白底白字 1:1 必然触发对比度告警）
      expect(visWhiteSample?.bgHex).toBe('#FFFFFF');

      const probeVisInheritedAndDisplayNone = await runExtractedProbe((body) => {
        mkNode('h1', { parent: body, text: '门店服务与价格' });
        const hiddenWrap = mkNode('div', { parent: body, style: { visibility: 'hidden' } });
        mkNode('p', {
          parent: hiddenWrap,
          text: '继承隐藏正文',
          style: { visibility: 'hidden', color: 'rgb(255, 255, 255)' },
        });
        const displayNoneWrap = mkNode('div', { parent: body, style: { display: 'none' } });
        mkNode('p', {
          parent: displayNoneWrap,
          text: 'display none 不可恢复',
          style: { visibility: 'visible', color: 'rgb(255, 255, 255)' },
        });
      });
      expect(probeVisInheritedAndDisplayNone.totalTextCandidateCount).toBe(1);
      expect(probeVisInheritedAndDisplayNone.excludedTextCarrierCount).toBe(2);
    }
  });
});
