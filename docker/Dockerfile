# Self-contained demo image for the reconciliation project: reconcile profile + the patched
# annotate profile (dispatcher/field-mapping fixes, see the annotation_config_dispatcher_dormant
# project memory) + a self-hostable tei-publisher-components build + patched tei-publisher-lib
# and roaster packages, all baked in.
#
# The base image (existdb/teipublisher:11.0.2) has NO shell and NO coreutils - confirmed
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

# --- Stage: the pinned TEI Publisher release everything is built on -----------------------
# Named, because two stages start from it: the final image below, and the conf.xml hardening
# stage (which needs a shell - neither this image nor the final one has one).
# Fully-qualified (not the short "existdb/teipublisher:11.0.2"): rootless podman on hosts with
# no containers-registries.conf / no docker.io unqualified-search-registries entry refuses to
# guess the registry for short names and fails the build outright. Same fix already applied to
# skills/teipublisher-reconciliation-testing/scripts/up.sh - see the local_env_node_podman
# project memory.
FROM docker.io/existdb/teipublisher:11.0.2 AS teipub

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
# Pinned to the newest release before this base image's jinks (2.6.0, 2026-09-06); both the
# `create`/`update` calls the entrypoint makes and the profile boilerplate it writes are
# client-side, so this needs to match the server's HTTP API rather than its own version.
RUN npm install -g @teipublisher/jinks-cli@2.6.0 --prefix /opt/jinks-cli

# --- Stage: build the roaster .xar ---------------------------------------------------------
# This image installs roaster from this repo's fork instead of taking the 1.13.1 bundled with the
# base image, because two fixes are missing from it:
#   - route matching: the bundled roaster has an unanchored route regex (eeditiones/roaster#122),
#     so any path merely starting with a declared route matches it - GET /api/reconcile/v0.2
#     answered with the bare /api/reconcile route's manifest instead of 404. Fixed upstream in
#     2.1.1.
#   - body:content-type must accept a +json/+xml structured syntax suffix (RFC 6839) request
#     media type for a route declaring application/json or application/xml, so a client may mirror
#     the negotiated representation type (application/reconciliation.v1+json, per the spec's
#     "Version Negotiation") in its own Content-Type instead of being rejected with 400. Not
#     upstream: the fork's `feature/reconcile` branch (2.1.5) carries it, and so does the 1.13.3
#     backport on `fix/roaster-1.x-route-regex`.
# This image uses the **2.x** line: it is where upstream's fixes actually land, and the app-level
# dependency that used to exclude it (`roaster semver="1"` in base10's profile manifest, which is
# what expath-pkg.tpl.xml writes into every generated app) is widened to `semver-min 1 /
# semver-max 2` by entrypoint.js - the same declaration upstream's tei-publisher-jinks `base10`
# carries. 2.0's breaking change is that array-typed and repeating form fields are now delivered
# as arrays rather than scalars; the reconciliation and annotate routes are verified against it by
# the Cypress suites in this repo.
#
# Declaring a range that *admits* 2.1.5 is necessary but not sufficient: eXist resolves an imported
# module URI against the installed packages, caches that for the life of the JVM, and keeps using
# the base image's bundled 1.13.1 when it is installed alongside (verified on 11.0.2 - the app kept
# running 1.13.1's unanchored route regex with 2.1.5 installed, deployed and satisfying the
# dependency range). entrypoint.js therefore *uninstalls* the bundled package (repo:undeploy +
# repo:remove) before installing this build, so 2.1.5 is the only installed roaster; the boot log
# prints the package versions it ends up with.
FROM docker.io/library/node:22-slim AS roaster-builder
WORKDIR /src
COPY tei-publisher-roaster/package.json tei-publisher-roaster/package-lock.json ./
# Fail fast -- and explain -- when the checkout is not the expected branch. The .xar is
# version-pinned below, so a wrong checkout would otherwise only surface as a missing dist/ file
# after the whole (slow) build.
RUN node -e 'const v = require("./package.json").version; if (!/^2\.1\./.test(v)) { console.error("\nERROR: tei-publisher-roaster is at version " + v + ", but this image installs 2.1.5.\nCheck it out on the right branch and rebuild:\n    git -C tei-publisher-roaster checkout feature/reconcile\n"); process.exit(1) }'
RUN npm install
COPY tei-publisher-roaster/ ./
RUN npm run build

