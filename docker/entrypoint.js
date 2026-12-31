#!/usr/local/bin/node
// entrypoint.js — container entrypoint for the reconciliation demo image.
//
// The base image (existdb/teipublisher:11.0.2) has no shell and no coreutils (confirmed
// empirically: no /bin/sh, no cat/ls/which) — it is Java + eXist only. Everything this
// container needs beyond that (jinks-cli, this orchestration) is supplied by copying a real
// Node.js binary in at build time (see ../Dockerfile) and never relying on shell/env
// resolution anywhere - every subprocess is spawned as `node <script.js> ...` directly, not
// via a shebang.
//
// On every boot, before anything else:
//   - replace the base image's bundled tei-publisher-lib/roaster packages with the pinned builds
//     this image carries (uninstall the bundled ones first - see replacePackage() for why simply
//     installing ours next to them is silently ineffective)
// On first boot (detected by asking the app's own manifest route whether it exists yet):
//   1. upload the reconcile profile source tree to the Jinks server's own profile registry
//   2. upload the (already-patched-in-the-image) annotate profile source tree the same way
//      - this is what keeps the annotate profile's dispatcher/field-mapping fixes in effect
//        even though they live in a profile TEI Publisher's own base image also bundles;
//        see the annotation_config_dispatcher_dormant project memory for why this specific
//        profile needed re-deploying at all
//   3. create the tp-reconc app via jinks-cli
// On every boot (first or not):
//   - upload the pre-built tei-publisher-components dist/ (see ../Dockerfile's
//     components-builder stage) into the app's own resources/lib/ collection, and
//   - apply the config.json script block $PB_COMPONENTS_SOURCE wants
// so restarting the container with a different source, or a rebuilt image with newer
// components, takes effect without a full re-init.
//
// Then it waits on the eXist child process, forwarding SIGTERM/SIGINT to it for a clean
// shutdown.

import { spawn } from 'node:child_process';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const HTTP_PORT = process.env.HTTP_PORT || '8080';
// 'self-hosted' (default): serve tei-publisher-components from the app's own resources/lib/
// (same origin, no CORS, no separate port) via base10's `script.webcomponents: "local"` mode.
// 'cdn': leave config.json's `script` block unset so base10's own template default applies
// (jsDelivr, a released @teipublisher/pb-components version) - see docker/README.md.
const PB_COMPONENTS_SOURCE = process.env.PB_COMPONENTS_SOURCE || 'self-hosted';
const APP_ABBREV = process.env.APP_ABBREV || 'tp-reconc';
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || '';
const APP_USER = process.env.APP_USER || 'tei';
const APP_PASS = process.env.APP_PASS || 'simple';

const BASE = `http://localhost:${HTTP_PORT}`;
const JINKS_SERVER = `${BASE}/exist/apps/jinks`;
const NODE_BIN = process.execPath; // the copied node binary itself, never rely on PATH/env
// `npm install -g --prefix /opt/jinks-cli ...` (see ../Dockerfile) places the package under
// lib/node_modules/, the same layout as any global npm install with a custom prefix.
const JINKS_CLI_ENTRY = '/opt/jinks-cli/lib/node_modules/@teipublisher/jinks-cli/index.js';

function log(...args) {
  console.log('[entrypoint]', ...args);
}

function basicAuthHeader(user, pass) {
  return `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
}

// node's fetch has no timeout of its own, so a wedged server turns into a boot that hangs (or dies
// with a bare "TypeError: fetch failed" the moment the socket drops) instead of one that retries.
// Observed: on first boot, right after `jinks create`, the ODD recompile POST never returned while
// an unrelated request was aborted mid-flight; every request here is to localhost, so generous
// per-request limits cost nothing in the normal case.
const QUICK_TIMEOUT = 120000; // single small file, a metadata read, a readiness probe
const RECOMPILE_TIMEOUT = 300000; // a full ODD recompile really is minutes' worth of work

async function waitReady(timeoutMs = 180000) {
  const url = `${JINKS_SERVER}/`;
  const deadline = Date.now() + timeoutMs;
  log(`waiting for ${url} ...`);
  for (;;) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(QUICK_TIMEOUT) });
      if (res.status === 200) {
        log('eXist is ready.');
        return;
      }
    } catch {
      // connection refused while Jetty is still starting - expected, keep polling
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${url}`);
    }
    await new Promise(r => setTimeout(r, 3000));
  }
}

