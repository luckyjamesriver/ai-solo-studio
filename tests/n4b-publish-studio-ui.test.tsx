import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  COMPLIANCE_ROUTING_GUIDE,
  POST_LAUNCH_EMAIL_VERIFICATION_NOTE,
  REVERT_TAXONOMY,
  type DnsProbeSnapshot,
  type PreflightReport,
  type PublishReleaseRecord,
} from '../src/core/novice/publish-state.js';
import { DnsProbeCard } from '../src/renderer/DnsProbeCard.js';
import {
  NovicePublishPage,
  runGuardedPublishAction,
  type PublishActiveAction,
} from '../src/renderer/NovicePublishPage.js';
import { ProjectBoard } from '../src/renderer/ProjectBoard.js';
import { PublishPreflightCard } from '../src/renderer/PublishPreflightCard.js';
import { RevertTaxonomyCard } from '../src/renderer/RevertTaxonomyCard.js';
import { Sidebar } from '../src/renderer/Sidebar.js';
import { Workbench } from '../src/renderer/Workbench.js';
import type {
  NovicePublishStateView,
  OpenProjectSummary,
  PublishRollbackResult,
  WorkbenchView,
} from '../src/renderer/api.js';

const SHA_1 = '1111111111111111111111111111111111111111';
const SHA_2 = '2222222222222222222222222222222222222222';
const BUNDLE_SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

const SAMPLE_PROJECT: OpenProjectSummary = {
  id: 'proj-photo',
  name: 'photo-studio',
  path: '/proj-photo',
  needsAttentionCount: 0,
  runningCount: 0,
  hasAbnormal: false,
  manualReviewLocked: false,
  preferredMode: 'standard',
};

function makeReadyPreflight(): PreflightReport {
  return {
    status: 'ready',
    checkedAt: '2026-12-24T01:00:00.000Z',
    checkedCommitSha: SHA_1,
    workspaceClean: true,
    specVersion: 'v1.0',
    demoStage: 'demo_3_candidate',
    publishUnlocked: true,
    hasExisting404Page: false,
    willAutoGenerate404Page: true,
    contactFormEnabled: true,
    contactFormDelivery: 'Formspree 转发至 studio@example.com（https://formspree.io/f/mphotodemo）',
    postLaunchEmailCheckRequired: true,
    postLaunchEmailCheckNote: POST_LAUNCH_EMAIL_VERIFICATION_NOTE,
    items: [
      {
        category: 'gate',
        code: 'spec_frozen_ok',
        label: '需求规格已冻结并合规',
        status: 'passed',
        plainSummary: '已核验冻结规格 v1.0。',
        plainSuggestion: null,
        postLaunchAction: null,
      },
      {
        category: 'workspace',
        code: 'workspace_head_aligned',
        label: '工作区干净且与验收版本一致',
        status: 'passed',
        plainSummary: '工作区干净，HEAD 与机器验收提交一致。',
        plainSuggestion: null,
        postLaunchAction: null,
      },
      {
        category: 'privacy_contact',
        code: 'privacy_contact_ok',
        label: '隐私说明与联系方式完备性',
        status: 'passed',
        plainSummary: '首页已包含隐私与联系方式说明。',
        plainSuggestion: null,
        postLaunchAction: null,
      },
      {
        category: 'not_found_page',
        code: '404_page_autogen_ready',
        label: '静态 404.html 兜底页完备性',
        status: 'passed',
        plainSummary: '打包时将自动生成零外链离线 404.html。',
        plainSuggestion: null,
        postLaunchAction: null,
      },
      {
        category: 'contact_form',
        code: 'contact_form_configured_manual_check',
        label: '留言表单数据去向与上线收信核验',
        status: 'passed',
        plainSummary: '已配置留言表单接收去向。',
        plainSuggestion: null,
        postLaunchAction: POST_LAUNCH_EMAIL_VERIFICATION_NOTE,
      },
      {
        category: 'license',
        code: 'license_verified',
        label: 'MIT / Apache-2.0 LICENSE 署名完整性',
        status: 'passed',
        plainSummary: '根目录 LICENSE 署名完整。',
        plainSuggestion: null,
        postLaunchAction: null,
      },
      {
        category: 'security',
        code: 'secrets_clean',
        label: '零明文密钥与敏感凭证扫描',
        status: 'passed',
        plainSummary: '未发现硬编码明文密钥。',
        plainSuggestion: null,
        postLaunchAction: null,
      },
      {
        category: 'a11y',
        code: 'a11y_baseline_ok',
        label: '基础无障碍基线检查',
        status: 'passed',
        plainSummary: '语言标记、图片 alt 与表单 label 全部达标。',
        plainSuggestion: null,
        postLaunchAction: null,
      },
    ],
    blockingReasons: [],
  };
}

