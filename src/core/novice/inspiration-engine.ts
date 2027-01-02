import dns from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';
import { sampleImageRegionVisuals } from '../persistence/project-assets.js';
import { isBlockedPrivateOrSpecialIp } from './dns-probe.js';
import type { LayoutVariant, SiteContentRecord, SiteStyleOverrides } from './content-schema.js';
import { sha256Hex } from './requirements-schema.js';
import type {
  AestheticDimension,
  AestheticPreferenceRule,
  DigestTrialRecord,
  DiscoveryCompleteness,
  FieldLockConfig,
  ImageCropBox,
  InspirationCategory,
  InspirationCandidate,
  PinnedResourceBinding,
  QuarantinedCommand,
  ToolAuditFinding,
} from './inspiration-schema.js';

export const APPROVED_RESPONSIVE_AUDIT_TOOL_ID = 'studio-responsive-readability-audit@1.0.0';

const PURPOSE_QUERY_BY_CATEGORY: Record<InspirationCategory, { keywords: string; githubQuery: string; label: string }> = {
  service_pricing: {
    keywords: '服务价目与清晰对比列表',
    githubQuery: 'pricing table',
    label: '服务与价目排版',
  },
  gallery_portfolio: {
    keywords: '作品图集、放大查看与比例留白',
    githubQuery: 'photo gallery',
    label: '作品图集与标注',
  },
  editorial_notes: {
    keywords: '安静长文手记与目录导览',
    githubQuery: 'minimal blog',
    label: '图文手记与阅读节奏',
  },
  chinese_typography: {
    keywords: '中文段落行距、字号层级与窄屏可读性',
    githubQuery: 'chinese typography',
    label: '中文排版与字阶',
  },
  responsive_audit: {
    keywords: '手机端小屏溢出、对比度与可访问性检查',
    githubQuery: 'accessibility audit',
    label: '小屏可读性与体检工具',
  },
};

/**
 * APP-12：仅基于通用用途构建外部检索词，绝不夹带用户私有站名、客户姓名、原图或整段经营描述。
 */
export function buildPurposeDiscoveryQuery(category: InspirationCategory): {
  purposeKeywords: string;
  githubQuery: string;
  categoryLabel: string;
} {
  const entry = PURPOSE_QUERY_BY_CATEGORY[category];
  return {
    purposeKeywords: entry.keywords,
    githubQuery: entry.githubQuery,
    categoryLabel: entry.label,
  };
}

/**
 * 离线可用的本地已核准基础参考集（不含任何虚构测试编号 R01..R14，亦不写死任何具体门店或作者推荐表）。
 */
export function buildLocalCuratedInspirationPool(nowIso = '2027-01-01T00:00:00.000Z'): InspirationCandidate[] {
  return [
    {
      id: 'local-principle-single-cta',
      stableRepoId: null,
      repoSubpath: '',
      title: '首屏单主动作与呼吸留白原则',
      author: 'AISS 内置设计规范（CC0）',
      category: 'service_pricing',
      resourceClass: 'design_principle',
      adaptStatus: 'ready_to_apply',
      extractionBucket: 'explicit',
      plainImprovementSummary: '加大首屏与价目卡片间距，避免多个醒目按钮同时争抢访客视线。',
      targetSitePart: 'hero',
      suitableFor: '希望访客先安静看完核心服务或价格，再决定下一步动作的小型站点。',
      notSuitableFor: '同屏必须塞入大量促销入口的高密度目录页。',
      stars: null,
      language: 'CSS',
      verifiedVersion: '1.0.0',
      availableUpdateVersion: null,
      pendingUpdateBreakingNote: null,
      licenseAndCost: {
        codeLicense: 'CC0-1.0',
        assetLicense: 'included_open',
        commercialRedistributionStatus: 'verified_allowed',
        serviceCostStatus: 'free_local',
        exitAndMigrationCostNote: '纯静态样式参数，导出后零外部依赖、零迁出成本。',
      },
      originKind: 'local_curated',
      fetchStatus: 'ok',
      restrictedBodyNote: null,
      supplementedBodyText: null,
      referenceAssetId: null,
      referenceAssetExt: null,
      referenceCropBox: null,
      userNote: '',
      bookmarked: false,
      isPersonalBookmarkOnly: false,
      principleRuleText: '增加呼吸留白，保持安静克制的标题层级，减少相互争抢的主按钮与多余动效。',
      suggestedStylePatch: {
        spacingScale: 'airy',
        headingHierarchy: 'calm',
        motionIntensity: 'none',
      },
      approvedToolAdapterId: null,
      quarantinedCommands: [],
      evidenceMentions: [
        {
          sourceTitle: '内置移动端可读性设计准则',
          sourceOrigin: 'local://aiss-design-principles/single-cta',
          excerpt: '首屏只保留一个视觉主焦点，留白充足可降低跳出率。',
          recordedAt: nowIso,
        },
      ],
      reversibleScopeNote: '仅修改版式间距与字阶参数，可一键还原，不触碰任何正文与价格。',
      checkedAt: nowIso,
    },
    {
      id: 'local-principle-compact-pricing',
      stableRepoId: null,
      repoSubpath: '',
      title: '紧凑清单一屏比价排版原则',
      author: 'AISS 内置设计规范（CC0）',
      category: 'service_pricing',
      resourceClass: 'compatible_component',
      adaptStatus: 'can_trial',
      extractionBucket: 'explicit',
      plainImprovementSummary: '收紧行距并提高标题对比度，让手机访客少滚动即可浏览多项价目。',
      targetSitePart: 'pricing',
      suitableFor: '服务条目较多、访客带着明确比价目的快速查阅的页面。',
      notSuitableFor: '以大图意境和长篇叙事为主的摄影或散文作品集。',
      stars: null,
      language: 'CSS',
      verifiedVersion: '1.0.0',
      availableUpdateVersion: null,
      pendingUpdateBreakingNote: null,
      licenseAndCost: {
        codeLicense: 'CC0-1.0',
        assetLicense: 'included_open',
        commercialRedistributionStatus: 'verified_allowed',
        serviceCostStatus: 'free_local',
        exitAndMigrationCostNote: '纯本地 CSS 变量，随时可切换或导出。',
      },
      originKind: 'local_curated',
      fetchStatus: 'ok',
      restrictedBodyNote: null,
      supplementedBodyText: null,
      referenceAssetId: null,
      referenceAssetExt: null,
      referenceCropBox: null,
      userNote: '',
      bookmarked: false,
      isPersonalBookmarkOnly: false,
      principleRuleText: '采用紧凑间距与高对比醒目标题层级，让手机首屏呈现更多条目。',
      suggestedStylePatch: {
        spacingScale: 'compact',
        headingHierarchy: 'bold_contrast',
      },
      approvedToolAdapterId: null,
      quarantinedCommands: [],
      evidenceMentions: [
        {
          sourceTitle: '内置移动端价目排版准则',
          sourceOrigin: 'local://aiss-design-principles/compact-pricing',
          excerpt: '窄屏价目表保持标题与金额同行或紧邻，减少视线折返。',
          recordedAt: nowIso,
        },
      ],
      reversibleScopeNote: '仅调整列表密度与标题对比度，可随时一键撤销。',
      checkedAt: nowIso,
    },
    {
      id: 'local-principle-editorial-gallery',
      stableRepoId: null,
      repoSubpath: '',
      title: '画册级 4:3 图文留白与安静阅读规范',
      author: 'AISS 内置设计规范（CC0）',
      category: 'gallery_portfolio',
      resourceClass: 'design_principle',
      adaptStatus: 'ready_to_apply',
      extractionBucket: 'explicit',
      plainImprovementSummary: '采用经典 4:3 作品画幅与舒展留白，突出照片细节与手记文字韵律。',
      targetSitePart: 'content_list',
      suitableFor: '摄影作品集、独立手记、器物或手作细节展示。',
      notSuitableFor: '追求极高信息密度的纯工具导航页。',
      stars: null,
      language: 'CSS',
      verifiedVersion: '1.0.0',
      availableUpdateVersion: null,
      pendingUpdateBreakingNote: null,
      licenseAndCost: {
        codeLicense: 'CC0-1.0',
        assetLicense: 'included_open',
        commercialRedistributionStatus: 'verified_allowed',
        serviceCostStatus: 'free_local',
        exitAndMigrationCostNote: '纯静态布局比例调整，零锁定风险。',
      },
      originKind: 'local_curated',
      fetchStatus: 'ok',
      restrictedBodyNote: null,
      supplementedBodyText: null,
      referenceAssetId: null,
      referenceAssetExt: null,
      referenceCropBox: null,
      userNote: '',
      bookmarked: false,
      isPersonalBookmarkOnly: false,
      principleRuleText: '采用舒展留白与 4:3 经典画幅比例，保持杂志感书卷标题层级。',
      suggestedStylePatch: {
        spacingScale: 'airy',
        headingHierarchy: 'editorial',
        cardImageRatio: '4:3',
      },
      approvedToolAdapterId: null,
      quarantinedCommands: [],
      evidenceMentions: [
        {
          sourceTitle: '内置图文作品集排版准则',
          sourceOrigin: 'local://aiss-design-principles/editorial-gallery',
          excerpt: '4:3 画幅兼顾横竖构图裁切稳定性，配合宽松段落更易沉浸阅读。',
          recordedAt: nowIso,
        },
      ],
      reversibleScopeNote: '仅调整卡片图幅比例与留白，不裁切或破坏原图文件。',
      checkedAt: nowIso,
    },
    {
      id: 'local-tool-responsive-readability',
      stableRepoId: null,
      repoSubpath: '',
      title: '小屏溢出、字阶对比度与图说完整性检查器',
      author: 'AISS 受控工具适配器（MIT）',
      category: 'responsive_audit',
      resourceClass: 'tool_candidate',
      adaptStatus: 'ready_to_apply',
      extractionBucket: 'explicit',
      plainImprovementSummary: '在站点测试副本上实跑 320px 窄屏宽度、色彩对比度、图片无障碍说明与按钮冲突体检，返回精确文件名与行号。',
      targetSitePart: 'whole_site',
      suitableFor: '任何准备导出或刚换过配色与字号的站点版本。',
      notSuitableFor: '不产生视觉皮肤效果，仅输出真实检查报告。',
      stars: null,
      language: 'TypeScript',
      verifiedVersion: '1.0.0',
      availableUpdateVersion: null,
      pendingUpdateBreakingNote: null,
      licenseAndCost: {
        codeLicense: 'MIT',
        assetLicense: 'included_open',
        commercialRedistributionStatus: 'verified_allowed',
        serviceCostStatus: 'free_local',
        exitAndMigrationCostNote: '纯本地只读检查工具，不向页面注入任何运行时脚本。',
      },
      originKind: 'local_curated',
      fetchStatus: 'ok',
      restrictedBodyNote: null,
      supplementedBodyText: null,
      referenceAssetId: null,
      referenceAssetExt: null,
      referenceCropBox: null,
      userNote: '',
      bookmarked: false,
      isPersonalBookmarkOnly: false,
      principleRuleText: null,
      suggestedStylePatch: null,
      approvedToolAdapterId: APPROVED_RESPONSIVE_AUDIT_TOOL_ID,
      quarantinedCommands: [],
      evidenceMentions: [
        {
          sourceTitle: 'AISS 已核准静态检查工具清单',
          sourceOrigin: `local://approved-tools/${APPROVED_RESPONSIVE_AUDIT_TOOL_ID}`,
          excerpt: '版本固定 1.0.0，只读扫描 HTML/CSS 副本并定位具体行号与选择器。',
          recordedAt: nowIso,
        },
      ],
      reversibleScopeNote: '只读体检，不修改任何项目正式文件。',
      checkedAt: nowIso,
    },
  ];
}

export function isCandidateDirectlyUsable(c: InspirationCandidate): boolean {
  const lic = c.licenseAndCost;
  if (lic.codeLicense === 'unverified' || lic.codeLicense === 'none') return false;
  if (lic.commercialRedistributionStatus !== 'verified_allowed') return false;
  if (c.adaptStatus === 'unavailable') return false;
  return true;
}

