import { escapeHtml, scanSiteHtml, editHtml, type HtmlEdit } from './site-html.js';
import { mergeSiteApp } from './site-app.js';
import { constants as fsConstants } from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { containsDotGit, isInsideRoot } from '../executor/path-guard.js';
import * as G from '../git/git.js';
import { withProjectWriteLock } from '../git/project-lock.js';
import {
  buildSanitizedPublicImageBuffer,
  materializePublishedAssetFile,
  MAX_IMAGE_ASSET_BYTES,
  MAX_SITE_TEXT_FILE_BYTES,
  MAX_SPEC_DOC_FILE_BYTES,
  readStoredOriginalAssetBuffer,
  resolveSitePurposeMaxBytes,
} from '../persistence/project-assets.js';
import {
  removeWorktreeFileIfPresent,
  writeWorktreeBinaryFile,
  writeWorktreeTextFile,
} from '../persistence/worktree-fs.js';
import type { ManualEditConflict, SiteContentRecord } from './content-schema.js';
import { renderV3SiteArtifacts } from './site-renderer.js';
import {
  FrozenSpecDocumentSchema,
  getDemoStageHonesty,
  type DemoStage,
  type ParsedFrozenSpec,
  type ScaffoldScriptsDigest,
} from './demo-state.js';
import { sha256Hex } from './requirements-schema.js';
import {
  ALLOWED_TEMPLATE_LICENSES,
  findNoviceTemplate,
  type NoviceTemplate,
} from './template-catalog.js';

export const FROZEN_SPEC_V1_REL_PATH = 'docs/requirements/spec.v1.0.json';
export { MAX_SITE_TEXT_FILE_BYTES, MAX_SPEC_DOC_FILE_BYTES };

export function resolveScaffoldReadPolicy(relPath: string): { maxBytes: number; kindLabel: string } {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const maxBytes = resolveSitePurposeMaxBytes(normalized);
  if (normalized.startsWith('docs/requirements/')) {
    return { maxBytes, kindLabel: '冻结规格文件' };
  }
  if (maxBytes === MAX_IMAGE_ASSET_BYTES) {
    return { maxBytes, kindLabel: '公开图片素材文件' };
  }
  return { maxBytes, kindLabel: '站点脚手架文本文件' };
}

export const MANAGED_SCAFFOLD_REL_PATHS: readonly string[] = Object.freeze([
  '.gitignore',
  'LICENSE',
  'package.json',
  'index.html',
  'styles.css',
  'app.js',
  'scripts/build-site.mjs',
  'scripts/test-site.mjs',
]);

/** 首次初始化时若主项目已存在下列文件，则视为已有用户项目冲突，默认拒绝覆盖 */
const CONFLICT_SENSITIVE_SCAFFOLD_PATHS: readonly string[] = Object.freeze([
  'LICENSE',
  'package.json',
  'index.html',
  'styles.css',
  'app.js',
  'scripts/build-site.mjs',
  'scripts/test-site.mjs',
]);

export class DemoSpecNotFrozenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DemoSpecNotFrozenError';
  }
}

export class DemoScaffoldDirtyWorkspaceError extends Error {
  constructor(readonly dirtyPaths: readonly string[]) {
    super(
      `主项目中存在未保存的文件改动（${dirtyPaths.slice(0, 5).join('、')}），为避免覆盖你的工作内容，请先处理后再初始化或切换 Demo 阶段。`,
    );
    this.name = 'DemoScaffoldDirtyWorkspaceError';
  }
}

export class DemoScaffoldFileConflictError extends Error {
  constructor(readonly conflictPaths: readonly string[], readonly signature: string) {
    super(
      `主项目中已存在同名站点文件（${conflictPaths.join('、')}），为避免覆盖你的已有项目内容，已停止自动初始化；请确认备份后再明确允许覆盖。确认指纹：${signature}`,
    );
    this.name = 'DemoScaffoldFileConflictError';
  }
}

export type { ParsedFrozenSpec };

export interface LoadedFrozenSpec {
  spec: ParsedFrozenSpec;
  template: NoviceTemplate;
  rawJsonText: string;
  relativePath: string;
}

