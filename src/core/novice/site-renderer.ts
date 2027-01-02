import { getDemoStageHonesty, type DemoStage } from './demo-state.js';
import {
  computeApprovedPublicManifest,
  formatItemPriceDisplay,
  type ApprovedPublicManifest,
  type ContentItem,
  type ImageHotspot,
  type ManualEditConflict,
  type MediaAssetRecord,
  type SiteActionButton,
  type SiteContentRecord,
} from './content-schema.js';
import { escapeHtml } from './site-html.js';
import type { NoviceTemplate } from './template-catalog.js';

export class SiteActionTargetBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SiteActionTargetBlockedError';
  }
}

export interface RenderedV3SiteArtifacts {
  indexHtml: string;
  pureGeneratedIndexHtml: string;
  stylesCss: string;
  v3InteractiveScript: string;
  /** 相对路径（如 `details/repair-01.html`）-> HTML 文本 */
  detailPages: Record<string, string>;
  /** 需要落盘脱敏公开派生的图片素材清单 */
  publicAssetsToMaterialize: MediaAssetRecord[];
  manifest: ApprovedPublicManifest;
  detectedConflicts: ManualEditConflict[];
}

function slotWrap(slotKey: string, innerHtml: string): string {
  return `<!-- __AISS_SLOT_START__:${slotKey} -->${innerHtml}<!-- __AISS_SLOT_END__:${slotKey} -->`;
}

export function extractManagedSlotsFromHtml(html: string): Map<string, string> {
  const map = new Map<string, string>();
  const re = /<!-- __AISS_SLOT_START__:([A-Za-z0-9_:-]+) -->([\s\S]*?)<!-- __AISS_SLOT_END__:\1 -->/g;
  for (const m of html.matchAll(re)) {
    const key = m[1];
    const val = m[2];
    if (key !== undefined && val !== undefined) {
      map.set(key, val);
    }
  }
  return map;
}

export function extractUserCustomZoneFromHtml(html: string): string {
  const startTag = '<!-- __AISS_USER_CUSTOM_START__ -->';
  const endTag = '<!-- __AISS_USER_CUSTOM_END__ -->';
  const s = html.indexOf(startTag);
  const e = html.indexOf(endTag);
  if (s >= 0 && e > s) {
    return html.slice(s + startTag.length, e);
  }
  return '';
}

function replaceManagedSlotInHtml(html: string, slotKey: string, replacementInner: string): string {
  const startMarker = `<!-- __AISS_SLOT_START__:${slotKey} -->`;
  const endMarker = `<!-- __AISS_SLOT_END__:${slotKey} -->`;
  const s = html.indexOf(startMarker);
  const e = html.indexOf(endMarker);
  if (s < 0 || e < s) return html;
  return html.slice(0, s + startMarker.length) + replacementInner + html.slice(e);
}

function sectionDomId(sectionId: 'pricing' | 'content_list' | 'hotspot_showcase' | 'arrival_copy'): string {
  switch (sectionId) {
    case 'pricing':
      return 'section-pricing';
    case 'content_list':
      return 'section-content-list';
    case 'hotspot_showcase':
      return 'section-hotspot-showcase';
    case 'arrival_copy':
      return 'section-arrival-copy';
  }
}

/**
 * APP-29：严格核验所有配置按钮的落点目标。
 * - 改按钮文字绝不改变 target；
 * - 若目标详情页被删/隐藏/变为私有草稿，或未开启联系区却指向联系区，立即显式阻断报错，绝不静默跳往 `#contact-section`。
 */
export function validateAndRenderActionButton(
  btn: SiteActionButton,
  opts: {
    role: 'primary' | 'secondary';
    publicItemsById: ReadonlyMap<string, ContentItem>;
    availableSections: ReadonlySet<string>;
    contactSectionEnabled: boolean;
    relativePrefix: './' | '../';
  },
): string {
  const cls = opts.role === 'primary' ? 'primary-btn v3-cta-btn' : 'secondary-btn v3-cta-btn';
  const roleAttr = opts.role === 'primary' ? 'data-cta-role="primary"' : 'data-cta-role="secondary"';
  const safeLabel = escapeHtml(btn.label);
  const safeId = escapeHtml(btn.id);

  switch (btn.target.kind) {
    case 'section': {
      const domId = sectionDomId(btn.target.sectionId);
      if (!opts.availableSections.has(domId)) {
        throw new SiteActionTargetBlockedError(
          `按钮「${btn.label}」（${btn.id}）指向页面区块「${btn.target.sectionId}」，但当前无可公开的对应区块内容；请补充内容或修改按钮目标（系统已拒绝静默跳往联系区）。`,
        );
      }
      const href = opts.relativePrefix === '../' ? `../index.html#${domId}` : `#${domId}`;
      return `<a href="${href}" class="${cls}" ${roleAttr} data-action-id="${safeId}" data-action-kind="section" data-action-target="${domId}">${safeLabel}</a>`;
    }
    case 'detail_page': {
      const targetItem = opts.publicItemsById.get(btn.target.itemId);
      if (!targetItem) {
        throw new SiteActionTargetBlockedError(
          `按钮「${btn.label}」（${btn.id}）指向的详情条目（${btn.target.itemId}）不存在或处于私有草稿/隐藏状态；请重新绑定有效公开条目（系统已拒绝静默跳往联系区）。`,
        );
      }
      const href =
        opts.relativePrefix === '../'
          ? `./${escapeHtml(targetItem.id)}.html`
          : `./details/${escapeHtml(targetItem.id)}.html`;
      return `<a href="${href}" class="${cls}" ${roleAttr} data-action-id="${safeId}" data-action-kind="detail_page" data-action-target="${escapeHtml(targetItem.id)}">${safeLabel}</a>`;
    }
    case 'copy_text': {
      const payload = escapeHtml(btn.target.payload);
      const toast = escapeHtml(btn.target.toastLabel || '已复制到剪贴板');
      return `<button type="button" class="${cls}" ${roleAttr} data-action-id="${safeId}" data-action-kind="copy_text" data-copy-payload="${payload}" data-copy-toast="${toast}">${safeLabel}</button>`;
    }
    case 'map_search': {
      const query = escapeHtml(btn.target.query);
      return `<button type="button" class="${cls}" ${roleAttr} data-action-id="${safeId}" data-action-kind="map_search" data-map-query="${query}">${safeLabel}</button>`;
    }
    case 'contact': {
      if (!opts.contactSectionEnabled) {
        throw new SiteActionTargetBlockedError(
          `按钮「${btn.label}」（${btn.id}）指向联系区块，但当前站点未开启公开联系区；请开启联系说明或更换按钮目标。`,
        );
      }
      const href = opts.relativePrefix === '../' ? '../index.html#contact-section' : '#contact-section';
      return `<a href="${href}" class="${cls}" ${roleAttr} data-action-id="${safeId}" data-action-kind="contact" data-action-target="contact-section">${safeLabel}</a>`;
    }
  }
}