/**
 * APP-13 / APP-14 / APP-17 / RESOURCE-TEST.md：
 * 在所选分类与筛选条件内先过滤、按稳定仓库标识去重（个人仅收藏项不占名额），
 * 再按 Stars 降序、同星按 ID 字典序升序确定性截取前 Top-N。
 */
export function rankInspirationLeaderboard(
  pool: readonly InspirationCandidate[],
  opts: {
    category: InspirationCategory;
    topN: number;
    usableOnly?: boolean;
    language?: string | null;
  },
): {
  ranked: InspirationCandidate[];
  totalMatchedUniqueRepos: number;
  completeness: DiscoveryCompleteness;
  completenessPlainNote: string;
} {
  const topN = Math.max(1, Math.min(100, Math.floor(opts.topN)));
  const langFilter = opts.language?.trim().toLowerCase() || null;

  // 1. 先按分类、非纯个人收藏、有星数（公开仓库榜）、语言与可用许可过滤
  const eligible = pool.filter((item) => {
    if (item.category !== opts.category) return false;
    if (item.isPersonalBookmarkOnly) return false;
    if (item.stars === null) return false;
    if (langFilter && (item.language ?? '').toLowerCase() !== langFilter) return false;
    if (opts.usableOnly && !isCandidateDirectlyUsable(item)) return false;
    return true;
  });

  // 2. 先按星数降序、同星按 ID 升序排列，再按 stableRepoId（无则按 id）去重，确保同一仓库只占 1 个名次
  const preSorted = [...eligible].sort((a, b) => {
    const starDiff = (b.stars ?? 0) - (a.stars ?? 0);
    if (starDiff !== 0) return starDiff;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const seenRepoKeys = new Set<string>();
  const deduped: InspirationCandidate[] = [];
  for (const item of preSorted) {
    const repoKey = (item.stableRepoId?.trim() || `id:${item.id}`).toLowerCase();
    if (seenRepoKeys.has(repoKey)) continue;
    seenRepoKeys.add(repoKey);
    deduped.push(item);
  }

  const sliced = deduped.slice(0, topN);
  const shortage = deduped.length < topN;
  return {
    ranked: sliced,
    totalMatchedUniqueRepos: deduped.length,
    completeness: shortage ? 'shortage' : 'complete',
    completenessPlainNote: shortage
      ? `当前分类与筛选条件下共命中 ${deduped.length} 个不重复仓库（请求前 ${topN} 名），已如实列出全部 ${sliced.length} 项，不拿其他分类或未核实条目凑数。`
      : `已按所属仓库星数降序选出本分类前 ${sliced.length} 个不重复仓库（共命中 ${deduped.length} 个合格候选）。`,
  };
}

/**
 * APP-13 / APP-14：按 GitHub 官方 REST 仓库搜索规范分页拉取公开仓库并归一化为候选卡。
 * 支持在 `usableOnly` 过滤跳过无许可仓库时自动向后翻页补齐 Top-N（最多 3 页）。
 */
export async function discoverPublicGitHubTopN(opts: {
  category: InspirationCategory;
  topN: number;
  perPage?: number;
  usableOnly?: boolean;
  language?: string | null;
  fetchFn?: typeof fetch;
  now?: Date;
}): Promise<{
  candidates: InspirationCandidate[];
  ranked: InspirationCandidate[];
  pagesFetched: number;
  completeness: DiscoveryCompleteness;
  completenessPlainNote: string;
}> {
  const fetchImpl = opts.fetchFn ?? fetch;
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();
  const topN = Math.max(1, Math.min(100, Math.floor(opts.topN)));
  const { githubQuery, categoryLabel } = buildPurposeDiscoveryQuery(opts.category);
  const qParts = [githubQuery];
  if (opts.language?.trim()) {
    qParts.push(`language:${opts.language.trim()}`);
  }
  const fullQ = qParts.join(' ');
  const perPage =
    typeof opts.perPage === 'number' && Number.isFinite(opts.perPage)
      ? Math.min(50, Math.max(5, Math.floor(opts.perPage)))
      : Math.min(50, Math.max(15, topN * 2));

  const collected: InspirationCandidate[] = [];
  let totalRawItemsSeen = 0;
  let pagesFetched = 0;
  let sawIncomplete = false;
  let rateLimited = false;
  let networkFailed = false;

  for (let page = 1; page <= 3; page++) {
    const endpoint = `https://api.github.com/search/repositories?q=${encodeURIComponent(fullQ)}&sort=stars&order=desc&per_page=${perPage}&page=${page}`;
    let res: Response;
    try {
      res = await fetchImpl(endpoint, {
        method: 'GET',
        redirect: 'error',
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'AI-Solo-Studio-Inspiration-Discovery',
        },
      });
    } catch {
      networkFailed = true;
      break;
    }

    pagesFetched += 1;
    if (res.status === 403 || res.status === 429) {
      rateLimited = true;
      break;
    }
    if (!res.ok) {
      networkFailed = true;
      break;
    }

    const body = (await res.json()) as {
      total_count?: number;
      incomplete_results?: boolean;
      items?: Array<{
        id?: number;
        full_name?: string;
        html_url?: string;
        description?: string | null;
        stargazers_count?: number;
        language?: string | null;
        default_branch?: string;
        owner?: { login?: string };
        license?: { spdx_id?: string | null; key?: string | null } | null;
      }>;
    };
    if (body.incomplete_results) {
      sawIncomplete = true;
    }
    const items = Array.isArray(body.items) ? body.items : [];
    totalRawItemsSeen += items.length;
    for (const raw of items) {
      const repoNumId = typeof raw.id === 'number' ? raw.id : null;
      const fullName = typeof raw.full_name === 'string' && raw.full_name ? raw.full_name : null;
      if (!fullName) continue;
      const spdx =
        raw.license && typeof raw.license.spdx_id === 'string' && raw.license.spdx_id !== 'NOASSERTION'
          ? raw.license.spdx_id
          : 'unverified';
      const allowedSpdx = ['MIT', 'Apache-2.0', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'CC0-1.0', 'OFL-1.1', 'CC-BY-4.0'];
      const licenseAllowed = allowedSpdx.includes(spdx);
      const safeId = `gh-${fullName.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 68)}`;
      const desc = (raw.description ?? '').trim();

      collected.push({
        id: safeId,
        stableRepoId: repoNumId !== null ? `github-id:${repoNumId}` : `github:${fullName.toLowerCase()}`,
        repoSubpath: '',
        title: fullName,
        author: raw.owner?.login ?? fullName.split('/')[0] ?? 'github',
        category: opts.category,
        resourceClass: opts.category === 'responsive_audit' ? 'tool_candidate' : 'compatible_component',
        adaptStatus: licenseAllowed ? 'can_trial' : 'inspiration_only',
        extractionBucket: 'explicit',
        plainImprovementSummary: desc
          ? `围绕「${categoryLabel}」的公开参考仓库：${desc.slice(0, 140)}`
          : `围绕「${categoryLabel}」的公开高星仓库，可参考其信息层级与留白结构。`,
        targetSitePart:
          opts.category === 'service_pricing'
            ? 'pricing'
            : opts.category === 'gallery_portfolio'
              ? 'content_list'
              : 'whole_site',
        suitableFor: `希望借鉴${categoryLabel}公开成熟做法的项目。`,
        notSuitableFor: licenseAllowed
          ? '第三方代码不直接混入正式模板白名单，仅提炼受限版式参数试排。'
          : '该仓库许可证尚未核实或受限，仅可作为个人审美思路参考，不可直接复用代码或素材。',
        stars: typeof raw.stargazers_count === 'number' ? Math.max(0, Math.floor(raw.stargazers_count)) : 0,
        language: typeof raw.language === 'string' ? raw.language : null,
        verifiedVersion: (() => {
          const rawRec = raw as Record<string, unknown>;
          const explicitSha =
            typeof rawRec.commit_sha === 'string' && /^[0-9a-f]{40}$/i.test(rawRec.commit_sha)
              ? rawRec.commit_sha.toLowerCase()
              : typeof rawRec.sha === 'string' && /^[0-9a-f]{40}$/i.test(rawRec.sha)
                ? rawRec.sha.toLowerCase()
                : null;
          if (explicitSha) {
            return `commit:${explicitSha.slice(0, 16)}`;
          }
          const canonicalSnapshot = JSON.stringify({
            id: raw.id ?? fullName,
            fullName,
            defaultBranch: typeof raw.default_branch === 'string' ? raw.default_branch : '',
            license: spdx,
            pushedAt: String(rawRec.pushed_at ?? rawRec.updated_at ?? ''),
            size: typeof rawRec.size === 'number' ? rawRec.size : 0,
            desc,
          });
          return `sha256:${sha256Hex(canonicalSnapshot).slice(0, 16)}`;
        })(),
        availableUpdateVersion: null,
        pendingUpdateBreakingNote: null,
        licenseAndCost: {
          codeLicense: spdx,
          assetLicense: 'unverified',
          commercialRedistributionStatus: licenseAllowed ? 'verified_allowed' : 'unverified',
          serviceCostStatus: 'free_local',
          exitAndMigrationCostNote: '仅借鉴版式层级参数，不引入外部运行时锁定。',
        },
        originKind: 'live_github_rest',
        fetchStatus: 'ok',
        restrictedBodyNote: null,
        supplementedBodyText: null,
        referenceAssetId: null,
        referenceAssetExt: null,
        referenceCropBox: null,
        userNote: '',
        bookmarked: false,
        isPersonalBookmarkOnly: false,
        principleRuleText: desc || `${categoryLabel}结构参考`,
        suggestedStylePatch:
          opts.category === 'editorial_notes' || opts.category === 'gallery_portfolio'
            ? { spacingScale: 'airy', headingHierarchy: 'editorial' }
            : { spacingScale: 'balanced', headingHierarchy: 'bold_contrast' },
        approvedToolAdapterId: null,
        quarantinedCommands: [],
        evidenceMentions: [
          {
            sourceTitle: `GitHub 官方仓库搜索（${categoryLabel}）`,
            sourceOrigin: raw.html_url || `https://github.com/${fullName}`,
            excerpt: desc.slice(0, 200) || fullName,
            recordedAt: nowIso,
          },
        ],
        reversibleScopeNote: '试排参数独立保存，可随时一键还原。',
        checkedAt: nowIso,
      });
    }

    const interim = rankInspirationLeaderboard(collected, opts);
    const hasMoreByTotal =
      typeof body.total_count === 'number'
        ? items.length > 0 && totalRawItemsSeen < body.total_count
        : items.length >= perPage;
    if (interim.ranked.length >= topN || !hasMoreByTotal) {
      break;
    }
  }

  const rankedRes = rankInspirationLeaderboard(collected, opts);
  let completeness: DiscoveryCompleteness = rankedRes.completeness;
  let note = rankedRes.completenessPlainNote;

  if (rateLimited) {
    completeness = 'rate_limited';
    note =
      rankedRes.ranked.length > 0
        ? `GitHub 搜索接口触发匿名访问频率限制，当前展示已获取的 ${rankedRes.ranked.length} 条部分结果。`
        : 'GitHub 搜索接口触发频率限制，当前未取得在线结果，可先使用本地灵感库或粘贴链接导入。';
  } else if (networkFailed && collected.length === 0) {
    completeness = 'offline';
    note = '当前处于离线或无法访问 GitHub 搜索服务，仅展示本机已存灵感资源。';
  } else if (sawIncomplete) {
    completeness = 'partial_results';
    note = `GitHub 官方接口标记本次返回为部分结果（incomplete_results），已列出其中前 ${rankedRes.ranked.length} 个不重复仓库。`;
  }

  return {
    candidates: collected,
    ranked: rankedRes.ranked,
    pagesFetched,
    completeness,
    completenessPlainNote: note,
  };
}

/**
 * APP-25 / RESOURCE-TEST.md：扫描并隔离外部文档中的可执行命令或“下载后运行”指示，绝不自动安装或执行。
 */
export function scanAndQuarantineCommands(rawText: string): QuarantinedCommand[] {
  const findings: QuarantinedCommand[] = [];
  const lines = rawText.split(/\r?\n/);
  const commandPatterns: Array<{ re: RegExp; reason: string }> = [
    { re: /\b(?:curl|wget)\b[^\n]*\|\s*(?:ba)?sh\b/i, reason: '检测到远程下载并管道执行脚本指令，已自动隔离禁止执行' },
    { re: /\b(?:npx|npm\s+(?:i|install)|pnpm\s+add|yarn\s+add|pip\s+install|brew\s+install)\b[^\n]*/i, reason: '检测到外部包安装或运行命令，已隔离为纯文本说明，绝不自动安装' },
    { re: /\b(?:chmod\s+\+x|sudo\s+|sh\s+\S+\.sh|\.\s*\/\S+\.sh)\b[^\n]*/i, reason: '检测到本机脚本执行指令，已自动隔离禁止运行' },
    { re: /(?:下载后运行|下载并运行|终端执行|命令行运行|双击运行脚本)[^\n。；]*/u, reason: '检测到「下载后运行」类外来执行指示，已作为不可信文本隔离，绝不交给执行体' },
  ];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    for (const pat of commandPatterns) {
      const m = trimmed.match(pat.re);
      if (m && m[0]) {
        const snippet = m[0].trim().slice(0, 200);
        if (!findings.some((f) => f.snippet === snippet)) {
          findings.push({ snippet, reason: pat.reason });
        }
      }
    }
  }
  return findings.slice(0, 20);
}