async function readSafeBytes(
  realProjectRoot: string,
  relPath: string,
): Promise<Buffer | null> {
  const parts = relPath.split('/').filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === '.' || p === '..')) {
    throw new DemoSpecNotFrozenError(`非法的规格文件路径：${relPath}`);
  }
  let cur = realProjectRoot;
  for (let i = 0; i < parts.length - 1; i++) {
    cur = path.join(cur, parts[i]!);
    let st;
    try {
      st = await fsp.lstat(cur);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new DemoSpecNotFrozenError(`拒绝读取规格文件：路径包含符号链接或非目录节点（${relPath}）。`);
    }
    const realDir = await fsp.realpath(cur);
    if (realDir !== cur || !isInsideRoot(realDir, realProjectRoot)) {
      throw new DemoSpecNotFrozenError(`拒绝读取规格文件：目录真实路径越出项目边界（${relPath}）。`);
    }
  }

  const targetAbs = path.join(cur, parts[parts.length - 1]!);
  let preSt;
  try {
    preSt = await fsp.lstat(targetAbs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  if (preSt.isSymbolicLink() || !preSt.isFile()) {
    throw new DemoSpecNotFrozenError(`拒绝读取规格文件：目标文件是符号链接或非普通文件（${relPath}）。`);
  }

  const policy = resolveScaffoldReadPolicy(relPath);
  let fh: fsp.FileHandle | undefined;
  try {
    fh = await fsp.open(
      targetAbs,
      fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0),
    );
    const st = await fh.stat();
    if (!st.isFile() || st.nlink !== 1 || st.size > policy.maxBytes) {
      throw new DemoSpecNotFrozenError(`${policy.kindLabel}大小或链接属性异常（${relPath}）。`);
    }
    const realTarget = await fsp.realpath(targetAbs);
    if (realTarget !== targetAbs || !isInsideRoot(realTarget, realProjectRoot)) {
      throw new DemoSpecNotFrozenError(`拒绝读取${policy.kindLabel}：文件真实路径越出项目边界（${relPath}）。`);
    }
    return await fh.readFile();
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

async function readSafeFileInsideRoot(root: string, relPath: string, expectedSha256?: string | null) {
  const buf = await readSafeBytes(root, relPath);
  if (buf === null) return null;
  if (relPath.startsWith('docs/requirements/') && !buf.length) throw new DemoSpecNotFrozenError('冻结规格文件为空。');
  if (expectedSha256 && sha256Hex(buf) !== expectedSha256) {
    throw new DemoSpecNotFrozenError(`冻结规格文件（${relPath}）的内容摘要与冻结记录指纹不一致，请重新核对。`);
  }
  const text = buf.toString('utf8');
  if (!buf.equals(Buffer.from(text))) throw new Error(`${relPath} 不是有效的 UTF-8，已停止更新。`);
  return text;
}

export interface ExpectedFrozenSpecDigest {
  expectedSpecJsonSha256?: string | null;
  expectedSpecMdSha256?: string | null;
  expectedTemplateId?: string | null;
}

/**
 * 校验并加载明确指定的冻结版本，仅未指定时默认 v1.0。
 * - 强制核验文件名版本号与内部 `specVersion` 一致、模板元数据（ID/许可证/作者/版权署名）与目录一致；
 * - 若调用方传入冻结时落盘记录的 SHA-256 指纹，逐字节复核 JSON 与配套 Markdown 文件摘要，杜绝篡改绕过。
 */
export async function loadVerifiedFrozenSpec(
  projectRoot: string,
  preferredVersion?: string | null,
  expected?: ExpectedFrozenSpecDigest,
): Promise<LoadedFrozenSpec> {
  let realRoot: string;
  try {
    realRoot = await fsp.realpath(projectRoot);
  } catch {
    throw new DemoSpecNotFrozenError('无法访问或解析项目根目录，请确认项目文件夹存在且权限正常。');
  }

  const expectedFileVersion = preferredVersion ?? 'v1.0';
  if (!/^v1\.\d{1,3}$/.test(expectedFileVersion)) {
    throw new DemoSpecNotFrozenError(`非法的冻结规格版本号：${expectedFileVersion}`);
  }
  const activeRelPath = `docs/requirements/spec.${expectedFileVersion}.json`;
  const activeText = await readSafeFileInsideRoot(realRoot, activeRelPath, expected?.expectedSpecJsonSha256);
  if (activeText === null) {
    throw new DemoSpecNotFrozenError(
      `尚未找到已冻结的需求规格（${activeRelPath}）。请先完成六步需求向导并确认冻结方案后，再启动 Demo 生成。`,
    );
  }

  if (preferredVersion != null || expected?.expectedSpecMdSha256) {
    const mdRelPath = `docs/requirements/spec.${expectedFileVersion}.md`;
    const mdText = await readSafeFileInsideRoot(realRoot, mdRelPath, expected?.expectedSpecMdSha256);
    if (mdText === null) {
      throw new DemoSpecNotFrozenError(
        `缺少与冻结规格配套的 Markdown 说明文档（${mdRelPath}），冻结完整性核验失败。`,
      );
    }
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(activeText);
  } catch {
    throw new DemoSpecNotFrozenError(`冻结规格文件不是合法的 JSON 格式（${activeRelPath}）。`);
  }

  const parsed = FrozenSpecDocumentSchema.safeParse(rawJson);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join('.') || 'spec'}: ${i.message}`)
      .join('；');
    throw new DemoSpecNotFrozenError(`冻结规格文件未通过完整性校验（${detail}）。`);
  }

  const spec = parsed.data;
  if (spec.specVersion !== expectedFileVersion) {
    throw new DemoSpecNotFrozenError(
      `冻结规格文件名版本（${expectedFileVersion}）与文档内部声明版本（${spec.specVersion}）不一致，拒绝加载。`,
    );
  }

  const tplInfo = spec.chapters.ch8_visualAndTemplate.template;
  if (expected?.expectedTemplateId && tplInfo.id !== expected.expectedTemplateId) {
    throw new DemoSpecNotFrozenError(
      `冻结规格引用的模板（${tplInfo.id}）与已批准冻结记录（${expected.expectedTemplateId}）不一致，拒绝加载。`,
    );
  }
  const template = findNoviceTemplate(tplInfo.id);
  if (!template) {
    throw new DemoSpecNotFrozenError(
      `冻结规格引用的模板不在受审开源模板目录中：${tplInfo.id}`,
    );
  }
  if (!ALLOWED_TEMPLATE_LICENSES.includes(template.license)) {
    throw new DemoSpecNotFrozenError(
      `所选模板许可证不合规（${template.license}），仅允许 MIT 或 Apache-2.0。`,
    );
  }
  if (
    tplInfo.license !== template.license ||
    tplInfo.author !== template.author ||
    tplInfo.copyrightNotice !== template.copyrightNotice
  ) {
    throw new DemoSpecNotFrozenError(
      `冻结规格中的模板署名或开源协议信息与受审模板目录不一致（${template.id}），拒绝加载。`,
    );
  }

  return {
    spec,
    template,
    rawJsonText: activeText,
    relativePath: activeRelPath,
  };
}

export async function hasVerifiedFrozenSpec(
  projectRoot: string,
  preferredVersion?: string | null,
  expected?: ExpectedFrozenSpecDigest,
): Promise<boolean> {
  try {
    await loadVerifiedFrozenSpec(projectRoot, preferredVersion, expected);
    return true;
  } catch {
    return false;
  }
}

export function renderLicenseFile(template: NoviceTemplate): string {
  if (template.license === 'Apache-2.0') {
    return [
      'Apache License',
      'Version 2.0, January 2004',
      'http://www.apache.org/licenses/',
      '',
      template.copyrightNotice,
      `Original Author: ${template.author}`,
      `Template Reference: ${template.name} (${template.id})`,
      `Upstream Repository: ${template.repoUrl}`,
      '',
      'Licensed under the Apache License, Version 2.0 (the "License");',
      'you may not use this file except in compliance with the License.',
      'You may obtain a copy of the License at',
      '',
      '    http://www.apache.org/licenses/LICENSE-2.0',
      '',
      'Unless required by applicable law or agreed to in writing, software',
      'distributed under the License is distributed on an "AS IS" BASIS,',
      'WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.',
      'See the License for the specific language governing permissions and',
      'limitations under the License.',
      '',
    ].join('\n');
  }

  return [
    'MIT License',
    '',
    template.copyrightNotice,
    `Original Author: ${template.author}`,
    `Template Reference: ${template.name} (${template.id})`,
    `Upstream Repository: ${template.repoUrl}`,
    '',
    'Permission is hereby granted, free of charge, to any person obtaining a copy',
    'of this software and associated documentation files (the "Software"), to deal',
    'in the Software without restriction, including without limitation the rights',
    'to use, copy, modify, merge, publish, distribute, sublicense, and/or sell',
    'copies of the Software, and to permit persons to whom the Software is',
    'furnished to do so, subject to the following conditions:',
    '',
    'The above copyright notice and this permission notice shall be included in all',
    'copies or substantial portions of the Software.',
    '',
    'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
    'IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,',
    'FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE',
    'AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER',
    'LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,',
    'OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE',
    'SOFTWARE.',
    '',
  ].join('\n');
}

function renderBrandMarkDataUri(accentHex: string, primaryHex: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 44 44"><rect width="44" height="44" rx="10" fill="${accentHex}"/><circle cx="22" cy="22" r="10" fill="${primaryHex}" fill-opacity="0.88"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function renderGalleryCardDataUri(surfaceHex: string, accentHex: string, index: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="300" viewBox="0 0 480 300"><rect width="480" height="300" rx="16" fill="${surfaceHex}"/><circle cx="${110 + index * 55}" cy="135" r="54" fill="${accentHex}" fill-opacity="0.28"/><rect x="44" y="220" width="210" height="16" rx="8" fill="${accentHex}" fill-opacity="0.45"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function renderIndexHtml(
  spec: ParsedFrozenSpec,
  template: NoviceTemplate,
  stage: DemoStage,
): string {
  const honesty = getDemoStageHonesty(stage);
  const siteName = spec.chapters.ch0_overview.siteName.trim();
  const positioning = spec.chapters.ch2_positioningAndSuccess.oneLinePositioning.trim();
  const pages = spec.chapters.ch5_pages.pages;
  const mustFeatures = spec.chapters.ch6_featureScope.mustHaveFeatures;
  const goals = spec.chapters.ch1_backgroundAndGoals?.coreGoals ?? [];
  const contactEnabled = spec.chapters.ch4_coreUserJourney.contactFormEnabled;
  const contactDelivery = spec.chapters.ch4_coreUserJourney.contactFormDelivery.trim();
  const privacyNote =
    spec.chapters.ch9_privacyAndCompliance?.privacyAndDataNote?.trim() ||
    '本站仅在访客主动提交咨询时处理所填联系信息，不采集无关隐私数据。';

  const brandIconUri = renderBrandMarkDataUri(
    template.previewPalette.accent,
    template.previewPalette.primary,
  );

  const navItemsHtml = pages
    .map((p, idx) => {
      const targetId = idx === 0 ? '#hero-top' : `#page-sec-${idx}`;
      return `<li><a href="${targetId}" class="nav-link">${escapeHtml(p)}</a></li>`;
    })
    .join('\n            ');

  const baseSections = template.previewLayout.sections;
  const sectionCount = Math.max(baseSections.length, Math.max(pages.length - 1, 0));
  const pageSectionsHtml = Array.from({ length: sectionCount }, (_, idx) => {
    const baseSec = baseSections[idx % Math.max(baseSections.length, 1)]!;
    const secId = idx < baseSections.length ? baseSec.id : `extra-page-${idx + 1}`;
    const matchedPageTitle = pages[idx + 1] ?? baseSec.heading;
    const anchorId = `page-sec-${idx + 1}`;
    const cardsCount = Math.min(Math.max(baseSec.itemCount, 1), 4);
    const cardsHtml = Array.from({ length: cardsCount }, (_, cIdx) => {
      const featText =
        mustFeatures[(idx + cIdx) % Math.max(mustFeatures.length, 1)] ??
        goals[(idx + cIdx) % Math.max(goals.length, 1)] ??
        baseSec.summary;
      const imgUri = renderGalleryCardDataUri(
        template.previewPalette.surface,
        template.previewPalette.accent,
        cIdx + 1,
      );
      return `
          <article class="feature-card" data-section-card="${escapeHtml(secId)}-${cIdx + 1}">
            <img
              src="${imgUri}"
              alt="${escapeHtml(`${siteName} ${matchedPageTitle} 示意配图 ${cIdx + 1}`)}"
              class="card-illustration"
              width="480"
              height="300"
            />
            <div class="card-body">
              <h3 class="card-title">${escapeHtml(`${matchedPageTitle} · 重点 ${cIdx + 1}`)}</h3>
              <p class="card-text">${escapeHtml(featText)}</p>
            </div>
          </article>`;
    }).join('\n');

    return `
      <section id="${anchorId}" class="content-section" aria-labelledby="heading-${escapeHtml(secId)}">
        <div class="section-header">
          <h2 id="heading-${escapeHtml(secId)}" class="section-title">${escapeHtml(matchedPageTitle)}</h2>
          <p class="section-summary">${escapeHtml(baseSec.summary)}</p>
        </div>
        <div class="card-grid">
          ${cardsHtml}
        </div>
      </section>`;
  }).join('\n');

  const isDisabledStatic = stage === 'demo_1_visual';
  const disabledAttr = isDisabledStatic ? ' disabled aria-disabled="true"' : '';
  const formMode = honesty.formBehavior;

  let stageFormNotice = '';
  if (stage === 'demo_1_visual') {
    stageFormNotice =
      '当前处于【视觉效果稿】阶段：下方表单仅用于核对桌面端与手机竖屏排版，输入框与提交按钮处于静态禁用状态，不会发送或保存任何数据。';
  } else if (stage === 'demo_2_interactive') {
    stageFormNotice =
      '当前处于【交互演示稿】阶段：你可以填写并点击提交体验完整交互校验，提交内容仅暂存于当前浏览器页面的本地内存沙箱，刷新即清空，未接入外部持久化。';
  } else if (contactEnabled) {
    stageFormNotice = `当前处于【真实预览稿】阶段：留言表单明确配置的数据接收去向为「${contactDelivery}」。本地预览阶段不会静默向公网发信，正式上线后请在外网实测确认真实邮箱收到通知邮件。`;
  } else {
    stageFormNotice =
      '当前处于【真实预览稿】阶段：按已冻结方案，本站定位为纯静态信息展示，不开启在线表单收集，仅展示明确联系方式说明。';
  }

  const isStaticNoForm = stage === 'demo_3_candidate' && !contactEnabled;
  const formHtml = isStaticNoForm
    ? `
      <section id="contact-section" class="content-section contact-box" aria-labelledby="heading-contact">
        <div class="section-header">
          <h2 id="heading-contact" class="section-title">联系与合作说明</h2>
          <p class="section-summary" data-testid="form-stage-notice">${escapeHtml(stageFormNotice)}</p>
        </div>
        <div class="contact-form" data-form-mode="${formMode}" data-contact-enabled="false">
          <p class="card-text">本站不采集在线留言表单数据，请通过品牌公示渠道直接联系。</p>
        </div>
        <p class="privacy-note">${escapeHtml(privacyNote)}</p>
      </section>`
    : `
      <section id="contact-section" class="content-section contact-box" aria-labelledby="heading-contact">
        <div class="section-header">
          <h2 id="heading-contact" class="section-title">联系与留言咨询</h2>
          <p class="section-summary" data-testid="form-stage-notice">${escapeHtml(stageFormNotice)}</p>
        </div>
        <form
          id="studio-contact-form"
          class="contact-form"
          data-form-mode="${formMode}"
          data-contact-enabled="${contactEnabled ? 'true' : 'false'}"
          novalidate
        >
          <div class="form-field">
            <label for="visitor-name">你的称呼</label>
            <input
              id="visitor-name"
              name="visitorName"
              type="text"
              aria-label="你的称呼"
              placeholder="例如：林先生 / 陈女士"
              required${disabledAttr}
            />
          </div>
          <div class="form-field">
            <label for="visitor-contact">回访邮箱或联系电话</label>
            <input
              id="visitor-contact"
              name="visitorContact"
              type="text"
              aria-label="回访邮箱或联系电话"
              placeholder="例如：hello@example.com"
              required${disabledAttr}
            />
          </div>
          <div class="form-field">
            <label for="visitor-message">咨询内容与需求说明</label>
            <textarea
              id="visitor-message"
              name="visitorMessage"
              rows="4"
              aria-label="咨询内容与需求说明"
              placeholder="请简述你想咨询的服务、档期或合作意向"
              required${disabledAttr}
            ></textarea>
          </div>
          <button
            type="submit"
            id="contact-submit-btn"
            class="primary-btn"${disabledAttr}
          >
            ${isDisabledStatic ? '静态排版预览（暂不提交）' : stage === 'demo_2_interactive' ? '提交至本地内存沙箱预览' : '验证留言提交（明确去向预览）'}
          </button>
        </form>
        <div id="form-feedback" class="form-feedback" role="status" aria-live="polite"></div>
        <ul id="sandbox-submissions" class="sandbox-list" aria-label="本地沙箱暂存留言记录"></ul>
        <p class="privacy-note">${escapeHtml(privacyNote)}</p>
      </section>`;

  return `<!DOCTYPE html>
<html lang="zh-CN" data-demo-stage="${stage}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(siteName)} — ${escapeHtml(honesty.badge)}</title>
    <link rel="stylesheet" href="./styles.css" />
  </head>
  <body>
    <aside class="honesty-banner" data-testid="demo-honesty-banner" data-stage="${stage}" role="note">
      <strong class="honesty-badge">${escapeHtml(honesty.badge)}</strong>
      <span class="honesty-text">${escapeHtml(honesty.honestyLabel)}</span>
    </aside>

    <header id="hero-top" class="site-header">
      <div class="nav-bar">
        <a href="#hero-top" class="brand-link">
          <img
            src="${brandIconUri}"
            alt="${escapeHtml(`${siteName} 品牌标识`)}"
            class="brand-logo"
            width="44"
            height="44"
          />
          <span class="brand-name">${escapeHtml(siteName)}</span>
        </a>
        <button
          type="button"
          id="mobile-menu-toggle"
          class="menu-toggle"
          aria-expanded="false"
          aria-controls="primary-nav-list"
          aria-label="展开或收起导航菜单"
        >
          菜单
        </button>
        <nav aria-label="网站主导航">
          <ul id="primary-nav-list" class="nav-list">
            ${navItemsHtml}
            <li><a href="#contact-section" class="nav-link">联系咨询</a></li>
          </ul>
        </nav>
      </div>

      <div class="hero-block">
        <p class="hero-eyebrow">${escapeHtml(template.name)} · ${escapeHtml(spec.chapters.ch0_overview.siteTypeLabel ?? spec.chapters.ch0_overview.siteType)}</p>
        <h1 class="hero-title">${escapeHtml(siteName)}</h1>
        <p class="hero-subtitle">${escapeHtml(positioning)}</p>
        <div class="hero-actions">
          <a href="#contact-section" class="primary-btn">${escapeHtml(template.previewLayout.heroCta)}</a>
        </div>
      </div>
    </header>

    <main class="site-main">
      ${pageSectionsHtml}
      ${formHtml}
    </main>

    <footer class="site-footer">
      <p class="footer-copy">${escapeHtml(template.previewLayout.footerText)} · ${escapeHtml(siteName)}</p>
      <p class="template-attribution" data-testid="template-attribution">
        基于合规开源模板构建：${escapeHtml(template.copyrightNotice)} · 原作者：${escapeHtml(template.author)}（许可证：${escapeHtml(template.license)}）
      </p>
    </footer>

    <script src="./app.js" defer></script>
  </body>
</html>
`;
}