# --- Stage: build the patched tei-publisher-lib .xar --------------------------------------
# 11.0.2 bundles tei-publisher-lib 6.1.2; this image deliberately replaces it with this local
# checkout (6.2.0), the version the reconcile/annotate profiles are developed and verified
# against. It also carries the fix for `err:XQDY0025: element has more than one attribute
# 'data-tei'` (model:map() unconditionally wrote that attribute even when one already existed),
# which crashed the annotate view on the stock library. Rebuild the .xar here rather than assume
# a pre-built one exists (it's a gitignored build artifact, not something to commit).
FROM docker.io/library/debian:bookworm-slim AS lib-builder
RUN apt-get update && apt-get install -y --no-install-recommends ant default-jre-headless && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY tei-publisher-lib/ ./
RUN ant xar

# --- Stage: apply eXist 6.4.2's module restrictions to the base image's conf.xml ------------
# RUN needs a shell, which neither the TEI Publisher image nor the final stage has, so the
# rewrite happens in a normal node image and only the resulting file is copied back. What and
# why is in docker/harden-conf.js; the second invocation is a check that fails the build if the
# transform did not take, instead of shipping an image that only *looks* hardened.
FROM docker.io/library/node:22-slim AS confhard
COPY docker/harden-conf.js /tmp/harden-conf.js
COPY --from=teipub /exist/etc/conf.xml /tmp/conf.xml
RUN node /tmp/harden-conf.js /tmp/conf.xml \
 && node /tmp/harden-conf.js /tmp/conf.xml --check

# --- Final stage ----------------------------------------------------------------------------
FROM teipub

# The base image's own conf.xml has jndi/mail/sql/xslfo enabled - it is the stock eXist 6.4.0
# file, byte for byte, so nothing TEI Publisher specific lives in it - and this replaces it with
# the equivalent of 6.4.2's. See docker/README.md ("Hardening conf.xml like eXist 6.4.2").
COPY --from=confhard /tmp/conf.xml /exist/etc/conf.xml

# Bring in a real Node.js runtime - copy the whole /usr/local tree (not just the `node`
# binary) so npm's own supporting files come along too. Confirmed empirically to run
# correctly against this base image's glibc (docker/README.md documents the test).
COPY --from=nodesrc /usr/local /usr/local

# NOT dropped into /exist/autodeploy/: this base image already bundles tei-publisher-lib-6.1.2
# and roaster-1.13.1 as installed packages, and eXist's autodeploy scan dedupes by package ID
# alone ("Application package ... already installed. Skipping.") - it does NOT compare versions,
# so ours would silently lose. On first boot entrypoint.js instead *uninstalls* the bundled
# package (repo:undeploy + repo:remove) and PUTs this file to /db followed by
# repo:install-and-deploy-from-db, so ours is the only installed version - merely installing it
# next to the bundled one is silently inert, because eXist caches the package it resolved for a
# module URI for the life of the JVM. See entrypoint.js's replacePackage() and docker/README.md.
COPY --from=lib-builder /src/build/tei-publisher-lib.xar /opt/app/tei-publisher-lib-6.2.0.xar
COPY --from=roaster-builder /src/dist/roaster-2.1.5.xar /opt/app/roaster-2.1.5.xar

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
# base10 is the foundation every other profile composes onto, and this repo's copy carries changes
# the base image's bundled base10 does not have:
#   - modules/registers.xql: the local-copy snapshot contract (provenance @source/@synced,
#     <idno>/<ptr> identifier elements, the `link` property) behind the annotate editor's entity
#     creation,
#   - resources/odd/teipublisher.odd: @key/@ref resolution that prefers the first *resolvable*
#     identifier, so @key=<label slug> + @ref=<register id> still resolves to the register entry.
# Without it a fresh container would silently run stock behaviour for both.
COPY tei-publisher-jinks/profiles/base10 /opt/profiles/base10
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
