import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import * as endpoints from '../src/core/novice/contact-endpoint.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildDisclosure, DisclosureStore } from '../src/core/app/disclosure.js';
import { OpenProjectManager } from '../src/core/app/open-projects.js';
import { TaskPrefs } from '../src/core/app/prefs.js';
import type { SecretVault } from '../src/core/app/secret-vault.js';
import { TaskController } from '../src/core/app/task-controller.js';
import { FakeExecutor } from '../src/core/executor/adapters/fake.js';
import * as G from '../src/core/git/git.js';
import {
  CloudflareDeploymentFailedError,
  CloudflareDeploymentPendingError,
  CloudflarePagesClient,
  CloudflarePagesConfigStore,
  inspectDeterministicZip,
  PublishForbiddenError,
} from '../src/core/novice/index.js';
import { RecordStore } from '../src/core/persistence/index.js';
import { makeRepo, testSandboxRunner } from './helpers.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function makeFakeVault(): SecretVault {
  return {
    async isAvailable() {
      return { ok: true };
    },
    async encrypt(plaintext: string) {
      return Buffer.from(`enc::${plaintext}`, 'utf8').toString('base64');
    },
    async decrypt(cipherB64: string) {
      const raw = Buffer.from(cipherB64, 'base64').toString('utf8');
      if (!raw.startsWith('enc::')) throw new Error('bad cipher');
      return raw.slice(5);
    },
  };
}

const TEST_ACCOUNT_ID = '0123456789abcdef0123456789abcdef';
const TEST_CF_TOKEN = 'cf_secret_token_9876543210abcdef_live';
const TEST_UPLOAD_JWT = 'eyJhbGciOiJIUzI1NiJ9.mock_upload_jwt_payload.sig9876543210';

async function preparePublishProject(opts: {
  contactFormEnabled?: boolean;
  contactFormDelivery?: string;
  globalProjectName?: string;
  pickZipSavePath?: (suggested: string) => Promise<string | null>;
  cloudflareClient?: CloudflarePagesClient;
} = {}) {
  const repo = await makeRepo({ 'README.md': '# publish audit seed\n' });
  tempDirs.push(repo);
  const dataDir = await makeTempDir('audit-b2-data-');
  const disclosure = new DisclosureStore(dataDir);
  await disclosure.accept(buildDisclosure({ codexInstalled: true, devPersonalClaude: false }));
  const cfStore = new CloudflarePagesConfigStore(dataDir, makeFakeVault());
  await cfStore.saveConfig({
    accountId: TEST_ACCOUNT_ID,
    projectName: opts.globalProjectName ?? 'global-demo',
    token: TEST_CF_TOKEN,
  });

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
    prefs: new TaskPrefs(dataDir),
  });

  const contactFormEnabled = opts.contactFormEnabled ?? true;
  await ctl.saveRequirementDraft({
    currentStep: 6,
    step1: {
      siteName: '审计测试摄影站',
      oneLinePositioning: '展示人像摄影作品并提供真实留言咨询入口',
      siteType: 'portfolio',
      coreGoals: ['展示作品集'],
      targetVisitors: '潜在摄影客户',
      successCriteria: '访问顺畅且留言真实可达',
    },
    step2: {
      visitorRoles: ['客户'],
      primaryDevices: ['mobile', 'desktop'],
      coreUserJourney: '首页浏览 -> 填写留言咨询',
      contactFormEnabled,
      contactFormDelivery:
        opts.contactFormDelivery ??
        (contactFormEnabled ? 'Formspree 网关（https://formspree.io/f/mauditdemo）' : ''),
      involvesTransactionsOrAdmin: false,
      transactionOrAdminNote: '',
    },
    step3: {
      pages: ['首页', '作品', '联系'],
      mustHaveFeatures: ['作品画廊', '留言表单'],
      niceToHaveFeatures: [],
      outOfScope: ['在线支付'],
      acceptanceChecklist: ['排版正常'],
    },
    step4: {
      visualStyle: '暗调极简',
      colorTone: 'dark',
      templateId: 'astro-portfolio-minimal',
      copyAssetsStatus: 'ready',
      imageAssetsStatus: 'ready',
      brandNotes: '',
    },
    step5: {
      deployPlatform: 'cloudflare_pages',
      staticZipFallback: true,
      customDomainPlan: 'buy_later',
      customDomainName: '',
      mainlandChinaAccessConcern: false,
      budgetPreference: '免费起步',
      maintenancePreference: '按季更新',
      privacyAndDataNote: '仅用于回复访客咨询',
    },
    step6: {
      openQuestions: [],
      assumptions: [{ id: 'A1', statement: '纯展示站 + 外部表单网关', confirmed: true }],
    },
  });
  // 只在构造历史冻结记录时模拟旧向导，发布检查始终走真实校验器。
  const legacy = opts.contactFormDelivery && !opts.contactFormDelivery.includes('https://')
    ? vi.spyOn(endpoints, 'extractValidContactFormEndpoint').mockReturnValue('https://formspree.io/f/legacy')
    : null;
  try {
    await ctl.freezeRequirementSpec();
  } finally {
    legacy?.mockRestore();
  }
  await ctl.demoBootstrap({ stage: 'demo_3_candidate' });
  const acc = await ctl.demoRunAcceptance({
    expectedCommitSha: await G.headSha(repo), expectedStage: 'demo_3_candidate',
    userConfirmations: {
      layoutResponsive: true,
      coreFlow: true,
      copyAndAssets: true,
      annotationsResolved: true,
    },
  });
  expect(acc.acceptance.publishUnlocked).toBe(true);
  return { repo, dataDir, ctl, cfStore };
}

