// functions/i/[[path]].js
// 同源 favicon 代理：GET /i/<host>
//
// 为什么需要：首页「快速访问」一次要渲染 50+ 个书签图标。直接写第三方图标 API 会带来
// 几十个跨域请求（连接、TLS 握手、CORP 拦截、上游抖动都不可控）。统一走同源路径后：
//   1. 浏览器只跟本站建连，HTTP/2 多路复用；
//   2. 抓到的图标进 Cloudflare 边缘缓存，浏览器侧再缓存 30 天；
//   3. 上游全挂时返回按域名着色的字母图，页面不会出现破图。
//
// 安全：host 走白名单正则，拒绝内网 / 纯 IP / 带端口，避免被当成任意 URL 抓取器（SSRF）。
// 只接受位图类型，SVG 一律拒绝，防止被直接打开执行脚本。

import { escapeHTML } from '../lib/utils';

// 小于这个字节数基本是空图标 / 1x1 占位
const MIN_ICON_BYTES = 100;
// 单个上游的超时，五个源串行最坏 10 秒，实际第一个源通常就命中
const FETCH_TIMEOUT_MS = 2000;
// 成功抓到图标：边缘 + 浏览器各缓存 30 天
const ICON_MAX_AGE = 60 * 60 * 24 * 30;
// 字母兜底图：只缓存 1 天，上游恢复后能尽快换回真图标
const FALLBACK_MAX_AGE = 60 * 60 * 24;
// 大于这个体积的「图标」多半不是图标
const MAX_ICON_BYTES = 512 * 1024;

const HOST_RE = /^[a-z0-9]([a-z0-9-]{0,62})?(\.[a-z0-9]([a-z0-9-]{0,62})?)+$/;
const IMAGE_TYPE_RE = /^image\/(png|jpeg|jpg|pjpeg|webp|gif|x-icon|vnd\.microsoft\.icon|avif|bmp)/;

/**
 * 上游候选，按命中率排序。第一个是本站分类页一直在用的图标服务，
 * 所以放在最前；Google 在国内可达性最差，放最后。
 */
const SOURCES = [
  host => `https://faviconsnap.com/api/favicon?url=${encodeURIComponent(host)}`,
  host => `https://favicon.im/${host}?larger=true`,
  host => `https://${host}/favicon.ico`,
  host => `https://www.google.com/s2/favicons?domain=${host}&sz=64`,
];

function normalizeHost(raw) {
  let host = '';
  try {
    host = decodeURIComponent(String(raw || '')).toLowerCase();
  } catch {
    return '';
  }
  return host
    .replace(/^https?:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '')
    .trim();
}

function isSafeHost(host) {
  if (!host || host.length > 253) return false;
  if (!HOST_RE.test(host)) return false;
  // 纯 IPv4 不抓：图标服务对这些地址没有意义，也堵掉最省事的一类 SSRF
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(host)) return false;
  if (/(^|\.)(localhost|local|internal|localdomain|home\.arpa)$/.test(host)) return false;
  return true;
}

function hueOf(str) {
  let h = 0;
  for (let i = 0; i < str.length; i += 1) h = (h * 31 + str.charCodeAt(i)) % 360;
  return h;
}

function initialOf(str) {
  const chars = Array.from(String(str || '').trim());
  return chars.length > 0 ? chars[0].toUpperCase() : '?';
}

async function tryFetch(url) {
  let res;
  try {
    res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; iori-nav/1.0; +https://iori-nav)',
        Accept: 'image/avif,image/webp,image/png,image/*;q=0.8,*/*;q=0.5',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;

  const type = String(res.headers.get('content-type') || '').toLowerCase().split(';')[0].trim();
  if (!IMAGE_TYPE_RE.test(type)) return null;

  let body;
  try {
    body = await res.arrayBuffer();
  } catch {
    return null;
  }
  if (body.byteLength < MIN_ICON_BYTES || body.byteLength > MAX_ICON_BYTES) return null;
  return { body, type };
}

async function findIcon(host) {
  for (const build of SOURCES) {
    const icon = await tryFetch(build(host));
    if (icon) return icon;
  }
  return null;
}

function letterIconResponse(host) {
  const safeInitial = escapeHTML(initialOf(host));
  const hue = hueOf(host);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">`
    + `<rect width="32" height="32" rx="6" fill="hsl(${hue},55%,45%)"/>`
    + `<text x="16" y="22" font-family="system-ui,-apple-system,Segoe UI,sans-serif" font-size="16" font-weight="600" fill="#ffffff" text-anchor="middle">${safeInitial}</text>`
    + `</svg>`;
  return new Response(svg, {
    status: 200,
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': `public, max-age=${FALLBACK_MAX_AGE}`,
      // 同源 SVG 一旦被直接打开就有脚本能力，锁死内容能力
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

export async function onRequestGet(context) {
  const { params, request } = context;
  const raw = Array.isArray(params.path) ? params.path.join('/') : (params.path || '');
  const host = normalizeHost(raw);
  if (!isSafeHost(host)) return letterIconResponse('?');

  const cache = caches.default;
  // 用真实站点 origin 做键，落到本域名下的缓存分区；路径前缀与任何真实页面都不冲突
  const cacheKey = new Request(`${new URL(request.url).origin}/__favicon_cache/${host}`, { method: 'GET' });

  let cached;
  try {
    cached = await cache.match(cacheKey);
  } catch {
    cached = null;
  }
  if (cached) return cached;

  const icon = await findIcon(host);
  const response = icon
    ? new Response(icon.body, {
      status: 200,
      headers: {
        'Content-Type': icon.type,
        'Cache-Control': `public, max-age=${ICON_MAX_AGE}, immutable`,
        'X-Content-Type-Options': 'nosniff',
        'Access-Control-Allow-Origin': '*',
      },
    })
    : letterIconResponse(host);

  // 缓存写入不阻塞响应
  try {
    context.waitUntil(cache.put(cacheKey, response.clone()));
  } catch {
    // 缓存不可用时直接放过，不影响图标本身返回
  }
  return response;
}
