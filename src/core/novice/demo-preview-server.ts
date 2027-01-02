import { constants as fsConstants } from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import type { Socket } from 'node:net';
import path from 'node:path';
import { containsDotGit, isInsideRoot } from '../executor/path-guard.js';
import * as G from '../git/git.js';
import { resolveSitePurposeMaxBytes } from '../persistence/project-assets.js';

const LOOPBACK_HOST = '127.0.0.1';
const STUDIO_INSPECTOR_PATH = '/__studio_inspector.js';
const STUDIO_REV_PREFIX = '/__studio_rev/';

/**
 * 同源只读 DOM 元素拾取辅助脚本（服务于 `/__studio_inspector.js`，严格遵守 `script-src 'self'`）：
 * - 绝不发起网络请求或读写外部存储；
 * - 响应主窗口发来的 `studio:pick_at_point` 消息，使用 `document.elementFromPoint(x, y)` 精准拾取
 *   真实 DOM 元素的 CSS 选择器、文本摘要、真实页面路径与元素矩形区域并回传父窗口。
 */
const STUDIO_INSPECTOR_SCRIPT = Buffer.from(
  `(function () {
  if (window.__studioInspectorInstalled) return;
  window.__studioInspectorInstalled = true;

  function buildSelector(el) {
    if (!el || el.nodeType !== 1) return 'body';
    if (el.id && /^[A-Za-z][A-Za-z0-9_-]{0,64}$/.test(el.id)) {
      return '#' + el.id;
    }
    var parts = [];
    var cur = el;
    var depth = 0;
    while (cur && cur.nodeType === 1 && depth < 4) {
      var tag = String(cur.tagName || '').toLowerCase();
      if (!tag || tag === 'html' || tag === 'body') break;
      if (cur.id && /^[A-Za-z][A-Za-z0-9_-]{0,64}$/.test(cur.id)) {
        parts.unshift('#' + cur.id);
        break;
      }
      var cls = '';
      if (typeof cur.className === 'string' && cur.className.trim()) {
        var firstCls = cur.className.trim().split(/\\s+/).find(function (c) {
          return /^[A-Za-z][A-Za-z0-9_-]{0,48}$/.test(c);
        });
        if (firstCls) cls = '.' + firstCls;
      }
      parts.unshift(tag + cls);
      cur = cur.parentElement;
      depth += 1;
    }
    return parts.length ? parts.join(' > ') : 'body';
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== window.parent) return;
    var data = ev && ev.data;
    if (!data || typeof data !== 'object' || data.type !== 'studio:pick_at_point') return;
    var x = Number(data.x);
    var y = Number(data.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    var target = document.elementFromPoint(x, y);
    if (!target || target === document.documentElement || target === document.body) return;
    var rect = target.getBoundingClientRect();
    var text = String(target.innerText || target.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 160);
    var route = (window.location && window.location.pathname) || '/';
    if (route === '/index.html') route = '/';
    window.parent.postMessage(
      {
        type: 'studio:element_picked',
        selector: buildSelector(target),
        elementText: text,
        pagePath: route,
        boundingBox: {
          x: Math.max(0, Math.round(rect.left)),
          y: Math.max(0, Math.round(rect.top)),
          width: Math.max(12, Math.round(rect.width)),
          height: Math.max(12, Math.round(rect.height)),
        },
      },
      '*',
    );
  });
})();
`,
  'utf8',
);

function injectInspectorScriptIntoHtml(html: string): Buffer {
  const tag = '<script src="/__studio_inspector.js" defer></script>';
  if (html.includes(STUDIO_INSPECTOR_PATH)) return Buffer.from(html, 'utf8');
  if (/<\/body>/i.test(html)) {
    return Buffer.from(html.replace(/<\/body>/i, `${tag}\n</body>`), 'utf8');
  }
  return Buffer.from(`${html}\n${tag}\n`, 'utf8');
}