function createCfMockFetch(opts: {
  initialStatus?: string;
  initialStageName?: string;
  pollSequence?: { name?: string; status?: string }[];
  onDeployCreate?: (projectName: string, manifestKeys: string[]) => Promise<void> | void;
}) {
  let pollIdx = 0;
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();

    if (method === 'GET' && /\/pages\/projects\/[^/]+$/.test(url)) {
      const name = url.split('/').pop()!;
      return new Response(
        JSON.stringify({ success: true, result: { name, subdomain: `${name}.pages.dev` } }),
        { status: 200 },
      );
    }
    if (method === 'GET' && url.endsWith('/upload-token')) {
      return new Response(JSON.stringify({ success: true, result: { jwt: TEST_UPLOAD_JWT } }), {
        status: 200,
      });
    }
    if (method === 'POST' && url.endsWith('/pages/assets/check-missing')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { hashes: string[] };
      return new Response(JSON.stringify({ success: true, result: body.hashes }), { status: 200 });
    }
    if (method === 'POST' && url.endsWith('/pages/assets/upload')) {
      return new Response(JSON.stringify({ success: true, result: null }), { status: 200 });
    }
    if (method === 'POST' && url.endsWith('/pages/assets/upsert-hashes')) {
      return new Response(JSON.stringify({ success: true, result: true }), { status: 200 });
    }
    if (method === 'POST' && /\/pages\/projects\/([^/]+)\/deployments$/.test(url)) {
      const m = /\/pages\/projects\/([^/]+)\/deployments$/.exec(url)!;
      const projName = m[1]!;
      const form = init?.body as FormData;
      const manifestRaw = String(form.get('manifest') ?? '{}');
      const manifestKeys = Object.keys(JSON.parse(manifestRaw) as Record<string, string>);
      if (opts.onDeployCreate) await opts.onDeployCreate(projName, manifestKeys);
      return new Response(
        JSON.stringify({
          success: true,
          result: {
            id: 'cf-deploy-audit-01',
            url: `https://cf-deploy-audit-01.${projName}.pages.dev`,
            latest_stage: {
              name: opts.initialStageName ?? 'deploy',
              status: opts.initialStatus ?? 'success',
            },
          },
        }),
        { status: 200 },
      );
    }
    if (method === 'GET' && /\/deployments\/cf-deploy-audit-01$/.test(url)) {
      const next = opts.pollSequence?.[Math.min(pollIdx, (opts.pollSequence?.length ?? 1) - 1)] ?? {
        name: opts.initialStageName ?? 'deploy',
        status: opts.initialStatus ?? 'active',
      };
      pollIdx += 1;
      return new Response(
        JSON.stringify({
          success: true,
          result: {
            id: 'cf-deploy-audit-01',
            url: 'https://cf-deploy-audit-01.global-demo.pages.dev',
            latest_stage: next,
          },
        }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({ success: false }), { status: 400 });
  }) as unknown as typeof fetch;
}

