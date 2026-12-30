#!/usr/bin/env bash
# run-testbench-cypress.sh — drive the LOCAL reconciliation testbenches (1.0 and 0.2) headlessly
# and save the evidence next to the other run artifacts.
#
# The bench has no version selector and sends no reconciliation Accept, so one run validates only
# the highest version the manifest advertises, and the 0.2 gate needs an endpoint whose manifest
# is 0.2-shaped (this script appends ?version=0.2 for the 0.2 run). See
# references/testbench-automation.md for why.
#
# The driver spec is assets/testbench-run.cy.js, copied into the checkout as
# test/cypress/e2e/tmp-testbench-gate.cy.js and removed again afterwards (KEEP_SPEC=1 to keep it).
#
# Usage: run-testbench-cypress.sh <checkout-dir> <artifacts-dir> [label]
#   checkout-dir   generated-app checkout with test/cypress (see ci-assemble-checkout.sh)
#   artifacts-dir  where the evidence lands, laid out like the profile's own artifact tree:
#                    result-<label>.txt                  both versions' page text
#                    1.0/<label>-{manifest,match}.png    the 1.0 bench
#                    0.2/<label>-{manifest,match}.png    the 0.2 bench
#   label          prefixes the artifact names (default: <yyyy-mm-dd>-<abbrev>); for cited
#                  evidence use the image tag it was run against (docker/README.md)
# Env:
#   APP_ABBREV       default tp-reconc
#   EXISTDB_SERVER   default http://localhost:8080
#   ENDPOINT         overrides the endpoint URL (default <server>/exist/apps/<abbrev>/api/reconcile)
#   BENCH_10_URL     default http://localhost:3000/testbench/1.0/#/client/
#   BENCH_02_URL     default http://localhost:3001/testbench/0.2/#/client/
#   KEEP_SPEC=1      leave the generated driver spec in the checkout
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"

CHECKOUT="${1:?usage: run-testbench-cypress.sh <checkout-dir> <artifacts-dir> [label]}"
ARTIFACTS="${2:?usage: run-testbench-cypress.sh <checkout-dir> <artifacts-dir> [label]}"
ABBREV="${APP_ABBREV:-tp-reconc}"
if [ -n "${3:-}" ]; then
    LABEL="$3"
elif [ -n "${LABEL:-}" ]; then
    LABEL="$LABEL"
else
    LABEL="$(date +%Y-%m-%d)-$ABBREV"
fi

SERVER="${EXISTDB_SERVER:-http://localhost:8080}"
ENDPOINT="${ENDPOINT:-$SERVER/exist/apps/$ABBREV/api/reconcile}"
BENCH10="${BENCH_10_URL:-http://localhost:3000/testbench/1.0/#/client/}"
BENCH02="${BENCH_02_URL:-http://localhost:3001/testbench/0.2/#/client/}"

die() { echo "ERROR: $*" >&2; exit 1; }

[ -d "$CHECKOUT" ] || die "checkout directory not found: $CHECKOUT"
[ -f "$CHECKOUT/cypress.config.cjs" ] || die "$CHECKOUT has no cypress.config.cjs (assemble a checkout first: ci-assemble-checkout.sh)"
[ -f "$HERE/../assets/testbench-run.cy.js" ] || die "driver spec asset missing: $HERE/../assets/testbench-run.cy.js"
command -v node >/dev/null || die "node not found (the testbenches' driver runs through Cypress; use nvm use 22)"

# Cypress (and the toolchain it shares with jinks-cli) needs Node >= 22.
node -e 'if (+process.versions.node.split(".")[0] < 22) { console.error("ERROR: Node " + process.versions.node + " is too old; run `nvm use 22` first."); process.exit(1) }'

for url in "$ENDPOINT" "$BENCH10" "$BENCH02"; do
    curl -sf -o /dev/null --max-time 10 "${url%%#*}" \
        || die "not reachable: $url (is the platform up, and both testbench dev servers running?)"
done

SPEC_REL="test/cypress/e2e/tmp-testbench-gate.cy.js"
SPEC="$CHECKOUT/$SPEC_REL"
DOMDIR="$(mktemp -d)"
SHOTS="$CHECKOUT/test/cypress/screenshots/${SPEC_REL##*/}"
cleanup() {
    rm -rf "$DOMDIR"
    if [ "${KEEP_SPEC:-}" != 1 ]; then rm -f "$SPEC"; fi
}
trap cleanup EXIT

# Evidence lives under per-version subdirectories, named <label>-<step>.png, where the label
# carries the date and the image tag/commit it was produced from (see docker/README.md).
mkdir -p "$ARTIFACTS/1.0" "$ARTIFACTS/0.2"
cp "$HERE/../assets/testbench-run.cy.js" "$SPEC"
rm -rf "$SHOTS"

echo "Driving the local testbenches (label: $LABEL)"
echo "  endpoint: $ENDPOINT   (+?version=0.2 for the 0.2 bench)"
echo "  benches:  $BENCH10"
echo "            $BENCH02"

( cd "$CHECKOUT" && npx cypress run --spec "$SPEC_REL" --config retries=1 \
    --env "endpoint=$ENDPOINT,bench10=$BENCH10,bench02=$BENCH02,domdir=$DOMDIR,label=$LABEL" )

copy_shots() { # <spec prefix> <version>
    cp "$SHOTS/$1-manifest.png" "$ARTIFACTS/$2/$LABEL-manifest.png"
    cp "$SHOTS/$1-match.png" "$ARTIFACTS/$2/$LABEL-match.png"
}
copy_shots tb10 1.0
copy_shots tb02 0.2

{
    echo "=== testbench 1.0 run, $LABEL ==="
    echo
    echo "endpoint entered: $ENDPOINT"
    echo "bench:            $BENCH10"
    echo
    echo "--- page text after the match ---"
    cat "$DOMDIR/tb10-client-run.txt"
    echo
    echo
    echo "=== testbench 0.2 run, $LABEL ==="
    echo
    echo "endpoint entered: $ENDPOINT?version=0.2"
    echo "bench:            $BENCH02"
    echo
    echo "--- page text after the match ---"
    cat "$DOMDIR/tb02-client-run.txt"
    echo
} > "$ARTIFACTS/result-$LABEL.txt"

echo
echo "Both testbenches passed. Artifacts:"
printf '  %s\n' \
    "$ARTIFACTS/result-$LABEL.txt" \
    "$ARTIFACTS/1.0/$LABEL-manifest.png" "$ARTIFACTS/1.0/$LABEL-match.png" \
    "$ARTIFACTS/0.2/$LABEL-manifest.png" "$ARTIFACTS/0.2/$LABEL-match.png"