function renderBrandSvgDataUri(accentHex: string, primaryHex: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 44 44"><rect width="44" height="44" rx="10" fill="${primaryHex}"/><circle cx="22" cy="22" r="10" fill="${accentHex}"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/**
 * APP-30：渲染图片与比例定位标记（0..1 比例坐标）+ 键盘/读屏无障碍文字备用列表。
 * 铁律：当 `asset.hotspots.length === 0` 时，绝不生成任何空的 `.hotspot-layer`、空按钮或空备用列表控件！
 */
function renderHotspotFigureHtml(
  asset: MediaAssetRecord,
  opts: {
    instanceScope: string;
    relativePrefix: './' | '../';
    publicItemsById: ReadonlyMap<string, ContentItem>;
    detailItemIds: ReadonlySet<string>;
    enableLightbox: boolean;
    enableHotspots?: boolean;
  },
): string {
  const imgSrc = `${opts.relativePrefix}assets/published/${escapeHtml(asset.id)}${escapeHtml(asset.ext)}`;
  const hotspots = opts.enableHotspots === false ? [] : asset.hotspots;

  const imgTag = `<img
              src="${imgSrc}"
              alt="${escapeHtml(asset.altText)}"
              class="v3-asset-img"
              width="${asset.width}"
              height="${asset.height}"
              ${opts.enableLightbox ? `data-lightbox-src="${imgSrc}" data-lightbox-caption="${escapeHtml(asset.altText)}"` : ''}
            />`;

  if (hotspots.length === 0) {
    return `<figure class="v3-plain-figure" data-asset-id="${escapeHtml(asset.id)}">
            ${imgTag}
          </figure>`;
  }

  const renderLinkedAction = (h: ImageHotspot): string => {
    if (!h.linkedItemId) return '';
    const linked = opts.publicItemsById.get(h.linkedItemId);
    if (!linked) return '';
    const href = opts.detailItemIds.has(linked.id)
      ? opts.relativePrefix === '../'
        ? `./${escapeHtml(linked.id)}.html`
        : `./details/${escapeHtml(linked.id)}.html`
      : opts.relativePrefix === '../'
        ? `../index.html#item-${escapeHtml(linked.id)}`
        : `#item-${escapeHtml(linked.id)}`;
    return `<a href="${href}" class="hotspot-detail-link">查看「${escapeHtml(linked.title)}」</a>`;
  };

  const pinsHtml = hotspots
    .map((h, idx) => {
      const leftPct = (h.xRatio * 100).toFixed(2);
      const topPct = (h.yRatio * 100).toFixed(2);
      const noteDomId = `hotspot-note-${escapeHtml(opts.instanceScope)}-${escapeHtml(asset.id)}-${escapeHtml(h.id)}`;
      return `<button
                type="button"
                class="hotspot-pin"
                data-hotspot-id="${escapeHtml(h.id)}"
                data-hotspot-target="${noteDomId}"
                data-x-ratio="${h.xRatio}"
                data-y-ratio="${h.yRatio}"
                aria-label="定位标记 ${idx + 1}：${escapeHtml(h.label)}"
                style="left: ${leftPct}%; top: ${topPct}%;"
              >${idx + 1}</button>`;
    })
    .join('\n              ');

  const fallbackItemsHtml = hotspots
    .map((h, idx) => {
      const linkHtml = renderLinkedAction(h);
      const noteDomId = `hotspot-note-${escapeHtml(opts.instanceScope)}-${escapeHtml(asset.id)}-${escapeHtml(h.id)}`;
      return `<li id="${noteDomId}" class="hotspot-fallback-item" data-hotspot-fallback="${escapeHtml(h.id)}">
              <button type="button" class="hotspot-text-trigger" data-focus-pin="${escapeHtml(h.id)}">
                <span class="hotspot-index-badge">${idx + 1}</span>
                <strong>${escapeHtml(h.label)}</strong>
              </button>
              ${h.description ? `<span class="hotspot-desc">${escapeHtml(h.description)}</span>` : ''}
              ${linkHtml}
            </li>`;
    })
    .join('\n            ');

  return `<div class="hotspot-showcase-wrap" data-hotspot-asset="${escapeHtml(asset.id)}">
          <figure class="hotspot-figure">
            <div class="hotspot-stage">
              ${imgTag}
              <div class="hotspot-layer" aria-label="图片部位定位标记">
                ${pinsHtml}
              </div>
            </div>
          </figure>
          <div class="hotspot-fallback-box" aria-label="定位部位文字导航">
            <p class="hotspot-fallback-heading">部位文字导览（点击编号或文字均可定位查看）：</p>
            <ul class="hotspot-text-fallback" data-testid="hotspot-fallback-list">
              ${fallbackItemsHtml}
            </ul>
          </div>
        </div>`;
}

function renderContactSectionHtml(opts: {
  stage: DemoStage;
  contactFormEnabled: boolean;
  contactFormDelivery: string;
  showPublicContactSection: boolean;
  publicContactNotice: string;
  privacyNote: string;
}): string {
  if (!opts.contactFormEnabled && !opts.showPublicContactSection) {
    return '';
  }

  const honesty = getDemoStageHonesty(opts.stage);
  const isDisabledStatic = opts.stage === 'demo_1_visual';
  const disabledAttr = isDisabledStatic ? ' disabled aria-disabled="true"' : '';
  const formMode = honesty.formBehavior;

  if (!opts.contactFormEnabled && opts.showPublicContactSection) {
    return `
      <section id="contact-section" class="content-section contact-box" aria-labelledby="heading-contact">
        <div class="section-header">
          <h2 id="heading-contact" class="section-title">联系与到访说明</h2>
        </div>
        <div class="contact-static-notice">
          <p class="card-text">${escapeHtml(opts.publicContactNotice || '请按页面公示方式联系沟通。')}</p>
        </div>
        <p class="privacy-note">${escapeHtml(opts.privacyNote)}</p>
      </section>`;
  }

  let stageFormNotice = '';
  if (opts.stage === 'demo_1_visual') {
    stageFormNotice =
      '当前处于【视觉效果稿】阶段：下方表单仅用于核对桌面端与手机竖屏排版，输入框与提交按钮处于静态禁用状态，不会发送或保存任何数据。';
  } else if (opts.stage === 'demo_2_interactive') {
    stageFormNotice =
      '当前处于【交互演示稿】阶段：你可以填写并点击提交体验完整交互校验，提交内容仅暂存于当前浏览器页面的本地内存沙箱，刷新即清空，未接入外部持久化。';
  } else {
    stageFormNotice = `当前处于【真实预览稿】阶段：留言表单明确配置的数据接收去向为「${opts.contactFormDelivery}」。本地预览阶段不会静默向公网发信，正式上线后请在外网实测确认真实邮箱收到通知邮件。`;
  }

  return `
      <section id="contact-section" class="content-section contact-box" aria-labelledby="heading-contact">
        <div class="section-header">
          <h2 id="heading-contact" class="section-title">联系与留言咨询</h2>
          <p class="section-summary" data-testid="form-stage-notice">${escapeHtml(stageFormNotice)}</p>
        </div>
        <form
          id="studio-contact-form"
          class="contact-form"
          data-form-mode="${formMode}"
          data-contact-enabled="${opts.contactFormEnabled ? 'true' : 'false'}"
          novalidate
        >
          <div class="form-field">
            <label for="visitor-name">你的称呼</label>
            <input id="visitor-name" name="visitorName" type="text" aria-label="你的称呼" required${disabledAttr} />
          </div>
          <div class="form-field">
            <label for="visitor-contact">回访邮箱或联系电话</label>
            <input id="visitor-contact" name="visitorContact" type="text" aria-label="回访邮箱或联系电话" required${disabledAttr} />
          </div>
          <div class="form-field">
            <label for="visitor-message">咨询内容与需求说明</label>
            <textarea id="visitor-message" name="visitorMessage" rows="4" aria-label="咨询内容与需求说明" required${disabledAttr}></textarea>
          </div>
          <button type="submit" id="contact-submit-btn" class="primary-btn"${disabledAttr}>
            ${isDisabledStatic ? '静态排版预览（暂不提交）' : opts.stage === 'demo_2_interactive' ? '提交至本地内存沙箱预览' : '验证留言提交（明确去向预览）'}
          </button>
        </form>
        <div id="form-feedback" class="form-feedback" role="status" aria-live="polite"></div>
        <ul id="sandbox-submissions" class="sandbox-list" aria-label="本地沙箱暂存留言记录"></ul>
        <p class="privacy-note">${escapeHtml(opts.privacyNote)}</p>
      </section>`;
}

function renderDetailPageHtml(opts: {
  item: ContentItem;
  siteName: string;
  stage: DemoStage;
  template: NoviceTemplate;
  publicAssetsById: ReadonlyMap<string, MediaAssetRecord>;
  publicItemsById: ReadonlyMap<string, ContentItem>;
  detailItemIds: ReadonlySet<string>;
  availableSections: ReadonlySet<string>;
  contactSectionEnabled: boolean;
  primaryAction: SiteActionButton | null;
}): string {
  const honesty = getDemoStageHonesty(opts.stage);
  const priceLabel = formatItemPriceDisplay(opts.item.price);
  const itemAssets = opts.item.assetIds
    .map((id) => opts.publicAssetsById.get(id))
    .filter((a): a is MediaAssetRecord => Boolean(a));

  const mediaHtml =
    itemAssets.length === 0
      ? ''
      : itemAssets
          .map((asset, aIdx) =>
            renderHotspotFigureHtml(asset, {
              instanceScope: `detail-${opts.item.id}-${aIdx}`,
              relativePrefix: '../',
              publicItemsById: opts.publicItemsById,
              detailItemIds: opts.detailItemIds,
              enableLightbox: true,
              enableHotspots: true,
            }),
          )
          .join('\n        ');

  const paragraphs = (opts.item.body || opts.item.summary || '详情内容已整理如上。')
    .split(/\n{2,}|\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p class="detail-paragraph">${escapeHtml(p)}</p>`)
    .join('\n          ');

  const extraActions: string[] = [];
  if (opts.item.copySnippet) {
    extraActions.push(
      `<button type="button" class="secondary-btn v3-cta-btn" data-action-kind="copy_text" data-copy-payload="${escapeHtml(opts.item.copySnippet)}" data-copy-toast="已复制信息">复制：${escapeHtml(opts.item.copySnippet.slice(0, 24))}</button>`,
    );
  }
  if (opts.item.mapSearchQuery) {
    extraActions.push(
      `<button type="button" class="secondary-btn v3-cta-btn" data-action-kind="map_search" data-map-query="${escapeHtml(opts.item.mapSearchQuery)}">在地图搜索位置</button>`,
    );
  }
  if (opts.primaryAction && opts.primaryAction.target.kind !== 'detail_page') {
    extraActions.push(
      validateAndRenderActionButton(opts.primaryAction, {
        role: 'primary',
        publicItemsById: opts.publicItemsById,
        availableSections: opts.availableSections,
        contactSectionEnabled: opts.contactSectionEnabled,
        relativePrefix: '../',
      }),
    );
  }

  return `<!DOCTYPE html>
<html lang="zh-CN" data-demo-stage="${opts.stage}" data-v3-detail-id="${escapeHtml(opts.item.id)}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(opts.item.title)} · ${escapeHtml(opts.siteName)} — ${escapeHtml(honesty.badge)}</title>
    <link rel="stylesheet" href="../styles.css" />
  </head>
  <body>
    <aside class="honesty-banner" data-testid="demo-honesty-banner" data-stage="${opts.stage}" role="note">
      <strong class="honesty-badge">${escapeHtml(honesty.badge)}</strong>
      <span class="honesty-text">${escapeHtml(honesty.honestyLabel)}</span>
    </aside>

    <header class="site-header detail-header">
      <div class="nav-bar">
        <a href="../index.html" class="brand-link" data-testid="detail-back-home">
          <span class="brand-name">← 返回 ${escapeHtml(opts.siteName)} 首页</span>
        </a>
        ${opts.item.group ? `<span class="v3-group-pill">${escapeHtml(opts.item.group)}</span>` : ''}
      </div>
    </header>

    <main class="site-main">
      <article class="content-section detail-article" aria-labelledby="detail-heading">
        <div class="detail-title-row">
          <h1 id="detail-heading" class="hero-title">${escapeHtml(opts.item.title)}</h1>
          ${priceLabel ? `<span class="v3-price-badge detail-price" data-testid="detail-price-badge">${escapeHtml(priceLabel)}</span>` : ''}
        </div>
        ${opts.item.tags.length > 0 ? `<div class="v3-tag-row">${opts.item.tags.map((t) => `<span class="v3-tag">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
        ${opts.item.summary ? `<p class="hero-subtitle">${escapeHtml(opts.item.summary)}</p>` : ''}
        ${mediaHtml}
        <div class="detail-body">
          ${paragraphs}
        </div>
        <div class="hero-actions detail-actions">
          <a href="../index.html#item-${escapeHtml(opts.item.id)}" class="secondary-btn v3-cta-btn">返回列表位置</a>
          ${extraActions.join('\n          ')}
        </div>
        <output id="v3-action-toast" class="v3-action-toast" role="status" aria-live="polite"></output>
      </article>
    </main>

    <dialog id="v3-lightbox-dialog" class="v3-modal-dialog" aria-labelledby="v3-lightbox-caption">
      <div class="v3-modal-inner">
        <img id="v3-lightbox-img" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="放大预览图" class="v3-lightbox-img" />
        <p id="v3-lightbox-caption" class="card-text"></p>
        <div class="hero-actions">
          <button type="button" id="v3-lightbox-prev" class="secondary-btn">上一张</button>
          <button type="button" id="v3-lightbox-next" class="secondary-btn">下一张</button>
          <button type="button" id="v3-lightbox-close" class="primary-btn">关闭预览</button>
        </div>
      </div>
    </dialog>

    <dialog id="v3-map-dialog" class="v3-modal-dialog" aria-labelledby="v3-map-title">
      <div class="v3-modal-inner">
        <h2 id="v3-map-title" class="section-title">地图搜索位置信息</h2>
        <p class="card-text">为保护隐私与避免自动跳转外部应用，请复制下方地点关键词在常用地图中搜索：</p>
        <code id="v3-map-query-box" class="v3-copy-code"></code>
        <div class="hero-actions">
          <button type="button" id="v3-map-copy-btn" class="primary-btn">复制地点关键词</button>
          <button type="button" id="v3-map-close-btn" class="secondary-btn">关闭</button>
        </div>
      </div>
    </dialog>

    <footer class="site-footer">
      <p class="footer-copy">${escapeHtml(opts.siteName)}</p>
      <p class="template-attribution" data-testid="template-attribution">
        基于合规开源模板构建：${escapeHtml(opts.template.copyrightNotice)} · 原作者：${escapeHtml(opts.template.author)}（许可证：${escapeHtml(opts.template.license)}）
      </p>
    </footer>

    <script src="../app.js" defer></script>
  </body>
</html>
`;
}

export function renderV3InteractiveEnhancementScript(): string {
  return `
/* __AISS_V3_INTERACTIVE_START__ */
(function () {
  const toastEl = document.getElementById('v3-action-toast');
  function showActionToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('is-visible');
  }

  function copyWithFallback(text, doneMsg) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(
        function () { showActionToast(doneMsg + '：' + text); },
        function () { showActionToast('请手动复制信息：' + text); }
      );
      return;
    }
    showActionToast('请复制信息：' + text);
  }

  // 1. 复制短语按钮与主动地图搜索弹窗（不在 iframe 内强行外跳，支持一键复制核验）
  const mapDialog = document.getElementById('v3-map-dialog');
  const mapQueryBox = document.getElementById('v3-map-query-box');
  const mapCopyBtn = document.getElementById('v3-map-copy-btn');
  const mapCloseBtn = document.getElementById('v3-map-close-btn');

  document.querySelectorAll('[data-action-kind="copy_text"]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      const payload = btn.getAttribute('data-copy-payload') || '';
      const label = btn.getAttribute('data-copy-toast') || '已复制';
      copyWithFallback(payload, label);
    });
  });

  document.querySelectorAll('[data-action-kind="map_search"]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      const q = btn.getAttribute('data-map-query') || '';
      if (mapQueryBox) mapQueryBox.textContent = q;
      if (mapDialog && typeof mapDialog.showModal === 'function') {
        mapDialog.showModal();
      } else {
        copyWithFallback(q, '地图搜索词已准备');
      }
    });
  });

  if (mapCopyBtn) {
    mapCopyBtn.addEventListener('click', function () {
      const q = mapQueryBox ? String(mapQueryBox.textContent || '') : '';
      copyWithFallback(q, '已复制地图搜索词');
    });
  }
  if (mapCloseBtn && mapDialog) {
    mapCloseBtn.addEventListener('click', function () {
      if (typeof mapDialog.close === 'function') mapDialog.close();
    });
  }

  // 2. 分组筛选切换
  const filterBtns = Array.prototype.slice.call(document.querySelectorAll('[data-group-filter]'));
  const cards = Array.prototype.slice.call(document.querySelectorAll('[data-item-group]'));
  filterBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      const targetGroup = btn.getAttribute('data-group-filter') || '__all__';
      filterBtns.forEach(function (b) {
        b.setAttribute('aria-selected', b === btn ? 'true' : 'false');
        b.classList.toggle('is-active', b === btn);
      });
      cards.forEach(function (card) {
        const g = card.getAttribute('data-item-group') || '';
        const match = targetGroup === '__all__' || g === targetGroup;
        if (match) card.removeAttribute('hidden');
        else card.setAttribute('hidden', '');
      });
    });
  });

  // 3. 图片比例定位标记与文字备用导览双向高亮联动
  document.querySelectorAll('.hotspot-pin').forEach(function (pin) {
    pin.addEventListener('click', function () {
      const noteId = pin.getAttribute('data-hotspot-target');
      document.querySelectorAll('.hotspot-fallback-item.is-highlighted').forEach(function (el) {
        el.classList.remove('is-highlighted');
      });
      const targetEl = noteId ? document.getElementById(noteId) : null;
      if (targetEl) {
        targetEl.classList.add('is-highlighted');
        if (typeof targetEl.scrollIntoView === 'function') {
          targetEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }
    });
  });

  document.querySelectorAll('[data-focus-pin]').forEach(function (trigger) {
    trigger.addEventListener('click', function () {
      const pinId = trigger.getAttribute('data-focus-pin');
      const pin = pinId ? document.querySelector('.hotspot-pin[data-hotspot-id="' + pinId + '"]') : null;
      if (pin && typeof pin.focus === 'function') {
        pin.focus();
      }
    });
  });

  // 4. 图集放大与翻页灯箱（原生 <dialog>，支持键盘左右方向键与 Esc 关闭）
  const lbDialog = document.getElementById('v3-lightbox-dialog');
  const lbImg = document.getElementById('v3-lightbox-img');
  const lbCap = document.getElementById('v3-lightbox-caption');
  const lbPrev = document.getElementById('v3-lightbox-prev');
  const lbNext = document.getElementById('v3-lightbox-next');
  const lbClose = document.getElementById('v3-lightbox-close');
  const lbTriggers = Array.prototype.slice.call(document.querySelectorAll('img[data-lightbox-src]'));
  let lbIndex = 0;

  function updateLightbox(index) {
    if (!lbTriggers.length || !lbImg || !lbCap) return;
    lbIndex = (index + lbTriggers.length) % lbTriggers.length;
    const node = lbTriggers[lbIndex];
    lbImg.setAttribute('src', node.getAttribute('data-lightbox-src') || '');
    lbImg.setAttribute('alt', node.getAttribute('alt') || '放大预览图');
    lbCap.textContent = (node.getAttribute('data-lightbox-caption') || '') + '（' + (lbIndex + 1) + ' / ' + lbTriggers.length + '）';
  }

  lbTriggers.forEach(function (img, idx) {
    img.style.cursor = 'zoom-in';
    img.setAttribute('tabindex', '0');
    img.addEventListener('click', function () {
      updateLightbox(idx);
      if (lbDialog && typeof lbDialog.showModal === 'function') lbDialog.showModal();
    });
    img.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        updateLightbox(idx);
        if (lbDialog && typeof lbDialog.showModal === 'function') lbDialog.showModal();
      }
    });
  });

  if (lbPrev) lbPrev.addEventListener('click', function () { updateLightbox(lbIndex - 1); });
  if (lbNext) lbNext.addEventListener('click', function () { updateLightbox(lbIndex + 1); });
  if (lbClose && lbDialog) {
    lbClose.addEventListener('click', function () {
      if (typeof lbDialog.close === 'function') lbDialog.close();
    });
  }
  if (lbDialog) {
    lbDialog.addEventListener('keydown', function (ev) {
      if (ev.key === 'ArrowLeft') updateLightbox(lbIndex - 1);
      else if (ev.key === 'ArrowRight') updateLightbox(lbIndex + 1);
    });
  }
})();
/* __AISS_V3_INTERACTIVE_END__ */
`;
}

function renderV3StylesExtension(record: SiteContentRecord, template: NoviceTemplate): string {
  const ov = record.styleOverrides;
  const customPal = ov.customPalette;
  const bg = customPal?.background ?? template.previewPalette.background;
  const surface = customPal?.surface ?? template.previewPalette.surface;
  const accent = customPal?.accent ?? template.previewPalette.accent;
  const text = customPal?.text ?? template.previewPalette.text;

  const sectionGap = ov.spacingScale === 'airy' ? '3.5rem' : ov.spacingScale === 'compact' ? '1.4rem' : '2.2rem';
  const cardPad = ov.spacingScale === 'airy' ? '1.5rem' : ov.spacingScale === 'compact' ? '0.85rem' : '1.15rem';
  const h1Size =
    ov.headingHierarchy === 'bold_contrast'
      ? 'clamp(1.85rem, 4vw, 2.8rem)'
      : ov.headingHierarchy === 'calm'
        ? 'clamp(1.45rem, 2.8vw, 2.05rem)'
        : 'clamp(1.65rem, 3.4vw, 2.4rem)';
  const aspectCss = ov.cardImageRatio.replace(':', ' / ');
  const transitionDur = ov.motionIntensity === 'none' ? '0ms' : '160ms';

  return `
