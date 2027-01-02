import { escapeHtml, scanSiteHtml, editHtml, type HtmlEdit } from './site-html.js';
import { mergeSiteApp } from './site-app.js';
import { constants as fsConstants } from 'node:fs';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { containsDotGit, isInsideRoot } from '../executor/path-guard.js';
import * as G from '../git/git.js';
import { resolveSitePurposeMaxBytes } from '../persistence/project-assets.js';
import { scanContentForSecrets } from './demo-state.js';
import type { ApprovedPublicManifest } from './content-schema.js';
import { extractValidContactFormEndpoint } from './publish-state.js';

export class StaticBundleSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StaticBundleSecurityError';
  }
}

export interface StaticBundleEntry {
  /** 规范化站内相对 POSIX 路径（如 `index.html`、`assets/logo.svg`） */
  relativePath: string;
  content: Buffer;
  contentType: string;
}

export interface AssembledSiteBundle {
  entries: StaticBundleEntry[];
  generated404Page: boolean;
  totalRawBytes: number;
}

export interface DeterministicZipResult {
  buffer: Buffer;
  sha256: string;
  entryCount: number;
  byteSize: number;
  entries: { relativePath: string; rawSize: number; crc32: number }[];
}

export interface InspectedZipEntry {
  relativePath: string;
  compressionMethod: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  content: Buffer;
}

const MAX_BUNDLE_DEPTH = 6;
const MAX_BUNDLE_FILES = 300;
const MAX_SINGLE_FILE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_BUNDLE_BYTES = 50 * 1024 * 1024;

/** 忽略的非站点工程目录（不作为站点静态产物打包） */
const IGNORED_PROJECT_DIRS = new Set([
  '.git',
  '.studio',
  '.worktrees',
  '.review',
  '.code-review-graph',
  'node_modules',
  'docs',
  'tests',
  'e2e',
  'scripts',
  'dist',
  'src',
]);

/** 忽略的非站点工程根文件 */
const IGNORED_ROOT_FILES = new Set([
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'tsconfig.build.json',
  'vitest.config.ts',
  'README.md',
]);

const IGNORED_ROOT_CONFIG_RE =
  /^(?:eslint|prettier|tailwind|postcss|vite|vitest|babel|webpack|rollup|playwright)\.config\.[a-z0-9]+$/i;

const ALLOWED_STATIC_EXT_MIME: Readonly<Record<string, string>> = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
});

const TEXT_SCAN_EXTS = new Set([
  '.html',
  '.htm',
  '.css',
  '.js',
  '.mjs',
  '.svg',
  '.txt',
  '.xml',
  '.webmanifest',
]);

function extractSiteTitleFromIndexHtml(html: string): string {
  const m = html.match(/<title>([\s\S]*?)<\/title>/i);
  if (!m) return '站点首页';
  return (
    m[1]!
      .replace(/\s*[—-]\s*【(?:视觉效果稿|交互演示稿|真实预览稿)】\s*$/u, '')
      .replace(/<[^>]+>/g, '')
      .trim() || '站点首页'
  );
}

/**
 * 生产态 HTML 副本收敛（作用于全部 `.html` / `.htm` 内存打包副本，绝不修改工作区文件）：
 * - 移除本地预览专用顶部阶段提示条（`<aside class="honesty-banner" ...>...</aside>`）；
 * - 移除 `<title>` 中的本地预览阶段徽标后缀；
 * - 移除 `<html data-demo-stage="...">` 预览阶段属性并将本地预览提示文案收敛为干净生产态；
 * - 若启用留言表单且提供真实 HTTPS 投递接口，则为 `<form id="studio-contact-form">` 绑定真实 action/method 与生产态提交文案。
 */
