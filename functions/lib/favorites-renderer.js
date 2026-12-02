// functions/lib/favorites-renderer.js
// 首页「快速访问」区块：按顶层分类分组，列出每个分类里排序最前的若干书签。
// 目的：首页除了分类入口之外，直接给出可点的常用书签，不必每次都多点一层。
// 背景可能是花哨的自定义壁纸，所以整块必须是不透明底板 + 明确分组线，
// 半透明会让文字糊在壁纸花纹上。只用 tailwind.min.css 里已存在的原子类。
//
// 图标：走同源 /i/<host>（functions/i/[[path]].js 代理 + 边缘缓存）。
// 图标样式用一次性 <style> 块下发，避免 50+ 个 chip 各自重复一大串内联样式。

import { escapeHTML, sanitizeUrl } from './utils';

const SHELL_CLASS = 'mt-8 rounded-2xl border border-primary-100 bg-white shadow-lg p-4 sm:p-6 dark:bg-gray-800 dark:border-gray-700';
const CHIP_CLASS = 'inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium bg-primary-50 border border-primary-200 text-gray-800 dark:bg-gray-700 dark:border-gray-600 dark:text-gray-200';
const LINK_CLASS = 'text-xs text-primary-600 dark:text-primary-300';
const GROUP_TITLE_CLASS = 'text-sm font-semibold text-gray-900 dark:text-gray-100';
const GROUP_SPLIT_CLASS = 'border-b border-primary-100 dark:border-gray-700 pb-2 mb-3';

// 图标尺寸/圆角/占位底色集中在这里。图标本身由 /i/<host> 提供，
// 上游全挂时该端点自己返回字母图，所以 img 不需要 onerror 之外的回退层。
const ICON_STYLE_BLOCK = '<style>'
  + '.iori-qi{width:16px;height:16px;margin-right:6px;flex:0 0 auto;border-radius:4px;'
  + 'object-fit:cover;background:#e5e7eb;box-shadow:inset 0 0 0 1px rgba(0,0,0,.06)}'
  + '</style>';

/**
 * 从书签 URL 取 host，取不到返回空串
 * @param {string} url
 * @returns {string}
 */
function hostOf(url) {
  const safe = sanitizeUrl(url || '');
  if (!safe) return '';
  try {
    return new URL(safe).host.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * 书签图标标记
 * @param {object} site
 * @returns {string} host 不可用时返回空串，调用方直接省略图标
 */
function iconMarkup(site) {
  const host = hostOf(site && site.url);
  if (!host) return '';
  const src = escapeHTML(`/i/${encodeURIComponent(host)}`);
  return `<img src="${src}" alt="" width="16" height="16" loading="lazy" decoding="async"`
    + ` class="iori-qi" onerror="this.remove()">`;
}

/**
 * @param {Array<{cat: object, count: number, items: Array}>} groups
 * @param {number} totalSites
 * @returns {string}
 */
export function renderQuickAccess(groups, totalSites) {
  if (!Array.isArray(groups) || groups.length === 0) return '';

  const sections = groups.map((group, index) => {
    const cat = group.cat;
    const name = escapeHTML(cat.catelog);
    const catHref = `?catalog=${encodeURIComponent(String(cat.id))}`;
    const chips = group.items.map(site => {
      const label = escapeHTML(site.name || '未命名');
      const href = sanitizeUrl(site.url);
      const icon = iconMarkup(site);
      if (!href) {
        return `<span class="${CHIP_CLASS} opacity-60" title="未提供链接">${icon}${label}</span>`;
      }
      return `<a href="${escapeHTML(href)}" target="_blank" rel="noopener noreferrer" class="${CHIP_CLASS}" title="${label}" data-quick-link="1">${icon}${label}</a>`;
    }).join('');

    const groupClass = index === groups.length - 1 ? 'mb-3' : GROUP_SPLIT_CLASS;
    return `
      <div class="${groupClass}">
        <div class="flex items-center gap-2 mb-2">
          <a href="${catHref}" class="${GROUP_TITLE_CLASS}">${name}</a>
          <span class="text-xs text-gray-500 dark:text-gray-400">${group.count}</span>
          <a href="${catHref}" class="ml-auto ${LINK_CLASS}">查看全部 →</a>
        </div>
        <div class="flex flex-wrap gap-2">${chips}</div>
      </div>`;
  }).join('');

  return `
    ${ICON_STYLE_BLOCK}
    <div id="homeQuickAccess" class="${SHELL_CLASS}">
      <div class="flex items-center justify-between mb-4">
        <h2 class="text-base font-semibold text-gray-900 dark:text-gray-100">快速访问 · 按分类</h2>
        <a href="?catalog=all" class="${LINK_CLASS}">全部 ${totalSites} 个书签 →</a>
      </div>
      ${sections}
    </div>`;
}

/**
 * 前端「最近访问」占位容器：由 public/js/home-favorites.js 填充。
 * 独立容器，保证 SSR 缓存与用户本地记录互不影响。
 */
export function renderRecentShell() {
  return `<div id="homeRecent" class="${SHELL_CLASS} hidden"></div>`;
}

/**
 * 图标标记的独立导出：前端渲染复用时保持同一套视觉。
 * @param {{name?: string, url?: string}} site
 * @returns {string}
 */
export function renderSiteIcon(site) {
  return iconMarkup(site || {});
}
