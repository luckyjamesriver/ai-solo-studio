import { useEffect, useState } from 'react';
import type { NoviceTemplate, TemplateCategory } from './api.js';

export type TemplateFilterCategory = 'all' | TemplateCategory;
export type PreviewViewport = 'desktop' | 'mobile';

export interface TemplateGalleryProps {
  templates: readonly NoviceTemplate[];
  selectedTemplateId: string | null;
  disabled?: boolean;
  onSelectTemplate: (templateId: string) => void;
}

const CATEGORY_FILTERS: readonly { id: TemplateFilterCategory; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'portfolio', label: '作品集' },
  { id: 'studio', label: '工作室' },
  { id: 'showcase', label: '展示官网' },
  { id: 'landing', label: '落地页' },
  { id: 'blog', label: '博客' },
];

const CATEGORY_LABELS: Record<TemplateCategory, string> = {
  portfolio: '作品集',
  studio: '工作室',
  showcase: '展示官网',
  landing: '落地页',
  blog: '博客',
};

export function filterTemplatesByCategory(
  templates: readonly NoviceTemplate[],
  category: TemplateFilterCategory,
): NoviceTemplate[] {
  if (category === 'all') return [...templates];
  return templates.filter((t) => t.category === category);
}

/**
 * 合规开源模板画廊与离线安全预览（AISS-N2B 模块 1）：
 * - 仅展示经过 MIT / Apache-2.0 许可审核的开源模板，明确标注原作者与版权署名；
 * - 桌面端与手机端预览完全基于 previewPalette + previewLayout 的纯 React 节点离线渲染，
 *   严禁外链脚本、外链 iframe 或原始 HTML 注入。
 */