function makeReleases(): PublishReleaseRecord[] {
  return [
    {
      releaseId: 'rel-001',
      releaseTag: 'release-v1.0-1',
      commitSha: SHA_1,
      bundleSha256: BUNDLE_SHA,
      bundleFileCount: 5,
      bundleByteSize: 12400,
      channel: 'static_zip',
      cloudflareProjectName: null,
      cloudflareDeploymentId: null,
      deploymentDomain: null,
      customDomain: null,
      exportArchiveName: 'photo-studio-release-v1.0-1.zip',
      createdAt: '2026-12-24T01:05:00.000Z',
    },
    {
      releaseId: 'rel-002',
      releaseTag: 'release-v1.0-2',
      commitSha: SHA_2,
      bundleSha256: BUNDLE_SHA,
      bundleFileCount: 5,
      bundleByteSize: 12450,
      channel: 'cloudflare_pages',
      cloudflareProjectName: 'photo-studio-site',
      cloudflareDeploymentId: 'cf-deploy-00002',
      deploymentDomain: 'cf-deploy-00002.photo-studio-site.pages.dev',
      customDomain: 'www.photo.example',
      exportArchiveName: null,
      createdAt: '2026-12-24T01:10:00.000Z',
    },
  ];
}

function makePublishState(overrides?: Partial<NovicePublishStateView>): NovicePublishStateView {
  return {
    demoInitialized: true,
    demoStage: 'demo_3_candidate',
    publishUnlocked: true,
    customDomain: 'www.photo.example',
    cloudflareProjectName: 'photo-studio-site',
    latestDeploymentId: 'cf-deploy-00002',
    latestDeploymentDomain: 'cf-deploy-00002.photo-studio-site.pages.dev',
    releaseTags: ['release-v1.0-1', 'release-v1.0-2'],
    releases: makeReleases(),
    lastPreflight: makeReadyPreflight(),
    lastDnsProbe: null,
    dnsRecordsGuide: [
      {
        host: 'www',
        type: 'CNAME',
        value: 'photo-studio-site.pages.dev',
        ttlHint: '自动 / 300 秒',
        note: '在域名服务商 DNS 控制台添加 CNAME 记录。',
      },
    ],
    cloudflareConfig: {
      configured: true,
      available: true,
      hasToken: true,
      tokenLast4: 'live',
      accountId: '0123456789abcdef0123456789abcdef',
      projectName: 'photo-studio-site',
      verifiedAt: '2026-12-24T01:02:00.000Z',
      unavailableReason: null,
    },
    complianceGuide: COMPLIANCE_ROUTING_GUIDE,
    revertTaxonomy: REVERT_TAXONOMY,
    revision: 3,
    ...overrides,
  };
}