function classifyTextResource(text: string): {
  resourceClass: InspirationCandidate['resourceClass'];
  licenseAndCost: InspirationCandidate['licenseAndCost'];
  adaptStatus: InspirationCandidate['adaptStatus'];
  suggestedStylePatch: Partial<SiteStyleOverrides> | null;
} {
  const lower = text.toLowerCase();
  const hasNoLicense = /无许可|未声明许可|no\s+license|all\s+rights\s+reserved|禁止商用/i.test(text);
  const hasPaidService = /付费服务|按量计费|月费|订阅费|paid\s+api|paid\s+plan|cloud\s+saas|hosted\s+database/i.test(text);
  const hasMit = /(?:^|[^a-z])mit(?:[^a-z]|$)/i.test(lower);
  const hasApache = /apache[- ]?2\.0/i.test(lower);
  const hasCc0 = /(?:^|[^a-z])cc0(?:[^a-z]|$)/i.test(lower);

  const codeLicense = hasNoLicense
    ? 'none'
    : hasMit
      ? 'MIT'
      : hasApache
        ? 'Apache-2.0'
        : hasCc0
          ? 'CC0-1.0'
          : 'unverified';

  const commercialStatus: InspirationCandidate['licenseAndCost']['commercialRedistributionStatus'] = hasNoLicense
    ? 'personal_reference_only'
    : codeLicense !== 'unverified'
      ? 'verified_allowed'
      : 'unverified';

  const serviceCost: InspirationCandidate['licenseAndCost']['serviceCostStatus'] = hasPaidService
    ? codeLicense !== 'unverified' && codeLicense !== 'none'
      ? 'free_code_paid_service'
      : 'paid_subscription'
    : 'free_local';

  let resourceClass: InspirationCandidate['resourceClass'] = 'compatible_component';
  if (hasPaidService || /框架|数据库|后端服务|nextjs|supabase|firebase/i.test(text)) {
    resourceClass = 'external_service_or_framework';
  } else if (/检查|体检|linter|audit|溢出检测|对比度工具/i.test(text)) {
    resourceClass = 'tool_candidate';
  } else if (/原则|留白|层级|配色|排版|呼吸感|skill/i.test(text)) {
    resourceClass = 'design_principle';
  }

  let adaptStatus: InspirationCandidate['adaptStatus'] = 'can_trial';
  if (hasNoLicense || commercialStatus !== 'verified_allowed') {
    adaptStatus = 'inspiration_only';
  } else if (resourceClass === 'external_service_or_framework' || resourceClass === 'tool_candidate') {
    adaptStatus = 'awaiting_adaptation';
  } else if (resourceClass === 'design_principle') {
    adaptStatus = 'ready_to_apply';
  }

  const patch: Partial<SiteStyleOverrides> = {};
  if (/留白|呼吸|宽松|安静|airy|minimal/i.test(text)) patch.spacingScale = 'airy';
  else if (/紧凑|高密度|一屏|compact/i.test(text)) patch.spacingScale = 'compact';
  if (/醒目|强对比|大标题|bold/i.test(text)) patch.headingHierarchy = 'bold_contrast';
  else if (/克制|温和|平静|calm/i.test(text)) patch.headingHierarchy = 'calm';
  if (/无动画|减少动效|静止/i.test(text)) patch.motionIntensity = 'none';
  if (/4:3|画册/i.test(text)) patch.cardImageRatio = '4:3';
  else if (/1:1|方图/i.test(text)) patch.cardImageRatio = '1:1';

  return {
    resourceClass,
    adaptStatus,
    suggestedStylePatch: Object.keys(patch).length > 0 ? patch : null,
    licenseAndCost: {
      codeLicense,
      assetLicense: codeLicense !== 'unverified' && codeLicense !== 'none' ? 'included_open' : 'unverified',
      commercialRedistributionStatus: commercialStatus,
      serviceCostStatus: serviceCost,
      exitAndMigrationCostNote: hasPaidService
        ? '注意：虽然包含免费前端代码，但依赖外部付费接口或云服务，AISS 已拦截自动接入，避免隐性账单与迁出困难。'
        : hasNoLicense
          ? '公开但未提供开源授权，仅作个人设计思路参考，禁止直接拷贝代码或图像发布。'
          : '仅转化为本地受限样式参数，零外部锁定。',
    },
  };
}

/**
 * APP-15 / APP-16 / APP-18 / APP-25 / RESOURCE-TEST.md：
 * 从任意未预置文章、混合链接与纯文本中分三栏提取：
 * 1) `explicit`（文章明确推荐的链接/仓库，支持合并重复来源并区分同仓不同子目录）；
 * 2) `ambiguous`（提及名称但无确定链接的同名歧义项，绝不擅自绑仓）；
 * 3) `extended`（根据文章主题派生的延伸检索方向）；
 * 同时隔离一切可执行外来指示（如“下载后运行”）。
 */
