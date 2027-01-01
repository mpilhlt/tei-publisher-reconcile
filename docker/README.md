# Reconciliation demo image

A self-contained image with the `reconcile` profile, the patched `annotate` profile[^1], a
self-hostable `tei-publisher-components` build, and patched `tei-publisher-lib` (`6.2.0`) and
`roaster` (`2.1.5`) packages all baked in. Those two **replace** the versions the base image
bundles rather than being installed next to them — see the package-replacement notes below. `docker run` (or `podman run`) and it's up — no manual
profile upload or `jinks create` steps. Currently published as
`ghcr.io/mpilhlt/tei-publisher-reconcile/tp-reconc-demo:0.1.3` (and `:latest`).

[^1]: In the context of the reconciliation project, the `annotate` profile included with
`tei-publisher-jinks` was updated to integrate mapping of multiple authority db fields to
different XML constructs — see the `annotation_config_dispatcher_dormant` project memory.

## Build

From the repo root (needs `reconcile/`, `tei-publisher-jinks/`, and `tei-publisher-components/`
checked out as siblings, same as the rest of this project):

```bash
# the roaster checkout must be on the 2.x branch - see below; the build itself refuses
# any other checkout with an explicit error, so this is the only prerequisite left to remember
git -C tei-publisher-roaster checkout feature/reconcile

# a build whose gate results are cited anywhere must carry the date and commit it was built from
LABEL="$(date +%Y-%m-%d)-$(git rev-parse --short HEAD)"
podman build -f docker/Dockerfile -t tp-reconc-demo:"$LABEL" .
# or: docker build -f docker/Dockerfile -t tp-reconc-demo:"$LABEL" .
```

**Tag convention** (so a saved test report always maps to one image):

- `:<yyyy-mm-dd>-<short commit>` — any build whose results are used as gate evidence, built from a
  clean tree at that commit. This is what the testbench screenshots, Cypress runs and XQSuite
  reports should name.
- `:<feature>` (e.g. `:negotiation`, `:merge-test`) — free-form, iteration only. Never cite one as
  evidence: a reused tag silently points at a different tree later. Delete it once the run it
  belongs to is recorded (`podman image rm tp-reconc-demo:<feature>`).
- `<semver>` / `latest` — only for published images (`ghcr.io/mpilhlt/...`), see the intro above.

Be aware that the gates run against the *container*, not the image: `jinks update` on a running
container after a profile edit changes what is being tested, so re-create the container from the
image before recording a gate run for that tag.

Two build prerequisites worth knowing (both surfaced in Dec 2026, when a fresh build started
failing on a checkout that had previously built fine):

- **The roaster checkout must be on `feature/reconcile` (2.1.5)**, not on the 1.x backport (the
  image build fails fast, naming the branch, if the checkout's version is not 2.1.x). 2.x is where
  upstream's own route-regex anchoring fix (#122) actually landed (2.1.1); that branch is upstream
  `main` plus a `body:content-type` fix (accept `+json`/`+xml` structured syntax suffix request
  media types, RFC 6839, for a route declaring `application/json`/`application/xml` — needed so a
  client can mirror the negotiated `application/reconciliation.v1+json` response type in its own
  `Content-Type`). The 1.x backport on `fix/roaster-1.x-route-regex` (1.13.3) carries the same two
  fixes for deployments that still run 1.x, and every roaster change belongs on both branches.
  Using 2.x needs one cooperating change: the `base10` profile bundled with the base image declares
  `roaster semver="1"` (an EXPath SemVer range, `>=1.0.0 <2.0.0`), which ends up in the generated
  app's own `expath-pkg.xml`, so `entrypoint.js` widens that declaration to
  `semver-min 1 / semver-max 2` (matching upstream `tei-publisher-jinks` `base10`) before the app is
  generated. 2.0's breaking change is that array-typed and repeating form fields are delivered as
  arrays rather than scalars; the reconciliation and annotate suites cover it.
- **All builder stages use `node:22-slim`**, not `node:20-slim`: the current `roaster` (and
  `jinks-cli`) dependency trees pull `undici` 8, which requires Node >= 22.19 (it uses zlib's
  zstd support) and crashes on Node 20 with `Cannot read properties of undefined (reading 'bind')`
  during `npm run build`.

Two Node-based builder stages need network access (npm installs) and take a few minutes the
first time; the final stage itself is just file copies, so rebuilds after a small source change
are fast.

If `podman build` fails with `short-name "..." did not resolve to an alias and no
containers-registries.conf(5) was found`: your podman has no `docker.io` entry in its
unqualified-search-registries, and this Dockerfile already uses fully-qualified image names
(`docker.io/library/node:22-slim`, `docker.io/existdb/teipublisher:11.0.2`, ...) specifically to
avoid depending on that config — if you still hit this on an older checkout, `git pull` to pick up
that fix, or add `unqualified-search-registries = ["docker.io"]` to
`/etc/containers/registries.conf` / `~/.config/containers/registries.conf` yourself.

### Replacing a package the base image already ships

Installing our `roaster`/`tei-publisher-lib` builds *next to* the ones the base image bundles is
not an upgrade, and the failure mode is silent. eXist resolves an imported module URI to one
installed package and caches that resolution for the life of the JVM; the bundled version wins.
Verified on 11.0.2: roaster 2.1.5 could be installed and deployed, satisfying the app's
`semver-min 1 / semver-max 2` range, while the app kept running the bundled 1.13.1 — visible only
through 1.13.1's unanchored route regex (`/api/reconcile/v0.2` answered with the manifest instead of
404ing).

`entrypoint.js` therefore uninstalls the bundled package first (`repo:undeploy` then `repo:remove`),
installs its own build via `repo:install-and-deploy-from-db`, and logs the package versions that
end up in `/exist/data/expathrepo`:

