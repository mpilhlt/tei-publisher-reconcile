#!/usr/bin/env bash
# run-convention-matrix.sh — run the entity-identifier contract specs against *both*
# conventions at once, i.e. against two generated apps that differ in exactly one setting:
#
#   tp-reconc            features.annotate.configs.tei.key = "ref"  (id -> @ref, label -> @key)
#   tp-reconc-keylegacy  features.annotate.configs.tei.key = "key"  (upstream default, id -> @key)
#
# The specs are written to be configuration-agnostic - they read the configured attribute from
# the app's context.json and derive every expectation from it - so "the same spec passes
# unchanged in both apps" is the actual assertion. Running it in only one app proves half of
# the contract and silently assumes the other half.
#
# GUI specs need the components bundle in each app's resources/lib (see docker/README.md);
# `jinks update --reinstall` deletes it, so re-upload before running those.
#
# Usage:
#   run-convention-matrix.sh [--gui] [--checkout <dir>] [-- <server>]
#     --gui             also run the GUI spec (needs the components bundle deployed - i.e. the
#                       one built from tei-publisher-components, not the released pb-components
#                       the CDN serves; CI runs the API half only for that reason)
#     --checkout <dir>  existing Cypress checkout (default: <repo>/tp-reconc-checkout)
#     -- <server>       eXist base URL (default $EXISTDB_SERVER or http://localhost:8080)
# Env: CYPRESS_RUN_BINARY / XDG_CACHE_HOME as for any Cypress run, plus
#      LEGACY_APP (default tp-reconc-keylegacy) and PRIMARY_APP (default tp-reconc).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$HERE/../../.." && pwd)"
PROFILE="$REPO_ROOT/tei-publisher-jinks/profiles/annotate"

RUN_GUI=0
CHECKOUT="$REPO_ROOT/tp-reconc-checkout"
SERVER="${EXISTDB_SERVER:-http://localhost:8080}"
while [ $# -gt 0 ]; do
  case "$1" in
    --gui) RUN_GUI=1; shift ;;
    --checkout) CHECKOUT="${2:?--checkout needs a directory}"; shift 2 ;;
    --) shift; SERVER="${1:-$SERVER}"; shift || true ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

PRIMARY_APP="${PRIMARY_APP:-tp-reconc}"
LEGACY_APP="${LEGACY_APP:-tp-reconc-keylegacy}"

SPECS=(test/cypress/e2e/api/entity-attributes.cy.js)
if [ "$RUN_GUI" = 1 ]; then
  SPECS+=(test/cypress/e2e/gui/annotate-key-convention.cy.js)
fi

# The checkout is a generated app's own tree; copy the current profile source over it so this
# always tests what is in the working tree, not a stale copy. Without a profile source next to
# this script (CI checks the outer repo out on its own and assembles the checkout separately),
# the checkout's own copy is used - and it must already contain every spec, so a missing one
# fails here instead of silently running a shorter suite.
for spec in "${SPECS[@]}"; do
  mkdir -p "$CHECKOUT/$(dirname "$spec")"
  if [ -f "$PROFILE/$spec" ]; then
    cp "$PROFILE/$spec" "$CHECKOUT/$spec"
  elif [ -f "$CHECKOUT/$spec" ]; then
    echo "using the checkout's own copy of $spec (no profile source at $PROFILE)"
  else
    echo "missing spec: neither $PROFILE/$spec nor $CHECKOUT/$spec exists" >&2
    exit 1
  fi
done

run_specs() {
  local app="$1"
  local spec_csv
  spec_csv="$(printf '%s,' "${SPECS[@]}")"
  echo
  echo "===== $app ($(cd "$CHECKOUT" && npx cypress --version 2>/dev/null | head -1 || true))"
  ( cd "$CHECKOUT" && npx cypress run \
      --spec "${spec_csv%,}" \
      --config "baseUrl=$SERVER/exist/apps/$app" )
}

run_specs "$PRIMARY_APP"
run_specs "$LEGACY_APP"
echo
echo "Both conventions green."