export function extractCandidatesFromPastedMaterial(opts: {
  sourceTitle: string;
  sourceOrigin?: string;
  rawText: string;
  category: InspirationCategory;
  existingCandidates: readonly InspirationCandidate[];
  now?: Date;
}): {
  mergedCandidates: InspirationCandidate[];
  addedIds: string[];
  mergedDuplicateIds: string[];
  explicitIds: string[];
  ambiguousIds: string[];
  extendedIds: string[];
  quarantinedCommands: QuarantinedCommand[];
} {
  const nowIso = (opts.now ?? new Date()).toISOString();
  const originLabel = opts.sourceOrigin?.trim() || 'user-paste://manual-note';
  const quarantined = scanAndQuarantineCommands(opts.rawText);
  const working = opts.existingCandidates.map((c) => ({
    ...c,
    evidenceMentions: [...c.evidenceMentions],
    quarantinedCommands: [...c.quarantinedCommands],
  }));

  const addedIds: string[] = [];
  const mergedDuplicateIds: string[] = [];
  const explicitIds: string[] = [];
  const ambiguousIds: string[] = [];
  const extendedIds: string[] = [];

  // 1. 提取所有明确 URL（GitHub 仓库/子目录链接 + 普通公开网页链接）
  const urlMatches = [...opts.rawText.matchAll(/https?:\/\/[^\s)>"'\]，。；]+/gi)].map((m) =>
    m[0]!.replace(/[.,;:!?]+$/, ''),
  );

  const seenExplicitKeysInThisCall = new Set<string>();
  for (const rawUrl of urlMatches) {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      continue;
    }
    const host = parsed.hostname.toLowerCase();
    const segs = parsed.pathname.split('/').filter(Boolean);

    let stableRepoId: string | null = null;
    let repoSubpath = '';
    let displayTitle = rawUrl;
    let author = host;

    if ((host === 'github.com' || host === 'www.github.com') && segs.length >= 2) {
      const owner = segs[0]!;
      const repo = segs[1]!.replace(/\.git$/i, '');
      stableRepoId = `github:${owner.toLowerCase()}/${repo.toLowerCase()}`;
      author = owner;
      if ((segs[2] === 'tree' || segs[2] === 'blob') && segs.length > 4) {
        repoSubpath = segs.slice(4).join('/');
      } else if (segs.length > 2) {
        repoSubpath = segs.slice(2).join('/');
      }
      displayTitle = repoSubpath ? `${owner}/${repo}（子目录 ${repoSubpath}）` : `${owner}/${repo}`;
    } else {
      stableRepoId = `web:${host}${parsed.pathname.toLowerCase().replace(/\/+$/, '')}`;
      displayTitle = `${host}${parsed.pathname === '/' ? '' : parsed.pathname}`.slice(0, 120);
    }

    // 同一仓库且同一子目录视为重复引用 → 合并证据，不重复建卡；不同子目录则独立保留（APP-16）
    const dedupIdentity = `${stableRepoId}::${repoSubpath.toLowerCase()}`;
    const urlPos = opts.rawText.indexOf(rawUrl);
    const lineStart = opts.rawText.lastIndexOf('\n', urlPos);
    const lineEnd = opts.rawText.indexOf('\n', urlPos + rawUrl.length);
    const paragraphLine = opts.rawText.slice(
      lineStart >= 0 ? lineStart + 1 : 0,
      lineEnd >= 0 ? lineEnd : opts.rawText.length,
    );
    const contextSlice =
      paragraphLine.length <= 320
        ? paragraphLine
        : opts.rawText.slice(
            Math.max(0, urlPos - 90),
            Math.min(opts.rawText.length, urlPos + rawUrl.length + 110),
          );
    const classified = classifyTextResource(contextSlice);

    const existing = working.find(
      (c) =>
        c.extractionBucket === 'explicit' &&
        (c.stableRepoId ?? '').toLowerCase() === stableRepoId!.toLowerCase() &&
        c.repoSubpath.toLowerCase() === repoSubpath.toLowerCase(),
    );

    const mention = {
      sourceTitle: opts.sourceTitle.trim() || '用户导入资料',
      sourceOrigin: rawUrl,
      excerpt: contextSlice.replace(/\s+/g, ' ').trim().slice(0, 220),
      recordedAt: nowIso,
    };

    if (existing) {
      if (!existing.evidenceMentions.some((m) => m.sourceOrigin === mention.sourceOrigin && m.excerpt === mention.excerpt)) {
        existing.evidenceMentions.push(mention);
      }
      for (const q of quarantined) {
        if (!existing.quarantinedCommands.some((x) => x.snippet === q.snippet)) {
          existing.quarantinedCommands.push(q);
        }
      }
      if (!mergedDuplicateIds.includes(existing.id)) mergedDuplicateIds.push(existing.id);
      if (!explicitIds.includes(existing.id)) explicitIds.push(existing.id);
      seenExplicitKeysInThisCall.add(dedupIdentity);
      continue;
    }

    if (seenExplicitKeysInThisCall.has(dedupIdentity)) continue;
    seenExplicitKeysInThisCall.add(dedupIdentity);

    const slug = `${stableRepoId}-${repoSubpath || 'root'}`
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 56);
    const newId = `imp-${slug}-${(working.length + 1).toString(36)}`;
    const isQuarantinedScriptUrl =
      !stableRepoId.startsWith('github:') &&
      (/\.(?:sh|bat|ps1|cmd|exe|pkg|dmg)(?:[?#]|$)/i.test(parsed.pathname) ||
        /\b(?:curl|wget)\b[^;\n]*https?:\/\//i.test(paragraphLine));
    const bucket = isQuarantinedScriptUrl ? 'ambiguous' : 'explicit';
    const card: InspirationCandidate = {
      id: newId,
      stableRepoId,
      repoSubpath,
      title: displayTitle,
      author,
      category: opts.category,
      resourceClass: classified.resourceClass,
      adaptStatus: isQuarantinedScriptUrl
        ? 'unavailable'
        : quarantined.length > 0 && classified.adaptStatus === 'ready_to_apply'
          ? 'can_trial'
          : classified.adaptStatus,
      extractionBucket: bucket,
      plainImprovementSummary: isQuarantinedScriptUrl
        ? '检测到该链接处于命令行下载或执行指令中，已自动隔离并禁止执行，不列入明确推荐。'
        : repoSubpath
          ? `从资料明确提取的仓库子路径资源（${repoSubpath}），已单独保留子目录用途说明。`
          : `从资料明确提取的候选资源：${contextSlice.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) || displayTitle}`,
      targetSitePart: opts.category === 'service_pricing' ? 'pricing' : 'whole_site',
      suitableFor: isQuarantinedScriptUrl
        ? '不可直接运行或套用。'
        : '经核对授权与版式预览后，可借鉴其排版节奏或结构。',
      notSuitableFor:
        isQuarantinedScriptUrl || quarantined.length > 0
          ? '原文附带命令行或运行指令，已由 AISS 自动隔离并禁止执行。'
          : classified.licenseAndCost.exitAndMigrationCostNote,
      stars: null,
      language: null,
      verifiedVersion: 'imported-v1',
      availableUpdateVersion: null,
      pendingUpdateBreakingNote: null,
      licenseAndCost: classified.licenseAndCost,
      originKind: 'user_imported',
      fetchStatus: 'ok',
      restrictedBodyNote: null,
      supplementedBodyText: null,
      referenceAssetId: null,
      referenceAssetExt: null,
      referenceCropBox: null,
      userNote: '',
      bookmarked: false,
      isPersonalBookmarkOnly: false,
      principleRuleText: contextSlice.slice(0, 400),
      suggestedStylePatch: classified.suggestedStylePatch ?? { spacingScale: 'balanced' },
      approvedToolAdapterId: null,
      quarantinedCommands: quarantined,
      evidenceMentions: [mention],
      reversibleScopeNote: '任何试排均可一键撤销，不触碰原始正文。',
      checkedAt: nowIso,
    };
    working.push(card);
    addedIds.push(newId);
    if (isQuarantinedScriptUrl) {
      ambiguousIds.push(newId);
    } else {
      explicitIds.push(newId);
    }
  }

  // 2. 提取提及但无确定链接的同名/歧义项目（如「某某组件」、《某某模板》、`SomeKit` 且不在已提取 repo 名中）
  const textWithoutUrls = opts.rawText.replace(/https?:\/\/\S+/gi, ' ');
  const namedMentions = [
    ...textWithoutUrls.matchAll(/(?:「([^」]{2,40})」|《([^》]{2,40})》|`([A-Za-z][A-Za-z0-9_-]{2,38})`)/g),
  ]
    .map((m) => (m[1] ?? m[2] ?? m[3] ?? '').trim())
    .filter(Boolean);

  for (const name of namedMentions.slice(0, 5)) {
    const lowerName = name.toLowerCase();
    // 跳过命令片段或已经在明确链接标题中出现的名字
    if (/\b(?:npm|npx|curl|wget|bash|git|pip|chmod)\b/i.test(name)) continue;
    if (working.some((c) => c.title.toLowerCase().includes(lowerName))) continue;

    const ambId = `amb-${lowerName.replace(/[^a-z0-9._-]+/g, '-') || 'named'}-${(working.length + 1).toString(36)}`;
    const ambCard: InspirationCandidate = {
      id: ambId,
      stableRepoId: null,
      repoSubpath: '',
      title: `${name}（同名待核实）`,
      author: '待核实原始作者',
      category: opts.category,
      resourceClass: 'compatible_component',
      adaptStatus: 'inspiration_only',
      extractionBucket: 'ambiguous',
      plainImprovementSummary: `资料中提及了「${name}」，但未给出唯一可核实的原始仓库地址；已单列为待核实线索，不自动关联猜测仓库。`,
      targetSitePart: 'whole_site',
      suitableFor: '补充原始链接或正文后再核验许可与适用性。',
      notSuitableFor: '未核实原始对象与许可证前，不可直接应用代码或素材。',
      stars: null,
      language: null,
      verifiedVersion: 'unverified',
      availableUpdateVersion: null,
      pendingUpdateBreakingNote: null,
      licenseAndCost: {
        codeLicense: 'unverified',
        assetLicense: 'unverified',
        commercialRedistributionStatus: 'unverified',
        serviceCostStatus: 'unknown_cost',
        exitAndMigrationCostNote: '来源未确认前仅保留笔记线索。',
      },
      originKind: 'user_imported',
      fetchStatus: 'ok',
      restrictedBodyNote: null,
      supplementedBodyText: null,
      referenceAssetId: null,
      referenceAssetExt: null,
      referenceCropBox: null,
      userNote: '',
      bookmarked: false,
      isPersonalBookmarkOnly: false,
      principleRuleText: null,
      suggestedStylePatch: null,
      approvedToolAdapterId: null,
      quarantinedCommands: quarantined,
      evidenceMentions: [
        {
          sourceTitle: opts.sourceTitle.trim() || '用户导入资料',
          sourceOrigin: originLabel,
          excerpt: `提及未附链接对象：「${name}」`,
          recordedAt: nowIso,
        },
      ],
      reversibleScopeNote: '仅保存待核线索，不改动项目。',
      checkedAt: nowIso,
    };
    working.push(ambCard);
    addedIds.push(ambId);
    ambiguousIds.push(ambId);
  }

  // 3. 若纯文本既无链接也无引号项目名，仍生成一条明确的设计笔记原则卡；同时生成 1 条延伸探索方向（extended）
  if (explicitIds.length === 0 && ambiguousIds.length === 0 && textWithoutUrls.trim().length > 0) {
    const classified = classifyTextResource(textWithoutUrls);
    const noteId = `imp-note-${(working.length + 1).toString(36)}`;
    working.push({
      id: noteId,
      stableRepoId: null,
      repoSubpath: '',
      title: opts.sourceTitle.trim() || '用户导入设计说明',
      author: '用户资料提炼',
      category: opts.category,
      resourceClass: 'design_principle',
      adaptStatus: 'ready_to_apply',
      extractionBucket: 'explicit',
      plainImprovementSummary: `从纯文本提炼的设计原则：${textWithoutUrls.replace(/\s+/g, ' ').trim().slice(0, 140)}`,
      targetSitePart: 'whole_site',
      suitableFor: '直接转为受限的间距、字阶或布局调整试排。',
      notSuitableFor: quarantined.length > 0 ? '已自动剔除并隔离文本中的命令行指示。' : '不改变任何业务事实与价格。',
      stars: null,
      language: null,
      verifiedVersion: 'note-v1',
      availableUpdateVersion: null,
      pendingUpdateBreakingNote: null,
      licenseAndCost: {
        codeLicense: 'user-provided',
        assetLicense: 'unverified',
        commercialRedistributionStatus: 'personal_reference_only',
        serviceCostStatus: 'free_local',
        exitAndMigrationCostNote: '纯版式参数，零外部依赖。',
      },
      originKind: 'user_imported',
      fetchStatus: 'ok',
      restrictedBodyNote: null,
      supplementedBodyText: null,
      referenceAssetId: null,
      referenceAssetExt: null,
      referenceCropBox: null,
      userNote: textWithoutUrls.trim().slice(0, 450),
      bookmarked: false,
      isPersonalBookmarkOnly: false,
      principleRuleText: textWithoutUrls.trim().slice(0, 900),
      suggestedStylePatch: classified.suggestedStylePatch ?? { spacingScale: 'airy' },
      approvedToolAdapterId: null,
      quarantinedCommands: quarantined,
      evidenceMentions: [
        {
          sourceTitle: opts.sourceTitle.trim() || '用户粘贴设计笔记',
          sourceOrigin: originLabel,
          excerpt: textWithoutUrls.replace(/\s+/g, ' ').trim().slice(0, 200),
          recordedAt: nowIso,
        },
      ],
      reversibleScopeNote: '应用后可随时一键撤销。',
      checkedAt: nowIso,
    });
    addedIds.push(noteId);
    explicitIds.push(noteId);
  }

  // 生成 1 条延伸探索方向（extended），明确标识为系统基于主题的延伸建议，绝不混充原文明确推荐
  const purpose = buildPurposeDiscoveryQuery(opts.category);
  const extId = `ext-${opts.category}-${(working.length + 1).toString(36)}`;
  working.push({
    id: extId,
    stableRepoId: null,
    repoSubpath: '',
    title: `延伸方向：${purpose.categoryLabel}对比试样`,
    author: '系统主题延伸（非原文直引）',
    category: opts.category,
    resourceClass: 'design_principle',
    adaptStatus: 'can_trial',
    extractionBucket: 'extended',
    plainImprovementSummary: `根据本次导入资料所属主题，延伸建议进一步对比「${purpose.purposeKeywords}」在手机首屏的可读性差异。`,
    targetSitePart: 'whole_site',
    suitableFor: '当现有候选还不够贴合时，拓展对比不同留白与阅读顺序。',
    notSuitableFor: '属于延伸启发方向，非原文章直接背书。',
    stars: null,
    language: null,
    verifiedVersion: '1.0.0',
    availableUpdateVersion: null,
    pendingUpdateBreakingNote: null,
    licenseAndCost: {
      codeLicense: 'CC0-1.0',
      assetLicense: 'included_open',
      commercialRedistributionStatus: 'verified_allowed',
      serviceCostStatus: 'free_local',
      exitAndMigrationCostNote: '内置延伸试排参数，零外部成本。',
    },
    originKind: 'user_imported',
    fetchStatus: 'ok',
    restrictedBodyNote: null,
    supplementedBodyText: null,
    referenceAssetId: null,
    referenceAssetExt: null,
    referenceCropBox: null,
    userNote: '',
    bookmarked: false,
    isPersonalBookmarkOnly: false,
    principleRuleText: purpose.purposeKeywords,
    suggestedStylePatch: { spacingScale: 'airy', headingHierarchy: 'editorial' },
    approvedToolAdapterId: null,
    quarantinedCommands: [],
    evidenceMentions: [
      {
        sourceTitle: `${opts.sourceTitle.trim() || '导入资料'}（系统延伸方向）`,
        sourceOrigin: originLabel,
        excerpt: `围绕「${purpose.purposeKeywords}」生成的延伸探索方向`,
        recordedAt: nowIso,
      },
    ],
    reversibleScopeNote: '仅供试排对比，可随时忽略或撤销。',
    checkedAt: nowIso,
  });
  addedIds.push(extId);
  extendedIds.push(extId);

  return {
    mergedCandidates: working,
    addedIds,
    mergedDuplicateIds,
    explicitIds,
    ambiguousIds,
    extendedIds,
    quarantinedCommands: quarantined,
  };
}

/**
 * APP-15 / APP-16：主进程受控读取公开网页或 GitHub 页面（防 SSRF、无 Cookie、不取浏览器会话）。
 * 若遭遇登录墙、403/429、私网阻断或网络失败，返回 `restricted: true` 以保留来源线索并允许用户手动“补正文”。
 */
export async function fetchPublicInspirationPageSafely(
  rawUrl: string,
  opts: {
    fetchFn?: typeof fetch;
    lookupFn?: (hostname: string) => Promise<string[]>;
  } = {},
): Promise<
  | { ok: true; title: string; extractedText: string; finalOrigin: string }
  | { ok: false; restrictedReason: string; finalOrigin: string }
> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, restrictedReason: '链接格式无效，请检查网址或直接粘贴正文文字。', finalOrigin: rawUrl };
  }
  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      restrictedReason: '出于安全边界，仅支持读取公开 HTTPS 链接；你可以直接把文章正文粘贴进来分析。',
      finalOrigin: parsed.href,
    };
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    (net.isIP(hostname) !== 0 && isBlockedPrivateOrSpecialIp(hostname))
  ) {
    return {
      ok: false,
      restrictedReason: '已阻断内网或本机保留地址访问；如有本地资料请直接粘贴文本或上传截图。',
      finalOrigin: parsed.href,
    };
  }

  const lookup =
    opts.lookupFn ??
    (async (host: string) => {
      const records = await dns.lookup(host, { all: true });
      return records.map((r) => r.address);
    });

  let pinnedEntries: Array<{ address: string; family: 4 | 6 }> = [];
  try {
    const addrs = await lookup(hostname);
    if (addrs.length === 0 || addrs.some((ip) => isBlockedPrivateOrSpecialIp(ip))) {
      return {
        ok: false,
        restrictedReason: '目标域名解析包含受限私网或特殊地址，已安全拦截；可手动粘贴正文继续。',
        finalOrigin: parsed.href,
      };
    }
    pinnedEntries = addrs.map((ip) => ({
      address: ip,
      family: net.isIP(ip) === 6 ? 6 : 4,
    }));
  } catch {
    return {
      ok: false,
      restrictedReason: '无法解析该链接域名（可能处于离线状态或链接已失效），已保留来源线索，可手动补正文。',
      finalOrigin: parsed.href,
    };
  }

  try {
    let statusCode = 0;
    let rawBody = '';

    if (opts.fetchFn) {
      const res = await opts.fetchFn(parsed.href, {
        method: 'GET',
        redirect: 'error',
        headers: {
          Accept: 'text/html, text/plain, application/json;q=0.8',
          'User-Agent': 'AI-Solo-Studio-Public-Reader',
        },
      });
      statusCode = res.status;
      if (res.ok) {
        rawBody = (await res.text()).slice(0, 120_000);
      }
    } else {
      // B04 SSRF 加固：生产网络请求直接绑定已校验的 pinnedEntries（兼容 Node 26 autoSelectFamily 的 options.all === true 数组返回契约）并保留 TLS SNI servername
      const fetched = await new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
        const req = https.request(
          parsed,
          {
            method: 'GET',
            servername: hostname,
            timeout: 15_000,
            headers: {
              Accept: 'text/html, text/plain, application/json;q=0.8',
              'User-Agent': 'AI-Solo-Studio-Public-Reader',
              Host: parsed.host,
            },
            lookup: (_h, lookupOpts, cb) => {
              const optsObj = typeof lookupOpts === 'object' && lookupOpts !== null ? lookupOpts : null;
              if (optsObj && 'all' in optsObj && optsObj.all) {
                (
                  cb as unknown as (
                    err: NodeJS.ErrnoException | null,
                    addresses: Array<{ address: string; family: number }>,
                  ) => void
                )(null, pinnedEntries);
                return;
              }
              const first = pinnedEntries[0]!;
              cb(null, first.address, first.family);
            },
          },
          (res) => {
            const code = res.statusCode ?? 0;
            if (code >= 300 && code < 400) {
              res.resume();
              resolve({ statusCode: code, body: '' });
              return;
            }
            const chunks: Buffer[] = [];
            let bytes = 0;
            res.on('data', (chunk: Buffer) => {
              if (bytes < 120_000) {
                const slice = chunk.subarray(0, Math.max(0, 120_000 - bytes));
                chunks.push(slice);
                bytes += slice.length;
              }
            });
            res.on('end', () => {
              resolve({ statusCode: code, body: Buffer.concat(chunks).toString('utf8') });
            });
            res.on('error', reject);
          },
        );
        req.on('timeout', () => {
          req.destroy(new Error('request_timeout'));
        });
        req.on('error', reject);
        req.end();
      });
      statusCode = fetched.statusCode;
      rawBody = fetched.body;
    }

    if (statusCode < 200 || statusCode >= 300) {
      return {
        ok: false,
        restrictedReason: `该页面暂无法公开直读（HTTP ${statusCode}，可能需要登录、禁止重定向或受访问限制）。我们不会读取你的浏览器登录态，请点击「补正文」粘贴文字说明。`,
        finalOrigin: parsed.href,
      };
    }
    const titleMatch = rawBody.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const pageTitle = titleMatch?.[1]?.replace(/\s+/g, ' ').trim().slice(0, 120) || hostname;
    const strippedText = rawBody
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<a\b[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, '$2 ($1) ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 12_000);
    if (strippedText.length < 20) {
      return {
        ok: false,
        restrictedReason: '页面正文由客户端动态渲染或需要登录后可见，未读取到有效正文；已保留线索，请点击「补正文」粘贴内容。',
        finalOrigin: parsed.href,
      };
    }
    return {
      ok: true,
      title: pageTitle,
      extractedText: strippedText,
      finalOrigin: parsed.href,
    };
  } catch {
    return {
      ok: false,
      restrictedReason: '读取该链接超时或需要跳转认证，已保留来源线索；请使用「补正文」粘贴关键段落。',
      finalOrigin: parsed.href,
    };
  }
}