async function isAppInitialized() {
  try {
    const res = await fetch(`${BASE}/exist/apps/${APP_ABBREV}/api/reconcile`, {
      signal: AbortSignal.timeout(QUICK_TIMEOUT),
    });
    return res.status === 200;
  } catch {
    return false;
  }
}

async function runXQuery(query) {
  const envelope = `<query xmlns="http://exist.sourceforge.net/NS/exist" wrap="no"><text><![CDATA[${query}]]></text></query>`;
  const res = await fetch(`${BASE}/exist/rest/db`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/xml',
      Authorization: basicAuthHeader(ADMIN_USER, ADMIN_PASS),
    },
    body: envelope,
    signal: AbortSignal.timeout(QUICK_TIMEOUT),
  });
  const text = await res.text();
  if (!res.ok || text.includes('<exception>')) {
    throw new Error(`XQuery failed (HTTP ${res.status}): ${text.slice(0, 500)}`);
  }
  return text;
}

// The base image ships its own builds of tei-publisher-lib (6.1.2 in 11.0.2) and roaster (1.13.1).
// Installing our builds *next to* them is not an upgrade: eXist resolves an imported module URI
// against the installed packages, caches that resolution for the life of the JVM, and keeps using
// the bundled package. Verified on 11.0.2: roaster 2.1.5 could be installed and deployed
// successfully, and the app still ran 1.13.1's code - its route regex is unanchored, so
// /api/reconcile/v0.2 kept answering with the manifest instead of 404. `repo:install-and-deploy-
// from-db` alone does not displace the bundled package either. Uninstalling the bundled package
// first (repo:undeploy + repo:remove, the documented uninstall sequence) leaves ours as the only
// installed version, which is what module resolution then finds.
//
// /exist/autodeploy is not an alternative: it dedupes purely by package ID ("Application package
// ... already installed. Skipping."), i.e. it never compares versions, so dropping a newer .xar
// there silently loses to the stock build.
//
// Both replacements must run *before* the first request that compiles one of the app's API modules
// (see main()) - the cached resolution cannot be changed afterwards without restarting eXist.
async function replacePackage({ uri, xarPath, dbPath, label, pkgPrefix }) {
  const expectedDir = path.basename(xarPath, '.xar');
  const installedDirs = async () =>
    (await readdir('/exist/data/expathrepo'))
      .filter(name => name.startsWith(pkgPrefix))
      .sort();
  const installedPackages = async () =>
    (await runXQuery(`
      import module namespace repo="http://exist-db.org/xquery/repo";
      string-join(repo:list(), codepoints-to-string(10))
    `))
      .split('\n')
      .map(pkg => pkg.trim())
      .filter(Boolean);

  // Restart of a container that already ran this: ours is the only installed version, nothing to
  // do. Keeps a restart from churning the package (and from briefly leaving it uninstalled).
  const dirs = await installedDirs();
  if (dirs.length === 1 && dirs[0] === expectedDir && (await installedPackages()).includes(uri)) {
    log(`${label} is already the only installed version (${expectedDir}) - nothing to replace`);
    return;
  }

  if ((await installedPackages()).includes(uri)) {
    const previous = await installedDirs();
    await runXQuery(`
      import module namespace repo="http://exist-db.org/xquery/repo";
      (try { repo:undeploy("${uri}") } catch * { () },
       repo:remove("${uri}"))
    `);
    if ((await installedPackages()).includes(uri)) {
      throw new Error(`Failed to uninstall the previously installed ${label}`);
    }
    log(`uninstalled the previously installed ${previous.join(', ') || label}`);
  }

  const xar = await readFile(xarPath);
  const put = await fetch(`${BASE}/exist/rest${dbPath}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/octet-stream',
      Authorization: basicAuthHeader(ADMIN_USER, ADMIN_PASS),
    },
    body: xar,
  });
  if (![200, 201].includes(put.status)) {
    throw new Error(`Failed to upload ${path.basename(xarPath)}: HTTP ${put.status}`);
  }
  await runXQuery(`
    import module namespace repo="http://exist-db.org/xquery/repo";
    repo:install-and-deploy-from-db("${dbPath}")
  `);
  log(`installed ${label} as the only installed version`);
}

// Cheap provenance line: the package directories under eXist's expath storage are what module
// resolution actually sees, so logging them makes an inert "upgrade" obvious in the boot log.
async function logInstalledPackages() {
  const dirs = await readdir('/exist/data/expathrepo');
  const relevant = dirs
    .filter(name => name.startsWith('roaster-') || name.startsWith('tei-publisher-lib-'))
    .sort();
  log(`package versions in /exist/data/expathrepo: ${relevant.join(', ') || '(none)'}`);
}

// A generated app inherits its EXPath package dependencies from base10's profile manifest, and the
// base10 bundled with this image still declares `roaster semver="1"` (a 1.x range). This image
// installs roaster 2.1.5, which that declaration excludes, so widen it to `semver-min 1 /
// semver-max 2` - the same declaration upstream's tei-publisher-jinks `base10` carries - in the
// Jinks-registered profile (what generation actually reads), before any app is created or updated.
// `semver-max="2"` behaves as "2.x allowed": verified that a generated app declaring that range
// accepts the 2.1.5 package (2.1.5 was installed and deployed successfully).
async function widenBase10RoasterDependency() {
  const url = `${BASE}/exist/rest/db/apps/jinks/profiles/base10/config.json`;
  const res = await fetch(url, { headers: { Authorization: basicAuthHeader(ADMIN_USER, ADMIN_PASS) } });
  if (!res.ok) {
    throw new Error(`Failed to read base10's config.json: HTTP ${res.status}`);
  }
  const config = await res.json();
  const deps = config?.pkg?.dependencies;
  if (!Array.isArray(deps)) {
    throw new Error("base10's config.json has no pkg.dependencies array");
  }
  const roaster = deps.find((dep) => dep && dep.package === 'http://e-editiones.org/roaster');
  if (!roaster) {
    throw new Error("base10's config.json declares no roaster dependency");
  }
  if (roaster['semver-min'] === '1' && roaster['semver-max'] === '2' && !('semver' in roaster)) {
    log('base10 already declares roaster 1-2 - nothing to widen');
    return;
  }
  delete roaster.semver;
  roaster['semver-min'] = '1';
  roaster['semver-max'] = '2';
  const put = await fetch(url, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: basicAuthHeader(ADMIN_USER, ADMIN_PASS),
    },
    body: JSON.stringify(config, null, 4),
  });
  if (![200, 201].includes(put.status)) {
    throw new Error(`Failed to widen base10's roaster dependency: HTTP ${put.status}`);
  }
  log("widened base10's roaster dependency to 1-2, so roaster 2.x is allowed");
}