```
[entrypoint] uninstalled the previously installed roaster-1.13.1
[entrypoint] installed roaster 2.1.5 as the only installed version
[entrypoint] uninstalled the previously installed tei-publisher-lib-6.1.2
[entrypoint] installed tei-publisher-lib 6.2.0 as the only installed version
[entrypoint] package versions in /exist/data/expathrepo: roaster-2.1.5, tei-publisher-lib-6.2.0
```

If those lines name older versions than the Dockerfile, the replacement did not happen. It must run
before anything compiles one of the app's API modules, which is why it happens first in `main()`.
`/exist/autodeploy` is **not** an alternative: it dedupes purely by package ID ("Application package
... already installed. Skipping."), so it never compares versions. `reconcile.cy.js` has a
regression test for the observable half — a path that merely *starts* with a declared route must not
be answered by it.

### Hardening `conf.xml` like eXist 6.4.2

The base image is the newest TEI Publisher release (`11.0.2`, 2026-11-18) and therefore pairs with
eXist **6.4.0** — its `/exist/etc/conf.xml` is byte-identical to a stock 6.4.0 distribution, so the
`jndi`, `mail`, `sql` and `xslfo` modules are all enabled. eXist **6.4.2** disables those four by
default, with the reasoning quoted in `docker/harden-conf.js`: they connect to other hosts, or read
files of the server, for whoever calls them. Rather than stay exposed until a 6.4.2-based TP release
appears, the image applies that half of 6.4.2's hardening at build time:

```bash
node docker/harden-conf.js /exist/etc/conf.xml           # rewrite in place, idempotent
node docker/harden-conf.js /exist/etc/conf.xml --check    # exit 1 if any is still enabled
```

It runs in the `confhard` stage (a normal `node:22-slim`, because neither the TEI Publisher image nor
the final stage has a shell to run it in) and the result is copied over `/exist/etc/conf.xml`; the
build fails if the `--check` pass does not come out clean. `.github/workflows/ci.yml` applies the
same script to the CI container and then asserts that the four module URIs really are unimportable,
before any test runs — the hardening is also what makes "our code does not depend on them" a fact
the suite checks rather than an assumption.

Only the module half is portable: `network-access-group` and `submission` are 6.4.2 *code*, not
config, so they arrive with a future base image, not with this step.

Two consequences worth knowing:

- **On 6.4.0 the `java:` class hint still bypasses the restriction.** `util:import-module` for a
  module removed from `conf.xml` fails as `err:XQST0059` when called with a URI only, but *succeeds*
  when it names the class (`… , xs:anyURI("java:org.exist.xquery.modules.xslfo.XSLFOModule")`).
  Measured on both: 6.4.0 → `IMPORTED`, 6.4.2 → `err:XQST0059`. That is precisely the loophole 6.4.2
  closes, and it is why the CI assertion checks the URI-only form: that is the form an app module
  without a location hint uses, and the only form a 6.4.0 server can be made to enforce.
- **The base image's own demo apps need a one-line fix, which the entrypoint applies every boot.**
  `tei-publisher`, `tp-serafin` and `tp-workbench` all carry the same `modules/lib/api/document.xql`
  with a *static* `import module namespace xslfo=… at "java:…XSLFOModule";`. Because
  `modules/lib/api.xql` (the shared router) imports that module, on 6.4.2 **every** route of those
  apps would answer 400 `err:XQST0059` — not just `/api/document/{id}/pdf`. They were generated from
  the `base10` profile bundled in the image, which predates the upstream fix (jinks `70c673c0`,
  2026-12-23, on `main`, i.e. after `v11.0.2`). `entrypoint.js`'s `patchStaticXslfoImport()`
  rewrites it into the lazy form (`util:import-module` + `function-lookup` in `try/catch`, so only
  the PDF export can fail), keyed on exact strings so an unrecognized variant is reported instead of
  half-patched. Our own app is skipped: it comes from this repo's fixed `base10`. Once the base image
  ships apps generated from the fixed profile the function finds nothing and does nothing — it needs
  no removal, only tidiness. Nothing is observable on 6.4.0 either way (see the class-hint note
  above); the fix is there so the image behaves like the platform it is meant to preview.

## Run

```bash
podman run -d --name tp-reconc-demo -p 8080:8080 tp-reconc-demo
```

First boot takes ~30–90s longer than a normal restart — that's when the container deploys the
`reconcile`/`annotate` profiles to the Jinks server and runs `jinks create` for you. Watch
`podman logs -f tp-reconc-demo`; it prints "Ready:" with the app URLs once done.

```
http://localhost:8080/exist/apps/tp-reconc/api/reconcile
http://localhost:8080/exist/apps/tp-reconc
```

## The self-hosted vs. CDN switch

By default (`PB_COMPONENTS_SOURCE=self-hosted`) the app loads `pb-*` web components from the
build baked into this image, served from the app's own `resources/lib/` — same origin, no CORS,
no separate port — via base10's `script.webcomponents: "local"` mode. To use the standard,
publicly-released `@teipublisher/pb-components` from jsDelivr instead (e.g. once your own fixes
have been merged upstream and released, and you no longer need the self-hosted build):

```bash
podman run -d --name tp-reconc-demo -p 8080:8080 \
  -e PB_COMPONENTS_SOURCE=cdn \
  tp-reconc-demo
```

This is a pure runtime switch — the *same image*, no rebuild — because `entrypoint.js` re-applies
the app's `config.json` `script` block on every container start, not just the first one. Flip it
back and forth across restarts freely.

## Entity identifiers: `@key` vs `@ref`

The demo app writes the id+label convention — the authority id in `@ref`, the canonicalized
label in `@key`, plus `@link` (and `@gnd` for persons) — because `docker/app-config.json` declares

```json
"features": { "annotate": { "configs": { "tei": { "key": "ref" } } } }
```

`key` is a single knob: it names the attribute that holds the entity **id**. Everything else is
derived from it — with `key: "key"` (the profile default, i.e. what an app that declares nothing
gets) the label attribute is empty and only the id is written, exactly as upstream TEI Publisher
has always done. Reading is lenient either way (the other attribute is tried as a fallback) and
editing never migrates a document from one convention to the other, so a collection may hold
documents of both shapes.

Which *additional* attributes a match writes is declared per connector, in the profile's HTML
template (`profiles/annotate/templates/pages/annotate-tei.html`), as a `fields="target=source,..."`
attribute on `<pb-authority>`. Neither `key`/`label` nor the target list is repeated in it: the
`<pb-authority-lookup>` element receives the configured pair and each connector appends
`<key>=id` (and `<label>=label` when a label is configured) itself unless its mapping already names
an `id`/`label` source. The shipped template therefore only declares extras:

```xml
<pb-authority-lookup subscribe="transcription" emit="transcription" key="ref" label="key">
    <pb-authority connector="Custom" name="person" fields="link=link,gnd=extend:gnd,source=connector">
        <pb-authority connector="ReconciliationService" source="reconc"
            endpoint="..." type="person" fields="role=extend:occupation"></pb-authority>
        <pb-authority connector="GND" prefix="gnd" fields="role=extend:profession"></pb-authority>
    </pb-authority>
    ...
```

A nested connector may declare its own `fields` when its authority knows a property the others do
not — here both nested connectors map `role`, each from the property id *its own* authority uses for
the person's occupation (`occupation` from this app's TEI data, `profession` from lobid's GND
record). Matches a nested connector produced use that mapping, with the wrapper supplying every
target it does not name, and the nested (more specific) one winning where both name the same target;
so every person match still gets `@link`, `@gnd` and `@source` from the wrapper, whichever authority
answered. A wrapper-level `role=extend:occupation` could not have done that: an `extend:` source is
resolved by property id alone. No form field has to be added for a target: the form declares only
the visible id field and a hidden input is created on demand when a match provides a value.