function rewriteAssetUrlForRev(rawUrl: string, sha: string, baseDirRel = ''): string {
  const trimmed = rawUrl.trim();
  if (
    !trimmed ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('?') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('/__studio_') ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
  ) {
    return rawUrl;
  }
  const prefix = `${STUDIO_REV_PREFIX}${sha}/`;
  const splitIdx = trimmed.search(/[?#]/);
  const pathPart = splitIdx === -1 ? trimmed : trimmed.slice(0, splitIdx);
  const suffix = splitIdx === -1 ? '' : trimmed.slice(splitIdx);

  if (pathPart.startsWith('/')) {
    const normalizedRoot = path.posix.normalize(pathPart).replace(/^\/+/, '');
    if (normalizedRoot.startsWith('..')) return rawUrl;
    return `${prefix}${normalizedRoot}${suffix}`;
  }

  const joined = path.posix.normalize(path.posix.join(baseDirRel || '.', pathPart));
  if (joined === '..' || joined.startsWith('../')) return rawUrl;
  return `${prefix}${joined === '.' ? '' : joined}${suffix}`;
}

function rewriteRelativeAssetsForRev(html: string, sha: string, baseDirRel = ''): string {
  return html.replace(
    /(\b(?:href|src|poster)\s*=\s*)(["'])([^"']+)\2/gi,
    (_m, attrPrefix: string, quote: string, value: string) =>
      `${attrPrefix}${quote}${rewriteAssetUrlForRev(value, sha, baseDirRel)}${quote}`,
  );
}

function rewriteCssRootUrlsForRev(css: string, sha: string): string {
  const prefix = `${STUDIO_REV_PREFIX}${sha}/`;
  return css.replace(
    /url\(\s*(["']?)(\/(?!\/|__studio_)[^)"'\s]+)\1\s*\)/gi,
    (_m, quote: string, value: string) => {
      const normalized = path.posix.normalize(value).replace(/^\/+/, '');
      if (normalized.startsWith('..')) return _m;
      return `url(${quote}${prefix}${normalized}${quote})`;
    },
  );
}

/**
 * 预览服务静态资源白名单扩展名及对应的 Content-Type。
 * 未在此白名单内的文件（如 `.env`、`.ts`、`.sqlite`、无扩展名私钥等，除根目录 `LICENSE` 外）一律拒绝访问。
 */
const ALLOWED_MIME_BY_EXT: Readonly<Record<string, string>> = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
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
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
});

/**
 * 预览服务显式禁止暴露的项目内部顶层目录或工程配置文件（仅服务站点展示资源）。
 */
const FORBIDDEN_TOP_SEGMENTS = new Set([
  'node_modules',
  'src',
  'tests',
  'e2e',
  'scripts',
  'docs',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'tsconfig.build.json',
]);

const PREVIEW_SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store, max-age=0',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self' file:",
});

export interface DemoPreviewSessionInfo {
  readonly active: boolean;
  readonly port: number | null;
  readonly previewOrigin: string | null;
}

function sendPlainError(
  res: http.ServerResponse,
  statusCode: number,
  message: string,
  extraHeaders: Record<string, string> = {},
  isHead = false,
): void {
  const body = Buffer.from(message, 'utf8');
  res.writeHead(statusCode, {
    ...PREVIEW_SECURITY_HEADERS,
    ...extraHeaders,
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': String(body.byteLength),
  });
  if (isHead) {
    res.end();
  } else {
    res.end(body);
  }
}

function resolveMimeType(relSegments: readonly string[]): string | null {
  const fileName = relSegments[relSegments.length - 1] ?? '';
  if (relSegments.length === 1 && fileName === 'LICENSE') {
    return 'text/plain; charset=utf-8';
  }
  const ext = path.extname(fileName).toLowerCase();
  return ALLOWED_MIME_BY_EXT[ext] ?? null;
}

/**
 * 受控本地回环预览服务器（N3A）：
 * 1. 强制仅绑定 `127.0.0.1` 随机空闲端口（`port: 0`），绝不监听 `0.0.0.0` 或局域网网卡；
 * 2. 仅接受 `GET` 与 `HEAD` 请求，其余 HTTP 方法一律 `405` 拒绝；
 * 3. 每次请求实时执行路径段白名单校验、逐级 `lstat` 符号链接拦截、`O_NOFOLLOW` 文件句柄读取及 `realpath` 边界核验，
 *    彻底阻断 `..`、`%2e%2e`、符号链接逃逸、隐藏目录（`.git`/`.studio`）与非白名单工程文件读取；
 * 4. 所有错误响应均不回显任何宿主绝对路径。
 */
export class DemoPreviewServer {
  private readonly siteRootInput: string;
  private pinnedRealRoot: string | null = null;
  private server: http.Server | null = null;
  private readonly sockets = new Set<Socket>();
  private portNum: number | null = null;
  private startPromise: Promise<DemoPreviewSessionInfo> | null = null;

  constructor(siteRoot: string) {
    if (!siteRoot || !path.isAbsolute(siteRoot) || siteRoot.includes('\0')) {
      throw new Error('非法的预览服务站点根目录。');
    }
    this.siteRootInput = siteRoot;
  }

  get info(): DemoPreviewSessionInfo {
    if (!this.server || !this.server.listening || this.portNum === null) {
      return { active: false, port: null, previewOrigin: null };
    }
    return {
      active: true,
      port: this.portNum,
      previewOrigin: `http://${LOOPBACK_HOST}:${this.portNum}`,
    };
  }

  async start(): Promise<DemoPreviewSessionInfo> {
    if (this.server && this.server.listening && this.portNum !== null) {
      return this.info;
    }
    if (this.startPromise) {
      return this.startPromise;
    }
    this.startPromise = this.doStart().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async doStart(): Promise<DemoPreviewSessionInfo> {
    let preStat;
    let realRoot: string;
    try {
      preStat = await fsp.lstat(this.siteRootInput);
      if (preStat.isSymbolicLink() || !preStat.isDirectory()) {
        throw new Error('invalid_root');
      }
      realRoot = await fsp.realpath(this.siteRootInput);
    } catch {
      throw new Error('预览站点根目录不存在或不是真实目录。');
    }
    if (containsDotGit(realRoot)) {
      throw new Error('拒绝启动预览：目标目录位于 .git 内部。');
    }
    this.pinnedRealRoot = realRoot;

    const srv = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    srv.on('connection', (socket: Socket) => {
      this.sockets.add(socket);
      socket.once('close', () => {
        this.sockets.delete(socket);
      });
    });

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        srv.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        srv.removeListener('error', onError);
        resolve();
      };
      srv.once('error', onError);
      srv.once('listening', onListening);
      srv.listen(0, LOOPBACK_HOST);
    });

    const addr = srv.address();
    if (!addr || typeof addr === 'string' || addr.address !== LOOPBACK_HOST || addr.port <= 0) {
      srv.close();
      throw new Error('预览服务器绑定本地回环地址失败。');
    }

    this.server = srv;
    this.portNum = addr.port;
    return this.info;
  }

  async stop(): Promise<void> {
    if (this.startPromise) {
      await this.startPromise.catch(() => undefined);
    }
    const srv = this.server;
    this.server = null;
    this.portNum = null;
    if (!srv) {
      this.sockets.clear();
      return;
    }

    if (typeof srv.closeIdleConnections === 'function') {
      srv.closeIdleConnections();
    }
    if (typeof srv.closeAllConnections === 'function') {
      srv.closeAllConnections();
    }
    for (const sock of this.sockets) {
      sock.destroy();
    }
    this.sockets.clear();

    if (!srv.listening) {
      return;
    }

    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const method = (req.method ?? '').toUpperCase();
    const isHead = method === 'HEAD';
    if (method !== 'GET' && method !== 'HEAD') {
      sendPlainError(
        res,
        405,
        '预览服务仅允许只读 GET 或 HEAD 请求。',
        { Allow: 'GET, HEAD' },
        false,
      );
      return;
    }

    const pinnedRoot = this.pinnedRealRoot;
    if (!pinnedRoot) {
      sendPlainError(res, 503, '预览服务尚未就绪。', {}, isHead);
      return;
    }

    // 防 DNS Rebinding：Host 头若存在，仅允许 127.0.0.1 或 localhost（可选当前端口）
    const hostHeader = (req.headers.host ?? '').trim().toLowerCase();
    if (hostHeader) {
      const allowedHosts = new Set([
        LOOPBACK_HOST,
        'localhost',
        ...(this.portNum !== null
          ? [`${LOOPBACK_HOST}:${this.portNum}`, `localhost:${this.portNum}`]
          : []),
      ]);
      if (!allowedHosts.has(hostHeader)) {
        sendPlainError(res, 403, '拒绝非本地回环主机的预览请求。', {}, isHead);
        return;
      }
    }

    const rawUrl = req.url ?? '/';
    if (rawUrl.length > 2048 || rawUrl.includes('\0') || rawUrl.includes('\\')) {
      sendPlainError(res, 400, '非法的请求地址。', {}, isHead);
      return;
    }

    // 拦截原始 URL 中包含编码形式反斜杠或路径穿越（如 %2e%2e、%5c、%00）
    if (/%00|%5c/i.test(rawUrl)) {
      sendPlainError(res, 403, '拒绝访问越界或非法编码路径。', {}, isHead);
      return;
    }

    // 在 URL 规范化折叠 `..` 之前，先直接解码原始路径部分，显式拦截 `/../` 与 `/%2e%2e/` 穿越探测
    const rawPathPart = (rawUrl.split('?')[0] ?? '/').split('#')[0] ?? '/';
    let decodedRawPath: string;
    try {
      decodedRawPath = decodeURIComponent(rawPathPart);
    } catch {
      sendPlainError(res, 400, '请求路径编码无效。', {}, isHead);
      return;
    }

    if (
      decodedRawPath.includes('\0') ||
      decodedRawPath.includes('\\') ||
      !decodedRawPath.startsWith('/')
    ) {
      sendPlainError(res, 403, '拒绝访问非法路径。', {}, isHead);
      return;
    }

    // 同源受控只读拾取脚本路由（零磁盘读取、符合 script-src 'self'）
    if (decodedRawPath === STUDIO_INSPECTOR_PATH) {
      res.writeHead(200, {
        ...PREVIEW_SECURITY_HEADERS,
        'Content-Type': 'text/javascript; charset=utf-8',
        'Content-Length': String(STUDIO_INSPECTOR_SCRIPT.byteLength),
      });
      if (isHead) res.end();
      else res.end(STUDIO_INSPECTOR_SCRIPT);
      return;
    }

    // 受控历史快照只读路由：/__studio_rev/<40位hexSHA>/<站内白名单静态路径>（供前后对比双 iframe 真实渲染）
    if (decodedRawPath.startsWith(STUDIO_REV_PREFIX)) {
      const rest = decodedRawPath.slice(STUDIO_REV_PREFIX.length);
      const slashIdx = rest.indexOf('/');
      const revSha = (slashIdx === -1 ? rest : rest.slice(0, slashIdx)).toLowerCase();
      const subPath = slashIdx === -1 ? '' : rest.slice(slashIdx + 1);
      if (!/^[0-9a-f]{40}$/.test(revSha)) {
        sendPlainError(res, 403, '非法的历史快照版本号。', {}, isHead);
        return;
      }
      const revSegs = subPath.split('/').filter((s) => s.length > 0);
      if (revSegs.some((seg) => seg === '.' || seg === '..' || seg.startsWith('.'))) {
        sendPlainError(res, 403, '拒绝访问越界或隐藏快照路径。', {}, isHead);
        return;
      }
      const effectiveRevSegs = revSegs.length === 0 ? ['index.html'] : revSegs;
      if (FORBIDDEN_TOP_SEGMENTS.has(effectiveRevSegs[0]!.toLowerCase())) {
        sendPlainError(res, 403, '该工程路径不在快照预览白名单内。', {}, isHead);
        return;
      }
      const revMime = resolveMimeType(effectiveRevSegs);
      if (!revMime) {
        sendPlainError(res, 403, '该文件类型不在静态快照预览白名单内。', {}, isHead);
        return;
      }
      const belongs = await G.isAncestor(pinnedRoot, revSha, 'HEAD').catch(() => false);
      if (!belongs) {
        sendPlainError(res, 403, '目标历史快照不属于当前项目主分支历史，已拒绝访问。', {}, isHead);
        return;
      }
      const revRelPath = effectiveRevSegs.join('/');
      const blob = await G.readRegularBlobBuffer(
        pinnedRoot,
        revSha,
        revRelPath,
        resolveSitePurposeMaxBytes(revRelPath),
      ).catch(() => ({ kind: 'missing' as const }));
      if (blob.kind === 'missing') {
        sendPlainError(res, 404, '该历史快照版本不包含请求的静态页面（可能为初始化前基线）。', {}, isHead);
        return;
      }
      if (blob.kind === 'forbidden_entry') {
        sendPlainError(res, 403, '拒绝通过历史快照访问符号链接或非普通文件条目。', {}, isHead);
        return;
      }
      if (blob.kind === 'too_large') {
        sendPlainError(res, 413, '历史快照资源体积超出预览上限。', {}, isHead);
        return;
      }
      const isHtmlRev = revMime.startsWith('text/html');
      const isCssRev = revMime.startsWith('text/css');
      const baseDirRel = effectiveRevSegs.slice(0, -1).join('/');
      const bodyBuf = isHtmlRev
        ? Buffer.from(
            rewriteRelativeAssetsForRev(blob.data.toString('utf8'), revSha, baseDirRel),
            'utf8',
          )
        : isCssRev
          ? Buffer.from(rewriteCssRootUrlsForRev(blob.data.toString('utf8'), revSha), 'utf8')
          : blob.data;
      res.writeHead(200, {
        ...PREVIEW_SECURITY_HEADERS,
        'Content-Type': revMime,
        'Content-Length': String(bodyBuf.byteLength),
      });
      if (isHead) res.end();
      else res.end(bodyBuf);
      return;
    }

    const rawSegments = decodedRawPath.split('/').filter((s) => s.length > 0);
    if (
      rawSegments.some(
        (seg) =>
          seg === '.' ||
          seg === '..' ||
          seg.startsWith('.'),
      )
    ) {
      sendPlainError(res, 403, '拒绝访问受保护或越界路径。', {}, isHead);
      return;
    }

    const effectiveSegments = rawSegments.length === 0 ? ['index.html'] : rawSegments;
    const topLower = effectiveSegments[0]!.toLowerCase();
    if (FORBIDDEN_TOP_SEGMENTS.has(topLower)) {
      sendPlainError(res, 403, '该工程路径不在站点预览白名单内。', {}, isHead);
      return;
    }

    const mimeType = resolveMimeType(effectiveSegments);
    if (!mimeType) {
      sendPlainError(res, 403, '该文件类型不在静态站点预览白名单内。', {}, isHead);
      return;
    }

    // 每次请求复核站点根目录真实身份，防止根目录本身在运行期被符号链接替换
    let currentRealRoot: string;
    try {
      const rootLstat = await fsp.lstat(this.siteRootInput);
      if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) {
        sendPlainError(res, 403, '站点根目录状态异常，拒绝服务。', {}, isHead);
        return;
      }
      currentRealRoot = await fsp.realpath(this.siteRootInput);
    } catch {
      sendPlainError(res, 404, '站点目录不可访问。', {}, isHead);
      return;
    }
    if (currentRealRoot !== pinnedRoot) {
      sendPlainError(res, 403, '站点根目录真实路径已变更，拒绝访问。', {}, isHead);
      return;
    }

    // 逐级 lstat + realpath 核验每一层子目录与最终目标，严格拦截任何符号链接跳板
    let curPath = pinnedRoot;
    for (let i = 0; i < effectiveSegments.length - 1; i++) {
      curPath = path.join(curPath, effectiveSegments[i]!);
      let dirSt;
      try {
        dirSt = await fsp.lstat(curPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          sendPlainError(res, 404, '未找到请求的页面资源。', {}, isHead);
          return;
        }
        sendPlainError(res, 403, '无法访问目标目录。', {}, isHead);
        return;
      }
      if (dirSt.isSymbolicLink() || !dirSt.isDirectory()) {
        sendPlainError(res, 403, '拒绝通过符号链接或非目录节点访问资源。', {}, isHead);
        return;
      }
      const realSubDir = await fsp.realpath(curPath).catch(() => null);
      if (!realSubDir || realSubDir !== curPath || !isInsideRoot(realSubDir, pinnedRoot)) {
        sendPlainError(res, 403, '目录真实路径超出站点根边界，已拦截。', {}, isHead);
        return;
      }
    }

    const candidateAbs = path.join(curPath, effectiveSegments[effectiveSegments.length - 1]!);
    if (!isInsideRoot(candidateAbs, pinnedRoot) || candidateAbs === pinnedRoot || containsDotGit(candidateAbs)) {
      sendPlainError(res, 403, '目标路径超出站点允许范围，已拦截。', {}, isHead);
      return;
    }

    let targetLstat;
    try {
      targetLstat = await fsp.lstat(candidateAbs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        sendPlainError(res, 404, '未找到请求的页面或静态资源。', {}, isHead);
        return;
      }
      sendPlainError(res, 403, '无法读取请求资源。', {}, isHead);
      return;
    }

    if (targetLstat.isSymbolicLink()) {
      sendPlainError(res, 403, '拒绝访问符号链接文件。', {}, isHead);
      return;
    }
    if (!targetLstat.isFile()) {
      sendPlainError(res, 403, '请求目标不是普通静态文件。', {}, isHead);
      return;
    }

    let fh: fsp.FileHandle | undefined;
    try {
      fh = await fsp.open(
        candidateAbs,
        fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0),
      );
      const fdStat = await fh.stat();
      if (!fdStat.isFile() || fdStat.isSymbolicLink()) {
        sendPlainError(res, 403, '拒绝访问非普通文件目标。', {}, isHead);
        return;
      }
      if (fdStat.nlink > 1) {
        sendPlainError(res, 403, '拒绝访问存在硬链接的静态资源。', {}, isHead);
        return;
      }
      if (fdStat.dev !== targetLstat.dev || fdStat.ino !== targetLstat.ino) {
        sendPlainError(res, 403, '请求期间目标文件身份发生变化，已拦截。', {}, isHead);
        return;
      }
      const maxPreviewBytes = resolveSitePurposeMaxBytes(effectiveSegments.join('/'));
      if (fdStat.size > maxPreviewBytes) {
        sendPlainError(res, 413, '静态资源体积超出本地预览上限。', {}, isHead);
        return;
      }
      const realTarget = await fsp.realpath(candidateAbs);
      if (
        realTarget !== candidateAbs ||
        !isInsideRoot(realTarget, pinnedRoot) ||
        realTarget === pinnedRoot
      ) {
        sendPlainError(res, 403, '文件真实路径超出站点根目录边界，已拦截。', {}, isHead);
        return;
      }

      const rawContent = await fh.readFile();
      const content = mimeType.startsWith('text/html')
        ? injectInspectorScriptIntoHtml(rawContent.toString('utf8'))
        : rawContent;
      if (isHead) {
        res.writeHead(200, {
          ...PREVIEW_SECURITY_HEADERS,
          'Content-Type': mimeType,
          'Content-Length': String(content.byteLength),
        });
        res.end();
        return;
      }

      res.writeHead(200, {
        ...PREVIEW_SECURITY_HEADERS,
        'Content-Type': mimeType,
        'Content-Length': String(content.byteLength),
      });
      res.end(content);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ELOOP' || code === 'EMLINK') {
        sendPlainError(res, 403, '拒绝访问符号链接文件。', {}, isHead);
        return;
      }
      if (code === 'ENOENT') {
        sendPlainError(res, 404, '未找到请求的静态资源。', {}, isHead);
        return;
      }
      sendPlainError(res, 500, '读取预览资源时发生内部错误。', {}, isHead);
    } finally {
      await fh?.close().catch(() => undefined);
    }
  }
}