describe('AISS-N4B 模块 1：NovicePublishPage 空态、门禁锁定、外发提示与双通道控制', () => {
  it('未打开项目时仅展示友好引导与系统「选择项目文件夹」按钮，零手填路径输入框', () => {
    const html = renderToStaticMarkup(
      createElement(NovicePublishPage, {
        projectId: null,
        projects: [],
        disclosureAccepted: true,
        onSelectProject: () => undefined,
        onChooseProject: () => undefined,
        onBackToDemo: () => undefined,
        onOpenDisclosure: () => undefined,
      }),
    );

    expect(html).toContain('data-testid="publish-no-project"');
    expect(html).toContain('data-testid="publish-choose-project"');
    expect(html).not.toContain('<input');
  });

  it('未达 Demo 3 或双轨验收未解锁时展示锁定横幅并强制禁用部署与 ZIP 导出按钮', () => {
    const lockedState = makePublishState({
      demoStage: 'demo_2_interactive',
      publishUnlocked: false,
    });
    const html = renderToStaticMarkup(
      createElement(NovicePublishPage, {
        projectId: SAMPLE_PROJECT.id,
        projects: [SAMPLE_PROJECT],
        disclosureAccepted: true,
        initialState: lockedState,
        onSelectProject: () => undefined,
        onChooseProject: () => undefined,
        onBackToDemo: () => undefined,
        onOpenDisclosure: () => undefined,
      }),
    );

    expect(html).toContain('data-testid="publish-gate-locked"');
    expect(html).toContain('data-testid="publish-locked-back-to-demo"');
    expect(html).toMatch(/data-testid="publish-cf-deploy-trigger"[^>]*disabled/);
    expect(html).toMatch(/data-testid="publish-export-zip-btn"[^>]*disabled/);
  });

  it('未确认外发说明时展示外发提醒并禁用 Cloudflare 部署与 DNS 探测，但本地 ZIP 导出不受阻断', () => {
    const readyState = makePublishState();
    const html = renderToStaticMarkup(
      createElement(NovicePublishPage, {
        projectId: SAMPLE_PROJECT.id,
        projects: [SAMPLE_PROJECT],
        disclosureAccepted: false,
        initialState: readyState,
        onSelectProject: () => undefined,
        onChooseProject: () => undefined,
        onBackToDemo: () => undefined,
        onOpenDisclosure: () => undefined,
      }),
    );

    expect(html).toContain('data-testid="publish-disclosure-required"');
    expect(html).toContain('data-testid="publish-open-disclosure-btn"');
    expect(html).toMatch(/data-testid="publish-cf-deploy-trigger"[^>]*disabled/);
    expect(html).toMatch(/data-testid="publish-probe-dns-btn"[^>]*disabled/);
    expect(html).not.toMatch(/data-testid="publish-export-zip-btn"[^>]*disabled/);
  });

  it('全部前置就绪时展示脱敏 Cloudflare 凭证尾号、启用部署触发与 ZIP 导出，且零明文密钥或宿主绝对路径', () => {
    const readyState = makePublishState();
    const html = renderToStaticMarkup(
      createElement(NovicePublishPage, {
        projectId: SAMPLE_PROJECT.id,
        projects: [SAMPLE_PROJECT],
        disclosureAccepted: true,
        initialState: readyState,
        onSelectProject: () => undefined,
        onChooseProject: () => undefined,
        onBackToDemo: () => undefined,
        onOpenDisclosure: () => undefined,
      }),
    );

    expect(html).toContain('data-testid="publish-gate-unlocked"');
    expect(html).toContain('尾号 live');
    expect(html).toContain('data-testid="publish-cf-verified-at"');
    expect(html).not.toMatch(/data-testid="publish-cf-deploy-trigger"[^>]*disabled/);
    expect(html).not.toMatch(/data-testid="publish-export-zip-btn"[^>]*disabled/);
    expect(html).not.toContain('/proj-photo');
  });

  it('未保存 Cloudflare Token 且未键入新 Token 时，保存凭证按钮保持禁用（即使已填 Account ID 与项目名）', () => {
    const noTokenState = makePublishState({
      cloudflareConfig: {
        configured: false,
        available: false,
        hasToken: false,
        tokenLast4: null,
        accountId: '0123456789abcdef0123456789abcdef',
        projectName: 'photo-studio-site',
        verifiedAt: null,
        unavailableReason: '尚未保存 Cloudflare API Token。',
      },
    });
    const html = renderToStaticMarkup(
      createElement(NovicePublishPage, {
        projectId: SAMPLE_PROJECT.id,
        projects: [SAMPLE_PROJECT],
        disclosureAccepted: true,
        initialState: noTokenState,
        onSelectProject: () => undefined,
        onChooseProject: () => undefined,
        onBackToDemo: () => undefined,
        onOpenDisclosure: () => undefined,
      }),
    );

    expect(html).toMatch(/data-testid="publish-cf-save-verify-btn"[^>]*disabled/);
    expect(html).toMatch(/data-testid="publish-cf-save-only-btn"[^>]*disabled/);
    expect(html).toMatch(/data-testid="publish-cf-deploy-trigger"[^>]*disabled/);
  });
});