export function sanitizeHtmlForProductionBundle(
  html: string,
  opts: { contactFormEnabled?: boolean; contactFormEndpoint?: string | null; requireForm?: boolean } = {},
): string {
  const { elements, form, banner, checkForm } = scanSiteHtml(html);
  if (opts.contactFormEnabled !== undefined && (opts.requireForm !== false || form)) {
    checkForm(opts.contactFormEnabled);
  }
  const edits: HtmlEdit[] = [];
  function removeAttribute(span: [number, number] | undefined) {
    if (!span) return;
    const [start, end] = span;
    // 右侧紧跟下一属性时保留左侧空格，防止标签名和属性名粘连。
    const trim = start > 0 && /\s/.test(html[start - 1]!) && (end >= html.length || /[\s/>]/.test(html[end]!));
    edits.push([trim ? start - 1 : start, end, '']);
  }
  if (banner) edits.push([banner.start, banner.end, '']);
  for (const node of elements) {
    if (node.tag === 'html') {
      removeAttribute(node.spans.get('data-demo-stage'));
    }
    if (node.tag === 'title') {
      const title = html.slice(node.openEnd, node.close);
      edits.push([node.openEnd, node.close, title.replace(/\s*[—-]\s*【(?:视觉效果稿|交互演示稿|真实预览稿)】\s*$/u, '')]);
    }
  }
  if (form && opts.contactFormEnabled && opts.contactFormEndpoint) {
    const endpoint = escapeHtml(opts.contactFormEndpoint);
    for (const attr of ['action', 'method', 'data-delivery-endpoint', 'data-form-mode']) {
      removeAttribute(form.spans.get(attr));
    }
    const pos = form.openEnd - 1;
    edits.push([pos, pos, ` action="${endpoint}" method="POST" data-form-mode="production_delivery" data-delivery-endpoint="${endpoint}"`]);
  }
  let out = editHtml(html, edits)
    .replace(
      /当前处于【真实预览稿】阶段：留言表单明确配置的数据接收去向为「([^」]+)」。本地预览阶段不会静默向公网发信，正式上线后请在外网实测确认真实邮箱收到通知邮件。/gu,
      '留言信息将通过已配置的接收渠道（$1）送达站点负责人。',
    )
    .replace(
      /当前处于【真实预览稿】阶段：按已冻结方案，本站定位为纯静态信息展示，不开启在线表单收集，仅展示明确联系方式说明。/gu,
      '本站为信息展示站点，请通过公示渠道直接联系。',
    );

  if (form && opts.contactFormEnabled) out = out.replace(/验证留言提交（明确去向预览）/gu, '发送留言');
  return out;
}

/**
 * 生产态 `app.js` 合成（仅作用于内存发布包，绝不修改本地工作区文件）：
 * - 保留移动端导航菜单交互；
 * - 若站点启用留言表单，则注入真实的 HTTPS `fetch(..., { method: 'POST' })` 投递逻辑；
 *   仅在服务端返回 HTTP 2xx（`res.ok`）确认接收成功后才清空表单，任何网络错误或非 2xx 均保留用户输入。
 */
export function synthesizeProductionAppJs(
  sourceJs: string,
  opts: {
    contactFormEnabled: boolean;
    contactFormEndpoint?: string | null;
    contactFormDelivery?: string;
  },
): string {
  if (!opts.contactFormEnabled) {
    return mergeSiteApp(sourceJs, { endpoint: null, label: '' });
  }
  const validEndpoint = opts.contactFormEndpoint
    ? extractValidContactFormEndpoint(opts.contactFormEndpoint)
    : null;
  if (!validEndpoint) {
    throw new StaticBundleSecurityError(
      '站点启用了留言表单但缺少合法的 HTTPS 投递网关地址，拒绝生成无法实际发送留言的正式发布包。',
    );
  }
  const deliveryLabel = (opts.contactFormDelivery ?? validEndpoint).trim();
  return mergeSiteApp(sourceJs, { endpoint: validEndpoint, label: deliveryLabel });
}

/**
 * 确定性生成零外链的离线 `404.html` 兜底页，复用站内 `./styles.css` 与站点名称。
 */