// The app generated by an *older* build of this image still carries the 1.x-only roaster
// dependency in its own expath-pkg.xml (generated once, at creation). Widening base10 does not
// retroactively change it, so rewrite the declaration in place when it is still the narrow one.
// Deliberately surgical: this is a generated file, and only the roaster dependency is touched.
async function ensureAppRoasterDependency() {
  const path = `/exist/rest/db/apps/${APP_ABBREV}/expath-pkg.xml`;
  const res = await fetch(`${BASE}${path}`, { headers: { Authorization: basicAuthHeader(ADMIN_USER, ADMIN_PASS) } });
  if (!res.ok) {
    throw new Error(`Failed to read the app's expath-pkg.xml: HTTP ${res.status}`);
  }
  const xml = await res.text();
  const patched = xml.replace(
    /(<dependency\s+package="http:\/\/e-editiones\.org\/roaster")\s+semver="1"(\s*\/?>)/,
    '$1 semver-min="1" semver-max="2"$2'
  );
  if (patched === xml) {
    log("app's expath-pkg.xml already admits roaster 2.x (or declares no roaster dependency)");
    return;
  }
  const put = await fetch(`${BASE}${path}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/xml',
      Authorization: basicAuthHeader(ADMIN_USER, ADMIN_PASS),
    },
    body: patched,
  });
  if (![200, 201].includes(put.status)) {
    throw new Error(`Failed to widen the app's roaster dependency: HTTP ${put.status}`);
  }
  log("widened the app's own expath-pkg.xml roaster dependency to 1-2");
}

