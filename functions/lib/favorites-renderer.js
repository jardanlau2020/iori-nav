// functions/lib/favorites-renderer.js
// 首页「常用」区块：按固定清单（functions/constants.js 的 HOME_PINNED，或 D1 settings 的
// home_pinned 覆盖值）渲染书签，组顺序与组内顺序都按清单，不再按分类或 sort_order 取数。
// 背景可能是花哨的自定义壁纸，所以整块必须是不透明底板 + 明确分组线，
// 半透明会让文字糊在壁纸花纹上。只用 tailwind.min.css 里已存在的原子类。
//
// 图标：走同源 /i/<host>（functions/i/[[path]].js 代理 + 边缘缓存）。
// 图标样式用一次性 <style> 块下发，避免几十个 chip 各自重复一大串内联样式。

import { escapeHTML, sanitizeUrl } from './utils';

const SHELL_CLASS = 'mt-8 rounded-2xl border border-primary-100 bg-white shadow-lg p-4 sm:p-6 dark:bg-gray-800 dark:border-gray-700';
const CHIP_CLASS = 'inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium bg-primary-50 border border-primary-200 text-gray-800 dark:bg-gray-700 dark:border-gray-600 dark:text-gray-200';
const LINK_CLASS = 'text-xs text-primary-600 dark:text-primary-300';
const GROUP_TITLE_CLASS = 'text-sm font-semibold text-gray-900 dark:text-gray-100';
const GROUP_SPLIT_CLASS = 'border-b border-primary-100 dark:border-gray-700 pb-2 mb-3';

// 图标尺寸/圆角/占位底色集中在这里。图标本身由 /i/<host> 提供，
// 上游全挂时该端点自己返回字母图，所以 img 不需要 onerror 之外的回退层。
// .iori-qa / .iori-qa-t 保证 375px 窄屏下超长书签名不会把页面撑出横向滚动。
const ICON_STYLE_BLOCK = '<style>'
  + '.iori-qi{width:16px;height:16px;margin-right:6px;flex:0 0 auto;border-radius:4px;'
  + 'object-fit:cover;background:#e5e7eb;box-shadow:inset 0 0 0 1px rgba(0,0,0,.06)}'
  + '.iori-qa{max-width:100%}'
  + '.iori-qa-t{min-width:0;overflow-wrap:anywhere;word-break:break-word}'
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
 * 渲染「常用」区块
 * @param {Array<{title: string, items: Array}>} groups 调用方已按清单顺序排好，items 已按组内顺序
 * @param {number} totalSites
 * @returns {string}
 */
export function renderQuickAccess(groups, totalSites) {
  if (!Array.isArray(groups) || groups.length === 0) return '';

  const sections = groups.map((group, index) => {
    const title = escapeHTML(group.title || '');
    const items = Array.isArray(group.items) ? group.items : [];
    const chips = items.map(site => {
      const label = escapeHTML(site.name || '未命名');
      const href = sanitizeUrl(site.url);
      const icon = iconMarkup(site);
      const inner = `${icon}<span class="iori-qa-t">${label}</span>`;
      if (!href) {
        return `<span class="${CHIP_CLASS} iori-qa opacity-60" title="未提供链接">${inner}</span>`;
      }
      return `<a href="${escapeHTML(href)}" target="_blank" rel="noopener noreferrer" class="${CHIP_CLASS} iori-qa" title="${label}" data-quick-link="1">${inner}</a>`;
    }).join('');

    const groupClass = index === groups.length - 1 ? 'mb-3' : GROUP_SPLIT_CLASS;
    return `
      <div class="${groupClass}">
        <div class="flex items-center gap-2 mb-2">
          <span class="${GROUP_TITLE_CLASS}">${title}</span>
          <span class="text-xs text-gray-500 dark:text-gray-400">${items.length}</span>
        </div>
        <div class="flex flex-wrap gap-2">${chips}</div>
      </div>`;
  }).join('');

  return `
    ${ICON_STYLE_BLOCK}
    <div id="homeQuickAccess" class="${SHELL_CLASS}">
      <div class="flex items-center justify-between mb-4">
        <h2 class="text-base font-semibold text-gray-900 dark:text-gray-100">常用</h2>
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
