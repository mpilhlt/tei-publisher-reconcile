#!/usr/bin/env bash
# ci-bootstrap-profile.sh — uploads the reconcile profile's source tree into a running
# Jinks server's own profile collection via the eXist REST API, so `jinks create`/
# `update` can then compose an app from it.
#
# Why this exists (not just `jinks watch`): a *stock* existdb/teipublisher image (what
# CI boots from scratch every run, no cached volume) has never heard of this repo's
# custom "reconcile" profile — its /db/apps/jinks/profiles/reconcile collection simply
# doesn't exist yet. Plain REST PUT does not auto-create missing parent collections
# (confirmed empirically), and jinks-cli's own upload endpoint has the same limitation
# for genuinely new nested paths - so the whole collection tree has to be pre-created,
# owned by the "tei" app user, before any file lands. This mirrors the exact recipe
# used throughout local development of this profile (see the "jinks-cli gotchas"
# project memory) - just scripted instead of done by hand once per session.
#
# Usage: ci-bootstrap-profile.sh [SERVER] [PROFILE_DIR]
#   SERVER      default http://localhost:8080
#   PROFILE_DIR default <repo-root>/reconcile
# Env: EXISTDB_USER (default admin), EXISTDB_PASS (default ""), PROFILE_NAME (default: the
#      basename of PROFILE_DIR) - the name the profile is installed under, i.e. what an app's
#      `extends` has to list. Used to install a *second* profile (e.g. the `annotate` profile
#      from the jinks fork, so CI tests this repo's annotate changes rather than the base
#      image's bundled copy of them).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"

SERVER="${1:-http://localhost:8080}"
PROFILE_DIR="${2:-$(cd "$HERE/../../.." && pwd)/reconcile}"
ADMIN_USER="${EXISTDB_USER:-admin}"
ADMIN_PASS="${EXISTDB_PASS:-}"
PROFILE_NAME="${PROFILE_NAME:-$(basename "$PROFILE_DIR")}"
TARGET="/db/apps/jinks/profiles/$PROFILE_NAME"

echo "Bootstrapping profile '$PROFILE_NAME' from $PROFILE_DIR into $SERVER$TARGET"

# 1. Pre-create every directory in the tree (skipping doc/ - never part of the
#    generated-app payload, see reconcile/doc/README.md's own "What ships by default"
#    precedent for base10/registers). Passing every directory, not just leaves, is
#    harmless: local:mkcol is idempotent and recurses to parents on its own anyway.
DIR_LIST=$(find "$PROFILE_DIR" -type d ! -path '*/doc*' | sed "s#^$PROFILE_DIR#$TARGET#")

MKCOLS_XQ="$(mktemp)"
{
  echo 'declare function local:mkcol($path as xs:string) {'
  echo '    if (xmldb:collection-available($path)) then ()'
  echo '    else'
  echo '        let $parent := substring-before($path, "/" || tokenize($path, "/")[last()])'
  echo '        let $name := tokenize($path, "/")[last()]'
  echo '        return ('
  echo '            if ($parent = "" or xmldb:collection-available($parent)) then () else local:mkcol($parent),'
  echo '            xmldb:create-collection($parent, $name),'
  echo '            sm:chown(xs:anyURI($path), "tei"),'
  echo '            sm:chgrp(xs:anyURI($path), "tei"),'
  echo '            sm:chmod($path, "rwxrwxr-x")'
  echo '        )'
  echo '};'
  echo -n 'for $d in ('
  first=1
  while IFS= read -r d; do
    [ -z "$d" ] && continue
    if [ "$first" -eq 1 ]; then first=0; else echo -n ', '; fi
    printf '"%s"' "$d"
  done <<< "$DIR_LIST"
  echo ') return local:mkcol($d)'
} > "$MKCOLS_XQ"

EXISTDB_USER="$ADMIN_USER" EXISTDB_PASS="$ADMIN_PASS" EXISTDB_SERVER="$SERVER" \
  "$HERE/ad-hoc-xquery.sh" "$MKCOLS_XQ"
