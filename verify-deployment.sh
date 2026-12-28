#!/bin/bash
# verify-deployment.sh — prove a deployed site's password gate actually works.
#
#   ./verify-deployment.sh https://your-site.vercel.app
#
# The gate is the one part of this pipeline that cannot be tested locally: it
# is Vercel Edge Middleware, so it only exists once deployed. This script
# exercises it end to end against the live site.
#
# Your password is read with `read -s`: never echoed, never passed as an
# argument, so it stays out of your shell history and out of the process list.
# Run this yourself; nobody else needs the password to check the site is safe.

set -uo pipefail

URL="${1:-}"
[ -z "$URL" ] && { echo "usage: $0 https://your-site.vercel.app" >&2; exit 2; }
URL="${URL%/}"

JAR=$(mktemp); trap 'rm -f "$JAR" "$JAR".hdr' EXIT
pass=0; fail=0
ok()   { printf '  \033[32m✓\033[0m %s\n' "$1"; pass=$((pass+1)); }
no()   { printf '  \033[31m✗\033[0m %s\n' "$1"; fail=$((fail+1)); }
code() { curl -s -o /dev/null -w '%{http_code}' -m 25 "$@"; }

# A page only the logged-in site serves. Change if your site has no courses.
PROTECTED="$URL/"

echo
echo "Checking $URL"
echo
echo "── Without a session ──"

c=$(code "$PROTECTED")
case "$c" in
  302) ok "the site redirects to sign-in ($c)" ;;
  503) no "the site is returning 503: SITE_PASSWORD is not set on the host" ;;
  200) no "the site served content with no session ($c) — THE GATE IS OPEN" ;;
  *)   no "unexpected status $c" ;;
esac

body=$(curl -s -m 25 "$PROTECTED")
if grep -qiE 'lesson|assessment|unit' <<<"$body"; then
  no "page content is visible without signing in"
else
  ok "no page content in the unauthenticated response"
fi

[ "$(code "$URL/login")" = "200" ] && ok "the sign-in page loads" || no "the sign-in page did not load"

for probe in "https://evil.example.com" "//evil.example.com"; do
  act=$(curl -s -m 25 "$URL/login?next=$(printf %s "$probe" | sed 's|/|%2F|g; s|:|%3A|g')" | grep -o 'action="[^"]*"' | head -1)
  [[ "$act" == *"next=%2F\""* ]] && ok "external redirect target rejected ($probe)" \
                                 || no "external redirect target survived: $act"
done

echo
echo "── Signing in ──"
printf "  Password for this site: "
read -rs PW
echo

curl -s -o /dev/null -D "$JAR".hdr -c "$JAR" -m 25 -X POST "$URL/login?next=%2F" \
     --data-urlencode "password=$PW" >/dev/null
status=$(awk 'toupper($1) ~ /^HTTP\// && $2 ~ /^[0-9]+$/ {s=$2} END{print s}' "$JAR".hdr)

if [ "$status" = "302" ]; then
  ok "correct password accepted ($status)"
  # Advice, not a failure: the gate works, but guessing is only slowed, never
  # stopped, so length is what makes it hopeless.
  [ "${#PW}" -ge 12 ] || printf '  ! %s\n' \
    "this password is short enough to guess in time; three or four random words are safer"
else
  no "sign-in failed with status $status (401: wrong password; 429: too many wrong tries, wait 15 minutes)"
  PW=""; echo; echo "  $pass passed, $fail failed"; exit 1
fi

# Cookie hygiene, read from the response headers.
sc=$(grep -i '^set-cookie:' "$JAR".hdr | head -1)
for attr in HttpOnly Secure SameSite=Lax; do
  grep -qi "$attr" <<<"$sc" && ok "session cookie is $attr" || no "session cookie is missing $attr"
done

val=$(sed -E 's/.*course_site_session=([^;]*).*/\1/I' <<<"$sc")
if [ -n "$PW" ] && grep -qF -- "$PW" <<<"$val"; then
  no "THE COOKIE CONTAINS YOUR PASSWORD"
else
  ok "the cookie does not contain the password"
fi
[[ "$val" =~ ^[0-9a-f]{64}$ ]] && ok "the cookie is a 64-character HMAC" \
                               || no "the cookie is not the expected HMAC shape"
PW=""

echo
echo "── With a session ──"
[ "$(code -b "$JAR" "$PROTECTED")" = "200" ] && ok "the site is reachable once signed in" \
                                             || no "still blocked after signing in"

# Wrong passwords must never be accepted.
for bad in wrong admin ""; do
  s=$(curl -s -o /dev/null -D - -m 25 -X POST "$URL/login?next=%2F" --data-urlencode "password=$bad" \
      | awk 'toupper($1) ~ /^HTTP\// && $2 ~ /^[0-9]+$/ {s=$2} END{print s}')
  [ "$s" = "401" ] && ok "wrong password rejected (\"$bad\")" || no "wrong password \"$bad\" returned $s"
done

echo
echo "── What students actually see ──"
# The gate proves nobody unauthorized gets in. This proves that what the
# authorized reader gets is the student version, not the teacher's page. It has
# to run behind the session, which is why nobody without the password can
# confirm it for you.
#
# Every page, not a sample: the one page nobody thought to check is exactly
# where a teacher-only line survives. The site's own search index lists them.
PAGES=$(curl -s -m 25 -b "$JAR" "$URL/static/contentIndex.json" \
        | tr ',' '\n' | sed -n 's/.*"slug":"\([^"]*\)".*/\1/p' | sort -u)
[ -z "$PAGES" ] && PAGES=$(curl -s -m 25 -b "$JAR" "$URL/sitemap.xml" \
        | sed -n 's/.*<loc>\(.*\)<\/loc>.*/\1/p' | sed "s|^$URL/||" | sort -u)

if [ -z "$PAGES" ]; then
  no "could not list the site's pages, so their content was not checked"
else
  n=0; leaked=""
  for slug in $PAGES; do
    n=$((n + 1))
    body=$(curl -s -m 25 -b "$JAR" "$URL/$slug")
    # Case-insensitive: phrases that have no innocent reading on a course page.
    for phrase in "Teacher notes" "Teacher brings" "publish: public" "this vault" "withheld"; do
      printf '%s' "$body" | grep -qiF -- "$phrase" && leaked="$leaked
      $slug: \"$phrase\""
    done
    # Case-sensitive: as acronyms these are wiki bookkeeping, but "proposed" and
    # "the human figure" are ordinary English. A check that cries wolf on real
    # course prose is worse than no check, because people stop reading it.
    for phrase in TBC PROPOSED; do
      printf '%s' "$body" | grep -qF -- "$phrase" && leaked="$leaked
      $slug: \"$phrase\""
    done
  done
  [ -z "$leaked" ] && ok "no teacher-only text on any of the $n published pages" \
                   || no "teacher-only text is visible:$leaked"
fi

echo
echo "── Signing out ──"
curl -s -o /dev/null -D "$JAR".hdr -m 25 -b "$JAR" "$URL/logout" >/dev/null
grep -i '^set-cookie:' "$JAR".hdr | grep -qi 'Max-Age=0' && ok "sign-out clears the session cookie" \
                                                         || no "sign-out did not clear the cookie"

echo
if [ "$fail" -eq 0 ]; then
  echo "  All $pass checks passed. The gate is doing its job."
else
  echo "  $pass passed, $fail FAILED. Do not give this address to students yet."
fi
echo
exit $([ "$fail" -eq 0 ] && echo 0 || echo 1)
