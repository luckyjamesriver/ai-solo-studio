import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildDisclosure, DisclosureStore } from '../src/core/app/disclosure.js';
import { TaskPrefs } from '../src/core/app/prefs.js';
import type { SecretVault } from '../src/core/app/secret-vault.js';
import { TaskController } from '../src/core/app/task-controller.js';
import { FakeExecutor } from '../src/core/executor/adapters/fake.js';
import * as G from '../src/core/git/git.js';
import {
  assembleProductionSiteBundle,
  buildDeterministicZip,
  buildDnsRecordGuide,
  CLOUDFLARE_API_BASE,
  CloudflarePagesClient,
  CloudflarePagesConfigStore,
  COMPLIANCE_ROUTING_GUIDE,
  computeNextReleaseTag,
  DnsProbeSnapshotSchema,
  inspectDeterministicZip,
  isBlockedPrivateOrSpecialIp,
  POST_LAUNCH_EMAIL_VERIFICATION_NOTE,
  probeDomainDns,
  PublishForbiddenError,
  redactCloudflareToken,
  REVERT_TAXONOMY,
  StaticBundleSecurityError,
  validateCustomDomain,
  type DnsResolverLike,
} from '../src/core/novice/index.js';
import { RecordStore } from '../src/core/persistence/index.js';
import {
  WorktreeSecurityError,
  writeWorktreeBinaryFile,
} from '../src/core/persistence/worktree-fs.js';
import { makeRepo, testSandboxRunner } from './helpers.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function makeFakeVault(available = true): SecretVault {
  return {
    async isAvailable() {
      return available
        ? { ok: true }
        : { ok: false, reason: '模拟系统 safeStorage 不可用（拒绝明文保存）。' };
    },
    async encrypt(plaintext: string) {
      return Buffer.from(`enc::${plaintext}`, 'utf8').toString('base64');
    },
    async decrypt(cipherB64: string) {
      const raw = Buffer.from(cipherB64, 'base64').toString('utf8');
      if (!raw.startsWith('enc::')) throw new Error('无效密文');
      return raw.slice(5);
    },
  };
}

const TEST_ACCOUNT_ID = '0123456789abcdef0123456789abcdef';
const TEST_PROJECT_NAME = 'studio-photo-demo';
const TEST_CF_TOKEN = 'cf_secret_token_9876543210abcdef_live';
const TEST_UPLOAD_JWT = 'eyJhbGciOiJIUzI1NiJ9.mock_upload_jwt_payload.sig9876543210';

async function prepareCandidateProject(opts: {
  contactFormEnabled?: boolean;
  acceptDisclosure?: boolean;
  configureCloudflare?: boolean;
  pickZipSavePath?: (suggestedName: string) => Promise<string | null>;
  cloudflareClient?: CloudflarePagesClient;
  dnsResolver?: DnsResolverLike;
  publishFetchFn?: typeof fetch;
  advanceToDemo3AndPassAcceptance?: boolean;
} = {}) {
  const repo = await makeRepo({ 'README.md': '# Publish Seed\n' });
  tempDirs.push(repo);
  const dataDir = await makeTempDir('studio-n4a-data-');
  const disclosure = new DisclosureStore(dataDir);
  if (opts.acceptDisclosure !== false) {
    await disclosure.accept(
      buildDisclosure({ codexInstalled: true, devPersonalClaude: false }),
    );
  }
  const vault = makeFakeVault(true);
  const cfStore = new CloudflarePagesConfigStore(dataDir, vault);
  if (opts.configureCloudflare !== false) {
    const saved = await cfStore.saveConfig({
      accountId: TEST_ACCOUNT_ID,
      projectName: TEST_PROJECT_NAME,
      token: TEST_CF_TOKEN,
    });
    expect(saved.ok).toBe(true);
  }

  const ctl = new TaskController({
    repo,
    makeExecutor: () => {
      const ex = new FakeExecutor([{ do: 'exit', code: 0 }]);
      (ex as unknown as { sandboxRunner: unknown }).sandboxRunner = testSandboxRunner();
      return ex;
    },
    fallbackSandboxRunner: testSandboxRunner(),
    pickDirectory: async () => null,
    ...(opts.pickZipSavePath ? { pickZipSavePath: opts.pickZipSavePath } : {}),
    requireDisclosureAccepted: () => disclosure.requireAccepted(),
    cloudflareConfigStore: cfStore,
    ...(opts.cloudflareClient ? { cloudflareClient: opts.cloudflareClient } : {}),
    ...(opts.dnsResolver ? { dnsResolver: opts.dnsResolver } : {}),
    ...(opts.publishFetchFn ? { publishFetchFn: opts.publishFetchFn } : {}),
    prefs: new TaskPrefs(dataDir),
  });

  const contactFormEnabled = opts.contactFormEnabled ?? true;
  await ctl.saveRequirementDraft({
    currentStep: 6,
    step1: {
      siteName: '光影瞬间摄影馆',
      oneLinePositioning: '为都市人像与婚礼客户提供纪实摄影作品集展示与档期预约咨询',
      siteType: 'portfolio',
      coreGoals: ['展示摄影画廊', '提供清晰拍摄套餐与留言入口'],
      targetVisitors: '准备预约写真与婚礼摄影的本地客户',
      successCriteria: '手机与桌面端浏览顺畅，留言表单可正常发往工作邮箱',
    },
    step2: {
      visitorRoles: ['潜在拍摄客户'],
      primaryDevices: ['mobile', 'desktop'],
      coreUserJourney: '首页画廊 → 套餐说明 → 填写档期留言',
      contactFormEnabled,
      contactFormDelivery: contactFormEnabled
        ? 'Formspree 转发至 studio@example.com（https://formspree.io/f/mphotodemo）'
        : '',
      involvesTransactionsOrAdmin: false,
      transactionOrAdminNote: '',
    },
    step3: {
      pages: ['首页画廊', '作品集', '套餐价目', '档期联系'],
      mustHaveFeatures: ['作品画廊网格', '价格套餐说明', '留言咨询表单'],
      niceToHaveFeatures: ['暗色调极简排版'],
      outOfScope: ['在线定金支付'],
      acceptanceChecklist: ['响应式排版正常', '保留开源 LICENSE', '通过构建与自检'],
    },
    step4: {
      visualStyle: '暗调极简留白',
      colorTone: 'dark',
      templateId: 'astro-portfolio-minimal',
      copyAssetsStatus: 'ready',
      imageAssetsStatus: 'partial',
      brandNotes: '突出作品留白',
    },
    step5: {
      deployPlatform: 'cloudflare_pages',
      staticZipFallback: true,
      customDomainPlan: 'have_domain',
      customDomainName: 'photo.example.com',
      mainlandChinaAccessConcern: true,
      budgetPreference: '免费边缘托管起步',
      maintenancePreference: '按季度更新作品',
      privacyAndDataNote: '本站仅在访客主动提交留言时使用联系信息进行回访',
    },
    step6: {
      openQuestions: [
        {
          id: 'q-delivery',
          question: '留言表单数据去向是什么？',
          blocking: true,
          answer: contactFormEnabled ? 'Formspree 转发至摄影师工作邮箱' : '纯静态展示不收集表单',
        },
      ],
      assumptions: [
        {
          id: 'a-static',
          statement: '首期仅交付纯静态展示站与外部表单转发',
          confirmed: true,
        },
      ],
    },
  });
  await ctl.freezeRequirementSpec();

  if (opts.advanceToDemo3AndPassAcceptance !== false) {
    await ctl.demoBootstrap({ stage: 'demo_3_candidate' });
    const accepted = await ctl.demoRunAcceptance({
      expectedCommitSha: await G.headSha(repo), expectedStage: 'demo_3_candidate',
      userConfirmations: {
        layoutResponsive: true,
        coreFlow: true,
        copyAndAssets: true,
        annotationsResolved: true,
      },
    });
    expect(accepted.acceptance.publishUnlocked).toBe(true);
  }

  return { repo, dataDir, ctl, cfStore, disclosure, vault };
}