const CONTENT_TYPES = {
  '.json': 'application/json',
  '.xql': 'application/xquery',
  '.xqm': 'application/xquery',
  '.xml': 'application/xml',
  // `.odd` MUST be uploaded as XML, not left to the octet-stream fallback. eXist only keeps a
  // resource in its XML store when the PUT's Content-Type is an XML type; anything else becomes a
  // *binary* resource, and Jinks copies such a file into the generated app byte-for-byte, binary
  // resource type included. base10's post-generation hook (`custom-odd-install`) then cannot
  // `doc-available()` it and stamps `resources/odd/template.odd.xml` over it - and that template's
  // <schemaSpec source="teipublisher.odd"/> points at the very ODD being replaced, so
  // `odd:get-compiled` recurses into itself until the JVM throws StackOverflowError and the whole
  // package deploy (and with it `jinks update --reinstall`) fails with a bare 500. Confirmed live:
  // a binary teipublisher.odd in the Jinks registry produced exactly that. Non-XML payloads (.js,
  // .json, .css, .png, ...) are *correctly* binary resources; only XML documents must be XML here.
  '.odd': 'application/xml',
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.html': 'text/html',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

async function walk(dir, base = dir, out = [], skip = new Set(['doc', 'node_modules', '.git'])) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && skip.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walk(full, base, out, skip);
    } else {
      out.push(path.relative(base, full));
    }
  }
  return out;
}

// Idempotently create every collection in `target`'s path plus every directory under
// `localDir` needed to hold `files` (relative paths), then PUT each file with a
// Content-Type matched to its extension. Mirrors
// skills/teipublisher-reconciliation-testing/scripts/ci-bootstrap-profile.sh, generalized
// for any target collection (profile registration, or an app's own resources/).
// A Content-Type of text/html (or other XML-ish types) makes eXist's REST PUT attempt to
// parse the body as well-formed XML before storing it - confirmed empirically: a stray
// unescaped "&" in dist/api.html's inline CSS (`@import url('...&display=swap')`, completely
// normal, valid HTML/CSS, just not valid XML) makes the PUT fail with a bare 400 and no body.
// Third-party build output (tei-publisher-components' dist/) can't be assumed XML-well-formed,
// so its .html files are uploaded as application/octet-stream instead - safe there, since
// nothing under resources/lib/ needs its .html served with a specific MIME type (the actual
// component loading only touches .js files, which keep their real Content-Type). This must
// NOT apply to the reconcile/annotate profile trees: their .html page templates are read back
// by Jinks' own templating engine as XML (doc()), not served as static files, and need to
// stay stored as proper XML resources.
function contentTypeFor(rel, { htmlAsBinary = false } = {}) {
  const ext = path.extname(rel);
  if (ext === '.html' && htmlAsBinary) return 'application/octet-stream';
  return CONTENT_TYPES[ext] || 'application/octet-stream';
}

async function deployTree(localDir, files, target, opts = {}) {
  const dirs = new Set();
  for (const rel of files) {
    let d = path.dirname(rel);
    while (d && d !== '.') {
      dirs.add(d);
      d = path.dirname(d);
    }
  }
  const dirList = [target, ...[...dirs].map(d => `${target}/${d}`)];

  const mkcolFn = `
    declare function local:mkcol($path as xs:string) {
        if (xmldb:collection-available($path)) then ()
        else
            let $parent := substring-before($path, "/" || tokenize($path, "/")[last()])
            let $name := tokenize($path, "/")[last()]
            return (
                if ($parent = "" or xmldb:collection-available($parent)) then () else local:mkcol($parent),
                xmldb:create-collection($parent, $name),
                sm:chown(xs:anyURI($path), "${APP_USER}"),
                sm:chgrp(xs:anyURI($path), "${APP_USER}"),
                sm:chmod($path, "rwxrwxr-x")
            )
    };
    for $d in (${dirList.map(d => `"${d}"`).join(', ')}) return local:mkcol($d)
  `;
  await runXQuery(mkcolFn);

  for (const rel of files) {
    const localPath = path.join(localDir, rel);
    const ct = contentTypeFor(rel, opts);
    const body = await readFile(localPath);
    const res = await fetch(`${BASE}/exist/rest${target}/${rel}`, {
      method: 'PUT',
      headers: {
        'Content-Type': ct,
        Authorization: basicAuthHeader(ADMIN_USER, ADMIN_PASS),
      },
      body,
    });
    if (![200, 201].includes(res.status)) {
      throw new Error(`Failed to upload ${rel} to ${target}: HTTP ${res.status}`);
    }
  }
  log(`deployed ${files.length} files to ${target}`);
}

async function deployProfileTree(localDir, profileName) {
  const files = await walk(localDir);
  await deployTree(localDir, files, `/db/apps/jinks/profiles/${profileName}`);
}

