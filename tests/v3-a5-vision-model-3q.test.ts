import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { TaskPrefs } from '../src/core/app/prefs.js';
import { TaskController } from '../src/core/app/task-controller.js';
import { FakeExecutor } from '../src/core/executor/adapters/fake.js';
import { callProviderModel } from '../src/core/executor/api/client.js';
import * as G from '../src/core/git/git.js';
import { SiteContentStore } from '../src/core/novice/content-store.js';
import {
  GlobalInspirationStore,
  ProjectInspirationStore,
} from '../src/core/novice/inspiration-store.js';
import { RecordStore } from '../src/core/persistence/index.js';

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
});
