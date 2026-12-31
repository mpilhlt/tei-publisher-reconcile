#!/usr/bin/env bash
# upload-profile.sh — upload a Jinks profile's source tree (or a subset of it) into the running
# Jinks server's profile registry at /db/apps/jinks/profiles/<name>, then verify that every ODD
# arrived as a real XML resource.
#
# Why this exists: this is the dev-loop counterpart of ci-bootstrap-profile.sh, generalized to any
# profile. Doing it by hand (or with a generic "deploy a tree" helper that defaults to
# application/octet-stream) is what silently stored base10's teipublisher.odd as a *binary*
# resource. Jinks copies such a file into the generated app byte-for-byte, binary resource type
# included; base10's `custom-odd-install` hook then fails its `doc-available()` check and replaces
# the ODD with template.odd.xml - whose <schemaSpec source="teipublisher.odd"/> refers to itself -
# and `odd:get-compiled` recurses until the deploy dies with `java:java.lang.StackOverflowError`
# (HTTP 500 from /api/generator/<app>/deploy) leaving the app unroutable. The verification step at
# the end fails loudly instead, so that trap costs seconds rather than an hour.
#
# Usage:
#   upload-profile.sh <profile-name> <profile-dir> [--only <list-file>] [-- <server>]
#     <profile-name>  registry name, e.g. base10, annotate, reconcile, serafin
#     <profile-dir>   local source dir, e.g. tei-publisher-jinks/profiles/base10
#     --only <file>   upload only the relative paths listed in <file> (one per line). The profile
#                     tree stays untouched apart from those files. Used by the dev loop to push
#                     just what changed. Lines may be prefixed with "profiles/<name>/" or not.
#     -- <server>     eXist base URL (default $EXISTDB_SERVER or http://localhost:8080)
# Env: EXISTDB_USER (default admin), EXISTDB_PASS (default "").
#
# Examples:
#   upload-profile.sh base10 tei-publisher-jinks/profiles/base10
#   git -C tei-publisher-jinks status --porcelain | awk '{print $2}' > /tmp/changed.txt
#   upload-profile.sh base10 tei-publisher-jinks/profiles/base10 --only /tmp/changed.txt
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"

PROFILE_NAME="${1:?usage: upload-profile.sh <profile-name> <profile-dir> [--only <list-file>] [-- <server>]}"
PROFILE_DIR="${2:?usage: upload-profile.sh <profile-name> <profile-dir> [--only <list-file>] [-- <server>]}"
shift 2

ONLY_LIST=""
SERVER="${EXISTDB_SERVER:-http://localhost:8080}"
while [ $# -gt 0 ]; do
  case "$1" in
    --only) ONLY_LIST="${2:?--only needs a file}"; shift 2 ;;
    --) shift; SERVER="${1:-$SERVER}"; shift || true ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

ADMIN_USER="${EXISTDB_USER:-admin}"
ADMIN_PASS="${EXISTDB_PASS:-}"
TARGET="/db/apps/jinks/profiles/$PROFILE_NAME"

REL_LIST="$(mktemp)"
MKCOLS_XQ=""
VERIFY_XQ=""
trap 'rm -f "${REL_LIST:-}" "${MKCOLS_XQ:-}" "${VERIFY_XQ:-}"' EXIT
if [ -n "$ONLY_LIST" ]; then
  # Accept both bare ("profiles/base10/modules/x.xql") and relative-to-profile lines, and ignore
  # directories / deleted paths that no longer exist locally.
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    rel="${line#profiles/$PROFILE_NAME/}"
    rel="${rel#"$PROFILE_DIR"/}"
    if [ -f "$PROFILE_DIR/$rel" ]; then echo "$rel"; fi
  done < "$ONLY_LIST" > "$REL_LIST"
else
  ( cd "$PROFILE_DIR" && find . -type f ! -path './doc/*' | sed 's#^\./##' ) > "$REL_LIST"
fi
if [ ! -s "$REL_LIST" ]; then echo "Nothing to upload." >&2; exit 1; fi