// Uploads the pre-built tei-publisher-components dist/ into the app's own resources/lib/ -
// what base10's `script.webcomponents: "local"` mode expects (see base.html's
// `[% elif $script?webcomponents = 'local' %]` branch, which serves from exactly this path,
// same origin as the app itself - no separate server/port/CORS needed). Run on every boot,
// not just first boot, so a rebuilt image's newer components reach an app on a persisted
// volume without a full re-init.
async function deployComponents() {
  const localDir = '/opt/pb-components/dist';
  const files = await walk(localDir, localDir, [], new Set(['node_modules', '.git']));
  await deployTree(localDir, files, `/db/apps/${APP_ABBREV}/resources/lib`, { htmlAsBinary: true });

  // pb-page.js's i18next backend loads translations from `resources/i18n/{{ns}}/{{lng}}.json`,
  // resolved relative to wherever the component script itself was loaded from - i.e.
  // `resources/i18n/`, a sibling of `resources/lib/` above, NOT bundled inside dist/. Confirmed
  // missing empirically: without this, generic UI strings (search.placeholder, login.user,
  // browse.items, facets.*, ...) rendered as their raw i18next keys instead of translated text.
  const i18nDir = '/opt/pb-components/i18n';
  const i18nFiles = await walk(i18nDir, i18nDir, [], new Set(['node_modules', '.git']));
  await deployTree(i18nDir, i18nFiles, `/db/apps/${APP_ABBREV}/resources/i18n`);
}

function spawnNode(args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(NODE_BIN, args, { stdio: 'inherit', ...opts });
    child.on('exit', code => {
      if (code === 0) resolve();
      else reject(new Error(`${args.join(' ')} exited with code ${code}`));
    });
    child.on('error', reject);
  });
}

function jinksCliCommonArgs() {
  return ['-s', JINKS_SERVER, '-u', APP_USER, '-p', APP_PASS, '-q'];
}

async function createApp() {
  // app-config.json's pkg.abbrev must match $APP_ABBREV (jinks create <abbrev> and the
  // config file's own pkg.abbrev both feed into the same app identity) - rewrite it into a
  // temp file rather than assuming the baked-in template's default ("tp-reconc") is what
  // was actually requested.
  const template = JSON.parse(await readFile(path.join(HERE, 'app-config.json'), 'utf8'));
  template.pkg = { ...(template.pkg || {}), abbrev: APP_ABBREV };
  const configPath = path.join(os.tmpdir(), 'app-config.json');
  await writeFile(configPath, JSON.stringify(template, null, 2));

  await spawnNode([JINKS_CLI_ENTRY, 'create', APP_ABBREV, '-c', configPath, ...jinksCliCommonArgs()]);
  log(`created app "${APP_ABBREV}"`);
}

// annotate's own ODD is restored into the app explicitly. Symptom (confirmed on
// existdb/teipublisher:10.0.0 and 11.0.2, independent of app config/extends order or which
// profiles are included - reproduced with jinntap removed entirely and with "annotate" moved
// first in `extends`; the same hook also runs on `jinks update --reinstall`, so this is called on
// every boot, see below): this profile's
// `resources/odd/annotations.odd` is replaced by base10's blank starter
// (`teip:custom-odd-install` in its `setup.xql`), discarding every one of annotate's
// elementSpecs - the cssClass="annotation ... authority" rules pb-view-annotate.js depends on to
// make entity mentions clickable at all.
//
// Root cause, established later: the profile upload used to store `.odd` files as binary
// resources (`.odd` was missing from CONTENT_TYPES, so it fell back to octet-stream). eXist only
// keeps a resource in its XML store for an XML Content-Type, and Jinks copies such a file into
// the app byte-for-byte *including* its binary resource type. The hook then fails its
// `doc-available()` check - not because the file is absent, but because it is not an XML
// document - and stamps the starter over it. CONTENT_TYPES now maps `.odd` to application/xml,
// so the uploaded file is a real XML resource and the hook is satisfied (verified: a fresh boot
// and a `--reinstall` both keep all 18 of annotations.odd's elementSpecs). The restore below
// stays as defence in depth - it is idempotent and cheap, and this hook has bitten twice before.
async function restoreAnnotationsOdd() {
  const localPath = '/opt/profiles/annotate/resources/odd/annotations.odd';
  const body = await readFile(localPath);
  const res = await fetch(`${BASE}/exist/rest/db/apps/${APP_ABBREV}/resources/odd/annotations.odd`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/xml',
      Authorization: basicAuthHeader(APP_USER, APP_PASS),
    },
    body,
  });
  if (![200, 201].includes(res.status)) {
    throw new Error(`Failed to restore annotations.odd: HTTP ${res.status}`);
  }
  log('re-applied annotate\'s annotations.odd (base10 stubs any ODD that is not stored as XML; idempotent)');
}