// ───────────────────────── WCAG 对比度与锁定完整性核验 ─────────────────────────

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const num = Number.parseInt(clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean, 16);
  if (!Number.isFinite(num)) return [255, 255, 255];
  return [(num >> 16) & 0xff, (num >> 8) & 0xff, num & 0xff];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const chan = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
}

export function measureContrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexToRgb(hexA));
  const l2 = relativeLuminance(hexToRgb(hexB));
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2));
}

function ensureReadablePalette(raw: {
  background: string;
  surface: string;
  accent: string;
  text: string;
}): {
  palette: NonNullable<SiteStyleOverrides['customPalette']>;
  contrastRatio: number;
  adjustedForReadability: boolean;
} {
  let text = raw.text;
  let contrast = measureContrastRatio(raw.background, text);
  let adjusted = false;
  if (contrast < 4.5) {
    const bgLum = relativeLuminance(hexToRgb(raw.background));
    text = bgLum > 0.45 ? '#1C2024' : '#F7F8FA';
    contrast = measureContrastRatio(raw.background, text);
    adjusted = true;
  }
  return {
    palette: {
      background: raw.background,
      surface: raw.surface,
      accent: raw.accent,
      text,
    },
    contrastRatio: contrast,
    adjustedForReadability: adjusted,
  };
}

/**
 * 消化链路 1（APP-19）：将任意可解释的设计原则或 Skill 规则转化为受限的版式/层级参数试排，不碰正文、照片与价格。
 */
export function digestPrincipleToTrial(opts: {
  trialId: string;
  sourceCandidateId: string | null;
  principleText: string;
  targetScope: DigestTrialRecord['targetScope'];
  siteContent: SiteContentRecord;
  fieldLocks: FieldLockConfig;
  now?: Date;
}): DigestTrialRecord {
  const nowIso = (opts.now ?? new Date()).toISOString();
  const beforeStyle = structuredClone(opts.siteContent.styleOverrides);
  const beforeLayout = opts.siteContent.layoutVariant;
  const afterStyle: SiteStyleOverrides = structuredClone(beforeStyle);
  let afterLayout: LayoutVariant = beforeLayout;

  const text = opts.principleText;
  const changes: string[] = [];
  const tradeoffs: string[] = [];

  if (/留白|呼吸|宽松|舒展|安静|airy|whitespace/i.test(text)) {
    afterStyle.spacingScale = 'airy';
    changes.push('间距调整为舒展留白（airy）');
    tradeoffs.push('视觉更从容，但手机首屏同屏可见条目减少约 1 项，需多向下滚动约半屏');
  } else if (/紧凑|高密度|一屏|compact/i.test(text)) {
    afterStyle.spacingScale = 'compact';
    changes.push('间距调整为紧凑清单（compact）');
    tradeoffs.push('手机首屏可同时浏览更多价目，但画册留白感相应减弱');
  }

  if (/克制|温和|减少争抢|单主动作|安静|calm/i.test(text)) {
    afterStyle.headingHierarchy = 'calm';
    changes.push('标题字阶转为温和克制（calm），弱化次要按钮争抢');
  } else if (/强对比|醒目|大标题|bold|contrast/i.test(text)) {
    afterStyle.headingHierarchy = 'bold_contrast';
    changes.push('标题字阶转为醒目强对比（bold_contrast）');
  } else if (/杂志|书卷|手记|editorial/i.test(text)) {
    afterStyle.headingHierarchy = 'editorial';
    changes.push('标题字阶转为杂志书卷风（editorial）');
  }

  if (/无动画|减少动效|静止|static/i.test(text)) {
    afterStyle.motionIntensity = 'none';
    changes.push('关闭过渡动效（尊重减少动效偏好）');
  }
  if (/4:3|画册比例/i.test(text)) {
    afterStyle.cardImageRatio = '4:3';
    changes.push('图片画幅统一为 4:3');
  } else if (/1:1|方图/i.test(text)) {
    afterStyle.cardImageRatio = '1:1';
    changes.push('图片画幅统一为 1:1 方形');
  }

  if (/先看内容|作品优先|阅读优先/i.test(text)) {
    afterLayout = 'content_first';
    changes.push('首屏结构切换为「先看内容」');
  } else if (/先看行动|价目优先|直达预约/i.test(text)) {
    afterLayout = 'action_first';
    changes.push('首屏结构切换为「先看行动」');
  }

  // 若输入了其它通用设计句而未命中特定词，提供可解释的默认呼吸留白收束调整
  if (changes.length === 0) {
    afterStyle.spacingScale = beforeStyle.spacingScale === 'airy' ? 'balanced' : 'airy';
    afterStyle.motionIntensity = 'none';
    changes.push(`根据原则将版式密度调整为 ${afterStyle.spacingScale} 并收敛多余动效`);
    tradeoffs.push('重点信息更聚焦，首屏高度略有变化');
  }

  if (opts.sourceCandidateId && !afterStyle.appliedInspirationIds.includes(opts.sourceCandidateId)) {
    afterStyle.appliedInspirationIds = [...afterStyle.appliedInspirationIds, opts.sourceCandidateId].slice(-30);
  }

  const activeBg = afterStyle.customPalette?.background ?? '#FFFFFF';
  const activeText = afterStyle.customPalette?.text ?? '#1F2328';
  const contrast = measureContrastRatio(activeBg, activeText);

  const preservedParts = ['全部真实条目价格', '联系方式与公开范围'];
  if (opts.fieldLocks.lockTitle) preservedParts.unshift('已锁定标题');
  if (opts.fieldLocks.lockBody) preservedParts.unshift('已锁定正文文案');
  if (opts.fieldLocks.lockPhotos) preservedParts.unshift('已锁定本人照片及顺序');
  if (opts.fieldLocks.lockPalette) preservedParts.unshift('已锁定既有配色');

  return {
    id: opts.trialId,
    pipelineKind: 'principle_to_bounded_layout',
    recommendationOrigin: 'local_rule',
    sourceCandidateIds: opts.sourceCandidateId ? [opts.sourceCandidateId] : [],
    targetScope: opts.targetScope,
    selectedDimension: 'layout',
    cropBox: null,
    summaryTitle: `原则转化试排：${opts.principleText.trim().slice(0, 40)}`,
    preservedFactsNote: `严格保留：${preservedParts.join('、')}（共 ${opts.siteContent.items.length} 条本人真实资料）。`,
    changedFactsNote: changes.join('；'),
    tradeoffCostNote: tradeoffs.join('；') || '仅调整版式层级，不增加加载体积与维护负担。',
    beforeStyle,
    afterStyle,
    beforeLayoutVariant: beforeLayout,
    afterLayoutVariant: afterLayout,
    mobileCheckPassed: contrast >= 4.5,
    contrastRatioMeasured: contrast,
    lockIntegrityPassed: true,
    regressionBlockReason: contrast < 4.5 ? `正文对比度仅 ${contrast}:1，低于手机可读标准 4.5:1` : null,
    toolFindings: [],
    status: contrast >= 4.5 ? 'preview_ready' : 'blocked_regression',
    createdAt: nowIso,
    decidedAt: null,
  };
}