`source=connector` is the one source which does not read the match: it resolves to the authority
which produced it, so `@source` records where the entity came from (`gnd`, `reconc`, or
`register_person` for the app's own person register, prefixed so local data is never mistaken for an
external authority of the same name — the connector's `source` attribute, else its `prefix`, else
its type). Nothing is written by default there either: a stock app has no `@source`.

What that means in practice, by configuration:

| `key` | connector `fields` | annotation written |
| --- | --- | --- |
| `key` (default) | unset / `""` | `@key` = id — byte-for-byte upstream output |
| `ref` | unset / `""` | `@ref` = id, `@key` = label |
| `ref` | `link=link` (place, organization, work) | the above + `@link` |
| `ref` | `link=link,source=connector` (term) | the above + `@source` = the authority |
| `ref` | `link=link,gnd=extend:gnd,source=connector` (person wrapper) | the above + `@gnd`, fetched from `/extend` |
| `ref` | ... plus `role=extend:occupation` / `role=extend:profession` on the *nested* connectors | + `@role` with the person's occupation, from the property id the answering authority uses |
| `ref` | `ref=id,key=label,link=link` | exactly as written — naming the identity is still allowed |

An app importing its own properties from its own reconciliation service only adds pairs to the
respective connector; `fields=""` gives an entity nothing but its identity, which is the right
default for a stock app. Values which a match does not provide are simply not written, and
attributes the mapping does not name are preserved when an annotation is modified — an entity
imported from an external authority keeps everything else the document already had.

`docker/app-config-keylegacy.json` is the same app with that block omitted: it exists to prove the
knob is the only difference, and is what `run-convention-matrix.sh` runs the entity-identifier
specs against as the second app:

```bash
skills/teipublisher-reconciliation-testing/scripts/run-convention-matrix.sh --gui
```

Note that `jinks update <app> -c <app-config.json>` regenerates the app's `config.json`/`context.json`
from the given file and **drops every key that file does not declare** — including the
`script.webcomponents: local` this image's entrypoint sets at boot. Both checked-in app configs
therefore declare it explicitly; if you regenerate the demo app from a hand-written config, keep
that block or the app falls back to the CDN build (see the section above).

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `PB_COMPONENTS_SOURCE` | `self-hosted` | `self-hosted` or `cdn` — see above. |
| `HTTP_PORT` | `8080` | eXist's port *inside* the container — change your `-p` mapping, not this, for a different host port. |
| `APP_ABBREV` | `tp-reconc` | Generated app name. |
| `ADMIN_USER` / `ADMIN_PASS` | `admin` / *(empty)* | eXist DBA credentials, used only for the first-boot setup. |
| `APP_USER` / `APP_PASS` | `tei` / `simple` | jinks-cli app-level credentials. |

## Data persistence

No volume is declared by default — a removed container loses all state, and a fresh container
always starts from the same pristine demo data. This is deliberate for a *public demo* (state
drift/vandalism resets on restart, which is usually what you want). If you need persistence
across restarts, mount your own volume at `/exist/data` — the first boot on an empty volume runs
the same setup as an ephemeral run; a volume that already has a previously-initialized app in it
skips setup and starts directly (the `resources/lib/` components upload and the `script`
config, though, are re-applied on *every* boot regardless, so a rebuilt image's newer components
still reach an app on a persisted volume without a full re-init).

## Why a custom entrypoint at all