rm -f "$MKCOLS_XQ"

# 2. Upload every file, skipping doc/, with a Content-Type matched to its extension -
#    critical: an omitted or wrong Content-Type has silently stored a zero-byte file
#    on this exact eXist version (application/xquery for .xql/.xqm executes-not-parses
#    on GET, so verify via util:binary-doc downstream, not a plain REST GET, if you
#    ever need to double check content here).
while IFS= read -r -d '' file; do
  rel="${file#"$PROFILE_DIR"/}"
  dest="$TARGET/$rel"
  case "$file" in
    *.json) ct="application/json" ;;
    *.xql|*.xqm) ct="application/xquery" ;;
    *.xml) ct="application/xml" ;;
    # An ODD is an XML document despite its extension. Any non-XML Content-Type makes eXist store
    # it as a *binary* resource; Jinks then copies it into the generated app as binary, base10's
    # `custom-odd-install` fails its `doc-available()` check and replaces the ODD with
    # template.odd.xml - whose <schemaSpec source="teipublisher.odd"/> refers to itself, so
    # compiling it recurses until StackOverflowError and the deploy dies with a bare 500.
    # See upload-profile.sh, which does this correctly for any profile tree.
    *.odd|*.odd.xml) ct="application/xml" ;;
    *.js) ct="application/javascript" ;;
    *.html) ct="application/xml" ;;
    *) ct="text/plain" ;;
  esac
  status=$(curl -sS -u "$ADMIN_USER:$ADMIN_PASS" -X PUT -H "Content-Type: $ct" \
    --data-binary "@$file" -o /dev/null -w '%{http_code}' \
    "$SERVER/exist/rest$dest")
  if [ "$status" != "200" ] && [ "$status" != "201" ]; then
    echo "FAILED ($status): $rel" >&2
    exit 1
  fi
  echo "  uploaded: $rel ($ct)"
done < <(find "$PROFILE_DIR" -type f ! -path '*/doc/*' -print0)

# 3. Verify that every uploaded ODD really ended up as an XML resource. A wrong Content-Type is
#    not a cosmetic problem: the binary copy is propagated into the generated app, where base10's
#    `custom-odd-install` hook replaces it with template.odd.xml - whose <schemaSpec> points back
#    at teipublisher.odd, i.e. at itself - and ODD compilation then recurses until the deploy dies
#    with `java:java.lang.StackOverflowError` / HTTP 500. Cheap to check, very expensive to debug.
VERIFY_XQ="$(mktemp)"
ODD_LIST="$(cd "$PROFILE_DIR" && find . \( -name '*.odd' -o -name '*.odd.xml' \) ! -path './doc/*' | sed 's#^\./##')"
if [ -z "$ODD_LIST" ]; then
  echo "No .odd files in this profile - nothing to verify."
else
  {
    echo 'xquery version "3.1";'
    echo -n 'string-join(for $f in ('
    first=1
    while IFS= read -r odd; do
      [ -z "$odd" ] && continue
      if [ "$first" -eq 1 ]; then first=0; else echo -n ', '; fi
      printf '"%s/%s"' "$TARGET" "$odd"
    done <<< "$ODD_LIST"
    echo ') return if (doc-available($f)) then () else $f, ", ")'
  } > "$VERIFY_XQ"
  NOT_XML="$(EXISTDB_USER="$ADMIN_USER" EXISTDB_PASS="$ADMIN_PASS" EXISTDB_SERVER="$SERVER" \
    "$HERE/ad-hoc-xquery.sh" "$VERIFY_XQ" | tr -d '\n')"
  if [ -n "$NOT_XML" ]; then
    echo "ERROR: these ODDs are not stored as XML resources: $NOT_XML" >&2
    echo "       Generating an app from them will fail with StackOverflowError (see the note above)." >&2
    exit 1
  fi
  echo "Verified: every uploaded ODD is an XML resource."
fi
rm -f "$VERIFY_XQ"

echo "Profile source upload complete."
