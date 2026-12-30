# Self-contained demo image for the reconciliation project: reconcile profile + the patched
# annotate profile (dispatcher/field-mapping fixes, see the annotation_config_dispatcher_dormant
# project memory) + a self-hostable tei-publisher-components build + patched tei-publisher-lib
# and roaster packages, all baked in.
#
# The base image (existdb/teipublisher:10.0.0) has NO shell and NO coreutils - confirmed
# empirically (no /bin/sh, no cat/ls/which, java only). Every stage below that needs a real
# shell/toolchain (npm installs, rollup builds) runs in a *separate*, normal Debian-based node
# image; only static, already-built artifacts get copied into the final stage. The final
# stage's own setup (app creation, profile deployment) happens at container *first boot*, not
# at build time, via docker/entrypoint.js - a plain Node script invoked directly (exec form,
# no shebang/shell dependency anywhere). See docker/README.md for why, and for the
# PB_COMPONENTS_SOURCE runtime switch this image supports.
#
# Build (from the repo root):
#   podman build -f docker/Dockerfile -t tp-reconc-demo .
# Run:
#   podman run -d --name tp-reconc-demo -p 8080:8080 tp-reconc-demo

# --- Stage: source of the Node.js runtime we copy into the final (shell-less) image -------
# Node 22, not 20: current dependency trees of jinks-cli/roaster pull undici 8, which needs
# Node >= 22.19 (it uses zlib's zstd support), and jinks-cli itself documents Node >= 22.
# The copied runtime only has to run docker/entrypoint.js, so this bump is otherwise free.
FROM docker.io/library/node:22-slim AS nodesrc

# --- Stage: build the self-hosted tei-publisher-components bundle -------------------------
FROM docker.io/library/node:22-slim AS components-builder
WORKDIR /src
COPY tei-publisher-components/package.json tei-publisher-components/package-lock.json ./
# `npm install` (not `ci`): the committed lockfile has drifted from package.json in this
# checkout; install is more forgiving and was confirmed working end-to-end. --ignore-scripts:
# the package's own "prepare" script (npm run docs && npm run build:production) needs
# rollup.config.js and src/, which don't exist yet at this point in the layer cache - run the
# real build explicitly below, after the full source is copied in.
RUN npm install --ignore-scripts
COPY tei-publisher-components/ ./
RUN npm run build:production

# --- Stage: install jinks-cli globally, in an environment with a real shell/npm -----------
FROM docker.io/library/node:22-slim AS jinks-cli-builder
# Pinned to the version confirmed working throughout this project's development.
RUN npm install -g @teipublisher/jinks-cli@2.4.0 --prefix /opt/jinks-cli

# --- Stage: build the patched roaster .xar -------------------------------------------------
# The base image's own bundled roaster (1.11.0) has an unanchored route-matching regex
# (eeditiones/roaster#122): any path merely starting with a declared route matches it, e.g.
# GET /api/reconcile/v0.2 wrongly matches the bare /api/reconcile route and returns its
# manifest instead of 404. Upstream fixed this in 2.1.1, but the 2.x line cannot be used here:
# base10 (both in tei-publisher-jinks and in this base image) declares `roaster semver="1"`,
# which lands in the app's own expath-pkg.xml, and roaster 2.0 has a breaking change in how
# form fields are delivered. So `tei-publisher-roaster` must be checked out on the
# `fix/roaster-1.x-route-regex` branch (tag v1.13.1 + the same anchoring fix + upstream's
# regression tests + the structured-syntax-suffix request media type fix, version 1.13.3) when
# building this image - build the .xar here, installed the same version-aware way as
# tei-publisher-lib below (see roaster_route_regex_and_caching project memory).
#
# 1.13.3 additionally makes body:content-type accept a +json/+xml structured syntax suffix
# (RFC 6839) request media type for a route declaring application/json or application/xml, so a
# client may mirror the negotiated representation type -- application/reconciliation.v1+json, per
# the reconciliation spec's "Version Negotiation" -- in its own Content-Type instead of being
# rejected with 400. The same fix is on the fork's feature/reconcile branch (2.x) for upstream;
# only the 1.x backport is needed here, so building this image requires
# `git -C tei-publisher-roaster checkout fix/roaster-1.x-route-regex` first.
FROM docker.io/library/node:22-slim AS roaster-builder
WORKDIR /src
COPY tei-publisher-roaster/package.json tei-publisher-roaster/package-lock.json ./
# Fail fast -- and explain -- when the checkout is not the 1.x backport branch. The .xar is
# version-pinned below, so a 2.x checkout would otherwise only surface as a missing dist/ file
# after the whole (slow) build.
RUN node -e 'const v = require("./package.json").version; if (!/^1\.13\./.test(v)) { console.error("\nERROR: tei-publisher-roaster is at version " + v + ", but this image needs the 1.x backport (1.13.x).\nCheck it out on the right branch and rebuild:\n    git -C tei-publisher-roaster checkout fix/roaster-1.x-route-regex\nbase10 declares roaster semver=\"1\", and 2.x broke how form fields are delivered.\n"); process.exit(1) }'
RUN npm install
COPY tei-publisher-roaster/ ./
RUN npm run build