afterEach(async () => {
  await RecordStore.closeAll().catch(() => undefined);
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('AISS-N4A：受控发布流水线核心模块（Pre-flight、静态 ZIP、DNS 探测、Cloudflare 适配与多维回退）', () => {
  it('1. 强门禁 fail-closed：非 Demo 3 / 双轨未解锁 / 工作区脏 / HEAD 漂移 / 未接受披露 / 未二次确认一律阻断，且验收通过绝不自动发布', async () => {
    let deployCalls = 0;
    const mockFetch = (async () => {
      deployCalls += 1;
      return new Response(JSON.stringify({ success: true, result: { id: 'dep-unexpected-1' } }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    const { repo, ctl } = await prepareCandidateProject({
      advanceToDemo3AndPassAcceptance: false,
      acceptDisclosure: false,
      cloudflareClient: new CloudflarePagesClient({ fetchFn: mockFetch }),
    });

    // 1a) Demo 1 未到 Demo 3 + 未验收
    await ctl.demoBootstrap({ stage: 'demo_1_visual' });
    const pfDemo1 = await ctl.publishRunPreflight();
    expect(pfDemo1.preflight.status).toBe('blocked');
    expect(pfDemo1.preflight.blockingReasons.some((r) => r.includes('Demo 3'))).toBe(true);
    await expect(ctl.publishExportStaticZip()).rejects.toThrow(PublishForbiddenError);
    expect(deployCalls).toBe(0);

    // 1b) 升到 Demo 3 但仅机器验收、未勾选用户确认 -> publishUnlocked === false
    await ctl.demoBootstrap({ stage: 'demo_3_candidate' });
    await ctl.demoRunAcceptance({});
    const pfLocked = await ctl.publishRunPreflight();
    expect(pfLocked.preflight.status).toBe('blocked');
    expect(pfLocked.preflight.publishUnlocked).toBe(false);

    // 1c) 双轨全部通过 -> 绝不自动触发任何外网发布（正交发布门禁）
    const accOk = await ctl.demoRunAcceptance({
      expectedCommitSha: await G.headSha(repo), expectedStage: 'demo_3_candidate',
      userConfirmations: {
        layoutResponsive: true,
        coreFlow: true,
        copyAndAssets: true,
        annotationsResolved: true,
      },
    });
    expect(accOk.acceptance.publishUnlocked).toBe(true);
    expect(deployCalls).toBe(0);

    // 1d) 未二次确认（confirmDeploy: false）强制阻断
    await expect(ctl.publishDeployCloudflare({ confirmDeploy: false })).rejects.toThrow(/二次确认/);
    expect(deployCalls).toBe(0);

    // 1e) 未接受外发披露（DisclosureStore.requireAccepted）强制阻断部署与 DNS 外网探测
    await expect(ctl.publishDeployCloudflare({ confirmDeploy: true })).rejects.toThrow(/外发说明/);
    await expect(
      ctl.publishProbeDns({ customDomain: 'www.example.com', projectName: TEST_PROJECT_NAME }),
    ).rejects.toThrow(/外发说明/);
    expect(deployCalls).toBe(0);

    // 1f) 工作区脏 -> Pre-flight 立即阻断
    await fs.writeFile(path.join(repo, 'untracked-temp.txt'), 'dirty\n');
    const pfDirty = await ctl.publishRunPreflight();
    expect(pfDirty.preflight.status).toBe('blocked');
    expect(pfDirty.preflight.workspaceClean).toBe(false);
    expect(pfDirty.preflight.blockingReasons.some((r) => r.includes('未保存'))).toBe(true);
    await fs.rm(path.join(repo, 'untracked-temp.txt'));

    // 1g) 重新通过双轨验收后，发生新 Git 提交导致 HEAD 漂移 -> Pre-flight 立即阻断
    await ctl.demoRunAcceptance({
      expectedCommitSha: await G.headSha(repo), expectedStage: 'demo_3_candidate',
      userConfirmations: {
        layoutResponsive: true,
        coreFlow: true,
        copyAndAssets: true,
        annotationsResolved: true,
      },
    });
    expect((await ctl.publishRunPreflight()).preflight.status).toBe('ready');

    await fs.writeFile(path.join(repo, 'README.md'), '# Drifted Commit\n');
    await G.commitPaths(repo, ['README.md'], 'drift head after acceptance');
    const pfDrifted = await ctl.publishRunPreflight();
    expect(pfDrifted.preflight.status).toBe('blocked');
    expect(pfDrifted.preflight.blockingReasons.some((r) => r.includes('HEAD') || r.includes('双轨'))).toBe(true);
    expect(deployCalls).toBe(0);
  }, 60_000);

  it('2. Pre-flight 内容完备性（404 兜底、隐私/联系、表单上线实测提醒、LICENSE、密钥拦截）与深度冻结合规指引/四维回退模型', async () => {
    const { repo, ctl } = await prepareCandidateProject({ contactFormEnabled: true });

    expect(Object.isFrozen(COMPLIANCE_ROUTING_GUIDE)).toBe(true);
    expect(Object.isFrozen(COMPLIANCE_ROUTING_GUIDE.routes)).toBe(true);
    expect(COMPLIANCE_ROUTING_GUIDE.routes.map((r) => r.id)).toEqual([
      'overseas_edge',
      'mainland_china_hosting',
    ]);
    expect(COMPLIANCE_ROUTING_GUIDE.honestyDisclaimer).toContain('绝不代办');
    expect(COMPLIANCE_ROUTING_GUIDE.routes[1]!.estimatedTimeline).toContain('7–14');

    expect(Object.isFrozen(REVERT_TAXONOMY)).toBe(true);
    expect(REVERT_TAXONOMY.map((e) => e.kind)).toEqual([
      'code_tag',
      'edge_deployment',
      'data_backup',
      'external_irreversible',
    ]);

    const okRes = await ctl.publishRunPreflight();
    expect(okRes.preflight.status).toBe('ready');
    expect(okRes.preflight.hasExisting404Page).toBe(false);
    expect(okRes.preflight.willAutoGenerate404Page).toBe(true);
    expect(okRes.preflight.postLaunchEmailCheckRequired).toBe(true);
    expect(okRes.preflight.postLaunchEmailCheckNote).toBe(POST_LAUNCH_EMAIL_VERIFICATION_NOTE);
    expect(okRes.state.complianceGuide.routes).toHaveLength(2);
    expect(okRes.state.revertTaxonomy).toHaveLength(4);

    // 注入含外链的 404.html -> 应拦截
    await fs.writeFile(
      path.join(repo, '404.html'),
      '<!doctype html><html lang="zh-CN"><head><script src="https://cdn.evil.example/x.js"></script></head><body>404</body></html>',
    );
    const bad404 = await ctl.publishRunPreflight();
    expect(bad404.preflight.status).toBe('blocked');
    expect(bad404.preflight.items.find((i) => i.category === 'not_found_page')?.status).toBe('failed');
    await fs.rm(path.join(repo, '404.html'));

    // 注入硬编码 API Key 到 app.js -> Pre-flight 安全项拦截且严禁回显明文
    const origAppJs = await fs.readFile(path.join(repo, 'app.js'), 'utf8');
    const leakedKey = ['sk-live', '1234567890abcdefghijKLMN'].join('-');
    await fs.writeFile(path.join(repo, 'app.js'), `${origAppJs}\nconst leaked = "${leakedKey}";\n`);
    const badSecret = await ctl.publishRunPreflight();
    expect(badSecret.preflight.status).toBe('blocked');
    expect(badSecret.preflight.items.find((i) => i.category === 'security')?.status).toBe('failed');
    expect(JSON.stringify(badSecret.preflight)).not.toContain(leakedKey);
    await fs.writeFile(path.join(repo, 'app.js'), origAppJs);

    // 删除 LICENSE -> Pre-flight LICENSE 项拦截
    const origLic = await fs.readFile(path.join(repo, 'LICENSE'), 'utf8');
    await fs.rm(path.join(repo, 'LICENSE'));
    const noLic = await ctl.publishRunPreflight();
    expect(noLic.preflight.items.find((i) => i.category === 'license')?.status).toBe('failed');
    await fs.writeFile(path.join(repo, 'LICENSE'), origLic);
  }, 60_000);

  it('3. 纯 Node 确定性静态 ZIP 打包导出：CRC32/SHA-256 一致、全量 HTML 生产态收敛、阻断写入 .studio 符号链接与工作区内、零宿主路径泄露', async () => {
    const outDir = await makeTempDir('studio-n4a-zip-out-');
    let nextTarget: string | null = path.join(outDir, 'exported-site.zip');

    const { repo, ctl } = await prepareCandidateProject({
      pickZipSavePath: async () => nextTarget,
    });

    // 新增多页面 about.html 与工程配置文件，验证全量 .html 均被收敛且工程配置被排除
    await fs.writeFile(
      path.join(repo, 'about.html'),
      '<!doctype html><html lang="zh-CN" data-demo-stage="demo_3_candidate"><head><title>关于 — 【真实预览稿】</title></head><body><aside class="honesty-banner">预览提示</aside><main><h1>关于我们</h1></main></body></html>',
    );
    await fs.writeFile(path.join(repo, 'vite.config.js'), 'export default {};\n');
    await G.commitPaths(repo, ['about.html', 'vite.config.js'], 'add about page and config');
    await ctl.demoRunAcceptance({
      expectedCommitSha: await G.headSha(repo), expectedStage: 'demo_3_candidate',
      userConfirmations: {
        layoutResponsive: true,
        coreFlow: true,
        copyAndAssets: true,
        annotationsResolved: true,
      },
    });

    // 3a) 用户在保存框点取消 -> 不写盘、不创建 Tag
    nextTarget = null;
    const cancelled = await ctl.publishExportStaticZip();
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.release).toBeNull();
    expect(cancelled.archive).toBeNull();
    expect(await G.listReleaseTags(repo)).toEqual([]);

    // 3b) 禁止导出到项目工作区目录内，且禁止通过符号链接绕过 .studio/ 保护
    nextTarget = path.join(repo, 'inside-workspace.zip');
    await expect(ctl.publishExportStaticZip()).rejects.toThrow(PublishForbiddenError);

    const studioSymlinkDir = path.join(outDir, 'linked-studio-dir');
    await fs.symlink(path.join(repo, '.studio'), studioSymlinkDir);
    nextTarget = path.join(studioSymlinkDir, 'escape-to-studio.zip');
    await expect(ctl.publishExportStaticZip()).rejects.toThrow(PublishForbiddenError);

    // 3c) 正常导出静态 ZIP 到项目外目录
    const zipFileAbs = path.join(outDir, 'photo-studio-release.zip');
    nextTarget = zipFileAbs;
    const exported = await ctl.publishExportStaticZip();
    expect(exported.cancelled).toBe(false);
    expect(exported.release).not.toBeNull();
    expect(exported.release!.channel).toBe('static_zip');
    expect(exported.release!.releaseTag).toBe('release-v1.0-1');
    expect(exported.archive).toEqual({
      archiveName: 'photo-studio-release.zip',
      byteSize: exported.release!.bundleByteSize,
      sha256: exported.release!.bundleSha256,
      entryCount: exported.release!.bundleFileCount,
      generated404Page: true,
    });
    expect(JSON.stringify(exported)).not.toContain(outDir);
    expect(JSON.stringify(exported)).not.toContain(repo);

    // 验证写出的 ZIP 可无损解压、CRC32 与 SHA-256 精确吻合
    const zipBytes = await fs.readFile(zipFileAbs);
    const actualSha = crypto.createHash('sha256').update(zipBytes).digest('hex');
    expect(actualSha).toBe(exported.archive!.sha256);

    const parsedEntries = inspectDeterministicZip(zipBytes);
    const entryNames = parsedEntries.map((e) => e.relativePath);
    expect(entryNames).toContain('index.html');
    expect(entryNames).toContain('about.html');
    expect(entryNames).toContain('styles.css');
    expect(entryNames).toContain('app.js');
    expect(entryNames).toContain('LICENSE');
    expect(entryNames).toContain('404.html');
    expect(entryNames).not.toContain('package.json');
    expect(entryNames).not.toContain('vite.config.js');

    // index.html 与 about.html 均已收敛移除本地预览 honesty-banner 与 data-demo-stage，工作区源文件保持干净未被篡改
    for (const pageName of ['index.html', 'about.html']) {
      const prodHtml = parsedEntries.find((e) => e.relativePath === pageName)!.content.toString('utf8');
      expect(prodHtml, pageName).not.toContain('honesty-banner');
      expect(prodHtml, pageName).not.toContain('data-demo-stage');
      expect(prodHtml, pageName).not.toContain('【真实预览稿】');
    }
    const prod404Html = parsedEntries.find((e) => e.relativePath === '404.html')!.content.toString('utf8');
    expect(prod404Html).toContain('lang="zh-CN"');
    expect(prod404Html).not.toMatch(/https?:\/\//i);

    const workspaceIndexHtml = await fs.readFile(path.join(repo, 'index.html'), 'utf8');
    expect(workspaceIndexHtml).toContain('demo-honesty-banner');
    expect(await G.isClean(repo)).toBe(true);

    // 确定性验证 + 大小写冲突去重拒绝
    const b1 = await assembleProductionSiteBundle(repo, { siteName: '光影瞬间摄影馆' });
    const b2 = await assembleProductionSiteBundle(repo, { siteName: '光影瞬间摄影馆' });
    const z1 = buildDeterministicZip(b1.entries);
    const z2 = buildDeterministicZip(b2.entries);
    expect(z1.sha256).toBe(z2.sha256);
    expect(Buffer.compare(z1.buffer, z2.buffer)).toBe(0);
    expect(() =>
      buildDeterministicZip([
        { relativePath: 'Index.html', content: Buffer.from('a') },
        { relativePath: 'index.html', content: Buffer.from('b') },
      ]),
    ).toThrow(StaticBundleSecurityError);

    // 3d) 符号链接与硬链接安全拦截（assembleProductionSiteBundle 与 writeWorktreeBinaryFile）
    const outsideFile = path.join(outDir, 'secret-outside.txt');
    await fs.writeFile(outsideFile, 'OUTSIDE_SECRET');
    await fs.symlink(outsideFile, path.join(repo, 'evil-link.txt'));
    await expect(assembleProductionSiteBundle(repo)).rejects.toThrow(StaticBundleSecurityError);
    await fs.rm(path.join(repo, 'evil-link.txt'));

    const symlinkTarget = path.join(outDir, 'symlink-out.zip');
    await fs.symlink(outsideFile, symlinkTarget);
    await expect(writeWorktreeBinaryFile(symlinkTarget, Buffer.from('PK'))).rejects.toThrow(
      WorktreeSecurityError,
    );
    const hardlinkSrc = path.join(outDir, 'hl-src.bin');
    const hardlinkDst = path.join(outDir, 'hl-dst.bin');
    await fs.writeFile(hardlinkSrc, Buffer.from('orig'));
    await fs.link(hardlinkSrc, hardlinkDst);
    await expect(writeWorktreeBinaryFile(hardlinkDst, Buffer.from('overwrite'))).rejects.toThrow(
      WorktreeSecurityError,
    );
    await expect(
      writeWorktreeBinaryFile(path.join(repo, '.git', 'evil.zip'), Buffer.from('PK')),
    ).rejects.toThrow(WorktreeSecurityError);
  }, 60_000);

  it('4. 域名与 DNS / HTTPS 真实三态探测：非法域名拦截、防 SSRF 含 IPv6 过渡段与 %zone、Fail-Closed 无 IP 不发包、旧站不误报 active、零百分比', async () => {
    // 4a) 域名校验与解析指引
    expect(validateCustomDomain('  Photo.Example.COM  ')).toBe('photo.example.com');
    for (const bad of [
      '',
      'https://photo.example.com',
      'photo.example.com:8443',
      'photo.example.com/path',
      '127.0.0.1',
      '::1',
      'localhost',
      'app.localhost',
      'printer.local',
      'db.internal',
      'demo.invalid',
      'dev.test',
      '-bad.example.com',
      'singlelabel',
    ]) {
      expect(() => validateCustomDomain(bad), bad).toThrow();
    }

    const apexGuide = buildDnsRecordGuide('example.com', 'my-photo-site');
    expect(apexGuide[0]).toMatchObject({
      host: '@',
      type: 'CNAME',
      value: 'my-photo-site.pages.dev',
    });
    const subGuide = buildDnsRecordGuide('www.example.com', 'my-photo-site');
    expect(subGuide[0]).toMatchObject({
      host: 'www',
      type: 'CNAME',
      value: 'my-photo-site.pages.dev',
    });

    // 4b) SSRF IP 拦截覆盖 IPv4 / IPv6 / IPv4-mapped / 过渡段（6to4/Teredo/NAT64）/ %zone
    for (const privateIp of [
      '127.0.0.1',
      '127.255.255.254',
      '10.0.0.1',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '192.88.99.1',
      '0.0.0.0',
      '100.64.0.1',
      '::1',
      '::',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'fec0::1',
      '2002:7f00:0001::1',
      '64:ff9b:1::1',
      '2001::1',
      '2001:db8::1',
      '100::1',
      '::ffff:127.0.0.1',
      '::ffff:10.0.0.5',
      '::ffff:7f00:0001',
      '::ffff:a9fe:a9fe',
      '2606:4700:4700::1111%eth0',
      'not-an-ip',
    ]) {
      expect(isBlockedPrivateOrSpecialIp(privateIp), privateIp).toBe(true);
    }
    for (const publicIp of ['1.1.1.1', '8.8.8.8', '104.21.10.2', '2606:4700:4700::1111']) {
      expect(isBlockedPrivateOrSpecialIp(publicIp), publicIp).toBe(false);
    }

    // 4c) 真实三态探测 + Fail-Closed + 旧站不误报 active + 零百分比字段
    let fetchCount = 0;
    const countingFetch = (async () => {
      fetchCount += 1;
      return new Response('', { status: 200 });
    }) as unknown as typeof fetch;

    const emptyResolver: DnsResolverLike = {
      resolveCname: async () => [],
      resolve4: async () => [],
      resolve6: async () => [],
    };
    const s1 = await probeDomainDns({
      domain: 'www.example.com',
      projectName: 'my-photo-site',
      dnsResolver: emptyResolver,
      fetchFn: countingFetch,
    });
    expect(s1.state).toBe('not_detected');
    expect(s1.stateBadge).toBe('【未检测到解析】');
    expect(fetchCount).toBe(0);
    expect('percent' in s1).toBe(false);
    expect('progress' in s1).toBe(false);

    // Fail-Closed：有 CNAME 但目标公网 IP 解析为空 -> 绝不发 HTTPS 请求
    const cnameOnlyNoIpResolver: DnsResolverLike = {
      resolveCname: async () => ['my-photo-site.pages.dev'],
      resolve4: async () => [],
      resolve6: async () => [],
    };
    const sNoIp = await probeDomainDns({
      domain: 'www.example.com',
      projectName: 'my-photo-site',
      dnsResolver: cnameOnlyNoIpResolver,
      fetchFn: countingFetch,
    });
    expect(sNoIp.state).toBe('partial_or_propagating');
    expect(sNoIp.httpsChecked).toBe(false);
    expect(fetchCount).toBe(0);

    // 旧网站 A 记录（无匹配 CNAME）-> 绝不误报 active
    const oldSiteResolver: DnsResolverLike = {
      resolveCname: async () => [],
      resolve4: async (h) => (h === 'my-photo-site.pages.dev' ? ['104.21.10.2'] : ['93.184.216.34']),
      resolve6: async () => [],
    };
    const sOldSub = await probeDomainDns({
      domain: 'www.example.com',
      projectName: 'my-photo-site',
      dnsResolver: oldSiteResolver,
      fetchFn: countingFetch,
    });
    expect(sOldSub.state).toBe('partial_or_propagating');
    expect(fetchCount).toBe(0);

    const sOldApex = await probeDomainDns({
      domain: 'example.com',
      projectName: 'my-photo-site',
      dnsResolver: oldSiteResolver,
      fetchFn: countingFetch,
    });
    expect(sOldApex.state).toBe('partial_or_propagating');
    expect(fetchCount).toBe(0);

    // SSRF：解析出回环 IP -> 必须拦截且绝不发起 fetch
    const ssrfResolver: DnsResolverLike = {
      resolveCname: async () => ['my-photo-site.pages.dev'],
      resolve4: async () => ['127.0.0.1'],
      resolve6: async () => [],
    };
    const sSsrf = await probeDomainDns({
      domain: 'www.example.com',
      projectName: 'my-photo-site',
      dnsResolver: ssrfResolver,
      fetchFn: countingFetch,
    });
    expect(sSsrf.state).toBe('not_detected');
    expect(sSsrf.ssrfBlockedReason).toBeTruthy();
    expect(fetchCount).toBe(0);

    // 已检测到解析，但 HTTPS 握手失败 -> partial_or_propagating
    const publicResolver: DnsResolverLike = {
      resolveCname: async () => ['my-photo-site.pages.dev'],
      resolve4: async () => ['104.21.10.2'],
      resolve6: async () => [],
    };
    const failingHttps = (async () => {
      fetchCount += 1;
      throw new Error('TLS handshake pending');
    }) as unknown as typeof fetch;
    const s2 = await probeDomainDns({
      domain: 'www.example.com',
      projectName: 'my-photo-site',
      dnsResolver: publicResolver,
      fetchFn: failingHttps,
    });
    expect(s2.state).toBe('partial_or_propagating');
    expect(s2.httpsChecked).toBe(true);
    expect(s2.httpsReachable).toBe(false);
    expect(fetchCount).toBe(1);

    // 解析命中且 HTTPS 200 -> active
    const s3 = await probeDomainDns({
      domain: 'www.example.com',
      projectName: 'my-photo-site',
      dnsResolver: publicResolver,
      fetchFn: countingFetch,
    });
    expect(s3.state).toBe('active');
    expect(s3.stateBadge).toBe('【解析与 HTTPS 访问已生效】');
    expect(s3.httpsReachable).toBe(true);
    expect(s3.httpsStatusCode).toBe(200);
    expect(fetchCount).toBe(2);

    // 反向断言：强行塞入 percent 字段会被 Strict Zod Schema 拒绝
    expect(() => DnsProbeSnapshotSchema.parse({ ...s3, percent: 85 })).toThrow();
  });

  it('5. Cloudflare Pages 凭证加密隔离、变更凭证重置 verifiedAt、redirect:error、Bearer 与 URL 编码脱敏', async () => {
    const dataDir = await makeTempDir('studio-n4a-cf-vault-');

    // 5a) safeStorage 不可用时拒绝明文保存
    const unavailableStore = new CloudflarePagesConfigStore(dataDir, makeFakeVault(false));
    const failSave = await unavailableStore.saveConfig({
      accountId: TEST_ACCOUNT_ID,
      projectName: TEST_PROJECT_NAME,
      token: TEST_CF_TOKEN,
    });
    expect(failSave.ok).toBe(false);
    if (!failSave.ok) expect(failSave.message).toContain('safeStorage');

    // 5b) 过短 Token 拒绝
    const goodStore = new CloudflarePagesConfigStore(dataDir, makeFakeVault(true));
    const shortSave = await goodStore.saveConfig({
      accountId: TEST_ACCOUNT_ID,
      projectName: TEST_PROJECT_NAME,
      token: 'short_tok',
    });
    expect(shortSave.ok).toBe(false);

    // 5c) 验证保存成功设置 verifiedAt，后续变更 token 且未 verify 时必须重置 verifiedAt 为 null
    const verifyOkFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe('error');
      return new Response(JSON.stringify({ success: true, result: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const verifiedSave = await goodStore.saveConfig(
      {
        accountId: TEST_ACCOUNT_ID,
        projectName: TEST_PROJECT_NAME,
        token: TEST_CF_TOKEN,
        verify: true,
      },
      { fetchFn: verifyOkFetch },
    );
    expect(verifiedSave.ok).toBe(true);
    if (verifiedSave.ok) {
      expect(verifiedSave.config.hasToken).toBe(true);
      expect(verifiedSave.config.tokenLast4).toBe(TEST_CF_TOKEN.slice(-4));
      expect(verifiedSave.config.verifiedAt).toBeTruthy();
      expect(JSON.stringify(verifiedSave.config)).not.toContain(TEST_CF_TOKEN);
    }

    const rotatedToken = 'cf_rotated_token_0011223344556677_new';
    const rotatedSave = await goodStore.saveConfig({
      accountId: TEST_ACCOUNT_ID,
      projectName: TEST_PROJECT_NAME,
      token: rotatedToken,
    });
    expect(rotatedSave.ok).toBe(true);
    if (rotatedSave.ok) {
      expect(rotatedSave.config.verifiedAt).toBeNull();
      expect(rotatedSave.config.tokenLast4).toBe(rotatedToken.slice(-4));
    }

    // 扫描整个 userData 目录确认无明文 Token
    const walkTexts = async (dir: string): Promise<string> => {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      let acc = '';
      for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) acc += await walkTexts(p);
        else acc += await fs.readFile(p, 'utf8').catch(() => '');
      }
      return acc;
    };
    const diskDump = await walkTexts(dataDir);
    expect(diskDump).not.toContain(TEST_CF_TOKEN);
    expect(diskDump).not.toContain(rotatedToken);

    // 5d) 错误消息强制脱敏 Bearer Token 与 URL 编码形式
    const specialToken = 'cf+tok/val=1234567890abcdef';
    const rawLeak = `Upstream failed with Authorization: Bearer ${specialToken} & q=${encodeURIComponent(specialToken)}`;
    const redacted = redactCloudflareToken(rawLeak, specialToken);
    expect(redacted).not.toContain(specialToken);
    expect(redacted).not.toContain(encodeURIComponent(specialToken));
    expect(redacted).toContain('[REDACTED_TOKEN]');

    // 5e) 模拟 Cloudflare API 失败（回显 Token）：错误抛给调用方时绝不包含明文 Token
    const failFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe('error');
      expect(String(input)).toMatch(
        new RegExp(`^${CLOUDFLARE_API_BASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`),
      );
      return new Response(
        JSON.stringify({
          success: false,
          errors: [{ code: 10000, message: `Invalid Bearer ${TEST_CF_TOKEN}` }],
        }),
        { status: 403 },
      );
    }) as unknown as typeof fetch;

    const failClient = new CloudflarePagesClient({ fetchFn: failFetch });
    try {
      await failClient.ensureProject({
        accountId: TEST_ACCOUNT_ID,
        projectName: TEST_PROJECT_NAME,
        apiToken: TEST_CF_TOKEN,
      });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect((err as Error).message).toContain('[REDACTED_TOKEN]');
      expect((err as Error).message).not.toContain(TEST_CF_TOKEN);
    }
  });

  it('6. 全链路闭环：官方 Direct Upload 协议部署 + release-v1.0-N 递增与自然数排序 + edge_deployment 不可变项目名回滚 + code_tag 防 Tag 篡改与无损回退', async () => {
    const apiLog: { method: string; url: string }[] = [];
    const existingProjects = new Set<string>();
    let deploySeq = 0;

    const cfFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      expect(init?.redirect).toBe('error');
      apiLog.push({ method, url });
      expect(url.startsWith(`${CLOUDFLARE_API_BASE}/`)).toBe(true);

      // GET project
      const getProj = new RegExp(`/accounts/${TEST_ACCOUNT_ID}/pages/projects/([^/]+)$`).exec(url);
      if (method === 'GET' && getProj) {
        const name = getProj[1]!;
        if (!existingProjects.has(name)) {
          return new Response(JSON.stringify({ success: false, errors: [{ message: 'Not Found' }] }), {
            status: 404,
          });
        }
        return new Response(
          JSON.stringify({
            success: true,
            result: { name, subdomain: `${name}.pages.dev` },
          }),
          { status: 200 },
        );
      }

      // POST create project
      if (method === 'POST' && url.endsWith(`/accounts/${TEST_ACCOUNT_ID}/pages/projects`)) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { name: string };
        existingProjects.add(body.name);
        return new Response(
          JSON.stringify({
            success: true,
            result: { name: body.name, subdomain: `${body.name}.pages.dev` },
          }),
          { status: 200 },
        );
      }

      // GET upload-token
      const tokMatch = new RegExp(`/accounts/${TEST_ACCOUNT_ID}/pages/projects/([^/]+)/upload-token$`).exec(url);
      if (method === 'GET' && tokMatch) {
        return new Response(JSON.stringify({ success: true, result: { jwt: TEST_UPLOAD_JWT } }), {
          status: 200,
        });
      }

      // POST /pages/assets/check-missing
      if (method === 'POST' && url.endsWith('/pages/assets/check-missing')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { hashes: string[] };
        return new Response(JSON.stringify({ success: true, result: body.hashes }), { status: 200 });
      }

      // POST /pages/assets/upload
      if (method === 'POST' && url.endsWith('/pages/assets/upload')) {
        return new Response(JSON.stringify({ success: true, result: null }), { status: 200 });
      }

      // POST /pages/assets/upsert-hashes
      if (method === 'POST' && url.endsWith('/pages/assets/upsert-hashes')) {
        return new Response(JSON.stringify({ success: true, result: true }), { status: 200 });
      }

      // POST Direct Upload deployment
      const depMatch = new RegExp(`/accounts/${TEST_ACCOUNT_ID}/pages/projects/([^/]+)/deployments$`).exec(url);
      if (method === 'POST' && depMatch) {
        const name = depMatch[1]!;
        deploySeq += 1;
        const depId = `cf-deploy-0000${deploySeq}`;
        return new Response(
          JSON.stringify({
            success: true,
            result: {
              id: depId,
              url: `https://${depId}.${name}.pages.dev`,
              latest_stage: { name: 'deploy', status: 'success' },
            },
          }),
          { status: 200 },
        );
      }

      // POST rollback deployment
      const rbMatch = new RegExp(
        `/accounts/${TEST_ACCOUNT_ID}/pages/projects/([^/]+)/deployments/([^/]+)/rollback$`,
      ).exec(url);
      if (method === 'POST' && rbMatch) {
        const projName = rbMatch[1]!;
        const targetId = rbMatch[2]!;
        return new Response(
          JSON.stringify({
            success: true,
            result: {
              id: targetId,
              latest_stage: { name: 'deploy', status: 'success' },
              url: `https://${projName}.pages.dev`,
            },
          }),
          { status: 200 },
        );
      }

      return new Response(JSON.stringify({ success: false }), { status: 400 });
    }) as unknown as typeof fetch;

    const mockDns: DnsResolverLike = {
      resolveCname: async () => [`${TEST_PROJECT_NAME}.pages.dev`],
      resolve4: async () => ['104.21.10.2'],
      resolve6: async () => [],
    };
    const mockProbeFetch = (async () => new Response('', { status: 200 })) as unknown as typeof fetch;

    const { repo, ctl } = await prepareCandidateProject({
      cloudflareClient: new CloudflarePagesClient({ fetchFn: cfFetch }),
      dnsResolver: mockDns,
      publishFetchFn: mockProbeFetch,
    });

    // 保存自定义域名，并验证临时探测其他域名绝不静默篡改已保存的 customDomain
    const domainRes = await ctl.publishSaveDomain({ customDomain: 'www.photo-example.com' });
    expect(domainRes.state.customDomain).toBe('www.photo-example.com');
    expect(domainRes.recordsGuide[0]?.value).toBe(`${TEST_PROJECT_NAME}.pages.dev`);
    const adHocProbe = await ctl.publishProbeDns({ customDomain: 'temp-check.example.com' });
    expect(adHocProbe.probe.state).toBe('active');
    expect(adHocProbe.state.customDomain).toBe('www.photo-example.com');

    // 第一次 Cloudflare Pages 部署 -> 验证完整官方 Direct Upload 资产步骤 + 打 release-v1.0-1
    const shaV1 = await G.headSha(repo);
    const dep1 = await ctl.publishDeployCloudflare({
      confirmDeploy: true, expectedAccountId: TEST_ACCOUNT_ID, expectedProjectName: TEST_PROJECT_NAME, expectedCommitSha: shaV1,
    });
    expect(dep1.release.channel).toBe('cloudflare_pages');
    expect(dep1.release.releaseTag).toBe('release-v1.0-1');
    expect(dep1.release.commitSha).toBe(shaV1);
    expect(dep1.release.cloudflareProjectName).toBe(TEST_PROJECT_NAME);
    expect(dep1.release.cloudflareDeploymentId).toBe('cf-deploy-00001');
    expect(apiLog.some((l) => l.url.endsWith('/upload-token'))).toBe(true);
    expect(apiLog.some((l) => l.url.endsWith('/pages/assets/check-missing'))).toBe(true);
    expect(apiLog.some((l) => l.url.endsWith('/pages/assets/upload'))).toBe(true);
    expect(apiLog.some((l) => l.url.endsWith('/pages/assets/upsert-hashes'))).toBe(true);

    // 确认项目 `.studio/` 内无 Token 或 JWT 明文
    const studioFiles = await fs.readdir(path.join(repo, '.studio', 'records', 'novice-publish'));
    for (const f of studioFiles) {
      const content = await fs.readFile(path.join(repo, '.studio', 'records', 'novice-publish', f), 'utf8');
      expect(content).not.toContain(TEST_CF_TOKEN);
      expect(content).not.toContain(TEST_UPLOAD_JWT);
    }

    // 做出合规内容修改 -> 重跑双轨验收 -> 换新项目名二次部署，验证 edge_deployment 回滚仍绑定原项目名快照
    const origIndex = await fs.readFile(path.join(repo, 'index.html'), 'utf8');
    const updatedIndex = origIndex.replace('光影瞬间摄影馆', '光影瞬间摄影馆 · 2026新版');
    await fs.writeFile(path.join(repo, 'index.html'), updatedIndex);
    await G.commitPaths(repo, ['index.html'], 'update site title for v2 release');
    const shaV2 = await G.headSha(repo);

    await ctl.demoRunAcceptance({
      expectedCommitSha: await G.headSha(repo), expectedStage: 'demo_3_candidate',
      userConfirmations: {
        layoutResponsive: true,
        coreFlow: true,
        copyAndAssets: true,
        annotationsResolved: true,
      },
    });
    const dep2 = await ctl.publishDeployCloudflare({
      confirmDeploy: true,
      projectName: 'studio-photo-v2',
      expectedAccountId: TEST_ACCOUNT_ID, expectedProjectName: 'studio-photo-v2', expectedCommitSha: shaV2,
    });
    expect(dep2.release.releaseTag).toBe('release-v1.0-2');
    expect(dep2.release.cloudflareProjectName).toBe('studio-photo-v2');
    expect(computeNextReleaseTag(await G.listReleaseTags(repo))).toBe('release-v1.0-3');

    // 验证 listReleaseTags 按数值自然数排序（release-v1.0-2 排在 release-v1.0-10 之前）
    await G.createReleaseTag(repo, 'release-v1.0-10', shaV2);
    expect(await G.listReleaseTags(repo)).toEqual([
      'release-v1.0-1',
      'release-v1.0-2',
      'release-v1.0-10',
    ]);

    // 拒绝回滚陌生 deploymentId
    await expect(
      ctl.publishRollback({
        kind: 'edge_deployment',
        deploymentId: 'cf-foreign-deployment-999',
        confirmRollback: true,
      }),
    ).rejects.toThrow(PublishForbiddenError);

    // 回滚第一版部署：即便顶层项目名已变为 studio-photo-v2，仍必须精准回滚原项目 studio-photo-demo
    const edgeRb = await ctl.publishRollback({
      kind: 'edge_deployment',
      deploymentId: 'cf-deploy-00001',
      confirmRollback: true,
    });
    expect(edgeRb.kind).toBe('edge_deployment');
    expect(
      apiLog.some((l) =>
        l.url.endsWith(`/projects/${TEST_PROJECT_NAME}/deployments/cf-deploy-00001/rollback`),
      ),
    ).toBe(true);

    // P1-3 反向探针：外部恶意 `git tag -f release-v1.0-1 <shaV2>` 篡改 Tag 指向 -> 必须拒绝回退
    await G.git(repo, ['tag', '-f', 'release-v1.0-1', shaV2]);
    await expect(
      ctl.publishRollback({
        kind: 'code_tag', expectedCurrentHeadSha: shaV2,
        releaseTag: 'release-v1.0-1',
        confirmRollback: true,
      }),
    ).rejects.toThrow(/不一致|篡改/);
    // 恢复正确 Tag 指向后执行正常无损代码回退
    await G.git(repo, ['tag', '-f', 'release-v1.0-1', shaV1]);

    const codeRb = await ctl.publishRollback({
      kind: 'code_tag', expectedCurrentHeadSha: shaV2,
      releaseTag: 'release-v1.0-1',
      confirmRollback: true,
    });
    expect(codeRb.kind).toBe('code_tag');
    if (codeRb.kind === 'code_tag') {
      expect(codeRb.releaseTag).toBe('release-v1.0-1');
      expect(codeRb.targetCommitSha).toBe(shaV1);
      expect(codeRb.newHeadCommitSha).not.toBe(shaV2);
      expect(codeRb.state.publishUnlocked).toBe(false);
    }
    const restoredIndex = await fs.readFile(path.join(repo, 'index.html'), 'utf8');
    expect(restoredIndex).toBe(origIndex);
    const demoAfterRollback = await ctl.demoGetState();
    expect(demoAfterRollback.acceptance.machineTrack.status).toBe('not_run');
    expect(demoAfterRollback.acceptance.publishUnlocked).toBe(false);
  }, 90_000);
});