afterEach(async () => {
  await RecordStore.closeAll().catch(() => undefined);
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('审计第二批 #04：发布包严禁夹带 .gitignore 忽略文件与私人草稿', () => {
  it('存在 .gitignore 忽略的 drafts/internal.txt 时，ZIP 与 Cloudflare 部署清单均彻底排除该文件', async () => {
    const outDir = await makeTempDir('audit-b2-zip-');
    const zipPath = path.join(outDir, 'clean-release.zip');
    let uploadedManifestKeys: string[] = [];

    const { repo, ctl } = await preparePublishProject({
      pickZipSavePath: async () => zipPath,
      cloudflareClient: new CloudflarePagesClient({
        fetchFn: createCfMockFetch({
          onDeployCreate: (_proj, keys) => {
            uploadedManifestKeys = keys;
          },
        }),
        pollIntervalMs: 0,
        maxPollAttempts: 2,
      }),
    });

    // 在 .gitignore 追加 drafts/ 并创建私人草稿文件
    const origGitignore = await fs.readFile(path.join(repo, '.gitignore'), 'utf8');
    await fs.writeFile(path.join(repo, '.gitignore'), `${origGitignore}\ndrafts/\n`, 'utf8');
    await G.commitPaths(repo, ['.gitignore'], 'ignore drafts directory');
    await ctl.demoRunAcceptance({
      expectedCommitSha: await G.headSha(repo), expectedStage: 'demo_3_candidate',
      userConfirmations: {
        layoutResponsive: true,
        coreFlow: true,
        copyAndAssets: true,
        annotationsResolved: true,
      },
    });
    await fs.mkdir(path.join(repo, 'drafts'), { recursive: true });
    await fs.writeFile(path.join(repo, 'drafts', 'internal.txt'), 'PRIVATE DRAFT DO NOT PUBLISH', 'utf8');
    await fs.writeFile(path.join(repo, 'drafts', 'secret.html'), '<h1>PRIVATE</h1>', 'utf8');

    expect(await G.isClean(repo)).toBe(true);

    const exported = await ctl.publishExportStaticZip();
    expect(exported.cancelled).toBe(false);
    const entries = inspectDeterministicZip(await fs.readFile(zipPath));
    const names = entries.map((e) => e.relativePath);
    expect(names).toContain('index.html');
    expect(names).not.toContain('drafts/internal.txt');
    expect(names).not.toContain('drafts/secret.html');

    await ctl.publishDeployCloudflare({
      confirmDeploy: true,
      expectedAccountId: TEST_ACCOUNT_ID, expectedCommitSha: await G.headSha(repo),
      projectName: 'global-demo',
      expectedProjectName: 'global-demo',
    });
    expect(uploadedManifestKeys).toContain('/index.html');
    expect(uploadedManifestKeys).not.toContain('/drafts/internal.txt');
    expect(uploadedManifestKeys).not.toContain('/drafts/secret.html');
  }, 60_000);
});

describe('审计第二批 #05：正式发布留言表单真实投递与未配置网关时阻断发布', () => {
  it('启用留言表单但仅填纯文字说明（无真实 HTTPS 端点）时，Pre-flight 与导出/部署全部阻断', async () => {
    const outDir = await makeTempDir('audit-b2-noform-');
    const { ctl } = await preparePublishProject({
      contactFormEnabled: true,
      contactFormDelivery: '通过 Formspree 转发至摄影师邮箱 studio@example.com',
      pickZipSavePath: async () => path.join(outDir, 'blocked.zip'),
    });

    const pf = await ctl.publishRunPreflight();
    expect(pf.preflight.status).toBe('blocked');
    const formItem = pf.preflight.items.find((i) => i.category === 'contact_form');
    expect(formItem?.status).toBe('failed');
    expect(formItem?.code).toBe('contact_form_endpoint_missing');
    await expect(ctl.publishExportStaticZip()).rejects.toThrow(PublishForbiddenError);
  }, 60_000);

  it('从正式 ZIP 取出 app.js 在模拟页面中提交留言：失败时保留输入不清空，200 成功时发出真实 POST 并清空表单', async () => {
    const outDir = await makeTempDir('audit-b2-formrun-');
    const zipPath = path.join(outDir, 'form-live.zip');
    const { ctl } = await preparePublishProject({
      contactFormEnabled: true,
      contactFormDelivery: 'Formspree 网关（https://formspree.io/f/mphototest）',
      pickZipSavePath: async () => zipPath,
    });

    const exported = await ctl.publishExportStaticZip();
    expect(exported.cancelled).toBe(false);
    const entries = inspectDeterministicZip(await fs.readFile(zipPath));
    const html = entries.find((e) => e.relativePath === 'index.html')!.content.toString('utf8');
    const appJs = entries.find((e) => e.relativePath === 'app.js')!.content.toString('utf8');

    expect(html).toContain('action="https://formspree.io/f/mphototest"');
    expect(html).toContain('method="POST"');

    // 在隔离 VM 中运行最终 ZIP 中的 app.js，实测成功与失败两种投递路径
    const inputs = {
      'visitor-name': { value: '林先生' },
      'visitor-contact': { value: 'lin@example.com' },
      'visitor-message': { value: '预约下周人像拍摄' },
    };
    const feedback = { textContent: '' };
    const submitBtn = { disabled: false };
    let resetCount = 0;
    let submitHandler: ((ev: { preventDefault(): void }) => void) | undefined;
    const form = {
      addEventListener(type: string, fn: (ev: { preventDefault(): void }) => void) {
        if (type === 'submit') submitHandler = fn;
      },
      getAttribute(attr: string) {
        if (attr === 'data-delivery-endpoint' || attr === 'action') {
          return 'https://formspree.io/f/mphototest';
        }
        return null;
      },
      reset() {
        resetCount += 1;
        inputs['visitor-name'].value = '';
        inputs['visitor-contact'].value = '';
        inputs['visitor-message'].value = '';
      },
    };
    const elements: Record<string, unknown> = {
      'studio-contact-form': form,
      'form-feedback': feedback,
      'contact-submit-btn': submitBtn,
      ...inputs,
    };

    const fetchCalls: { url: string; init: RequestInit }[] = [];
    let nextResponse: { ok: boolean; status: number } | 'reject' = { ok: false, status: 500 };

    const sandbox = {
      document: {
        getElementById: (id: string) => elements[id] ?? null,
      },
      fetch: async (url: string, init: RequestInit) => {
        fetchCalls.push({ url, init });
        if (nextResponse === 'reject') throw new Error('network down');
        return nextResponse;
      },
      Promise,
    };

    vm.runInNewContext(appJs, sandbox);
    expect(submitHandler).toBeDefined();

    // 1. 服务端返回 500 失败 -> 发出 1 次 POST，用户输入完整保留（不清空）
    submitHandler!({ preventDefault() {} });
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]!.url).toBe('https://formspree.io/f/mphototest');
    expect(fetchCalls[0]!.init.method).toBe('POST');
    expect(resetCount).toBe(0);
    expect(inputs['visitor-name'].value).toBe('林先生');
    expect(inputs['visitor-message'].value).toBe('预约下周人像拍摄');
    expect(submitBtn.disabled).toBe(false);

    // 2. 网络异常 -> 发出第 2 次 POST，输入依然保留
    nextResponse = 'reject';
    submitHandler!({ preventDefault() {} });
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchCalls).toHaveLength(2);
    expect(resetCount).toBe(0);
    expect(inputs['visitor-contact'].value).toBe('lin@example.com');

    // 3. 服务端返回 200 OK -> 发出第 3 次 POST，确认接收成功后才清空表单
    nextResponse = { ok: true, status: 200 };
    submitHandler!({ preventDefault() {} });
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchCalls).toHaveLength(3);
    const body = JSON.parse(String(fetchCalls[2]!.init.body)) as Record<string, string>;
    expect(body.visitorName).toBe('林先生');
    expect(body.visitorContact).toBe('lin@example.com');
    expect(body.visitorMessage).toBe('预约下周人像拍摄');
    expect(resetCount).toBe(1);
    expect(feedback.textContent).toContain('发送成功');
  }, 60_000);
});

