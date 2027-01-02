import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { TaskPrefs } from '../src/core/app/prefs.js';
import { TaskController } from '../src/core/app/task-controller.js';
import { FakeExecutor } from '../src/core/executor/adapters/fake.js';
import * as G from '../src/core/git/git.js';
import { stopAllDemoPreviewServers } from '../src/core/novice/demo-preview-server.js';
import { SiteActionTargetBlockedError } from '../src/core/novice/site-renderer.js';
import { RecordStore } from '../src/core/persistence/index.js';
import { testSandboxRunner } from './helpers.js';

const tmpDirs: string[] = [];
async function makeTmp(prefix: string): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `aiss-v3-a3-${prefix}-`)));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await stopAllDemoPreviewServers().catch(() => undefined);
  await RecordStore.closeAll().catch(() => undefined);
  for (const d of tmpDirs.splice(0)) {
    await fs.rm(d, { recursive: true, force: true }).catch(() => undefined);
  }
});

function makePng(width: number, height: number, rgb: [number, number, number]): Buffer {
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
    chunk('tEXt', Buffer.from('Comment\0ORIGIN_EXIF_MARKER_9922', 'utf8')),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function httpGet(port: number, reqPath: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: reqPath }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c as Buffer));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }),
      );
    });
    req.on('error', reject);
    req.end();
  });
}

async function setupFrozenV3Controller() {
  const repoDir = await makeTmp('repo');
  const dataDir = await makeTmp('data');
  const extDir = await makeTmp('ext');
  await G.initRepo(repoDir);

  const img1 = path.join(extDir, 'kite-frame.png');
  const img2 = path.join(extDir, 'kite-wing.png');
  await fs.writeFile(img1, makePng(120, 80, [48, 112, 88]));
  await fs.writeFile(img2, makePng(160, 100, [160, 96, 52]));

  let pickedImages: string[] = [img1];
  const ctl = new TaskController({
    repo: repoDir,
    makeExecutor: () => {
      const ex = new FakeExecutor([{ do: 'exit', code: 0 }]);
      (ex as unknown as { sandboxRunner: unknown }).sandboxRunner = testSandboxRunner();
      return ex;
    },
    fallbackSandboxRunner: testSandboxRunner(),
    pickDirectory: async () => null,
    pickImageFiles: async () => pickedImages,
    prefs: new TaskPrefs(dataDir),
  });

  await ctl.siteMutateContent({
    action: 'save_brief',
    siteTitle: '风筝修理间',
    whatWeDo: '传统竹骨与现代碳杆风筝修整',
    whoReads: '放飞爱好者与周末家庭访客',
    desiredVisitorAction: '先查看修理明细和部位示例，再复制工坊到访说明',
    arrivalCopyNote: '柳林河岸工坊 3 号木门（周六 13:00-17:30）',
    showPublicContactSection: false,
  });
  await ctl.saveRequirementDraft({
    step2: { contactFormEnabled: false },
    step3: { pages: ['首页', '详情页'], mustHaveFeatures: ['修理价目', '部位标记'], outOfScope: ['在线支付'] },
    step4: { visualStyle: '清爽手作', templateId: 'astrowind-creative-studio', copyAssetsStatus: 'ready', imageAssetsStatus: 'ready' },
    step6: {
      assumptions: [
        { id: 'A1', statement: '纯展示无支付', confirmed: true },
        { id: 'A2', statement: '静态导出保底', confirmed: true },
      ],
    },
  });
  await ctl.freezeRequirementSpec();

  const imp = await ctl.siteMutateContent({ action: 'pick_and_import_images', publicApproved: true });
  const asset1 = imp.workspace.record.assets[0]!;

  await ctl.siteMutateContent({
    action: 'upsert_item',
    itemId: 'repair-01',
    group: '骨架维修',
    title: '中脊竹骨修整',
    summary: '更换折断主骨并重新校平迎风角',
    body: '包含主骨火烤矫直、丝线缠绕加固与户外风场平衡复测。',
    priceKind: 'amount',
    amountMinor: 4800,
    assetIds: [asset1.id],
    hasDetailPage: true,
    copySnippet: '柳林河岸 3 号门',
    mapSearchQuery: '柳林河岸风筝工坊',
  });
  await ctl.siteMutateContent({
    action: 'upsert_item',
    itemId: 'repair-02',
    group: '伞布修补',
    title: '尾翼防风布拼补',
    summary: '轻量化无痕缝补，不增重',
    body: '针对撕裂长度 15cm 以内的伞布采用同克重补片修复。',
    priceKind: 'amount',
    amountMinor: 3600,
    hasDetailPage: false,
  });

  return {
    ctl,
    repoDir,
    asset1,
    img2,
    setPickedImages: (paths: string[]) => {
      pickedImages = paths;
    },
  };
}

