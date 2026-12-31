# Open questions and deferred work

Items surfaced while implementing the 1.0-draft changes of Dec 2026 (version negotiation,
reconciliation-api/specs #78, and the `matchType` requirements, #201) that were **deliberately not
resolved** then — either because they need a decision from upstream, or because resolving them is
disproportionate to the risk right now.

Everything here is a *known* gap, not an oversight: the runtime behavior and the conformance gates
are green as of `2026-12-31`, last verified on the demo image `tp-reconc-demo:2026-12-31-0ddd425`
(TEI Publisher **11.0.2** on eXist 6.4.0 with 6.4.2's module restrictions, roaster **2.1.5**;
XQSuite 84/84 in 5 suites on the demo app *and* on the legacy-convention app, Cypress 107/107
across the eight maintained specs, the entity-identifier specs green against both conventions,
CORS check, and both local testbenches — artifacts under `reconcile/doc/testbench-runs/`,
labelled with that tag).

## Platform: TEI Publisher 11.0.2

- **The demo image is now built on `existdb/teipublisher:11.0.2`** (was `10.0.0`). That image ships
  jinks 11.0.2, `base10` 1.1.0, jinks-templates 1.4.2, roaster 1.13.1 and `tei-publisher-lib` 6.1.2;
  this image replaces the latter two with the fork's roaster **2.1.5** and `tei-publisher-lib`
  **6.2.0**. `jinks-cli` moved from 2.4.0 to **2.6.0** — it is a client of the Jinks server's HTTP
  API, so it has to match jinks 11, not the other way round. Both `create` and `update --reinstall`
  were exercised against 11.0.2 by hand.
- **Replacing a package the image bundles means uninstalling it first.** eXist resolves an imported
  module URI to one of the installed packages and caches that for the life of the JVM, so a newer
  version installed *alongside* the bundled one is silently inert. That is what the roaster upgrade
  initially looked like: 2.1.5 was installed, deployed and satisfied the app's
  `semver-min 1 / semver-max 2` range, while the app kept running 1.13.1 — observable only because
  1.13.1's route regex is unanchored, so `/api/reconcile/v0.2` answered with the manifest instead of
  "no such route". `docker/entrypoint.js` now does `repo:undeploy` + `repo:remove` for roaster and
  `tei-publisher-lib` on every boot, installs its own build as the only installed version, and logs
  the resulting package versions (`package versions in /exist/data/expathrepo: roaster-2.1.5,
  tei-publisher-lib-6.2.0`). `reconcile.cy.js` has a regression test for the observable half: a path
  that merely *starts* with a declared route must not be answered by it.
- **Roaster moved from the 1.x backport to the 2.x line** (`feature/reconcile`, 2.1.5), which is
  where upstream's route-anchoring fix actually lives and which the widened app-level dependency now
  admits. 2.0's one breaking change — array-typed and repeating form fields are delivered as arrays
  rather than scalars — is covered by the reconciliation and annotate suites, both green. The 1.x
  backport (1.13.3) is kept so the same fixes can reach 1.x deployments; see the roaster section.
- **Nothing else functional had to change.** Beyond the package replacement above, no profile source
  needed editing for the platform upgrade; the same XQSuite and GUI tests pass unchanged, and the
  Cypress API count grew from 68 to 70 only because of regression tests added along the way.
- **Three operational differences, all now handled:**
  - `/exist/apps/jinks/` answers **302** (to `browse.html`) instead of 200, so readiness probes must
    follow redirects.
  - `jinks update <app> --reinstall` used to leave `resources/odd/annotations.odd` as base10's
    blank starter ODD (10344 → 1324 bytes, and zero `annotation … authority` cssClasses in
    `/api/parts` output). The entrypoint's restore ran on first boot only, so a reinstalled app
    silently lost all entity markup; it now runs on every boot, before the ODD recompile. **Root
    cause found later:** `.odd` was missing from the upload
    Content-Type map, so the registry copy was stored as a *binary* eXist resource; Jinks propagates
    that resource type into the app, base10's `teip:custom-odd-install` hook then fails its
    `doc-available()` check and stamps the starter — whose `<schemaSpec source="teipublisher.odd"/>`
    points at itself. For `annotations.odd` that merely blanks it (still compiles); for
    `teipublisher.odd` itself it makes `odd:get-compiled` recurse until
    `java:java.lang.StackOverflowError`, killing `--reinstall` with a bare 500 and leaving the app
    unroutable. Both `docker/entrypoint.js` and `scripts/ci-bootstrap-profile.sh` now map `.odd` to
    `application/xml`, and `scripts/upload-profile.sh` verifies it after every upload.
  - The annotation toolbar needs ~1830 px for a single row (see the layout section below).
- **The published images (`:0.1.3`, `:latest`) still contain the 10.0.0 build** and only move to
  this one when a release is cut.

## eXist 6.4.2: hardening the local test/demo images (temporary)

eXist **6.4.2** disables four builtin modules by default and forbids importing them even by naming
their Java class, restricts `http:send-request` to the `network-access-group`
(`system-network`), and makes filesystem access dba-only. This project's own code is indifferent to
all of it (verified: no `at "java:"`, no `http:`/`file:`/`process:`/`xslfo:`, and `base10` already
imports optional modules lazily and runs network operations from a setgid `api-network.xql`), so
nothing had to change in `reconcile`/`annotate`. The *images* are a different matter, though, and
two things are deliberately temporary — remove them when the platform moves on:

- **`docker/harden-conf.js` applies the module half of 6.4.2's `conf.xml` to the 6.4.0 base image.**
  `existdb/teipublisher:11.0.2` (the newest release, 2026-11-18) bundles eXist **6.4.0**, whose
  `conf.xml` is byte-identical to a stock 6.4.0 distribution, i.e. `jndi`, `mail`, `sql` and
  `xslfo` are all enabled. Rather than stay exposed until a 6.4.2-based TP release exists, the image
  strips those four `<module>` elements at build time (idempotent, self-checking, `--check` mode),
  and `.github/workflows/ci.yml` applies the same script to the CI container plus an assertion that
  the four module URIs really are unimportable before any test runs. The point is as much the
  assertion as the hardening: it turns "our code does not depend on them" from an assumption into
  something the suite proves on every run. Only the *module* half can be retrofitted — the network
  and `submission` restrictions are 6.4.2 **code**, not config, and arrive with the base image.
  Note the limit of this on 6.4.0: `util:import-module` **with a `java:` class hint still resolves**
  even for a module removed from `conf.xml` (measured on both: 6.4.0 → `IMPORTED`, 6.4.2 →
  `err:XQST0059`), so a static `at "java:…"` import keeps working here. That is exactly why the
  next item exists.
- **`docker/entrypoint.js` rewrites the base image's own demo apps' `document.xql` on every boot**
  (`patchStaticXslfoImport()`). `tei-publisher`, `tp-serafin` and `tp-workbench` all carry the same
  `modules/lib/api/document.xql` that imports the XSL-FO module statically; because
  `modules/lib/api.xql` (the shared router) imports that module, on 6.4.2 **every** route of those
  apps would answer 400 `err:XQST0059`, not just `/api/document/{id}/pdf`. They were generated from
  the `base10` profile bundled in the image, which predates the upstream fix. The patch is guarded by
  exact strings (an unrecognized variant is reported, not half-rewritten), idempotent, and skips our
  own app — which comes from this repo's fixed `base10` anyway. **It becomes a silent no-op once the
  base image ships apps generated from the fixed profile**, so it needs no removal, only deletion
  for tidiness.

Both should go as soon as the platform allows:

- **Upgrade to TEI Publisher 11.1 (or whichever release is based on eXist 6.4.2) when it ships.**
  Then: re-pin `docker/Dockerfile` and `.github/workflows/ci.yml` (`TEIPUB_IMAGE`) to it, keep the
  `--check` invocation in the `confhard` stage (harmless and still a guard once the base image is
  already hardened — the transform finds nothing to remove), and delete both the transform stage and
  `patchStaticXslfoImport()` once supporting a 6.4.0/6.4.1 base is no longer a goal. Re-run the full
  gate afterwards: the 6.4.2 network/submission restrictions arrive with that image, and while the
  code is expected to be indifferent, "expected" is not "verified" — in particular re-check the
  `annotate` editor's GUI specs (they exercise the most routes) and the testbench, which is
  unauthenticated.
- **Notify `tei-publisher-app` upstream: it needs two changes to run on eXist 6.4.2.** jinks
  `base10` already has both (upstream `70c673c0`, "fail gracefully if XSLFO module is not enabled",
  2026-12-23 — on `main`, i.e. *after* `v11.0.2`), the older `tei-publisher-app` lineage has
  neither:
  1. `modules/lib/api/document.xql` imports the XSL-FO module statically
     (`import module namespace xslfo="http://exist-db.org/xquery/xslfo" at "java:…XSLFOModule";`)
     and calls `xslfo:render(...)`. On 6.4.2 that fails at **compile** time, and since
     `modules/lib/api.xql` imports this module, the whole app answers 400 on every route. Fix: copy
     `base10`'s pattern — a `%private dapi:xslfo-render()` that does `util:import-module` +
     `function-lookup` inside `try/catch`, returning `()`, and make the PDF route raise
     `$errors:NOT_IMPLEMENTED` when it comes back empty. That is also what this repo's CI matrix
     workaround stands in for: `.github/workflows/ci.yml` gates on 6.4.0/6.4.1 and keeps
     `release`/`latest` (→ 6.4.2) as non-gating rows until this lands.
  2. The IIIF proxy (`modules/iiif-api.xql`, imported by the shared router) and the NLP module
     (`modules/lib/api/nlp.xql`) call `http:send-request` from the ordinary, non-setgid `api.xql`.
     Since 6.4.2 only members of dba or of `system-network` may connect to other hosts, those routes
     fail at runtime for any other user. Fix: the recipe `base10` uses — a setgid
     `modules/lib/api-network.xql` (owner admin, group `system-network`, mode `rwxr-Sr-x`, applied
     by the post-install hook — `post-install.xql` there, `post-install.tpl.xql` in base10 — the
     same way `api-dba.xql` is already setgid `dba` for pdflatex) that exposes only the network
     operations through the router's `lookup`, with those operations declared in the spec so they
     can be restricted to a group of users.

The image also patches `tei-publisher-lib` (built from `./tei-publisher-lib`) and roaster (2.1.5) at
boot rather than at build time — those are not temporary, see the package-replacement notes above.

## Roaster: version floor and upstream

- **The profile cannot require the roaster version it was developed against.** `base10` pins
  roaster to a 1.x *range*, and what lands in a generated app's own `expath-pkg.xml` depends on
  the Jinks server that generates it, not on this profile:
  - the `base10` shipped in the `existdb/teipublisher` images (both 10.0.0 and 11.0.2) declares just
    `semver="1"`, i.e. the EXPath SemVer range `≥1.0.0 <2.0.0`;
  - `tei-publisher-jinks`' own `base10` on `main` declares `semver-min 1` / `semver-max 2`.

  Neither has a floor at 1.13.3, so a generated app may run roaster 1.11.0 while the
  reconciliation profile may need 1.13.3. Tightening the declaration is not a portable fix either:
  `semver-min`/`semver-max` support landed only in **jinks 11.x** (jinks `2d2b3c75`, first released
  in 11.0.0; the `![[ ]]` conditional attributes it relies on in jinks-templates `e7e2ec6`, first in
  1.4.0) and is silently dropped on a 10.x Jinks server. And EXPath SemVer is not an operator
  syntax: probing `repo:install-and-deploy` against an installed 1.13.3, `"1"` (range), `"1.13"`
  (x-range) and `"1.13.3"` (exact) all resolve, while `"1.13.2"`/`"1.99.0"` fail as expected and
  `">=1.13.3"`, `">=1.13.3, <2"`, `">=1.13.3 <2"` are rejected outright ("Invalid SemVer … does not
  match EXPath SemVer Regex"). So a floor is not expressible at all — which is why this image pins a
  build by *replacing* the bundled package rather than by declaring one, and why the generated app's
  own declaration only ever says `semver-min 1 / semver-max 2`.
  - This mattered less than expected: the variant media types are now declared in the OpenAPI
    `requestBody.content` (`application/reconciliation.v1+json`, `.v0.2+json`), and roaster's
    *format* mapping already understood `+json` back in 1.11.0 — only its *acceptance* check
    required an exact declaration. So an app on an older 1.x roaster still parses a mirrored
    `Content-Type` correctly for **these** routes.
  - The generic roaster fix (RFC 6839 suffix matching in `body:content-type`) is what allows
    *any* client-chosen `+json` type on *any* route without enumerating it in a spec. It is on our
    fork's `feature/reconcile` (2.1.5, what this image runs) and `fix/roaster-1.x-route-regex`
    (1.13.3, the 1.x backport).
  - **Decision needed:** pursue both branches upstream, or drop them and rely on per-spec
    declarations (plus a documented roaster floor for those routes).
- **No upstream pull request exists yet** for either roaster branch. Open PRs (or an issue referencing eeditiones/roaster
  #122 and the body/content-type behavior) before deleting the local branches, or expect the fix to
  be lost on the next rebase.

## Version negotiation semantics

- **`Reconciliation-Version` is our invention.** The 1.0-draft §"Version Negotiation" only defines
  `Content-Type`, `Vary: Accept` and the optional `Link …; rel="profile"` — all three of which we
  send, with `Link` matching the spec's example URIs exactly. The extra header is informational,
  and its value (`1.0`) does not match the manifest's `"1.0-draft"`. **Confirm with upstream**
  whether they are specifying such a header; if so, adopt their name and value vocabulary, if not,
  consider dropping it (it is one more thing for caches/proxies to disagree about).
- **`Accept` takes precedence over `?version=`.** Justified by "services SHOULD only apply fallback
  when no reconciliation-specific media type is supplied in `Accept`", but the spec never states
  the precedence between the two mechanisms. Related: `?version=` exists here because the
  testbench sends no reconciliation `Accept` and has no version selector; if upstream ever adds
  one, the query parameter becomes purely a convenience.
- **The 0.2-shaped manifest still advertises `versions: ["0.2", "1.0-draft"]`.** Harmless for
  the bench (both shapes must validate) and truthful about the *endpoint*, but a strict 0.2 client
  is told about a version it cannot request without an `Accept` header. Alternative: advertise
  only `["0.2"]` in the 0.2 representation. Needs a decision because the bench picks the highest
  advertised version it knows.

## `matchType` (422)

- **A *missing* `matchType` is reported as `"(missing)"` with 422**, not 400. The spec makes the
  field required and says 422 is for unsupported conditions; a missing required field is arguably a
  400. **Confirm upstream intent** — this is easy to change (one list of values in
  `reconc:unsupported-match-types`).
- **Only 1.0-draft array batches are checked.** 0.2 and form-encoded bodies have no `matchType`
  field, so they cannot trigger the check. If a future 0.2 client sends one inside a form-encoded
  `queries=` JSON string, it is ignored rather than rejected. (Deliberate: 0.2 semantics are
  "unknown condition fields do not exist".)
- **Error bodies are always `application/json`,** including the 406 and 422 responses. The spec
  only shows that for 406; nothing suggests a protocol media type for errors. Confirm that a
  conformance test does not require otherwise.

## Profile packaging and documentation divergences

- **`reconcile/` and `tei-publisher-jinks/profiles/reconcile/` are not identical**, by design:
  - the local `config.json` carries `skipSource` (for `repo.xml`, `expath-pkg.xml`, `build.xml`,
    legacy of the standalone profile) which the published profile does not;
  - doc/comment paths reference `reconc-specs/…` locally and the published spec URLs in the
    profile;
  - the GUI Cypress test (`test/cypress/e2e/gui/annotate-reconciliation.cy.js`) and
    `doc/testbench-runs/` exist only locally, since they depend on the demo app's `tp-reconc`
    abbreviation and demo data. The shipped API test still hardcodes one demo path
    (`/db/apps/tp-reconc/data/registers/persons.xml`); its other fixtures already use
    `Cypress.config('baseUrl')`, so deriving that one from the base URL would make the profile's
    suite runnable in any generated app.
  Decide whether the published profile should also ship the GUI test (parameterized by abbrev) or
  whether the local-only split stays.
- **`docker/README.md` documents the image tag convention**, but published images are still
  `0.1.3` / `latest` from before the negotiation work. A release tagging the current state (and
  matching `ghcr.io/mpilhlt/...`) is outstanding.

## Annotate editor: layout does not fit narrower viewports (CSS bug)

Not a reconciliation issue — found while recreating the documentation figures — and **not fixed**.

- **Symptom.** At a 1280 px window the annotation editor's `main` keeps a width of about 1188 px and
  the details panel (`fx-fore.edit-panel`) starts at ~1200 px and is 558 px wide, so the page lays
  out at ~1758 px regardless of the viewport. Below that width the page overflows horizontally
  (details panel clipped or pushed off-screen); the editor is only usable on very wide screens.
- **v11 makes it worse.** The 11.0.2 toolbar is wider (it keeps the zoom in/out pair inline that the
  10.0.0 layout already had, plus wider button groups), so at 1760 px it wraps onto a second row;
  a single-row toolbar needs a viewport of about 1830 px (measured: one row at 1920, two at 1760).
- **Where.** `annotate/resources/css/annotate.css`: the editor's two columns are sized with fixed
  pixel-ish widths (and a fixed `--...-width`), so `main` never shrinks. Likely fix: let the main
  column be `min-width: 0; flex: 1 1 auto` and give the edit panel a `flex: 0 0 min(35%, 560px)`,
  then check the `pb-view`/`fx-fore` grid at 1024/1280/1440 px.
- **Consequence for the docs.** All annotation figures have to be captured at ~1920 px wide (see
  below), which makes body text in them small at the documented display widths (700 px, 500 px).

## Documentation in the demo image

- **The `docs` profile cannot be used to ship documentation in the demo image yet.** A DocBook
  source requested with `?odd=docbook.odd` comes back **untransformed**:
  `/api/parts/doc%2Freconcile.xml/json?odd=docbook.odd` returns raw
  `<section>`/`<title>`/`<para>`/`<imagedata>` elements (styled only by `docbook.css`), so headings
  lose their formatting and figures render as plain text — no `<img>` is ever emitted. The same
  request against `https://tei-publisher.org` (11.x) returns proper `<div class="tei-section">`/`<p>`/… markup and renders images, so this is a platform version gap,
  not a problem with the reconciliation sources (`annotations.xml` behaves identically locally).
  Setting `odd` in the page template's `defaults` makes no difference.
  - **Re-checked on 11.0.2 (2026-12-30): still broken, and now more precisely located.** A probe
    app extending `base10` + `docs` renders `/api/parts/doc%2Fannotations.xml/html?odd=docbook.odd`
    as raw `<section>`/`<title>`/`<para>` with no `<img>`; `/doc/annotations.xml` (the static
    template route) likewise returns the source verbatim. Copying `docbook.odd` + `docbook.css`
    into the app's `resources/odd` and compiling it (`POST /api/odd?odd=docbook.odd` → 200,
    `transform/docbook-{web,print,epub,fo,markdown,docx}.xql` all generated) does **not** change
    the output either — so on 11.0.2 the ODD compiles fine and it is the parts/render step that
    ignores it, not the compile step that fails as on 10.0.0.
- **What ships instead.** The `reconcile` profile ships a self-contained page template,
  `templates/reconcile.html`, plus `resources/css/reconcile-docs.css` and the three figures in
  `resources/images/`. It is served as `/<abbrev>/reconcile.html` and the demo app's `menu.items`
  (in `docker/app-config.json`) links to it as *Reconciliation API*. Because it is plain HTML it is
  independent of the DocBook/ODD toolchain and works on both 10.0.0 and 11.0.2. Revisit this
  decision (i.e. switch to the `docs` profile and the DocBook sources) once the demo image is based
  on a platform where `odd=docbook.odd` actually transforms DocBook.

## Documentation figures

- **The three reconciliation figures were recreated on 2026-12-30 and re-shot on TEI Publisher
  11.0.2** the same day. They live in `tei-publisher-jinks/profiles/reconcile/resources/images/`
  (that is what `templates/reconcile.html` loads) and are mirrored byte-identically into
  `profiles/docs/data/doc/` for the DocBook/website version of the same text. The old ones showed a
  manifest with `versions: ["1.0-draft"]` only, a v9-era annotation UI, a clipped details panel
  and — in the detail figure — un-executed XQuery source instead of the entity preview.
  - They are full-window captures of the generated demo app (`tp-reconc`), i.e. they show
    `localhost:8080` URLs, which is consistent with the rest of the documentation but not with a
    published deployment.
  - The captions were checked against the new content; the only change needed was dropping "two"
    from "two GND candidates" in `annotations.xml` (the list now visibly shows many).
  - `ann-init.png` and `ann-toolbar.png` were re-shot in the same pass, since the v11 toolbar
    differs (see the layout section above). Capture script: `/tmp/opencode/pw/figs-v11.js`-style
    Playwright runs (not committed — see below).
- **The figures are shot at 1920 px wide** (was 1760) so that v11's annotation toolbar stays on one
  row; see the annotate layout section. They are fine at the documented 700 px/500 px display
  widths, but the body text in them is small.
- **No capture script is committed.** The figure workflow is a handful of ad-hoc Playwright scripts
  in `/tmp` (viewport + device scale factor, shadow-DOM clicks to open the annotation popup and the
  look-up panel, a desktop user agent so lobid.org answers the GND look-ups). Re-deriving them is
  the slow part of any future figure refresh; committing one parameterised script would be worth it
  if the figures are ever regenerated again.
- **The remaining `ann-*.png` figures were not re-shot** (the exceptions are the two above). They date
  from Feb 2025 (TEI Publisher 9/10 era) and show the pre-`pico`/Jinks layout, German UI language and
  the old toolbar. Most of them document UI that still exists, so they are stale rather than wrong;
  re-shooting all of them needs a repeatable capture script per flow (annotation types, review
  across collection, nested annotations, playground, Airtable tutorial) and is left for a dedicated
  pass.
- **`tei-publisher-app/data/doc/` is the copy published on tei-publisher.org.** It is kept
  byte-identical for the shared `ann-*.png` files; the reconciliation docs were backported there
  (see the README of that repository) rather than left frozen.

## `schema/jinks.json` rejects every config.json

Own issue/PR for `eeditiones/jinks`, deliberately **kept out of this branch** — it is unrelated to
the reconciliation/annotate work and would have mixed an upstream-wide defect fix into it.

- **The defect.** `schema/jinks.json`'s root `patternProperties` block exists only to declare the
  `$replace` merge directive, but it reads `"^[^$].*": {"type": "object", ...}`. `patternProperties`
  applies *in addition to* `properties`, so it says every top-level value must be a JSON object —
  and therefore rejects `id`, `label`, `description`, `type`, `depends`, `order`, `version`, … in
  **every** config file. Measured with ajv 8.20 (draft-07) on the schema exactly as committed:
  **36 of 36** shipped `profiles/*/config.json` are invalid, including ones this project never
  touched. As of `2026-12-31` the file is byte-identical to `eeditiones/jinks` `main`
  (`1866720ae74137aa732916baa3cdaa0b68edcbfa`), so the fork is not the cause.
- **Why nobody noticed.** `test/cypress/e2e/validate.cy.js` does not validate against the schema
  file: it registers a *reduced* copy — `{$schema, $id, type, properties, required,
  additionalProperties: true}` — which throws `patternProperties` away. So the suite is green while
  the schema itself is unusable for validation, and `$replace` has no test at all. (The schema is
  not dead weight regardless: `resources/scripts/jinn-monaco-editor.js` fetches it to drive
  completion in the app's JSON config editor, which is why an undescribed setting still matters —
  see below.)
- **The fix, tried and reverted** (re-apply as-is for the PR): make the `$replace` rule conditional
  on the value actually being an object —

  ```json
  "patternProperties": {
      "^[^$].*": {
          "if": { "type": "object" },
          "then": { "properties": { "$replace": { ... unchanged ... } } }
      }
  }
  ```

  With that one change the same 36 files validate (`0 invalid`) and nothing gets looser for
  non-objects. Then un-strip `validate.cy.js` (register the schema file itself) so the block is
  covered — that flips the suite from `5 passing, 2 failing` (before) to `7 passing` (after).
  Worth deciding in the same PR whether `$replace` should be declared *per object* with merge
  semantics instead of globally by pattern.
- **Related, same area: settings that are shipped but undescribed.** `additionalProperties: true`
  everywhere means this never fails validation, it only means no completion and free typos. Found
  while auditing: `features.dts`, `features.playground`, `features.register.map`,
  `features.jinntap.default-format`, `features.browse.{sort,field}.default`, `features.browse.read-only`,
  `features.toolbar.progress.enabled`, `defaults.{direction,odd-root,odd-internal,upload}`,
  `indexing.{tei,jats,docbook}`, `pkg.{dependencies,permissions}`, `static.collections`,
  `test.cypress.env`, `theme.{texture,layout.*,fonts.content.line-height,landing.*}`,
  `collection-config.doc.media`. `describePath()` in `validate.cy.js` can assert these once the
  schema validates for real.

## Annotated document ↔ local register entry: known rough edges

Found while writing the roundtrip tests (`annotate/test/cypress/e2e/api/roundtrip.cy.js`,
`annotate/test/cypress/e2e/gui/annotate-roundtrip.cy.js`, `base10/test/xqsuite/registers-roundtrip.xqm`).
None of them breaks the contract those tests pin (document = identity, entry = prose), but each is
a paper cut worth fixing deliberately rather than by accident:

- **`DELETE /api/register/{id}` is a stub.** `rapi:delete` answers `204` and returns
  `"Entry not deleted, this feature is not yet implemented"` — the entry stays. Every spec that
  creates an entry therefore deletes it with an XQuery update, and `annotate-register-editor.cy.js`
  used to leak its fixture on every run because its `after()` relied on that route. Finish the
  handler (and keep the specs' XQuery cleanup as a second check) before documenting deletion as a
  feature anywhere.
- **`rapi:local-search-strings` repeats a person's label once per `persName`.** It collects
  `$entry//tei:persName` (main *and* sort form), so a person yields `["Heyn, Piet", "Heyn, Piet"]`;
  the popup and the `strings` array of `GET /api/register/{type}/{id}` show the duplicate. Dedupe
  (or restrict to `@type="main"` plus variants) — pinned as-is in
  `registers-roundtrip.xqm` so a change is a deliberate test change.
- **`Custom.info()` can never reject, so its fallback is dead code.** It asks the *unprefixed*
  `ReconciliationService` connector first (that connector accepts every id), and this app's own
  `/api/reconcile/preview` answers `200` with the literal text "Entity not found." for an unknown
  id. A missing entity therefore renders a successful, empty-looking preview instead of falling
  through to the next connector or the JSON dump. Works out visually ("not found" is shown), but
  the ordering is accidental: ask the register first (it already does), then only connectors whose
  `accepts(id)` is true, and treat a "not found" preview as a miss.
- **Attribute order in a saved document follows `map:keys($properties)`**, i.e. it is unspecified
  (today: the order the connector's `buildProperties` inserted, e.g. `link ref key`). Harmless —
  the data model is what matters and the tests compare canonically — but if a diff-stability
  guarantee is ever wanted, sort the keys when the attributes are written.
- **The two register read routes disagree about "not found", and that is a test trap.** `GET
  /api/register/{id}` is the *XML* route the editors use: for an id that does not resolve it
  answers `200` with the blank `<type>-NEW` template (that is how the "new entry" form is loaded),
  and a literal `<type>-NEW` id *always* answers `200`. Only `GET /api/register/{type}/{id}`
  reports absence (`404`) — but it ignores `Accept: application/xml` (answers `200` with an empty
  XML body), so there absence is readable from the status only. A cleanup assertion written
  against the one-segment route therefore "passes" against a leaked entry; the roundtrip specs use
  the one-segment route only to read a *stored* entry's content and the typed route to prove
  absence.
- **Fixed (pinned, not a wart): a new entry keeps its `<type>-NEW` placeholder id** — for `work`,
  `organization` and `term` it *used* to be stored literally as `work-NEW`/`organization-NEW`/
  `term-NEW`, because `rapi:prepare-record` only rewrote `@xml:id` for person and place. Every new
  entry of those types overwrote the previous one, and a saved entry could not be reloaded by a
  real id. Fixed in `base10/modules/registers.xql` (`rapi:prepare-record` now stamps the next free
  id for every type, and `rapi:save` maps `<category>` onto the register-map key `term`); pinned by
  `registers-roundtrip.xqm` (`new-work/organization/term-gets-a-real-id`, `existing-work-id-is-kept`)
  and by `annotate-register-editor.cy.js`, which now asserts the saved entry comes back as
  `work-<number>` and deletes it afterwards (it also leaked one `work-NEW` entry per run before).
- **Fixed (pinned, not a wart): the form templates shipped an empty `xml:id`.** `work-template.xml`
  and `organization-template.xml` had `<bibl xml:id="">` / `<org xml:id="">`, and that value is not
  dropped on the way out — `rapi:form-template` serves the template document verbatim, so the form
  instance the editor loads really contained `xml:id=""` (checked against a live app). An empty
  string is not a legal ID, so every consumer that keys on `xml:id` had to special-case a value that
  means "no identity yet"; the `person` and `place` templates carry no `xml:id` at all, and
  `rapi:prepare-record` already treats empty and absent alike. Attribute removed from both (plus
  `demo-data`'s copy and the `tei-publisher-app` mirror), pinned by `registers-roundtrip.xqm`'s
  `no-template-record-has-an-empty-id`, which asserts it across the whole template collection —
  red first (14 tests, 1 failure), green after (14/14). `annotate-register-editor.cy.js` re-run:
  5/5.

## Entity identifiers: `@key` / `@ref` (deferred follow-ups)

Implements: one setting, `features.annotate.configs.<doctype>.key`, names the attribute that
holds an entity **id** (default `"key"` = upstream TEI Publisher, `"ref"` = id + label in `@key`).
The label attribute is derived (`key="key"` → none, anything else → `@key`) and can be overridden
with `label`. Reads accept either convention, writes put the id back where it already was and
never migrate a document. Pinned by `annotate/test/cypress/e2e/api/entity-attributes.cy.js`,
`gui/annotate-key-convention.cy.js`, `components/test/pb-view-annotate.test.js`, and run against
*both* configurations by `scripts/run-convention-matrix.sh`. Deliberately **not** done:

- **A per-document override.** The setting is app-wide. A collection mixing both conventions (the
  demo data already does: `sermons/27003.xml` is id+label, `demo/kant_rvernunft_1781.TEI-P5.xml`
  has a URI in `@ref` and no id at all) is *read* correctly, but which attribute a *new*
  annotation gets is decided by the config alone. If a project needs "follow whatever this
  document already does", that has to become a per-document or per-collection setting first.
- **A migration route.** Nothing rewrites existing annotations, so an app switching `key` from
  `key` to `ref` keeps writing `@key` on every existing span (the id stays readable, the new
  convention only applies to newly tagged entities). An optional, explicit batch migration
  (`@key` id → `@ref` id + `@key` label) is not implemented and must not become implicit.
- **Honest limitation under the legacy setting.** With `key: "key"` a non-empty `@key` *is* an id,
  so a document written under id+label (id in `@ref`, label in `@key`) is read with the label as
  the id. Nothing can distinguish those two meanings from the data alone; the fallback order
  (`configured attribute`, then `@ref`, then `@key`) is documented in the profile's
  `tei-annotation-config.tpl.xqm` instead of guessed at per span.

### Which attributes a match writes: `fields` is per connector again

The identity pair (`key`/`label`) stays derived and app-wide, but the *rest* of a match's mapping
is declared per connector in the profile's HTML template, as before, with a derived
`<key>=id`/`<label>=label` pair appended by the component only where the mapping does not name an
`id`/`label` source (`Registry.effectiveFields`). Deliberate consequences:

- `fields` unset (or `""`) — and thus a stock `annotate` profile — reproduces the historical
  single-id output; an app has to opt into importing anything else. A derived template variable
  (`$fields`/`$fieldsPerson`) filled every connector with the full identity set instead, which
  made a plain profile import `@link`/`@gnd` that its own template never asked for.
- A nested connector may declare its own mapping; the connector that produced the match wins for
  the targets it names and the wrapper supplies the rest. Useful for federating services with
  different property sets; there is no deep merge beyond that.
- No form field is needed for a mapped target: `annotations.js` creates a hidden input on demand
  when a match provides a value (only from `authoritySelected`, never from prefill, so
  `clearAuthorityFields()` cannot wipe attributes the mapping does not name).
- `keyMap` (one id attribute per annotation type) is no longer shipped, documented or declared in
  `schema/jinks.json`; `pb-view-annotate` still accepts `key-map` for apps that set it, but one
  `key` covers every type here. Decided against a per-type map because the connectors, the
  generated config module and the editor would then all have to agree on a type mapping, and the
  types in practice share one convention.

## CI: what each repository's runs actually cover

Four repositories, four different reasons a red check was showing — only one of them was a bug
in this project's own code.

- **`tei-publisher-reconcile` (outer).** Was red for two reasons, both fixed: the workflow pinned
  `existdb/teipublisher:10.0.0` (a stale claim that it matched AGENTS.md, which has been on
  11.0.2) whose bundled roaster 1.11.0 answered `/api/reconcile/v0.2` with the manifest and
  rejected `application/reconciliation.v1+json` request bodies; and the flyout XSS spec edited
  `/db/apps/tp-reconc/...`, so in CI - where the generated app is `tp-reconc-ci` - its XQuery update
  matched nothing and the assertion passed by accident. The job now builds this project's roaster
  fork (`fix/roaster-1.x-route-regex`) and swaps it into the container via
  `scripts/ci-install-roaster.sh` (uninstall the bundled build first - installing next to it is
  silently inert), and the spec derives the collection and the REST endpoint from
  `Cypress.config('baseUrl')`. Green: 73/73 reconcile.cy.js, XQSuite and CORS. The job now also
  generates a *second* app from `docker/app-config-keylegacy.json` (same profiles, `key` left at
  the upstream default) and runs `run-convention-matrix.sh` against both, so the entity-identifier
  contract is proven "either way" — API half only: the GUI half needs the components bundle built
  from `tei-publisher-components`, which the outer CI checkout does not deploy.
- **`tei-publisher-app`.** `build (release, ...)` failed on "application responds" with nothing but
  "status != 200", while `build (6.4.0, ...)` passed. The smoke test now reports the effective URL
  and the response headers/body, which made the answer obvious: `release` now resolves to eXist
  6.4.2, whose `conf.xml` disables the builtin `xslfo` module by default (with jndi/mail/sql -
  rendering FO can read arbitrary files and URLs). `modules/lib/api/document.xql` imports it
  unconditionally and the roaster API router imports *that* module for every route, so on 6.4.2 the
  whole app fails to compile and even the landing page answers `400 err:XQST0059`. Reproduced
  locally with the *same* xars (this branch's build + released roaster 1.12.1, jinks-templates
  1.4.2, tei-publisher-lib 6.1.2): 200 on 6.4.0 and 6.4.1, 400 on 6.4.2. The matrix therefore gates
  on 6.4.0/6.4.1 and keeps `release`/`latest` as non-gating rows. **Still open for the product**:
  either enable the module in the image (it is a deliberate security default upstream - mind who
  may submit queries) or move PDF rendering off the module the router imports for every route.
  With that done the *third* failure surfaced, and it was ours: `container reports healthy to
  docker` was `docker ps | grep -c healthy` - but the `duncdrum/existdb` images declare no
  `HEALTHCHECK` (verified against the registry config blobs of 6.4.0, 6.4.1, `release` and
  `latest`: all null), and `docker run --health-interval/--health-start-period` only *configure* a
  check, they cannot create one. So the test passed or failed depending on whether some other
  container happened to be healthy at that instant - green on 6.4.0 twice, red on 6.4.0 and 6.4.1
  in the next run, *while the app answered 200 in the same run*. It now asks docker for this
  container's state, always requires it to be running, requires `healthy` (with a bounded wait)
  only when the image declares a check, and logs what it saw. Green: run 52949224082 - 6.4.0 and
  6.4.1 both pass, `release`/`latest` still report the xslfo difference without gating.
- **`tei-publisher-jinks`.** Its `jinks` workflow only runs on `main`/`release/**`/tags and on
  pull requests; the fork's own runs are therefore all Dependabot, while the real CI runs happen in
  `eeditiones/jinks` on the PR (now eeditiones/jinks#386). Two failures there, in both the 6.4.0
  and `release` rows: (1) `api-constraints.cy.js` counted the reconciliation service's
  `POST /api/reconcile`, `/match` and `/extend` as unprotected writes — fixed by listing them with
  the other public POSTs (they only read registers/documents, and the spec requires the service to
  be usable unauthenticated); (2) `profile-dependencies.cy.js` - a spec added upstream *after* this
  branch's merge base (in `aece9844`, which made the generator insert a profile's missing
  dependencies into the app config; that is also why it expects `forms` in `extends`). It fails
  identically on upstream `main`, so it is not ours. Reproduced locally against the *same* images
  and xars (`duncdrum/existdb:6.4.0-slim`, roaster 2.1.4, jinks-templates, tei-publisher-lib 6.1.2,
  crypto 6.0.1, jwt 2.0.1, the merge of this branch into `upstream/main`): the failure there is
  Cypress's 30s default `responseTimeout`, not the generator - `POST /api/generator?overwrite=all`
  copies every extended profile's files into the temp collection and compiles the ODDs, which takes
  **32.6s / 32.8s** on that image for `extends: [base10, theme-base10, annotate]`, and the whole
  spec takes 91s. With `responseTimeout: 180000` in `cypress.config.cjs` the spec passes locally
  (and so does `profile-versions.cy.js`, which also generates an app). In GitHub Actions the same
  request instead answered `500` with `Write permission is not granted on the Collection` from
  `modules/cpy.xql:207`; that variant is *not* reproducible locally (the same request returns 200
  and writes as `tei` - `/db/apps/jinks/temp` is `tei:tei rwxr-xr-x`, and the spec passes in 46s),
  so it is a differently-permissioned runner or a genuine upstream bug in the write path.
  After the timeout fix it is the *only* red left there, and it is **upstream's, proven**: upstream
  `main` itself is red with the same spec and the same `500` (`1825a49`, run 52935882340, both the
  6.4.0 and `release` rows; green at `31205a2`, red from `aece9844` - the commit that added the
  spec). Two smaller upstream problems surfaced while pinning that down and are fixed in this
  branch: the `if: failure()` log steps sat *before* the Cypress steps, so a failing
  Cypress spec uploaded a screenshot but not `exist.log` (moved to the end of the job, and the
  `grep 'ERROR'` step made non-fatal) - the uploaded log then showed
  `XMLDBStore.evalWithCollection -> LocalCollection.storeBinaryResource ->
  checkPermissionsForAddDocument` right after `base10: copying files done`, without naming the
  collection or the user. Filed as eeditiones/jinks#408 with the artifact, the local-vs-CI
  comparison and one concrete lead: `path:mkcol` computes `path:set-execute-bit($permissions)` for
  new collections but `path:mkcol-recursive` never applies it (only `xmldb:create-collection`), so
  `$permissions`/`$userData` are dead arguments and a new collection just inherits its parent's
  owner - which explains the symptom exactly if the parent is not writable by the request user.
- **Profile-shipped app tests: two generated specs, one fixed, one still open.** Both were found
  while re-verifying this branch, and both are the same class of bug AGENTS.md warns about - a
  `before()` hook failing for a reason unrelated to the assertions, so the whole `describe` block
  silently skips.
  * `profiles/annotate/test/cypress/e2e/api/annotations.cy.js` called `cy.uploadXml(path, xml)`,
    but that command's signature is `(url, filename, xml, opts)` (multipart, POSTs to an upload
    endpoint): it posted to the literal document path, got a 405 from roaster, and all 11
    `/api/annotations/merge` regression cases never ran. A later regeneration reintroduced the
    call (the same fix had been made before and was lost - the file says "Generated by jinks - DO
    NOT EDIT manually"). It now does a direct REST `PUT` into the app's `data/annotate`
    collection, deriving the REST root from `Cypress.config('baseUrl')` so the same spec works in
    both convention apps. Green: 11/11 in each. Worth pushing upstream, since any app generated
    from the profile carries the broken call.
  * `profiles/registers/test/cypress/e2e/gui/document-register-integration.cy.js` still fails in
    its `beforeEach` ("Expected to find element: `pb-view, pb-document`"): its
    `setupRegisterTestFixtures()` helper posts to `/api/odd/upload` with `failOnStatusCode:false`,
    the route is not there, and the `test-register/test-document.xml` the spec then visits has
    therefore never been created - the page rendered is the not-found one. Same stale-helper
    cause, different command; not fixed here because it is a `registers`-profile fixture setup,
    not the entity mapping this branch changes. It is not part of the maintained spec set
    (`run-convention-matrix.sh`, the reconciliation/annotate GUI specs and the API suites are).
- **`tei-publisher-components`.** The repo's own CI is green for this branch (52889720430). The only
  reds are `Dependabot Updates` on `master`, which is Dependabot's updater failing, not a test: it
  cannot produce an update for the `tar` security advisory without downgrading
  `@semantic-release/changelog` 6.0.3 -> 5.0.1, and says so explicitly ("Add an override/resolution
  to pin tar to a non-vulnerable version"). Note that the only `tar` in the lockfile is already
  `node_modules/npm/node_modules/tar` **7.5.11**, i.e. the patched version, incoming as one of
  npm's `inBundle` dependencies - which is exactly the shape Dependabot cannot update, so the alert
  is effectively satisfied and the red run is updater noise. If it should stop, the choice is an
  npm `overrides` entry for `tar` (plus a regenerated lockfile) or dismissing the alert; neither is
  a change to test code. Same pattern for the rest of the 30 open alerts: `glob` fails with
  "A patched version exists for glob, but the available update path still resolves it to 13.0.6"
  (14.0.6 is the first patched release) and `npm audit fix` cannot even dry-run here - it wants to
  fetch the bundled `npm` tarball and gives up with "Fetching packages of type "remote" have been
  disabled". Clearing that ledger is a deliberate dependency-refresh task for the repo owner, not
  a fix for a red check.

## Lower priority

- **A POST with no body at all (`/api/reconcile`, no `Content-Type`, no payload) answers `500
  err:XPTY0004` instead of an empty 0.2 batch** — `reconcile-api.xql` dereferences
  `$raw-body?queries` when `$raw-body` is the empty sequence. `cors-check.sh` posts without a body,
  so its "Real POST" line always shows that 500 (it only asserts the CORS header, so the check
  itself stays green). One-line fix: `let $body := ($raw-body, map {})[1]` before the lookups.

- **Response caching.** The spec's example shows `Cache-Control: public, max-age=300` on a
  negotiated manifest; we inherit eXist's default `no-cache`. Not required, but if the manifest
  should be cacheable, negotiate that deliberately (and keep `Vary: Accept`, which is what makes it
  safe).
- **`?version=` on the manifest's own sub-service URLs** is still emitted for 0.2 clients that
  resolve `service_path` verbatim. Harmless, but it is a second version-selection mechanism that
  the 1.0-draft spec does not describe — revisit if upstream deprecates query-param versioning.
