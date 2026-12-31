#!/usr/bin/env bash
# ci-install-roaster.sh — replaces the roaster package bundled with a stock TEI Publisher
# image with a build of this project's roaster fork.
#
# Why CI has to do this at all: two behaviours the reconciliation suite pins are not in any
# released roaster build. (1) Route anchoring — the bundled roaster matches routes with an
# unanchored regex, so /api/reconcile/v0.2 is answered by the /api/reconcile manifest route
# instead of 404 (eeditiones/roaster#122). (2) Structured syntax suffixes — a request whose
# Content-Type mirrors the negotiated response type (application/reconciliation.v1+json) was
# rejected with 400 errors:BODY_CONTENT_TYPE (RFC 6839). Both are fixed in this project's
# roaster fork, on the 2.x line (feature/reconcile) and backported to 1.x
# (fix/roaster-1.x-route-regex). CI installs the 1.x backport because the stock image's base10
# profile still declares `roaster semver="1"`.
#
# Why *replace* instead of just installing next to it: eXist resolves an imported module URI
# against the installed packages once and caches that for the life of the JVM, so a second,
# newer roaster installed alongside the bundled one is silently inert — the boot log reports
# the new version while the old code keeps answering (verified on 11.0.2; see AGENTS.md and
# docker/entrypoint.js, which does the same on every container boot). The bundled package
# therefore has to be uninstalled first: repo:undeploy, then repo:remove.
#
# The caller MUST restart the container afterwards. The Jinks server is already running when
# the package is swapped, and its module cache cannot be invalidated any other way; the
# restart makes the new package the only resolution.
#
# Usage: ci-install-roaster.sh <roaster.xar> [server]
#   <roaster.xar> a build of the fork, e.g. dist/roaster-1.13.3.xar from
#                 `npm ci && npm run build` on fix/roaster-1.x-route-regex
#   server        default http://localhost:8080
# Env: EXISTDB_USER (default admin), EXISTDB_PASS (default "").
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"

XAR="${1:?usage: ci-install-roaster.sh <roaster.xar> [server]}"
SERVER="${2:-http://localhost:8080}"
ADMIN_USER="${EXISTDB_USER:-admin}"
ADMIN_PASS="${EXISTDB_PASS:-}"

[ -f "$XAR" ] || { echo "No such .xar: $XAR" >&2; exit 1; }
command -v unzip >/dev/null || { echo "unzip is required to read the package descriptor" >&2; exit 1; }

# Read the identity straight out of the package instead of hardcoding it: roaster's package URI
# is http://e-editiones.org/roaster (NOT http://exist-db.org/apps/roaster - guessing that once
# made this script uninstall nothing and install the new build *next to* the bundled one, which
# is exactly the silently-inert state the replacement exists to avoid).
PKG_XML="$(unzip -p "$XAR" expath-pkg.xml)"
field() { sed -n "s/.*<package[^>]* $1=\"\([^\"]*\)\".*/\1/p" <<< "$PKG_XML"; }
PKG_URI="$(field name)"
PKG_ABBREV="$(field abbrev)"
PKG_VERSION="$(field version)"
[ -n "$PKG_URI" ] && [ -n "$PKG_ABBREV" ] && [ -n "$PKG_VERSION" ] || {
  echo "FAILED: could not read name/abbrev/version from $XAR's expath-pkg.xml" >&2
  exit 1
}

DB_PATH="/db/ci-roaster.xar"
EXPECTED_COLLECTION="/db/system/repo/${PKG_ABBREV}-${PKG_VERSION}"

echo "Installing $(basename "$XAR") from $(cd "$(dirname "$XAR")" && pwd)/$(basename "$XAR") into $SERVER"
echo "  package: $PKG_URI ($PKG_ABBREV $PKG_VERSION)"
echo "  expected install dir: $EXPECTED_COLLECTION"

# 1. Upload the .xar somewhere outside /db/system/repo. A plain PUT into the repo collection
#    does not install reliably (the file just sits next to the installed packages), and
#    /exist/autodeploy is not an option either: it dedupes purely by package ID and never
#    compares versions, so a newer .xar dropped there silently loses to the bundled build.
code=$(curl -s -o /dev/null -w '%{http_code}' -u "$ADMIN_USER:$ADMIN_PASS" -X PUT \
  -H 'Content-Type: application/octet-stream' \
  --data-binary "@$XAR" "$SERVER/exist/rest$DB_PATH")
case "$code" in
  200|201) echo "  uploaded to $DB_PATH" ;;
  *) echo "FAILED: uploading $(basename "$XAR") returned HTTP $code" >&2; exit 1 ;;
esac

run_query() {
  local q
  q="$(mktemp)"
  cat > "$q"
  EXISTDB_SERVER="$SERVER" EXISTDB_USER="$ADMIN_USER" EXISTDB_PASS="$ADMIN_PASS" \
    "$HERE/ad-hoc-xquery.sh" "$q"
  rm -f "$q"
}

# 2. Uninstall the bundled package. repo:undeploy can fail when the package was never
#    deployed by the repo manager (it is baked into the image), hence the try/catch.
uninstall_out=$(run_query <<XQUERY
import module namespace repo="http://exist-db.org/xquery/repo";
let \$uri := "$PKG_URI"
return (
  try { repo:undeploy(\$uri) } catch * { () },
  repo:remove(\$uri)
)
XQUERY
)
case "$uninstall_out" in
  *exception*) echo "FAILED: uninstalling the bundled roaster:" >&2; echo "$uninstall_out" >&2; exit 1 ;;
esac
echo "  bundled roaster uninstalled"

# 3. Install ours as the only installed version.
install_out=$(run_query <<XQUERY
import module namespace repo="http://exist-db.org/xquery/repo";
repo:install-and-deploy-from-db("$DB_PATH")
XQUERY
)
case "$install_out" in
  *exception*) echo "FAILED: installing $(basename "$XAR"):" >&2; echo "$install_out" >&2; exit 1 ;;
esac
echo "  installed"

# 4. Verify the *installed* state, not just that the install call did not throw: the package
#    has to be registered, our build has to be the one in /db/system/repo (module resolution
#    reads that directory), and the bundled version must be gone.
verify_out=$(run_query <<XQUERY
import module namespace repo="http://exist-db.org/xquery/repo";
let \$uri := "$PKG_URI"
let \$expected := "${PKG_ABBREV}-${PKG_VERSION}"
let \$dirs := xmldb:get-child-collections("/db/system/repo")[matches(., "^${PKG_ABBREV}-")]
return string-join(
  (
    if (repo:list() = \$uri) then "ok: package registered" else "FAIL: package not registered",
    if (\$dirs = \$expected) then "ok: /db/system/repo/" || \$expected else "FAIL: no /db/system/repo/" || \$expected,
    if (count(\$dirs) = 1) then "ok: it is the only installed roaster" else "FAIL: other roaster builds still installed: " || string-join(\$dirs, ", ")
  ),
  codepoints-to-string(10)
)
XQUERY
)

failed=0
while IFS= read -r line; do
  case "$line" in
    ok:*) echo "  $line" ;;
    FAIL:*) echo "  $line" >&2; failed=1 ;;
    *) [ -n "$line" ] && echo "  $line" ;;
  esac
done <<< "$verify_out"

if [ "$failed" -ne 0 ]; then
  echo "FAILED: roaster verification after install (see above)" >&2
  exit 1
fi

cat <<EOF
Done. Restart the container before generating or touching any app, so the JVM rebuilds its
module resolution against the new package:

    podman restart <container>   # or: docker restart <container>

Then wait for the Jinks server to answer 200 again.
EOF
