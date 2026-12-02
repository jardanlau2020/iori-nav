// public/js/home-favorites.js
// 「最近访问」：用 localStorage 记录本机点过的书签，首页顶部按点击数/时间排序展示。
// 纯客户端，不写数据库、不影响 SSR 缓存，也不区分账号。
(function () {
  var STORAGE_KEY = 'iori_recent_sites_v1';
  var MAX_KEEP = 40;
  var MAX_SHOW = 16;

  function readStore() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      var list = JSON.parse(raw);
      return Array.isArray(list) ? list.filter(function (it) { return it && it.url; }) : [];
    } catch (e) {
      return [];
    }
  }

  function writeStore(list) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, MAX_KEEP)));
    } catch (e) {
      // 隐私模式或配额满，静默失败
    }
  }

  function recordClick(name, url) {
    if (!url || !/^https?:\/\//i.test(url)) return;
    var list = readStore();
    var now = Date.now();
    var found = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].url === url) { found = list[i]; break; }
    }
    if (found) {
      found.count = (found.count || 1) + 1;
      found.ts = now;
      if (name) found.name = name;
    } else {
      list.push({ name: name || url, url: url, count: 1, ts: now });
    }
    list.sort(function (a, b) { return (b.count || 0) - (a.count || 0) || (b.ts || 0) - (a.ts || 0); });
    writeStore(list);
  }

  function safeUrl(url) {
    try {
      var u = new URL(url);
      return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : '';
    } catch (e) { return ''; }
  }

  function escapeText(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // 图标：与 SSR「快速访问」共用 .iori-qi 样式（该样式由服务端一次性下发）。
  // 真图标来自同源 /i/<host>，上游全挂时该端点返回字母图，所以这里只需要 onerror 兜底。
  function hostOf(url) {
    try {
      var u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      return u.host.toLowerCase();
    } catch (e) { return ''; }
  }

  function iconHtml(name, url) {
    var host = hostOf(url);
    if (!host) return '';
    return '<img src="/i/' + encodeURIComponent(host) + '" alt="" width="16" height="16"'
      + ' loading="lazy" decoding="async" class="iori-qi" onerror="this.remove()">';
  }

  function renderRecent() {
    var host = document.getElementById('homeRecent');
    if (!host) return;
    if (window.IORI_PAGE_MODE !== 'categories') return;

    var list = readStore().slice(0, MAX_SHOW);
    if (list.length === 0) {
      host.classList.add('hidden');
      host.innerHTML = '';
      return;
    }

    var chip = 'inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium bg-primary-50 border border-primary-200 text-gray-800 dark:bg-gray-700 dark:border-gray-600 dark:text-gray-200';
    var items = list.map(function (it) {
      var href = safeUrl(it.url);
      var label = escapeText(it.name || it.url);
      if (!href) return '';
      return '<a href="' + escapeText(href) + '" target="_blank" rel="noopener noreferrer" class="' + chip + '" title="' + label + '">' + iconHtml(it.name, href) + label + '</a>';
    }).join('');

    host.innerHTML = ''
      + '<div class="flex items-center justify-between mb-3">'
      + '  <h2 class="text-base font-semibold text-gray-900 dark:text-gray-100">最近常用</h2>'
      + '  <button type="button" id="homeRecentClear" class="text-xs text-primary-600 dark:text-primary-300">清空</button>'
      + '</div>'
      + '<div class="flex flex-wrap gap-2">' + items + '</div>';
    host.classList.remove('hidden');

    var clearBtn = document.getElementById('homeRecentClear');
    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        writeStore([]);
        renderRecent();
      });
    }
  }

  // 捕获阶段监听，点卡片正文或快速访问 chip 都能记到
  document.addEventListener('click', function (event) {
    var node = event.target;
    while (node && node !== document.body) {
      if (node.tagName === 'A') {
        var href = node.getAttribute('href') || '';
        if (/^https?:\/\//i.test(href)) {
          var name = node.getAttribute('title') || '';
          if (!name) {
            var titleEl = node.querySelector('h3');
            name = titleEl ? titleEl.textContent.trim() : node.textContent.trim();
          }
          recordClick(name.slice(0, 60), href);
        }
        return;
      }
      node = node.parentNode;
    }
  }, true);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', renderRecent);
  } else {
    renderRecent();
  }
  window.IoriHome = window.IoriHome || {};
  window.IoriHome.refreshRecent = renderRecent;
})();
