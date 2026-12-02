// functions/lib/catalog-renderer.js
// 首页分类入口 / 分类页 面包屑 / 子分类 / 分页 渲染
// 目的：首页不再铺全部站点卡片，改为 12 个顶层分类入口；分类页按分类渲染并按需分页

import { escapeHTML } from './utils';

const ICON_FOLDER = '<svg class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.6"><path stroke-linecap="round" stroke-linejoin="round" d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z"/></svg>';

// 分类卡图标：取该分类（含子分类）下前 4 个书签域名，拼成 2×2 的 favicon 方块。
// 图标由同源 /i/<host> 提供（functions/i/[[path]].js），全部失败时端点自己回字母图。
// 样式只下发一次，避免 8 张卡重复内联样式。
const CATEGORY_ICON_STYLE = '<style>'
  + '.iori-cg{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;gap:2px;'
  + 'width:44px;height:44px;padding:2px;flex:0 0 auto;border-radius:12px;background:#eef2f7;'
  + 'box-shadow:inset 0 0 0 1px rgba(0,0,0,.06);overflow:hidden}'
  + '.iori-cg.is-one{grid-template-columns:1fr;grid-template-rows:1fr}'
  + '.iori-cg.is-two{grid-template-columns:1fr 1fr;grid-template-rows:1fr}'
  + '.iori-cgi{width:100%;height:100%;min-width:0;min-height:0;object-fit:cover;border-radius:4px;'
  + 'background:#e5e7eb;display:block}'
  + '.iori-cgi-empty{background:#dfe6ef}'
  + '</style>';

/**
 * 分类卡图标方块
 * @param {string[]} hosts - 该分类下前几个书签域名
 * @returns {string}
 */
function buildCategoryIcon(hosts) {
  const count = hosts.length;
  const cls = count === 1 ? 'iori-cg is-one' : (count === 2 ? 'iori-cg is-two' : 'iori-cg');
  const imgs = hosts.map(host => {
    const src = escapeHTML(`/i/${encodeURIComponent(host)}`);
    return `<img class="iori-cgi" src="${src}" alt="" width="20" height="20" loading="lazy" decoding="async"`
      + ` onerror="this.remove()">`;
  }).join('');
  // 3 个图标时补一个空位，保持 2×2 网格不塌陷
  const filler = count === 3 ? '<span class="iori-cgi iori-cgi-empty"></span>' : '';
  return `<span class="${cls}" aria-hidden="true">${imgs}${filler}</span>`;
}

/**
 * 首页分类入口卡片
 * @param {Array} cats - 顶层分类数组（含 children）
 * @param {Map} counts - categoryId -> 该分类含子分类的站点数
 * @param {object} options - { isCustomWallpaper }
 * @returns {string}
 */
export function renderCategoryCards(cats, counts, options = {}) {
  if (!cats || cats.length === 0) return '';
  const isCustomWallpaper = Boolean(options.isCustomWallpaper);
  const iconHosts = options.iconHosts instanceof Map ? options.iconHosts : new Map();

  // 自定义壁纸时不再用半透明白（文字会糊在壁纸花纹上），统一不透明底
  const cardBase = isCustomWallpaper
    ? 'group relative flex flex-col justify-between h-full rounded-2xl border border-white/60 bg-white shadow-sm hover:shadow-md hover:-translate-y-0.5 transition-all duration-300 p-5 dark:bg-gray-800 dark:border-gray-700'
    : 'group relative flex flex-col justify-between h-full rounded-2xl border border-primary-100/70 bg-white shadow-sm hover:shadow-md hover:-translate-y-0.5 transition-all duration-300 p-5 dark:bg-gray-800 dark:border-gray-700';

  const hasAnyIcon = cats.some(cat => (iconHosts.get(cat.id) || []).length > 0);

  const cards = cats.map(cat => {
    const name = escapeHTML(cat.catelog);
    const siteCount = counts.get(cat.id) || 0;
    const childCount = (cat.children || []).length;
    const meta = childCount > 0 ? `${siteCount} 个书签 · ${childCount} 个子分类` : `${siteCount} 个书签`;
    const initial = escapeHTML(String(cat.catelog || '?').trim().slice(0, 1).toUpperCase());
    const hosts = iconHosts.get(cat.id) || [];

    const iconHtml = hosts.length > 0
      ? buildCategoryIcon(hosts)
      : `<span class="flex-shrink-0 w-11 h-11 rounded-xl bg-primary-50 text-primary-600 dark:bg-gray-700 dark:text-primary-300 flex items-center justify-center font-semibold text-lg">${initial}</span>`;

    return `
      <a href="?catalog=${encodeURIComponent(String(cat.id))}" data-id="${cat.id}"
         class="category-card ${cardBase}" aria-label="${name}，${siteCount} 个书签">
        <div class="flex items-start gap-3">
          ${iconHtml}
          <div class="min-w-0">
            <h3 class="text-base font-medium text-gray-900 dark:text-gray-100 truncate" title="${name}">${name}</h3>
            <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">${meta}</p>
          </div>
        </div>
        <span class="mt-4 inline-flex items-center text-xs font-medium text-primary-600 dark:text-primary-400 opacity-70 group-hover:opacity-100 transition-opacity">
          <span class="category-label-text hidden">${name}</span>
          进入分类
          <svg class="h-3.5 w-3.5 ml-1" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>
        </span>
      </a>`;
  }).join('');

  return (hasAnyIcon ? CATEGORY_ICON_STYLE : '') + cards;
}

