#!/usr/bin/env bash
# ci-run-xqsuite.sh — runs this project's XQSuite unit test modules against a generated
# app and exits nonzero if anything failed, errored, or the suite itself couldn't even
# load (a compile error surfaces as an <exception> envelope, not a <testsuites> report -
# checked for explicitly, since a naive failures="0" grep would otherwise treat that as a
# false pass).
#
# Suites: the reconcile profile's own (config / conditions / negotiation) plus, when the app
# was generated from a base10 profile that ships test/xqsuite, base10's register suites (the
# render-back-onto-TEI snapshot contract of rapi:create-record, and its roundtrip determinism:
# same record -> same entry, same entry -> same document).
#
# Usage: ci-run-xqsuite.sh <abbrev> [server]
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"

ABBREV="${1:?usage: ci-run-xqsuite.sh <abbrev> [server]}"
SERVER="${2:-http://localhost:8080}"
USER="${EXISTDB_USER:-admin}"
PASS="${EXISTDB_PASS:-}"

IMPORTS=""
NS=""
add_suite() {
  # add_suite <prefix> <namespace> <path-under-test/xqsuite>
  IMPORTS="${IMPORTS}import module namespace ${1}=\"${2}\" at \"xmldb:exist:///db/apps/${ABBREV}/test/xqsuite/${3}\";
"
  if [ -z "$NS" ]; then
    NS="util:list-functions(\"${2}\")"
  else
    NS="${NS}, util:list-functions(\"${2}\")"
  fi
}

add_suite t1 "http://teipublisher.com/api/reconcile/config/test" "reconcile-config.xqm"
add_suite t2 "http://teipublisher.com/api/reconcile/conditions/test" "reconcile-conditions.xqm"
add_suite t3 "http://teipublisher.com/api/reconcile/negotiation/test" "reconcile-negotiation.xqm"

# base10's suite is optional: a stock base10 profile ships no test/xqsuite, so probe for the
# module instead of assuming it is deployed (a missing module would fail the whole query).
# Probed via the collection listing, not a REST GET: a plain GET on a .xqm *executes* it and
# ?_source=yes is not permitted for these resources.
add_if_deployed() {
  # add_if_deployed <prefix> <namespace> <file>
  if [ "$(EXISTDB_SERVER="$SERVER" EXISTDB_USER="$USER" EXISTDB_PASS="$PASS" "$HERE/ad-hoc-xquery.sh" \
        <<< "'${3}' = xmldb:get-child-resources('/db/apps/${ABBREV}/test/xqsuite')" | tr -d '[:space:]')" = "true" ]; then
    add_suite "$1" "$2" "$3"
  else
    echo "note: /db/apps/${ABBREV}/test/xqsuite/${3} not deployed, skipping its suite" >&2
  fi
}

add_if_deployed t4 "http://teipublisher.com/api/registers/copy/test" "registers-copy.xqm"
add_if_deployed t5 "http://teipublisher.com/api/registers/roundtrip/test" "registers-roundtrip.xqm"

QUERY="$(mktemp)"
cat > "$QUERY" << XQEOF
${IMPORTS}import module namespace test="http://exist-db.org/xquery/xqsuite" at "resource:org/exist/xquery/lib/xqsuite/xqsuite.xql";
test:suite((${NS}))
XQEOF

RESULT="$(EXISTDB_SERVER="$SERVER" "$HERE/ad-hoc-xquery.sh" "$QUERY")"
rm -f "$QUERY"

echo "$RESULT"

if echo "$RESULT" | grep -q "<exception>"; then
  echo "XQSuite run itself errored - see envelope above (likely a compile error in one of the test/source modules)." >&2
  exit 1
fi

total_failures=0
for n in $(echo "$RESULT" | grep -oE 'failures="[0-9]+"' | grep -oE '[0-9]+'); do
  total_failures=$((total_failures + n))
done
total_errors=0
for n in $(echo "$RESULT" | grep -oE 'errors="[0-9]+"' | grep -oE '[0-9]+'); do
  total_errors=$((total_errors + n))
done

if [ "$total_failures" != "0" ] || [ "$total_errors" != "0" ]; then
  echo "XQSuite: $total_failures failure(s), $total_errors error(s)." >&2
  exit 1
fi

echo "XQSuite: all tests passed."
