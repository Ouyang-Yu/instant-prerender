import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const scriptPath = path.resolve(__dirname, '../instant-prerender.user.js');
const code = fs.readFileSync(scriptPath, 'utf8');

// 1. Verify UserScript metadata headers
assert.match(code, /^\/\/\s+@namespace\s+https:\/\/github\.com\/Ouyang-Yu\/instant-prerender$/m);
assert.match(code, /^\/\/\s+@license\s+MIT$/m);
assert.match(
    code,
    /^\/\/\s+@updateURL\s+https:\/\/raw\.githubusercontent\.com\/Ouyang-Yu\/instant-prerender\/main\/instant-prerender\.user\.js$/m
);
assert.match(
    code,
    /^\/\/\s+@downloadURL\s+https:\/\/raw\.githubusercontent\.com\/Ouyang-Yu\/instant-prerender\/main\/instant-prerender\.user\.js$/m
);
assert.doesNotMatch(code, /@require\s+/);
assert.doesNotMatch(code, /@resource\s+/);

// 2. Extract pure helper functions and test edge cases
const start = code.indexOf('const DEFAULT_CONFIG =');
const end = code.indexOf('function injectSpeculationScript');
assert(start > 0 && end > start, 'Failed to locate helper block in instant-prerender.user.js');

const helperSource =
    code.slice(start, end) +
    '\nreturn { DEFAULT_CONFIG, DOWNLOAD_EXT_RE, isDomainExcluded, buildKeywordRegex, classifyLink, buildSameOriginRules, buildCrossOriginRules };';

const helpers = new Function('location', helperSource)({
    href: 'https://example.com/blog/post-1',
    origin: 'https://example.com',
    protocol: 'https:',
    pathname: '/blog/post-1',
    search: '',
});

const kwRegex = helpers.buildKeywordRegex(helpers.DEFAULT_CONFIG.excludeKeywords);

function makeAnchor(href, opts = {}) {
    const u = new URL(href, 'https://example.com/blog/post-1');
    return {
        tagName: 'A',
        href: u.href,
        target: opts.target || '',
        dataset: opts.dataset || {},
        getAttribute(name) {
            if (name === 'href') return opts.rawHref !== undefined ? opts.rawHref : href;
            if (name === 'role') return opts.role || null;
            return null;
        },
        hasAttribute(name) {
            return Boolean(opts.download && name === 'download');
        },
    };
}

// Keyword boundary checks
assert.equal(helpers.classifyLink(makeAnchor('https://reddit.com/r/programming'), helpers.DEFAULT_CONFIG, kwRegex).kind, 'cross-origin');
assert.equal(helpers.classifyLink(makeAnchor('https://example.com/model/gpt'), helpers.DEFAULT_CONFIG, kwRegex).kind, 'same-origin');
assert.equal(helpers.classifyLink(makeAnchor('https://example.com/display/item'), helpers.DEFAULT_CONFIG, kwRegex).kind, 'same-origin');
assert.equal(helpers.classifyLink(makeAnchor('https://example.com/user/logout'), helpers.DEFAULT_CONFIG, kwRegex).kind, 'skip');
assert.equal(helpers.classifyLink(makeAnchor('https://example.com/post?action=delete'), helpers.DEFAULT_CONFIG, kwRegex).kind, 'skip');
assert.equal(helpers.classifyLink(makeAnchor('https://example.com/order/pay-now'), helpers.DEFAULT_CONFIG, kwRegex).kind, 'skip');
assert.equal(helpers.classifyLink(makeAnchor('https://example.com/item_edit'), helpers.DEFAULT_CONFIG, kwRegex).kind, 'skip');

// File extension checks (pathname only)
assert.equal(helpers.classifyLink(makeAnchor('https://claude.ai/chat'), helpers.DEFAULT_CONFIG, kwRegex).kind, 'cross-origin');
assert.equal(helpers.classifyLink(makeAnchor('https://web.dev/articles'), helpers.DEFAULT_CONFIG, kwRegex).kind, 'cross-origin');
assert.equal(helpers.classifyLink(makeAnchor('https://app.io/docs'), helpers.DEFAULT_CONFIG, kwRegex).kind, 'cross-origin');
assert.equal(helpers.classifyLink(makeAnchor('https://example.com/file.zip?token=123'), helpers.DEFAULT_CONFIG, kwRegex).kind, 'skip');
assert.equal(helpers.classifyLink(makeAnchor('https://example.com/report.PDF'), helpers.DEFAULT_CONFIG, kwRegex).kind, 'skip');

// Protocol downgrade & same-document hash checks
assert.equal(helpers.classifyLink(makeAnchor('http://insecure.example.com/page'), helpers.DEFAULT_CONFIG, kwRegex).kind, 'ignore');
assert.equal(helpers.classifyLink(makeAnchor('#section-2'), helpers.DEFAULT_CONFIG, kwRegex).kind, 'ignore');
assert.equal(helpers.classifyLink(makeAnchor('javascript:void(0)'), helpers.DEFAULT_CONFIG, kwRegex).kind, 'ignore');

// Target _blank toggle check
assert.equal(
    helpers.classifyLink(makeAnchor('/next', { target: '_blank' }), { ...helpers.DEFAULT_CONFIG, enableBlankPrerender: true }, kwRegex).kind,
    'same-origin'
);
assert.equal(
    helpers.classifyLink(makeAnchor('/next', { target: '_blank' }), { ...helpers.DEFAULT_CONFIG, enableBlankPrerender: false }, kwRegex).kind,
    'skip'
);

// Domain wildcard exclusion checks
assert.equal(helpers.isDomainExcluded('alipay.com', '*.alipay.com'), true);
assert.equal(helpers.isDomainExcluded('pay.alipay.com', '*.alipay.com'), true);
assert.equal(helpers.isDomainExcluded('fakealipay.com', '*.alipay.com'), false);

// Speculation Rules JSON checks
for (const eagerness of ['moderate', 'eager', 'conservative']) {
    const rules = helpers.buildSameOriginRules({ ...helpers.DEFAULT_CONFIG, eagerness });
    const parsed = JSON.parse(JSON.stringify(rules));
    assert(Array.isArray(parsed.prerender) && parsed.prerender.length === 1);
    assert.equal(parsed.prerender[0].eagerness, eagerness);
    if (eagerness === 'eager') {
        assert(Array.isArray(parsed.prefetch) && parsed.prefetch.length === 1);
    } else {
        assert.equal(parsed.prefetch, undefined);
    }
}

const cross = helpers.buildCrossOriginRules(['https://a.test/1', 'https://b.test/2']);
assert.deepEqual(cross.prefetch[0].urls, ['https://a.test/1', 'https://b.test/2']);
assert.equal(cross.prefetch[0].referrer_policy, 'strict-origin-when-cross-origin');

console.log('ALL_VERIFY_TESTS_PASSED');