export function renderDeterministic404Html(siteName: string): string {
  const safeName = escapeHtml(siteName.trim() || '站点首页');
  return `<!DOCTYPE html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>页面未找到（404） — ${safeName}</title>
    <link rel="stylesheet" href="./styles.css" />
  </head>
  <body>
    <main class="site-main">
      <section class="content-section" aria-labelledby="heading-404">
        <p class="hero-eyebrow">404 · 页面不存在</p>
        <h1 id="heading-404" class="hero-title">未找到你访问的页面</h1>
        <p class="hero-subtitle">你输入的链接可能已变更或输入有误，请返回「${safeName}」首页继续浏览。</p>
        <div class="hero-actions">
          <a href="./index.html" class="primary-btn">返回首页</a>
        </div>
      </section>
    </main>
  </body>
</html>
`;
}

function assertSafeRelativeZipPath(relPath: string): string {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('\0')) {
    throw new StaticBundleSecurityError(`非法的静态包相对路径：${relPath}`);
  }
  const segments = normalized.split('/');
  if (segments.some((s) => !s || s === '.' || s === '..' || s.startsWith('.'))) {
    throw new StaticBundleSecurityError(`拒绝包含越界或隐藏段的静态包路径：${relPath}`);
  }
  return normalized;
}

async function readSafeStaticFile(
  realRoot: string,
  absPath: string,
  relPath: string,
): Promise<Buffer> {
  if (containsDotGit(absPath) || !isInsideRoot(absPath, realRoot)) {
    throw new StaticBundleSecurityError(`拒绝打包越界路径：${relPath}`);
  }
  const preSt = await fsp.lstat(absPath);
  if (preSt.isSymbolicLink()) {
    throw new StaticBundleSecurityError(`拒绝打包符号链接文件：${relPath}`);
  }
  if (!preSt.isFile()) {
    throw new StaticBundleSecurityError(`拒绝打包非普通文件：${relPath}`);
  }
  if (preSt.nlink > 1) {
    throw new StaticBundleSecurityError(`拒绝打包硬链接文件：${relPath}`);
  }

  let fh: fsp.FileHandle | undefined;
  try {
    fh = await fsp.open(
      absPath,
      fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0),
    );
    const st = await fh.stat();
    if (!st.isFile()) {
      throw new StaticBundleSecurityError(`拒绝打包非普通文件：${relPath}`);
    }
    if (st.nlink > 1) {
      throw new StaticBundleSecurityError(`拒绝打包硬链接文件：${relPath}`);
    }
    const maxAllowedBytes = resolveSitePurposeMaxBytes(relPath);
    if (st.size > maxAllowedBytes) {
      throw new StaticBundleSecurityError(
        `静态资源文件超过用途体积上限（${Math.round(maxAllowedBytes / (1024 * 1024))}MB）：${relPath}`,
      );
    }
    const realFile = await fsp.realpath(absPath);
    if (realFile !== absPath || !isInsideRoot(realFile, realRoot)) {
      throw new StaticBundleSecurityError(`拒绝打包真实路径越出项目边界的文件：${relPath}`);
    }
    return await fh.readFile();
  } catch (err) {
    if (err instanceof StaticBundleSecurityError) throw err;
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ELOOP' || code === 'EMLINK') {
      throw new StaticBundleSecurityError(`拒绝打包符号链接文件：${relPath}`);
    }
    throw err;
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

export interface AssembleProductionBundleOptions {
  siteName?: string;
  /** 指定已验收提交 SHA：若项目为 Git 仓库，严格只打包该提交中的已跟踪静态文件，杜绝 .gitignore 与未提交草稿混入 */
  commitSha?: string;
  /** 站点是否启用了留言表单 */
  contactFormEnabled?: boolean;
  /** 经校验的 HTTPS 留言表单投递端点 */
  contactFormEndpoint?: string | null;
  /** 留言接收方式可读说明 */
  contactFormDelivery?: string;
  /** V3 A4：由已验收版本的准许公开内容生成的显式资源白名单与防泄漏反查集合（取交集，绝不从最终 ZIP 反推清单） */
  approvedPublicManifest?: ApprovedPublicManifest | null;
}