/* ── AISS V3 响应式双版式、比例热点、窄屏价目与无障碍增强 ── */
:root {
  --bg: ${bg};
  --surface: ${surface};
  --accent: ${accent};
  --primary: ${accent};
  --text: ${text};
  --v3-section-gap: ${sectionGap};
  --v3-card-pad: ${cardPad};
  --v3-h1-size: ${h1Size};
  --v3-card-aspect: ${aspectCss};
  --v3-motion-ms: ${transitionDur};
}

.hero-title {
  font-size: var(--v3-h1-size);
  overflow-wrap: anywhere;
}

.site-main {
  display: flex;
  flex-direction: column;
  gap: var(--v3-section-gap);
  width: 100%;
  max-width: 1120px;
  margin: 0 auto;
  padding: 1.25rem clamp(0.75rem, 3vw, 2rem) 3rem;
}

.hero-split-action-first {
  display: grid;
  gap: 1.25rem;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
  align-items: center;
}

.hero-editorial-content-first {
  max-width: 720px;
  padding-bottom: 0.5rem;
}

.secondary-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 38px;
  min-width: 38px;
  padding: 0.55rem 1rem;
  border-radius: 8px;
  border: 1.5px solid var(--accent);
  background: transparent;
  color: var(--text);
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
  transition: background-color var(--v3-motion-ms) ease;
}