// The base image's own demo apps ("tei-publisher", "tp-serafin", "tp-workbench") were generated
// from a profile set that predates the 6.4.2 fix: their modules/lib/api/document.xql imports the
// XSL-FO module *statically* -
//
//     import module namespace xslfo="http://exist-db.org/xquery/xslfo" at "java:org.exist...";
//
// - so with the module unavailable (docker/harden-conf.js, matching eXist 6.4.2's defaults) the
// module does not compile, and because modules/lib/api.xql imports it, *every* route of those apps
// answers 400 with err:XQST0059 - not just /api/document/{id}/pdf. Upstream base10 fixed this
// (util:import-module + function-lookup inside try/catch, so only the PDF export fails); the copies
// baked into this base image predate that commit, and this image must not depend on a newer base
// image for something as cheap as rewriting one declaration. Our own generated app already comes
// from the fixed profile, so the discovery below simply never matches it.
//
// Rewriting in place, guarded by exact strings, so an unknown variant is left alone and reported
// instead of being half-patched. Idempotent (a file without the static import is skipped), which is
// also why it can disappear without a trace once TP 11.x ships apps generated from the fixed
// profile: then nothing matches and this function does nothing.
const XSLFO_STATIC_IMPORT =
  'import module namespace xslfo="http://exist-db.org/xquery/xslfo" at "java:org.exist.xquery.modules.xslfo.XSLFOModule";';
const XSLFO_STATIC_CALL = 'let $output := xslfo:render($fo, "application/pdf", (), $config:fop-config)';
const XSLFO_LAZY_CALL = `let $render := dapi:xslfo-render()
                            let $output :=
                                if (exists($render)) then
                                    $render($fo, "application/pdf", (), $config:fop-config)
                                else
                                    error($errors:NOT_IMPLEMENTED, "PDF output via XSL-FO is not available: " ||
                                        "the XSL-FO module (org.exist.xquery.modules.xslfo.XSLFOModule) is not enabled in eXist's conf.xml")`;
const XSLFO_LAZY_HELPER = `(:~
 : The render function of the XSL-FO module, or the empty sequence if the module is not
 : enabled in conf.xml (eXist 6.4.2 ships it disabled). The module is imported at runtime, so
 : this module still compiles without it and only the PDF export fails.
 :)
declare %private function dapi:xslfo-render() as function(*)? {
    try {
        util:import-module(
            xs:anyURI("http://exist-db.org/xquery/xslfo"),
            "xslfo",
            xs:anyURI("java:org.exist.xquery.modules.xslfo.XSLFOModule")
        ),
        function-lookup(QName("http://exist-db.org/xquery/xslfo", "render"), 4)
    } catch * {
        ()
    }
};`;

// Returns the patched source, or null when the file is not the expected variant.
function enableLazyXslfo(source) {
  const importLine = new RegExp(
    '^import module namespace xslfo="[^"]*" at "java:org\\.exist\\.xquery\\.modules\\.xslfo\\.XSLFOModule";\\r?\\n',
    'm'
  );
  if (!importLine.test(source) || !source.includes(XSLFO_STATIC_CALL)) return null;
  let out = source.replace(importLine, '').replace(XSLFO_STATIC_CALL, XSLFO_LAZY_CALL);
  const at = out.indexOf('declare function dapi:pdf(');
  if (at < 0) return null;
  out = `${out.slice(0, at)}${XSLFO_LAZY_HELPER}\n\n${out.slice(at)}`;
  // The xslfo prefix is unbound now: any remaining qualified call would be a compile error.
  return out.includes('xslfo:render') ? null : out;
}

