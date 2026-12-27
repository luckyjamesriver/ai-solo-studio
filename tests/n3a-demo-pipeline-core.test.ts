import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OpenProjectManager } from '../src/core/app/open-projects.js';
import { TaskPrefs } from '../src/core/app/prefs.js';
import { TaskController } from '../src/core/app/task-controller.js';
import { FakeExecutor } from '../src/core/executor/adapters/fake.js';
import * as G from '../src/core/git/git.js';
import {
  CONTACT_FORM_EMAIL_HONESTY_REMINDER,
  createDemoDiffSnapshot,
  DEMO_STAGE_HONESTY_MAP,
  DemoPreviewRegistry,
  DemoPreviewServer,
  DemoRevertForbiddenError,
  DemoSpecNotFrozenError,
  formatVisualAnnotationTaskRequest,
  getDemoStageHonesty,
  inspectHtmlAccessibility,
  scaffoldNoviceSite,
  scanContentForSecrets,
  stopAllDemoPreviewServers,
  translateFailureToPlainLanguage,
} from '../src/core/novice/index.js';
import { RecordStore } from '../src/core/persistence/index.js';
import { createWillQuitHandler } from '../src/main/lifecycle.js';
import { makeRepo, testSandboxRunner } from './helpers.js';

const tempDirs: string[] = [];
const activeServers: DemoPreviewServer[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

async function prepareApprovedProject(opts: {
  contactFormEnabled?: boolean;
  templateId?: string;
  withSandbox?: boolean;
  executorFactory?: () => FakeExecutor;
} = {}) {
  const repo = await makeRepo({ 'README.md': '# Showcase Seed\n' });
  tempDirs.push(repo);
  const dataDir = await makeTempDir('studio-n3a-data-');
  const withSandbox = opts.withSandbox ?? true;

  const ctl = new TaskController({
    repo,
    makeExecutor: () => {
      const ex = opts.executorFactory ? opts.executorFactory() : new FakeExecutor([{ do: 'exit', code: 0 }]);
      if (withSandbox) {
        (ex as unknown as { sandboxRunner: unknown }).sandboxRunner = testSandboxRunner();
      }
      return ex;
    },
    ...(opts.executorFactory
      ? {
          resolveExecutor: async () => {
            const ex = opts.executorFactory!();
            const sr = withSandbox ? testSandboxRunner() : undefined;
            if (sr) (ex as unknown as { sandboxRunner: unknown }).sandboxRunner = sr;
            return { executor: ex, ...(sr ? { sandboxRunner: sr } : {}) };
          },
        }
      : {}),
    ...(withSandbox ? { fallbackSandboxRunner: testSandboxRunner() } : {}),
    pickDirectory: async () => null,
    prefs: new TaskPrefs(dataDir),
  });

  const contactFormEnabled = opts.contactFormEnabled ?? true;
  await ctl.saveRequirementDraft({
    currentStep: 6,
    step1: {
      siteName: '光影瞬间摄影馆',
      oneLinePositioning: '为都市独立人像与婚礼客户提供克制有质感的纪实摄影作品展示与档期预约咨询',
      siteType: 'portfolio',
      coreGoals: ['展示精选人像与婚礼摄影系列', '清晰传达拍摄套餐价格与档期预约方式'],
      targetVisitors: '准备预约个人写真或婚礼纪实拍摄的本地年轻客户',
      successCriteria: '手机与电脑打开顺畅，访客可浏览作品并发送拍摄咨询',
    },
    step2: {
      visitorRoles: ['潜在拍摄客户', '合作造型师'],
      primaryDevices: ['mobile', 'desktop'],
      coreUserJourney: '进入首页浏览精选作品 → 查看套餐价格 → 填写档期与拍摄意向提交留言',
      contactFormEnabled,
      contactFormDelivery: contactFormEnabled
        ? '通过 Formspree 转发至摄影师工作邮箱 studio@example.com（https://formspree.io/f/mphotodemo）'
        : '',
      involvesTransactionsOrAdmin: false,
      transactionOrAdminNote: '',
    },
    step3: {
      pages: ['首页画廊', '精选作品', '拍摄套餐', '档期联系'],
      mustHaveFeatures: ['响应式大图作品网格', '透明拍摄套餐说明', '轻量档期留言表单'],
      niceToHaveFeatures: ['暗色调沉浸氛围'],
      outOfScope: ['在线定金支付与实时日历锁单'],
      acceptanceChecklist: [
        '桌面与手机竖屏排版正常无横向溢出',
        '保留开源模板版权署名与 LICENSE',
        '网页打包构建与自动化自检全部通过',
      ],
    },
    step4: {
      visualStyle: '暗调胶片极简留白',
      colorTone: 'dark',
      templateId: opts.templateId ?? 'astro-portfolio-minimal',
      copyAssetsStatus: 'ready',
      imageAssetsStatus: 'partial',
      brandNotes: '突出作品留白与柔和暖金点缀',
    },
    step5: {
      deployPlatform: 'cloudflare_pages',
      staticZipFallback: true,
      customDomainPlan: 'buy_later',
      customDomainName: '',
      mainlandChinaAccessConcern: false,
      budgetPreference: '免费边缘托管起步',
      maintenancePreference: '按季度替换精选作品图文',
      privacyAndDataNote: '仅在访客主动提交档期咨询时收集称呼与回访方式',
    },
    step6: {
      openQuestions: [
        {
          id: 'Q1',
          question: '首期是否接入在线定金收款？',
          blocking: true,
          answer: '不做在线收款，仅通过留言表单收集意向后线下沟通。',
        },
      ],
      assumptions: [
        {
          id: 'A1',
          statement: '第一版严格聚焦纯展示型站点与留言咨询表单，不含在线支付或后台',
          confirmed: true,
        },
        {
          id: 'A2',
          statement: '默认部署至 Cloudflare Pages 并保留纯静态 ZIP 导出保底',
          confirmed: true,
        },
      ],
    },
  });

  return { repo, dataDir, ctl };
}

function rawHttpRequest(opts: {
  port: number;
  method: string;
  rawPath: string;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: opts.port,
        method: opts.method,
        path: opts.rawPath,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c as Buffer));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function isTcpPortListening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

afterEach(async () => {
  await stopAllDemoPreviewServers().catch(() => undefined);
  for (const s of activeServers.splice(0)) {
    await s.stop().catch(() => undefined);
  }
  await RecordStore.closeAll().catch(() => undefined);
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('N3A-1：未冻结规格 fail-closed 门禁与模板合规校验', () => {
  it('未冻结 docs/requirements/spec.v1.0.json 时，scaffoldNoviceSite 与 demoBootstrap 立即 fail-closed 报错且零文件副作用', async () => {
    const { repo, ctl } = await prepareApprovedProject();
    const headBefore = await G.headSha(repo);

    const stateBefore = await ctl.demoGetState();
    expect(stateBefore.initialized).toBe(false);
    expect(stateBefore.specFrozen).toBe(false);

    await expect(
      scaffoldNoviceSite({ projectRoot: repo, stage: 'demo_1_visual' }),
    ).rejects.toThrow(DemoSpecNotFrozenError);

    await expect(ctl.demoBootstrap()).rejects.toThrow(DemoSpecNotFrozenError);

    expect(await G.headSha(repo)).toBe(headBefore);
    await expect(fs.stat(path.join(repo, 'index.html'))).rejects.toThrow();
  });

  it('冻结后若开启修订重回 draft 草稿态且未重新冻结，specFrozen 立即变为 false 且 demoBootstrap fail-closed 拒绝；重新冻结 v1.1 后按新规格生效', async () => {
    const { repo, ctl } = await prepareApprovedProject();
    await ctl.freezeRequirementSpec();
    expect((await ctl.demoGetState()).specFrozen).toBe(true);

    await ctl.saveRequirementDraft({
      reopenForRevision: true,
      revisionReason: '准备调整网站名称',
      step1: { siteName: '光影瞬间摄影馆 v1.1' },
    });

    expect((await ctl.demoGetState()).specFrozen).toBe(false);
    await expect(ctl.demoBootstrap()).rejects.toThrow(DemoSpecNotFrozenError);

    const refrozen = await ctl.freezeRequirementSpec();
    expect(refrozen.frozenVersion).toBe('v1.1');
    const booted = await ctl.demoBootstrap();
    expect(booted.specVersion).toBe('v1.1');
    expect(booted.siteName).toBe('光影瞬间摄影馆 v1.1');
    expect(await fs.readFile(path.join(repo, 'index.html'), 'utf8')).toContain('光影瞬间摄影馆 v1.1');
  });

  it('spec.v1.0.json 为符号链接或篡改为非 approved / 非白名单模板时 fail-closed 拒绝', async () => {
    const repo = await makeRepo({ 'README.md': '# test\n' });
    tempDirs.push(repo);
    const outside = await makeTempDir('studio-n3a-spec-out-');
    const outsideFile = path.join(outside, 'fake-spec.json');
    await fs.writeFile(outsideFile, '{"schemaVersion":1,"status":"approved"}', 'utf8');

    await fs.mkdir(path.join(repo, 'docs', 'requirements'), { recursive: true });
    const specLink = path.join(repo, 'docs', 'requirements', 'spec.v1.0.json');
    await fs.symlink(outsideFile, specLink);

    await expect(
      scaffoldNoviceSite({ projectRoot: repo, stage: 'demo_1_visual' }),
    ).rejects.toThrow(DemoSpecNotFrozenError);

    await fs.unlink(specLink);
    await fs.writeFile(
      specLink,
      JSON.stringify({
        schemaVersion: 1,
        specVersion: 'v1.0',
        status: 'approved',
        frozenAt: '2026-12-23T00:00:00.000Z',
        chapters: {
          ch0_overview: { siteName: '测试站', siteType: 'showcase' },
          ch2_positioningAndSuccess: { oneLinePositioning: '一句话定位' },
          ch4_coreUserJourney: { contactFormEnabled: false, contactFormDelivery: '未启用' },
          ch5_pages: { pages: ['首页'] },
          ch6_featureScope: { mustHaveFeatures: ['展示'] },
          ch8_visualAndTemplate: {
            colorTone: 'light',
            template: {
              id: 'gpl-unapproved-template',
              license: 'MIT',
              author: 'Unknown',
              copyrightNotice: 'Copyright Unknown',
            },
          },
        },
      }),
      'utf8',
    );

    await expect(
      scaffoldNoviceSite({ projectRoot: repo, stage: 'demo_1_visual' }),
    ).rejects.toThrow(/模板不在受审开源模板目录中/);
  });
});

describe('N3A-2：三级 Demo 硬编码防伪诚实标签、零外网脚手架、阶段切换与同锁持久化', () => {
  it('三级 Demo 诚实标签严格硬编码且深度冻结防篡改', () => {
    expect(Object.isFrozen(DEMO_STAGE_HONESTY_MAP)).toBe(true);
    expect(Object.isFrozen(DEMO_STAGE_HONESTY_MAP.demo_1_visual)).toBe(true);
    expect(Object.isFrozen(DEMO_STAGE_HONESTY_MAP.demo_2_interactive)).toBe(true);
    expect(Object.isFrozen(DEMO_STAGE_HONESTY_MAP.demo_3_candidate)).toBe(true);

    expect(getDemoStageHonesty('demo_1_visual').honestyLabel).toBe(
      '【视觉效果稿】静态布局与移动端排版演示，不承诺真实数据连通',
    );
    expect(getDemoStageHonesty('demo_2_interactive').honestyLabel).toBe(
      '【交互演示稿】Mock 模拟数据驱动，表单提交仅暂存于本地内存沙箱，未接入持久化',
    );
    expect(getDemoStageHonesty('demo_3_candidate').honestyLabel).toBe(
      '【真实预览稿】数据去向明确，自动化验收通过后待双轨确认解锁发布',
    );
  });

  it('按冻结规格依次生成与升级 Demo 1 → Demo 2 → Demo 3：纯本地零外网依赖、保留 LICENSE 署名、记录真实 Git SHA 且 .studio/records/novice-demo/ 不污染 Git', async () => {
    const { repo, ctl } = await prepareApprovedProject({
      templateId: 'studio-brand-minimal', // Apache-2.0 模板
      contactFormEnabled: true,
    });
    await ctl.freezeRequirementSpec();

    // 1. 初始化 Demo 1（视觉效果稿：表单禁用静态态）
    const d1 = await ctl.demoBootstrap();
    expect(d1.initialized).toBe(true);
    expect(d1.specFrozen).toBe(true);
    expect(d1.currentStage).toBe('demo_1_visual');
    expect(d1.honestyMeta?.honestyLabel).toBe(
      '【视觉效果稿】静态布局与移动端排版演示，不承诺真实数据连通',
    );
    expect(d1.baselineCommitSha).toMatch(/^[a-f0-9]{40}$/);
    expect(d1.currentCommitSha).toBe(d1.baselineCommitSha);
    // 视图不包含任何宿主绝对路径
    expect(JSON.stringify(d1)).not.toContain(repo);

    const html1 = await fs.readFile(path.join(repo, 'index.html'), 'utf8');
    const css1 = await fs.readFile(path.join(repo, 'styles.css'), 'utf8');
    const js1 = await fs.readFile(path.join(repo, 'app.js'), 'utf8');
    const license1 = await fs.readFile(path.join(repo, 'LICENSE'), 'utf8');
    const pkg1 = JSON.parse(await fs.readFile(path.join(repo, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };

    expect(html1).toContain('data-demo-stage="demo_1_visual"');
    expect(html1).toContain('data-form-mode="disabled_static"');
    expect(html1).toContain('disabled');
    expect(html1).toContain('【视觉效果稿】');
    expect(html1).toContain('AI Solo Studio Contributors');
    expect(html1).not.toMatch(/<(?:script|link|img)\b[^>]*(?:src|href)\s*=\s*["']https?:\/\//i);
    expect(css1).not.toMatch(/https?:\/\//i);
    expect(js1).not.toMatch(/https?:\/\//i);
    expect(license1).toContain('Apache License');
    expect(license1).toContain('Copyright (c) 2026 AI Solo Studio Contributors');
    expect(pkg1.scripts.build).toBeTruthy();
    expect(pkg1.scripts.test).toBeTruthy();

    // 验证持久化落盘于 .studio/records/novice-demo/ 且主工作区 Git 完全干净
    const demoRecordFile = path.join(repo, '.studio', 'records', 'novice-demo', 'site-demo.json');
    const demoRecordStat = await fs.stat(demoRecordFile);
    expect(demoRecordStat.isFile()).toBe(true);
    expect(await G.isClean(repo)).toBe(true);

    // 2. 升级至 Demo 2（交互演示稿：本地内存沙箱交互态）
    const d2 = await ctl.demoBootstrap();
    expect(d2.currentStage).toBe('demo_2_interactive');
    expect(d2.honestyMeta?.honestyLabel).toBe(
      '【交互演示稿】Mock 模拟数据驱动，表单提交仅暂存于本地内存沙箱，未接入持久化',
    );
    expect(d2.baselineCommitSha).toBe(d1.baselineCommitSha);
    expect(d2.currentCommitSha).not.toBe(d1.currentCommitSha);

    const html2 = await fs.readFile(path.join(repo, 'index.html'), 'utf8');
    const js2 = await fs.readFile(path.join(repo, 'app.js'), 'utf8');
    expect(html2).toContain('data-demo-stage="demo_2_interactive"');
    expect(html2).toContain('data-form-mode="memory_sandbox"');
    expect(html2).not.toContain('aria-disabled="true"');
    expect(js2).toContain('memorySandboxSubmissions');

    // 3. 升级至 Demo 3（真实预览稿：明确表单去向提示态）
    const d3 = await ctl.demoBootstrap();
    expect(d3.currentStage).toBe('demo_3_candidate');
    expect(d3.honestyMeta?.honestyLabel).toBe(
      '【真实预览稿】数据去向明确，自动化验收通过后待双轨确认解锁发布',
    );
    const html3 = await fs.readFile(path.join(repo, 'index.html'), 'utf8');
    expect(html3).toContain('data-demo-stage="demo_3_candidate"');
    expect(html3).toContain('data-form-mode="explicit_destination"');
    expect(html3).toContain('Formspree');
    expect(d3.snapshots.length).toBeGreaterThanOrEqual(3);
    expect(await G.isClean(repo)).toBe(true);

    // 验证未启用留言表单的纯静态项目在 Demo 3 阶段不渲染活跃 <form> 表单控件
    const noFormProj = await prepareApprovedProject({ contactFormEnabled: false });
    await noFormProj.ctl.freezeRequirementSpec();
    await noFormProj.ctl.demoBootstrap('demo_3_candidate');
    const noFormHtml = await fs.readFile(path.join(noFormProj.repo, 'index.html'), 'utf8');
    expect(noFormHtml).toContain('data-contact-enabled="false"');
    expect(noFormHtml).not.toContain('<form');
  });
});

describe('N3A-3：受控本地回环预览服务防逃逸与生命周期端口释放', () => {
  it('仅监听 127.0.0.1:0、仅接受 GET/HEAD、拦截 .. 与符号链接逃逸，并在项目关闭及应用 will-quit 时可靠释放端口', async () => {
    const { repo, ctl } = await prepareApprovedProject();
    await ctl.freezeRequirementSpec();
    await ctl.demoBootstrap();

    // 在站点外构造敏感文件，并在项目内放入恶意符号链接
    const outsideDir = await makeTempDir('studio-n3a-outside-');
    const secretPath = path.join(outsideDir, 'host-secret.html');
    await fs.writeFile(secretPath, '<h1>TOP_SECRET_HOST_FILE</h1>', 'utf8');
    await fs.symlink(secretPath, path.join(repo, 'symlink-escape.html'));
    await fs.symlink(outsideDir, path.join(repo, 'symlink-subdir'));

    const preview = await ctl.demoStartPreview();
    expect(preview.active).toBe(true);
    expect(preview.port).toBeGreaterThan(0);
    expect(preview.previewOrigin).toBe(`http://127.0.0.1:${preview.port}`);

    // 正常 GET 与 HEAD 请求
    const getHome = await rawHttpRequest({ port: preview.port!, method: 'GET', rawPath: '/' });
    expect(getHome.status).toBe(200);
    expect(getHome.headers['x-content-type-options']).toBe('nosniff');
    expect(getHome.headers['content-security-policy']).toContain("connect-src 'none'");
    expect(getHome.headers['content-security-policy']).toContain("frame-ancestors 'self' file:");
    expect(getHome.body).toContain('光影瞬间摄影馆');

    // 硬链接文件与伪造非回环 Host 头（DNS Rebinding）均必须 403 拒绝
    const hardlinkTarget = path.join(repo, 'hardlinked-index.html');
    await fs.link(path.join(repo, 'index.html'), hardlinkTarget);
    const hardlinkRes = await rawHttpRequest({
      port: preview.port!,
      method: 'GET',
      rawPath: '/hardlinked-index.html',
    });
    expect(hardlinkRes.status).toBe(403);
    await fs.unlink(hardlinkTarget);

    const dnsRebindRes = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: preview.port!,
          method: 'GET',
          path: '/',
          headers: { Host: 'evil-rebind.example.com' },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(dnsRebindRes).toBe(403);

    const headCss = await rawHttpRequest({
      port: preview.port!,
      method: 'HEAD',
      rawPath: '/styles.css',
    });
    expect(headCss.status).toBe(200);
    expect(headCss.body).toBe('');

    const getLicense = await rawHttpRequest({
      port: preview.port!,
      method: 'GET',
      rawPath: '/LICENSE',
    });
    expect(getLicense.status).toBe(200);
    expect(getLicense.body).toContain('MIT License');

    // 非 GET/HEAD 请求一律 405
    const postRes = await rawHttpRequest({ port: preview.port!, method: 'POST', rawPath: '/' });
    expect(postRes.status).toBe(405);

    // 路径逃逸、符号链接、隐藏目录与工程配置请求全部 403 且零宿主路径泄露
    for (const evilPath of [
      '/../host-secret.html',
      '/%2e%2e/host-secret.html',
      '/symlink-escape.html',
      '/symlink-subdir/host-secret.html',
      '/.git/HEAD',
      '/.studio/records/novice-demo/site-demo.json',
      '/docs/requirements/spec.v1.0.json',
      '/package.json',
      '/scripts/build-site.mjs',
    ]) {
      const blocked = await rawHttpRequest({
        port: preview.port!,
        method: 'GET',
        rawPath: evilPath,
      });
      expect(blocked.status, evilPath).toBe(403);
      expect(blocked.body, evilPath).not.toContain('TOP_SECRET_HOST_FILE');
      expect(blocked.body, evilPath).not.toContain(repo);
      expect(blocked.body, evilPath).not.toContain(outsideDir);
    }

    // 清理恶意未跟踪符号链接，验证项目关闭（OpenProjectManager.close）自动释放预览监听端口
    await fs.unlink(path.join(repo, 'symlink-escape.html'));
    await fs.unlink(path.join(repo, 'symlink-subdir'));

    const firstPort = preview.port!;
    expect(await isTcpPortListening(firstPort)).toBe(true);

    const openMgr = new OpenProjectManager<RecordStore>();
    const rs = await ctl.openRecordStore();
    openMgr.open({
      id: 'proj-n3a-1',
      path: repo,
      controller: ctl,
      recordStore: rs,
    });
    const closed = await openMgr.close('proj-n3a-1');
    expect(closed.ok).toBe(true);
    expect(await isTcpPortListening(firstPort)).toBe(false);

    // 验证 lifecycle.ts 的 createWillQuitHandler 关闭钩子可靠释放所有活跃预览服务端口
    const reg = new DemoPreviewRegistry();
    const s2 = await reg.startForProject(repo);
    expect(s2.port).toBeGreaterThan(0);
    expect(await isTcpPortListening(s2.port!)).toBe(true);

    let quitCalled = false;
    const willQuit = createWillQuitHandler({
      stopPreviewServers: () => reg.stopAll(),
      closeAll: async () => undefined,
      quit: () => {
        quitCalled = true;
      },
      scheduleQuit: (fn) => fn(),
    });
    willQuit.handleWillQuit({ preventDefault: () => undefined });
    await new Promise((r) => setTimeout(r, 30));
    expect(quitCalled).toBe(true);
    expect(reg.activeCount).toBe(0);
    expect(await isTcpPortListening(s2.port!)).toBe(false);
  });
});

describe('N3A-4：视觉批注确定性转译、复用 TaskController.createTask 与保存后真实 SHA 对账', () => {
  it('确定性生成结构化修改需求，委托 TaskController.createTask 在独立 worktree 施工，保存后自动绑定 resolvedCommitSha 与快照', async () => {
    let updatedHtmlInWorktree = '';
    const { repo, ctl } = await prepareApprovedProject({
      executorFactory: () =>
        new FakeExecutor([
          {
            do: 'write',
            path: 'index.html',
            content: updatedHtmlInWorktree,
          },
          { do: 'say', text: '已将首页主标题修改为「光影纪实摄影工坊」。' },
          { do: 'exit', code: 0 },
        ]),
    });

    await ctl.freezeRequirementSpec();
    const d1 = await ctl.demoBootstrap();
    const origHtml = await fs.readFile(path.join(repo, 'index.html'), 'utf8');
    updatedHtmlInWorktree = origHtml.replace(
      '<h1 class="hero-title">光影瞬间摄影馆</h1>',
      '<h1 class="hero-title">光影纪实摄影工坊</h1>',
    );

    // 验证确定性转译函数字节级一致且拒绝系统路径/外链
    const reqA = formatVisualAnnotationTaskRequest(
      {
        id: 'ann-fixed-01',
        demoStage: 'demo_1_visual',
        pagePath: '/',
        selector: 'header h1.hero-title',
        elementText: '光影瞬间摄影馆',
        boundingBox: { x: 120, y: 180, width: 420, height: 56 },
        comment: '把大标题改成「光影纪实摄影工坊」',
      },
      { siteName: '光影瞬间摄影馆' },
    );
    const reqB = formatVisualAnnotationTaskRequest(
      {
        id: 'ann-fixed-01',
        demoStage: 'demo_1_visual',
        pagePath: '/',
        selector: 'header h1.hero-title',
        elementText: '光影瞬间摄影馆',
        boundingBox: { x: 120, y: 180, width: 420, height: 56 },
        comment: '把大标题改成「光影纪实摄影工坊」',
      },
      { siteName: '光影瞬间摄影馆' },
    );
    expect(reqA).toBe(reqB);
    expect(reqA).toContain('header h1.hero-title');
    expect(reqA).toContain('光影纪实摄影工坊');

    await expect(
      ctl.demoSubmitAnnotation({
        route: 'https://evil.example.com/inject',
        selector: 'h1',
        boundingBox: { x: 0, y: 0, width: 10, height: 10 },
        comment: '非法外链路径',
      }),
    ).rejects.toThrow(/批注页面位置无效/);

    // 提交视觉批注 → 自动复用 TaskController.createTask 创建标准任务
    const submitted = await ctl.demoSubmitAnnotation({
      route: '/',
      selector: 'header h1.hero-title',
      elementText: '光影瞬间摄影馆',
      boundingBox: { x: 120, y: 180, width: 420, height: 56 },
      comment: '把首页大标题改成「光影纪实摄影工坊」',
    });

    expect(submitted.annotation.linkedTaskId).toBe(submitted.task.id);
    expect(submitted.annotation.resolvedCommitSha).toBeNull();
    expect(submitted.annotation.pagePath).toBe('/');
    const listedTasks = await ctl.list();
    expect(listedTasks.tasks.map((t) => t.id)).toContain(submitted.task.id);

    // 驱动该任务走现有隔离 Git worktree 施工 → 验收 → 保存主干闭环
    await ctl.skipDiscussion(submitted.task.id);
    await ctl.savePlan(submitted.task.id, {
      goal: '修改首页大标题',
      criteria: ['首页大标题已更新为光影纪实摄影工坊'],
      mode: 'standard',
      network: false,
    });
    await ctl.start(submitted.task.id, false);

    let accView = await ctl.getAcceptanceView(submitted.task.id);
    for (let i = 0; i < 200 && (accView.state !== 'reviewing' || accView.busy); i++) {
      await new Promise((r) => setTimeout(r, 25));
      accView = await ctl.getAcceptanceView(submitted.task.id);
    }
    expect(accView.state).toBe('reviewing');

    // 主项目在任务尚未保存前仍保持原样（证明真正走了隔离 worktree 施工）
    expect(await fs.readFile(path.join(repo, 'index.html'), 'utf8')).toContain('光影瞬间摄影馆');

    accView = (await ctl.skipPreview(submitted.task.id, accView.version)).view;
    for (const c of accView.criteria) {
      accView = (await ctl.confirmCriterion(submitted.task.id, c.id, accView.version)).view;
    }
    if (accView.overall.needed) {
      accView = (await ctl.confirmOverall(submitted.task.id, accView.version)).view;
    }
    // 静态站测试脚本为纯 Node（非 Vitest），主线保存门禁诚实要求确认未获结构化测试框架报告后合入
    const saveFirst = await ctl.saveTask(submitted.task.id, accView.version);
    if (!saveFirst.ok) {
      const saveConfirmed = await ctl.saveUncheckedTask(submitted.task.id, saveFirst.view.version);
      expect(saveConfirmed.ok).toBe(true);
    }

    expect(await fs.readFile(path.join(repo, 'index.html'), 'utf8')).toContain('光影纪实摄影工坊');

    // 读取 Demo 状态：自动对账回填真实 mergeCommit SHA 与绑定批注 ID 的前后对比快照
    const afterSaveState = await ctl.demoGetState();
    const resolvedAnn = afterSaveState.annotations.find((a) => a.id === submitted.annotation.id)!;
    expect(resolvedAnn.resolvedCommitSha).toMatch(/^[a-f0-9]{40}$/);
    expect(resolvedAnn.resolvedCommitSha).not.toBe(d1.currentCommitSha);

    const linkedSnap = afterSaveState.snapshots.find((s) =>
      s.annotationIds.includes(submitted.annotation.id),
    );
    expect(linkedSnap).toBeDefined();
    expect(linkedSnap!.beforeCommitSha).toBe(d1.currentCommitSha);
    expect(linkedSnap!.afterCommitSha).toBe(resolvedAnn.resolvedCommitSha);
    expect(linkedSnap!.changedFiles).toContain('index.html');

    // P1-2 回归：在 Demo 1 保存过视觉批注定制后升级至 Demo 2 与 Demo 3，必须完整保留已定制的主标题，不得静默抹平
    const upgradedD2 = await ctl.demoBootstrap();
    expect(upgradedD2.currentStage).toBe('demo_2_interactive');
    const upgradedHtml2 = await fs.readFile(path.join(repo, 'index.html'), 'utf8');
    expect(upgradedHtml2).toContain('光影纪实摄影工坊');
    expect(upgradedHtml2).toContain('data-demo-stage="demo_2_interactive"');
    expect(upgradedHtml2).toContain('data-form-mode="memory_sandbox"');
  });
});

describe('N3A-5：Commit 绑定对比快照防伪与安全无损回滚', () => {
  it('拒绝脱离真实 40 位 Git SHA 的虚假快照、拦截跨仓/伪造 beforeCommitSha，并支持无损回退上一版', async () => {
    expect(() =>
      createDemoDiffSnapshot({
        demoStage: 'demo_1_visual',
        beforeCommitSha: 'fake-sha-1',
        afterCommitSha: 'fake-sha-2',
        changedFiles: ['index.html'],
        summary: '伪造快照',
      }),
    ).toThrow(/40 位 Git Commit SHA/);

    const sameSha = 'a'.repeat(40);
    expect(() =>
      createDemoDiffSnapshot({
        demoStage: 'demo_1_visual',
        beforeCommitSha: sameSha,
        afterCommitSha: sameSha,
        changedFiles: ['index.html'],
        summary: '无差异快照',
      }),
    ).toThrow(/相同/);

    const { repo, ctl } = await prepareApprovedProject();
    await ctl.freezeRequirementSpec();
    const d1 = await ctl.demoBootstrap('demo_1_visual');
    const d2 = await ctl.demoBootstrap('demo_2_interactive');

    const upgradeSnap = d2.snapshots.find(
      (s) => s.beforeCommitSha === d1.currentCommitSha && s.afterCommitSha === d2.currentCommitSha,
    );
    expect(upgradeSnap).toBeDefined();

    // 伪造不属于当前项目快照记录的任意 40 位 SHA 必须被拦截
    const forgedSha = crypto.randomBytes(20).toString('hex');
    await expect(ctl.demoRevertSnapshot(forgedSha)).rejects.toThrow(DemoRevertForbiddenError);

    // 合法回退至 Demo 1 的 beforeCommitSha：无损前向提交恢复文件与阶段状态，保留历史提交不丢失
    const reverted = await ctl.demoRevertSnapshot(upgradeSnap!.id);
    expect(reverted.revertedToBeforeSha).toBe(d1.currentCommitSha);
    expect(reverted.state.currentStage).toBe('demo_1_visual');
    expect(reverted.newHeadCommitSha).toMatch(/^[a-f0-9]{40}$/);
    expect(await G.isAncestor(repo, d2.currentCommitSha!, reverted.newHeadCommitSha)).toBe(true);

    const restoredHtml = await fs.readFile(path.join(repo, 'index.html'), 'utf8');
    expect(restoredHtml).toContain('data-demo-stage="demo_1_visual"');
    expect(restoredHtml).toContain('data-form-mode="disabled_static"');
  });
});

describe('N3A-6：双轨阶段验收、机器失败锁死发布与白话转译器', () => {
  const ALL_USER_CONFIRMED = {
    layoutResponsive: true,
    coreFlow: true,
    copyAndAssets: true,
    annotationsResolved: true,
  } as const;

  it('沙箱不可用、构建失败、A11y 缺失或硬编码密钥时一律锁死 publishUnlocked=false，且白话转译零堆栈零明文', async () => {
    // 1. 无可用沙箱运行器时绝不宿主直跑，机器轨道失败并锁死发布
    const noSandbox = await prepareApprovedProject({ withSandbox: false });
    await noSandbox.ctl.freezeRequirementSpec();
    const noSbDemo = await noSandbox.ctl.demoBootstrap('demo_3_candidate');
    const noSbAcc = await noSandbox.ctl.demoRunAcceptance({
      expectedCommitSha: noSbDemo.currentCommitSha, expectedStage: 'demo_3_candidate',
      userConfirmations: ALL_USER_CONFIRMED,
    });
    expect(noSbAcc.acceptance.machineTrack.status).toBe('failed');
    expect(noSbAcc.acceptance.userTrack.status).toBe('passed');
    expect(noSbAcc.acceptance.publishUnlocked).toBe(false);
    expect(noSbAcc.acceptance.machineTrack.diagnostics[0]?.plainReason).toContain('安全隔离检查环境');

    // 2. 有受限沙箱运行器的完整双轨验收与破坏性注入探针
    const { repo, ctl } = await prepareApprovedProject({
      withSandbox: true,
      contactFormEnabled: true,
    });
    await ctl.freezeRequirementSpec();
    await ctl.demoBootstrap('demo_3_candidate');

    const cleanHtml = await fs.readFile(path.join(repo, 'index.html'), 'utf8');
    const cleanJs = await fs.readFile(path.join(repo, 'app.js'), 'utf8');

    // 2a. 注入缺失 <html lang>、缺失 <img alt> 与无标签 <input> + 硬编码 API Key
    const badSecret = ['sk-proj', 'ABCDEF1234567890abcdef1234567890'].join('-');
    const brokenA11yHtml = cleanHtml
      .replace('lang="zh-CN"', '')
      .replace(/alt="[^"]*"/, '')
      .replace('</form>', '<input type="text" name="unlabeledField" /></form>');
    await fs.writeFile(path.join(repo, 'index.html'), brokenA11yHtml, 'utf8');
    await fs.writeFile(
      path.join(repo, 'app.js'),
      `${cleanJs}\nconst leakedToken = "${badSecret}";\n`,
      'utf8',
    );

    await expect(ctl.demoRunAcceptance({
      expectedCommitSha: await G.headSha(repo), expectedStage: 'demo_3_candidate',
      userConfirmations: ALL_USER_CONFIRMED,
    })).rejects.toThrow(/未保存改动/);
    const failedAcc = await ctl.demoRunAcceptance({ mode: 'machine_only' });
    expect(failedAcc.acceptance.machineTrack.status).toBe('failed');
    expect(failedAcc.acceptance.publishUnlocked).toBe(false);

    const diagCodes = failedAcc.acceptance.machineTrack.diagnostics.map((d) => d.code);
    expect(diagCodes).toContain('missing_html_lang');
    expect(diagCodes).toContain('missing_img_alt');
    expect(diagCodes).toContain('missing_form_label');
    expect(diagCodes).toContain('hardcoded_ai_api_key');

    // 确保诊断信息无堆栈、无项目宿主路径、无密钥明文
    const serializedFailed = JSON.stringify(failedAcc);
    expect(serializedFailed).not.toContain(badSecret);
    expect(serializedFailed).not.toContain(repo);
    expect(serializedFailed).not.toMatch(/\bat\s+\w+\s+\(/);

    // 2b. 测试白话转译器对含堆栈的构建异常脱敏能力
    const buildDiag = translateFailureToPlainLanguage({
      category: 'build',
      code: 'build_failed',
      exitCode: 1,
      rawOutput: `SyntaxError: Unexpected token '}'\n    at compileSource (${repo}/scripts/build-site.mjs:14:9)\n    at node:internal/modules/esm/loader:102:5`,
      fileHint: 'app.js',
    });
    expect(buildDiag.code).toBe('build_syntax_error');
    expect(buildDiag.plainReason).toContain('代码格式问题');
    expect(buildDiag.plainReason).not.toContain('SyntaxError');
    expect(buildDiag.plainReason).not.toContain(repo);
    expect(buildDiag.plainSuggestion).toBeTruthy();

    // 2c. 恢复合规网页产物：机器轨道 4/4 全绿，但用户轨道仅勾选 3 项时仍锁定发布
    await fs.writeFile(path.join(repo, 'index.html'), cleanHtml, 'utf8');
    await fs.writeFile(path.join(repo, 'app.js'), cleanJs, 'utf8');

    const partialUserAcc = await ctl.demoRunAcceptance({
      expectedCommitSha: await G.headSha(repo), expectedStage: 'demo_3_candidate',
      userConfirmations: {
        layoutResponsive: true,
        coreFlow: true,
        copyAndAssets: true,
        annotationsResolved: false,
      },
    });
    expect(partialUserAcc.acceptance.machineTrack.status).toBe('passed');
    expect(partialUserAcc.acceptance.userTrack.status).toBe('pending');
    expect(partialUserAcc.acceptance.userTrack.contactFormHonestyReminder).toBe(
      CONTACT_FORM_EMAIL_HONESTY_REMINDER,
    );
    expect(partialUserAcc.acceptance.publishUnlocked).toBe(false);

    // 2d. 用户轨道 4 项全部确认 + 机器轨道全部通过 → 解锁发布
    const unlockedAcc = await ctl.demoRunAcceptance({
      expectedCommitSha: await G.headSha(repo), expectedStage: 'demo_3_candidate',
      userConfirmations: ALL_USER_CONFIRMED,
    });
    expect(unlockedAcc.acceptance.machineTrack.status).toBe('passed');
    expect(unlockedAcc.acceptance.userTrack.status).toBe('passed');
    expect(unlockedAcc.acceptance.publishUnlocked).toBe(true);
    expect(unlockedAcc.acceptance.lockReason).toBeNull();

    // 2e. 一旦仓库产生新的代码提交或工作区未提交脏改动，旧的机器验收结果自动失效并重新锁死发布
    await fs.writeFile(path.join(repo, 'app.js'), `${cleanJs}\n// uncommitted edit\n`, 'utf8');
    const dirtyState = await ctl.demoGetState();
    expect(dirtyState.acceptance.machineTrack.status).toBe('not_run');
    expect(dirtyState.acceptance.publishUnlocked).toBe(false);
    await fs.writeFile(path.join(repo, 'app.js'), cleanJs, 'utf8');

    // 2f. P0-1 反向探针：若篡改 scripts/test-site.mjs 为无检查直接退出 0（或篡改 package.json 脚本）并提交，必须被受控脚本哈希门禁拦截
    await fs.writeFile(path.join(repo, 'scripts', 'test-site.mjs'), 'process.exit(0);\n', 'utf8');
    await G.commitPaths(repo, ['scripts/test-site.mjs'], 'test: tamper test-site script');
    const tamperedAcc = await ctl.demoRunAcceptance({
      expectedCommitSha: await G.headSha(repo), expectedStage: 'demo_3_candidate',
      userConfirmations: ALL_USER_CONFIRMED,
    });
    expect(tamperedAcc.acceptance.machineTrack.status).toBe('failed');
    expect(tamperedAcc.acceptance.publishUnlocked).toBe(false);
    expect(tamperedAcc.acceptance.machineTrack.diagnostics.map((d) => d.code)).toContain(
      'tests_unverified',
    );
  });

  it('Demo 1 与 Demo 2 演示阶段即使检查脚本通过也不得解锁正式发布（P1-5）', async () => {
    const { ctl } = await prepareApprovedProject({ withSandbox: true });
    await ctl.freezeRequirementSpec();
    const demo1 = await ctl.demoBootstrap('demo_1_visual');
    const acc1 = await ctl.demoRunAcceptance({
      expectedCommitSha: demo1.currentCommitSha, expectedStage: 'demo_1_visual', userConfirmations: ALL_USER_CONFIRMED,
    });
    expect(acc1.acceptance.machineTrack.status).toBe('failed');
    expect(acc1.acceptance.publishUnlocked).toBe(false);
    expect(acc1.acceptance.machineTrack.diagnostics.map((d) => d.code)).toContain(
      'stage_not_release_candidate',
    );
  });

  it('纯函数 inspectHtmlAccessibility 与 scanContentForSecrets 覆盖正向与反向边界（含 data-alt / data-lang 伪造属性防绕过）', () => {
    const validHtml = `<!doctype html><html lang="zh-CN"><body><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="封面" /><form><label for="f1">姓名</label><input id="f1" type="text" /><label>邮箱<input type="email" /></label><input type="submit" value="发送" /></form></body></html>`;
    expect(inspectHtmlAccessibility(validHtml, 'index.html')).toEqual([]);

    const spoofedAttrHtml = `<!doctype html><html data-lang="zh-CN"><body><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-alt="伪造" /></body></html>`;
    const spoofIssues = inspectHtmlAccessibility(spoofedAttrHtml, 'index.html').map((i) => i.code);
    expect(spoofIssues).toContain('missing_html_lang');
    expect(spoofIssues).toContain('missing_img_alt');

    const pemHeader = ['-----BEGIN RSA', 'PRIVATE KEY-----'].join(' ');
    expect(scanContentForSecrets(pemHeader, 'key.txt')).toEqual([
      { code: 'hardcoded_private_key', file: 'key.txt' },
    ]);
  });
});