.v3-cta-btn:focus-visible,
.hotspot-pin:focus-visible,
.v3-filter-tab:focus-visible,
.v3-asset-img:focus-visible,
a:focus-visible,
button:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}

.v3-filter-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-bottom: 1rem;
}

.v3-filter-tab {
  min-height: 34px;
  padding: 0.35rem 0.85rem;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  cursor: pointer;
  font-size: 0.9rem;
}

.v3-filter-tab.is-active {
  background: var(--accent);
  color: #ffffff;
  border-color: var(--accent);
}

.v3-card-grid {
  display: grid;
  gap: 1rem;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr));
}

.v3-item-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: var(--v3-card-pad);
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  min-width: 0;
}

.v3-item-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.4rem 0.75rem;
}

.v3-price-badge {
  display: inline-block;
  padding: 0.2rem 0.6rem;
  border-radius: 6px;
  background: var(--bg);
  border: 1px solid var(--accent);
  color: var(--text);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  max-width: 100%;
}

.v3-group-pill,
.v3-tag {
  display: inline-block;
  font-size: 0.8rem;
  padding: 0.15rem 0.55rem;
  border-radius: 999px;
  border: 1px solid var(--border);
}

.v3-tag-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}

.v3-plain-figure,
.hotspot-figure {
  margin: 0;
  width: 100%;
}