function renderStylesCss(template: NoviceTemplate): string {
  const pal = template.previewPalette;
  const isDark = pal.mode === 'dark';
  const borderCol = isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.12)';
  const bannerBg = isDark ? '#1e293b' : '#fffbeb';
  const bannerText = isDark ? '#f8fafc' : '#78350f';

  return `:root {
  --bg: ${pal.background};
  --surface: ${pal.surface};
  --primary: ${pal.primary};
  --accent: ${pal.accent};
  --text: ${pal.text};
  --muted: ${pal.mutedText};
  --border: ${borderCol};
  --banner-bg: ${bannerBg};
  --banner-text: ${bannerText};
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

html,
body {
  margin: 0;
  padding: 0;
  background-color: var(--bg);
  color: var(--text);
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  line-height: 1.65;
}

.honesty-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  padding: 0.65rem 1.25rem;
  background-color: var(--banner-bg);
  color: var(--banner-text);
  border-bottom: 1px solid var(--border);
  font-size: 0.9rem;
}

.site-header,
.site-main,
.site-footer {
  max-width: 1080px;
  margin: 0 auto;
  padding: 1.5rem 1.25rem;
}

.nav-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding-bottom: 1.5rem;
  border-bottom: 1px solid var(--border);
}

.brand-link {
  display: inline-flex;
  align-items: center;
  gap: 0.75rem;
  color: var(--text);
  text-decoration: none;
  font-weight: 700;
  font-size: 1.15rem;
}

.brand-logo {
  border-radius: 10px;
  flex-shrink: 0;
}

.menu-toggle {
  display: none;
  padding: 0.45rem 0.85rem;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  color: var(--text);
  cursor: pointer;
}

.nav-list {
  display: flex;
  flex-wrap: wrap;
  list-style: none;
  margin: 0;
  padding: 0;
  gap: 1.1rem;
}

.nav-link {
  color: var(--text);
  text-decoration: none;
  font-weight: 500;
}

.nav-link:hover,
.nav-link:focus-visible {
  color: var(--accent);
  text-decoration: underline;
}

.hero-block {
  padding: 3.25rem 0 2.25rem;
}

.hero-eyebrow {
  color: var(--accent);
  font-weight: 600;
  margin: 0 0 0.5rem;
}

.hero-title {
  font-size: clamp(2rem, 4vw, 3rem);
  line-height: 1.2;
  margin: 0 0 1rem;
}

.hero-subtitle {
  font-size: 1.15rem;
  color: var(--muted);
  max-width: 680px;
  margin: 0 0 1.75rem;
}

.primary-btn {
  display: inline-block;
  padding: 0.75rem 1.4rem;
  border-radius: 10px;
  border: none;
  background-color: var(--accent);
  color: #ffffff;
  font-size: 1rem;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
}

.primary-btn[disabled] {
  opacity: 0.55;
  cursor: not-allowed;
}

.content-section {
  padding: 2.25rem 0;
  border-top: 1px solid var(--border);
}

.section-title {
  font-size: 1.6rem;
  margin: 0 0 0.5rem;
}

.section-summary {
  color: var(--muted);
  margin: 0 0 1.5rem;
}

.card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 1.25rem;
}

.feature-card {
  background-color: var(--surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  overflow: hidden;
}

.card-illustration {
  display: block;
  width: 100%;
  height: auto;
}

.card-body {
  padding: 1.1rem 1.25rem;
}

.card-title {
  margin: 0 0 0.45rem;
  font-size: 1.1rem;
}

.card-text {
  margin: 0;
  color: var(--muted);
  font-size: 0.95rem;
}

.contact-form {
  display: grid;
  gap: 1rem;
  max-width: 560px;
  background-color: var(--surface);
  padding: 1.5rem;
  border-radius: 14px;
  border: 1px solid var(--border);
}

.form-field {
  display: grid;
  gap: 0.4rem;
}

.form-field label {
  font-weight: 600;
  font-size: 0.95rem;
}

.form-field input,
.form-field textarea {
  width: 100%;
  padding: 0.65rem 0.8rem;
  border-radius: 8px;
  border: 1px solid var(--border);
  background-color: var(--bg);
  color: var(--text);
  font: inherit;
}

.form-feedback {
  margin-top: 1rem;
  font-weight: 600;
}

.sandbox-list {
  margin: 0.75rem 0 0;
  padding-left: 1.2rem;
  color: var(--muted);
}

.privacy-note {
  margin-top: 1rem;
  font-size: 0.85rem;
  color: var(--muted);
}

.site-footer {
  border-top: 1px solid var(--border);
  color: var(--muted);
  font-size: 0.88rem;
}

@media (max-width: 768px) {
  .menu-toggle {
    display: inline-block;
  }

  .nav-bar {
    flex-wrap: wrap;
  }

  .nav-list {
    display: none;
    width: 100%;
    flex-direction: column;
    padding-top: 0.75rem;
  }

  .nav-list.is-open {
    display: flex;
  }

  .hero-block {
    padding: 2rem 0 1.5rem;
  }
}
`;
}