The base image (`existdb/teipublisher:11.0.2`) has no shell and no coreutils. Likewise, everything
here (`entrypoint.js`, jinks-cli) runs as plain Node scripts invoked directly
(`node /path/to/script.js`), never relying on a shebang or shell resolution — Node itself was
copied in from a normal `node:20-slim` image. See `entrypoint.js`'s own header comment for the
full first-boot sequence.

Two details in that sequence are worth knowing before changing it:

- **Every upload must carry the right Content-Type.** `entrypoint.js`'s `CONTENT_TYPES` maps `.odd`
  to `application/xml` alongside `.xml`; leaving it to the `application/octet-stream` fallback
  stores the ODD as a *binary* eXist resource. Jinks copies that binary resource type into the
  generated app, base10's `teip:custom-odd-install` hook then fails its `doc-available()` check and
  stamps its blank starter (`<schemaSpec source="teipublisher.odd"/>`) over it — and since that
  starter points at itself, ODD compilation recurses until the deploy dies with a bare
  `StackOverflowError`/HTTP 500. The image therefore ships `.odd` as XML, and
  `restoreAnnotationsOdd()` remains as defence in depth.
- **base10 is shipped too**, not just `reconcile`/`annotate`/`forms`. The base image bundles its own
  (older, stock) base10 as a registered profile; the demo app's `modules/registers.xql` snapshot
  contract and the `@key`/`@ref` resolution in `teipublisher.odd` live in this repo's copy, so a
  fresh container would otherwise silently run stock behaviour for both.

## Testing

For some standard ways to test and verify the functionality of the running container, see the
comments in [../README_MANUAL_TESTING.md](../README_MANUAL_TESTING.md).

## Verified end to end

Built and run locally with podman, from a completely clean first boot with no manual steps:
`base10` (129 files), `reconcile` (42 files) and the patched `annotate` profile (40 files) deployed,
app created, components deployed, `/api/reconcile` answered a real manifest, the annotate editor
route returned 200, and `/api/annotations/occurrences` correctly returned a nonzero count for a
field-mapped entity (confirming the `annotation_config_dispatcher_dormant` fix is live in the
image, not just in source). Also confirmed: a served page's `<script src=...>` tag points at
`resources/lib/` (not jsDelivr) with `PB_COMPONENTS_SOURCE=self-hosted`, and switches to jsDelivr
with `=cdn` on a restart against the *same* persisted `/exist/data` volume — no rebuild, both
directions.

Two real bugs surfaced and were fixed during this verification, not just the happy path:
- `dist/api.html` (a docs page bundled by `tei-publisher-components`'s own build, not something
  this project wrote) has a plain, valid-HTML-but-not-valid-XML `&` in an inline CSS
  `@import url(...)` — eXist's REST PUT parses `text/html` bodies as XML before storing them, so
  uploading it with that Content-Type failed with a bare 400. Fixed by storing `.html` under
  `resources/lib/` as `application/octet-stream` instead (fine there — nothing serves those pages,
  only the `.js` files, which keep their real MIME type, actually matter for component loading).
- Setting `config.json`'s `script` block alone had no visible effect at first: `base.html`'s
  `script.webcomponents` check reads from `modules/generated-config.xql`, which is generated
  *once*, at app creation/update time, from `base10/modules/generated-config.tpl.xqm` — not
  re-read live from `config.json` per request. `entrypoint.js` now runs `jinks update` right
  after the `config.json` PUT specifically to regenerate that module; skipping it left the raw
  config file changed but every already-compiled page still serving the old value.

A second round of testing — this time rebuilding from a completely clean podman cache (only the
base `existdb/teipublisher` image kept) — surfaced four more real bugs, all now fixed:

- **Missing UI translations** (`facets.genre`, `search.placeholder`, `browse.items`, `login.user`,
  `login.password`, ... rendered as raw i18next keys). Root cause: `pb-page.js`'s i18next backend
  loads translations from `resources/i18n/{{ns}}/{{lng}}.json`, sourced from a top-level `i18n/`
  folder in `tei-publisher-components` — a sibling of `dist/`, never bundled inside it and never
  previously deployed by this image. Fixed by adding a second `deployTree()` call in
  `deployComponents()` that uploads `tei-publisher-components/i18n` to `resources/i18n`.
- **"template annotate-.html not found"** when switching from the normal document view to the
  annotation editor. Root cause: the `toggle` template in `annotate`'s
  `templates/annotation-blocks.html` built its link from `$context?doc?type`, which — in this
  app's actually-deployed `base10` (confirmed to differ from the `tei-publisher-jinks` git
  history, same class of drift as the `annotation_config_dispatcher_dormant` finding) — reaches
  the template empty instead of populated. Fixed pragmatically by computing the doctype directly
  from the reliably-present `$context?doc?content` node instead:
  `config:document-type($context?doc?content/*)`.