describe('AISS-APP-V3 A3：双版式同源切换、类型化按钮、比例图片热点、独立详情页与三方冲突保护', () => {
  it('APP-28 / APP-31 / APP-32 / APP-33：同一内容切换「先看行动 / 先看内容」呈现真实结构差异且零丢失，详情页独立可访问，四档响应式与沙箱机器验收全绿', async () => {
    const { ctl, repoDir } = await setupFrozenV3Controller();

    // 1. 先以 action_first 生成 Demo 3
    await ctl.siteMutateContent({
      action: 'set_layout_and_actions',
      layoutVariant: 'action_first',
      primaryAction: {
        id: 'cta-main',
        label: '直达骨架修整详情',
        targetKind: 'detail_page',
        targetItemId: 'repair-01',
      },
    });
    await ctl.demoBootstrap({ stage: 'demo_3_candidate' });
    const actionHtml = await fs.readFile(path.join(repoDir, 'index.html'), 'utf8');
    expect(actionHtml).toContain('data-v3-layout="action_first"');
    expect(actionHtml).toContain('data-v3-actions-placement="hero_top"');
    // action_first 中价目区块排在详细列表之前
    expect(actionHtml.indexOf('id="section-pricing"')).toBeGreaterThan(0);
    expect(actionHtml.indexOf('id="section-pricing"')).toBeLessThan(
      actionHtml.indexOf('id="section-content-list"'),
    );
    // 未启用联系区时绝不渲染冗余营销联系区或表单
    expect(actionHtml).not.toContain('id="contact-section"');

    // 2. 切换为 content_first：首屏直接进入内容一览，主行动按钮移至内容之后，且两条维修内容零丢失
    await ctl.siteMutateContent({
      action: 'set_layout_and_actions',
      layoutVariant: 'content_first',
    });
    await ctl.demoBootstrap({ stage: 'demo_3_candidate' });
    const contentHtml = await fs.readFile(path.join(repoDir, 'index.html'), 'utf8');
    expect(contentHtml).toContain('data-v3-layout="content_first"');
    expect(contentHtml).toContain('data-v3-actions-placement="after_content"');
    expect(contentHtml.indexOf('id="section-content-list"')).toBeLessThan(
      contentHtml.indexOf('id="section-pricing"'),
    );
    expect(contentHtml).toContain('中脊竹骨修整');
    expect(contentHtml).toContain('尾翼防风布拼补');

    // 3. APP-33：校验响应式与无障碍样式规则（420px 小屏换行、:focus-visible、tabular-nums 价格对齐、prefers-reduced-motion）
    const stylesCss = await fs.readFile(path.join(repoDir, 'styles.css'), 'utf8');
    expect(stylesCss).toContain('@media (max-width: 420px)');
    expect(stylesCss).toContain(':focus-visible');
    expect(stylesCss).toContain('tabular-nums');
    expect(stylesCss).toContain('@media (prefers-reduced-motion: reduce)');

    // 4. APP-31：启动本地回环预览服务器，直接 GET 独立详情页 `/details/repair-01.html` 与脱敏图片资源
    const preview = await ctl.demoStartPreview();
    expect(preview.active).toBe(true);
    const detailRes = await httpGet(preview.port!, '/details/repair-01.html');
    expect(detailRes.status).toBe(200);
    expect(detailRes.body).toContain('包含主骨火烤矫直、丝线缠绕加固');
    expect(detailRes.body).toContain('href="../index.html"');
    expect(detailRes.body).toContain('48 元');

    const imgMatch = detailRes.body.match(/src="\.\.\/(assets\/published\/[^"]+)"/);
    expect(imgMatch?.[1]).toBeTruthy();
    const imgRes = await httpGet(preview.port!, `/${imgMatch![1]!}`);
    expect(imgRes.status).toBe(200);
    // 验证已发布的图片剥离了原件中的相机隐私 tEXt 元数据
    expect(imgRes.body).not.toContain('ORIGIN_EXIF_MARKER_9922');

    // 5. APP-32：执行受限沙箱机器轨道验收（验证 build-site.mjs + test-site.mjs + 多页无障碍与密钥扫描 100% 通过）
    const accState = await ctl.demoRunAcceptance({ mode: 'machine_only' });
    expect(accState.acceptance.machineTrack.status).toBe('passed');
  });

  it('APP-29：改按钮文字绝不改变动作落点；目标详情条目转为私有草稿或被删时显式阻断，绝不静默跳回 #contact-section', async () => {
    const { ctl, repoDir } = await setupFrozenV3Controller();

    await ctl.siteMutateContent({
      action: 'set_layout_and_actions',
      primaryAction: {
        id: 'cta-detail',
        label: '查看竹骨修整',
        targetKind: 'detail_page',
        targetItemId: 'repair-01',
      },
    });
    await ctl.demoBootstrap({ stage: 'demo_2_interactive' });
    const html1 = await fs.readFile(path.join(repoDir, 'index.html'), 'utf8');
    expect(html1).toContain('href="./details/repair-01.html"');
    expect(html1).toContain('>查看竹骨修整</a>');

    // 仅修改按钮显示文字，目标依然精确指向 ./details/repair-01.html，绝不变成 #contact-section
    await ctl.siteMutateContent({
      action: 'set_layout_and_actions',
      primaryAction: {
        id: 'cta-detail',
        label: '立看主骨修复工艺与工期',
        targetKind: 'detail_page',
        targetItemId: 'repair-01',
      },
    });
    await ctl.demoBootstrap({ stage: 'demo_2_interactive' });
    const html2 = await fs.readFile(path.join(repoDir, 'index.html'), 'utf8');
    expect(html2).toContain('href="./details/repair-01.html"');
    expect(html2).toContain('>立看主骨修复工艺与工期</a>');
    expect(html2).not.toContain('href="#contact-section"');

    // 将目标条目改为私有草稿后尝试重新生成：必须抛出明确的 SiteActionTargetBlockedError 阻断，绝不退回跳联系区
    await ctl.siteMutateContent({
      action: 'upsert_item',
      itemId: 'repair-01',
      title: '中脊竹骨修整',
      visibility: 'private_draft',
    });
    await expect(ctl.demoBootstrap({ stage: 'demo_2_interactive' })).rejects.toThrow(
      SiteActionTargetBlockedError,
    );
  });

  it('APP-30：无定位点时不生成空定位控件；添加 3 个比例定位点后同时生成百分比标记与文字导览；替图后未重核前阻断验收', async () => {
    const { ctl, repoDir, asset1, img2, setPickedImages } = await setupFrozenV3Controller();

    // 1. 初始 0 个定位点：页面中绝对不能出现空 .hotspot-layer、.hotspot-pin 或 hotspot-fallback-list
    await ctl.demoBootstrap({ stage: 'demo_2_interactive' });
    const zeroHotspotHtml = await fs.readFile(path.join(repoDir, 'index.html'), 'utf8');
    expect(zeroHotspotHtml).not.toContain('class="hotspot-layer"');
    expect(zeroHotspotHtml).not.toContain('class="hotspot-pin"');
    expect(zeroHotspotHtml).not.toContain('data-testid="hotspot-fallback-list"');

    // 2. 添加 3 个可编辑比例标记（0..1 比例）
    await ctl.siteMutateContent({
      action: 'set_asset_hotspots',
      assetId: asset1.id,
      setAsHotspotShowcase: true,
      hotspots: [
        { id: 'pin-1', label: '中脊绑线位', xRatio: 0.25, yRatio: 0.3, description: '丝线十字加固点', linkedItemId: 'repair-01' },
        { id: 'pin-2', label: '左翼平衡节', xRatio: 0.5, yRatio: 0.48, description: '对称挠度调节处', linkedItemId: 'repair-01' },
        { id: 'pin-3', label: '尾翼拼补边', xRatio: 0.78, yRatio: 0.72, description: '轻质防风布接口', linkedItemId: 'repair-02' },
      ],
    });
    await ctl.demoBootstrap({ stage: 'demo_2_interactive' });
    const withPinsHtml = await fs.readFile(path.join(repoDir, 'index.html'), 'utf8');
    expect(withPinsHtml).toContain('style="left: 25.00%; top: 30.00%;"');
    expect(withPinsHtml).toContain('style="left: 50.00%; top: 48.00%;"');
    expect(withPinsHtml).toContain('style="left: 78.00%; top: 72.00%;"');
    expect(withPinsHtml).toContain('data-testid="hotspot-fallback-list"');
    expect(withPinsHtml).toContain('查看「中脊竹骨修整」');

    // 3. 替换该图片：比例标记自动保留并置为 needsReviewAfterReplace，复核前拒绝通过验收
    setPickedImages([img2]);
    const replaced = await ctl.siteMutateContent({
      action: 'replace_asset_via_dialog',
      assetId: asset1.id,
    });
    const newAsset = replaced.workspace.record.assets[0]!;
    await ctl.demoBootstrap({ stage: 'demo_3_candidate' });
    await expect(ctl.demoRunAcceptance({ mode: 'machine_only' })).rejects.toThrow(/尚未复核确认的部位定位点/);

    // 4. 用户确认重核全部 3 个定位点后，Demo 3 发布候选阶段验收恢复放行
    await ctl.siteMutateContent({
      action: 'set_asset_hotspots',
      assetId: newAsset.id,
      hotspots: newAsset.hotspots.map((h) => ({ ...h, needsReviewAfterReplace: false })),
    });
    await ctl.demoBootstrap({ stage: 'demo_3_candidate' });
    const passed = await ctl.demoRunAcceptance({ mode: 'machine_only' });
    expect(passed.acceptance.machineTrack.status).toBe('passed');
  });

  it('APP-34：重生成不会覆盖人工手改区域与受管槽位手改内容，自动呈现三方冲突并支持选择保留或采用新建议', async () => {
    const { ctl, repoDir } = await setupFrozenV3Controller();

    await ctl.demoBootstrap({ stage: 'demo_2_interactive' });
    const generated1 = await fs.readFile(path.join(repoDir, 'index.html'), 'utf8');

    // 模拟用户在已提交的 index.html 中手工改写了受管槽位 item_summary:repair-01 并在自由定制区插入了自定义段落
    const manuallyEditedHtml = generated1
      .replace(
        '<!-- __AISS_SLOT_START__:item_summary:repair-01 -->更换折断主骨并重新校平迎风角<!-- __AISS_SLOT_END__:item_summary:repair-01 -->',
        '<!-- __AISS_SLOT_START__:item_summary:repair-01 -->手工精修匠人亲笔润色的竹骨摘要<!-- __AISS_SLOT_END__:item_summary:repair-01 -->',
      )
      .replace(
        '<!-- __AISS_USER_CUSTOM_START__ --><!-- __AISS_USER_CUSTOM_END__ -->',
        '<!-- __AISS_USER_CUSTOM_START__ --><section id="handcrafted-note"><p>老顾客手写寄语保留区</p></section><!-- __AISS_USER_CUSTOM_END__ -->',
      );
    await fs.writeFile(path.join(repoDir, 'index.html'), manuallyEditedHtml, 'utf8');
    await G.commitPaths(repoDir, ['index.html'], 'user manual html edit');

    // 在内容库中修改同一条目的摘要并重生成：必须默认保留手改文字 + 自由定制区，且登记三方差异
    await ctl.siteMutateContent({
      action: 'upsert_item',
      itemId: 'repair-01',
      title: '中脊竹骨修整',
      summary: '系统最新改版建议的新摘要',
      priceKind: 'amount',
      amountMinor: 4800,
    });
    await ctl.demoBootstrap({ stage: 'demo_2_interactive' });

    const afterRegen = await fs.readFile(path.join(repoDir, 'index.html'), 'utf8');
    expect(afterRegen).toContain('手工精修匠人亲笔润色的竹骨摘要');
    expect(afterRegen).toContain('老顾客手写寄语保留区');

    const wsWithConflict = await ctl.siteGetWorkspace();
    expect(wsWithConflict.record.manualConflicts).toHaveLength(1);
    const conflict = wsWithConflict.record.manualConflicts[0]!;
    expect(conflict.slotKey).toBe('item_summary:repair-01');
    expect(conflict.baseValue).toBe('更换折断主骨并重新校平迎风角');
    expect(conflict.manualValue).toBe('手工精修匠人亲笔润色的竹骨摘要');
    expect(conflict.suggestedValue).toBe('系统最新改版建议的新摘要');

    // 用户显式裁决「采用最新生成值」并再次刷新预览：受管槽位切换为新值，而自由定制区依然完整保留
    await ctl.siteMutateContent({
      action: 'resolve_manual_conflict',
      slotKey: 'item_summary:repair-01',
      resolution: 'accept_suggested',
    });
    await ctl.demoBootstrap({ stage: 'demo_2_interactive' });
    const afterAccept = await fs.readFile(path.join(repoDir, 'index.html'), 'utf8');
    expect(afterAccept).toContain('系统最新改版建议的新摘要');
    expect(afterAccept).toContain('老顾客手写寄语保留区');
  });
});
