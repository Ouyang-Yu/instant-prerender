# ⚡ Instant Prerender

[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](LICENSE)
[![Speculation Rules API](https://img.shields.io/badge/Chrome-Speculation%20Rules%20API-blue.svg)](https://developer.chrome.com/docs/web-platform/prerender-pages)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-0-brightgreen.svg)](#)

**Instant Prerender** is a zero-dependency Chrome / Edge userscript powered by the native **Speculation Rules API** (`prerender` + `prefetch` + `preconnect`) for near-instant page navigation.

**Instant Prerender** 是一个零外部依赖的 Chrome / Edge 油猴脚本，基于浏览器原生 **Speculation Rules API** 实现同站**真·后台预渲染（Prerender）**与跨站安全预热，点击链接即可实现接近 0ms 秒开。

---

## 🚀 一键安装 / Install

1. 确保浏览器已安装 **[Tampermonkey](https://www.tampermonkey.net/)**（Chrome / Edge 109+，推荐 Chrome 121+ 以获得完整的 Document Rules 与 `eagerness` 支持）。
2. 点击下方链接一键安装（支持后续自动检查更新）：

👉 **[点击一键安装 instant-prerender.user.js](https://raw.githubusercontent.com/Ouyang-Yu/instant-prerender/main/instant-prerender.user.js)**

---

## 🔍 为什么选它？（对比传统加速脚本与浏览器自带预加载）

| 维度 | 传统 `<link rel="prefetch">` 脚本 | Chrome 自带「扩展预加载」 | **Instant Prerender** |
| :--- | :--- | :--- | :--- |
| **核心机制** | 仅预取 HTML 文本，点击后仍需解析/请求 CSS & JS/渲染 | 主要针对地址栏输入、Google 搜索结果及站点自带规则 | 自动为任意多页网站注入原生 `Speculation Rules` **后台完整预渲染** |
| **新标签页 (`_blank`)** | 效果差 | 仅站点主动配置时生效 | 原生支持 `_blank` 新标签页同站 `prerender` |
| **跨站链接处理** | 插入无效的跨站 `prefetch`（受缓存分区隔离，点击根本不命中） | 保守策略 | 悬停自动 `<link rel="preconnect">` 预握手 + 最近 2 条无凭据 `prefetch` |
| **安全过滤准确性** | 子串误杀（`reddit` 命中 `edit`、`model` 命中 `del`）、误杀 `.ai`/`.dev`/`.io` | 仅站点自行控制 | 按路径/参数边界匹配关键词 + 仅针对 `pathname` 过滤二进制附件 |
| **CSP 严格网站** | 仍发请求，易污染 `<head>` | 忽略 | 监听 `securitypolicyviolation` 自动无感降级为有限池 `<link rel="prefetch">` |
| **性能与干净度** | 引入第三方 SweetAlert2 CDN、全局样式与 `MutationObserver` | 原生 | **0 外部请求、0 全局样式污染、按需创建 Shadow DOM `<dialog>`** |
| **命中统计真实性** | 只要悬停就 `+1`（虚高） | 无 | 仅统计真正通过 `prerender` 激活（`activationStart > 0` / `prerenderingchange`）的次数 |

---

## ⚙️ 工作原理

1. **Pre-render 生命周期安全**：若当前文档本身处于 `document.prerendering === true` 后台预渲染状态，脚本会等待 `prerenderingchange` 激活后再初始化，避免在后台误触发二次预渲染或写入存储。
2. **同站真·后台预渲染**：向页面注入 `<script type="speculationrules">`（通过 `GM_addElement` 注入），默认使用 `eagerness: "moderate"`（鼠标悬停约 200ms 触发预渲染），在后台提前完成 HTML、CSS、JS 执行与首屏绘制。
3. **实时标黑不安全链接**：页面加载后及鼠标/键盘焦点刚移入链接（`t = 0ms`）时，立即对命中排除关键词、下载后缀、关闭的 `_blank`/query 链接打上 `data-ip-block="1"`，确保先于 Chrome 200ms 悬停判定生效。
4. **跨站轻量预热**：对跨站链接在悬停延迟后执行 `<link rel="preconnect">`（上限 12 个源，零流量提前完成 DNS + TCP + TLS 握手），并维护最多 2 条跨站 `Speculation Rules` 无凭据 `prefetch` 队列。
5. **弱网与省流保护**：检测到 `navigator.connection.saveData` 或 `2g` / `slow-2g` 网络时自动暂停。

---

## 🧪 如何验证真的触发了 `Prerender` 秒开？

1. 打开任意传统多页网站（如技术文档站、论坛、博客、新闻站）。
2. 按 `F12` 打开 Chrome DevTools → 切换到 **Application（应用）** → 左侧 **Speculative loads（推测加载）**。
3. 将鼠标悬停在任意同站文章链接上停顿约 0.2~0.3 秒，即可在面板中看到该 URL 状态变为 **`Prerender` / `Ready`**。
4. 点击链接瞬间切入页面（无白屏闪烁），Tampermonkey 菜单中的 `⚡ 真·秒开命中` 计数会 `+1`。
5. 如需更直观的视觉提示，可在油猴菜单 `⚙️ 预渲染设置` 中开启 **调试模式**，每次真正通过预渲染秒开时，页面右下角会短暂显示 `⚡ Prerender 秒开` 徽章。

---

## 🛠️ 配置说明

点击浏览器右上角 Tampermonkey 图标即可看到：
- `⚙️ 预渲染设置`：打开轻量 Shadow DOM 原生 `<dialog>` 设置面板；
- `🚫 排除当前域名` / `✅ 取消排除当前域名`：一键把当前站点加入或移出排除名单；
- `⚡ 真·秒开命中：N 次（点击重置）`：查看或重置真实预渲染激活次数。

主要配置项：

| 配置项 | 默认值 | 说明 |
| :--- | :--- | :--- |
| **触发策略 (`eagerness`)** | `moderate` | `moderate`（悬停触发，推荐）、`eager`（更早预取+预渲染）、`conservative`（鼠标按下才触发） |
| **预渲染 `_blank` 链接** | 开启 | 允许同站新标签页链接参与后台预渲染 |
| **允许含参数链接** | 开启 | 允许带 `?query` 的 URL 参与预加载（关键词排除依然生效） |
| **跨站 `preconnect`** | 开启 | 鼠标悬停跨站链接时提前建立 DNS/TCP/TLS 连接 |
| **跨站无凭据 `prefetch`** | 开启 | 对无 Cookie 隔离冲突的跨站链接进行最多 2 条 Speculation prefetch |
| **降级/跨站悬停延迟** | `65` ms | 可设范围 `20 ~ 500` ms |
| **调试模式** | 关闭 | 输出控制台调试日志，并在秒开命中时展示右下角徽章 |
| **排除域名** | 含常见支付域等 | 每行一个，支持通配符（如 `*.alipay.com` 同时匹配 `alipay.com` 与其子域名） |
| **排除关键词** | 登录/退出/支付/删除等 | 仅在路径与参数边界（`/ ? & = # . _ -`）生效，不会误杀 `reddit`/`model`/`display` |

---

## ⚠️ 已知边界与局限

- **跨站已登录站点**：出于隐私与防追踪限制，Chrome 会自动跳过或丢弃带现有 Cookie 的跨站 `prefetch`，此时仍可享受 `preconnect` 带来的握手提速。
- **纯单页应用（SPA）**：前端路由接管点击、不产生浏览器文档导航的页面（如部分重度 Web App）不经过 Speculation Rules 文档预渲染流程。
- **极慢页面 + 极短悬停**：如果目标页面本身需 2 秒加载而悬停仅 0.2 秒就点击，只能提前省下这 0.2 秒，无法凭空消除剩余网络耗时。

---

## 🧑‍💻 本地测试 / Development

仓库提供零依赖 Node.js 校验脚本（检查脚本语法、UserScript 元信息及边界过滤/规则生成逻辑）：

```bash
node --check instant-prerender.user.js && node test/verify.mjs
```

---

## 📄 License

[MIT License](LICENSE) © 2026 Ouyang-Yu