- **`err:XQDY0025: element has more than one attribute 'data-tei'`** crashing the annotate view.
  Concretely, any request that loads a document through `annotate`'s track-ids mode — e.g.
  `GET /api/document/{id}?user.track-ids=yes`, which `annotate-tei.html`'s
  `<pb-param name="track-ids" value="yes">` triggers on every page load, so any `cy.visit()` of an
  annotate URL in `reconcile/test/cypress/e2e/gui/annotate-reconciliation.cy.js` (e.g.
  `/sermons/27004.xml?template=annotate-tei.html&odd=annotations&view=single`) reproduces it —
  500s on an unpatched `tei-publisher-lib`, because `model:map()` unconditionally re-added a
  `data-tei` tracking attribute even onto nodes that already carried one. This project's
  `tei-publisher-lib` checkout already carried the fix (bumped to `6.1.1` at the time, `6.2.0`
  today, see the `tei_publisher_lib_data_tei_fix` project memory) but the image never baked it in — only the dev
  container had it manually installed, which a full cache wipe erases. First attempt: a
  `lib-builder` Dockerfile stage building the `.xar` and dropping it into `/exist/autodeploy/`,
  eXist's own "install this at startup" convention — **this alone turned out not to be enough**:
  the base image already ships `tei-publisher-lib-6.0.2` as an installed package, and
  `/exist/autodeploy/`'s startup scan dedupes purely by package ID ("Application package ...
  already installed. Skipping.") with no version comparison, so the 6.1.1 xar silently lost to
  the stock 6.0.2 every time and the bug stayed live even with the xar correctly baked into the
  image. Fixed by having `entrypoint.js` explicitly PUT the xar to `/db` and call
  `repo:install-and-deploy-from-db` — the same, actually version-aware upgrade procedure already
  documented (and proven) by hand in `README_TEST_CONTAINER.md` — on every boot, not relying on
  autodeploy at all. The ODD recompile (also moved to run every boot, not just first boot) retries
  a few times: `/api/odd` is gated by `x-constraints` (a group-membership check, not a bad-password
  check — roaster's `auth.xql` returns the same bare "Access denied" 401 either way), and that
  membership doesn't always propagate before `jinks create` returns; the identical request retried
  a few seconds later succeeds.
- **Empty annotation-toolbar buttons** (no person/place/save/undo/... icons, just blank pills) —
  a separate bug from the XQDY0025 crash, only visible once that crash was fixed enough to reach
  the toolbar at all. The buttons' `<svg><use href="#person-fill">` markup needs the icon
  sprite's `<symbol>` defs present somewhere in the same document. `annotate`'s own
  `templates/pages/annotate.html` frontmatter already declared `theme.icons:
  ["annotate-icons.svg"]`, the convention `base10`'s `templates/layouts/base.html` is meant to
  consume via `[% for $icons in $context?theme?icons?* %][% include ... %][% endfor %]` (the
  same pattern the sibling `metadata-editor` profile uses successfully) — but this app's
  actually-deployed `base10` has no such loop at all (confirmed by fetching the live
  `templates/layouts/base.html`: it `[% include %]`s `menu.html`/`toolbar.html`/
  `footer-mobile.html`, nothing icon-related), so declaring `theme.icons` anywhere had no effect.
  Fixed pragmatically, matching this project's established pattern for base10 drift: `annotate`'s
  own `content-top` template now directly `[% include "resources/css/annotate-icons.svg" %]`s
  the sprite itself, independent of whether the app's base10 supports the `theme.icons`
  mechanism. (The `config.json` `theme.icons` declaration was left in place too — harmless, and
  correct for any base10 that *does* implement the loop.)
- **The entire annotation-editor side panel looked broken once it actually rendered** —
  misshapen "cards" with no visible border, invisible-looking form labels, a "minuscule" save
  icon, everything cramped into far too little vertical space. **Not Docker-specific** — confirmed
  by reproducing it outside Docker too, in a plain dev-container app on the stock base image, then
  applying and re-verifying the same fix there before rebuilding the Docker image. Root cause: a
  CSS specificity collision. `annotate.css`'s `fx-fore fx-group { display: grid; ... }` rule
  (specificity `0,0,2`, two type selectors) is what drives every card's grow/shrink animation and
  layout — but `@jinntec/fore`'s own CDN-loaded `fore.css` has a generic `[relevant] { display:
  block; }` rule (specificity `0,1,0`, an attribute selector) that Fore itself stamps onto every
  currently-visible element (`relevant=""`). Attribute selectors always outrank pure type
  selectors regardless of source order, so *every* visible `fx-group` silently fell back to plain
  block flow instead of the intended grid layout — confirmed directly via Playwright:
  `getComputedStyle` on a "card" `fx-group` showed `display: block`, `height: 36px`, while its own
  child `<header>` measured `54px` tall (overflowing its collapsed parent). This has nothing to do
  with this project's Docker packaging - it's been latent in the `annotate` profile itself since it
  started depending on `forms`/Fore (2026-02-18); the automated GUI regression tests only ever
  assert functional behavior (request URLs, form field values), never checked CSS, so nobody
  noticed until a real screenshot was taken. Fixed by raising the selector's specificity to match:
  `fx-fore fx-group[relevant] { display: grid; ... }` (specificity `0,1,2`) — wins the cascade
  regardless of stylesheet load order, and doesn't touch the (already-correct) hidden/`nonrelevant`
  case at all since that selector simply won't match those elements.
- **Raw Fore markup visibly leaking in the annotation editor's side panel** (JS function bodies,
  `falsefalsefalsetrue`-style instance data, a permanently-visible "Cannot save to local register.
  Please log in!" message even while logged in). Root cause, found via a Playwright check
  (`customElements.get('fx-fore')` returned `undefined`): the `forms` profile's own
  `templates/forms-blocks.html` gates its `fore.js`/`fore.css` `<script>`/`<link>` tags on
  `$features?forms?enabled`, a flag its own `config.json` never sets — so those tags never render
  and the `<fx-fore>` custom element never upgrades, leaving its raw markup visible as plain text.
  Worse, `forms` is only reachable *transitively* (`annotate` depends on it) — Jinks only merges a
  profile's `config.json` `features` block for profiles the **app** directly extends, not
  transitive dependencies, so fixing the flag alone wasn't enough. Fixed both parts: this
  project's own patched `tei-publisher-jinks/profiles/forms/config.json` sets
  `features.forms.enabled: true` and is now deployed by `entrypoint.js` (same pattern as
  `annotate`/`reconcile`), *and* `docker/app-config.json`'s `extends` list now lists `forms`
  directly, not just via `annotate`.
- **Entity mentions in the annotate view aren't clickable at all** (no `.annotation`/
  `.annotation-authority` styling or click handlers anywhere on the page, even though the raw TEI
  markup and manifest look fine). This one took much longer than it should have, and the first
  diagnosis was wrong: `base10`'s app-generation hook (`teip:custom-odd-install` in `setup.xql`)
  *appeared* to unconditionally stamp a **blank** starter ODD over any profile-declared
  `resources/odd/<name>.odd` on `jinks create`, discarding every `cssClass="annotation ...
  authority"` rule in `annotate`'s `annotations.odd`. It was worked around by having
  `entrypoint.js`'s `restoreAnnotationsOdd()` re-PUT the real file after `createApp()`. **The real
  root cause was on our side: `.odd` was missing from the upload Content-Type maps**, so the
  profile's ODD landed in the Jinks registry as a *binary* eXist resource
  (`application/octet-stream`). Jinks faithfully copies that resource type into the generated app;
  `teip:custom-odd-install` then fails its `doc-available()` check — the file exists, it just isn't
  an XML document — and stamps `resources/odd/template.odd.xml` over it. That starter's
  `<schemaSpec source="teipublisher.odd"/>` refers to *itself*, so once `teipublisher.odd` (not only
  `annotations.odd`) went binary, `odd:get-compiled` recursed into the starter until the JVM threw
  `java:java.lang.StackOverflowError`: `jinks update --reinstall` died with a bare 500 from
  `/api/generator/<app>/deploy`, and the app was left unroutable (`XQST0059` on
  `transform/<odd>-web-module.xql`) while a later plain `jinks update` only reported "No changes
  detected". `.odd` (and `.html` templates) now map to `application/xml` in `entrypoint.js` and
  `ci-bootstrap-profile.sh`, `upload-profile.sh` verifies after every upload that each ODD really is
  an XML resource, and `restoreAnnotationsOdd()` stays as defence in depth.