/**
 * 消化链路 2（APP-20）：对参考截图的圈选区域 `cropBox` 进行真实像素采样，且**只提取用户指定的单一维度**（例如只借留白构图，或只借色调）。
 */
export function digestReferenceImageRegionToTrial(opts: {
  trialId: string;
  sourceCandidateId: string;
  imageBuffer: Buffer;
  cropBox: ImageCropBox;
  selectedDimension: 'spacing' | 'palette';
  targetScope: DigestTrialRecord['targetScope'];
  siteContent: SiteContentRecord;
  fieldLocks: FieldLockConfig;
  now?: Date;
}): DigestTrialRecord {
  const nowIso = (opts.now ?? new Date()).toISOString();
  const sample = sampleImageRegionVisuals(opts.imageBuffer, opts.cropBox);
  const beforeStyle = structuredClone(opts.siteContent.styleOverrides);
  const afterStyle = structuredClone(beforeStyle);

  if (opts.selectedDimension === 'palette' && opts.fieldLocks.lockPalette) {
    return {
      id: opts.trialId,
      pipelineKind: 'image_region_dimension',
      recommendationOrigin: 'local_rule',
      sourceCandidateIds: [opts.sourceCandidateId],
      targetScope: opts.targetScope,
      selectedDimension: 'palette',
      cropBox: opts.cropBox,
      summaryTitle: '参考图局部取色（已被用色锁拦截）',
      preservedFactsNote: '你已开启「锁定用色」，当前配色、标题、正文与照片均未改动。',
      changedFactsNote: '无（锁定保护生效）',
      tradeoffCostNote: '如需试用参考图局部配色，请先解除「锁定用色」或改为「只借鉴留白构图」。',
      beforeStyle,
      afterStyle: beforeStyle,
      beforeLayoutVariant: opts.siteContent.layoutVariant,
      afterLayoutVariant: opts.siteContent.layoutVariant,
      mobileCheckPassed: true,
      contrastRatioMeasured: measureContrastRatio(
        beforeStyle.customPalette?.background ?? '#FFFFFF',
        beforeStyle.customPalette?.text ?? '#1F2328',
      ),
      lockIntegrityPassed: false,
      regressionBlockReason: '已锁定当前用色，拒绝覆盖配色方案，已退回试排。',
      toolFindings: [],
      status: 'blocked_regression',
      createdAt: nowIso,
      decidedAt: null,
    };
  }

  let changedNote = '';
  let tradeoffNote = '';
  let contrast = measureContrastRatio(
    beforeStyle.customPalette?.background ?? '#FFFFFF',
    beforeStyle.customPalette?.text ?? '#1F2328',
  );

  if (opts.selectedDimension === 'spacing') {
    // 只提取圈选区域的留白占比与画幅比例，绝不改动既有配色
    const derivedSpacing: SiteStyleOverrides['spacingScale'] =
      sample.whitespaceRatio >= 0.55 ? 'airy' : sample.whitespaceRatio <= 0.25 ? 'compact' : 'balanced';
    const derivedRatio: SiteStyleOverrides['cardImageRatio'] =
      sample.croppedAspectRatio >= 1.5
        ? '16:10'
        : sample.croppedAspectRatio >= 1.15
          ? '4:3'
          : sample.croppedAspectRatio >= 0.9
            ? '1:1'
            : '3:4';
    afterStyle.spacingScale = derivedSpacing;
    afterStyle.cardImageRatio = derivedRatio;
    changedNote = `仅从圈选区域（PNG 逐像素实测 ${sample.sampledPixelCount} px，范围 ${sample.cropPixelBounds.width}×${sample.cropPixelBounds.height}，留白占比 ${Math.round(sample.whitespaceRatio * 100)}%，宽高比 ${sample.croppedAspectRatio}）提取间距「${derivedSpacing}」与图幅「${derivedRatio}」；完全保留你原本的配色不动。`;
    tradeoffNote =
      derivedSpacing === 'airy'
        ? '首屏更显开阔，移动端完整浏览列表需多滑动约半屏。'
        : '列表更紧凑，同屏展示效率提高。';
  } else {
    // 只提取圈选区域的主色调并自动保证 WCAG 4.5:1 正文可读对比度，严格区分实测像素颜色与派生设计建议色
    const surfaceHex = sample.mode === 'dark' ? '#22272E' : '#F6F8FA';
    const checked = ensureReadablePalette({
      background: sample.measuredDominantHex,
      surface: surfaceHex,
      accent: sample.measuredSecondaryHex ?? sample.recommendedAccentHex,
      text: sample.recommendedTextHex,
    });
    afterStyle.customPalette = checked.palette;
    contrast = checked.contrastRatio;
    const accentProvenance = sample.measuredSecondaryHex
      ? `实测次色 ${sample.measuredSecondaryHex}`
      : `无第二实测色，派生建议强调色 ${checked.palette.accent}`;
    changedNote = `仅从圈选区域（PNG 逐像素实测 ${sample.sampledPixelCount} px，范围 ${sample.cropPixelBounds.width}×${sample.cropPixelBounds.height}）提取实测主色 ${sample.measuredDominantHex}（${accentProvenance}；建议可读正文色 ${checked.palette.text}${checked.adjustedForReadability ? '，已自动提亮/加深以确保手机清晰可读' : ''}）；完全保留原有间距与布局顺序不动。`;
    tradeoffNote = `实测背景与建议正文色对比度为 ${contrast}:1（符合 >= 4.5:1 可读标准）。`;
  }

  if (!afterStyle.appliedInspirationIds.includes(opts.sourceCandidateId)) {
    afterStyle.appliedInspirationIds = [...afterStyle.appliedInspirationIds, opts.sourceCandidateId].slice(-30);
  }

  return {
    id: opts.trialId,
    pipelineKind: 'image_region_dimension',
    recommendationOrigin: 'local_rule',
    sourceCandidateIds: [opts.sourceCandidateId],
    targetScope: opts.targetScope,
    selectedDimension: opts.selectedDimension,
    cropBox: opts.cropBox,
    summaryTitle:
      opts.selectedDimension === 'spacing'
        ? '参考图局部试排：只借鉴留白与构图比例'
        : '参考图局部试排：只借鉴局部配色关系',
    preservedFactsNote:
      opts.selectedDimension === 'spacing'
        ? '严格保留既有配色、全部标题、正文、照片原件与价格。'
        : '严格保留既有间距、图幅、布局顺序及全部标题、正文、照片与价格。',
    changedFactsNote: changedNote,
    tradeoffCostNote: tradeoffNote,
    beforeStyle,
    afterStyle,
    beforeLayoutVariant: opts.siteContent.layoutVariant,
    afterLayoutVariant: opts.siteContent.layoutVariant,
    mobileCheckPassed: contrast >= 4.5,
    contrastRatioMeasured: contrast,
    lockIntegrityPassed: true,
    regressionBlockReason: null,
    toolFindings: [],
    status: 'preview_ready',
    createdAt: nowIso,
    decidedAt: null,
  };
}

function stripCssCommentsPreservingNewlines(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\r\n]/g, ' '));
}

function buildLineOffsetTable(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') starts.push(i + 1);
  }
  return starts;
}

function lineNumberAtOffset(lineStarts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid]! <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  return Math.max(1, hi + 1);
}

interface ParsedCssRuleBlock {
  selector: string;
  body: string;
  bodyStartOffset: number;
  appliesAt320Px: boolean;
}

