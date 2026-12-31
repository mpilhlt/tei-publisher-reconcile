#!/usr/local/bin/node
// harden-conf.js — disable in eXist 6.4.x exactly the builtin modules that eXist 6.4.2 disables
// by default: jndi, mail, sql and xslfo.
//
// 6.4.2's own conf.xml turns them off with this reasoning (quoted from the distribution):
//
//   "The jndi, mail, sql and xslfo modules connect to other hosts, or read files of the server,
//    for whoever calls them: any user who may have a query executed. They are disabled. [...]
//    A module which is not listed here cannot be imported, also not by the name of its class
//    with a location hint (import module ... at "java:...")."
//
// This image is built on `existdb/teipublisher:11.0.2`, the newest TEI Publisher release as of
// 2026-12, and that bundles eXist 6.4.0 - whose conf.xml still enables all four (verified: the
// image's /exist/etc/conf.xml is byte-identical to a stock 6.4.0 distribution). Rather than stay
// exposed until a TP release based on 6.4.2 appears, apply the module half of 6.4.2's hardening
// here. It is the half a 6.4.0 server understands: `network-access-group` and `submission` are
// 6.4.2 *code*, not just config, so they cannot be retrofitted this way and simply arrive with
// the base image.
//
// The point is not only defence in depth: running the test suite with these modules unavailable
// is what proves the claim that this project's code does not depend on them (see
// .github/workflows/ci.yml, which runs the same script against the CI container).
//
// Usage:
//   node harden-conf.js <conf.xml>            rewrite in place (idempotent)
//   node harden-conf.js <conf.xml> --check    exit 1 if any of the four is still enabled

// CommonJS and plain 'fs' on purpose: this also has to run under the node a developer happens to
// have (e.g. 15 from nvm here, which predates both `node:` specifiers and ESM auto-detection), not
// only the node:22 that gets copied into the image.
const { readFileSync, writeFileSync } = require('fs');

const MODULES = ['jndi', 'mail', 'sql', 'xslfo'];
const MARKER = 'disabled by docker/harden-conf.js';
const NOTE = `            <!--
                jndi, mail, sql and xslfo are ${MARKER}, as in eXist
                6.4.2's own conf.xml: they connect to other hosts, or read files of the server,
                for whoever calls them. A module which is not listed here cannot be imported,
                not even by the name of its class with a location hint (import module ... at
                "java:..."). To re-enable one, restore its element from the upstream 6.4.x
                conf.xml, and mind who may submit queries.
            -->`;

// Find the <module> elements in a conf.xml, skipping anything already inside a comment. Returns
// { start, end, uri } offsets for each, where [start, end) covers the whole element (start tag
// through `</module>` for elements with children, the self-closing tag otherwise).
function findModules(src) {
    const found = [];
    let i = 0;
    while (i < src.length) {
        if (src.startsWith('<!--', i)) {
            const close = src.indexOf('-->', i + 4);
            i = close < 0 ? src.length : close + 3;
            continue;
        }
        if (src.startsWith('<module', i) && /[\s>]/.test(src[i + 7] ?? '>')) {
            const gt = src.indexOf('>', i);
            if (gt < 0) break;
            const tag = src.slice(i, gt + 1);
            let end = gt + 1;
            if (!tag.endsWith('/>')) {
                const close = src.indexOf('</module>', gt);
                if (close < 0) break;
                end = close + '</module>'.length;
            }
            const uri = (tag.match(/\buri="([^"]+)"/) || [])[1] ?? '';
            found.push({ start: i, end, uri, name: uri.match(/\/xquery\/([a-z0-9_-]+)$/)?.[1] });
            i = end;
            continue;
        }
        i++;
    }
    return found;
}

function enabledForbidden(src) {
    return findModules(src)
        .map(m => m.name)
        .filter(name => MODULES.includes(name));
}

// Widen [start, end) to swallow the indentation in front of the element and the newline after it,
// so removing an element does not leave a blank line or a stray run of spaces behind.
function lineSpan(src, start, end) {
    let from = start;
    while (from > 0 && (src[from - 1] === ' ' || src[from - 1] === '\t')) from--;
    let to = end;
    while (to < src.length && (src[to] === ' ' || src[to] === '\t')) to++;
    if (src[to] === '\r') to++;
    if (src[to] === '\n') to++;
    return [from, to];
}

// Index of the first character of the line containing $pos.
function lineStart(src, pos) {
    let i = pos;
    while (i > 0 && src[i - 1] !== '\n') i--;
    return i;
}

function harden(src) {
    const enabled = findModules(src).filter(m => MODULES.includes(m.name));
    if (enabled.length === 0) return { xml: src, removed: [] };

    // Remove from the end so earlier offsets stay valid.
    let xml = src;
    for (const m of [...enabled].reverse()) {
        const [from, to] = lineSpan(xml, m.start, m.end);
        xml = xml.slice(0, from) + xml.slice(to);
    }

    const removed = enabled.map(m => m.name);
    if (!xml.includes(MARKER)) {
        // Anchor the note where the first removed element used to be, i.e. right before whatever
        // now occupies its place, so it sits inside <builtin-modules> next to its siblings.
        const anchor = findModules(xml).find(m => m.name === 'persistentlogin') ?? findModules(xml)[0];
        if (anchor) {
            const at = lineStart(xml, anchor.start);
            xml = `${xml.slice(0, at)}${NOTE}\n${xml.slice(at)}`;
        }
    }
    return { xml, removed };
}

const [file, flag] = process.argv.slice(2);
if (!file) {
    console.error('usage: harden-conf.js <conf.xml> [--check]');
    process.exit(2);
}

const source = readFileSync(file, 'utf8');
if (flag === '--check') {
    const still = enabledForbidden(source);
    if (still.length > 0) {
        console.error(`${file}: still enabled: ${still.join(', ')}`);
        process.exit(1);
    }
    console.log(`${file}: jndi, mail, sql and xslfo are all disabled`);
    process.exit(0);
}

const { xml, removed } = harden(source);
if (removed.length === 0) {
    console.log(`${file}: already hardened, nothing to do`);
    process.exit(0);
}
if (!xml.includes('</builtin-modules>')) {
    console.error(`${file}: refusing to write - <builtin-modules> is gone, the file was not the expected shape`);
    process.exit(1);
}
const remaining = enabledForbidden(xml);
if (remaining.length > 0) {
    console.error(`${file}: refusing to write - still enabled after rewriting: ${remaining.join(', ')}`);
    process.exit(1);
}
writeFileSync(file, xml);
console.log(`${file}: disabled ${removed.join(', ')}`);
