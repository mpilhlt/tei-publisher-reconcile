# Open questions and deferred work

Items surfaced while implementing the 1.0-draft changes of Dec 2026 (version negotiation,
reconciliation-api/specs #78, and the `matchType` requirements, #201) that were **deliberately not
resolved** then — either because they need a decision from upstream, or because resolving them is
disproportionate to the risk right now.

Everything here is a *known* gap, not an oversight: the runtime behavior and the conformance gates
are green as of `2026-12-30`, last verified on the demo image
`tp-reconc-demo:2026-12-30-a75c8cf` (XQSuite, Cypress API 68/68, GUI 6/6, CORS check, and both local
testbenches — artifacts under `reconcile/doc/testbench-runs/`, labelled with that tag).

## Roaster: version floor and upstream

- **The profile cannot require the roaster version it was developed against.** `base10`'s
  `pkg.dependencies` pin roaster to `semver-min 1 / max 2`, which lands in the app's own
  `expath-pkg.xml` as `semver="1"`, so a generated app may run roaster 1.11.0 while the
  reconciliation profile may need 1.13.3.
  - This mattered less than expected: the variant media types are now declared in the OpenAPI
    `requestBody.content` (`application/reconciliation.v1+json`, `.v0.2+json`), and roaster's
    *format* mapping already understood `+json` back in 1.11.0 — only its *acceptance* check
    required an exact declaration. So an app on an older 1.x roaster still parses a mirrored
    `Content-Type` correctly for **these** routes.
  - The generic roaster fix (RFC 6839 suffix matching in `body:content-type`) is what allows
    *any* client-chosen `+json` type on *any* route without enumerating it in a spec. It is on our
    fork's `fix/roaster-1.x-route-regex` (1.13.3) and `feature/reconcile` (2.1.5).
  - **Decision needed:** either pursue the generic fix upstream, or drop our two roaster branches
    and rely on per-spec declarations (plus a documented roaster floor for those routes).
- **No upstream pull request exists yet** for either roaster branch, although `feature/reconcile`
  is described in the docs as "for upstream". Open PRs (or an issue referencing eeditiones/roaster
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
- **Where.** `annotate/resources/css/annotate.css`: the editor's two columns are sized with fixed
  pixel-ish widths (and a fixed `--...-width`), so `main` never shrinks. Likely fix: let the main
  column be `min-width: 0; flex: 1 1 auto` and give the edit panel a `flex: 0 0 min(35%, 560px)`,
  then check the `pb-view`/`fx-fore` grid at 1024/1280/1440 px.
- **Consequence for the docs.** All annotation figures have to be captured at ~1760 px wide, which
  makes body text in them small at the documented display widths (700 px, 500 px).

## Documentation in the demo image

- **The `docs` profile cannot be used to ship documentation in the demo image yet.** On the pinned
  platform (TEI Publisher 10.0.0, `tei-publisher-lib` 6.2.0) a DocBook source requested with
  `?odd=docbook.odd` comes back **untransformed**: `/api/parts/doc%2Freconcile.xml/json?odd=docbook.odd`
  returns raw `<section>`/`<title>`/`<para>`/`<imagedata>` elements (styled only by `docbook.css`), so
  headings lose their formatting and figures render as plain text — no `<img>` is ever emitted.
  The same request against `https://tei-publisher.org` (11.x) returns proper
  `<div class="tei-section">`/`<p>`/… markup and renders images, so this is a platform version gap,
  not a problem with the reconciliation sources (`annotations.xml` behaves identically locally).
  Setting `odd` in the page template's `defaults` makes no difference.
- **What ships instead.** The `reconcile` profile ships a self-contained page template,
  `templates/reconcile.html`, plus `resources/css/reconcile-docs.css` and the three figures in
  `resources/images/`. It is served as `/<abbrev>/reconcile.html` and the demo app's `menu.items`
  (in `docker/app-config.json`) links to it as *Reconciliation API*. Because it is plain HTML it is
  independent of the DocBook/ODD toolchain and works on 10.0.0. Revisit this decision (i.e. switch to
  the `docs` profile and the DocBook sources) once the demo image is based on a platform where
  `odd=docbook.odd` actually transforms DocBook.

## Documentation figures

- **The three reconciliation figures were recreated on 2026-12-30** in
  `tei-publisher-jinks/profiles/docs/data/doc/` (`reconcile-manifest.png`,
  `reconcile-annotate-search.png`, `reconcile-annotate-detail.png`). The old ones showed a manifest
  with `versions: ["1.0-draft"]` only, a v9-era annotation UI, a clipped details panel and — in the
  detail figure — un-executed XQuery source instead of the entity preview.
  - They are full-window captures of the generated demo app (`tp-reconc`), i.e. they show
    `localhost:8080` URLs, which is consistent with the rest of the documentation but not with a
    published deployment.
  - The captions were checked against the new content; the only change needed was dropping "two"
    from "two GND candidates" in `annotations.xml` (the list now visibly shows many).
- **The new figures were shot at 1760 px wide** because of the annotate editor's layout bug (see
  above), so they are wider than the previous ones — fine at the documented 700 px/500 px display
  widths, but the body text in them is small.
- **The remaining `ann-*.png` figures were not re-shot** (with the exception noted below). They date
  from Feb 2025 (TEI Publisher 9/10 era) and show the pre-`pico`/Jinks layout, German UI language and
  the old toolbar. Most of them document UI that still exists, so they are stale rather than wrong;
  re-shooting all of them needs a repeatable capture script per flow (annotation types, review
  across collection, nested annotations, playground, Airtable tutorial) and is left for a dedicated
  pass.
- **`tei-publisher-app/data/doc/` is the copy published on tei-publisher.org.** It is kept
  byte-identical for the shared `ann-*.png` files; the reconciliation docs were backported there
  (see the README of that repository) rather than left frozen.

## Lower priority

- **Response caching.** The spec's example shows `Cache-Control: public, max-age=300` on a
  negotiated manifest; we inherit eXist's default `no-cache`. Not required, but if the manifest
  should be cacheable, negotiate that deliberately (and keep `Vary: Accept`, which is what makes it
  safe).
- **`?version=` on the manifest's own sub-service URLs** is still emitted for 0.2 clients that
  resolve `service_path` verbatim. Harmless, but it is a second version-selection mechanism that
  the 1.0-draft spec does not describe — revisit if upstream deprecates query-param versioning.
