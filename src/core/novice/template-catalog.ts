export type TemplateLicense = 'MIT' | 'Apache-2.0';
export type TemplateCategory = 'showcase' | 'portfolio' | 'studio' | 'landing' | 'blog';

export interface TemplatePreviewPalette {
  background: string;
  surface: string;
  primary: string;
  accent: string;
  text: string;
  mutedText: string;
  mode: 'light' | 'dark';
}

export interface TemplatePreviewSection {
  id: string;
  kind: 'gallery' | 'features' | 'about' | 'pricing' | 'articles' | 'contact' | 'testimonials';
  heading: string;
  summary: string;
  itemCount: number;
}

/**
 * 纯静态离线预览结构数据（供 N2B 渲染桌面端与移动端响应式安全预览，不依赖任何外链脚本或远程资源）。
 */
export interface TemplatePreviewLayout {
  heroTitle: string;
  heroSubtitle: string;
  heroCta: string;
  navItems: readonly string[];
  sections: readonly TemplatePreviewSection[];
  footerText: string;
  supportsMobileStack: true;
}

export interface NoviceTemplate {
  id: string;
  name: string;
  category: TemplateCategory;
  tagline: string;
  stack: string;
  license: TemplateLicense;
  author: string;
  copyrightNotice: string;
  repoUrl: string;
  pages: readonly string[];
  previewPalette: TemplatePreviewPalette;
  previewLayout: TemplatePreviewLayout;
}

export interface TemplateCatalogValidationResult {
  ok: boolean;
  errors: string[];
}

export const ALLOWED_TEMPLATE_LICENSES: readonly TemplateLicense[] = ['MIT', 'Apache-2.0'] as const;

const TEMPLATE_ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const UNSAFE_PREVIEW_RE = /<script\b|javascript:|https?:\/\/|\bon[a-z]+\s*=/i;

/**
 * 精选展示型站点合规开源模板目录（N2A）：
 * - 仅收录 MIT 或 Apache-2.0 许可模板；
 * - 完整保留原作者与版权署名；
 * - 附带纯静态离线预览结构数据，零外链脚本。
 */