function isIncludedBundleRelativePath(relPath: string): { contentType: string; isLicense: boolean; ext: string } | null {
  const segments = relPath.split('/');
  if (segments.length === 0 || segments.length - 1 > MAX_BUNDLE_DEPTH) {
    if (segments.length - 1 > MAX_BUNDLE_DEPTH) {
      throw new StaticBundleSecurityError('站点目录嵌套层级超出打包安全上限。');
    }
    return null;
  }
  if (segments.some((s) => !s || s === '.' || s === '..' || s.startsWith('.'))) {
    return null;
  }
  const topDir = segments.length > 1 ? segments[0]!.toLowerCase() : null;
  if (topDir && IGNORED_PROJECT_DIRS.has(topDir)) {
    return null;
  }
  for (let i = 0; i < segments.length - 1; i++) {
    if (IGNORED_PROJECT_DIRS.has(segments[i]!.toLowerCase())) {
      return null;
    }
  }
  const baseName = segments[segments.length - 1]!;
  if (segments.length === 1 && (IGNORED_ROOT_FILES.has(baseName) || IGNORED_ROOT_CONFIG_RE.test(baseName))) {
    return null;
  }
  const ext = path.extname(baseName).toLowerCase();
  const isLicense = segments.length === 1 && baseName === 'LICENSE';
  const contentType = isLicense
    ? 'text/plain; charset=utf-8'
    : ALLOWED_STATIC_EXT_MIME[ext];
  if (!contentType) return null;
  return { contentType, isLicense, ext };
}

/**
 * 从项目根目录安全组装生产态静态发布包：
 * - 在 Git 仓库中严格只收录已验收提交（`git ls-tree`）内的已跟踪文件，彻底阻断 `.gitignore` 忽略文件与私人草稿混入；
 * - Git 项目仅从同一提交的普通文件对象读取字节；无指定提交的非 Git 目录才走受控扫盘；
 * - 内存中将全部 `.html`/`.htm` 收敛为生产态，并对启用留言表单的站点在内存中合成真实 HTTPS 投递脚本（绝不篡改工作区文件）；
 * - 缺失 `404.html` 时确定性生成零外链离线 `404.html`，并对全部文本产物执行 `scanContentForSecrets` 纵深防御校验。
 */