.v3-plain-figure .v3-asset-img {
  width: 100%;
  height: auto;
  aspect-ratio: var(--v3-card-aspect);
  object-fit: cover;
  border-radius: 8px;
  display: block;
}

.hotspot-stage {
  position: relative;
  display: block;
  width: 100%;
  line-height: 0;
}

.hotspot-stage .v3-asset-img {
  width: 100%;
  height: auto;
  display: block;
  border-radius: 10px;
}

.hotspot-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.hotspot-pin {
  position: absolute;
  transform: translate(-50%, -50%);
  pointer-events: auto;
  width: 30px;
  height: 30px;
  min-width: 28px;
  min-height: 28px;
  border-radius: 50%;
  border: 2px solid #ffffff;
  background: var(--accent);
  color: #ffffff;
  font-weight: 700;
  font-size: 0.85rem;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.28);
}

.hotspot-fallback-box {
  margin-top: 0.75rem;
  padding: 0.75rem 1rem;
  border-radius: 8px;
  background: var(--surface);
  border: 1px solid var(--border);
}

.hotspot-fallback-heading {
  margin: 0 0 0.5rem;
  font-size: 0.88rem;
  font-weight: 600;
}

.hotspot-text-fallback {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}

.hotspot-fallback-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  padding: 0.35rem 0.5rem;
  border-radius: 6px;
}

.hotspot-fallback-item.is-highlighted {
  outline: 2px solid var(--accent);
  background: var(--bg);
}

.hotspot-text-trigger {
  background: transparent;
  border: none;
  color: var(--text);
  cursor: pointer;
  padding: 0.2rem 0.3rem;
  min-height: 28px;
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  text-align: left;
}

.hotspot-index-badge {
  display: inline-flex;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--accent);
  color: #ffffff;
  font-size: 0.78rem;
  font-weight: 700;
  align-items: center;
  justify-content: center;
}

.v3-pricing-list {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}

.v3-pricing-row {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem 1rem;
  padding: 0.75rem 1rem;
  border-radius: 8px;
  background: var(--surface);
  border: 1px solid var(--border);
}

.v3-action-toast {
  display: block;
  min-height: 1.4rem;
  margin-top: 0.5rem;
  font-weight: 600;
  color: var(--accent);
}

.v3-modal-dialog {
  max-width: min(760px, 92vw);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 1.25rem;
  background: var(--bg);
  color: var(--text);
  overscroll-behavior: contain;
}

.v3-lightbox-img {
  max-width: 100%;
  max-height: 64vh;
  height: auto;
  display: block;
  margin: 0 auto 0.75rem;
  border-radius: 8px;
}

.v3-copy-code {
  display: block;
  padding: 0.65rem 0.85rem;
  margin: 0.65rem 0;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 6px;
  overflow-wrap: anywhere;
}

@media (max-width: 420px) {
  .nav-bar,
  .hero-actions {
    flex-wrap: wrap;
  }
  .v3-cta-btn {
    width: 100%;
  }
  .v3-pricing-row {
    align-items: flex-start;
  }
}

