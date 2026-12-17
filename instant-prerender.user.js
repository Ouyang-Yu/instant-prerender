// ==UserScript==
// @name              Instant Prerender（Chrome 真·秒开加速器）
// @name:en           Instant Prerender - Speculation Rules Accelerator
// @namespace         https://github.com/Ouyang-Yu/instant-prerender
// @version           1.0.0
// @description       基于 Chrome Speculation Rules API 实现同站真·后台预渲染（含 _blank 新标签），跨站自动 preconnect + 无凭据 prefetch，支持 CSP 自动降级与零外部依赖设置面板。
// @description:en    Accelerate page navigation in Chrome using the native Speculation Rules API (same-origin prerender including _blank, cross-origin preconnect + credential-free prefetch, automatic CSP fallback, zero dependencies).
// @author            Ouyang-Yu
// @license           MIT
// @homepageURL       https://github.com/Ouyang-Yu/instant-prerender
// @supportURL        https://github.com/Ouyang-Yu/instant-prerender/issues
// @updateURL         https://raw.githubusercontent.com/Ouyang-Yu/instant-prerender/main/instant-prerender.user.js
// @downloadURL       https://raw.githubusercontent.com/Ouyang-Yu/instant-prerender/main/instant-prerender.user.js
// @match             *://*/*
// @noframes
// @run-at            document-idle
// @grant             GM_getValue
// @grant             GM_setValue
// @grant             GM_registerMenuCommand
// @grant             GM_addElement
// ==/UserScript==

