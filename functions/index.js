// functions/index.js
import { isAdminAuthenticated, getHomeCacheKey, clearHomeCacheDirtyIfValue, markHomeCacheDirty, getHomeCacheDirtyValue, getGraphCacheGeneration, writeHomeCacheIfUnchanged } from './_middleware';
import { FONT_MAP, HOME_PINNED } from './constants';
import { escapeHTML, sanitizeUrl, normalizeSortOrder, getStyleStr, sanitizeStyleColor } from './lib/utils';
import { getSettingsKeys, parseSettings } from './lib/settings-parser';
import { renderHorizontalMenu, renderVerticalMenu } from './lib/menu-renderer';
import { renderSiteCards, renderEmptyState } from './lib/card-renderer';
import { renderCategoryCards, renderBreadcrumb, renderSubcategoryChips, renderPager } from './lib/catalog-renderer';
import { renderQuickAccess, renderRecentShell } from './lib/favorites-renderer';
import { buildCardHydrationState } from './lib/card-model';
import { ensureSchemaReady } from './lib/schema-migration';
import { resolveWallpaperUrl } from './lib/wallpaper-defaults';

// 模板内容在 Worker 运行时实例生命周期内不变（部署会替换实例），缓存避免每次 MISS 重复 ASSETS.fetch
let cachedTemplateHtml = null;
async function getTemplateHtml(env, requestUrl) {
  if (cachedTemplateHtml !== null) return cachedTemplateHtml;
  const res = await env.ASSETS.fetch(new URL('/index.html', requestUrl));
  cachedTemplateHtml = await res.text();
  return cachedTemplateHtml;
}

// 首页「常用」清单：默认取常量 HOME_PINNED，可被 D1 settings 的 home_pinned 覆盖。
// 覆盖值为同结构 JSON（[{ title, ids: [] }]）；解析失败或结构不合法时回退常量，
// 保证首页永远有内容可渲染，不会因为一条设置写坏而空白。
const HOME_PINNED_SETTING_KEY = 'home_pinned';

function normalizePinnedPlan(raw) {
  if (!Array.isArray(raw)) return null;
  const plan = [];
  for (const group of raw) {
    if (!group || typeof group !== 'object') return null;
    const title = typeof group.title === 'string' ? group.title.trim() : '';
    if (!title) return null;
    if (!Array.isArray(group.ids)) return null;
    const ids = group.ids
      .map(value => Number(value))
      .filter(value => Number.isInteger(value) && value > 0);
    if (ids.length === 0) return null;
    plan.push({ title, ids });
  }
  return plan.length > 0 ? plan : null;
}

async function resolveHomePinned(env) {
  try {
    const row = await env.NAV_DB.prepare('SELECT value FROM settings WHERE key = ?')
      .bind(HOME_PINNED_SETTING_KEY)
      .first();
    const value = row && row.value;
    if (typeof value === 'string' && value.trim()) {
      const plan = normalizePinnedPlan(JSON.parse(value));
      if (plan) return plan;
      console.warn('home_pinned 结构不合法，回退 HOME_PINNED 常量');
    }
  } catch (e) {
    console.warn('home_pinned 读取失败，回退 HOME_PINNED 常量:', e && e.message);
  }
  return HOME_PINNED;
}

function getThemeClasses(isCustomWallpaper) {
  return isCustomWallpaper ? {
    headerClass: 'bg-transparent border-none shadow-none transition-colors duration-300',
    containerClass: 'rounded-2xl',
    titleColorClass: 'text-gray-900 dark:text-gray-100',
    subTextColorClass: 'text-gray-600 dark:text-gray-300',
    searchInputClass: 'bg-white/90 backdrop-blur border border-gray-200 text-gray-800 placeholder-gray-400 focus:ring-primary-200 focus:border-primary-400 focus:bg-white dark:bg-gray-800/90 dark:border-gray-600 dark:text-gray-200 dark:focus:bg-gray-800',
    searchIconClass: 'text-gray-400 dark:text-gray-500',
  } : {
    headerClass: 'bg-primary-700 text-white border-b border-primary-600 shadow-sm dark:bg-gray-900 dark:border-gray-800',
    containerClass: 'rounded-2xl border border-primary-100/60 bg-white/80 backdrop-blur-sm shadow-sm dark:bg-gray-800/80 dark:border-gray-700',
    titleColorClass: 'text-white',
    subTextColorClass: 'text-primary-100/90 dark:text-gray-400',
    searchInputClass: 'bg-white/15 text-white placeholder-primary-200 focus:ring-white/30 focus:bg-white/20 border-none dark:bg-gray-800/50 dark:text-gray-200 dark:placeholder-gray-500',
    searchIconClass: 'text-primary-200 dark:text-gray-500',
  };
}

function normalizeCssPixelValue(value, fallback) {
  const normalized = String(value ?? '').trim().replace(/[^0-9]/g, '');
  if (normalized === '') return String(fallback);
  return normalized;
}