- **`GET /api/reconcile/v0.2` (or any path merely *starting with* a declared route) wrongly
  matches that route** instead of 404ing — `router:create-regex` in the bundled `roaster` package
  built path-matching regexes anchored only at the start, never the end (upstream issue
  eeditiones/roaster#122). This project's `tei-publisher-roaster` checkout already carries the fix
  (now built from `feature/reconcile`, i.e. `2.1.5`; see the build notes above), but — same class
  of bug as the `tei-publisher-lib` one above — the image never actually ran it. Fixed identically:
  a `roaster-builder` Dockerfile stage plus `entrypoint.js`'s package replacement. (The first
  attempt still did not take effect, because installing the new .xar *next to* the bundled one is
  silently inert — see the package-replacement note below.)

All were re-verified together against a fully fresh `podman build` + `podman run` (no reused
layers beyond the base image, no persisted volume): i18n resources serve real translations, the
annotate view has no `XQDY0025`, the ODD recompile succeeds, a Playwright check confirms `fx-fore`
upgrades correctly with none of the raw-markup strings visible in the rendered page, a screenshot of
the annotation toolbar shows real icons instead of blank buttons, `annotations.odd`'s `cssClass`
rules survive app creation, and `GET /api/reconcile/v0.2` 404s instead of matching the manifest
route. Full regression (25 XQSuite + 39 Cypress API + 6 Cypress GUI + `cors-check.sh` + a real Match
round-trip against both the 0.2 and 1.0-draft local testbenches) is green against this image as of
`0.1.2`.

A later regression pass (2026-08-30, after rebasing the `jinks`/`roaster`/`components` forks onto
their current upstream — see the `fork_rebases_aug2026` project memory) rebuilt this image fresh and
caught two more real bugs, plus a follow-up security review of `reconcile/` and the annotate
editor's client code found three more — all five now fixed and baked into `0.1.3`:
- **XQPST0003/err:XPDY0002 "Undefined context sequence for 'child::{}id'" breaking `POST /api/odd`
  for every single ODD/output-mode combination**, entirely unrelated to the ODD problem above — a
  raw, unescaped `<pb-param ...>` tag and a live single-brace `{id}` accidentally landed inside a
  doc comment sitting *inside* `tei-publisher-lib`'s `model:map()`, in the exact region that's a
  real XQuery direct element constructor representing generated code (the file's own `{{ }}`
  doubled-brace convention exists precisely to prevent this). Fixed upstream in the
  `tei-publisher-lib` fork (`9238d76`, `e6b4661`).
- **Stored XSS in `GET /suggest/flyout`**: its "html" field was built by raw string concatenation,
  not a real element constructor, and interpolated an entity's label — text extracted straight from
  document content — unescaped. Fixed in `reconcile/` (`reconc:escape-html`).
- **`500` + internal-path leak on a non-numeric `limit` query parameter** on four routes
  (`suggest/entity`, `suggest/property`, `suggest/type`, `extend/propose`) — roaster's own
  parameter-casting middleware threw uncaught for an OpenAPI `type: integer` parameter. Fixed in
  `reconcile/` by loosening those params to `type: string` and parsing them the same lenient,
  capped way the POST-body `limit` already was.
- **A property condition with `matchQuantifier: "none"` against a property a candidate's type
  doesn't define at all was incorrectly treated as matching** — the opposite of the documented
  "absent extractor never matches" contract. Fixed in `reconcile/`'s `reconc-cond:evaluate`.