export async function assembleProductionSiteBundle(
  projectRoot: string,
  opts: AssembleProductionBundleOptions = {},
): Promise<AssembledSiteBundle> {
  const realRoot = await fsp.realpath(projectRoot);
  const collected: StaticBundleEntry[] = [];
  let totalRawBytes = 0;
  let synthesizedAppJs = false;

  const validatedFormEndpoint =
    opts.contactFormEnabled && opts.contactFormEndpoint
      ? extractValidContactFormEndpoint(opts.contactFormEndpoint)
      : null;
  if (opts.contactFormEnabled && !validatedFormEndpoint) {
    throw new StaticBundleSecurityError(
      '启用留言表单的站点缺少合法的 HTTPS 表单投递地址，已阻断组装发布产物包。',
    );
  }

  const addFileEntry = (
    safeRel: string,
    buf: Buffer,
    meta: { contentType: string; isLicense: boolean; ext: string },
  ): void => {
    if (collected.length >= MAX_BUNDLE_FILES) {
      throw new StaticBundleSecurityError(`静态产物文件数超出上限（${MAX_BUNDLE_FILES}）。`);
    }

    if (meta.ext === '.html' || meta.ext === '.htm') {
      let cleaned: string;
      try {
        cleaned = sanitizeHtmlForProductionBundle(buf.toString('utf8'), {
          requireForm: safeRel === 'index.html',
          ...(opts.contactFormEnabled !== undefined ? { contactFormEnabled: opts.contactFormEnabled } : {}),
          ...(validatedFormEndpoint ? { contactFormEndpoint: validatedFormEndpoint } : {}),
        });
      } catch (error) {
        throw new StaticBundleSecurityError(String(error));
      }
      buf = Buffer.from(cleaned, 'utf8');
    } else if (safeRel === 'app.js' && opts.contactFormEnabled !== undefined) {
      if (!buf.equals(Buffer.from(buf.toString('utf8')))) throw new StaticBundleSecurityError('app.js 不是有效的 UTF-8。');
      const prodJs = synthesizeProductionAppJs(buf.toString('utf8'), {
        contactFormEnabled: opts.contactFormEnabled,
        contactFormEndpoint: validatedFormEndpoint,
        ...(opts.contactFormDelivery ? { contactFormDelivery: opts.contactFormDelivery } : {}),
      });
      buf = Buffer.from(prodJs, 'utf8');
      synthesizedAppJs = true;
    }

    if (meta.isLicense || TEXT_SCAN_EXTS.has(meta.ext)) {
      const secretHits = scanContentForSecrets(buf.toString('utf8'), safeRel);
      if (secretHits.length > 0) {
        throw new StaticBundleSecurityError(
          `打包拦截：在 ${safeRel} 中检测到疑似明文密钥或敏感凭证，已拒绝生成发布包。`,
        );
      }
    }

    totalRawBytes += buf.length;
    if (totalRawBytes > MAX_TOTAL_BUNDLE_BYTES) {
      throw new StaticBundleSecurityError('静态产物总大小超出 50MB 安全上限。');
    }

    collected.push({ relativePath: safeRel, content: buf, contentType: meta.contentType });
  };

  const isGitRepo = await G.isRepo(realRoot).catch(() => {
    throw new StaticBundleSecurityError('Git 仓库校验失败，已阻断打包。');
  });
  if (opts.commitSha !== undefined || isGitRepo) {
    try {
      if (!isGitRepo) throw new StaticBundleSecurityError('指定版本无法在 Git 仓库中核验。');
      const currentHead = await G.headSha(realRoot);
      const targetRev = opts.commitSha ?? currentHead;
      if (targetRev !== currentHead) {
        throw new StaticBundleSecurityError('打包目标提交与当前项目 HEAD 不一致，已阻断打包。');
      }
      const dirty = await G.dirtyFiles(realRoot);
      if (opts.commitSha !== undefined && dirty.length > 0) {
        throw new StaticBundleSecurityError('主项目存在未提交改动，拒绝组装正式发布包。');
      }
      for (const rel of dirty) {
        const st = await fsp.lstat(path.join(realRoot, rel)).catch(() => null);
        if (st?.isSymbolicLink()) throw new StaticBundleSecurityError(`拒绝打包符号链接路径：${rel}`);
      }
      const trackedPaths = (await G.listTrackedPathsAtCommit(realRoot, targetRev)).sort();
      for (const rawRel of trackedPaths) {
        const meta = isIncludedBundleRelativePath(rawRel);
        if (!meta) continue;
        const safeRel = assertSafeRelativeZipPath(rawRel);
        if (opts.approvedPublicManifest && !opts.approvedPublicManifest.allowedRelativePaths.has(safeRel)) {
          continue;
        }
        const blob = await G.readRegularBlobBuffer(
          realRoot,
          targetRev,
          safeRel,
          resolveSitePurposeMaxBytes(safeRel),
        );
        if (blob.kind !== 'ok') {
          throw new StaticBundleSecurityError(`提交中的静态文件缺失、超限或不是普通文件：${safeRel}`);
        }
        addFileEntry(safeRel, blob.data, meta);
      }
    } catch (err) {
      if (err instanceof StaticBundleSecurityError) throw err;
      throw new StaticBundleSecurityError('无法核验或读取 Git 提交内容，已阻断打包。');
    }
  } else {
    const visit = async (dirAbs: string, depth: number): Promise<void> => {
      if (depth > MAX_BUNDLE_DEPTH) {
        throw new StaticBundleSecurityError('站点目录嵌套层级超出打包安全上限。');
      }
      const dirEntries = await fsp.readdir(dirAbs, { withFileTypes: true });
      dirEntries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

      for (const entry of dirEntries) {
        const name = entry.name;
        if (name.startsWith('.')) continue;
        if (depth === 0 && IGNORED_PROJECT_DIRS.has(name.toLowerCase()) && entry.isDirectory()) {
          continue;
        }
        if (
          depth === 0 &&
          entry.isFile() &&
          (IGNORED_ROOT_FILES.has(name) || IGNORED_ROOT_CONFIG_RE.test(name))
        ) {
          continue;
        }

        const childAbs = path.join(dirAbs, name);
        const relPath = path.relative(realRoot, childAbs).split(path.sep).join('/');

        const st = await fsp.lstat(childAbs);
        if (st.isSymbolicLink()) {
          throw new StaticBundleSecurityError(`拒绝打包符号链接路径：${relPath}`);
        }

        if (st.isDirectory()) {
          if (IGNORED_PROJECT_DIRS.has(name.toLowerCase())) continue;
          const realDir = await fsp.realpath(childAbs);
          if (realDir !== childAbs || !isInsideRoot(realDir, realRoot) || containsDotGit(realDir)) {
            throw new StaticBundleSecurityError(`拒绝打包越界目录：${relPath}`);
          }
          await visit(childAbs, depth + 1);
          continue;
        }

        if (!st.isFile()) {
          throw new StaticBundleSecurityError(`拒绝打包非普通文件节点：${relPath}`);
        }

        const meta = isIncludedBundleRelativePath(relPath);
        if (!meta) continue;
        const safeRel = assertSafeRelativeZipPath(relPath);
        if (opts.approvedPublicManifest && !opts.approvedPublicManifest.allowedRelativePaths.has(safeRel)) {
          continue;
        }
        addFileEntry(safeRel, await readSafeStaticFile(realRoot, childAbs, safeRel), meta);
      }
    };

    await visit(realRoot, 0);
  }

  const indexEntry = collected.find((e) => e.relativePath === 'index.html');
  if (!indexEntry) {
    throw new StaticBundleSecurityError('站点根目录缺少首页文件 index.html，无法组装发布产物包。');
  }
  if (opts.contactFormEnabled && !synthesizedAppJs) {
    throw new StaticBundleSecurityError(
      '启用留言表单的站点缺少必需的 app.js 投递脚本，无法保证线上真实投递，已阻断组装发布产物包。',
    );
  }

  let generated404Page = false;
  if (!collected.some((e) => e.relativePath.toLowerCase() === '404.html')) {
    if (collected.length >= MAX_BUNDLE_FILES) {
      throw new StaticBundleSecurityError(
        `静态产物文件数已达上限（${MAX_BUNDLE_FILES}），无法追加自动生成的 404.html。`,
      );
    }
    const inferredSiteName =
      opts.siteName?.trim() || extractSiteTitleFromIndexHtml(indexEntry.content.toString('utf8'));
    const html404 = renderDeterministic404Html(inferredSiteName);
    const buf404 = Buffer.from(html404, 'utf8');
    if (totalRawBytes + buf404.length > MAX_TOTAL_BUNDLE_BYTES) {
      throw new StaticBundleSecurityError('静态产物总大小超出 50MB 安全上限。');
    }
    totalRawBytes += buf404.length;
    collected.push({
      relativePath: '404.html',
      content: buf404,
      contentType: 'text/html; charset=utf-8',
    });
    generated404Page = true;
  }

  collected.sort((a, b) =>
    a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0,
  );

  // V3 A4（APP-39）：出包前逐条目反查独有私有草稿标记与原始图片 SHA-256 指纹，任何泄漏立即硬阻断
  if (opts.approvedPublicManifest) {
    const { forbiddenOriginalAssetSha256s, forbiddenPrivatePhrases } = opts.approvedPublicManifest;
    for (const entry of collected) {
      const entrySha = crypto.createHash('sha256').update(entry.content).digest('hex');
      if (forbiddenOriginalAssetSha256s.has(entrySha)) {
        throw new StaticBundleSecurityError(
          `打包安全拦截：在 ${entry.relativePath} 中检测到未经脱敏的原始图像指纹或未授权私有图片，已阻断公开导出。`,
        );
      }
      const ext = path.extname(entry.relativePath).toLowerCase();
      if (entry.relativePath === 'LICENSE' || TEXT_SCAN_EXTS.has(ext)) {
        const txt = entry.content.toString('utf8');
        for (const phrase of forbiddenPrivatePhrases) {
          if (phrase && txt.includes(phrase)) {
            throw new StaticBundleSecurityError(
              `打包安全拦截：在公开产物 ${entry.relativePath} 中检测到私有草稿或未确认资料字样，已阻断公开导出。`,
            );
          }
        }
      }
    }
  }

  return {
    entries: collected,
    generated404Page,
    totalRawBytes,
  };
}