/**
 * 全局预览服务器注册表：按项目根目录物理路径（或归一化键）统一纳管所有活跃预览实例，
 * 供项目关闭（`projects:close` / `TaskController.dispose`）与应用退出（`src/main/lifecycle.ts`）一键释放全部监听端口。
 */
export class DemoPreviewRegistry {
  private readonly servers = new Map<string, DemoPreviewServer>();

  private keyOf(projectRoot: string): string {
    return path.resolve(projectRoot);
  }

  getInfo(projectRoot: string): DemoPreviewSessionInfo {
    const srv = this.servers.get(this.keyOf(projectRoot));
    return srv ? srv.info : { active: false, port: null, previewOrigin: null };
  }

  async startForProject(projectRoot: string): Promise<DemoPreviewSessionInfo> {
    const key = this.keyOf(projectRoot);
    let srv = this.servers.get(key);
    if (!srv) {
      srv = new DemoPreviewServer(projectRoot);
      this.servers.set(key, srv);
    }
    try {
      return await srv.start();
    } catch (err) {
      this.servers.delete(key);
      await srv.stop().catch(() => undefined);
      throw err;
    }
  }

  async stopForProject(projectRoot: string): Promise<DemoPreviewSessionInfo> {
    const key = this.keyOf(projectRoot);
    const srv = this.servers.get(key);
    this.servers.delete(key);
    if (srv) {
      await srv.stop();
    }
    return { active: false, port: null, previewOrigin: null };
  }

  get activeCount(): number {
    let count = 0;
    for (const srv of this.servers.values()) {
      if (srv.info.active) count += 1;
    }
    return count;
  }

  async stopAll(): Promise<void> {
    const list = [...this.servers.values()];
    this.servers.clear();
    await Promise.allSettled(list.map((s) => s.stop()));
  }
}

export const globalDemoPreviewRegistry = new DemoPreviewRegistry();

export async function stopAllDemoPreviewServers(): Promise<void> {
  await globalDemoPreviewRegistry.stopAll();
}