export async function onRequest(context) {
  const { request, env } = context;

  const isAuthenticated = await isAdminAuthenticated(request, env);
  const includePrivate = isAuthenticated ? 1 : 0;

  // === 1. 缓存检查 ===
  const url = new URL(request.url);
  const isHomePage = url.pathname === '/' && !url.search;
  const cacheScope = isAuthenticated ? 'private' : 'public';
  const cookies = request.headers.get('Cookie') || '';
  // 旧版本用这两个 cookie 让前端触发一次缓存刷新，现在没有任何写入路径了；
  // 保留读取分支只为清掉老浏览器里残留的值，可以随下次大版本一起移除。
  const hasLegacyStaleCookie = cookies.includes('iori_cache_stale=1');
  const hasPublicStaleCookie = hasLegacyStaleCookie || cookies.includes('iori_cache_public_stale=1');
  const hasPrivateStaleCookie = hasLegacyStaleCookie || cookies.includes('iori_cache_private_stale=1');
  let shouldClearCookie = false;
  let cacheDirty = false;
  let cacheDirtyValue = null;
  let cacheGeneration = null;

  if (isHomePage) {
    if (isAuthenticated && (hasPublicStaleCookie || hasPrivateStaleCookie)) {
      if (hasPublicStaleCookie && hasPrivateStaleCookie) {
        await markHomeCacheDirty(env, 'all');
      } else if (hasPublicStaleCookie) {
        await markHomeCacheDirty(env, 'public');
      } else {
        await markHomeCacheDirty(env, 'private');
      }
      shouldClearCookie = true;
    }

    // generation 来自 D1，必须在 schema 就绪后读取；KV 只保存按版本隔离的 HTML。
    // 不把 generation 放进 KV，否则冷缓存的负缓存会阻止立即读回新 token。
    let cachedHtml = null;
    try {
      [cacheDirtyValue, cacheGeneration] = await Promise.all([
        getHomeCacheDirtyValue(env, cacheScope),
        ensureSchemaReady(env).then(() => getGraphCacheGeneration(env)),
      ]);
      if (cacheGeneration !== null) {
        cachedHtml = await env.NAV_AUTH.get(getHomeCacheKey(cacheScope, cacheGeneration));
      }
    } catch (e) {
      // 任一读失败都走 MISS 且跳过回填，避免把未知版本或未知 dirty 状态当作 HIT。
      console.warn('Failed to read home cache:', e);
      cachedHtml = null;
      cacheDirtyValue = null;
      cacheGeneration = null;
    }
    cacheDirty = !!cacheDirtyValue;

    if (!cacheDirty && cachedHtml) {
      const response = new Response(cachedHtml, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': isAuthenticated ? 'private, no-store, max-age=0' : 'public, max-age=0, must-revalidate',
          'X-Cache': 'HIT',
        }
      });

      if (shouldClearCookie) {
        response.headers.append('Set-Cookie', 'iori_cache_stale=; Path=/; Max-Age=0; SameSite=Lax');
        response.headers.append('Set-Cookie', 'iori_cache_public_stale=; Path=/; Max-Age=0; SameSite=Lax');
        response.headers.append('Set-Cookie', 'iori_cache_private_stale=; Path=/; Max-Age=0; SameSite=Lax');
      }

      return response;
    }
  }

  // === 2. 并行执行数据库查询 + 模板获取 ===
  const categoryQuery = isAuthenticated
    ? 'SELECT id, catelog, sort_order, parent_id, is_private FROM category ORDER BY sort_order ASC, id ASC'
    : 'SELECT id, catelog, sort_order, parent_id FROM category WHERE is_private = 0 ORDER BY sort_order ASC, id ASC';

  const settingsKeys = getSettingsKeys();
  const settingsPlaceholders = settingsKeys.map(() => '?').join(',');
  // sort_order 仅用于 ORDER BY，不参与 SELECT（SQLite 允许）；前端不使用该字段
  const sitesQuery = `SELECT id, name, url, logo, desc, catelog_id, catelog_name
                      FROM sites WHERE (is_private = 0 OR ? = 1) ORDER BY sort_order ASC, create_time DESC`;

  // Settings 缓存：优先从 KV 读取，减少数据库查询
  const settingsCacheKey = 'settings_cache';
  const fetchSettings = async () => {
    try {
      const cached = await env.NAV_AUTH.get(settingsCacheKey, { type: 'json' });
      if (cached) return { results: cached, fromCache: true };
    } catch (e) {
      console.warn('Settings cache read failed:', e);
    }
    const result = await env.NAV_DB.prepare(`SELECT key, value FROM settings WHERE key IN (${settingsPlaceholders})`).bind(...settingsKeys).all();
    // 异步写入缓存，24h TTL；POST settings 时会主动清除（见 api/settings.js），
    // 较长 TTL 减少 D1 兜底查询次数
    if (result.results && env.NAV_AUTH) {
      context.waitUntil(env.NAV_AUTH.put(settingsCacheKey, JSON.stringify(result.results), { expirationTtl: 86400 }));
    }
    return result;
  };

  const [categoriesResult, settingsResult, sitesResult, templateHtml] = await Promise.all([
    env.NAV_DB.prepare(categoryQuery).all().catch(e => ({ results: [], error: e })),
    fetchSettings().catch(e => ({ results: [], error: e })),
    env.NAV_DB.prepare(sitesQuery).bind(includePrivate).all().catch(e => ({ results: [], error: e })),
    getTemplateHtml(env, request.url)
  ]);

  // === 3. 处理分类结果 — 构建分类树 ===
  let categories = categoriesResult.results || [];
  if (categoriesResult.error) console.error('Failed to fetch categories:', categoriesResult.error);

  const categoryMap = new Map();
  const categoryIdMap = new Map();
  const rootCategories = [];

  categories.forEach(cat => {
    cat.children = [];
    cat.sort_order = normalizeSortOrder(cat.sort_order);
    categoryMap.set(cat.id, cat);
    if (cat.catelog) categoryIdMap.set(cat.catelog, cat.id);
  });

  categories.forEach(cat => {
    if (cat.parent_id && categoryMap.has(cat.parent_id)) {
      categoryMap.get(cat.parent_id).children.push(cat);
    } else {
      rootCategories.push(cat);
    }
  });

  const sortCats = (cats) => {
    cats.sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
    cats.forEach(c => sortCats(c.children));
  };
  sortCats(rootCategories);

  // === 4. 解析设置 ===
  const S = parseSettings(settingsResult.results || settingsResult);

  // === 5. 处理站点结果 ===
  let allSites = sitesResult.results || [];
  if (sitesResult.error) return new Response(`Failed to fetch sites: ${sitesResult.error.message}`, { status: 500 });

  function resolveCatalogId(catalogValue, options = {}) {
    const value = String(catalogValue || '').trim();
    if (!value || value.toLowerCase() === 'all') return null;
    if (/^\d+$/.test(value)) {
      const id = Number(value);
      if (categoryMap.has(id)) return id;
    }
    return options.allowName && categoryIdMap.has(value) ? categoryIdMap.get(value) : null;
  }

  // === 6. 确定目标分类 / 视图模式 / 分页 ===
  // 视图模式：
  //   index  —— 首页无查询参数：只渲染顶层分类入口，不渲染任何站点卡片
  //   all    —— ?catalog=all：全部站点，按页分页
  //   catalog—— ?catalog=<id>：该分类（含全部下级）站点，按页分页
  const PAGE_SIZE = 60;
  const requestedCatalogValue = (url.searchParams.get('catalog') || '').trim();
  let requestedCatalogId = resolveCatalogId(requestedCatalogValue);
  const isCatalogIndexPage = requestedCatalogValue === '';

  // 共享首页缓存仅基于稳定的默认分类渲染，避免用户的 iori_last_category
  // 影响公共 KV HTML。记住上次分类的恢复逻辑仅在前端执行。
  // 注意：无 catalog 参数时首页固定走分类入口，不再套用 home_default_category。

  const catalogExists = requestedCatalogId !== null;
  let currentCatalogName = '';
  let targetCategoryIds = [];

  if (catalogExists) {
    const requestedCategory = categoryMap.get(requestedCatalogId);
    currentCatalogName = requestedCategory.catelog;
    // 收集自身 + 全部下级分类
    const stack = [requestedCatalogId];
    let guard = 0;
    while (stack.length > 0 && guard < 900) {
      const id = stack.pop();
      if (targetCategoryIds.includes(id)) continue;
      targetCategoryIds.push(id);
      const node = categoryMap.get(id);
      if (node && node.children) {
        node.children.forEach(child => stack.push(child.id));
      }
      guard += 1;
    }
  }

  const matchedSites = targetCategoryIds.length > 0
    ? allSites.filter(site => targetCategoryIds.includes(site.catelog_id))
    : allSites;

  // 每个分类的站点数（含全部下级）：用于首页分类卡片与子分类 chips
  const subtreeSiteCounts = new Map();
  allSites.forEach(site => {
    let node = categoryMap.get(site.catelog_id);
    let guard = 0;
    while (node && guard < 12) {
      subtreeSiteCounts.set(node.id, (subtreeSiteCounts.get(node.id) || 0) + 1);
      node = node.parent_id ? categoryMap.get(node.parent_id) : null;
      guard += 1;
    }
  });

  const totalPages = Math.max(1, Math.ceil(matchedSites.length / PAGE_SIZE));
  const requestedPageRaw = parseInt(url.searchParams.get('page') || '1', 10);
  const currentPage = Math.min(Math.max(Number.isFinite(requestedPageRaw) ? requestedPageRaw : 1, 1), totalPages);
  const pageSites = isCatalogIndexPage
    ? []
    : matchedSites.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const sites = pageSites;

  // === 7. 壁纸处理 ===
  // 自定义壁纸优先；留空时使用当前桌面卡片风格的默认壁纸
  const resolvedWallpaperUrl = resolveWallpaperUrl(S.layout_custom_wallpaper, S.layout_card_style);
  const isCustomWallpaper = Boolean(resolvedWallpaperUrl);
  const themeClass = isCustomWallpaper ? 'custom-wallpaper' : '';

  // === 8. 计算主题样式 ===
  const themeClasses = getThemeClasses(isCustomWallpaper);
  const { headerClass, containerClass, titleColorClass, subTextColorClass, searchInputClass, searchIconClass } = themeClasses;

  // === 9. 生成菜单 HTML ===
  // 顶部横向导航与侧边栏只放顶层分类：子分类不再平铺进导航，
  // 深层导航交给分类页的面包屑与子分类 chips。
  const topLevelOnly = rootCategories.map(cat => ({ ...cat, children: [] }));
  const activeRootCategory = catalogExists
    ? (() => {
      let node = categoryMap.get(requestedCatalogId);
      let guard = 0;
      while (node && node.parent_id && guard < 12) {
        node = categoryMap.get(node.parent_id);
        guard += 1;
      }
      return node ? node.catelog : '';
    })()
    : '';
  const allLinkActive = isCatalogIndexPage;
  const allLinkClass = allLinkActive ? 'active' : 'inactive';
  const allLinkActiveMarker = allLinkActive ? 'nav-item-active' : '';
  const horizontalAllLink = `
    <div class="menu-item-wrapper relative inline-block text-left">
      <a href="/" class="nav-btn ${allLinkClass} ${allLinkActiveMarker}">全部</a>
    </div>`;
  const horizontalCatalogMarkup = horizontalAllLink + renderHorizontalMenu(topLevelOnly, activeRootCategory);
  const catalogLinkMarkup = renderVerticalMenu(topLevelOnly, activeRootCategory, isCustomWallpaper);

  // === 10. 生成卡片 HTML ===
  // 首页：只渲染顶层分类入口；分类页：渲染当前页站点
  // 分类卡图标：取该分类（含子分类）内排序最前的若干个书签域名，由同源 /i/<host> 提供 favicon
  const CATEGORY_ICON_LIMIT = 4;
  const categoryIconHosts = new Map();
  if (isCatalogIndexPage) {
    const hostFromUrl = (rawUrl) => {
      const safe = sanitizeUrl(rawUrl || '');
      if (!safe) return '';
      try {
        return new URL(safe).host.toLowerCase();
      } catch {
        return '';
      }
    };
    rootCategories.forEach(cat => {
      const ids = new Set();
      const stack = [cat.id];
      let guard = 0;
      while (stack.length > 0 && guard < 900) {
        const id = stack.pop();
        if (ids.has(id)) continue;
        ids.add(id);
        const node = categoryMap.get(id);
        if (node && node.children) node.children.forEach(child => stack.push(child.id));
        guard += 1;
      }
      const hosts = [];
      for (const site of allSites) {
        if (!ids.has(site.catelog_id)) continue;
        const host = hostFromUrl(site.url);
        if (!host || hosts.includes(host)) continue;
        hosts.push(host);
        if (hosts.length >= CATEGORY_ICON_LIMIT) break;
      }
      if (hosts.length > 0) categoryIconHosts.set(cat.id, hosts);
    });
  }

  let sitesGridMarkup;
  if (isCatalogIndexPage) {
    sitesGridMarkup = renderCategoryCards(rootCategories, subtreeSiteCounts, { isCustomWallpaper, iconHosts: categoryIconHosts });
  } else {
    sitesGridMarkup = sites.length > 0
      ? renderSiteCards(sites, S)
      : renderEmptyState(categories.length, S.home_hide_admin);
  }

  // 首页「最近常用」（前端 localStorage 填充）+「常用」（SSR 固定清单 HOME_PINNED）
  // 清单按人工选定的组与组内顺序渲染，不再按分类截取 sort_order 前 N 条。
  let quickAccessMarkup = '';
  let recentShellMarkup = '';
  if (isCatalogIndexPage) {
    const pinnedPlan = await resolveHomePinned(env);
    const siteById = new Map(allSites.map(site => [site.id, site]));
    const groups = pinnedPlan
      .map(group => ({ title: group.title, items: group.ids.map(id => siteById.get(id)).filter(Boolean) }))
      .filter(group => group.items.length > 0);
    quickAccessMarkup = renderQuickAccess(groups, allSites.length);
    recentShellMarkup = renderRecentShell();
  }

  // 分类页的面包屑 / 子分类 / 分页（首页分类入口不需要面包屑，但给一个"查看全部"入口）
  const breadcrumbHtml = catalogExists
    ? renderBreadcrumb(categoryMap, requestedCatalogId) + renderSubcategoryChips(categoryMap.get(requestedCatalogId), subtreeSiteCounts)
    : (isCatalogIndexPage
      ? `<div class="flex flex-wrap items-center justify-between gap-2 text-sm mb-1">
           <span class="text-gray-500 dark:text-gray-400">共 ${allSites.length} 个书签，按 ${rootCategories.length} 个顶层分类归档</span>
           <a href="?catalog=all" class="text-primary-600 hover:text-primary-700 dark:text-primary-400 dark:hover:text-primary-300">查看全部书签 →</a>
         </div>`
      : '');
  const pagerHtml = (!isCatalogIndexPage && totalPages > 1)
    ? renderPager(catalogExists ? requestedCatalogId : null, currentPage, totalPages)
    : '';

  // === 11. 计算 Grid 列数 ===
  const getMobileGridClass = (cols) => {
    if (cols === '1') return 'grid-cols-1';
    if (cols === '3') return 'grid-cols-3';
    return 'grid-cols-2';
  };
  const getDesktopGridClass = (cols) => {
    if (cols === '5') return 'md:grid-cols-3 lg:grid-cols-5';
    if (cols === '6') return 'md:grid-cols-3 lg:grid-cols-5 min-[1200px]:grid-cols-6';
    if (cols === '7') return 'md:grid-cols-3 lg:grid-cols-5 xl:grid-cols-7';
    return 'md:grid-cols-3 lg:grid-cols-4';
  };
  const getCardStyleGridClass = (style, prefix) => {
    if (style === 'style3') return `${prefix}-card-style3`;
    return style === 'style2' ? `${prefix}-card-style2` : `${prefix}-card-style1`;
  };
  const mobileCardStyleClass = getCardStyleGridClass(S.mobile_layout_card_style, 'mobile');
  const desktopCardStyleClass = getCardStyleGridClass(S.layout_card_style, 'desktop');
  let gridClass = `grid ${getMobileGridClass(S.mobile_layout_grid_cols)} ${getDesktopGridClass(S.layout_grid_cols)} ${mobileCardStyleClass} ${desktopCardStyleClass} gap-3 sm:gap-6 justify-items-center`;

  // === 12. 计算文本和统计信息 ===
  const headingPlainText = isCatalogIndexPage
    ? `全部分类 · ${rootCategories.length} 个分类 · ${allSites.length} 个书签`
    : (currentCatalogName
      ? `${currentCatalogName} · ${matchedSites.length} 个书签`
      : `全部收藏 · ${matchedSites.length} 个书签`);
  const headingText = escapeHTML(headingPlainText);
  const headingDefaultAttr = escapeHTML(headingPlainText);
  const headingActiveAttr = catalogExists ? escapeHTML(currentCatalogName) : '';
  const submissionEnabled = String(env.ENABLE_PUBLIC_SUBMISSION) === 'true';
  const submissionClass = submissionEnabled ? '' : '!hidden';
  const siteName = S.home_site_name || env.SITE_NAME || '灰色轨迹';
  const siteDescription = S.home_site_description || env.SITE_DESCRIPTION || '一个优雅、快速、易于部署的书签（网址）收藏与分享平台，完全基于 Cloudflare 全家桶构建';
  const footerText = S.home_footer_text || env.FOOTER_TEXT || '曾梦想仗剑走天涯';
  const titleStyle = getStyleStr(S.home_title_size, S.home_title_color, S.home_title_font);
  const subtitleStyle = getStyleStr(S.home_subtitle_size, S.home_subtitle_color, S.home_subtitle_font);
  const statsStyle = getStyleStr(S.home_stats_size, S.home_stats_color, S.home_stats_font);
  const hitokotoStyle = getStyleStr(S.home_hitokoto_size, S.home_hitokoto_color, S.home_hitokoto_font);
  const hitokotoContent = S.home_hide_hitokoto ? '' : '疏影横斜水清浅,暗香浮动月黄昏。';
  const shouldRenderStatsRow = !S.home_hide_stats || !S.home_hide_hitokoto;
  const statsRowPyClass = shouldRenderStatsRow ? 'my-8' : 'hidden';
  const statsRowHiddenClass = shouldRenderStatsRow ? '' : 'hidden';

  // === 13. 搜索引擎选项 ===
  const searchEngineOptions = S.home_search_engine_enabled ? `
    <div class="flex justify-center items-center gap-3 mb-4 text-sm select-none search-engine-wrapper">
        <label class="search-engine-option active" data-engine="local"><span>站内</span></label>
        <label class="search-engine-option" data-engine="google"><span>Google</span></label>
        <label class="search-engine-option" data-engine="baidu"><span>Baidu</span></label>
        <label class="search-engine-option" data-engine="github"><span>Github</span></label>
    </div>` : '';

  // === 14. Header HTML ===
  const safeSiteName = escapeHTML(siteName);
  const safeSiteDesc = escapeHTML(siteDescription);
  const horizontalTitleHtml = S.layout_hide_title ? '' : `<h1 class="text-3xl md:text-4xl font-bold tracking-tight mb-3 ${titleColorClass}" ${titleStyle}>${safeSiteName}</h1>`;
  const horizontalSubtitleHtml = S.layout_hide_subtitle ? '' : `<p class="${subTextColorClass} opacity-90 text-sm md:text-base" ${subtitleStyle}>${safeSiteDesc}</p>`;
  const normalizeCategoryPosition = (position, menuLayout) => {
    if (position === 'above_description') return 'top';
    if (['below_search', 'above_search', 'left', 'top'].includes(position)) return position;
    return menuLayout === 'vertical' ? 'left' : 'below_search';
  };
  const categoryPosition = normalizeCategoryPosition(S.home_category_position, S.layout_menu_layout);
  const isHorizontalCategoryLayout = categoryPosition !== 'left';
  const categoryFlow = S.home_category_flow === 'multi_line' ? 'multi_line' : 'single_line';
  // 分类行宽度 max-w-5xl（64rem），按钮 min-width: 4em+2rem，单行约 8 个
  const horizontalCategoryNavShellClass = categoryPosition === 'top'
    ? 'horizontal-category-nav-shell is-top relative mx-auto'
    : 'horizontal-category-nav-shell relative mx-auto';
  const horizontalCategoryNavJustifyClass = categoryFlow === 'multi_line' ? 'justify-start' : 'justify-center';
  // 单行：nowrap + 宽度折叠（与预览一致）；多行：wrap 且无 more
  const horizontalCategoryNavWrapClass = categoryFlow === 'multi_line' ? 'flex-wrap' : 'flex-nowrap';
  // 单行也用 overflow-visible：overflow-hidden 会裁切多级下拉与「更多」弹出层
  const horizontalCategoryNavOverflowClass = 'overflow-visible';
  const horizontalCategoryNavFlowClass = categoryFlow === 'multi_line' ? 'is-multi-line' : 'is-single-line';
  const horizontalMoreHtml = categoryFlow === 'multi_line' ? '' : `
          <div id="horizontalMoreWrapper" class="relative hidden">
            <button id="horizontalMoreBtn" class="nav-btn inactive">
              <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" viewBox="0 0 20 20" fill="currentColor"><path d="M6 10a2 2 0 11-4 0 2 2 0 014 0zM12 10a2 2 0 11-4 0 2 2 0 014 0zM16 12a2 2 0 100-4 2 2 0 000 4z" /></svg>
            </button>
            <div id="horizontalMoreDropdown" class="dropdown-menu hidden absolute mt-2 w-auto z-50"></div>
          </div>`;
  const horizontalCategoryNavHtml = `
      <div class="${horizontalCategoryNavShellClass}">
        <div id="horizontalCategoryNav" class="flex ${horizontalCategoryNavWrapClass} ${horizontalCategoryNavJustifyClass} items-center gap-3 ${horizontalCategoryNavOverflowClass} ${horizontalCategoryNavFlowClass} transition-all duration-300">
          ${horizontalCatalogMarkup}
          ${horizontalMoreHtml}
        </div>
      </div>`;

  const verticalHeaderContent = `
    <div class="max-w-4xl mx-auto text-center relative z-10 ${themeClass} py-8">
      <div class="home-title-block mb-8">${horizontalTitleHtml}${horizontalSubtitleHtml}</div>
      <div class="home-search-shell relative max-w-xl mx-auto">
        ${searchEngineOptions}
        <div class="home-search-field relative">
          <input type="search" placeholder="搜索书签..." class="search-input-target w-full pl-12 pr-4 py-3.5 rounded-2xl transition-all shadow-lg outline-none focus:outline-none focus:ring-2 ${searchInputClass}" autocomplete="new-password" autocapitalize="none" autocorrect="off" spellcheck="false" inputmode="search" enterkeyhint="search" aria-label="搜索书签" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other">
          <svg xmlns="http://www.w3.org/2000/svg" class="home-search-icon h-6 w-6 absolute left-4 top-3.5 ${searchIconClass}" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
        </div>
      </div>
    </div>`;

  const horizontalHeaderContent = `
    <div class="max-w-5xl mx-auto text-center relative z-10 ${themeClass}">
      ${categoryPosition === 'top' ? `<div class="category-nav-top-wrap">${horizontalCategoryNavHtml}</div>` : ''}
      <div class="home-title-block max-w-4xl mx-auto mb-8">${horizontalTitleHtml}${horizontalSubtitleHtml}</div>
      ${categoryPosition === 'above_search' ? `<div class="mb-8">${horizontalCategoryNavHtml}</div>` : ''}
      <div class="home-search-shell relative max-w-xl mx-auto ${categoryPosition === 'below_search' ? 'mb-8' : ''}">
        ${searchEngineOptions}
        <div class="home-search-field relative">
          <input id="headerSearchInput" type="search" placeholder="搜索书签..." class="search-input-target w-full pl-12 pr-4 py-3.5 rounded-2xl transition-all shadow-lg outline-none focus:outline-none focus:ring-2 ${searchInputClass}" autocomplete="new-password" autocapitalize="none" autocorrect="off" spellcheck="false" inputmode="search" enterkeyhint="search" aria-label="搜索书签" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other">
          <svg xmlns="http://www.w3.org/2000/svg" class="home-search-icon h-6 w-6 absolute left-4 top-3.5 ${searchIconClass}" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
        </div>
      </div>
      ${categoryPosition === 'below_search' ? horizontalCategoryNavHtml : ''}
    </div>`;

  // === 15. 布局控制 ===
  let sidebarClass = '';
  let mainClass = 'lg:ml-64';
  let sidebarToggleClass = '';
  let mobileToggleVisibilityClass = 'lg:hidden';
  let adminIconHtml = '';
  const themeIconHtml = `
    <button id="themeToggleBtn" class="top-action-icon theme-action-icon" title="切换主题">
      <svg id="themeIconSun" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="block dark:hidden"><circle cx="12" cy="12" r="5"></circle><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"></path></svg>
      <svg id="themeIconMoon" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="hidden dark:block"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>
    </button>`;

  let headerContent = verticalHeaderContent;

  if (isHorizontalCategoryLayout) {
    sidebarClass = 'min-[550px]:hidden';
    mainClass = '';
    sidebarToggleClass = '!hidden';
    mobileToggleVisibilityClass = 'min-[550px]:hidden';

    if (!S.home_hide_admin) {
      adminIconHtml = `
        <a href="/admin" target="_blank" class="top-action-icon admin-action-icon" title="后台管理">
          <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M12 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"/><path d="M7 18a5 5 0 0 1 10 0"/></svg>
        </a>`;
    }

    headerContent = `
      <div class="min-[550px]:hidden">${verticalHeaderContent}</div>
      <div class="hidden min-[550px]:block">${horizontalHeaderContent}</div>`;
  }

  const topRightActionsHtml = `<div class="fixed top-4 right-4 z-50 flex items-center gap-3">${themeIconHtml}${adminIconHtml}</div>`;
  const leftTopActionHtml = `
    <div class="fixed top-4 left-4 z-50 ${mobileToggleVisibilityClass}">
      <button id="sidebarToggle" class="p-2 rounded-lg bg-white dark:bg-gray-800 shadow-md hover:bg-gray-100 dark:hover:bg-gray-700">
        <svg xmlns="http://www.w3.org/2000/svg" class="h-6 w-6 text-primary-500 dark:text-primary-400" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h16M4 18h16" /></svg>
      </button>
    </div>`;

  const footerClass = isCustomWallpaper
    ? 'bg-transparent py-8 px-6 mt-12 border-none shadow-none'
    : 'bg-white py-8 px-6 mt-12 border-t border-primary-100 dark:bg-gray-900 dark:border-gray-800';
  const hitokotoClass = (isCustomWallpaper ? 'text-black dark:text-gray-200' : 'text-gray-500 dark:text-gray-400') + ' ml-auto';

  // === 16. 模板注入 ===
  let html = templateHtml;

  // --- 收集所有 </head> 注入内容（合并为一次替换） ---
  let headInjections = '';

  // 注入隐藏图标的 CSS
  if (S.home_hide_admin) {
    headInjections += '<style>a[href^="/admin"] { display: none !important; }</style>';
  }

  // 背景层 HTML
  const safeWallpaperUrl = sanitizeUrl(resolvedWallpaperUrl);
  const defaultBgColor = '#fdf8f3';
  let bgLayerHtml = '';
  if (safeWallpaperUrl) {
    const blurStyle = S.layout_enable_bg_blur ? `filter: blur(${S.layout_bg_blur_intensity}px); transform: scale(1.02);` : '';
    bgLayerHtml = `<div id="fixed-background" style="position: fixed; top: 0; left: 0; width: 100%; height: 100%; z-index: -9999; pointer-events: none; overflow: hidden;"><img src="${safeWallpaperUrl}" alt="" fetchpriority="high" style="width: 100%; height: 100%; object-fit: cover; ${blurStyle}" /></div>`;
  } else {
    bgLayerHtml = `<div id="fixed-background" style="position: fixed; top: 0; left: 0; width: 100%; height: 100%; z-index: -9999; pointer-events: none; background-color: ${defaultBgColor};"></div>`;
  }

  // 壁纸预加载
  if (safeWallpaperUrl) {
    headInjections += `<link rel="preload" as="image" href="${safeWallpaperUrl}">\n`;
  }

  // 全局滚动样式
  headInjections += `<style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }
    #app-scroll { width: 100%; height: 100%; overflow-y: auto; overflow-x: hidden; -webkit-overflow-scrolling: touch; }
    body { background-color: transparent !important; }
    #fixed-background { transition: background-color 0.3s ease, filter 0.3s ease; }
    @supports (-webkit-touch-callout: none) { #fixed-background { height: -webkit-fill-available; } }
  </style>`;

  // CSS 变量
  const cardRadius = normalizeCssPixelValue(S.layout_card_border_radius, 12);
  const mobileCardRadius = normalizeCssPixelValue(S.mobile_layout_card_border_radius, cardRadius);
  const frostedBlur = normalizeCssPixelValue(S.layout_frosted_glass_intensity, 15);
  const mobileFrostedBlur = normalizeCssPixelValue(S.mobile_layout_frosted_glass_intensity, frostedBlur);
  headInjections += `<style>:root { --card-padding: 1.25rem; --card-radius: ${cardRadius}px; --frosted-glass-blur: ${frostedBlur}px; }@media (max-width: 767px) { :root { --card-radius: ${mobileCardRadius}px; --frosted-glass-blur: ${mobileFrostedBlur}px; } }</style>`;

  // 自定义字体
  const usedFonts = new Set();
  if (!S.layout_hide_title && S.home_title_font) usedFonts.add(S.home_title_font);
  if (!S.layout_hide_subtitle && S.home_subtitle_font) usedFonts.add(S.home_subtitle_font);
  if (!S.home_hide_stats && S.home_stats_font) usedFonts.add(S.home_stats_font);
  if (!S.home_hide_hitokoto && S.home_hitokoto_font) usedFonts.add(S.home_hitokoto_font);
  if (S.card_title_font) usedFonts.add(S.card_title_font);
  if (S.card_desc_font) usedFonts.add(S.card_desc_font);
  if (S.mobile_card_title_font) usedFonts.add(S.mobile_card_title_font);
  if (S.mobile_card_desc_font) usedFonts.add(S.mobile_card_desc_font);

  let fontLinksHtml = '';
  let needsFontPreconnect = false;
  usedFonts.forEach(font => {
    if (font && FONT_MAP[font]) {
      fontLinksHtml += `<link rel="stylesheet" href="${FONT_MAP[font]}">`;
      needsFontPreconnect = true;
    }
  });
  const safeCustomFontUrl = sanitizeUrl(S.home_custom_font_url);
  if (safeCustomFontUrl) fontLinksHtml += `<link rel="stylesheet" href="${safeCustomFontUrl}">`;
  // 字体域名预连接（减少 DNS + TLS 延迟）
  if (needsFontPreconnect) headInjections += `<link rel="preconnect" href="https://fonts.loli.net" crossorigin>`;
  if (safeCustomFontUrl) {
    try {
      const customFontOrigin = new URL(safeCustomFontUrl).origin;
      if (customFontOrigin !== 'https://fonts.loli.net') {
        headInjections += `<link rel="preconnect" href="${escapeHTML(customFontOrigin)}" crossorigin>`;
      }
    } catch { /* sanitizeUrl 已校验，这里不会触达 */ }
  }
  // Logo 图标服务域名预连接（首屏 logo 多数来自 ICON_API 域，提前握手减少 LCP）
  if (env.ICON_API) {
    try {
      const iconOrigin = new URL(env.ICON_API).origin;
      headInjections += `<link rel="preconnect" href="${escapeHTML(iconOrigin)}" crossorigin>`;
    } catch { /* ICON_API 格式异常时静默跳过 */ }
  }
  if (fontLinksHtml) headInjections += fontLinksHtml;

  // 卡片自定义字体 CSS
  let customCardCss = '';
  const desktopCardTitleStyle = getStyleStr(S.card_title_size, S.card_title_color, S.card_title_font).replace('style="', '').replace('"', '');
  const mobileCardTitleStyle = getStyleStr(S.mobile_card_title_size, S.mobile_card_title_color, S.mobile_card_title_font).replace('style="', '').replace('"', '');
  const desktopCardTitleColor = sanitizeStyleColor(S.card_title_color);
  const mobileCardTitleColor = sanitizeStyleColor(S.mobile_card_title_color);
  const desktopCardDescStyle = getStyleStr(S.card_desc_size, S.card_desc_color, S.card_desc_font).replace('style="', '').replace('"', '');
  const mobileCardDescStyle = getStyleStr(S.mobile_card_desc_size, S.mobile_card_desc_color, S.mobile_card_desc_font).replace('style="', '').replace('"', '');
  if (desktopCardTitleStyle || mobileCardTitleStyle) {
    if (desktopCardTitleStyle) customCardCss += `@media (min-width: 768px) { .site-title { ${desktopCardTitleStyle} } }`;
    if (mobileCardTitleStyle) customCardCss += `@media (max-width: 767px) { .site-title { ${mobileCardTitleStyle} } }`;
  }
  if (desktopCardTitleColor) customCardCss += `@media (min-width: 768px) { body { --desktop-card-title-color: ${desktopCardTitleColor}; } }`;
  if (mobileCardTitleColor) customCardCss += `@media (max-width: 767px) { body { --mobile-card-title-color: ${mobileCardTitleColor}; } }`;
  if (desktopCardDescStyle || mobileCardDescStyle) {
    if (desktopCardDescStyle) customCardCss += `@media (min-width: 768px) { .site-card p { ${desktopCardDescStyle} } }`;
    if (mobileCardDescStyle) customCardCss += `@media (max-width: 767px) { .site-card p { ${mobileCardDescStyle} } }`;
  }
  if (customCardCss) headInjections += `<style>${customCardCss}</style>`;

  // 全局站点卡片视图模型与布局配置：直接序列化后注入到 main.js 之前
  // 只注入当前页渲染的站点（分类页最多 PAGE_SIZE 条，首页分类入口为空），
  // 不再把 690 条全部塞进 HTML —— 这是首页 930 KB 的主因。
  const cardHydrationState = buildCardHydrationState(sites, S);
  const safeSitesJson = JSON.stringify(cardHydrationState.cards).replace(/</g, '\\u003c');
  // 只注入设备维度的 configs；重复的 config 字段已移除。
  const safeCardConfigsJson = JSON.stringify(cardHydrationState.configs).replace(/</g, '\\u003c');
  const safeLayoutConfigJson = JSON.stringify({
    hideDesc: S.layout_hide_desc,
    hideLinks: S.layout_hide_links,
    hideCategory: S.layout_hide_category,
    gridCols: S.layout_grid_cols,
    cardStyle: S.layout_card_style,
    cardAnimation: S.layout_card_animation,
    enableFrostedGlass: S.layout_enable_frosted_glass,
    // 首页是分类入口，没有"上次分类"可恢复，关掉自动恢复避免清空分类卡片
    rememberLastCategory: isCatalogIndexPage ? false : S.home_remember_last_category,
    // 当前 SSR 已渲染的分类（用于前端 Auto-restore 判断是否可跳过重绘）
    ssrCatalogId: catalogExists ? requestedCatalogId : 'all',
    pageMode: isCatalogIndexPage ? 'categories' : 'sites',
  }).replace(/</g, '\\u003c');

  // --- 一次性替换 </head> ---
  html = html.replace('</head>', headInjections + '</head>');

  // 替换 body 标签 + 滚动容器
  const pageStyleClasses = [
    S.layout_card_style === 'style3' ? 'desktop-page-style3' : '',
    S.mobile_layout_card_style === 'style3' ? 'mobile-page-style3' : '',
    `category-pos-${categoryPosition}`,
  ].filter(Boolean).join(' ');
  html = html.replace(
    '<body class="bg-secondary-50 font-sans text-gray-800">',
    `<body class="bg-secondary-50 dark:bg-gray-900 font-sans text-gray-800 dark:text-gray-100 relative ${isCustomWallpaper ? 'custom-wallpaper' : ''} ${pageStyleClasses}">${bgLayerHtml}<div id="app-scroll">`
  );
  html = html.replace('</body>', '</div></body>');

  // 将 IORI_SITES / IORI_LAYOUT_CONFIG 数据注入到 main.js 之前，使其在 body 底部而非 <head>，加快 FCP
  // - 字面量匹配：避免未来模板给 <script> 加 defer/type 等属性时正则静默失配
  // - 函数形式 replacement：规避用户数据中可能含 $&、$1 等被当作 back-reference
  const mainJsMarker = '<script src="/js/main.js';
  if (!html.includes(mainJsMarker)) {
    console.error('Card hydration injection skipped: main.js marker not found in template');
  } else {
    html = html.replace(
      mainJsMarker,
      () => `<script>window.IORI_PAGE_MODE='${isCatalogIndexPage ? 'categories' : 'sites'}';window.IORI_SITES=${safeSitesJson};window.IORI_CARD_CONFIGS=${safeCardConfigsJson};window.IORI_LAYOUT_CONFIG=${safeLayoutConfigJson};</script>\n  ${mainJsMarker}`
    );
  }

  // 替换所有模板占位符（单次正则匹配 + 映射表）
  const canonicalUrl = `${url.origin}/`;
  const ogImageUrl = `${url.origin}/favicon.svg`;
  const replacements = {
    'HEADER_CONTENT': headerContent,
    'HEADER_CLASS': headerClass,
    'CONTAINER_CLASS': containerClass,
    'FOOTER_CLASS': footerClass,
    'HITOKOTO_CLASS': hitokotoClass,
    'LEFT_TOP_ACTION': leftTopActionHtml,
    'RIGHT_TOP_ACTION': topRightActionsHtml,
    'SITE_NAME': escapeHTML(siteName),
    'SITE_DESCRIPTION': escapeHTML(siteDescription),
    'CANONICAL_URL': escapeHTML(canonicalUrl),
    'OG_IMAGE_URL': escapeHTML(ogImageUrl),
    'FOOTER_TEXT': escapeHTML(footerText),
    'CATALOG_EXISTS': catalogExists ? 'true' : 'false',
    'CATALOG_LINKS': catalogLinkMarkup,
    'SUBMISSION_CLASS': submissionClass,
    'HEADING_TEXT': headingText,
    'HEADING_DEFAULT': headingDefaultAttr,
    'HEADING_ACTIVE': headingActiveAttr,
    'STATS_VISIBLE': S.home_hide_stats ? 'hidden' : '',
    'STATS_STYLE': statsStyle,
    'HITOKOTO_VISIBLE': S.home_hide_hitokoto ? 'hidden' : '',
    'STATS_ROW_PY_CLASS': statsRowPyClass,
    'STATS_ROW_HIDDEN': statsRowHiddenClass,
    'HITOKOTO_CONTENT': hitokotoContent,
    'HITOKOTO_STYLE': hitokotoStyle,
    'SITES_GRID': sitesGridMarkup,
    'HOME_RECENT': recentShellMarkup,
    'HOME_QUICK_ACCESS': quickAccessMarkup,
    'CATALOG_BREADCRUMB': breadcrumbHtml,
    'CATALOG_PAGER': pagerHtml,
    'PAGE_MODE': isCatalogIndexPage ? 'categories' : 'sites',
    'CURRENT_YEAR': String(new Date().getFullYear()),
    'SIDEBAR_CLASS': sidebarClass,
    'MAIN_CLASS': mainClass,
    'SIDEBAR_TOGGLE_CLASS': sidebarToggleClass,
  };
  html = html.replace(/\{\{(\w+)\}\}/g, (_, key) => replacements[key] ?? '');
  html = html.replace('grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 sm:gap-6', gridClass);

  // 压缩标签间空白，减小 HTML 体积（项目无 <pre>/<textarea>，安全）
  html = html.replace(/>\s+</g, '><');

  // === 17. 返回响应 ===
  const response = new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': isAuthenticated ? 'private, no-store, max-age=0' : 'public, max-age=0, must-revalidate',
    }
  });

  if (shouldClearCookie) {
    response.headers.append('Set-Cookie', 'iori_cache_stale=; Path=/; Max-Age=0; SameSite=Lax');
    response.headers.append('Set-Cookie', 'iori_cache_public_stale=; Path=/; Max-Age=0; SameSite=Lax');
    response.headers.append('Set-Cookie', 'iori_cache_private_stale=; Path=/; Max-Age=0; SameSite=Lax');
  }

  if (isHomePage && cacheGeneration !== null) {
    context.waitUntil((async () => {
      try {
        const wrote = await writeHomeCacheIfUnchanged(env, cacheScope, html, cacheGeneration);
        if (wrote && cacheDirty) {
          // 条件清除：渲染期间若有新写入刷新了标记，保留它让下一次请求重新渲染。
          await clearHomeCacheDirtyIfValue(env, cacheScope, cacheDirtyValue);
        }
      } catch (e) {
        console.warn('Failed to update home cache:', e);
      }
    })());
  }

  return response;
}
