#!/usr/bin/env bash
# Verifies voicedemo.pickyour.ai after a GoDaddy static release activation.
# Supports Cloudflare Access-protected deployments:
#   - Preferred: set CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET (Service Auth policy) to
#     verify every check through Cloudflare Edge + Access + Worker.
#   - Fallback (no service token yet): verifies that Cloudflare Access redirects unauthenticated
#     requests to *.cloudflareaccess.com AND verifies the deployed release directly against the
#     GoDaddy origin via --resolve voicedemo.pickyour.ai:443:$ORIGIN_IP.
#
# Usage: verify-live.sh <expected-sha> [base-url]
set -uo pipefail

SHA="${1:?expected sha}"
BASE="${2:-${PRODUCTION_URL:-https://voicedemo.pickyour.ai}}"
BASE="${BASE%/}"
HOST="${BASE#https://}"
ORIGIN_IP="${GODADDY_HOST:-}"
ATTEMPTS="${VERIFY_ATTEMPTS:-12}"
SLEEP="${VERIFY_SLEEP:-5}"
UA="pickyour-voicedemo-verify/1.0 (+https://github.com/Pick-Your-AI/pick-your-ai-voice-builder)"
fail=0

access_headers=()
if [ -n "${CF_ACCESS_CLIENT_ID:-}" ] && [ -n "${CF_ACCESS_CLIENT_SECRET:-}" ]; then
  access_headers=(-H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET")
fi

extra_resolve=()
c() {
  curl -sS --proto '=https' --tlsv1.2 -A "$UA" \
    -H 'Cache-Control: no-cache' -H 'Pragma: no-cache' \
    "${access_headers[@]}" "${extra_resolve[@]}" "$@"
}
ok() { echo "  ok   $*"; }
bad() { echo "  FAIL $*"; fail=1; }

echo "Verifying $BASE serves commit $SHA"

# Detect Cloudflare Access interactive login redirect when no service token is provided.
probe="$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' --proto '=https' --tlsv1.2 -A "$UA" --max-time 15 "${access_headers[@]}" "$BASE/version.json?probe=$SHA")"
probe_code="${probe%% *}"
probe_loc="${probe#* }"
access_gated_edge=0
if [ "$probe_code" = "302" ] && [[ "$probe_loc" == *".cloudflareaccess.com/"* ]]; then
  if [ "${#access_headers[@]}" -gt 0 ]; then
    bad "Cloudflare Access redirected despite service token headers (check Service Auth policy)"
  elif [ -n "$ORIGIN_IP" ]; then
    ok "Cloudflare Access gate active at edge (302 → cloudflareaccess.com); verifying origin directly via $ORIGIN_IP"
    extra_resolve=(--resolve "$HOST:443:$ORIGIN_IP")
    access_gated_edge=1
  else
    bad "Cloudflare Access redirected to login and neither service token nor GODADDY_HOST was set"
  fi
fi

# 1. version.json reports the exact commit SHA.
live=""
for i in $(seq 1 "$ATTEMPTS"); do
  live="$(c --max-time 15 "$BASE/version.json?v=$SHA-$(date +%s)-$i" | python3 -c 'import json,sys; print(json.load(sys.stdin)["commit"])' 2>/dev/null || true)"
  [ "$live" = "$SHA" ] && break
  echo "  ..   attempt $i: live commit '${live:-<none>}', waiting ${SLEEP}s"
  sleep "$SLEEP"
done
[ "$live" = "$SHA" ] && ok "version.json commit = $SHA" || bad "version.json commit '${live:-<none>}' != $SHA"

# 2. Home page over HTTPS: 200, HTML, no-cache, security headers, external theme-init.js + app.js.
hdr="$(c -o /tmp/pyai-vd-index.html -D - --max-time 15 "$BASE/?v=$SHA")"
code="$(printf '%s' "$hdr" | head -1 | awk '{print $2}')"
[ "$code" = "200" ] && ok "GET / → 200" || bad "GET / → $code"
grep -qi '^content-type: text/html' <<<"$hdr" && ok "/ is text/html" || bad "/ content-type"
grep -qi '^cache-control:.*no-cache' <<<"$hdr" && ok "/ Cache-Control no-cache" || bad "/ missing Cache-Control no-cache"
for h in content-security-policy x-content-type-options referrer-policy permissions-policy strict-transport-security; do
  grep -qi "^$h:" <<<"$hdr" && ok "header $h" || bad "missing header $h"
done
grep -qi '^permissions-policy:.*microphone=(self)' <<<"$hdr" && ok "Permissions-Policy allows microphone=(self)" || bad "Permissions-Policy missing microphone=(self)"
grep -q 'src="theme-init.js"' /tmp/pyai-vd-index.html && ok "index.html loads external theme-init.js" || bad "index.html missing theme-init.js"
grep -q 'src="app.js"' /tmp/pyai-vd-index.html && ok "index.html loads app.js" || bad "index.html missing app.js"

# 3. Core ES modules and contract baseline JSON load with strict MIME types.
for asset in /theme-init.js /app.js /canonical.js /dictionary.json /contracts/v1/baseline/core-ruleset.json; do
  ah="$(c -o /dev/null -D - --max-time 15 "$BASE$asset")"
  acode="$(printf '%s' "$ah" | head -1 | awk '{print $2}')"
  [ "$acode" = "200" ] && ok "GET $asset → 200" || bad "GET $asset → $acode"
done

# 4. Private/server-only paths are never exposed (403/404).
for private in /server.mjs /eval.mjs /.htaccess /dictionary.local.json /sessions/test.jsonl; do
  pcode="$(c -o /dev/null -w '%{http_code}' --max-time 15 "$BASE$private")"
  if [ "$pcode" = "403" ] || [ "$pcode" = "404" ]; then
    ok "private path $private blocked ($pcode)"
  else
    bad "private path $private returned $pcode (expected 403/404)"
  fi
done

# 5. If verifying through Cloudflare edge (not direct-to-origin fallback), check Worker /api/config.
if [ "$access_gated_edge" -eq 0 ]; then
  api_code="$(c -o /tmp/pyai-vd-config.json -w '%{http_code}' --max-time 15 "$BASE/api/config")"
  if [ "$api_code" = "200" ] && grep -q '"mode":"hosted"' /tmp/pyai-vd-config.json; then
    ok "Worker GET /api/config → 200 hosted"
  else
    echo "  note Worker GET /api/config returned $api_code (expected 200 once Worker route is deployed)"
  fi
fi

# 6. HTTP → HTTPS redirect.
loc="$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' -A "$UA" --max-time 15 "${extra_resolve[@]}" "http://$HOST/")"
[[ "$loc" == 30[18]\ https://$HOST/* ]] && ok "http → https ($loc)" || bad "http redirect: $loc"

if [ "$fail" -ne 0 ]; then echo "Live verification FAILED"; exit 1; fi
echo "Live verification passed for $SHA"