(function () {
    'use strict';

    const CONFIG_KEY = 'ip_config';
    const HITS_KEY = 'ip_prerender_hits';
    const MAX_PREFETCH_LINKS = 8;
    const MAX_PRECONNECT_ORIGINS = 12;
    const MAX_CROSS_ORIGIN_PREFETCH = 2;
    const CSP_DETECT_WINDOW_MS = 600;

    const DEFAULT_CONFIG = Object.freeze({
        eagerness: 'moderate',
        enableBlankPrerender: true,
        allowQueryLinks: true,
        enableCrossOriginPreconnect: true,
        enableCrossOriginPrefetch: true,
        hoverDelayMs: 65,
        debug: false,
        excludeDomains: '*.alipay.com\n*.paypal.com\n*.stripe.com\nmail.google.com',
        excludeKeywords: [
            'login', 'logout', 'signin', 'signup', 'signout', 'register',
            'pay', 'payment', 'checkout', 'cart', 'buy', 'order',
            'delete', 'del', 'remove', 'reset', 'submit',
            'create', 'edit', 'update', 'download', 'export', 'exit',
            'oauth', 'auth', 'callback', 'unsubscribe',
            'vote', 'like', 'follow', 'unfollow', 'star', 'bookmark'
        ].join('\n'),
    });

    const DOWNLOAD_EXT_RE = /\.(?:zip|rar|7z|tar|gz|bz2|xz|tgz|exe|msi|dmg|pkg|deb|rpm|apk|ipa|iso|img|bin|pdf|doc|docx|xls|xlsx|ppt|pptx|csv|mp3|mp4|m4a|m4v|mkv|avi|mov|webm|flac|wav|ogg|jpg|jpeg|png|gif|webp|svg|avif|ico|bmp|tiff|woff|woff2|ttf|otf|eot|json|xml|rss|atom|torrent|crx|xpi)$/i;

    function clampHoverDelay(val) {
        const num = Number.parseInt(val, 10);
        if (Number.isNaN(num)) return DEFAULT_CONFIG.hoverDelayMs;
        return Math.min(500, Math.max(20, num));
    }

    function loadConfig() {
        let saved = {};
        try {
            const raw = GM_getValue(CONFIG_KEY);
            if (raw && typeof raw === 'object') {
                saved = raw;
            } else if (typeof raw === 'string' && raw.trim()) {
                saved = JSON.parse(raw);
            }
        } catch (_) {
            saved = {};
        }

        const merged = Object.assign({}, DEFAULT_CONFIG, saved);
        if (!['moderate', 'eager', 'conservative'].includes(merged.eagerness)) {
            merged.eagerness = DEFAULT_CONFIG.eagerness;
        }
        merged.enableBlankPrerender = Boolean(merged.enableBlankPrerender);
        merged.allowQueryLinks = Boolean(merged.allowQueryLinks);
        merged.enableCrossOriginPreconnect = Boolean(merged.enableCrossOriginPreconnect);
        merged.enableCrossOriginPrefetch = Boolean(merged.enableCrossOriginPrefetch);
        merged.debug = Boolean(merged.debug);
        merged.hoverDelayMs = clampHoverDelay(merged.hoverDelayMs);
        merged.excludeDomains = typeof merged.excludeDomains === 'string' ? merged.excludeDomains : DEFAULT_CONFIG.excludeDomains;
        merged.excludeKeywords = typeof merged.excludeKeywords === 'string' ? merged.excludeKeywords : DEFAULT_CONFIG.excludeKeywords;
        return merged;
    }

    function saveConfig(cfg) {
        const clean = {
            eagerness: ['moderate', 'eager', 'conservative'].includes(cfg.eagerness) ? cfg.eagerness : DEFAULT_CONFIG.eagerness,
            enableBlankPrerender: Boolean(cfg.enableBlankPrerender),
            allowQueryLinks: Boolean(cfg.allowQueryLinks),
            enableCrossOriginPreconnect: Boolean(cfg.enableCrossOriginPreconnect),
            enableCrossOriginPrefetch: Boolean(cfg.enableCrossOriginPrefetch),
            hoverDelayMs: clampHoverDelay(cfg.hoverDelayMs),
            debug: Boolean(cfg.debug),
            excludeDomains: String(cfg.excludeDomains ?? ''),
            excludeKeywords: String(cfg.excludeKeywords ?? ''),
        };
        GM_setValue(CONFIG_KEY, clean);
        return clean;
    }

    function getHits() {
        const val = Number(GM_getValue(HITS_KEY, 0));
        return Number.isFinite(val) && val >= 0 ? val : 0;
    }

    function isDomainExcluded(hostname, excludeDomainsStr) {
        const host = String(hostname || '').trim().toLowerCase();
        if (!host || !excludeDomainsStr) return false;
        const lines = excludeDomainsStr.split(/\r?\n/);
        for (const rawLine of lines) {
            const pattern = rawLine.trim().toLowerCase();
            if (!pattern) continue;
            if (pattern.startsWith('*.')) {
                const base = pattern.slice(2);
                if (!base) continue;
                if (host === base || host.endsWith('.' + base)) {
                    return true;
                }
            } else if (host === pattern) {
                return true;
            }
        }
        return false;
    }

    function escapeRegex(str) {
        return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    function buildKeywordRegex(keywordsStr) {
        if (!keywordsStr) return null;
        const words = keywordsStr
            .split(/\r?\n/)
            .map((w) => w.trim())
            .filter(Boolean);
        if (words.length === 0) return null;
        const escaped = words.map(escapeRegex);
        return new RegExp('(?:^|[/?&=#._-])(?:' + escaped.join('|') + ')(?:$|[/?&=#._-])', 'i');
    }

    function safeDecode(str) {
        try {
            return decodeURIComponent(str);
        } catch (_) {
            return str;
        }
    }

    function classifyLink(anchor, config, keywordRegex, currentLocation = location) {
        if (!anchor || anchor.tagName !== 'A') {
            return { kind: 'ignore', sameOrigin: false };
        }
        const rawHref = anchor.getAttribute('href');
        if (!rawHref) {
            return { kind: 'ignore', sameOrigin: false };
        }
        const trimmedRaw = rawHref.trim();
        if (
            !trimmedRaw ||
            trimmedRaw.startsWith('#') ||
            /^javascript:/i.test(trimmedRaw) ||
            /^mailto:/i.test(trimmedRaw) ||
            /^tel:/i.test(trimmedRaw)
        ) {
            return { kind: 'ignore', sameOrigin: false };
        }

        if (
            anchor.hasAttribute('download') ||
            anchor.getAttribute('role') === 'button' ||
            anchor.dataset.noPrerender !== undefined ||
            anchor.dataset.noInstant !== undefined
        ) {
            return { kind: 'skip', sameOrigin: false };
        }

        let url;
        try {
            url = new URL(anchor.href, currentLocation.href);
        } catch (_) {
            return { kind: 'ignore', sameOrigin: false };
        }

        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
            return { kind: 'ignore', sameOrigin: false };
        }

        // 阻止 HTTPS 页面降级预加载 HTTP 资源
        if (currentLocation.protocol === 'https:' && url.protocol === 'http:') {
            return { kind: 'ignore', sameOrigin: false };
        }

        const sameOrigin = url.origin === currentLocation.origin;

        // 同文档锚点跳转不预加载
        if (
            sameOrigin &&
            url.pathname === currentLocation.pathname &&
            url.search === currentLocation.search
        ) {
            return { kind: 'ignore', sameOrigin: true };
        }

        // 二进制 / 媒体 / 静态附件过滤（仅检测 pathname）
        if (DOWNLOAD_EXT_RE.test(url.pathname)) {
            return { kind: 'skip', sameOrigin };
        }

        // 含参数链接过滤
        if (!config.allowQueryLinks && url.search) {
            return { kind: 'skip', sameOrigin };
        }

        // 边界关键词过滤
        if (keywordRegex) {
            const pathAndQuery = url.pathname + url.search;
            const decoded = safeDecode(pathAndQuery);
            if (keywordRegex.test(pathAndQuery) || (decoded !== pathAndQuery && keywordRegex.test(decoded))) {
                return { kind: 'skip', sameOrigin };
            }
        }

        if (sameOrigin) {
            if (anchor.target === '_blank' && !config.enableBlankPrerender) {
                return { kind: 'skip', sameOrigin: true };
            }
            return { kind: 'same-origin', url, sameOrigin: true };
        }

        return { kind: 'cross-origin', url, sameOrigin: false };
    }

    function buildSameOriginRules(config) {
        const selectors = [
            '[data-ip-block]',
            '[download]',
            '[data-no-prerender]',
            '[data-no-instant]',
            "[href^='#']",
            "[href^='javascript:']",
            "[href^='mailto:']",
            "[href^='tel:']",
            "[role='button']",
        ];
        if (!config.enableBlankPrerender) {
            selectors.push("[target='_blank']");
        }
        if (!config.allowQueryLinks) {
            selectors.push("[href*='?']");
        }

        const where = {
            and: [
                { href_matches: '/*' },
                { not: { href_matches: '/logout' } },
                { not: { href_matches: '/logout/*' } },
                { not: { href_matches: '/signout' } },
                { not: { href_matches: '/signout/*' } },
                { not: { selector_matches: selectors.join(', ') } },
            ],
        };

        if (config.eagerness === 'eager') {
            return {
                prefetch: [{ where, eagerness: 'eager' }],
                prerender: [{ where, eagerness: 'eager' }],
            };
        }

        return {
            prerender: [{ where, eagerness: config.eagerness }],
        };
    }

    function buildCrossOriginRules(urls) {
        return {
            prefetch: [
                {
                    urls: [...urls],
                    referrer_policy: 'strict-origin-when-cross-origin',
                },
            ],
        };
    }

    function injectSpeculationScript(id, rulesObj, onCspBlocked) {
        const prev = document.getElementById(id);
        if (prev) prev.remove();

        let cspTriggered = false;
        const cspHandler = (e) => {
            if (
                /^script-src/i.test(e.violatedDirective) &&
                (e.blockedURI === 'inline' || e.blockedURI === '' || e.disposition === 'enforce')
            ) {
                cspTriggered = true;
                const el = document.getElementById(id);
                if (el) el.remove();
                if (typeof onCspBlocked === 'function') {
                    onCspBlocked(e);
                }
            }
        };

        window.addEventListener('securitypolicyviolation', cspHandler);
        setTimeout(() => {
            window.removeEventListener('securitypolicyviolation', cspHandler);
        }, CSP_DETECT_WINDOW_MS);

        const text = JSON.stringify(rulesObj);
        const parent = document.head || document.documentElement;

        try {
            if (typeof GM_addElement === 'function') {
                GM_addElement(parent, 'script', {
                    id,
                    type: 'speculationrules',
                    textContent: text,
                });
            } else {
                const script = document.createElement('script');
                script.id = id;
                script.type = 'speculationrules';
                script.textContent = text;
                parent.appendChild(script);
            }
        } catch (err) {
            if (!cspTriggered && typeof onCspBlocked === 'function') {
                onCspBlocked(err);
            }
        }
    }

    function showPrerenderBadge() {
        const host = document.createElement('div');
        host.setAttribute('data-ip-badge', '1');
        const shadow = host.attachShadow({ mode: 'closed' });
        shadow.innerHTML = `
            <style>
                :host {
                    all: initial;
                    position: fixed;
                    right: 16px;
                    bottom: 16px;
                    z-index: 2147483647;
                    pointer-events: none;
                }
                .badge {
                    font: 600 12px/1 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
                    color: #ecfdf5;
                    background: rgba(6, 78, 59, 0.92);
                    border: 1px solid rgba(52, 211, 153, 0.45);
                    padding: 8px 12px;
                    border-radius: 999px;
                    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25);
                    backdrop-filter: blur(6px);
                    opacity: 0;
                    transform: translateY(6px);
                    transition: opacity 160ms ease, transform 160ms ease;
                }
                .badge.show {
                    opacity: 1;
                    transform: translateY(0);
                }
            </style>
            <div class="badge">⚡ Prerender 秒开</div>
        `;
        (document.body || document.documentElement).appendChild(host);
        const badge = shadow.querySelector('.badge');
        requestAnimationFrame(() => badge.classList.add('show'));
        setTimeout(() => {
            badge.classList.remove('show');
            setTimeout(() => host.remove(), 200);
        }, 2500);
    }

    function getEngineStatusLabel(engine) {
        switch (engine) {
            case 'speculation-rules':
                return 'Speculation Rules（真·后台预渲染）';
            case 'fallback-prefetch':
                return '降级模式（CSP 限制或不支持，使用 link prefetch）';
            case 'excluded':
                return '当前域名已在排除名单中';
            case 'save-data':
                return '已检测到省流/慢速网络（2G），暂停预加载';
            default:
                return '未启用';
        }
    }

    function openSettingsDialog(state) {
        const existing = document.getElementById('ip-settings-host');
        if (existing) existing.remove();

        const config = loadConfig();
        const host = document.createElement('div');
        host.id = 'ip-settings-host';
        const shadow = host.attachShadow({ mode: 'closed' });

        shadow.innerHTML = `
            <style>
                :host {
                    all: initial;
                    color-scheme: light dark;
                }
                dialog {
                    box-sizing: border-box;
                    width: min(500px, calc(100vw - 32px));
                    max-height: calc(100vh - 32px);
                    margin: auto;
                    padding: 0;
                    border: 1px solid color-mix(in srgb, CanvasText 16%, transparent);
                    border-radius: 14px;
                    background: Canvas;
                    color: CanvasText;
                    font: 14px/1.5 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
                    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.32);
                    overflow: hidden;
                }
                dialog::backdrop {
                    background: rgba(0, 0, 0, 0.48);
                    backdrop-filter: blur(2px);
                }
                .wrap {
                    display: flex;
                    flex-direction: column;
                    max-height: calc(100vh - 32px);
                }
                header {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    padding: 14px 18px;
                    border-bottom: 1px solid color-mix(in srgb, CanvasText 12%, transparent);
                }
                h2 {
                    margin: 0;
                    font-size: 16px;
                    font-weight: 600;
                }
                .close-btn {
                    border: none;
                    background: transparent;
                    color: CanvasText;
                    opacity: 0.7;
                    cursor: pointer;
                    font-size: 18px;
                    line-height: 1;
                    padding: 4px 8px;
                    border-radius: 6px;
                }
                .close-btn:hover {
                    opacity: 1;
                    background: color-mix(in srgb, CanvasText 10%, transparent);
                }
                .status-bar {
                    margin: 12px 18px 0;
                    padding: 9px 12px;
                    border-radius: 8px;
                    font-size: 12px;
                    background: color-mix(in srgb, CanvasText 6%, transparent);
                    display: flex;
                    flex-direction: column;
                    gap: 3px;
                }
                .body {
                    padding: 14px 18px;
                    overflow-y: auto;
                    display: flex;
                    flex-direction: column;
                    gap: 12px;
                }
                .row {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 12px;
                }
                .row-col {
                    display: flex;
                    flex-direction: column;
                    gap: 6px;
                }
                .hint {
                    font-size: 12px;
                    opacity: 0.7;
                }
                select, input[type="number"], textarea {
                    font: inherit;
                    color: CanvasText;
                    background: Field;
                    border: 1px solid color-mix(in srgb, CanvasText 22%, transparent);
                    border-radius: 7px;
                    padding: 6px 9px;
                    box-sizing: border-box;
                }
                select {
                    max-width: 230px;
                }
                input[type="number"] {
                    width: 96px;
                }
                input[type="checkbox"] {
                    width: 17px;
                    height: 17px;
                    accent-color: #10b981;
                    cursor: pointer;
                }
                textarea {
                    width: 100%;
                    min-height: 76px;
                    resize: vertical;
                    font-size: 12px;
                    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
                }
                footer {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 8px;
                    padding: 12px 18px;
                    border-top: 1px solid color-mix(in srgb, CanvasText 12%, transparent);
                }
                .actions {
                    display: flex;
                    gap: 8px;
                }
                button.btn {
                    font: inherit;
                    padding: 7px 14px;
                    border-radius: 8px;
                    cursor: pointer;
                    border: 1px solid color-mix(in srgb, CanvasText 20%, transparent);
                    background: transparent;
                    color: CanvasText;
                }
                button.btn:hover {
                    background: color-mix(in srgb, CanvasText 8%, transparent);
                }
                button.btn-primary {
                    border-color: #059669;
                    background: #059669;
                    color: #ffffff;
                    font-weight: 500;
                }
                button.btn-primary:hover {
                    background: #047857;
                }
            </style>
            <dialog id="ip-dialog" closedby="any" aria-labelledby="ip-dialog-title">
                <div class="wrap">
                    <header>
                        <h2 id="ip-dialog-title">⚡ Instant Prerender 设置</h2>
                        <button type="button" class="close-btn" id="ip-close" aria-label="关闭">✕</button>
                    </header>
                    <div class="status-bar">
                        <div><strong>当前引擎：</strong><span id="ip-engine-text"></span></div>
                        <div><strong>真·秒开激活次数：</strong><span id="ip-hits-text"></span> 次</div>
                    </div>
                    <div class="body">
                        <label class="row">
                            <span>
                                <div>触发策略（eagerness）</div>
                                <div class="hint">moderate 悬停触发，eager 更早预取+预渲染，conservative 按下触发</div>
                            </span>
                            <select id="ip-eagerness">
                                <option value="moderate">moderate（推荐平衡）</option>
                                <option value="eager">eager（激进秒开）</option>
                                <option value="conservative">conservative（极省流）</option>
                            </select>
                        </label>
                        <label class="row">
                            <span>预渲染新标签页链接（target="_blank"）</span>
                            <input type="checkbox" id="ip-blank">
                        </label>
                        <label class="row">
                            <span>允许含参数链接（?query=1）</span>
                            <input type="checkbox" id="ip-query">
                        </label>
                        <label class="row">
                            <span>跨站自动 preconnect（预握手）</span>
                            <input type="checkbox" id="ip-preconnect">
                        </label>
                        <label class="row">
                            <span>跨站无凭据 prefetch（Chrome 隐私规则）</span>
                            <input type="checkbox" id="ip-cross-prefetch">
                        </label>
                        <label class="row">
                            <span>降级/跨站悬停延迟（毫秒，20~500）</span>
                            <input type="number" id="ip-delay" min="20" max="500">
                        </label>
                        <label class="row">
                            <span>调试模式（控制台日志 + 秒开右下角徽章）</span>
                            <input type="checkbox" id="ip-debug">
                        </label>
                        <label class="row-col">
                            <span>排除域名（每行一个，支持 *.example.com）</span>
                            <textarea id="ip-exclude-domains"></textarea>
                        </label>
                        <label class="row-col">
                            <span>排除关键词（按路径/参数边界匹配，不会误杀 reddit 等词）</span>
                            <textarea id="ip-exclude-keywords"></textarea>
                        </label>
                    </div>
                    <footer>
                        <button type="button" class="btn" id="ip-reset">恢复默认</button>
                        <div class="actions">
                            <button type="button" class="btn" id="ip-cancel">取消</button>
                            <button type="button" class="btn btn-primary" id="ip-save">保存并刷新</button>
                        </div>
                    </footer>
                </div>
            </dialog>
        `;

        (document.body || document.documentElement).appendChild(host);

        const dialog = shadow.getElementById('ip-dialog');
        const engineEl = shadow.getElementById('ip-engine-text');
        const hitsEl = shadow.getElementById('ip-hits-text');
        const elEagerness = shadow.getElementById('ip-eagerness');
        const elBlank = shadow.getElementById('ip-blank');
        const elQuery = shadow.getElementById('ip-query');
        const elPreconnect = shadow.getElementById('ip-preconnect');
        const elCrossPrefetch = shadow.getElementById('ip-cross-prefetch');
        const elDelay = shadow.getElementById('ip-delay');
        const elDebug = shadow.getElementById('ip-debug');
        const elDomains = shadow.getElementById('ip-exclude-domains');
        const elKeywords = shadow.getElementById('ip-exclude-keywords');

        function fillForm(c) {
            elEagerness.value = c.eagerness;
            elBlank.checked = c.enableBlankPrerender;
            elQuery.checked = c.allowQueryLinks;
            elPreconnect.checked = c.enableCrossOriginPreconnect;
            elCrossPrefetch.checked = c.enableCrossOriginPrefetch;
            elDelay.value = String(c.hoverDelayMs);
            elDebug.checked = c.debug;
            elDomains.value = c.excludeDomains;
            elKeywords.value = c.excludeKeywords;
        }

        engineEl.textContent = getEngineStatusLabel(state.engine);
        hitsEl.textContent = String(getHits());
        fillForm(config);

        if (!('closedBy' in HTMLDialogElement.prototype)) {
            dialog.addEventListener('click', (event) => {
                if (event.target !== dialog) return;
                const rect = dialog.getBoundingClientRect();
                const inside = (
                    rect.top <= event.clientY &&
                    event.clientY <= rect.top + rect.height &&
                    rect.left <= event.clientX &&
                    event.clientX <= rect.left + rect.width
                );
                if (!inside) dialog.close();
            });
        }

        dialog.addEventListener('close', () => host.remove());
        shadow.getElementById('ip-close').addEventListener('click', () => dialog.close());
        shadow.getElementById('ip-cancel').addEventListener('click', () => dialog.close());
        shadow.getElementById('ip-reset').addEventListener('click', () => fillForm(DEFAULT_CONFIG));
        shadow.getElementById('ip-save').addEventListener('click', () => {
            saveConfig({
                eagerness: elEagerness.value,
                enableBlankPrerender: elBlank.checked,
                allowQueryLinks: elQuery.checked,
                enableCrossOriginPreconnect: elPreconnect.checked,
                enableCrossOriginPrefetch: elCrossPrefetch.checked,
                hoverDelayMs: elDelay.value,
                debug: elDebug.checked,
                excludeDomains: elDomains.value,
                excludeKeywords: elKeywords.value,
            });
            dialog.close();
            location.reload();
        });

        dialog.showModal();
    }

    function registerMenus(state, config) {
        const host = location.hostname.toLowerCase();
        const excluded = isDomainExcluded(host, config.excludeDomains);

        GM_registerMenuCommand('⚙️ 预渲染设置', () => openSettingsDialog(state));

        if (host) {
            GM_registerMenuCommand(
                excluded ? `✅ 取消排除当前域名 (${host})` : `🚫 排除当前域名 (${host})`,
                () => {
                    const latest = loadConfig();
                    const lines = latest.excludeDomains
                        .split(/\r?\n/)
                        .map((s) => s.trim())
                        .filter(Boolean);

                    if (excluded) {
                        const filtered = lines.filter((pattern) => {
                            const p = pattern.toLowerCase();
                            if (p.startsWith('*.')) {
                                const base = p.slice(2);
                                return !(host === base || host.endsWith('.' + base));
                            }
                            return p !== host;
                        });
                        latest.excludeDomains = filtered.join('\n');
                    } else if (!isDomainExcluded(host, latest.excludeDomains)) {
                        lines.push(host);
                        latest.excludeDomains = lines.join('\n');
                    }

                    saveConfig(latest);
                    location.reload();
                }
            );
        }

        GM_registerMenuCommand(`⚡ 真·秒开命中：${getHits()} 次（点击重置）`, () => {
            if (window.confirm('确定要重置真·秒开命中统计吗？')) {
                GM_setValue(HITS_KEY, 0);
                location.reload();
            }
        });
    }

    function startEngine(state, config) {
        const keywordRegex = buildKeywordRegex(config.excludeKeywords);
        const supportsSpeculation =
            typeof HTMLScriptElement !== 'undefined' &&
            typeof HTMLScriptElement.supports === 'function' &&
            HTMLScriptElement.supports('speculationrules');

        state.engine = supportsSpeculation ? 'speculation-rules' : 'fallback-prefetch';

        // 预先标记页面上已有但不安全/需排除的同站链接，确保 Speculation Rules 忽略它们
        const initialAnchors = document.querySelectorAll('a[href]');
        for (const anchor of initialAnchors) {
            const res = classifyLink(anchor, config, keywordRegex);
            if (res.kind === 'skip' && res.sameOrigin) {
                anchor.dataset.ipBlock = '1';
            }
        }

        if (supportsSpeculation) {
            const mainRules = buildSameOriginRules(config);
            injectSpeculationScript('ip-speculation-main', mainRules, (err) => {
                state.engine = 'fallback-prefetch';
                if (config.debug) {
                    console.warn('[Instant Prerender] CSP 阻止了 inline speculationrules，已自动降级为 prefetch 模式:', err);
                }
            });
            if (config.debug) {
                console.log('[Instant Prerender] 已注入同站 Speculation Rules:', mainRules);
            }
        } else if (config.debug) {
            console.log('[Instant Prerender] 当前浏览器不支持 Speculation Rules，使用降级 prefetch 模式');
        }

        const preconnectedOrigins = new Set();
        const preconnectEls = [];
        const fallbackPrefetched = new Set();
        const fallbackEls = [];
        const crossOriginQueue = [];

        let fallbackHoverTimer = null;
        let fallbackHoverAnchor = null;
        let crossHoverTimer = null;
        let crossHoverAnchor = null;

        function ensurePreconnect(origin) {
            if (!origin || preconnectedOrigins.has(origin)) return;
            preconnectedOrigins.add(origin);
            const link = document.createElement('link');
            link.rel = 'preconnect';
            link.href = origin;
            (document.head || document.documentElement).appendChild(link);
            preconnectEls.push(link);
            if (preconnectEls.length > MAX_PRECONNECT_ORIGINS) {
                const oldest = preconnectEls.shift();
                if (oldest) oldest.remove();
            }
        }

        function ensureFallbackPrefetch(href) {
            if (!href || fallbackPrefetched.has(href)) return;
            fallbackPrefetched.add(href);
            const link = document.createElement('link');
            link.rel = 'prefetch';
            link.href = href;
            (document.head || document.documentElement).appendChild(link);
            fallbackEls.push(link);
            if (fallbackEls.length > MAX_PREFETCH_LINKS) {
                const oldest = fallbackEls.shift();
                if (oldest) oldest.remove();
            }
        }

        function queueCrossOriginSpeculation(href) {
            const idx = crossOriginQueue.indexOf(href);
            if (idx !== -1) {
                crossOriginQueue.splice(idx, 1);
            }
            crossOriginQueue.push(href);
            while (crossOriginQueue.length > MAX_CROSS_ORIGIN_PREFETCH) {
                crossOriginQueue.shift();
            }
            const rules = buildCrossOriginRules(crossOriginQueue);
            injectSpeculationScript('ip-speculation-cross', rules, () => {
                // 若受 CSP 限制则静默回退为仅 preconnect
                state.engine = 'fallback-prefetch';
            });
            if (config.debug) {
                console.log('[Instant Prerender] 更新跨站无凭据 prefetch 队列:', crossOriginQueue);
            }
        }

        function handleAnchorIntent(anchor) {
            const res = classifyLink(anchor, config, keywordRegex);

            if (res.kind === 'skip' && res.sameOrigin) {
                anchor.dataset.ipBlock = '1';
                return;
            }

            if (res.kind === 'same-origin') {
                if (state.engine === 'fallback-prefetch') {
                    if (fallbackHoverTimer) clearTimeout(fallbackHoverTimer);
                    fallbackHoverAnchor = anchor;
                    fallbackHoverTimer = setTimeout(() => {
                        fallbackHoverTimer = null;
                        if (navigator.onLine) {
                            ensureFallbackPrefetch(res.url.href);
                        }
                    }, config.hoverDelayMs);
                }
                return;
            }

            if (res.kind === 'cross-origin') {
                if (!config.enableCrossOriginPreconnect && !config.enableCrossOriginPrefetch) {
                    return;
                }
                if (crossHoverTimer) clearTimeout(crossHoverTimer);
                crossHoverAnchor = anchor;
                crossHoverTimer = setTimeout(() => {
                    crossHoverTimer = null;
                    if (!navigator.onLine) return;
                    if (config.enableCrossOriginPreconnect) {
                        ensurePreconnect(res.url.origin);
                    }
                    if (config.enableCrossOriginPrefetch && state.engine === 'speculation-rules') {
                        queueCrossOriginSpeculation(res.url.href);
                    }
                }, config.hoverDelayMs);
            }
        }

        document.addEventListener(
            'pointerover',
            (event) => {
                if (event.pointerType === 'touch') return;
                if (!event.target || typeof event.target.closest !== 'function') return;
                const anchor = event.target.closest('a');
                if (!anchor) return;
                handleAnchorIntent(anchor);
            },
            { capture: true, passive: true }
        );

        document.addEventListener(
            'focusin',
            (event) => {
                if (!event.target || typeof event.target.closest !== 'function') return;
                const anchor = event.target.closest('a');
                if (!anchor) return;
                handleAnchorIntent(anchor);
            },
            { capture: true, passive: true }
        );

        document.addEventListener(
            'pointerout',
            (event) => {
                if (!event.target || typeof event.target.closest !== 'function') return;
                const leavingAnchor = event.target.closest('a');
                if (!leavingAnchor) return;
                const enteringAnchor =
                    event.relatedTarget && typeof event.relatedTarget.closest === 'function'
                        ? event.relatedTarget.closest('a')
                        : null;
                if (leavingAnchor === enteringAnchor) return;

                if (fallbackHoverTimer && leavingAnchor === fallbackHoverAnchor) {
                    clearTimeout(fallbackHoverTimer);
                    fallbackHoverTimer = null;
                    fallbackHoverAnchor = null;
                }
                if (crossHoverTimer && leavingAnchor === crossHoverAnchor) {
                    clearTimeout(crossHoverTimer);
                    crossHoverTimer = null;
                    crossHoverAnchor = null;
                }
            },
            { capture: true, passive: true }
        );
    }

    function boot(isPrerenderHit) {
        if (window.__instantPrerenderLoaded) return;
        window.__instantPrerenderLoaded = true;

        const config = loadConfig();
        const state = { engine: 'idle' };

        if (isPrerenderHit) {
            GM_setValue(HITS_KEY, getHits() + 1);
            if (config.debug) {
                console.log('[Instant Prerender] 本页通过 Prerender 秒开激活！累计命中:', getHits());
                showPrerenderBadge();
            }
        }

        if (isDomainExcluded(location.hostname, config.excludeDomains)) {
            state.engine = 'excluded';
            registerMenus(state, config);
            return;
        }

        const conn = navigator.connection;
        if (conn && (conn.saveData || (conn.effectiveType && /2g/.test(conn.effectiveType)))) {
            state.engine = 'save-data';
            registerMenus(state, config);
            return;
        }

        startEngine(state, config);
        registerMenus(state, config);
    }

    if (document.prerendering === true) {
        document.addEventListener('prerenderingchange', () => boot(true), { once: true });
    } else {
        let activated = false;
        try {
            const navEntry = performance.getEntriesByType && performance.getEntriesByType('navigation')[0];
            activated = Boolean(navEntry && navEntry.activationStart > 0);
        } catch (_) {
            activated = false;
        }
        boot(activated);
    }
})();
