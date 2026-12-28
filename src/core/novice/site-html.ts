export interface SiteElement {
  tag: string;
  attrs: Map<string, string>;
  spans: Map<string, [number, number]>;
  start: number;
  openEnd: number;
  close: number;
  end: number;
  parent?: SiteElement;
  disabled: boolean;
  disabledByParent: boolean;
  firstLegend?: SiteElement;
}

// 自检脚本也嵌入这个纯函数，保持独立运行，不依赖宿主模块。
export function scanSiteHtml(html: string) {
  const elements: SiteElement[] = [];
  const stack: SiteElement[] = [];
  const token = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-z][\w:-]*)(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>/i;
  let cursor = 0;
  let templateDepth = 0;
  while (cursor < html.length) {
    const match = html.slice(cursor).match(token);
    if (!match) break;
    const start = cursor + match.index!;
    cursor = start + match[0].length;
    if (!match[2]) continue;
    const tag = match[2].toLowerCase();
    if (match[1]) {
      if (templateDepth) {
        if (tag === 'template') templateDepth--;
        continue;
      }
      let i = stack.length - 1;
      while (i >= 0 && stack[i]!.tag !== tag) i--;
      if (i >= 0) {
        const node = stack[i]!;
        node.close = start;
        node.end = cursor;
        stack.length = i;
      }
      continue;
    }
    if (tag === 'template') { templateDepth++; continue; }
    const openEnd = cursor;
    let close = -1;
    if (/^(script|style|textarea|title|xmp|iframe|noembed|noframes)$/.test(tag)) {
      const end = html.slice(cursor).match(new RegExp('</' + tag + '\\s*>', 'i'));
      if (!end) throw new Error('HTML 缺少结束标签：' + tag);
      close = cursor + end.index!;
      cursor = close + end[0].length;
    }
    if (templateDepth) continue;
    const parent = stack.at(-1);
    const node: SiteElement = {
      tag, attrs: new Map(), spans: new Map(), start, openEnd,
      close, end: close < 0 ? -1 : cursor, parent, disabled: false, disabledByParent: !!parent?.disabled,
    };
    if (tag === 'legend' && parent?.tag === 'fieldset' && !parent.firstLegend) {
      parent.firstLegend = node;
      node.disabledByParent = parent.disabledByParent;
    }
    const offset = start + 1 + tag.length;
    for (const a of match[3]!.matchAll(/\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      const key = a[1]!.toLowerCase();
      if (node.attrs.has(key)) throw new Error('HTML 属性重复：' + key);
      node.attrs.set(key, a[2] ?? a[3] ?? a[4] ?? '');
      node.spans.set(key, [offset + a.index, offset + a.index + a[0].length]);
    }
    node.disabled = node.disabledByParent ||
      (/^(fieldset|input|textarea|button|select)$/.test(tag) && node.attrs.has('disabled'));
    elements.push(node);
    if (/^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(tag)) {
      node.close = node.end = node.openEnd;
    } else if (close < 0) stack.push(node);
  }
  function unique(label: string, matches: SiteElement[], tag?: string) {
    const el = matches[0];
    if (matches.length > 1 || (el && ((tag && el.tag !== tag) || el.end < 0))) {
      throw new Error('站点节点重复、类型不符或未闭合：' + label);
    }
    return el;
  }
  const byId = (id: string, tag?: string) => unique(id, elements.filter(e => e.attrs.get('id') === id), tag);
  const banner = unique('honesty-banner', elements.filter(e =>
    e.tag === 'aside' && e.attrs.get('class')?.split(/\s+/).includes('honesty-banner')));
  const contact = byId('contact-section', 'section');
  const form = byId('studio-contact-form', 'form');
  function checkForm(enabled: boolean) {
    if (enabled !== !!form) throw new Error(enabled ? '缺少在线留言表单' : '已关闭留言但仍有在线留言表单');
    if (form && contact && (form.start < contact.openEnd || form.end > contact.close)) {
      throw new Error('留言表单不在联系区内');
    }
  }
  return { elements, banner, contact, form, byId, checkForm };
}

export type HtmlEdit = [start: number, end: number, text: string];

export function editHtml(source: string, edits: HtmlEdit[]) {
  let limit = source.length;
  for (const [start, end, text] of edits.sort((a, b) => b[0] - a[0])) {
    if (start < 0 || end < start || end > limit) throw new Error('站点受管节点范围冲突。');
    source = source.slice(0, start) + text + source.slice(end);
    limit = start;
  }
  return source;
}