// ───────────────────────── 零外部依赖确定性标准 PKZIP 编码器（CRC32 + deflateRawSync） ─────────────────────────

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 固定规范化 DOS 时间戳（2026-01-01 00:00:00），确保相同内容产出逐字节一致的 ZIP 与 SHA-256 */
const FIXED_DOS_TIME = 0x0000;
const FIXED_DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
const ZIP_UTF8_FLAG = 0x0800;
const ZIP_VERSION_NEEDED = 20;
const ZIP_VERSION_MADE_BY = (3 << 8) | 20; // Unix + 2.0
const ZIP_EXTERNAL_FILE_ATTRS = (0o100644 << 16) >>> 0;
const ZIP_MAX_UINT32 = 0xffffffff;

/**
 * 纯 Node 确定性 PKZIP 打包器（不调用宿主 `zip` CLI、零第三方依赖）：
 * - 按规范化 POSIX 相对路径字典序排列条目，校验大小写不敏感路径冲突，固定时间戳与权限位；
 * - 使用 `node:zlib` `deflateRawSync` 压缩（不可压缩小文件自动回落 STORE）并写入标准 CRC32；
 * - 计算整包 SHA-256 哈希供发布记录审计与恢复核验。
 */
export function buildDeterministicZip(
  entries: readonly Pick<StaticBundleEntry, 'relativePath' | 'content'>[],
): DeterministicZipResult {
  if (entries.length === 0) {
    throw new StaticBundleSecurityError('静态发布包不能为空。');
  }
  if (entries.length > 0xffff) {
    throw new StaticBundleSecurityError('静态发布包条目数超出标准 ZIP 上限。');
  }

  const seenLower = new Set<string>();
  const normalized = entries
    .map((e) => {
      const rel = assertSafeRelativeZipPath(e.relativePath);
      const lower = rel.normalize('NFC').toLowerCase();
      if (seenLower.has(lower)) {
        throw new StaticBundleSecurityError(`静态发布包存在重复或大小写冲突路径条目：${rel}`);
      }
      seenLower.add(lower);
      return { relativePath: rel, content: e.content };
    })
    .sort((a, b) =>
      a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0,
    );

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  const summaryEntries: { relativePath: string; rawSize: number; crc32: number }[] = [];
  let offset = 0;

  for (const item of normalized) {
    const nameBuf = Buffer.from(item.relativePath, 'utf8');
    if (nameBuf.length > 0xffff) {
      throw new StaticBundleSecurityError(`ZIP 条目路径过长：${item.relativePath}`);
    }
    const rawBuf = item.content;
    if (rawBuf.length > ZIP_MAX_UINT32) {
      throw new StaticBundleSecurityError(`ZIP 条目体积超出 32 位标准上限：${item.relativePath}`);
    }
    const crc = computeCrc32(rawBuf);

    let method = 0; // STORE
    let payload: Buffer = rawBuf;
    if (rawBuf.length > 0) {
      const deflated = zlib.deflateRawSync(rawBuf, { level: 9 });
      if (deflated.length < rawBuf.length) {
        method = 8; // DEFLATE
        payload = deflated;
      }
    }

    if (offset > ZIP_MAX_UINT32 || offset + 30 + nameBuf.length + payload.length > ZIP_MAX_UINT32) {
      throw new StaticBundleSecurityError('静态发布包偏移超出标准 32 位 ZIP 上限。');
    }

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(ZIP_VERSION_NEEDED, 4);
    localHeader.writeUInt16LE(ZIP_UTF8_FLAG, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(FIXED_DOS_TIME, 10);
    localHeader.writeUInt16LE(FIXED_DOS_DATE, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(ZIP_VERSION_MADE_BY, 4);
    centralHeader.writeUInt16LE(ZIP_VERSION_NEEDED, 6);
    centralHeader.writeUInt16LE(ZIP_UTF8_FLAG, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(FIXED_DOS_TIME, 12);
    centralHeader.writeUInt16LE(FIXED_DOS_DATE, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(ZIP_EXTERNAL_FILE_ATTRS, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuf, payload);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
    summaryEntries.push({
      relativePath: item.relativePath,
      rawSize: rawBuf.length,
      crc32: crc,
    });
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(normalized.length, 8);
  eocd.writeUInt16LE(normalized.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  const buffer = Buffer.concat([...localParts, centralDirBuf, eocd]);
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  return {
    buffer,
    sha256,
    entryCount: normalized.length,
    byteSize: buffer.length,
    entries: summaryEntries,
  };
}

/**
 * 纯 Node 标准 PKZIP 解析与 CRC32 校验器（带边界检查与防路径穿越断言）。
 */
export function inspectDeterministicZip(zipBuf: Buffer): InspectedZipEntry[] {
  if (zipBuf.length < 22) {
    throw new Error('ZIP 文件过短，格式无效。');
  }
  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= Math.max(0, zipBuf.length - 65557); i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('未找到 ZIP End of Central Directory 标记。');
  }

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  if (cdOffset > eocdOffset) {
    throw new Error('ZIP Central Directory 偏移越界。');
  }
  const entries: InspectedZipEntry[] = [];
  let cursor = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > eocdOffset) {
      throw new Error(`ZIP Central Directory 第 ${i} 项头部越界。`);
    }
    if (zipBuf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error(`ZIP Central Directory 第 ${i} 项签名无效。`);
    }
    const method = zipBuf.readUInt16LE(cursor + 10);
    const crc32 = zipBuf.readUInt32LE(cursor + 16);
    const compressedSize = zipBuf.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuf.readUInt32LE(cursor + 24);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(cursor + 42);
    if (cursor + 46 + nameLen + extraLen + commentLen > eocdOffset) {
      throw new Error(`ZIP Central Directory 第 ${i} 项数据越界。`);
    }
    const rawRelPath = zipBuf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    const relativePath = assertSafeRelativeZipPath(rawRelPath);
    cursor += 46 + nameLen + extraLen + commentLen;

    if (localHeaderOffset + 30 > cdOffset) {
      throw new Error(`ZIP Local File Header 偏移越界：${relativePath}`);
    }
    if (zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`ZIP Local File Header 签名无效：${relativePath}`);
    }
    const localNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > cdOffset) {
      throw new Error(`ZIP 条目压缩数据越界：${relativePath}`);
    }
    const rawSlice = zipBuf.subarray(dataStart, dataStart + compressedSize);
    const content =
      method === 0
        ? Buffer.from(rawSlice)
        : method === 8
          ? zlib.inflateRawSync(rawSlice)
          : (() => {
              throw new Error(`不支持的 ZIP 压缩算法：${method}`);
            })();

    if (content.length !== uncompressedSize) {
      throw new Error(`ZIP 条目解压长度不匹配：${relativePath}`);
    }
    const actualCrc = computeCrc32(content);
    if (actualCrc !== crc32) {
      throw new Error(`ZIP 条目 CRC32 校验失败：${relativePath}`);
    }
    entries.push({
      relativePath,
      compressionMethod: method,
      crc32,
      compressedSize,
      uncompressedSize,
      content,
    });
  }

  return entries;
}