export function TemplateGallery({
  templates,
  selectedTemplateId,
  disabled = false,
  onSelectTemplate,
}: TemplateGalleryProps) {
  const [category, setCategory] = useState<TemplateFilterCategory>('all');
  const [viewport, setViewport] = useState<PreviewViewport>('desktop');
  const [previewId, setPreviewId] = useState<string | null>(
    selectedTemplateId ?? templates[0]?.id ?? null,
  );

  const visibleTemplates = filterTemplatesByCategory(templates, category);

  useEffect(() => {
    if (selectedTemplateId && templates.some((t) => t.id === selectedTemplateId)) {
      setPreviewId(selectedTemplateId);
    }
  }, [selectedTemplateId, templates]);

  const previewTemplate =
    visibleTemplates.find((t) => t.id === previewId) ??
    templates.find((t) => t.id === previewId) ??
    visibleTemplates[0] ??
    templates[0] ??
    null;

  return (
    <div className="template-gallery" data-testid="template-gallery">
      <div className="row sb">
        <div>
          <h3>合规开源模板库（MIT / Apache-2.0）</h3>
          <p className="muted">全部模板均经过开源许可审核并保留原作者署名，支持离线切换桌面与手机排版效果。</p>
        </div>
        <div className="template-filter-bar" role="group" aria-label="按站点类型筛选模板">
          {CATEGORY_FILTERS.map((item) => {
            const active = category === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`template-filter-btn${active ? ' on' : ' secondary'}`}
                data-testid={`template-filter-${item.id}`}
                aria-pressed={active}
                onClick={() => setCategory(item.id)}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {visibleTemplates.length === 0 ? (
        <p className="muted" data-testid="template-empty">当前分类下暂无模板。</p>
      ) : (
        <div className="template-card-grid" data-testid="template-card-grid">
          {visibleTemplates.map((tpl) => {
            const isSelected = tpl.id === selectedTemplateId;
            const isPreviewing = previewTemplate?.id === tpl.id;
            return (
              <article
                key={tpl.id}
                className={`box template-card${isSelected ? ' hl template-card-selected' : ''}${isPreviewing && !isSelected ? ' template-card-previewing' : ''}`}
                data-testid={`template-card-${tpl.id}`}
                data-selected={String(isSelected)}
              >
                <div className="row sb">
                  <strong>{tpl.name}</strong>
                  <div className="row template-badges">
                    <span className="tag">{CATEGORY_LABELS[tpl.category]}</span>
                    <span className="tag ok" data-testid={`template-license-${tpl.id}`}>
                      {tpl.license}
                    </span>
                  </div>
                </div>
                <p className="muted">{tpl.tagline}</p>
                <div className="template-meta">
                  <div>
                    <span className="muted">技术栈：</span>
                    <span>{tpl.stack}</span>
                  </div>
                  <div>
                    <span className="muted">包含页面：</span>
                    <span>{tpl.pages.join(' · ')}</span>
                  </div>
                  <div className="muted" data-testid={`template-copyright-${tpl.id}`}>
                    原作者：{tpl.author} · {tpl.copyrightNotice}
                  </div>
                </div>
                <div className="row sb template-card-actions">
                  <button
                    type="button"
                    className="secondary"
                    data-testid={`template-preview-btn-${tpl.id}`}
                    aria-pressed={isPreviewing}
                    onClick={() => setPreviewId(tpl.id)}
                  >
                    {isPreviewing ? '正在预览' : '预览效果'}
                  </button>
                  <button
                    type="button"
                    className={isSelected ? 'secondary' : ''}
                    data-testid={`template-select-${tpl.id}`}
                    disabled={disabled}
                    onClick={() => {
                      setPreviewId(tpl.id);
                      onSelectTemplate(tpl.id);
                    }}
                  >
                    {isSelected ? '已选用此模板' : '选用此模板'}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {previewTemplate && (
        <section
          className="box template-preview-section"
          data-testid="template-preview-pane"
          aria-label="模板安全离线预览"
        >
          <div className="row sb">
            <div>
              <strong>离线排版预览：{previewTemplate.name}</strong>
              <span className="muted"> · {previewTemplate.license} · {previewTemplate.author}</span>
            </div>
            <div className="row template-viewport-switch" role="group" aria-label="切换预览设备尺寸">
              <button
                type="button"
                className={viewport === 'desktop' ? '' : 'secondary'}
                data-testid="preview-mode-desktop"
                aria-pressed={viewport === 'desktop'}
                onClick={() => setViewport('desktop')}
              >
                桌面端预览
              </button>
              <button
                type="button"
                className={viewport === 'mobile' ? '' : 'secondary'}
                data-testid="preview-mode-mobile"
                aria-pressed={viewport === 'mobile'}
                onClick={() => setViewport('mobile')}
              >
                手机端预览
              </button>
            </div>
          </div>

          <div className="template-preview-stage">
            <div
              className={`template-preview-frame ${viewport === 'mobile' ? 'is-mobile' : 'is-desktop'}`}
              data-testid="template-preview-frame"
              data-viewport={viewport}
              data-template-id={previewTemplate.id}
              style={{
                backgroundColor: previewTemplate.previewPalette.background,
                color: previewTemplate.previewPalette.text,
              }}
            >
              <div
                className="preview-navbar"
                style={{
                  backgroundColor: previewTemplate.previewPalette.surface,
                  borderBottomColor: previewTemplate.previewPalette.mutedText,
                }}
              >
                <strong style={{ color: previewTemplate.previewPalette.text }}>
                  {previewTemplate.name}
                </strong>
                {viewport === 'desktop' ? (
                  <div className="preview-nav-links" data-testid="preview-nav-desktop">
                    {previewTemplate.previewLayout.navItems.map((nav) => (
                      <span
                        key={nav}
                        className="preview-nav-item"
                        style={{ color: previewTemplate.previewPalette.mutedText }}
                      >
                        {nav}
                      </span>
                    ))}
                  </div>
                ) : (
                  <span
                    className="preview-mobile-menu"
                    data-testid="preview-nav-mobile"
                    style={{
                      color: previewTemplate.previewPalette.text,
                      borderColor: previewTemplate.previewPalette.mutedText,
                    }}
                  >
                    菜单（{previewTemplate.previewLayout.navItems.length} 项）
                  </span>
                )}
              </div>

              <div className="preview-hero">
                <div className="preview-hero-title" style={{ color: previewTemplate.previewPalette.text }}>
                  {previewTemplate.previewLayout.heroTitle}
                </div>
                <p className="preview-hero-sub" style={{ color: previewTemplate.previewPalette.mutedText }}>
                  {previewTemplate.previewLayout.heroSubtitle}
                </p>
                <span
                  className="preview-hero-cta"
                  style={{
                    backgroundColor: previewTemplate.previewPalette.accent,
                    color: previewTemplate.previewPalette.background,
                  }}
                >
                  {previewTemplate.previewLayout.heroCta}
                </span>
              </div>

              <div className={`preview-sections ${viewport === 'mobile' ? 'is-mobile' : 'is-desktop'}`}>
                {previewTemplate.previewLayout.sections.map((sec) => (
                  <div
                    key={sec.id}
                    className="preview-section-card"
                    style={{
                      backgroundColor: previewTemplate.previewPalette.surface,
                      borderColor: previewTemplate.previewPalette.mutedText,
                    }}
                  >
                    <div className="preview-section-head">
                      <strong style={{ color: previewTemplate.previewPalette.text }}>{sec.heading}</strong>
                      <span style={{ color: previewTemplate.previewPalette.accent }}>
                        {sec.itemCount} 块内容
                      </span>
                    </div>
                    <p className="preview-section-desc" style={{ color: previewTemplate.previewPalette.mutedText }}>
                      {sec.summary}
                    </p>
                  </div>
                ))}
              </div>

              <div
                className="preview-footer"
                style={{
                  backgroundColor: previewTemplate.previewPalette.surface,
                  color: previewTemplate.previewPalette.mutedText,
                }}
              >
                <span>{previewTemplate.previewLayout.footerText}</span>
                <span>{previewTemplate.copyrightNotice}</span>
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