/**
 * 面包屑：全部 → 顶层 → 二级 → 三级（末级不可点）
 * @param {Map} categoryMap - id -> category
 * @param {number} currentId
 * @returns {string}
 */
export function renderBreadcrumb(categoryMap, currentId) {
  const chain = [];
  let node = categoryMap.get(currentId);
  let guard = 0;
  while (node && guard < 12) {
    chain.unshift(node);
    node = node.parent_id ? categoryMap.get(node.parent_id) : null;
    guard += 1;
  }

  const items = [`<a href="/" data-hard-nav="1" class="text-gray-500 hover:text-primary-600 dark:text-gray-400 dark:hover:text-primary-400">全部分类</a>`];
  chain.forEach((cat, index) => {
    const name = escapeHTML(cat.catelog);
    const isLast = index === chain.length - 1;
    items.push(isLast
      ? `<span class="text-gray-900 dark:text-gray-100 font-medium" aria-current="page">${name}</span>`
      : `<a href="?catalog=${encodeURIComponent(String(cat.id))}" data-hard-nav="1" class="text-gray-500 hover:text-primary-600 dark:text-gray-400 dark:hover:text-primary-400">${name}</a>`);
  });

  return `
    <nav class="col-span-full flex flex-wrap items-center gap-1.5 text-sm mb-1" aria-label="面包屑">
      ${items.join('<span class="text-gray-300 dark:text-gray-600">/</span>')}
    </nav>`;
}

/**
 * 子分类导航 chips（只列直接下级）
 */
export function renderSubcategoryChips(category, counts, currentId) {
  const children = (category && category.children) ? category.children : [];
  if (children.length === 0) return '';
  const parentLink = category.parent_id
    ? `<a href="?catalog=${encodeURIComponent(String(category.parent_id))}" data-hard-nav="1" class="chip">↑ 上级</a>`
    : '';

  const chips = children.map(child => {
    const name = escapeHTML(child.catelog);
    const n = counts.get(child.id) || 0;
    return `<a href="?catalog=${encodeURIComponent(String(child.id))}" data-hard-nav="1" data-id="${child.id}"
      class="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium bg-secondary-100 text-primary-700 hover:bg-secondary-200 dark:bg-gray-700 dark:text-gray-200 dark:hover:bg-gray-600 transition-colors"
      >${name}<span class="opacity-60">${n}</span></a>`;
  }).join('');

  return `
    <div class="col-span-full flex flex-wrap items-center gap-2 mt-1 mb-2">
      ${parentLink}
      ${chips}
    </div>`;
}

/**
 * 分页控件
 * @param {number|null} catalogId - null 表示全部
 * @param {number} currentPage
 * @param {number} totalPages
 */
export function renderPager(catalogId, currentPage, totalPages) {
  if (totalPages <= 1) return '';
  const base = catalogId === null ? '?catalog=all' : `?catalog=${encodeURIComponent(String(catalogId))}`;
  const href = (p) => `${base}&page=${p}`;

  const pages = new Set([1, totalPages, currentPage - 1, currentPage, currentPage + 1]);
  const list = Array.from(pages).filter(p => p >= 1 && p <= totalPages).sort((a, b) => a - b);

  let parts = [];
  let last = 0;
  list.forEach(p => {
    if (p - last > 1) parts.push('<span class="px-1 text-gray-400">…</span>');
    parts.push(p === currentPage
      ? `<span class="px-3 py-1.5 rounded-lg bg-primary-600 text-white text-sm font-medium" aria-current="page">${p}</span>`
      : `<a href="${href(p)}" data-hard-nav="1" class="px-3 py-1.5 rounded-lg bg-white border border-primary-100 text-sm text-gray-700 hover:bg-gray-50 dark:bg-gray-800 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-700">${p}</a>`);
    last = p;
  });

  const prev = currentPage > 1
    ? `<a href="${href(currentPage - 1)}" data-hard-nav="1" class="px-3 py-1.5 rounded-lg bg-white border border-primary-100 text-sm text-gray-700 hover:bg-gray-50 dark:bg-gray-800 dark:border-gray-700 dark:text-gray-200">上一页</a>`
    : '<span class="px-3 py-1.5 rounded-lg bg-gray-100 text-sm text-gray-400 dark:bg-gray-800/50 dark:text-gray-600">上一页</span>';
  const next = currentPage < totalPages
    ? `<a href="${href(currentPage + 1)}" data-hard-nav="1" class="px-3 py-1.5 rounded-lg bg-white border border-primary-100 text-sm text-gray-700 hover:bg-gray-50 dark:bg-gray-800 dark:border-gray-700 dark:text-gray-200">下一页</a>`
    : '<span class="px-3 py-1.5 rounded-lg bg-gray-100 text-sm text-gray-400 dark:bg-gray-800/50 dark:text-gray-600">下一页</span>';

  return `
    <nav class="col-span-full flex flex-wrap items-center justify-center gap-2 mt-6" aria-label="分页">
      ${prev}${parts.join('')}${next}
    </nav>`;
}