- **Two client-side stored-XSS spots in the annotate editor**: `pb-authority-lookup.js` rendered
  every connector's search-result label as raw HTML by default (not just the flyout above) —
  scoped to an explicit opt-in `labelIsHtml` flag, set only by KBGA's own pre-formatted `asHtml`
  field. `annotations.js` built a `.form-ref` status message's `innerHTML` from a template literal
  interpolating the reference field's value (pre-populated from a document's own `@ref`/`@key`
  attribute) and set the "note" detail popup's `innerHTML` straight from document content — both
  now use real text nodes/`.textContent` instead.

Full regression (26 XQSuite + 48 Cypress API + 6 Cypress GUI, `cors-check.sh`, both testbenches) is
green against a completely clean (`--no-cache`) rebuild incorporating all five fixes, published as
`0.1.3`.

A later pass (2026-12-30) merged upstream `tei-publisher-components` 3.7.0 into the fork's
`feature/reconcile` branch and rebuilt from scratch to verify the result. Upstream had replaced
`tippy.js` with a Popover API + floating-ui implementation in exactly the file the branch also
changed (`pb-view-annotate.js`'s click-to-view annotation popup), so that was the interesting
part: the merge keeps upstream's `PbPopoverPopup` and the branch's `getId()` legacy-`@key`
resolution, `pb-annotation-detail` preview hand-off and capped `.info` area on top of it. Upstream's
own new unit test for that popup (`test/pb-view-annotate.test.js`, asserting the popup's theme
background and destroy-on-repaint behaviour) passes against the merged code.

Verified against the fresh image (`tp-reconc-demo:merge-test`, container on a clean volume):
- 26 XQSuite tests, 48 Cypress API tests and 6 Cypress GUI tests green (the GUI spec's two failures
  on a very first, cold run were flaky retries, not reproducible: a rerun was 6/6).
- `tei-publisher-components`' own karma suite: 64 passing, 2 failing — `pb-formula` and
  `pb-view`'s "emits and receives events", both of which load documents from the stock
  *tei-publisher* app's data (`doc/documentation.xml`) that this demo app simply doesn't have;
  unrelated to the merge and reproducible without it.
- `cors-check.sh` green, and `GET /api/reconcile/v0.2` (and any other path merely *starting* with a
  declared route) now falls through to the app's normal 404 page instead of returning the manifest,
  confirming the patched roaster is live.
- Local testbench 0.2 and 1.0: manifest loads, Match/Reconcile returns schema-validated results, and
  on 1.0 the Suggest, Preview (real entity preview incl. the portrait thumbnail) and Extend tabs all
  work against the endpoint. Screenshots + captured text are in
  `reconcile/doc/testbench-runs/{0.2,1.0}/*merge-2026-12-30*`.

### Image `2026-12-31-2fd2079`: TEI Publisher 11.0.2, roaster 2.1.5

`tp-reconc-demo:2026-12-31-2fd2079` — built on `existdb/teipublisher:11.0.2`, with the bundled
`tei-publisher-lib` 6.1.2 / `roaster` 1.13.1 replaced by 6.2.0 / 2.1.5 (see the package-replacement
note above), then verified from a fresh container on a clean volume:

- First boot deploys `base10` (129 files) — this repo's copy, so the register snapshot contract and
  the `@key`/`@ref` resolution are live rather than stock — plus `reconcile` (42), `annotate` (40)
  and `forms` (2), creates the app, recompiles the ODDs (HTTP 200) and ends with
  `package versions in /exist/data/expathrepo: roaster-2.1.5, tei-publisher-lib-6.2.0`.
  A plain `podman restart` of the same container takes the skip paths (`already the only installed
  version`, `base10 already declares`, `app's expath-pkg.xml already admits`) and stays green.
- Content check on that fresh container: `teipublisher.odd` with 109 `elementSpec`s and all 8
  resolvable-id `@key`/`@ref` param expressions, `annotations.odd` with its 18 `elementSpec`s
  (i.e. **not** stubbed to base10's blank starter), `modules/registers.xql` carrying
  `rapi:entry-link`/`rapi:provenance-attributes`/`rapi:identifier-elements`, and 54 regenerated
  transform files. `/api/parts/sermons/27004.xml/body?odd=annotations.odd` still emits
  `annotation … authority` classes (4 person, 7 place), so entity markup survives app creation.
- XQSuite: 70 tests in 4 suites, all passing (reconcile config 22, conditions 12, negotiation 14,
  base10 register copies 22). Cypress API: 78/78 (`reconcile.cy.js` 73, `registers.cy.js` 5).
  Cypress GUI: 13/13 (`annotate-register-editor.cy.js` 5, `annotate-reconciliation.cy.js` 8).
  `cors-check.sh`: green.
- `GET /api/reconcile/v0.2`, `/api/reconcilexx` and `/api/reconcile/nonexistent/xyz` all fall
  through to the app's normal error page instead of answering with the manifest (route regex
  anchored — i.e. roaster 2.1.5's code really is the one running), while `/api/reconcile` and
  `/api/reconcile/` still answer, and an `application/reconciliation.v1+json` request `Content-Type`
  is accepted.
- Both local testbenches (1.0 and 0.2) pass; screenshots in
  `reconcile/doc/testbench-runs/{0.2,1.0}/2026-12-31-2fd2079-*` and captured text in
  `reconcile/doc/testbench-runs/result-2026-12-31-2fd2079.txt`.
- Still green after `jinks update tp-reconc --reinstall` **and** a container restart on the same
  volume: the deploy succeeds (it used to die with `StackOverflowError`/500 when `.odd` uploads were
  stored as binary), the identity checks above still read 109/18 specs, and `/api/reconcile` plus
  the annotate route still answer 200 with the `annotation … authority` classes intact.
  The restart is not optional: `--reinstall` removes the app's `resources/lib/` (the components
  bundle is uploaded by this entrypoint on every boot, not by Jinks), so until the container
  restarts the pages load without any web components — `pb-components-bundle.js` answers 404, no
  custom element upgrades, and the GUI suites fail while the API suites stay green. Restart, wait
  for `Ready:`, then run the GUI tests.

### Image `2026-12-31-0ddd425`: configurable entity ids, both conventions proven

Same base and hardening as the image below, built from outer `0ddd425`, jinks `8f5a32ea` and
`tei-publisher-components` `e16b9c20` (the `@key`/`@ref` work). Verified from a fresh container on
a clean volume:

- `features.annotate.configs.tei.key` is one setting: this app writes the id+label convention (id
  → `@ref`, label → `@key`, plus `@link` and the GND id), while `docker/app-config-keylegacy.json`
  generates a second app from the *same* profiles that keeps upstream's convention (id → `@key`,
  nothing else written).