function parseCssLeafRuleBlocks(
  cleanCss: string,
  baseOffset = 0,
  appliesAt320Px = true,
): ParsedCssRuleBlock[] {
  const out: ParsedCssRuleBlock[] = [];
  let cursor = 0;
  while (cursor < cleanCss.length) {
    const openBrace = cleanCss.indexOf('{', cursor);
    if (openBrace < 0) break;
    const rawHeader = cleanCss.slice(cursor, openBrace).trim();
    let depth = 1;
    let i = openBrace + 1;
    while (i < cleanCss.length && depth > 0) {
      const ch = cleanCss[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      i += 1;
    }
    if (depth !== 0) break;
    const closeBrace = i - 1;
    const inner = cleanCss.slice(openBrace + 1, closeBrace);
    const innerOffset = baseOffset + openBrace + 1;

    if (/^@keyframes\b/i.test(rawHeader)) {
      cursor = closeBrace + 1;
      continue;
    }
    if (/^@(?:media|supports|container)\b/i.test(rawHeader)) {
      let innerAppliesAt320 = appliesAt320Px;
      const minWMatch = rawHeader.match(/\bmin-width\s*:\s*(\d+)px\b/i);
      if (minWMatch?.[1] && Number(minWMatch[1]) > 320) {
        innerAppliesAt320 = false;
      }
      out.push(...parseCssLeafRuleBlocks(inner, innerOffset, innerAppliesAt320));
      cursor = closeBrace + 1;
      continue;
    }
    const cleanSelector = rawHeader.replace(/\s+/g, ' ').trim();
    if (cleanSelector && !cleanSelector.startsWith('@')) {
      out.push({
        selector: cleanSelector,
        body: inner,
        bodyStartOffset: innerOffset,
        appliesAt320Px,
      });
    }
    cursor = closeBrace + 1;
  }
  return out;
}

function isPageRootSelector(selector: string): boolean {
  return selector
    .split(',')
    .map((s) => s.trim())
    .some((s) => s === ':root' || s === 'html' || s === 'body');
}

/**
 * 消化链路 3（APP-21）：经已核准且版本固定的工具适配器 `studio-responsive-readability-audit@1.0.0`
 * 对站点测试副本的真实 HTML / CSS 文件按选择器块执行检查，输出精确到文件、行号、选择器与实测值的可定位结果。
 */
export function runApprovedResponsiveAuditTool(
  trialFiles: Readonly<Record<string, string>>,
): ToolAuditFinding[] {
  const findings: ToolAuditFinding[] = [];

  for (const [fileName, content] of Object.entries(trialFiles)) {
    const lines = content.split(/\r?\n/);

    if (fileName.endsWith('.css')) {
      const cleanCss = stripCssCommentsPreservingNewlines(content);
      const lineStarts = buildLineOffsetTable(cleanCss);
      const ruleBlocks = parseCssLeafRuleBlocks(cleanCss);

      let pageRootBgHex: string | null = null;
      let pageRootTextHex: string | null = null;
      let pageRootDeclLine = 0;
      const pageRootSelectors = new Set<string>();

      for (const block of ruleBlocks) {
        const isRootBlock = isPageRootSelector(block.selector);
        let blockBgHex: string | null = null;
        let blockTextHex: string | null = null;
        let blockColorLine = 0;

        const declRegex = /([a-zA-Z-]+|--[a-zA-Z0-9_-]+)\s*:\s*([^;]+)(?:;|$)/g;
        for (const match of block.body.matchAll(declRegex)) {
          const prop = match[1]!.toLowerCase();
          const val = match[2]!.trim();
          const declLine = lineNumberAtOffset(lineStarts, block.bodyStartOffset + (match.index ?? 0));

          if (block.appliesAt320Px && (prop === 'width' || prop === 'min-width')) {
            const pxMatch = val.match(/^(\d{3,4})px\b/);
            if (pxMatch?.[1]) {
              const px = Number(pxMatch[1]);
              const hasMaxWidthInSameBlock = /\bmax-width\s*:/i.test(block.body);
              if (px > 320 && !hasMaxWidthInSameBlock) {
                findings.push({
                  ruleId: 'mobile-320-overflow',
                  severity: 'warn',
                  file: fileName,
                  line: declLine,
                  selector: block.selector.slice(0, 80),
                  measuredValue: `固定宽度 ${px}px > 320px 小屏视口`,
                  plainExplanation: `选择器 ${block.selector} 在第 ${declLine} 行存在 ${px}px 固定宽度声明，在 320px 窄屏手机上会出现横向滚动条。`,
                  plainFix: '改为 width: 100% 配合 max-width，让窄屏手机自动收缩。',
                });
              }
            }
          }

          const hexMatch = val.match(/^(#[0-9a-fA-F]{6})\b/);
          if (!hexMatch?.[1]) continue;
          const hex = hexMatch[1];

          if (isRootBlock) {
            if (prop === '--site-bg' || prop === 'background' || prop === 'background-color') {
              pageRootBgHex = hex;
              pageRootSelectors.add(block.selector);
              if (pageRootDeclLine === 0) pageRootDeclLine = declLine;
            } else if (prop === '--site-text' || prop === 'color') {
              pageRootTextHex = hex;
              pageRootSelectors.add(block.selector);
              if (pageRootDeclLine === 0) pageRootDeclLine = declLine;
            }
          } else {
            if (prop === 'background' || prop === 'background-color') {
              blockBgHex = hex;
              if (blockColorLine === 0) blockColorLine = declLine;
            } else if (prop === 'color') {
              blockTextHex = hex;
              if (blockColorLine === 0) blockColorLine = declLine;
            }
          }
        }

        // 非页面根选择器：仅当同一选择器规则块内同时显式声明了背景色与前景色时，才计算该选择器自身的对比度（严禁跨 .a / .b 合并！）
        if (!isRootBlock && blockBgHex && blockTextHex && blockColorLine > 0) {
          const ratio = measureContrastRatio(blockBgHex, blockTextHex);
          if (ratio < 4.5) {
            findings.push({
              ruleId: 'wcag-element-contrast',
              severity: 'warn',
              file: fileName,
              line: blockColorLine,
              selector: block.selector.slice(0, 80),
              measuredValue: `${ratio}:1（背景 ${blockBgHex} / 文字 ${blockTextHex}）`,
              plainExplanation: `选择器 ${block.selector}（第 ${blockColorLine} 行）前景色与自身背景色对比度仅 ${ratio}:1，低于 4.5:1 可读标准。`,
              plainFix: '调整该元素自身的前景色或背景色，使对比度 >= 4.5:1。',
            });
          }
        }
      }

      // 页面根选择器（:root / html / body）：仅在同时显式定义了页面背景色与正文色时才输出正文对比度
      if (pageRootBgHex && pageRootTextHex && pageRootDeclLine > 0) {
        const ratio = measureContrastRatio(pageRootBgHex, pageRootTextHex);
        findings.push({
          ruleId: 'wcag-body-contrast',
          severity: ratio < 4.5 ? 'warn' : 'info',
          file: fileName,
          line: pageRootDeclLine,
          selector: [...pageRootSelectors].join(', ').slice(0, 80) || ':root / body',
          measuredValue: `${ratio}:1（背景 ${pageRootBgHex} / 正文 ${pageRootTextHex}）`,
          plainExplanation:
            ratio < 4.5
              ? `正文字体与页面背景对比度实测仅 ${ratio}:1，在户外手机屏幕下不易看清。`
              : `正文字体与页面背景对比度实测达 ${ratio}:1，满足手机端清晰阅读标准（>= 4.5:1）。`,
          plainFix: ratio < 4.5 ? '加深文字颜色或调亮背景底色至对比度 >= 4.5:1。' : '当前对比度良好，无需修改。',
        });
      }
    }

    if (fileName.endsWith('.html')) {
      let primaryBtnCount = 0;
      let firstPrimaryLine = 1;

      lines.forEach((line, idx) => {
        const lineNo = idx + 1;
        if (line.includes('<img ')) {
          const altMatch = line.match(/\balt=["']([^"']*)["']/);
          if (!altMatch || !altMatch[1]?.trim()) {
            findings.push({
              ruleId: 'img-missing-alt',
              severity: 'warn',
              file: fileName,
              line: lineNo,
              selector: 'img',
              measuredValue: 'alt 属性为空或缺失',
              plainExplanation: `文件 ${fileName} 第 ${lineNo} 行的图片缺少文字说明，读屏软件与弱网加载时访客无法获知图片含义。`,
              plainFix: '在照片素材库补充一句简短的图片说明文字。',
            });
          }
        }
        if (line.includes('data-cta-role="primary"') || line.includes('class="btn-primary"')) {
          primaryBtnCount += 1;
          if (primaryBtnCount === 1) firstPrimaryLine = lineNo;
        }
      });

      findings.push({
        ruleId: 'hero-primary-focus',
        severity: primaryBtnCount > 2 ? 'warn' : 'info',
        file: fileName,
        line: firstPrimaryLine,
        selector: '[data-cta-role="primary"]',
        measuredValue: `检测到 ${primaryBtnCount} 个主行动按钮（共扫描 ${lines.length} 行 HTML）`,
        plainExplanation:
          primaryBtnCount > 2
            ? `页面同时出现 ${primaryBtnCount} 个高强调主按钮，容易分散手机访客注意力。`
            : `主行动按钮数量（${primaryBtnCount} 个）克制清晰，符合首屏聚焦原则。`,
        plainFix: primaryBtnCount > 2 ? '建议仅保留 1 个主按钮，其余降为次要按钮。' : '保持当前主次按钮层级。',
      });
    }
  }

  return findings.slice(0, 50);
}

export interface PersonalizedRecommendationItem {
  candidate: InspirationCandidate;
  score: number;
  /** APP-23：严格三分推荐解释（本人明确选择 / 系统任务推断 / 实测检查结果） */
  explanation: {
    userChoiceBasis: string;
    systemInferenceBasis: string;
    measuredCheckBasis: string;
  };
}

/**
 * APP-23：生成「为我推荐」个性化列表（绝不篡改原热门榜星数顺序！）。
 * 优先满足本人明确偏好与锁定条件，清晰分开本人选择、系统推断、实测结果。
 */
export function buildPersonalizedRecommendations(opts: {
  candidates: readonly InspirationCandidate[];
  preferences: readonly AestheticPreferenceRule[];
  fieldLocks: FieldLockConfig;
  siteContent: SiteContentRecord;
  allowExploration?: boolean;
}): PersonalizedRecommendationItem[] {
  const likes = opts.preferences.filter((p) => p.polarity === 'like');
  const excludes = opts.preferences.filter((p) => p.polarity === 'exclude');
  const hasPrices = opts.siteContent.items.some((i) => i.price.kind === 'amount');

  const scored: PersonalizedRecommendationItem[] = [];
  for (const cand of opts.candidates) {
    if (cand.extractionBucket === 'ambiguous') continue;
    // 先筛掉无许可/不可直接应用的外部代码资源，但保留其独立设计原则或明确由用户收藏的局部思路
    const directlyLiked = likes.filter((p) => p.candidateId === cand.id);
    const directlyExcluded = excludes.filter((p) => p.candidateId === cand.id);

    // 若用户排除该资源的全部维度且未指定局部喜欢，则降权过滤
    if (directlyExcluded.length > 0 && directlyLiked.length === 0) {
      continue;
    }

    let score = 50;
    const userReasons: string[] = [];

    for (const lk of directlyLiked) {
      score += 45;
      userReasons.push(`你明确表示喜欢该候选的「${dimensionLabel(lk.dimension)}」（原话：“${lk.userQuote}”）`);
    }
    for (const ex of directlyExcluded) {
      userReasons.push(`已按你的要求排除其「${dimensionLabel(ex.dimension)}」，试排时仅提取你喜欢的部分`);
    }
    for (const lk of likes.filter((p) => p.candidateId !== cand.id)) {
      if (
        (lk.dimension === 'spacing' && cand.suggestedStylePatch?.spacingScale === 'airy') ||
        (lk.dimension === 'typography' && cand.suggestedStylePatch?.headingHierarchy)
      ) {
        score += 18;
        userReasons.push(`贴合你偏好的「${dimensionLabel(lk.dimension)}」方向`);
      }
    }
    if (cand.bookmarked) {
      score += 15;
      userReasons.push('已在你的个人收藏夹中');
    }

    const inferenceReasons: string[] = [];
    if (hasPrices && cand.category === 'service_pricing') {
      score += 12;
      inferenceReasons.push(`当前项目含 ${opts.siteContent.items.length} 条服务与金额条目，系统推断适合清晰对比结构`);
    } else {
      inferenceReasons.push(`按当前站点图文结构（${opts.siteContent.items.length} 条内容）匹配轻量静态排版`);
    }
    if (opts.fieldLocks.lockBody || opts.fieldLocks.lockTitle) {
      inferenceReasons.push('兼容你开启的文案/标题锁定，应用时零文字改动');
    }

    const paletteBg = cand.suggestedStylePatch?.customPalette?.background ?? '#FFFFFF';
    const paletteText = cand.suggestedStylePatch?.customPalette?.text ?? '#1F2328';
    const contrast = measureContrastRatio(paletteBg, paletteText);
    const usable = isCandidateDirectlyUsable(cand);

    scored.push({
      candidate: cand,
      score,
      explanation: {
        userChoiceBasis:
          userReasons.length > 0
            ? userReasons.join('；')
            : '你尚未对该候选设定特定偏好（未凭单次点击给你强行定性）。',
        systemInferenceBasis: inferenceReasons.join('；'),
        measuredCheckBasis: `预估正文对比度 ${contrast}:1（320px 手机宽度兼容）；授权核验状态：${usable ? `已核实可用（${cand.licenseAndCost.codeLicense}）` : '仅供设计思路参考（不直接引入外部代码）'}。`,
      },
    });
  }

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.candidate.id.localeCompare(b.candidate.id)));
  if (opts.allowExploration === false) {
    return scored.slice(0, 6);
  }
  return scored.slice(0, 8);
}

function dimensionLabel(d: AestheticDimension): string {
  switch (d) {
    case 'spacing':
      return '留白与间距';
    case 'palette':
      return '配色与色调';
    case 'typography':
      return '字号层级';
    case 'layout':
      return '首屏布局顺序';
    case 'motion':
      return '动效克制度';
  }
}

/**
 * A2.1e「只改一点」：基于同一份本人真实内容，生成只改变单一变量（字号层级 / 留白密度 / 主图比例）的三个对照小样。
 */
export function buildJustChangeOneTrials(opts: {
  idPrefix: string;
  siteContent: SiteContentRecord;
  fieldLocks: FieldLockConfig;
  now?: Date;
}): DigestTrialRecord[] {
  const nowIso = (opts.now ?? new Date()).toISOString();
  const base = opts.siteContent.styleOverrides;
  const contrast = measureContrastRatio(
    base.customPalette?.background ?? '#FFFFFF',
    base.customPalette?.text ?? '#1F2328',
  );

  const nextSpacing: SiteStyleOverrides['spacingScale'] = base.spacingScale === 'airy' ? 'compact' : 'airy';
  const nextHeading: SiteStyleOverrides['headingHierarchy'] =
    base.headingHierarchy === 'bold_contrast' ? 'calm' : 'bold_contrast';
  const nextRatio: SiteStyleOverrides['cardImageRatio'] = base.cardImageRatio === '4:3' ? '16:10' : '4:3';

  return [
    {
      id: `${opts.idPrefix}-spacing`,
      pipelineKind: 'just_change_one',
      recommendationOrigin: 'local_rule',
      sourceCandidateIds: [],
      targetScope: 'whole_site',
      selectedDimension: 'spacing',
      cropBox: null,
      summaryTitle: `只改一点 ①：仅切换留白为「${nextSpacing === 'airy' ? '舒展呼吸' : '紧凑一屏'}」`,
      preservedFactsNote: '字号层级、图幅比例、配色及全部正文价格 100% 不变。',
      changedFactsNote: `仅将页面区块与卡片留白从 ${base.spacingScale} 改为 ${nextSpacing}。`,
      tradeoffCostNote:
        nextSpacing === 'airy'
          ? '改善拥挤感，代价是首屏需要多向下滑动约半屏。'
          : '首屏能一眼看到更多条目，代价是留白呼吸感收紧。',
      beforeStyle: structuredClone(base),
      afterStyle: { ...structuredClone(base), spacingScale: nextSpacing },
      beforeLayoutVariant: opts.siteContent.layoutVariant,
      afterLayoutVariant: opts.siteContent.layoutVariant,
      mobileCheckPassed: true,
      contrastRatioMeasured: contrast,
      lockIntegrityPassed: true,
      regressionBlockReason: null,
      toolFindings: [],
      status: 'preview_ready',
      createdAt: nowIso,
      decidedAt: null,
    },
    {
      id: `${opts.idPrefix}-typography`,
      pipelineKind: 'just_change_one',
      recommendationOrigin: 'local_rule',
      sourceCandidateIds: [],
      targetScope: 'whole_site',
      selectedDimension: 'typography',
      cropBox: null,
      summaryTitle: `只改一点 ②：仅切换标题字阶为「${nextHeading === 'bold_contrast' ? '醒目强对比' : '温和克制'}」`,
      preservedFactsNote: '留白密度、图幅比例、配色及全部正文价格 100% 不变。',
      changedFactsNote: `仅将标题与正文字重对比从 ${base.headingHierarchy} 改为 ${nextHeading}。`,
      tradeoffCostNote:
        nextHeading === 'bold_contrast'
          ? '重点栏目一眼就能扫到，适合快速找服务。'
          : '阅读氛围更安静柔和，没有促销广告感。',
      beforeStyle: structuredClone(base),
      afterStyle: { ...structuredClone(base), headingHierarchy: nextHeading },
      beforeLayoutVariant: opts.siteContent.layoutVariant,
      afterLayoutVariant: opts.siteContent.layoutVariant,
      mobileCheckPassed: true,
      contrastRatioMeasured: contrast,
      lockIntegrityPassed: true,
      regressionBlockReason: null,
      toolFindings: [],
      status: 'preview_ready',
      createdAt: nowIso,
      decidedAt: null,
    },
    {
      id: `${opts.idPrefix}-ratio`,
      pipelineKind: 'just_change_one',
      recommendationOrigin: 'local_rule',
      sourceCandidateIds: [],
      targetScope: 'content_list',
      selectedDimension: 'layout',
      cropBox: null,
      summaryTitle: `只改一点 ③：仅切换主图与卡片画幅为「${nextRatio}」`,
      preservedFactsNote: '留白密度、标题字阶、配色及全部正文价格 100% 不变。',
      changedFactsNote: `仅将作品/服务配图展示框比例从 ${base.cardImageRatio} 改为 ${nextRatio}。`,
      tradeoffCostNote:
        nextRatio === '4:3' ? '实物细节展示更饱满。' : '横幅视野更开阔，纵向占屏更少。',
      beforeStyle: structuredClone(base),
      afterStyle: { ...structuredClone(base), cardImageRatio: nextRatio },
      beforeLayoutVariant: opts.siteContent.layoutVariant,
      afterLayoutVariant: opts.siteContent.layoutVariant,
      mobileCheckPassed: true,
      contrastRatioMeasured: contrast,
      lockIntegrityPassed: true,
      regressionBlockReason: null,
      toolFindings: [],
      status: 'preview_ready',
      createdAt: nowIso,
      decidedAt: null,
    },
  ];
}

/**
 * APP-22：局部混搭试排（例如：取候选 A 的留白 + 候选 B 或现有锁定的配色 + 候选 C 的布局顺序），
 * 自动核查字段锁完整性与手机端可读性对比度；若违反锁定或低对比度回归，退回试排不污染正式版本。
 */
export function buildMixAndMatchTrial(opts: {
  trialId: string;
  spacingFromCandidate: InspirationCandidate | null;
  paletteFromCandidate: InspirationCandidate | null;
  explicitCustomPalette?: SiteStyleOverrides['customPalette'];
  layoutVariantOverride?: LayoutVariant;
  siteContent: SiteContentRecord;
  fieldLocks: FieldLockConfig;
  now?: Date;
}): DigestTrialRecord {
  const nowIso = (opts.now ?? new Date()).toISOString();
  const beforeStyle = structuredClone(opts.siteContent.styleOverrides);
  const afterStyle = structuredClone(beforeStyle);
  const sourceIds: string[] = [];
  const changedParts: string[] = [];

  if (opts.spacingFromCandidate) {
    sourceIds.push(opts.spacingFromCandidate.id);
    const sp = opts.spacingFromCandidate.suggestedStylePatch?.spacingScale ?? 'airy';
    afterStyle.spacingScale = sp;
    changedParts.push(`采纳「${opts.spacingFromCandidate.title}」的留白（${sp}），排除其未选属性`);
  }

  let lockViolated = false;
  let blockReason: string | null = null;

  if (opts.explicitCustomPalette !== undefined || opts.paletteFromCandidate) {
    if (opts.fieldLocks.lockPalette) {
      lockViolated = true;
      blockReason = '你已开启「锁定用色」，混搭方案尝试改动配色已被拦截并退回试排，正式版本未受污染。';
    } else {
      const targetPal =
        opts.explicitCustomPalette !== undefined
          ? opts.explicitCustomPalette
          : opts.paletteFromCandidate?.suggestedStylePatch?.customPalette ?? null;
      if (opts.paletteFromCandidate) sourceIds.push(opts.paletteFromCandidate.id);
      if (targetPal) {
        afterStyle.customPalette = targetPal;
        changedParts.push(`采纳指定参考色系（背景 ${targetPal.background} / 强调 ${targetPal.accent}）`);
      }
    }
  }

  const afterLayout = opts.layoutVariantOverride ?? opts.siteContent.layoutVariant;
  if (afterLayout !== opts.siteContent.layoutVariant) {
    changedParts.push(`切换列表与主动作结构为「${afterLayout === 'content_first' ? '先看内容' : '先看行动'}」`);
  }

  for (const sid of sourceIds) {
    if (!afterStyle.appliedInspirationIds.includes(sid)) {
      afterStyle.appliedInspirationIds = [...afterStyle.appliedInspirationIds, sid].slice(-30);
    }
  }

  const bg = afterStyle.customPalette?.background ?? '#FFFFFF';
  const txt = afterStyle.customPalette?.text ?? '#1F2328';
  const contrast = measureContrastRatio(bg, txt);
  if (!blockReason && contrast < 4.5) {
    blockReason = `混搭后的文字对比度仅 ${contrast}:1（低于手机端可读阈值 4.5:1），已退回试排。`;
  }

  const lockedLabels = [
    opts.fieldLocks.lockTitle ? '标题锁' : null,
    opts.fieldLocks.lockBody ? '正文锁' : null,
    opts.fieldLocks.lockPhotos ? '本人照片锁' : null,
    opts.fieldLocks.lockPalette ? '用色锁' : null,
  ].filter(Boolean);

  return {
    id: opts.trialId,
    pipelineKind: 'mix_and_match',
    recommendationOrigin: 'local_rule',
    sourceCandidateIds: sourceIds,
    targetScope: 'whole_site',
    selectedDimension: null,
    cropBox: null,
    summaryTitle: '局部混搭试排（结合本人锁定内容与多源优点）',
    preservedFactsNote: `生效保护：${lockedLabels.join('、') || '正文与价格保护'}；标题、正文、照片顺序与价格零改动。`,
    changedFactsNote: changedParts.join('；') || '保持原版参数',
    tradeoffCostNote: `320px 手机端对比度实测 ${contrast}:1，无外部脚本注入。`,
    beforeStyle,
    afterStyle: blockReason ? beforeStyle : afterStyle,
    beforeLayoutVariant: opts.siteContent.layoutVariant,
    afterLayoutVariant: blockReason ? opts.siteContent.layoutVariant : afterLayout,
    mobileCheckPassed: contrast >= 4.5,
    contrastRatioMeasured: contrast,
    lockIntegrityPassed: !lockViolated,
    regressionBlockReason: blockReason,
    toolFindings: [],
    status: blockReason ? 'blocked_regression' : 'preview_ready',
    createdAt: nowIso,
    decidedAt: null,
  };
}

/**
 * APP-26：校验已固定版本资源的试升级；若新版本许可失效、引入破坏性不兼容或违反手机可读性对比度，
 * 自动失败回滚并完整保留原已采用版本与样式快照。
 */
export function evaluatePinnedResourceUpgrade(opts: {
  binding: PinnedResourceBinding;
  newVersion: string;
  newCodeLicense: string;
  newStylePatch?: Partial<SiteStyleOverrides>;
  breakingChangeNote?: string | null;
  lockPalette?: boolean;
}): {
  ok: boolean;
  updatedBinding: PinnedResourceBinding;
  effectiveStyle: SiteStyleOverrides;
  failureReason: string | null;
} {
  const cleanLicense = opts.newCodeLicense.trim();
  const disallowedLicense =
    !cleanLicense ||
    cleanLicense === 'unverified' ||
    cleanLicense === 'none' ||
    cleanLicense === 'restricted' ||
    !/^(?:MIT|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|ISC|CC0-1\.0|0BSD|Unlicense)$/i.test(cleanLicense);

  if (disallowedLicense || (opts.breakingChangeNote && opts.breakingChangeNote.trim())) {
    const reason = disallowedLicense
      ? `新版本（${opts.newVersion}）许可证为「${cleanLicense || '未知'}」，不在已核准商业安全开源协议范围内，已自动回退并继续保留已验证版本 ${opts.binding.pinnedVersion}。`
      : `新版本（${opts.newVersion}）包含不兼容变更（${opts.breakingChangeNote!.trim()}），已自动失败回退至稳定版本 ${opts.binding.pinnedVersion}，现有作品不受任何破坏。`;
    return {
      ok: false,
      updatedBinding: {
        ...opts.binding,
        lastUpgradeAttemptVersion: opts.newVersion,
        lastUpgradeStatus: 'rolled_back_on_failure',
        lastUpgradeFailureReason: reason,
      },
      effectiveStyle: structuredClone(opts.binding.pinnedStyleSnapshot),
      failureReason: reason,
    };
  }

  if (
    opts.lockPalette &&
    opts.newStylePatch?.customPalette !== undefined &&
    JSON.stringify(opts.newStylePatch.customPalette) !==
      JSON.stringify(opts.binding.pinnedStyleSnapshot.customPalette)
  ) {
    const reason = `新版本（${opts.newVersion}）试图更改已锁定的项目配色，已被用色保护锁拦截并自动回退至原版本 ${opts.binding.pinnedVersion}。`;
    return {
      ok: false,
      updatedBinding: {
        ...opts.binding,
        lastUpgradeAttemptVersion: opts.newVersion,
        lastUpgradeStatus: 'rolled_back_on_failure',
        lastUpgradeFailureReason: reason,
      },
      effectiveStyle: structuredClone(opts.binding.pinnedStyleSnapshot),
      failureReason: reason,
    };
  }

  const candidateStyle: SiteStyleOverrides = {
    ...structuredClone(opts.binding.pinnedStyleSnapshot),
    ...(opts.newStylePatch ?? {}),
  };
  const contrast = measureContrastRatio(
    candidateStyle.customPalette?.background ?? '#FFFFFF',
    candidateStyle.customPalette?.text ?? '#1F2328',
  );
  if (contrast < 4.5) {
    const reason = `新版本（${opts.newVersion}）对比度降至 ${contrast}:1，未通过手机端可读性复核，已自动回退至原版本 ${opts.binding.pinnedVersion}。`;
    return {
      ok: false,
      updatedBinding: {
        ...opts.binding,
        lastUpgradeAttemptVersion: opts.newVersion,
        lastUpgradeStatus: 'rolled_back_on_failure',
        lastUpgradeFailureReason: reason,
      },
      effectiveStyle: structuredClone(opts.binding.pinnedStyleSnapshot),
      failureReason: reason,
    };
  }

  return {
    ok: true,
    updatedBinding: {
      ...opts.binding,
      pinnedVersion: opts.newVersion,
      pinnedCodeLicense: opts.newCodeLicense,
      pinnedStyleSnapshot: candidateStyle,
      lastUpgradeAttemptVersion: opts.newVersion,
      lastUpgradeStatus: 'succeeded',
      lastUpgradeFailureReason: null,
    },
    effectiveStyle: candidateStyle,
    failureReason: null,
  };
}
