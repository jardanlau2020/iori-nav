// functions/lib/favorites-renderer.js
// 首页「快速访问」区块：按顶层分类分组，列出每个分类里排序最前的若干书签。
// 目的：首页除了分类入口之外，直接给出可点的常用书签，不必每次都多点一层。
// 只用 tailwind.min.css 里已存在的原子类，避免产物缺类导致样式丢失。

import { escapeHTML, sanitizeUrl } from './utils';

const CHIP_CLASS = 'inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium bg-secondary-100 text-primary-700 dark:bg-gray-700 dark:text-gray-200 hover:bg-gray-200 transition-colors';

/**
 * @param {Array<{cat: object, count: number, items: Array}>} groups
 * @param {number} totalSites
 * @returns {string}
 */
export function renderQuickAccess(groups, totalSites) {
  if (!Array.isArray(groups) || groups.length === 0) return '';

  const sections = groups.map(group => {
    const cat = group.cat;
    const name = escapeHTML(cat.catelog);
    const catHref = `?catalog=${encodeURIComponent(String(cat.id))}`;
    const chips = group.items.map(site => {
      const label = escapeHTML(site.name || '未命名');
      const href = sanitizeUrl(site.url);
      if (!href) {
        return `<span class="${CHIP_CLASS} opacity-60" title="未提供链接">${label}</span>`;
      }
      return `<a href="${escapeHTML(href)}" target="_blank" rel="noopener noreferrer" class="${CHIP_CLASS}" title="${label}" data-quick-link="1">${label}</a>`;
    }).join('');

    return `
      <div class="mb-4">
        <div class="flex items-center gap-2 mb-2">
          <a href="${catHref}" class="text-sm font-medium text-gray-800 dark:text-gray-200">${name}</a>
          <span class="text-xs text-gray-500 dark:text-gray-400">${group.count}</span>
          <a href="${catHref}" class="ml-auto text-xs text-primary-600 dark:text-primary-300">查看全部 →</a>
        </div>
        <div class="flex flex-wrap gap-2">${chips}</div>
      </div>`;
  }).join('');

  return `
    <div id="homeQuickAccess" class="mt-8">
      <div class="flex items-center justify-between mb-3">
        <h2 class="text-base font-semibold text-gray-900 dark:text-gray-100">快速访问 · 按分类</h2>
        <a href="?catalog=all" class="text-xs text-primary-600 dark:text-primary-300">全部 ${totalSites} 个书签 →</a>
      </div>
      ${sections}
    </div>`;
}

/**
 * 前端「最近访问」占位容器：由 public/js/home-favorites.js 填充。
 * 独立容器，保证 SSR 缓存与用户本地记录互不影响。
 */
export function renderRecentShell() {
  return '<div id="homeRecent" class="mt-8 hidden"></div>';
}