// Escape a string for use inside an XQuery *double-quoted* string literal. The needle above is
// full of double quotes (it is a literal import statement), and interpolating it raw terminates
// the literal - observed as `err:XPST0003 unexpected token: http` at boot.
function xqueryString(value) {
  return value.replace(/"/g, '""');
}

async function patchStaticXslfoImport() {
  // One string, one row per line: the REST service serialises a sequence of strings with no
  // separator at all (verified), so the newlines have to be part of the value.
  const list = (
    await runXQuery(`
      let $rows :=
        for $app in xmldb:get-child-collections("/db/apps")
        let $file := "/db/apps/" || $app || "/modules/lib/api/document.xql"
        where util:binary-doc-available($file)
          and contains(util:binary-to-string(util:binary-doc($file)), "${xqueryString(XSLFO_STATIC_IMPORT)}")
        order by $app
        return string-join(($app, $file), "\t")
      return string-join($rows, codepoints-to-string(10))
    `)
  ).trim();
  if (!list) return log('XSL-FO module: no app needs the lazy import patch');

  for (const line of list.split('\n')) {
    const [app, file] = line.split('\t');
    const source = Buffer.from(
      (await runXQuery(`util:binary-doc("${file}")`)).trim(),
      'base64'
    ).toString('utf8');
    const patched = enableLazyXslfo(source);
    if (!patched) {
      log(`XSL-FO module: ${app} has an unrecognized document.xql variant - left untouched`);
      continue;
    }
    // Stored through XQuery rather than a REST PUT: a PUT to an existing .xql is answered by
    // *executing* the module (HTTP 400 "No function call details were provided"), and xmldb:store
    // keeps the resource's owner/group/mode and its binary type - both verified on 11.0.2.
    const payload = Buffer.from(patched, 'utf8').toString('base64');
    await runXQuery(`
      let $file := "${file}"
      let $content := util:binary-to-string(xs:base64Binary("${payload}"))
      return xmldb:store(
        util:collection-name($file), util:document-name($file), $content, "application/xquery"
      )
    `);
    log(`XSL-FO module: ${app}'s document.xql now imports the module lazily (only /pdf can fail)`);
  }
}

// Applied on every boot, not just first boot, so restarting the container with a different
// $PB_COMPONENTS_SOURCE takes effect without a full re-init.
//
// Two steps, both required: PUTting config.json alone is NOT enough - confirmed empirically.
// base.html's `[% if $script?webcomponents = ... %]` branches read from
// modules/generated-config.xql, a file *generated at app-creation/update time* from
// base10/modules/generated-config.tpl.xqm - it does not re-read config.json live per request.
// `jinks update` (no -c needed - it diffs the app's own already-stored config.json against
// what it last generated from) is what actually regenerates that module; skipping it leaves
// the raw config.json changed but every already-compiled page still serving the old value.
async function applyComponentsConfig() {
  const current = await fetch(`${BASE}/exist/rest/db/apps/${APP_ABBREV}/config.json`, {
    headers: { Authorization: basicAuthHeader(ADMIN_USER, ADMIN_PASS) },
  }).then(r => r.json());

  if (PB_COMPONENTS_SOURCE === 'self-hosted') {
    current.script = { webcomponents: 'local' };
  } else {
    // 'cdn': drop any override so base10's own template default (jsDelivr, a released
    // @teipublisher/pb-components version) applies - the same thing every other,
    // non-self-hosted TEI Publisher app does.
    delete current.script;
  }

  const res = await fetch(`${BASE}/exist/rest/db/apps/${APP_ABBREV}/config.json`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: basicAuthHeader(ADMIN_USER, ADMIN_PASS),
    },
    body: JSON.stringify(current, null, 2),
  });
  if (![200, 201].includes(res.status)) {
    throw new Error(`Failed to apply config.json: HTTP ${res.status}`);
  }

  await spawnNode([JINKS_CLI_ENTRY, 'update', APP_ABBREV, ...jinksCliCommonArgs()]);
  log(`applied script.webcomponents for PB_COMPONENTS_SOURCE=${PB_COMPONENTS_SOURCE}`);
}