- XQSuite: all suites pass on **both** apps — 84 tests in 5 suites each.
- Cypress on the demo app: **107/107** (API 73 + 5 + 4 + 8, GUI 5 + 8 + 3 + 1).
- `run-convention-matrix.sh --gui`: the entity-identifier specs pass unchanged against both apps
  (8 storage-level tests and the editor spec in each) — that is the assertion, since they derive
  every expectation from the app's own configured attribute.
- `cors-check.sh`: green. Both local testbenches (1.0 and 0.2) pass —
  `result-2026-12-31-0ddd425.txt` and the screenshots under
  `reconcile/doc/testbench-runs/{0.2,1.0}/2026-12-31-0ddd425-*`.
- Still 107/107 and 84/84 on both apps after `jinks update tp-reconc --reinstall` **and** a
  container restart on the same volume, and the matrix green twice in a row, so nothing above
  depends on state left over from the first boot.

Two behavioural notes worth keeping in mind when reading older sections below: the eight specs
above (not six) are the maintained set, and `annotate-reconciliation.cy.js` no longer patches the
deployed template's `fields` attribute — it asserts the rendered mapping instead, because the page
derives it from the configuration. The old guard outlived its run and hardcoded one convention into
a template every other spec shares.

### Image `2026-12-31-conf642`: same base + eXist 6.4.2 module restrictions

Built from the same base as above plus the `confhard` stage and `patchStaticXslfoImport()`, and
verified from a fresh container on a clean volume:

- First boot: `disabled jndi, mail, sql, xslfo` at build time, then at run time the three bundled
  apps are patched (`XSL-FO module: tei-publisher's / tp-serafin's / tp-workbench's document.xql now
  imports the module lazily`), our own app is not (already lazy), `recompiled ODDs: HTTP 200`, and
  `Ready:` — i.e. the hardening does not disturb ODD compilation, which is the one step that
  touches nearly every module of the app.
- A plain `podman restart` takes the skip paths (`no app needs the lazy import patch`, `already the
  only installed version`, `already declares`) and all four apps answer again — the patch is
  idempotent, not something that accumulates.
- The four modules really are unimportable by URI (`jndi`/`mail`/`sql`/`xslfo` → `err:XQST0059`,
  caught as `BLOCKED`); `/api/collection` answers 200 for `tp-reconc`, `tei-publisher`,
  `tp-serafin` and `tp-workbench`, and the manifest answers 200.
- XQSuite: all suites pass. Cypress: **98/98** (API 73 + 5 + 4, GUI 5 + 8 + 3). `cors-check.sh`:
  green. Both local testbenches (1.0 and 0.2) pass — `result-2026-12-31-conf642.txt` and the
  screenshots under `reconcile/doc/testbench-runs/{0.2,1.0}/2026-12-31-conf642-*`.
- Still 98/98 after `jinks update tp-reconc --reinstall` **and** a container restart on the same
  volume, so nothing above depends on state left over from the first boot.

Known local-only noise, not image-related: running the checkout's *entire* Cypress tree (28 specs)
hits the pre-existing reds in `authentication`, `documents`, `document-view`, `search` and
`register-*` (they need fixtures/auth the profile doesn't set up), and Cypress eventually segfaults
around spec 20 of 28; the six specs above are the ones this project maintains.

One more log line is expected and **not** a bug: `pb-login`'s own `_checkLogin` component
(`tei-publisher-components/src/pb-login.js`) issues an unauthenticated status-check POST to
`/api/login/` on every page load to find out whether a session already exists; a `401 Wrong user
or password` from that specific probe is normal even while actually logged in via a real session
cookie elsewhere - it isn't evidence of a login problem.

## Known limitations / next steps

- **PDF export (`/api/document/{id}/pdf`) answers 500 `variable $pm-config:fo-transform is not
  set`** in this image. Pre-existing and unrelated to the `conf.xml` hardening: it is identical with
  the original static `xslfo` import and with the lazy one, and on both the hardened and the stock
  container. The generated `modules/pm-config.xql` declares a `web` transform but no `fo` one — no
  FO output model is compiled for `teipublisher.odd` here — so the route fails before it ever
  reaches XSL-FO. Everything else, including the HTML/EPUB routes that share this module, works.
  No gate exercises PDF output, so this is noted rather than fixed.
- Setup happens at container *first boot*, not baked into the image layers — simpler and more
  robust given the base image has no shell to run setup *during* `docker build`, at the cost of
  a slower first start. True build-time baking is possible (e.g. via a `docker commit`-based
  build step outside plain Dockerfile `RUN` semantics) but wasn't attempted here; flag if you
  want it.
- `tei-publisher-components`'s committed `package-lock.json` has drifted from `package.json` in
  this checkout — the Dockerfile uses `npm install`, not `npm ci`, to tolerate that. Regenerating
  a clean lockfile (and switching to `ci`) would make builds more reproducible.