export const NOVICE_TEMPLATE_CATALOG: readonly NoviceTemplate[] = Object.freeze([
  {
    id: 'astro-portfolio-minimal',
    name: '极简摄影与作品集',
    category: 'portfolio',
    tagline: '暗色调大图画廊优先，突出摄影、视觉与设计作品本身',
    stack: 'Astro + Tailwind CSS',
    license: 'MIT',
    author: 'The Astro Contributors',
    copyrightNotice: 'Copyright (c) 2021-present The Astro Contributors (MIT License)',
    repoUrl: 'https://github.com/withastro/astro',
    pages: ['首页画廊', '作品详情', '关于摄影师', '预约与联系'],
    previewPalette: {
      background: '#0F1115',
      surface: '#171A21',
      primary: '#F3F4F6',
      accent: '#D4A373',
      text: '#F9FAFB',
      mutedText: '#9CA3AF',
      mode: 'dark',
    },
    previewLayout: {
      heroTitle: '用克制的留白，让每一帧作品自己说话',
      heroSubtitle: '精选系列画廊 · 拍摄服务说明 · 手机端自适应大图浏览',
      heroCta: '查看精选作品',
      navItems: ['作品集', '服务报价', '关于我', '预约咨询'],
      sections: [
        { id: 'sec-gallery', kind: 'gallery', heading: '精选作品系列', summary: '多栏响应式作品网格，支持按主题分类展示', itemCount: 6 },
        { id: 'sec-about', kind: 'about', heading: '创作理念与简介', summary: '摄影师背景、设备理念与合作流程简介', itemCount: 2 },
        { id: 'sec-pricing', kind: 'pricing', heading: '拍摄套餐与参考价', summary: '清晰透明的服务项目与交付周期说明', itemCount: 3 },
        { id: 'sec-contact', kind: 'contact', heading: '档期留言与联系', summary: '轻量咨询表单与微信/邮箱联系卡片', itemCount: 1 },
      ],
      footerText: '保留作品版权声明与社交方式入口',
      supportsMobileStack: true,
    },
  },
  {
    id: 'astrowind-creative-studio',
    name: '独立创意工作室',
    category: 'studio',
    tagline: '清爽现代模块布局，适合设计、咨询与独立工作室展示实力与案例',
    stack: 'Astro + Tailwind CSS',
    license: 'MIT',
    author: 'onWidget',
    copyrightNotice: 'Copyright (c) 2022-present onWidget (MIT License)',
    repoUrl: 'https://github.com/onwidget/astrowind',
    pages: ['首页', '服务项目', '精选案例', '关于我们', '联系咨询'],
    previewPalette: {
      background: '#FFFFFF',
      surface: '#F4F6FA',
      primary: '#1E3A8A',
      accent: '#2563EB',
      text: '#111827',
      mutedText: '#4B5563',
      mode: 'light',
    },
    previewLayout: {
      heroTitle: '专注小而美的长期主义设计与交付',
      heroSubtitle: '服务能力总览 · 客户案例证言 · 清晰合作步骤',
      heroCta: '预约免费初谈',
      navItems: ['首页', '服务', '案例', '关于', '联系'],
      sections: [
        { id: 'sec-features', kind: 'features', heading: '核心服务能力', summary: '三栏卡片说明服务范围与典型产出', itemCount: 3 },
        { id: 'sec-gallery', kind: 'gallery', heading: '代表项目案例', summary: '图文并茂展示过往交付成果与亮点', itemCount: 4 },
        { id: 'sec-testimonials', kind: 'testimonials', heading: '客户评价', summary: '真实合作反馈增强初次访客信任感', itemCount: 3 },
        { id: 'sec-contact', kind: 'contact', heading: '发起项目咨询', summary: '收集需求简述与联系方式的轻量表单', itemCount: 1 },
      ],
      footerText: '工作室地址、服务时间与隐私声明',
      supportsMobileStack: true,
    },
  },
  {
    id: 'astroship-product-showcase',
    name: '独立产品展示页',
    category: 'showcase',
    tagline: '高对比功能亮点与方案对照，适合独立软件、硬件或服务产品官网',
    stack: 'Astro + Tailwind CSS',
    license: 'MIT',
    author: 'Surjith S M',
    copyrightNotice: 'Copyright (c) 2023-present Surjith S M (MIT License)',
    repoUrl: 'https://github.com/surjithctly/astroship',
    pages: ['产品首页', '功能亮点', '方案与价格', '常见问题', '联系我们'],
    previewPalette: {
      background: '#F8FAFC',
      surface: '#FFFFFF',
      primary: '#0F172A',
      accent: '#0EA5E9',
      text: '#0F172A',
      mutedText: '#475569',
      mode: 'light',
    },
    previewLayout: {
      heroTitle: '一眼看懂产品价值，三步直达试用或咨询',
      heroSubtitle: '核心卖点拆解 · 场景截图演示 · 价格与常见问题',
      heroCta: '立即体验',
      navItems: ['功能', '价格', '常见问题', '联系'],
      sections: [
        { id: 'sec-features', kind: 'features', heading: '为什么选择我们', summary: '六大核心亮点图标卡片，一屏讲清差异化优势', itemCount: 6 },
        { id: 'sec-pricing', kind: 'pricing', heading: '透明方案对照', summary: '基础版与进阶版权益对比卡片', itemCount: 2 },
        { id: 'sec-contact', kind: 'contact', heading: '获取演示或咨询', summary: '留下邮箱与使用场景，接收回复', itemCount: 1 },
      ],
      footerText: '产品版权声明、更新日志与联系入口',
      supportsMobileStack: true,
    },
  },
  {
    id: 'studio-brand-minimal',
    name: '极简品牌形象官网',
    category: 'showcase',
    tagline: '克制优雅的留白与杂志感排版，适合主理人品牌、轻食空间与手作门店',
    stack: 'Astro + Tailwind CSS',
    license: 'Apache-2.0',
    author: 'AI Solo Studio Contributors',
    copyrightNotice: 'Copyright (c) 2026 AI Solo Studio Contributors (Apache-2.0 License)',
    repoUrl: 'https://github.com/luckyjamesriver/ai-solo-studio',
    pages: ['品牌首页', '品牌故事', '产品与空间', '门店与联系'],
    previewPalette: {
      background: '#FAF8F5',
      surface: '#F1ECE4',
      primary: '#2C241E',
      accent: '#9A6B4C',
      text: '#1F1A17',
      mutedText: '#6B5E54',
      mode: 'light',
    },
    previewLayout: {
      heroTitle: '以自然材质与慢节奏美学，呈现品牌独特气质',
      heroSubtitle: '品牌主张 · 精选产品陈列 · 线下空间指引',
      heroCta: '探索品牌故事',
      navItems: ['首页', '品牌故事', '精选系列', '联系我们'],
      sections: [
        { id: 'sec-about', kind: 'about', heading: '品牌起源与理念', summary: '图文叙述品牌初心、工艺细节与品质坚持', itemCount: 2 },
        { id: 'sec-gallery', kind: 'gallery', heading: '主打系列展示', summary: '柔和卡片展示核心单品与空间氛围', itemCount: 4 },
        { id: 'sec-contact', kind: 'contact', heading: '到访指引与合作留言', summary: '营业时间、位置说明与合作咨询表单', itemCount: 1 },
      ],
      footerText: '品牌名称、营业信息与合规声明',
      supportsMobileStack: true,
    },
  },
  {
    id: 'tailcast-launch-landing',
    name: '极光新品与活动落地页',
    category: 'landing',
    tagline: '强节奏单页叙事结构，适合新品首发、线下活动报名与专题宣传',
    stack: 'Astro + Tailwind CSS',
    license: 'MIT',
    author: 'matt765',
    copyrightNotice: 'Copyright (c) 2023-present matt765 (MIT License)',
    repoUrl: 'https://github.com/matt765/Tailcast',
    pages: ['主落地页', '活动议程与亮点', '报名留言'],
    previewPalette: {
      background: '#111827',
      surface: '#1F2937',
      primary: '#6366F1',
      accent: '#22D3EE',
      text: '#F9FAFB',
      mutedText: '#9CA3AF',
      mode: 'dark',
    },
    previewLayout: {
      heroTitle: '用聚焦单一行动按钮的高转化落地页，承接每一次推广流量',
      heroSubtitle: '核心价值主张 · 关键亮点拆解 · 立即报名/咨询',
      heroCta: '立即预约席位',
      navItems: ['亮点', '流程', '评价', '立即报名'],
      sections: [
        { id: 'sec-features', kind: 'features', heading: '四大核心看点', summary: '简洁卡片呈现访客最关心的收益点', itemCount: 4 },
        { id: 'sec-testimonials', kind: 'testimonials', heading: '往期参与者反馈', summary: '精选短评建立社会认同', itemCount: 3 },
        { id: 'sec-contact', kind: 'contact', heading: '提交报名与咨询', summary: '单屏轻量表单降低填写门槛', itemCount: 1 },
      ],
      footerText: '活动主办方信息与隐私保护说明',
      supportsMobileStack: true,
    },
  },
  {
    id: 'astropaper-editorial-blog',
    name: '极简图文博客与专栏',
    category: 'blog',
    tagline: '极致阅读排版与标签归档，适合独立写作者、知识分享与个人主页',
    stack: 'Astro + Tailwind CSS',
    license: 'MIT',
    author: 'Sat Naing',
    copyrightNotice: 'Copyright (c) 2022-present Sat Naing (MIT License)',
    repoUrl: 'https://github.com/satnaing/astro-paper',
    pages: ['首页精选', '文章列表', '文章详情', '标签归档', '关于作者'],
    previewPalette: {
      background: '#FDFBF7',
      surface: '#F3EFE6',
      primary: '#1E293B',
      accent: '#C2410C',
      text: '#1C1917',
      mutedText: '#57534E',
      mode: 'light',
    },
    previewLayout: {
      heroTitle: '专注文字与思考的安静阅读空间',
      heroSubtitle: '精选置顶文章 · 主题标签分类 · 舒适无干扰阅读排版',
      heroCta: '开始阅读',
      navItems: ['文章', '标签', '关于', '联系'],
      sections: [
        { id: 'sec-articles', kind: 'articles', heading: '最新与精选文章', summary: '时间线式文章摘要，附带阅读时长与标签', itemCount: 5 },
        { id: 'sec-about', kind: 'about', heading: '关于作者与订阅说明', summary: '作者简介、写作主题与交流方式', itemCount: 1 },
      ],
      footerText: '作者版权声明与文章归档导航',
      supportsMobileStack: true,
    },
  },
]);

function isSafeHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

function assertPreviewStringsSafe(label: string, values: readonly string[], errors: string[]): void {
  for (const val of values) {
    if (UNSAFE_PREVIEW_RE.test(val)) {
      errors.push(`${label} 包含不安全的脚本或外链引用：${val.slice(0, 60)}`);
    }
  }
}

/**
 * 校验开源模板目录不变量：
 * 1) 仅允许 MIT 或 Apache-2.0 许可；
 * 2) 不得缺少原作者、版权署名或有效 HTTPS 仓库地址；
 * 3) 模板 ID 唯一且格式合法；
 * 4) 静态预览结构数据不得包含外链脚本或内联脚本。
 */
export function validateTemplateCatalog(
  catalog: readonly NoviceTemplate[] = NOVICE_TEMPLATE_CATALOG,
): TemplateCatalogValidationResult {
  const errors: string[] = [];
  if (!Array.isArray(catalog) || catalog.length === 0) {
    return { ok: false, errors: ['模板目录为空'] };
  }
  const seenIds = new Set<string>();
  for (const tpl of catalog) {
    const label = `模板(${tpl?.id || '未知'})`;
    if (!tpl || typeof tpl !== 'object') {
      errors.push('存在无效模板条目');
      continue;
    }
    if (!TEMPLATE_ID_RE.test(tpl.id)) {
      errors.push(`${label} 的 id 格式非法`);
    } else if (seenIds.has(tpl.id)) {
      errors.push(`${label} 的 id 重复`);
    } else {
      seenIds.add(tpl.id);
    }
    if (!tpl.name?.trim()) errors.push(`${label} 缺少名称`);
    if (!tpl.tagline?.trim()) errors.push(`${label} 缺少简介`);
    if (!tpl.stack?.trim()) errors.push(`${label} 缺少技术栈说明`);
    if (!ALLOWED_TEMPLATE_LICENSES.includes(tpl.license)) {
      errors.push(`${label} 许可证不合规（${String(tpl.license)}），仅允许 MIT 或 Apache-2.0`);
    }
    if (!tpl.author?.trim()) errors.push(`${label} 缺少原作者署名`);
    if (!tpl.copyrightNotice?.trim() || !/(?:copyright|©)/i.test(tpl.copyrightNotice)) {
      errors.push(`${label} 缺少规范版权声明`);
    }
    if (!tpl.repoUrl?.trim() || !isSafeHttpsUrl(tpl.repoUrl)) {
      errors.push(`${label} 缺少有效的 https:// 仓库地址`);
    }
    if (!Array.isArray(tpl.pages) || tpl.pages.length === 0 || tpl.pages.some((p: string) => !p?.trim())) {
      errors.push(`${label} 缺少有效页面清单`);
    }
    const pal = tpl.previewPalette;
    if (!pal || (pal.mode !== 'light' && pal.mode !== 'dark')) {
      errors.push(`${label} 缺少有效预览配色模式`);
    } else {
      for (const [k, hex] of Object.entries({
        background: pal.background,
        surface: pal.surface,
        primary: pal.primary,
        accent: pal.accent,
        text: pal.text,
        mutedText: pal.mutedText,
      })) {
        if (!HEX_COLOR_RE.test(hex)) {
          errors.push(`${label} 配色字段 ${k} 不是合法的 6 位十六进制色值`);
        }
      }
    }
    const layout = tpl.previewLayout;
    if (!layout || !layout.heroTitle?.trim() || !layout.heroCta?.trim() || layout.supportsMobileStack !== true) {
      errors.push(`${label} 缺少完整静态预览布局数据`);
    } else if (!Array.isArray(layout.sections) || layout.sections.length === 0) {
      errors.push(`${label} 静态预览布局至少需要 1 个内容区块`);
    } else {
      assertPreviewStringsSafe(
        `${label}.previewLayout`,
        [
          layout.heroTitle,
          layout.heroSubtitle,
          layout.heroCta,
          layout.footerText,
          ...layout.navItems,
          ...layout.sections.flatMap((s: TemplatePreviewSection) => [s.heading, s.summary]),
        ],
        errors,
      );
    }
  }
  return { ok: errors.length === 0, errors };
}