# --- Stage: build the patched tei-publisher-lib .xar --------------------------------------
# The base image's own bundled tei-publisher-lib crashes the annotate view with
# `err:XQDY0025: element has more than one attribute 'data-tei'` (model:map() unconditionally
# wrote that attribute even when one already existed). This local checkout carries the fix
# (bumped to 6.1.1) - rebuild the .xar here rather than assume a pre-built one exists (it's a
# gitignored build artifact, not something to commit).
FROM docker.io/library/debian:bookworm-slim AS lib-builder
RUN apt-get update && apt-get install -y --no-install-recommends ant default-jre-headless && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY tei-publisher-lib/ ./
RUN ant xar

# --- Final stage ----------------------------------------------------------------------------
# Fully-qualified (not the short "existdb/teipublisher:10.0.0"): rootless podman on hosts with
# no containers-registries.conf / no docker.io unqualified-search-registries entry refuses to
# guess the registry for short names and fails the build outright. Same fix already applied to
# skills/teipublisher-reconciliation-testing/scripts/up.sh - see the local_env_node_podman
# project memory.
FROM docker.io/existdb/teipublisher:10.0.0

# Bring in a real Node.js runtime - copy the whole /usr/local tree (not just the `node`
# binary) so npm's own supporting files come along too. Confirmed empirically to run
# correctly against this base image's glibc (docker/README.md documents the test).
COPY --from=nodesrc /usr/local /usr/local

# NOT dropped into /exist/autodeploy/: confirmed empirically that this base image already
# bundles tei-publisher-lib-6.0.2 as an already-installed package, and eXist's autodeploy scan
# dedupes by package ID alone ("Application package ... already installed. Skipping.") - it does
# NOT compare versions, so our 6.1.1 silently loses and the XQDY0025 bug stays live. Instead,
# entrypoint.js explicitly PUTs this file to /db and calls repo:install-and-deploy-from-db,
# which *does* perform a real version-aware upgrade install (the exact, proven-working procedure
# documented in README_TEST_CONTAINER.md).
COPY --from=lib-builder /src/build/tei-publisher-lib.xar /opt/app/tei-publisher-lib-6.1.1.xar
COPY --from=roaster-builder /src/dist/roaster-1.13.3.xar /opt/app/roaster-1.13.3.xar

COPY --from=jinks-cli-builder /opt/jinks-cli /opt/jinks-cli
COPY --from=components-builder /src/dist /opt/pb-components/dist
# pb-page.js's i18next backend loads translations from resources/i18n/{{ns}}/{{lng}}.json,
# sourced from this top-level i18n/ folder - a sibling of dist/, not bundled inside it. See
# entrypoint.js's deployComponents() for where this lands in the running app.
COPY tei-publisher-components/i18n /opt/pb-components/i18n

# Profile source trees entrypoint.js deploys to the Jinks server on first boot. "annotate" is
# copied whole (not just the files this project touched) so a `jinks update` later, if ever
# run against this app, has a fully self-consistent profile source to compare against.
COPY reconcile /opt/profiles/reconcile
COPY tei-publisher-jinks/profiles/annotate /opt/profiles/annotate
# "forms" is a stock Jinks profile (the base image already knows about it), but its bundled
# config.json is missing "features.forms.enabled" - the flag forms-blocks.html's "scripts"/
# "styles" templates gate on before loading fore.js/fore.css at all. Without it (and without
# "forms" listed directly in the app's own `extends` - a plain dependency-of-a-dependency isn't
# enough, see docker/app-config.json's comment) the annotate editor's <fx-fore> elements never
# upgrade and raw Fore markup renders as plain visible text. Ship the patched profile source
# and let it overwrite the stock one on first boot, same as annotate.
COPY tei-publisher-jinks/profiles/forms /opt/profiles/forms

COPY docker/entrypoint.js docker/app-config.json /opt/app/

EXPOSE 8080 8443

# PB_COMPONENTS_SOURCE: "self-hosted" (default) serves the components build baked into this
# image from the app's own resources/lib/ (same origin as the app itself, via base10's
# `script.webcomponents: "local"` mode - no separate port/CORS needed); "cdn" leaves it unset
# so base10's own template default (jsDelivr, a released @teipublisher/pb-components version)
# applies instead. Switch at container launch with `-e PB_COMPONENTS_SOURCE=cdn` - no rebuild
# needed, see docker/entrypoint.js's applyComponentsConfig(), which re-applies this every boot.
ENV PB_COMPONENTS_SOURCE=self-hosted \
    HTTP_PORT=8080 \
    APP_ABBREV=tp-reconc \
    ADMIN_USER=admin \
    ADMIN_PASS="" \
    APP_USER=tei \
    APP_PASS=simple

ENTRYPOINT ["/usr/local/bin/node", "/opt/app/entrypoint.js"]