echo "Uploading $PROFILE_NAME ($(wc -l < "$REL_LIST") file(s)) to $SERVER$TARGET"

# 1. Pre-create every needed collection, owned by the app user ("tei") - Jinks regenerates as that
#    user and needs write access. local:mkcol recurses to parents, so passing leaves is enough.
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
  while IFS= read -r rel; do
    d="$(dirname "$rel")"
    [ "$d" = "." ] && continue
    if [ "$first" -eq 1 ]; then first=0; else echo -n ', '; fi
    printf '"%s/%s"' "$TARGET" "$d"
  done < <(sort -u "$REL_LIST")
  echo ') return local:mkcol($d)'
} > "$MKCOLS_XQ"

EXISTDB_USER="$ADMIN_USER" EXISTDB_PASS="$ADMIN_PASS" EXISTDB_SERVER="$SERVER" \
  "$HERE/ad-hoc-xquery.sh" "$MKCOLS_XQ" > /dev/null

# 2. Upload, with a Content-Type that reflects what the file really is. XML documents MUST use an
#    XML type: eXist only keeps a resource in its XML store then; any other type stores it binary
#    (fine, and correct, for .js/.json/.css/.png - fatal for a .odd or a Jinks page template,
#    which are XML documents with unhelpful extensions).
while IFS= read -r rel; do
  file="$PROFILE_DIR/$rel"
  case "$file" in
    *.json) ct="application/json" ;;
    *.xql|*.xqm) ct="application/xquery" ;;
    *.xml|*.odd|*.odd.xml) ct="application/xml" ;;
    *.html) ct="application/xml" ;;     # Jinks reads page templates with doc(), as XML
    *.js) ct="application/javascript" ;;
    *.md) ct="text/markdown" ;;
    *.css) ct="text/css" ;;
    *.svg) ct="image/svg+xml" ;;
    *.png) ct="image/png" ;;
    *.jpg|*.jpeg) ct="image/jpeg" ;;
    *.woff2) ct="font/woff2" ;;
    *) ct="application/octet-stream" ;;
  esac
  status=$(curl -sS -u "$ADMIN_USER:$ADMIN_PASS" -X PUT -H "Content-Type: $ct" \
    --data-binary "@$file" -o /dev/null -w '%{http_code}' \
    "$SERVER/exist/rest$TARGET/$rel")
  if [ "$status" != "200" ] && [ "$status" != "201" ]; then
    echo "FAILED ($status): $rel ($ct)" >&2
    exit 1
  fi
  echo "  uploaded: $rel ($ct)"
done < "$REL_LIST"

# 3. Fail loudly if an ODD did not land as XML - see the header comment for what it costs.
VERIFY_XQ="$(mktemp)"
ODD_LIST="$(while IFS= read -r rel; do
  case "$rel" in *.odd|*.odd.xml) echo "$rel" ;; esac
done < "$REL_LIST")"
if [ -z "$ODD_LIST" ]; then
  echo "No .odd files in this upload - nothing to verify."
else
  {
    echo 'xquery version "3.1";'
    echo -n 'string-join(for $f in ('
    first=1
    while IFS= read -r rel; do
      [ -z "$rel" ] && continue
      if [ "$first" -eq 1 ]; then first=0; else echo -n ', '; fi
      printf '"%s/%s"' "$TARGET" "$rel"
    done <<< "$ODD_LIST"
    echo ') return if (doc-available($f)) then () else $f, ", ")'
  } > "$VERIFY_XQ"
  NOT_XML="$(EXISTDB_USER="$ADMIN_USER" EXISTDB_PASS="$ADMIN_PASS" EXISTDB_SERVER="$SERVER" \
    "$HERE/ad-hoc-xquery.sh" "$VERIFY_XQ" | tr -d '\n')"
  if [ -n "$NOT_XML" ]; then
    echo "ERROR: these ODDs are not stored as XML resources: $NOT_XML" >&2
    echo "       Generating an app from them fails with StackOverflowError (see this script's header)." >&2
    exit 1
  fi
  echo "Verified: every uploaded ODD is an XML resource."
fi