export function assertValidTemplateCatalog(
  catalog: readonly NoviceTemplate[] = NOVICE_TEMPLATE_CATALOG,
): void {
  const res = validateTemplateCatalog(catalog);
  if (!res.ok) {
    throw new Error(`开源模板目录校验失败：${res.errors.join('；')}`);
  }
}

export function listNoviceTemplates(): NoviceTemplate[] {
  assertValidTemplateCatalog(NOVICE_TEMPLATE_CATALOG);
  return NOVICE_TEMPLATE_CATALOG.map((tpl) => ({
    ...tpl,
    pages: [...tpl.pages],
    previewPalette: { ...tpl.previewPalette },
    previewLayout: {
      ...tpl.previewLayout,
      navItems: [...tpl.previewLayout.navItems],
      sections: tpl.previewLayout.sections.map((s) => ({ ...s })),
    },
  }));
}

export function findNoviceTemplate(id: string | null | undefined): NoviceTemplate | null {
  if (!id || typeof id !== 'string') return null;
  const hit = NOVICE_TEMPLATE_CATALOG.find((t) => t.id === id);
  if (!hit) return null;
  return {
    ...hit,
    pages: [...hit.pages],
    previewPalette: { ...hit.previewPalette },
    previewLayout: {
      ...hit.previewLayout,
      navItems: [...hit.previewLayout.navItems],
      sections: hit.previewLayout.sections.map((s) => ({ ...s })),
    },
  };
}