@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
`;
}

export function renderV3SiteArtifacts(opts: {
  record: SiteContentRecord;
  fallbackSiteName: string;
  fallbackPositioning: string;
  privacyNote: string;
  template: NoviceTemplate;
  stage: DemoStage;
  specContactFormEnabled: boolean;
  specContactFormDelivery: string;
  baseStylesCss: string;
  previousRenderedIndexHtml?: string | null;
  currentDiskIndexHtml?: string | null;
}): RenderedV3SiteArtifacts {
  const rec = opts.record;
  const manifest = computeApprovedPublicManifest(rec);
  const honesty = getDemoStageHonesty(opts.stage);
  const siteName = (rec.brief.siteTitle || opts.fallbackSiteName || '我的网站').trim();
  const positioning = (rec.brief.whatWeDo || opts.fallbackPositioning || '').trim();
  const contactSectionEnabled =
    opts.specContactFormEnabled || Boolean(rec.brief.showPublicContactSection);

  const publicItems = [...manifest.publicItems].sort((a, b) => a.sortOrder - b.sortOrder);
  const publicItemsById = new Map(publicItems.map((i) => [i.id, i]));
  const publicAssetsById = new Map(manifest.publicAssets.map((a) => [a.id, a]));

  // 决定需要生成独立详情页的公开条目（自身开启 hasDetailPage，或被主/副按钮、热点关联）
  const detailItemIds = new Set<string>();
  for (const it of publicItems) {
    if (it.hasDetailPage) detailItemIds.add(it.id);
  }
  for (const act of [rec.primaryAction, rec.secondaryAction]) {
    if (act?.target.kind === 'detail_page' && publicItemsById.has(act.target.itemId)) {
      detailItemIds.add(act.target.itemId);
    }
  }
  for (const asset of manifest.publicAssets) {
    for (const h of asset.hotspots) {
      if (h.linkedItemId && publicItemsById.has(h.linkedItemId) && publicItemsById.get(h.linkedItemId)!.body.trim()) {
        detailItemIds.add(h.linkedItemId);
      }
    }
  }

  const pricedItems = publicItems.filter((i) => i.price.kind === 'amount' || i.price.kind === 'free');
  const showcaseAsset =
    (rec.hotspotShowcaseAssetId ? publicAssetsById.get(rec.hotspotShowcaseAssetId) : undefined) ??
    manifest.publicAssets.find((a) => a.hotspots.length > 0);

  const availableSections = new Set<string>(['section-content-list']);
  if (pricedItems.length > 0) availableSections.add('section-pricing');
  if (showcaseAsset) availableSections.add('section-hotspot-showcase');
  if (rec.brief.arrivalCopyNote.trim()) availableSections.add('section-arrival-copy');

  // 先核验主/副按钮目标合法性（缺失目标或跳未开启联系区立即显式阻断，绝不静默跳 #contact-section）
  const renderedPrimaryBtn = rec.primaryAction
    ? validateAndRenderActionButton(rec.primaryAction, {
        role: 'primary',
        publicItemsById,
        availableSections,
        contactSectionEnabled,
        relativePrefix: './',
      })
    : '';
  const renderedSecondaryBtn = rec.secondaryAction
    ? validateAndRenderActionButton(rec.secondaryAction, {
        role: 'secondary',
        publicItemsById,
        availableSections,
        contactSectionEnabled,
        relativePrefix: './',
      })
    : '';

  const groups = [...new Set(publicItems.map((i) => i.group).filter(Boolean))];
  const filterTabsHtml =
    groups.length > 1
      ? `<div class="v3-filter-bar" role="tablist" aria-label="内容分组筛选">
          <button type="button" role="tab" aria-selected="true" class="v3-filter-tab is-active" data-group-filter="__all__">全部（${publicItems.length}）</button>
          ${groups
            .map(
              (g) =>
                `<button type="button" role="tab" aria-selected="false" class="v3-filter-tab" data-group-filter="${escapeHtml(g)}">${escapeHtml(g)}</button>`,
            )
            .join('\n          ')}
        </div>`
      : '';

  const contentCardsHtml =
    publicItems.length === 0
      ? `<div class="v3-empty-state" data-testid="site-empty-content-state">
          <p class="card-text">内容正在整理中，稍后将更新公开条目。</p>
        </div>`
      : `<div class="v3-card-grid">
          ${publicItems
            .map((it) => {
              const priceStr = formatItemPriceDisplay(it.price);
              const firstAsset = it.assetIds
                .map((aid) => publicAssetsById.get(aid))
                .find((a): a is MediaAssetRecord => Boolean(a));
              const mediaPart = firstAsset
                ? renderHotspotFigureHtml(firstAsset, {
                    instanceScope: `card-${it.id}`,
                    relativePrefix: './',
                    publicItemsById,
                    detailItemIds,
                    enableLightbox: true,
                    enableHotspots: showcaseAsset?.id !== firstAsset.id,
                  })
                : '';
              const detailLinkPart = detailItemIds.has(it.id)
                ? `<a href="./details/${escapeHtml(it.id)}.html" class="secondary-btn v3-cta-btn" data-detail-link="${escapeHtml(it.id)}">查看详情</a>`
                : '';
              const copyPart = it.copySnippet
                ? `<button type="button" class="secondary-btn v3-cta-btn" data-action-kind="copy_text" data-copy-payload="${escapeHtml(it.copySnippet)}" data-copy-toast="已复制">复制说明</button>`
                : '';
              const mapPart = it.mapSearchQuery
                ? `<button type="button" class="secondary-btn v3-cta-btn" data-action-kind="map_search" data-map-query="${escapeHtml(it.mapSearchQuery)}">地图搜索</button>`
                : '';

              return `<article id="item-${escapeHtml(it.id)}" class="v3-item-card" data-item-id="${escapeHtml(it.id)}" data-item-group="${escapeHtml(it.group)}">
            ${mediaPart}
            <div class="v3-item-head">
              <h3 class="card-title">${slotWrap(`item_title:${it.id}`, escapeHtml(it.title))}</h3>
              ${priceStr ? `<span class="v3-price-badge" data-price-for="${escapeHtml(it.id)}">${escapeHtml(priceStr)}</span>` : ''}
            </div>
            ${it.group ? `<div><span class="v3-group-pill">${escapeHtml(it.group)}</span></div>` : ''}
            ${it.summary ? `<p class="card-text">${slotWrap(`item_summary:${it.id}`, escapeHtml(it.summary))}</p>` : ''}
            ${it.tags.length > 0 ? `<div class="v3-tag-row">${it.tags.map((t) => `<span class="v3-tag">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
            ${detailLinkPart || copyPart || mapPart ? `<div class="hero-actions">${[detailLinkPart, copyPart, mapPart].filter(Boolean).join(' ')}</div>` : ''}
          </article>`;
            })
            .join('\n          ')}
        </div>`;

  const sectionHtmlByKey: Record<'content_list' | 'hotspot_showcase' | 'pricing' | 'arrival_copy', string> = {
    content_list: `
      <section id="section-content-list" class="content-section" data-v3-section="content_list" aria-labelledby="heading-content-list">
        <div class="section-header">
          <h2 id="heading-content-list" class="section-title">${rec.layoutVariant === 'content_first' ? '精选内容与作品一览' : '详细内容说明'}</h2>
          ${rec.brief.whoReads ? `<p class="section-summary">面向：${escapeHtml(rec.brief.whoReads)}</p>` : ''}
        </div>
        ${filterTabsHtml}
        ${contentCardsHtml}
      </section>`,
    hotspot_showcase: showcaseAsset
      ? `
      <section id="section-hotspot-showcase" class="content-section" data-v3-section="hotspot_showcase" aria-labelledby="heading-hotspot-showcase">
        <div class="section-header">
          <h2 id="heading-hotspot-showcase" class="section-title">图示细节与部位导览</h2>
          <p class="section-summary">点击图片上的编号标记或下方文字导览即可对应查看具体说明。</p>
        </div>
        ${renderHotspotFigureHtml(showcaseAsset, {
          instanceScope: 'showcase',
          relativePrefix: './',
          publicItemsById,
          detailItemIds,
          enableLightbox: true,
          enableHotspots: true,
        })}
      </section>`
      : '',
    pricing:
      pricedItems.length > 0
        ? `
      <section id="section-pricing" class="content-section" data-v3-section="pricing" aria-labelledby="heading-pricing">
        <div class="section-header">
          <h2 id="heading-pricing" class="section-title">清晰价目参考</h2>
          <p class="section-summary">仅列出已确认的公开费用明细，未定事项绝不虚报。</p>
        </div>
        <div class="v3-pricing-list">
          ${pricedItems
            .map((it) => {
              const p = formatItemPriceDisplay(it.price) ?? '';
              const link = detailItemIds.has(it.id)
                ? `<a href="./details/${escapeHtml(it.id)}.html" class="hotspot-detail-link">详情 →</a>`
                : `<a href="#item-${escapeHtml(it.id)}" class="hotspot-detail-link">说明 →</a>`;
              return `<div class="v3-pricing-row" data-pricing-row="${escapeHtml(it.id)}">
            <div>
              <strong>${escapeHtml(it.title)}</strong>
              ${it.group ? `<span class="v3-group-pill">${escapeHtml(it.group)}</span>` : ''}
              ${it.summary ? `<div class="section-summary">${escapeHtml(it.summary)}</div>` : ''}
            </div>
            <div class="hero-actions">
              <span class="v3-price-badge">${escapeHtml(p)}</span>
              ${link}
            </div>
          </div>`;
            })
            .join('\n          ')}
        </div>
      </section>`
        : '',
    arrival_copy: rec.brief.arrivalCopyNote.trim()
      ? `
      <section id="section-arrival-copy" class="content-section" data-v3-section="arrival_copy" aria-labelledby="heading-arrival-copy">
        <div class="section-header">
          <h2 id="heading-arrival-copy" class="section-title">到访与使用提示</h2>
        </div>
        <p class="card-text">${slotWrap('arrival_copy_note', escapeHtml(rec.brief.arrivalCopyNote.trim()))}</p>
        <div class="hero-actions">
          <button type="button" class="secondary-btn v3-cta-btn" data-action-kind="copy_text" data-copy-payload="${escapeHtml(rec.brief.arrivalCopyNote.trim())}" data-copy-toast="已复制提示说明">复制这条提示</button>
        </div>
      </section>`
      : '',
  };

  // APP-28：双版式真实结构差异
  // - content_first：首屏极简书卷标题（不放大型行动栏挤压视线），正文首屏直接进入 content_list，行动栏置于主内容之后；
  // - action_first：首屏分栏直接呈现醒目主/副行动按钮与快捷决策摘要，下方优先展示价目/行动区再展开详细列表。
  const effectiveOrder: Array<'content_list' | 'hotspot_showcase' | 'pricing' | 'arrival_copy'> =
    rec.layoutVariant === 'content_first'
      ? [
          'content_list',
          ...rec.sectionOrder.filter((s) => s !== 'content_list'),
        ]
      : [
          ...rec.sectionOrder.filter((s) => s !== 'content_list'),
          'content_list',
        ];
  const dedupOrder = [...new Set(effectiveOrder)];
  const orderedSectionsHtml = dedupOrder.map((k) => sectionHtmlByKey[k]).filter(Boolean).join('\n');

  const actionsGroupHtml =
    renderedPrimaryBtn || renderedSecondaryBtn
      ? `<div class="hero-actions" data-v3-actions-placement="${rec.layoutVariant === 'action_first' ? 'hero_top' : 'after_content'}">
          ${renderedPrimaryBtn}
          ${renderedSecondaryBtn}
        </div>`
      : '';

  const heroBlockHtml =
    rec.layoutVariant === 'action_first'
      ? `<div class="hero-block hero-split-action-first" data-v3-hero="action_first">
        <div>
          <p class="hero-eyebrow">${escapeHtml(opts.template.name)} · 先看行动版</p>
          <h1 class="hero-title">${slotWrap('hero_title', escapeHtml(siteName))}</h1>
          <p class="hero-subtitle">${slotWrap('hero_subtitle', escapeHtml(positioning))}</p>
          ${actionsGroupHtml}
          <output id="v3-action-toast" class="v3-action-toast" role="status" aria-live="polite"></output>
        </div>
        <div class="v3-item-card" data-testid="action-first-quick-card">
          <strong>快速概览</strong>
          <p class="card-text">${escapeHtml(rec.brief.desiredVisitorAction || `共整理 ${publicItems.length} 项公开内容${pricedItems.length > 0 ? `（含 ${pricedItems.length} 项明码价目）` : ''}。`)}</p>
        </div>
      </div>`
      : `<div class="hero-block hero-editorial-content-first" data-v3-hero="content_first">
        <p class="hero-eyebrow">${escapeHtml(opts.template.name)} · 先看内容版</p>
        <h1 class="hero-title">${slotWrap('hero_title', escapeHtml(siteName))}</h1>
        <p class="hero-subtitle">${slotWrap('hero_subtitle', escapeHtml(positioning))}</p>
        <output id="v3-action-toast" class="v3-action-toast" role="status" aria-live="polite"></output>
      </div>`;

  const postContentActionSection =
    rec.layoutVariant === 'content_first' && actionsGroupHtml
      ? `
      <section id="section-next-actions" class="content-section" aria-labelledby="heading-next-actions">
        <h2 id="heading-next-actions" class="section-title">下一步行动</h2>
        ${actionsGroupHtml}
      </section>`
      : '';

  const navLinks: string[] = [];
  for (const key of dedupOrder) {
    const domId = sectionDomId(key);
    if (!availableSections.has(domId)) continue;
    const label =
      key === 'content_list'
        ? '内容一览'
        : key === 'pricing'
          ? '价目参考'
          : key === 'hotspot_showcase'
            ? '部位导览'
            : '到访提示';
    navLinks.push(`<li><a href="#${domId}" class="nav-link">${label}</a></li>`);
  }
  if (contactSectionEnabled) {
    navLinks.push('<li><a href="#contact-section" class="nav-link">联系说明</a></li>');
  }

  const brandIconUri = renderBrandSvgDataUri(
    rec.styleOverrides.customPalette?.accent ?? opts.template.previewPalette.accent,
    opts.template.previewPalette.primary,
  );

  const preservedUserCustomInner = opts.currentDiskIndexHtml
    ? extractUserCustomZoneFromHtml(opts.currentDiskIndexHtml)
    : '';

  const contactHtml = renderContactSectionHtml({
    stage: opts.stage,
    contactFormEnabled: opts.specContactFormEnabled,
    contactFormDelivery: opts.specContactFormDelivery,
    showPublicContactSection: rec.brief.showPublicContactSection,
    publicContactNotice: rec.brief.publicContactNotice,
    privacyNote: opts.privacyNote,
  });

  let freshIndexHtml = `<!DOCTYPE html>
<html lang="zh-CN" data-demo-stage="${opts.stage}" data-v3-layout="${rec.layoutVariant}" data-v3-content-version="${rec.contentVersion}" data-v3-contact-mode="${contactSectionEnabled ? 'enabled' : 'intentionally_omitted'}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(siteName)} — ${escapeHtml(honesty.badge)}</title>
    <link rel="stylesheet" href="./styles.css" />
  </head>
  <body>
    <aside class="honesty-banner" data-testid="demo-honesty-banner" data-stage="${opts.stage}" role="note">
      <strong class="honesty-badge">${escapeHtml(honesty.badge)}</strong>
      <span class="honesty-text">${escapeHtml(honesty.honestyLabel)}</span>
    </aside>

    <header id="hero-top" class="site-header">
      <div class="nav-bar">
        <a href="#hero-top" class="brand-link">
          <img src="${brandIconUri}" alt="${escapeHtml(`${siteName} 标识`)}" class="brand-logo" width="44" height="44" />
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
            ${navLinks.join('\n            ')}
          </ul>
        </nav>
      </div>

      ${heroBlockHtml}
    </header>

    <main class="site-main">
      ${orderedSectionsHtml}
      ${postContentActionSection}
      <!-- __AISS_USER_CUSTOM_START__ --><!-- __AISS_USER_CUSTOM_END__ -->
      ${contactHtml}
    </main>

    <dialog id="v3-lightbox-dialog" class="v3-modal-dialog" aria-labelledby="v3-lightbox-caption">
      <div class="v3-modal-inner">
        <img id="v3-lightbox-img" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="放大预览图" class="v3-lightbox-img" />
        <p id="v3-lightbox-caption" class="card-text"></p>
        <div class="hero-actions">
          <button type="button" id="v3-lightbox-prev" class="secondary-btn">上一张</button>
          <button type="button" id="v3-lightbox-next" class="secondary-btn">下一张</button>
          <button type="button" id="v3-lightbox-close" class="primary-btn">关闭预览</button>
        </div>
      </div>
    </dialog>

    <dialog id="v3-map-dialog" class="v3-modal-dialog" aria-labelledby="v3-map-title">
      <div class="v3-modal-inner">
        <h2 id="v3-map-title" class="section-title">地图搜索位置信息</h2>
        <p class="card-text">请复制下方地点关键词在常用地图应用中搜索查看：</p>
        <code id="v3-map-query-box" class="v3-copy-code"></code>
        <div class="hero-actions">
          <button type="button" id="v3-map-copy-btn" class="primary-btn">复制地点关键词</button>
          <button type="button" id="v3-map-close-btn" class="secondary-btn">关闭</button>
        </div>
      </div>
    </dialog>

    <footer class="site-footer">
      <p class="footer-copy">${escapeHtml(opts.template.previewLayout.footerText)} · ${escapeHtml(siteName)}</p>
      ${!contactSectionEnabled ? `<p class="privacy-note">${escapeHtml(opts.privacyNote)}</p>` : ''}
      <p class="template-attribution" data-testid="template-attribution">
        基于合规开源模板构建：${escapeHtml(opts.template.copyrightNotice)} · 原作者：${escapeHtml(opts.template.author)}（许可证：${escapeHtml(opts.template.license)}）
      </p>
    </footer>

    <script src="./app.js" defer></script>
  </body>
</html>
`;

  // APP-34（B02 根因修复）：严格分离「纯生成基线 pureGeneratedIndexHtml」（绝不混入用户自定义区或人工槽位）
  // 与「合入人工保留槽位及用户自定义区的磁盘输出 mergedIndexHtml」，且冲突裁决绑定具体三方内容指纹。
  const pureGeneratedIndexHtml = freshIndexHtml;
  let mergedIndexHtml = preservedUserCustomInner
    ? freshIndexHtml.replace(
        '<!-- __AISS_USER_CUSTOM_START__ --><!-- __AISS_USER_CUSTOM_END__ -->',
        `<!-- __AISS_USER_CUSTOM_START__ -->${preservedUserCustomInner}<!-- __AISS_USER_CUSTOM_END__ -->`,
      )
    : freshIndexHtml;
  const detectedConflicts: ManualEditConflict[] = [];
  if (opts.previousRenderedIndexHtml && opts.currentDiskIndexHtml) {
    const prevSlots = extractManagedSlotsFromHtml(opts.previousRenderedIndexHtml);
    const diskSlots = extractManagedSlotsFromHtml(opts.currentDiskIndexHtml);
    const freshSlots = extractManagedSlotsFromHtml(pureGeneratedIndexHtml);
    const priorConflictBySlot = new Map(rec.manualConflicts.map((c) => [c.slotKey, c]));

    for (const [slotKey, freshVal] of freshSlots) {
      const baseVal = prevSlots.get(slotKey);
      const manualVal = diskSlots.get(slotKey);
      if (baseVal === undefined || manualVal === undefined) continue;
      // 用户未手工改过此槽位，或手工值恰好等于新生成值 → 无冲突，正常更新
      if (manualVal === baseVal || manualVal === freshVal) continue;

      const prior = priorConflictBySlot.get(slotKey);
      const resolutionStillMatches =
        prior !== undefined &&
        prior.manualValue === manualVal &&
        prior.suggestedValue === freshVal;
      const priorDecision = resolutionStillMatches ? prior.resolution : 'pending';

      if (priorDecision === 'accept_suggested') {
        // 用户针对当前具体三方版本明确选择采用新生成建议 → 磁盘写入 freshVal
        detectedConflicts.push({
          slotKey,
          label: `受管槽位 ${slotKey}`,
          baseValue: baseVal,
          manualValue: manualVal,
          suggestedValue: freshVal,
          resolution: 'accept_suggested',
        });
      } else {
        // 默认保护：绝不覆盖人工手改内容！将磁盘输出中的该槽位替换回 manualVal，同时保持 pureGeneratedIndexHtml 纯净基线不混入人工值
        mergedIndexHtml = replaceManagedSlotInHtml(mergedIndexHtml, slotKey, manualVal);
        detectedConflicts.push({
          slotKey,
          label: `受管槽位 ${slotKey}`,
          baseValue: baseVal,
          manualValue: manualVal,
          suggestedValue: freshVal,
          resolution: priorDecision,
        });
      }
    }
  }

  // 生成所有独立详情页 `details/<id>.html`
  const detailPages: Record<string, string> = {};
  for (const detailId of [...detailItemIds].sort()) {
    const item = publicItemsById.get(detailId);
    if (!item) continue;
    detailPages[`details/${item.id}.html`] = renderDetailPageHtml({
      item,
      siteName,
      stage: opts.stage,
      template: opts.template,
      publicAssetsById,
      publicItemsById,
      detailItemIds,
      availableSections,
      contactSectionEnabled,
      primaryAction: rec.primaryAction,
    });
  }

  return {
    indexHtml: mergedIndexHtml,
    pureGeneratedIndexHtml,
    stylesCss: `${opts.baseStylesCss}\n${renderV3StylesExtension(rec, opts.template)}`,
    v3InteractiveScript: renderV3InteractiveEnhancementScript(),
    detailPages,
    publicAssetsToMaterialize: manifest.publicAssets,
    manifest,
    detectedConflicts,
  };
}