const managedScripts = { build: 'node scripts/build-site.mjs', test: 'node scripts/test-site.mjs' };

function renderPackageJson(siteName: string, existing: string | null): string {
  const custom = existing === null ? {} : JSON.parse(existing);
  if (!custom || typeof custom !== 'object' || Array.isArray(custom) ||
      ('scripts' in custom && (!custom.scripts || typeof custom.scripts !== 'object' || Array.isArray(custom.scripts)))) {
    throw new Error('package.json 或 scripts 格式无效，已保留原文件。');
  }
  const pkg = {
    name: 'novice-showcase-site',
    version: '0.1.0',
    private: true,
    type: 'module',
    description: `${siteName} — AI Solo Studio 新手建站展示站项目`,
    ...custom,
    scripts: { ...custom.scripts, ...managedScripts },
  };
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

export async function managedPackageDigest(root: string) {
  const realRoot = await fsp.realpath(root);
  const raw = await readSafeFileInsideRoot(realRoot, 'package.json');
  if (!raw) return null;
  const scripts = JSON.parse(raw)?.scripts;
  if (scripts?.build !== managedScripts.build || scripts.test !== managedScripts.test ||
      ['prebuild', 'postbuild', 'pretest', 'posttest'].some(hook => Object.hasOwn(scripts, hook))) return null;
  // 与 checks/scripts 的 DIGEST_KEYS 顺序一致，只签发固定命令，不二次读取可变文件。
  return sha256Hex(JSON.stringify(managedScripts));
}

export async function verifyAuthenticScaffoldScripts(
  projectRoot: string,
  stage: DemoStage,
  templateId: string | null,
  contactEnabled: boolean,
): Promise<boolean> {
  const template = findNoviceTemplate(templateId);
  if (!template) return false;
  let realRoot: string;
  try {
    realRoot = await fsp.realpath(projectRoot);
  } catch {
    return false;
  }
  const diskBuild = await readSafeFileInsideRoot(realRoot, 'scripts/build-site.mjs').catch(
    () => null,
  );
  const diskTest = await readSafeFileInsideRoot(realRoot, 'scripts/test-site.mjs').catch(
    () => null,
  );
  if (diskBuild === null || diskTest === null || !(await managedPackageDigest(realRoot).catch(() => null))) return false;
  const expectedBuildSha = sha256Hex(renderBuildSiteScript());
  const expectedTestSha = sha256Hex(renderTestSiteScript(stage, template, contactEnabled));
  return (
    sha256Hex(diskBuild) === expectedBuildSha &&
    sha256Hex(diskTest) === expectedTestSha
  );
}

function renderBuildSiteScript(): string {
  return `import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const requiredFiles = ['index.html', 'styles.css', 'app.js', 'LICENSE'];

for (const rel of requiredFiles) {
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) {
    console.error('缺少必需的站点文件：' + rel);
    process.exit(1);
  }
  const content = fs.readFileSync(full, 'utf8');
  if (!content.trim()) {
    console.error('站点文件内容为空：' + rel);
    process.exit(1);
  }
}

const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
const js = fs.readFileSync(path.join(root, 'app.js'), 'utf8');

if (/<(?:script|link|img)\\b[^>]*(?:src|href)\\s*=\\s*["']https?:\\/\\//i.test(html)) {
  console.error('检测到未授权的外网 CDN 资源引用（index.html），构建已阻断。');
  process.exit(1);
}

if (/@import\\s+(?:url\\()?\\s*["']?https?:\\/\\//i.test(css) || /url\\(\\s*["']?https?:\\/\\//i.test(css)) {
  console.error('检测到未授权的外网样式或远程背景引用（styles.css），构建已阻断。');
  process.exit(1);
}

if (/\\bfetch\\s*\\(\\s*["'\`]https?:\\/\\//i.test(js) || /new\\s+WebSocket\\s*\\(/i.test(js)) {
  console.error('检测到未授权的外部网络请求脚本（app.js），构建已阻断。');
  process.exit(1);
}

console.log('静态展示站构建核验通过：共检查 ' + requiredFiles.length + ' 个核心产物。');
`;
}

function renderTestSiteScript(stage: DemoStage, template: NoviceTemplate, contactEnabled: boolean): string {
  const honesty = getDemoStageHonesty(stage);
  return `import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const licenseText = fs.readFileSync(path.join(root, 'LICENSE'), 'utf8');

function assertCondition(ok, message) {
  if (!ok) {
    console.error('站点自检未通过：' + message);
    process.exit(1);
  }
}

const { elements, byId, form, checkForm } = (${scanSiteHtml.toString()})(html);
const rootTag = elements.find(e => e.tag === 'html');
assertCondition(rootTag?.attrs.get('lang'), '缺少 <html lang> 语言声明');
assertCondition(rootTag.attrs.get('data-demo-stage') === ${JSON.stringify(stage)}, '页面 Demo 阶段标识不匹配');
assertCondition(html.includes(${JSON.stringify(honesty.badge)}), '页面缺少当前阶段硬编码诚实徽章');
assertCondition(licenseText.includes(${JSON.stringify(template.author)}), 'LICENSE 缺少原作者署名');
assertCondition(html.includes(${JSON.stringify(template.author)}), '页脚缺少开源模板原作者版权署名');

const ids = new Set(elements.map(e => e.attrs.get('id')));
for (const { tag, attrs } of elements) {
  if (tag === 'img') assertCondition(attrs.has('alt'), '存在缺少 alt 文字说明的图片');
  const href = attrs.get('href');
  if (href?.startsWith('#') && href.length > 1) {
    assertCondition(ids.has(href.slice(1)), '页面存在指向不存在区块的死链接：' + href);
  }
}
const isV3Layout = rootTag.attrs.has('data-v3-layout');
checkForm(isV3Layout ? ${contactEnabled} : ${stage !== 'demo_3_candidate' || contactEnabled});
if (form) {
  const usable = e => e && e.start >= form.openEnd && e.end <= form.close &&
    (!e.attrs.has('form') || e.attrs.get('form') === 'studio-contact-form') &&
    (${stage === 'demo_1_visual'} || !e.disabled);
  for (const [tag, id] of [['input', 'visitor-name'], ['input', 'visitor-contact'], ['textarea', 'visitor-message']]) {
    const el = byId(id, tag);
    assertCondition(usable(el) && el.attrs.has('required'), '缺少可用的必填留言控件：' + id);
  }
  assertCondition(elements.some(el => {
    const type = el.attrs.get('type')?.toLowerCase();
    return usable(el) && ((el.tag === 'button' && (!type || type === 'submit')) ||
      (el.tag === 'input' && type === 'submit'));
  }), '缺少可用的留言提交按钮');
  assertCondition(byId('form-feedback'), '缺少留言反馈节点');
}
if (isV3Layout && fs.existsSync(path.join(root, 'details'))) {
  for (const dEntry of fs.readdirSync(path.join(root, 'details'))) {
    if (!dEntry.endsWith('.html')) continue;
    const dHtml = fs.readFileSync(path.join(root, 'details', dEntry), 'utf8');
    const dScan = (${scanSiteHtml.toString()})(dHtml);
    const dRoot = dScan.elements.find(e => e.tag === 'html');
    assertCondition(dRoot?.attrs.get('lang'), '详情页缺少 <html lang>：' + dEntry);
    for (const { tag, attrs } of dScan.elements) {
      if (tag === 'img') {
        assertCondition(attrs.has('alt') && String(attrs.get('alt') || '').trim().length > 0, '详情页存在无说明图片：' + dEntry);
        const src = attrs.get('src') || '';
        if (src.startsWith('../assets/')) {
          assertCondition(fs.existsSync(path.join(root, src.slice(3))), '详情页引用了不存在的静态图片：' + src);
        }
      }
    }
  }
}

console.log('展示站自动化结构与合规自检全部通过（阶段：' + ${JSON.stringify(stage)} + '）。');
`;
}

function mergeGitignoreContent(existing: Buffer | null): Buffer {
  const bytes = existing ?? Buffer.alloc(0);
  const lines = new Set(bytes.toString('latin1').split(/\r?\n/));
  const missing = ['.studio/', 'node_modules/', 'dist/'].filter(rule =>
    !lines.has(rule) && !lines.has(rule.slice(0, -1)));
  if (!missing.length) return bytes;
  const newline = bytes.length && bytes.at(-1) !== 10 ? '\n' : '';
  return Buffer.concat([bytes, Buffer.from(newline + missing.join('\n') + '\n')]);
}

function isAllowedPreScaffoldDirtyPath(relPath: string): boolean {
  const norm = relPath.split(path.sep).join('/');
  // 仅允许尚未入库的冻结规格文档随首次/修订脚手架一起提交；严禁放行任何脚手架同名脏文件，防覆写用户未保存改动
  return /^docs\/requirements\/spec\.v\d+\.\d+\.(?:json|md)$/.test(norm);
}

function syncConflict(slot: string): never {
  throw new Error(`规格同步冲突：${slot} 同时被修改或无法唯一定位。请先核对并合并定制内容，原文件已保留。`);
}

// 从三份页面抽取同名槽位。用户新插入的普通段落不参与定位，也不会被重写。
function pageSlots(html: string, replaceContact: boolean) {
  const { elements, banner, contact, form, checkForm } = scanSiteHtml(html);
  if (!banner || !contact) syncConflict('阶段横幅或联系区');
  const slots = new Map<string, HtmlEdit[]>();
  function add(key: string, start: number, end: number) {
    if (start < 0 || end < start) syncConflict(key);
    const list = slots.get(key) ?? [];
    list.push([start, end, html.slice(start, end)]);
    slots.set(key, list);
  }
  add('阶段横幅', banner.start, banner.end);
  if (replaceContact) add('联系区', contact.start, contact.end);
  const classes = new Set(['brand-name', 'hero-eyebrow', 'hero-title', 'hero-subtitle', 'primary-btn',
    'nav-link', 'section-title', 'section-summary', 'card-title', 'card-text', 'footer-copy', 'template-attribution',
    'brand-logo', 'card-illustration', 'feature-card', 'content-section']);
  for (const el of elements) {
    if (el.start >= contact.start && el.start < contact.end) {
      if (!replaceContact && (el.attrs.get('data-testid') === 'form-stage-notice' ||
          el.attrs.get('class')?.split(/\s+/).includes('privacy-note'))) {
        add(el.attrs.get('data-testid') ?? 'privacy-note', el.openEnd, el.close);
      }
      continue;
    }
    const key = el.tag === 'title' || el.tag === 'html' ? el.tag :
      el.attrs.get('class')?.split(/\s+/).find(c => classes.has(c));
    if (!key) continue;
    if (key === 'title') {
      const split = html.lastIndexOf(' — 【', el.close);
      if (split < el.openEnd) syncConflict('页面标题');
      add('标题站名', el.openEnd, split);
      add('标题阶段', split, el.close);
      continue;
    }
    if (!['html', 'img', 'section', 'article'].includes(el.tag)) add(key, el.openEnd, el.close);
    for (const name of ['data-demo-stage', 'href', 'src', 'alt', 'data-section-card', 'aria-labelledby', 'id']) {
      const span = el.spans.get(name);
      if (span) add(key + ':' + name, ...span);
    }
  }
  return { slots, form, checkForm };
}

function mergeSlots(source: string, current: Map<string, HtmlEdit[]>, old: Map<string, HtmlEdit[]>, fresh: Map<string, HtmlEdit[]>) {
  const edits: HtmlEdit[] = [];
  for (const key of new Set([...old.keys(), ...fresh.keys()])) {
    const before = old.get(key) ?? [];
    const after = fresh.get(key) ?? [];
    const local = current.get(key) ?? [];
    if (before.length !== after.length) syncConflict(key);
    after.forEach(([, , desired], i) => {
      const base = before[i]![2];
      if (base === desired) return;
      if (local.length !== before.length) syncConflict(key);
      const [start, end, actual] = local[i]!;
      if (actual === desired) return;
      if (actual !== base) syncConflict(key);
      edits.push([start, end, desired]);
    });
  }
  return editHtml(source, edits);
}

function upgradeExistingHtmlStage(current: string, previous: string, fresh: string, replaceContact: boolean) {
  const old = pageSlots(previous, replaceContact);
  const local = pageSlots(current, replaceContact);
  const next = pageSlots(fresh, replaceContact);
  local.checkForm(!!old.form);
  const result = mergeSlots(current, local.slots, old.slots, next.slots);
  scanSiteHtml(result).checkForm(!!next.form);
  return result;
}

function paletteSlots(css: string) {
  const slots = new Map<string, HtmlEdit[]>();
  for (const root of css.matchAll(/:root\s*\{([^{}]*)\}/g)) {
    for (const m of root[1]!.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      const end = root.index + root[0].indexOf('{') + m.index + m[0].length;
      const start = end - m[2]!.length;
      const values = slots.get(m[1]!) ?? [];
      values.push([start, end, css.slice(start, end)]);
      slots.set(m[1]!, values);
    }
  }
  return slots;
}

export interface ScaffoldSiteOptions {
  projectRoot: string;
  stage: DemoStage;
  preferredSpecVersion?: string | null;
  expectedSpecDigest?: ExpectedFrozenSpecDigest;
  /** 若当前项目已完成首次初始化且冻结规格版本未变，则保留已保存的页面/样式定制，仅升级阶段受控区块 */
  preserveCustomizations?: boolean;
  previousSpec?: { version: string; stage: DemoStage; digest?: string | null };
  /** 当前项目是否已由 Studio Demo 初始化管理（非首次初始化） */
  allowExistingManagedFiles?: boolean;
  /** 首次初始化且主项目存在同名已提交文件时，是否已获用户明确确认允许覆盖（绝不绕过未保存脏文件阻断） */
  confirmOverwriteExisting?: boolean;
  confirmedConflictSignature?: string;
  /** V3 A2/A3 结构化经营内容记录（enabled === true 时启用双版式、类型化动作、比例定位热点与独立详情页渲染） */
  siteContent?: SiteContentRecord | null;
  /** 上一次纯自动生成的首页 HTML 基线（不含用户手改混入值，用于 APP-34 / B02 三方冲突比对） */
  previousRenderedIndexHtml?: string | null;
  /** 上一次由系统生成的受管文件 SHA-256 所有权清单（用于 B06 保护用户自建或手改的 styles.css / details / assets/published） */
  previousGeneratedFileDigests?: Readonly<Record<string, string>> | null;
}

export interface ScaffoldSiteResult {
  stage: DemoStage;
  specVersion: string;
  siteName: string;
  template: NoviceTemplate;
  contactFormEnabled: boolean;
  contactFormDelivery: string;
  scaffoldScriptsDigest: ScaffoldScriptsDigest;
  beforeCommitSha: string;
  afterCommitSha: string;
  committed: boolean;
  changedFiles: string[];
  writtenFiles: string[];
  appliedContentVersion?: number | null;
  renderedIndexHtml?: string;
  generatedFileDigests?: Record<string, string>;
  detectedManualConflicts?: ManualEditConflict[];
}

/**
 * 基于已冻结的 `docs/requirements/spec.v1.0.json` 与 `template-catalog.ts` 合规模板，
 * 在独立临时 Git worktree 中确定性生成纯本地可运行、零外网 CDN 依赖的三级 Demo 展示站候选提交，
 * 验证通过后再经受控快进应用到主项目；任何校验失败或写入异常均保持主工作区零污染。
 */
export async function scaffoldNoviceSite(
  opts: ScaffoldSiteOptions,
): Promise<ScaffoldSiteResult> {
  const loaded = await loadVerifiedFrozenSpec(
    opts.projectRoot,
    opts.preferredSpecVersion,
    opts.expectedSpecDigest,
  );
  const realRoot = await fsp.realpath(opts.projectRoot);
  if (containsDotGit(realRoot)) {
    throw new Error('非法的项目根目录（包含 .git）。');
  }

  return withProjectWriteLock(realRoot, async () => {
    const drivers = await G.detectExternalDrivers(realRoot);
    if (!drivers.supported) {
      throw new Error(`${G.EXTERNAL_DRIVER_MESSAGE}（${drivers.drivers.join('；')}）`);
    }

    // 严格检查工作区未保存改动：除尚未入库的冻结规格文档外，禁止覆盖任何未保存文件（含同名脚手架文件）
    const dirty = await G.dirtyFiles(realRoot);
    const unexpectedDirty = dirty.filter((p) => !isAllowedPreScaffoldDirtyPath(p));
    if (unexpectedDirty.length > 0) {
      throw new DemoScaffoldDirtyWorkspaceError(unexpectedDirty);
    }

    // 首次初始化时若主项目已存在同名文件（含 details/* 与 assets/published/*，即使已提交），默认拒绝静默覆盖，保护用户原有项目
    const managedAlready = Boolean(opts.allowExistingManagedFiles || opts.preserveCustomizations);
    const beforeSha = await G.headSha(realRoot);
    if (!managedAlready) {
      const candidateCheckPaths = new Set<string>(CONFLICT_SENSITIVE_SCAFFOLD_PATHS);
      for (const subDir of ['details', path.join('assets', 'published')]) {
        const absSub = path.join(realRoot, subDir);
        const stSub = await fsp.lstat(absSub).catch(() => null);
        if (stSub && stSub.isDirectory() && !stSub.isSymbolicLink()) {
          const names = await fsp.readdir(absSub).catch(() => [] as string[]);
          for (const name of names.sort()) {
            const rel = `${subDir.replace(/\\/g, '/')}/${name}`;
            candidateCheckPaths.add(rel);
          }
        }
      }
      const conflicts: [string, string][] = [];
      for (const rel of [...candidateCheckPaths].sort()) {
        const bytes = await readSafeBytes(realRoot, rel);
        if (bytes !== null) conflicts.push([rel, sha256Hex(bytes)]);
      }
      const signature = sha256Hex(JSON.stringify([realRoot, beforeSha, opts.stage, conflicts]));
      if (conflicts.length && (!opts.confirmOverwriteExisting || signature !== opts.confirmedConflictSignature)) {
        throw new DemoScaffoldFileConflictError(conflicts.map(([rel]) => rel), signature);
      }
    }

    const specDirtyPaths = dirty.filter((p) => isAllowedPreScaffoldDirtyPath(p));
    const identicalDirtyFiles: G.IdenticalDirtyFile[] = [];
    for (const rel of specDirtyPaths) {
      const content = await readSafeFileInsideRoot(realRoot, rel);
      if (content === null) {
        throw new DemoSpecNotFrozenError(`无法读取待提交的冻结规格文件：${rel}`);
      }
      identicalDirtyFiles.push({ relPath: rel, content });
    }

    const existingGitignore = await readSafeBytes(realRoot, '.gitignore');
    const existingApp = opts.preserveCustomizations ? await readSafeFileInsideRoot(realRoot, 'app.js') : null;
    const existingPackage = opts.preserveCustomizations ? await readSafeFileInsideRoot(realRoot, 'package.json') : null;
    const contact = loaded.spec.chapters.ch4_coreUserJourney;
    const existingHtml = opts.preserveCustomizations
      ? await readSafeFileInsideRoot(realRoot, 'index.html')
      : null;
    const existingCss = opts.preserveCustomizations
      ? await readSafeFileInsideRoot(realRoot, 'styles.css')
      : null;

    const siteName = loaded.spec.chapters.ch0_overview.siteName.trim();
    const useV3Content = Boolean(opts.siteContent && opts.siteContent.enabled);
    const privacyNote =
      loaded.spec.chapters.ch9_privacyAndCompliance?.privacyAndDataNote?.trim() ||
      '本站仅在访客主动提交咨询时处理所填联系信息，不采集无关隐私数据。';

    const v3Rendered = useV3Content
      ? renderV3SiteArtifacts({
          record: opts.siteContent!,
          fallbackSiteName: siteName,
          fallbackPositioning: loaded.spec.chapters.ch2_positioningAndSuccess.oneLinePositioning.trim(),
          privacyNote,
          template: loaded.template,
          stage: opts.stage,
          specContactFormEnabled: contact.contactFormEnabled,
          specContactFormDelivery: contact.contactFormDelivery.trim(),
          baseStylesCss: renderStylesCss(loaded.template),
          previousRenderedIndexHtml: opts.previousRenderedIndexHtml ?? null,
          currentDiskIndexHtml: existingHtml,
        })
      : null;

    let nextHtml: string;
    let nextCss: string;
    let nextAppJs: string;

    if (v3Rendered) {
      nextHtml = v3Rendered.indexHtml;
      nextCss = v3Rendered.stylesCss;
      const cleanedExistingApp = (existingApp ?? '').replace(
        /\n?\/\* __AISS_V3_INTERACTIVE_START__ \*\/[\s\S]*?\/\* __AISS_V3_INTERACTIVE_END__ \*\/\n?/g,
        '',
      );
      const baseAppJs = mergeSiteApp(cleanedExistingApp, {
        stage: opts.stage,
        contactEnabled: contact.contactFormEnabled,
        delivery: opts.stage === 'demo_3_candidate' ? contact.contactFormDelivery.trim() : '仅本地演示',
      });
      nextAppJs = `${baseAppJs}\n${v3Rendered.v3InteractiveScript}`;
    } else {
      const freshHtml = renderIndexHtml(loaded.spec, loaded.template, opts.stage);
      // 仅对可逐字节还原的旧默认页面重新渲染。其余页面继续保留手工定制。
      const previous = opts.previousSpec;
      const old = previous && await loadVerifiedFrozenSpec(realRoot, previous.version, {
        expectedSpecJsonSha256: previous.digest,
      });
      const defaultHtml = previous && old && renderIndexHtml(old.spec, old.template, previous.stage);
      nextHtml = existingHtml === null || existingHtml === defaultHtml ? freshHtml
        : upgradeExistingHtmlStage(existingHtml, defaultHtml ?? freshHtml, freshHtml,
            previous?.stage !== opts.stage ||
            old?.spec.chapters.ch4_coreUserJourney.contactFormEnabled !== contact.contactFormEnabled);
      const freshCss = renderStylesCss(loaded.template);
      const defaultCss = old && renderStylesCss(old.template);
      nextCss = existingCss === null || existingCss === defaultCss ? freshCss
        : defaultCss && defaultCss !== freshCss
          ? mergeSlots(existingCss, paletteSlots(existingCss), paletteSlots(defaultCss), paletteSlots(freshCss))
          : existingCss;
      nextAppJs = mergeSiteApp(existingApp ?? '', {
        stage: opts.stage, contactEnabled: contact.contactFormEnabled,
        delivery: opts.stage === 'demo_3_candidate' ? contact.contactFormDelivery.trim() : '仅本地演示',
      });
    }

    const buildScript = renderBuildSiteScript();
    const testScript = renderTestSiteScript(opts.stage, loaded.template, contact.contactFormEnabled);
    const prevDigests = opts.previousGeneratedFileDigests ?? null;
    const nextGeneratedFileDigests: Record<string, string> = {};
    const allDetectedConflicts: ManualEditConflict[] = v3Rendered ? [...v3Rendered.detectedConflicts] : [];
    const priorConflictByKey = new Map(
      (opts.siteContent?.manualConflicts ?? []).map((c) => [c.slotKey, c]),
    );

    const resolveProtectedFileToWrite = async (
      relPath: string,
      pureBytes: Buffer,
      label: string,
    ): Promise<Buffer> => {
      const pureSha = sha256Hex(pureBytes);
      // B06：仅在明确非保留模式的首次受控写入时才直接采用新生成字节；只要 preserveCustomizations=true，即使历史 generatedFileDigests 缺失也必须先读取磁盘并默认保护既有文件！
      if (!opts.preserveCustomizations) {
        nextGeneratedFileDigests[relPath] = pureSha;
        return pureBytes;
      }
      const diskBytes = await readSafeBytes(realRoot, relPath);
      if (diskBytes === null) {
        nextGeneratedFileDigests[relPath] = pureSha;
        return pureBytes;
      }
      const diskSha = sha256Hex(diskBytes);
      const prevSha = prevDigests?.[relPath] ?? null;
      if ((prevSha !== null && diskSha === prevSha) || diskSha === pureSha) {
        nextGeneratedFileDigests[relPath] = pureSha;
        return pureBytes;
      }
      const conflictKey = `file:${relPath}`;
      const prior = priorConflictByKey.get(conflictKey);
      const manualTag = `sha256:${diskSha}`;
      const suggestedTag = `sha256:${pureSha}`;
      const baseTag = prevSha
        ? `sha256:${prevSha}`
        : prevDigests
          ? 'user_created_file'
          : 'missing_ownership_digest';
      const decision =
        prior && prior.manualValue === manualTag && prior.suggestedValue === suggestedTag
          ? prior.resolution
          : 'pending';
      if (decision === 'accept_suggested') {
        nextGeneratedFileDigests[relPath] = pureSha;
        allDetectedConflicts.push({
          slotKey: conflictKey,
          label,
          baseValue: baseTag,
          manualValue: manualTag,
          suggestedValue: suggestedTag,
          resolution: 'accept_suggested',
        });
        return pureBytes;
      }
      // 保护用户自建或手工修改的文件：保留磁盘原字节，且维持原生成基线摘要（若原本为用户自建则不登记为系统所有）
      if (prevSha !== null) {
        nextGeneratedFileDigests[relPath] = prevSha;
      }
      allDetectedConflicts.push({
        slotKey: conflictKey,
        label,
        baseValue: baseTag,
        manualValue: manualTag,
        suggestedValue: suggestedTag,
        resolution: decision,
      });
      return diskBytes;
    };

    const effectiveCssBuf = v3Rendered
      ? await resolveProtectedFileToWrite('styles.css', Buffer.from(nextCss, 'utf8'), '样式文件手改保护 styles.css')
      : Buffer.from(nextCss, 'utf8');

    const filesToWrite: [string, string | Buffer][] = [
      ['.gitignore', mergeGitignoreContent(existingGitignore)],
      ['LICENSE', renderLicenseFile(loaded.template)],
      ['package.json', renderPackageJson(siteName, existingPackage)],
      ['index.html', nextHtml],
      ['styles.css', effectiveCssBuf],
      ['app.js', nextAppJs],
      ['scripts/build-site.mjs', buildScript],
      ['scripts/test-site.mjs', testScript],
    ];
    if (v3Rendered) {
      for (const [detailRel, detailHtml] of Object.entries(v3Rendered.detailPages)) {
        const safeBuf = await resolveProtectedFileToWrite(
          detailRel,
          Buffer.from(detailHtml, 'utf8'),
          `详情页手改保护 ${detailRel}`,
        );
        filesToWrite.push([detailRel, safeBuf]);
      }
    }

    const previouslyTracked = await G.listTrackedPathsAtCommit(realRoot, beforeSha).catch(() => [] as string[]);
    const branch = await G.currentBranch(realRoot);
    const trialPath = G.trialWorktreePath(realRoot, 'novice-scaffold');
    let commitRes: G.CommitPathsResult;
    const materializedAssetRels: string[] = [];
    const removedStaleV3Rels: string[] = [];
    try {
      await G.createTrialWorktree(realRoot, trialPath, beforeSha);
      const realTrial = await fsp.realpath(trialPath);

      for (const item of identicalDirtyFiles) {
        const targetAbs = path.join(realTrial, item.relPath);
        await writeWorktreeTextFile(targetAbs, item.content, { allowedRoots: [realTrial] });
      }
      for (const [rel, content] of filesToWrite) {
        const targetAbs = path.join(realTrial, rel);
        await writeWorktreeBinaryFile(targetAbs, typeof content === 'string' ? Buffer.from(content) : content, { allowedRoots: [realTrial] });
      }

      if (v3Rendered) {
        for (const asset of v3Rendered.publicAssetsToMaterialize) {
          const origBuf = await readStoredOriginalAssetBuffer(realRoot, asset.id, asset.ext);
          if (!origBuf) {
            throw new Error(`找不到已登记公开照片的原件文件（${asset.originalFilename} / ${asset.id}），请重新核对素材库。`);
          }
          const pubRel = `assets/published/${asset.id}${asset.ext}`;
          const derivedBuf = buildSanitizedPublicImageBuffer(origBuf, asset.format);
          const safeAssetBuf = await resolveProtectedFileToWrite(
            pubRel,
            derivedBuf,
            `公开素材手改保护 ${pubRel}`,
          );
          if (safeAssetBuf === derivedBuf) {
            const mat = await materializePublishedAssetFile({
              targetRoot: realTrial,
              assetId: asset.id,
              ext: asset.ext,
              format: asset.format,
              originalBuffer: origBuf,
            });
            materializedAssetRels.push(mat.publicRelPath);
          } else {
            await writeWorktreeBinaryFile(path.join(realTrial, pubRel), safeAssetBuf, {
              allowedRoots: [realTrial],
            });
            materializedAssetRels.push(pubRel);
          }
        }

        const activeV3OwnedSet = new Set<string>([
          ...Object.keys(v3Rendered.detailPages),
          ...materializedAssetRels,
        ]);
        for (const prevRel of previouslyTracked) {
          if (
            (prevRel.startsWith('details/') || prevRel.startsWith('assets/published/')) &&
            !activeV3OwnedSet.has(prevRel)
          ) {
            // B06：仅当存在系统历史生成指纹且磁盘文件与该生成指纹完全一致（证明确属系统生成且未经用户手改）时才自动清理
            const prevOwnerSha = prevDigests?.[prevRel] ?? null;
            const curBytes = await readSafeBytes(realRoot, prevRel);
            const curSha = curBytes ? sha256Hex(curBytes) : null;
            if (prevOwnerSha && curSha && curSha === prevOwnerSha) {
              await removeWorktreeFileIfPresent(path.join(realTrial, prevRel), {
                allowedRoots: [realTrial],
              });
              removedStaleV3Rels.push(prevRel);
            } else if (prevOwnerSha && curSha && curSha !== prevOwnerSha) {
              // 原本由系统生成但已被用户手工定制的旧详情页/素材：保留不删，保留基线摘要并提示冲突
              nextGeneratedFileDigests[prevRel] = prevOwnerSha;
              allDetectedConflicts.push({
                slotKey: `file:${prevRel}`,
                label: `过期受管文件已被手工修改，已保留不删：${prevRel}`,
                baseValue: `sha256:${prevOwnerSha}`,
                manualValue: `sha256:${curSha}`,
                suggestedValue: 'remove_unreferenced_managed_file',
                resolution: 'keep_manual',
              });
            }
          }
        }
      }

      const uniqueStagePaths = [
        ...new Set([
          ...MANAGED_SCAFFOLD_REL_PATHS,
          ...specDirtyPaths,
          ...(v3Rendered ? Object.keys(v3Rendered.detailPages) : []),
          ...materializedAssetRels,
          ...removedStaleV3Rels,
        ]),
      ];
      const effectiveTitleName =
        v3Rendered && opts.siteContent?.brief.siteTitle.trim()
          ? opts.siteContent.brief.siteTitle.trim()
          : siteName;
      const honesty = getDemoStageHonesty(opts.stage);
      commitRes = await G.commitPaths(
        realTrial,
        uniqueStagePaths,
        `studio(novice-demo): 生成 ${honesty.title}（${effectiveTitleName}）`,
      );
    } finally {
      // removeTrialWorktree 每次都会执行 worktree prune，包括移除失败时。
      const cleanup = () => G.removeTrialWorktree(realRoot, trialPath)
        .catch((err: unknown) => ({ ok: false, error: String(err) }));
      const first = await cleanup();
      if (!first.ok) {
        const retry = await cleanup();
        if (!retry.ok) throw new Error(`临时站点副本清理失败（${trialPath}）：${first.error}；重试：${retry.error}`);
      }
    }

    let finalAfterSha = beforeSha;
    if (commitRes.committed) {
      finalAfterSha = await G.applyCandidateCommit(realRoot, commitRes.afterSha, {
        expectedBranch: branch,
        expectedHead: beforeSha,
        identicalDirtyFiles,
      });
    }

    return {
      stage: opts.stage,
      specVersion: loaded.spec.specVersion,
      siteName,
      template: loaded.template,
      contactFormEnabled: loaded.spec.chapters.ch4_coreUserJourney.contactFormEnabled,
      contactFormDelivery: loaded.spec.chapters.ch4_coreUserJourney.contactFormDelivery.trim(),
      scaffoldScriptsDigest: {
        buildSha256: sha256Hex(buildScript),
        testSha256: sha256Hex(testScript),
      },
      beforeCommitSha: beforeSha,
      afterCommitSha: finalAfterSha,
      committed: commitRes.committed,
      changedFiles: commitRes.changedFiles,
      writtenFiles: [...filesToWrite.map(([rel]) => rel), ...materializedAssetRels],
      appliedContentVersion: v3Rendered ? opts.siteContent!.contentVersion : null,
      renderedIndexHtml: v3Rendered ? v3Rendered.pureGeneratedIndexHtml : nextHtml,
      ...(v3Rendered ? { generatedFileDigests: nextGeneratedFileDigests } : {}),
      ...(v3Rendered ? { detectedManualConflicts: allDetectedConflicts } : {}),
    };
  });
}