describe('AISS-N4B 模块 2：Pre-flight 8 项检查、合规分流、真实三态 DNS（零百分比）与四维回退', () => {
  it('PublishPreflightCard 渲染 8 类检查、404 自动生成徽标、表单上线实测提醒与大陆/海外合规分流指引', () => {
    const html = renderToStaticMarkup(
      createElement(PublishPreflightCard, {
        preflight: makeReadyPreflight(),
        complianceGuide: COMPLIANCE_ROUTING_GUIDE,
        onRunPreflight: () => undefined,
      }),
    );

    for (const cat of [
      'gate',
      'workspace',
      'privacy_contact',
      'not_found_page',
      'contact_form',
      'license',
      'security',
      'a11y',
    ]) {
      expect(html, cat).toContain(`data-testid="publish-preflight-item-${cat}"`);
    }
    expect(html).toContain('data-testid="publish-404-autogen-badge"');
    expect(html).toContain('data-testid="publish-postlaunch-email-note"');
    expect(html).toContain(POST_LAUNCH_EMAIL_VERIFICATION_NOTE);
    expect(html).toContain('data-testid="publish-compliance-route-overseas_edge"');
    expect(html).toContain('data-testid="publish-compliance-route-mainland_china_hosting"');
    expect(html).toContain('7–14 个工作日');
    expect(html).toContain('绝不代办');
  });

  it('DnsProbeCard 渲染 CNAME 解析指引表与真实三态探测结果（含 SSRF 拦截），零 <progress> 与零虚假百分比', () => {
    const probes: DnsProbeSnapshot[] = [
      {
        domain: 'www.photo.example',
        expectedTarget: 'photo-studio-site.pages.dev',
        state: 'not_detected',
        stateBadge: '【未检测到解析】',
        plainExplanation: '尚未检测到解析记录。',
        observedCnames: [],
        observedAddresses: ['127.0.0.1'],
        httpsChecked: false,
        httpsReachable: null,
        httpsStatusCode: null,
        ssrfBlockedReason: '解析结果命中本机回环 IP 段，已阻止对外请求。',
        checkedAt: '2026-12-24T01:15:00.000Z',
        recordsGuide: [
          {
            host: 'www',
            type: 'CNAME',
            value: 'photo-studio-site.pages.dev',
            ttlHint: '自动 / 300 秒',
            note: '添加 CNAME 记录。',
          },
        ],
      },
      {
        domain: 'www.photo.example',
        expectedTarget: 'photo-studio-site.pages.dev',
        state: 'partial_or_propagating',
        stateBadge: '【已检测到记录，全球节点或 HTTPS 仍在同步中】',
        plainExplanation: '已检测到记录，证书仍在签发中。',
        observedCnames: ['photo-studio-site.pages.dev'],
        observedAddresses: ['104.21.10.2'],
        httpsChecked: true,
        httpsReachable: false,
        httpsStatusCode: null,
        ssrfBlockedReason: null,
        checkedAt: '2026-12-24T01:16:00.000Z',
        recordsGuide: [],
      },
      {
        domain: 'www.photo.example',
        expectedTarget: 'photo-studio-site.pages.dev',
        state: 'active',
        stateBadge: '【解析与 HTTPS 访问已生效】',
        plainExplanation: '解析与 HTTPS 已生效。',
        observedCnames: ['photo-studio-site.pages.dev'],
        observedAddresses: ['104.21.10.2'],
        httpsChecked: true,
        httpsReachable: true,
        httpsStatusCode: 200,
        ssrfBlockedReason: null,
        checkedAt: '2026-12-24T01:17:00.000Z',
        recordsGuide: [],
      },
    ];

    for (const probe of probes) {
      const html = renderToStaticMarkup(
        createElement(DnsProbeCard, {
          customDomain: 'www.photo.example',
          cloudflareProjectName: 'photo-studio-site',
          recordsGuide: [
            {
              host: 'www',
              type: 'CNAME',
              value: 'photo-studio-site.pages.dev',
              ttlHint: '自动 / 300 秒',
              note: '添加 CNAME 记录。',
            },
          ],
          lastProbe: probe,
          disclosureAccepted: true,
          onSaveDomain: () => undefined,
          onProbeDns: () => undefined,
        }),
      );

      expect(html).toContain('data-testid="publish-dns-guide-table"');
      expect(html).toContain('photo-studio-site.pages.dev');
      expect(html).toContain(`data-state="${probe.state}"`);
      expect(html).toContain(probe.stateBadge);
      if (probe.ssrfBlockedReason) {
        expect(html).toContain('data-testid="publish-dns-ssrf-alert"');
      }
      // 严禁虚假百分比进度条
      expect(html).not.toMatch(/<progress\b/i);
      expect(html).not.toMatch(/\b\d{1,3}\s*%/);
    }
  });

  it('RevertTaxonomyCard 渲染四维回退模型、倒序发布历史与 code_tag / edge_deployment 回退按钮及回退结果', () => {
    const rollbackRes: PublishRollbackResult = {
      kind: 'code_tag',
      releaseTag: 'release-v1.0-1',
      targetCommitSha: SHA_1,
      newHeadCommitSha: SHA_2,
      state: makePublishState({ publishUnlocked: false }),
    };

    const html = renderToStaticMarkup(
      createElement(RevertTaxonomyCard, {
        revertTaxonomy: REVERT_TAXONOMY,
        releases: makeReleases(),
        latestDeploymentId: 'cf-deploy-00002',
        disclosureAccepted: true,
        lastRollbackResult: rollbackRes,
        onRollback: () => undefined,
      }),
    );

    for (const kind of ['code_tag', 'edge_deployment', 'data_backup', 'external_irreversible']) {
      expect(html, kind).toContain(`data-testid="publish-revert-dim-${kind}"`);
    }
    expect(html).toContain('工作台可自动执行');
    expect(html).toContain('需人工线下跟进 / 不可自动撤销');
    expect(html).toContain('data-testid="publish-rollback-code-trigger-release-v1.0-1"');
    expect(html).toContain('data-testid="publish-rollback-edge-trigger-cf-deploy-00002"');
    expect(html).toContain('data-testid="publish-rollback-result"');
    expect(html).toContain('已自动重置机器验收状态');
    // 最新优先：release-v1.0-2 排在 release-v1.0-1 之前
    expect(html.indexOf('publish-release-release-v1.0-2')).toBeLessThan(
      html.indexOf('publish-release-release-v1.0-1'),
    );

    // 未配置可用 Cloudflare 凭证时，edge_deployment 回滚按钮应禁用；空列表应渲染 <code>release-v*</code> 而非裸反引号
    const disabledEdgeHtml = renderToStaticMarkup(
      createElement(RevertTaxonomyCard, {
        revertTaxonomy: REVERT_TAXONOMY,
        releases: makeReleases(),
        latestDeploymentId: 'cf-deploy-00002',
        disclosureAccepted: true,
        cloudflareAvailable: false,
        lastRollbackResult: null,
        onRollback: () => undefined,
      }),
    );
    expect(disabledEdgeHtml).toMatch(
      /data-testid="publish-rollback-edge-trigger-cf-deploy-00002"[^>]*disabled/,
    );

    const emptyHtml = renderToStaticMarkup(
      createElement(RevertTaxonomyCard, {
        revertTaxonomy: REVERT_TAXONOMY,
        releases: [],
        latestDeploymentId: null,
        disclosureAccepted: true,
        lastRollbackResult: null,
        onRollback: () => undefined,
      }),
    );
    expect(emptyHtml).toMatch(
      /data-testid="publish-releases-empty"[^>]*>[^`]*<code>release-v\*<\/code>[^`]*<\/p>/,
    );
  });
});