describe('审计第二批 #06 / #07 / #20：部署状态判定、目标一致性与发布中防关项目', () => {
  it('#06 Cloudflare 部署返回 failure 或持续 active 时绝不打 Tag、绝不登记成功；轮询转 success 后才登记', async () => {
    // 1. failure 状态直接失败，零 Tag、零 release
    const failProj = await preparePublishProject({
      cloudflareClient: new CloudflarePagesClient({
        fetchFn: createCfMockFetch({ initialStatus: 'failure' }),
        pollIntervalMs: 0,
        maxPollAttempts: 2,
      }),
    });
    await expect(
      failProj.ctl.publishDeployCloudflare({
        confirmDeploy: true, expectedProjectName: 'global-demo',
        expectedAccountId: TEST_ACCOUNT_ID, expectedCommitSha: await G.headSha(failProj.repo),
      }),
    ).rejects.toThrow(CloudflareDeploymentFailedError);
    expect(await G.listReleaseTags(failProj.repo)).toEqual([]);
    expect((await failProj.ctl.publishGetState()).releases).toEqual([]);

    // 2. 持续 active 未确认上线 -> 抛出 Pending 错误，零 Tag、零 release
    const activeProj = await preparePublishProject({
      cloudflareClient: new CloudflarePagesClient({
        fetchFn: createCfMockFetch({
          initialStatus: 'active',
          pollSequence: [
            { name: 'deploy', status: 'active' },
            { name: 'deploy', status: 'active' },
          ],
        }),
        pollIntervalMs: 0,
        maxPollAttempts: 2,
      }),
    });
    await expect(
      activeProj.ctl.publishDeployCloudflare({
        confirmDeploy: true, expectedProjectName: 'global-demo',
        expectedAccountId: TEST_ACCOUNT_ID, expectedCommitSha: await G.headSha(activeProj.repo),
      }),
    ).rejects.toThrow(CloudflareDeploymentPendingError);
    expect(await G.listReleaseTags(activeProj.repo)).toEqual([]);
    expect((await activeProj.ctl.publishGetState()).releases).toEqual([]);

    // 3. 先 active 后轮询确认 deploy: success -> 正式打标并登记成功版本
    const okProj = await preparePublishProject({
      cloudflareClient: new CloudflarePagesClient({
        fetchFn: createCfMockFetch({
          initialStatus: 'active',
          pollSequence: [
            { name: 'build', status: 'success' },
            { name: 'deploy', status: 'success' },
          ],
        }),
        pollIntervalMs: 0,
        maxPollAttempts: 3,
      }),
    });
    const res = await okProj.ctl.publishDeployCloudflare({
      confirmDeploy: true,
      expectedAccountId: TEST_ACCOUNT_ID, expectedCommitSha: await G.headSha(okProj.repo),
      expectedProjectName: 'global-demo',
    });
    expect(res.release.releaseTag).toBe('release-v1.0-1');
    expect(await G.listReleaseTags(okProj.repo)).toEqual(['release-v1.0-1']);
  }, 60_000);

  it('#07 后台统一解析项目目标，确认目标与实际目标不一致时强制阻断部署', async () => {
    let uploadedTarget: string | null = null;
    const { repo, ctl } = await preparePublishProject({
      globalProjectName: 'global-demo',
      cloudflareClient: new CloudflarePagesClient({
        fetchFn: createCfMockFetch({
          onDeployCreate: (projName) => {
            uploadedTarget = projName;
          },
        }),
        pollIntervalMs: 0,
        maxPollAttempts: 1,
      }),
    });

    // 为当前项目保存本地绑定的 Cloudflare 项目名 project-local
    const savedDomain = await ctl.publishSaveDomain({
      customDomain: 'www.example.com',
      projectName: 'project-local',
    });
    expect(savedDomain.state.cloudflareProjectName).toBe('project-local');

    // 若确认框展示 global-demo 但未显式覆盖 projectName（后台解析为 project-local），必须阻断防误覆盖
    await expect(
      ctl.publishDeployCloudflare({
        confirmDeploy: true,
        expectedAccountId: TEST_ACCOUNT_ID, expectedCommitSha: await G.headSha(repo),
        expectedProjectName: 'global-demo',
      }),
    ).rejects.toThrow(PublishForbiddenError);
    expect(uploadedTarget).toBeNull();

    // 当确认目标与后台解析一致时正常放行并上传至正确目标
    const ok = await ctl.publishDeployCloudflare({
      confirmDeploy: true,
      expectedAccountId: TEST_ACCOUNT_ID, expectedCommitSha: await G.headSha(repo),
      projectName: 'project-local',
      expectedProjectName: 'project-local',
    });
    expect(uploadedTarget).toBe('project-local');
    expect(ok.release.cloudflareProjectName).toBe('project-local');
  }, 60_000);

  it('#20 Cloudflare 发布进行中尝试关闭项目时被拦截，发布完成后正常落盘并允许关闭', async () => {
    let releaseUpload!: () => void;
    let uploadStarted!: () => void;
    const uploadStartedP = new Promise<void>((resolve) => {
      uploadStarted = resolve;
    });
    const uploadGateP = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });

    const { repo, ctl } = await preparePublishProject({
      cloudflareClient: new CloudflarePagesClient({
        fetchFn: createCfMockFetch({
          onDeployCreate: async () => {
            uploadStarted();
            await uploadGateP;
          },
        }),
        pollIntervalMs: 0,
        maxPollAttempts: 1,
      }),
    });

    const mgr = new OpenProjectManager<RecordStore>();
    const rs = await ctl.openRecordStore();
    mgr.open({ id: 'proj-publish-lock', path: repo, controller: ctl, recordStore: rs });

    const deployP = ctl.publishDeployCloudflare({
      confirmDeploy: true,
      expectedAccountId: TEST_ACCOUNT_ID, expectedCommitSha: await G.headSha(repo),
      projectName: 'global-demo',
      expectedProjectName: 'global-demo',
    });

    await uploadStartedP;
    const closeDuringDeploy = await mgr.close('proj-publish-lock');
    expect(closeDuringDeploy.ok).toBe(false);
    expect(mgr.has('proj-publish-lock')).toBe(true);

    releaseUpload();
    const deployed = await deployP;
    expect(deployed.release.releaseTag).toBe('release-v1.0-1');

    // 发布结束后可正常关闭项目
    const closeAfter = await mgr.close('proj-publish-lock');
    expect(closeAfter.ok).toBe(true);
  }, 60_000);
});