async function main() {
  // 'java' resolves via PATH (Node's spawn() does its own PATH lookup, no shell needed) -
  // the base image's own default Entrypoint already relies on the same resolution.
  const exist = spawn('java', ['org.exist.start.Main', 'jetty'], {
    stdio: 'inherit',
  });
  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.on(sig, () => exist.kill(sig));
  }
  exist.on('exit', code => process.exit(code ?? 0));

  await waitReady();

  // Replace the base image's bundled builds *first*: eXist caches the package it resolved for a
  // module URI for the life of the JVM, so this has to happen before any request compiles one of
  // the app's API modules (isAppInitialized() below, and every /api/... request after it).
  await replacePackage({
    uri: 'http://e-editiones.org/roaster',
    xarPath: '/opt/app/roaster-2.1.5.xar',
    dbPath: '/db/roaster-2.1.5.xar',
    label: 'roaster 2.1.5',
    pkgPrefix: 'roaster-',
  });
  await replacePackage({
    uri: 'http://existsolutions.com/apps/tei-publisher-lib',
    xarPath: '/opt/app/tei-publisher-lib-6.2.0.xar',
    dbPath: '/db/tei-publisher-lib-6.2.0.xar',
    label: 'tei-publisher-lib 6.2.0',
    pkgPrefix: 'tei-publisher-lib-',
  });
  await logInstalledPackages();

  // Independent of the app we generate, but before anything can request those apps: their
  // document.xql must not carry a static import of a module this image disables in conf.xml.
  await patchStaticXslfoImport();

  // Must happen before the app is generated: base10's manifest is what every generated app's
  // expath-pkg.xml inherits its dependencies from.
  await widenBase10RoasterDependency();

  if (!(await isAppInitialized())) {
    log(`"${APP_ABBREV}" not found - running first-boot setup...`);
    // base10 FIRST and before createApp(): it is the foundation the other profiles compose onto,
    // and this image carries a patched copy (see ../Dockerfile's COPY comment) that the base
    // image's bundled base10 lacks.
    await deployProfileTree('/opt/profiles/base10', 'base10');
    // Re-widen directly after uploading base10: that upload replaces base10/config.json, i.e. the
    // manifest widened a few lines above. Idempotent (and a no-op for this repo's copy, which
    // already declares semver-min 1 / semver-max 2).
    await widenBase10RoasterDependency();
    await deployProfileTree('/opt/profiles/reconcile', 'reconcile');
    await deployProfileTree('/opt/profiles/annotate', 'annotate');
    // Patched stock profile (see ../Dockerfile's COPY comment): fixes a missing
    // features.forms.enabled flag that otherwise silently disables fore.js/fore.css loading.
    await deployProfileTree('/opt/profiles/forms', 'forms');
    await createApp();
  } else {
    log(`"${APP_ABBREV}" already exists - skipping first-boot setup.`);
  }

  // Restore the ODD on *every* boot, not just first-boot: `jinks update <app> --reinstall` (the
  // deterministic, non-interactive way to regenerate the app) re-runs the same post-generation
  // hook and stamps the blank starter ODD over it again - confirmed on TEI Publisher 11.0.2, where
  // the file dropped from 10 KB of elementSpecs to a 1.3 KB stub and every `annotation ... authority`
  // cssClass disappeared from /api/parts output, i.e. the editor silently lost all entity markup.
  // It runs before the ODD recompile below so the restored file is what gets compiled.
  await restoreAnnotationsOdd();
  await ensureAppRoasterDependency();

  // Run on every boot, not just first-boot: on a persisted volume, an app created by an older
  // build of this image could still be bound to the stock (buggy) tei-publisher-lib, and a
  // package upgrade alone does not retroactively fix already-compiled transform/*.xql files -
  // recompiling ODDs every boot is what actually makes an upgrade take effect. (The packages
  // themselves were already replaced at the top of main(), before anything could cache a
  // resolution to the bundled versions.)
  // /api/odd is gated by x-constraints (roaster's auth.xql: authenticated-but-not-yet-
  // authorized reads as a plain 401 "Access denied", same shape as a bad password) checked
  // against the app-user's group membership - immediately after `jinks create` returns, that
  // membership hasn't always propagated yet (confirmed empirically: the identical request,
  // retried a few seconds later by hand, succeeds). Retry instead of trusting the first attempt.
  // A *thrown* error counts as an attempt too: an aborted or dropped connection is as transient as
  // a 401 here, and letting it escape main() would kill the container instead of retrying.
  let recompileStatus;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const recompile = await fetch(`${BASE}/exist/apps/${APP_ABBREV}/api/odd`, {
        method: 'POST',
        headers: { Authorization: basicAuthHeader(APP_USER, APP_PASS) },
        signal: AbortSignal.timeout(RECOMPILE_TIMEOUT),
      });
      recompileStatus = recompile.status;
      if (recompileStatus === 200) break;
    } catch (err) {
      recompileStatus = `error: ${err.message}`;
    }
    log(`recompile ODDs attempt ${attempt}: HTTP ${recompileStatus} - retrying...`);
    await new Promise(resolve => setTimeout(resolve, attempt * 1000));
  }
  log(`recompiled ODDs: HTTP ${recompileStatus}`);

  await deployComponents();
  await applyComponentsConfig();
  log('Ready:');
  log(`  App:        ${BASE}/exist/apps/${APP_ABBREV}`);
  log(`  Reconcile:  ${BASE}/exist/apps/${APP_ABBREV}/api/reconcile`);
}

main().catch(err => {
  console.error('[entrypoint] FATAL:', err);
  process.exit(1);
});
