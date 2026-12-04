/**
 * 项目里有 3 套不同用途的“版本机制”，不要混用：
 *
 * 1. SCHEMA_VERSION
 *    - 用途：数据库 Schema 迁移版本号
 *    - 何时修改：新增/修改表、字段、索引等 D1 结构时
 *    - 生效方式：变更后会触发 ensureSchema()/schema-migration 重新执行迁移
 *
 * 2. HOME_CACHE_VERSION
 *    - 用途：首页 HTML 的 KV 缓存版本号
 *    - 何时修改：首页结构或服务端渲染结果变化，且希望强制刷新已缓存首页时
 *    - 生效方式：参与 home_html_public/home_html_private 的缓存 key 生成
 *
 * 3. 静态资源 ?v=hash
 *    - 用途：浏览器侧 CSS/JS/favicon 缓存刷新
 *    - 何时修改：无需手动修改，相关文件内容变化后自动更新
 *    - 生效方式：由 scripts/update-versions.js 计算文件哈希，并在 pre-commit 时自动写回 HTML
 */

// 数据库 Schema 版本 - 修改此值会触发迁移
// v7：新增分类防环触发器，UPDATE 只监听 parent_id
export const SCHEMA_VERSION = 'v7';

// 上一个数据库 Schema 版本 - 仅用于首次迁移成功后 best-effort 清理旧迁移标记
export const PREVIOUS_SCHEMA_VERSION = 'v6';

// 首页 HTML 缓存版本 - 修改此值会强制刷新首页缓存
// v42：TTL 从 30 天缩短到 6 小时。缓存键还带 D1 generation，数据写入后轮换。
// v44：强制刷新首页缓存（v43 的缓存是分类数据修复前写入的，会渲染出已合并的旧顶层分类）。
// v49：首页「快速访问 · 按分类」改为固定清单「常用」（HOME_PINNED / settings.home_pinned）。
// v50：「常用」工具组末位由 id 54（caddy_install）换成 691（GitHub 主页 https://github.com/）。
export const HOME_CACHE_VERSION = 'v50';

// 首页 HTML 缓存与 dirty 标记 TTL（6 小时）
//
// 不变式：HTML 缓存与 dirty 标记必须共用同一个 TTL。dirty 标记的写入时间总是
// 晚于被它标记的 HTML，两者 TTL 相同即可保证「dirty 过期之前 HTML 一定先过期」，
// 不会出现「旧 HTML 还活着但已无 dirty 标记」的脏读。
//
// 之所以不再用 30 天：markHomeCacheDirty 在 KV 写入失败时会退化为直接删除 HTML，
// 此时若 D1 generation 轮换也失败，旧请求仍可能在原版本下回填。TTL 限制这类
// 故障下的陈旧窗口；正常写入靠版本键隔离旧请求，不依赖 dirty 的条件清除。
export const HOME_CACHE_TTL = 21600;

// 首页「常用」区块的固定清单：组顺序 = 渲染顺序，组内 ids 顺序 = 展示顺序。
// 只使用 sites 表里已存在的 id；查不到的 id 在渲染时跳过，不会报错。
// D1 settings 里 key=home_pinned 可用同结构 JSON 覆盖，调整清单不必改代码。
export const HOME_PINNED = [
  { title: '技术圈', ids: [264, 267, 14, 266, 269, 284, 283, 261, 268, 265] },
  { title: '工具 · IP 与网络', ids: [129, 127, 125, 126, 128, 11, 123, 89, 691] },
  { title: 'AI', ids: [239, 13, 1, 202, 21, 201, 229, 236, 222, 215] },
  { title: '影音', ids: [3, 538, 4, 26, 539, 529] },
  { title: '其他', ids: [5, 17, 686, 687] },
];

// 数据库表结构定义
export const DB_SCHEMA = `
CREATE TABLE IF NOT EXISTS sites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  logo TEXT,
  desc TEXT,
  catelog_id INTEGER NOT NULL,
  catelog_name TEXT,
  sort_order INTEGER NOT NULL DEFAULT 9999,
  is_private INTEGER DEFAULT 0,
  create_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  update_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS pending_sites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  logo TEXT,
  desc TEXT,
  catelog_id INTEGER NOT NULL,
  catelog_name TEXT,
  create_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS category (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  catelog TEXT  NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 9999,
  parent_id INTEGER DEFAULT 0,
  is_private INTEGER DEFAULT 0,
  create_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  update_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE INDEX IF NOT EXISTS idx_sites_catelog_id ON sites(catelog_id);
CREATE INDEX IF NOT EXISTS idx_sites_sort_order ON sites(sort_order);
CREATE INDEX IF NOT EXISTS idx_sites_private_sort ON sites(is_private, sort_order);
CREATE INDEX IF NOT EXISTS idx_sites_catelog_name ON sites(catelog_name);
CREATE INDEX IF NOT EXISTS idx_sites_url ON sites(url);
`;

// 字体映射表
export const FONT_MAP = {
  // System Fonts (无需引入)
  'sans-serif': null,
  'serif': null,
  'monospace': null,
  "'Microsoft YaHei', sans-serif": null,
  "'SimSun', serif": null,
  "'PingFang SC', sans-serif": null,
  "'Segoe UI', sans-serif": null,
  
  // Web Fonts (fonts.loli.net)
  "'Noto Sans SC', sans-serif": "https://fonts.loli.net/css2?family=Noto+Sans+SC:wght@300;400;500;700&display=swap",
  "'Noto Serif SC', serif": "https://fonts.loli.net/css2?family=Noto+Serif+SC:wght@400;700&display=swap",
  "'Ma Shan Zheng', cursive": "https://fonts.loli.net/css2?family=Ma+Shan+Zheng&display=swap", // 书法
  "'ZCOOL KuaiLe', cursive": "https://fonts.loli.net/css2?family=ZCOOL+KuaiLe&display=swap", // 快乐体
  "'Long Cang', cursive": "https://fonts.loli.net/css2?family=Long+Cang&display=swap", // 草书
  "'Roboto', sans-serif": "https://fonts.loli.net/css2?family=Roboto:wght@300;400;500;700&display=swap",
  "'Open Sans', sans-serif": "https://fonts.loli.net/css2?family=Open+Sans:wght@400;600;700&display=swap",
  "'Lato', sans-serif": "https://fonts.loli.net/css2?family=Lato:wght@400;700&display=swap",
  "'Montserrat', sans-serif": "https://fonts.loli.net/css2?family=Montserrat:wght@400;700&display=swap"
};