describe('AISS-N4B 模块 3：并发竞态锁、主壳入口接线与静态安全红线扫描', () => {
  it('runGuardedPublishAction 同步防连点锁 + 切项目后过期异步结算绝不误清新项目状态', async () => {
    const busyRef = { current: false };
    const seqRef = { current: 0 };
    const mountedRef = { current: true };
    const actions: PublishActiveAction[] = [];
    const errors: (string | null)[] = [];
    const notices: (string | null)[] = [];
    const successes: string[] = [];

    let resolveFirst!: (val: string) => void;
    const p1 = runGuardedPublishAction({
      busyRef,
      seqRef,
      mountedRef,
      action: 'deploy_cf',
      setActiveAction: (a) => actions.push(a),
      setError: (e) => errors.push(e),
      setNotice: (n) => notices.push(n),
      run: () => new Promise<string>((r) => { resolveFirst = r; }),
      onSuccess: (v) => successes.push(v),
    });
    expect(notices).toEqual([null]);

    // 连点被同步锁拦截
    const duplicate = await runGuardedPublishAction({
      busyRef,
      seqRef,
      mountedRef,
      action: 'export_zip',
      setActiveAction: (a) => actions.push(a),
      setError: (e) => errors.push(e),
      run: async () => 'dup',
      onSuccess: (v) => successes.push(v),
    });
    expect(duplicate).toBeNull();
    expect(busyRef.current).toBe(true);

    // 模拟切项目：seqRef 前进并重置 busyRef 后启动新项目动作
    seqRef.current += 1;
    busyRef.current = false;
    let resolveSecond!: (val: string) => void;
    const p2 = runGuardedPublishAction({
      busyRef,
      seqRef,
      mountedRef,
      action: 'preflight',
      setActiveAction: (a) => actions.push(a),
      setError: (e) => errors.push(e),
      run: () => new Promise<string>((r) => { resolveSecond = r; }),
      onSuccess: (v) => successes.push(v),
    });

    // 旧项目请求迟到返回：绝不触发 onSuccess，也绝不释放新项目的 busyRef
    resolveFirst('stale-project-a');
    await p1;
    expect(successes).toEqual([]);
    expect(busyRef.current).toBe(true);

    // 新项目请求正常完成并释放锁
    resolveSecond('fresh-project-b');
    await p2;
    expect(successes).toEqual(['fresh-project-b']);
    expect(busyRef.current).toBe(false);
    expect(actions[actions.length - 1]).toBe('idle');
    expect(errors.every((e) => e === null)).toBe(true);
  });

  it('Sidebar、Workbench 与 ProjectBoard 均已接入「受控发布上线」直达入口', () => {
    const sideHtml = renderToStaticMarkup(
      createElement(Sidebar, {
        active: { kind: 'novice_publish' },
        collapsed: false,
        projects: [SAMPLE_PROJECT],
        needsDecisionCount: 0,
        hasAbnormalDecision: false,
        onToggleCollapse: () => undefined,
        onSelectWorkbench: () => undefined,
        onSelectNovicePublish: () => undefined,
        onSelectProject: () => undefined,
        onOpenProject: () => undefined,
        onSelectSettings: () => undefined,
      }),
    );
    expect(sideHtml).toContain('data-testid="nav-novice-publish"');
    expect(sideHtml).toContain('受控发布上线');

    const emptyWb: WorkbenchView = {
      needsDecision: [],
      running: [],
      recentEnded: [],
      counts: { needsDecision: 0, running: 0, recentEnded: 0 },
      projects: [SAMPLE_PROJECT],
    };
    const wbHtml = renderToStaticMarkup(
      createElement(Workbench, {
        workbench: emptyWb,
        recent: [],
        filterProjectId: 'all',
        entryMode: 'novice',
        notice: null,
        error: null,
        pendingInit: null,
        onFilterChange: () => undefined,
        onAction: () => undefined,
        onOpenProject: () => undefined,
        onOpenRecent: () => undefined,
        onNewTask: () => undefined,
        onInitConsent: () => undefined,
        onOpenWizard: () => undefined,
        onOpenDemoStudio: () => undefined,
        onOpenPublishStudio: () => undefined,
      }),
    );
    expect(wbHtml).toContain('data-testid="workbench-open-publish"');

    const boardHtml = renderToStaticMarkup(
      createElement(ProjectBoard, {
        project: {
          id: SAMPLE_PROJECT.id,
          name: SAMPLE_PROJECT.name,
          path: SAMPLE_PROJECT.path,
          isRepo: true,
          uncommitted: 0,
          savePoints: [],
          tasks: [],
        },
        tasks: [],
        preferredMode: 'standard',
        tab: 'tasks',
        disclosure: null,
        error: null,
        notice: null,
        onTabChange: () => undefined,
        onCreateTask: async () => undefined,
        onOpenTask: () => undefined,
        onOpenPublishStudio: () => undefined,
        onRevealProject: () => undefined,
        onCloseProject: () => undefined,
        onOpenDisclosure: () => undefined,
      }),
    );
    expect(boardHtml).toContain('data-testid="project-open-publish"');
  });

  it('N4B 新增渲染组件与样式静态安全扫描：零协议字面量、零硬编码颜色、零禁用词、零 dangerouslySetInnerHTML 与零虚假进度条', () => {
    const rendererFiles = [
      'src/renderer/NovicePublishPage.tsx',
      'src/renderer/PublishPreflightCard.tsx',
      'src/renderer/DnsProbeCard.tsx',
      'src/renderer/RevertTaxonomyCard.tsx',
    ];
    for (const rel of rendererFiles) {
      const src = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
      expect(src, `${rel} 不得出现 http:// 或 https://`).not.toMatch(/https?:\/\//);
      expect(src, `${rel} 不得出现十六进制颜色或 rgb()`).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\(/);
      expect(src, `${rel} 不得使用 dangerouslySetInnerHTML`).not.toContain('dangerouslySetInnerHTML');
      expect(src, `${rel} 不得包含敏感保留标识符`).not.toMatch(
        /\bapiKey\b|api_key|cipherB64|getSecret|decrypt|\bAcceptanceCard\b|\bevidence\b|\brawOutput\b|\bcurrentChecks\b|\.command\b|\bargv\b/i,
      );
      expect(src, `${rel} 不得包含内部安全术语`).not.toMatch(
        /sandbox|\bnever\b|danger[-_ ]?full|full[-_]access|permission[ _-]?profile|approvalPolicy|default_permissions|execpolicy|workspace[-_ ]?write|seatbelt|acceptWith|studio_standard/i,
      );
      expect(src, `${rel} 不得包含禁用意向词`).not.toMatch(/仍然保存|强制保存|全部确认|让 ?AI ?修改/);
      expect(src, `${rel} 不得使用虚假 <progress> 元素`).not.toMatch(/<progress\b/i);
    }

    const css = fs.readFileSync(path.join(process.cwd(), 'src/renderer/styles.css'), 'utf8');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\(/);
    expect(css).not.toMatch(/https?:\/\//);
  });
});
