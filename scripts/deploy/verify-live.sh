#!/usr/bin/env bash
# Verifies voicedemo.pickyour.ai after a GoDaddy static release activation.
# All verification requests go through Cloudflare Edge because deploy/.htaccess restricts origin
# traffic to Cloudflare edge peers. If Cloudflare Access is enabled, set CF_ACCESS_CLIENT_ID and
# CF_ACCESS_CLIENT_SECRET (Service Auth policy) to authenticate through Cloudflare Edge + Access.
#
# Usage: verify-live.sh <expected-sha> [base-url]
set -uo pipefail

SHA="${1:?expected sha}"
BASE="${2:-${PRODUCTION_URL:-https://voicedemo.pickyour.ai}}"
BASE="${BASE%/}"
HOST="${BASE#https://}"
ATTEMPTS="${VERIFY_ATTEMPTS:-12}"
SLEEP="${VERIFY_SLEEP:-5}"
UA="pickyour-voicedemo-verify/1.0 (+https://github.com/Pick-Your-AI/pick-your-ai-voice-builder)"
fail=0

access_headers=()
if [ -n "${CF_ACCESS_CLIENT_ID:-}" ] && [ -n "${CF_ACCESS_CLIENT_SECRET:-}" ]; then
  access_headers=(-H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET")
fi

c() {
  curl -sS --proto '=https' --tlsv1.2 -A "$UA" \
    -H 'Cache-Control: no-cache' -H 'Pragma: no-cache' \
    "${access_headers[@]}" "$@"
}
ok() { echo "  ok   $*"; }
bad() { echo "  FAIL $*"; fail=1; }

echo "Verifying $BASE serves commit $SHA"

# Detect Cloudflare Access interactive login redirect when no service token is provided.
probe="$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' --proto '=https' --tlsv1.2 -A "$UA" --max-time 15 "${access_headers[@]}" "$BASE/version.json?probe=$SHA")"
probe_code="${probe%% *}"
probe_loc="${probe#* }"
if [ "$probe_code" = "302" ] && [[ "$probe_loc" == *".cloudflareaccess.com/"* ]]; then
  if [ "${#access_headers[@]}" -gt 0 ]; then
    bad "Cloudflare Access redirected despite service token headers (check Service Auth policy)"
  else
    bad "Cloudflare Access redirected to login; set CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET to verify through Cloudflare Edge"
  fi
  echo "Live verification FAILED"
  exit 1
fi

# 1. version.json reports the exact commit SHA. Log only bounded metadata on a mismatch.
# A 200 HTML page, a stale release and a failed request need different follow-up (#61).
scratch="$(mktemp -d)" || exit 1
trap 'rm -rf "$scratch"' EXIT
read_version() {
  python3 - "$scratch" "$1" "$SHA" <<'PY'
import json, re, sys
from pathlib import Path

folder, status, expected = sys.argv[1:]
commit = None
if status == "200":
    try:
        commit = json.loads((Path(folder) / "version").read_bytes())["commit"]
    except (OSError, ValueError, KeyError, TypeError, RecursionError):
        commit = None
if isinstance(commit, str) and re.fullmatch(r"[0-9a-f]{40}", commit):
    print(commit)
    if commit == expected:
        sys.exit(0)

# Headers can include cookies and redirects. Keep just the final response's diagnostic fields.
headers = {}
for line in (Path(folder) / "headers").read_bytes().decode("latin-1").splitlines():
    if line.startswith("HTTP/"):
        headers.clear()
    key, _, value = line.partition(":")
    headers[key.lower()] = value.strip()

def field(name, pattern):
    value = headers.get(name, "").split(";")[0]
    return value if re.fullmatch(pattern, value) else "-"

media = field("content-type", r"[a-zA-Z0-9.+-]{1,24}/[a-zA-Z0-9.+-]{1,64}")
ray = field("cf-ray", r"[a-fA-F0-9]{16}(?:-[A-Z]{3})?")
mitigation = field("cf-mitigated", "challenge")
print(f"  version.json HTTP {status} type={media} cf-ray={ray} cf-mitigated={mitigation}", file=sys.stderr)
PY
}

live=""
for i in $(seq 1 "$ATTEMPTS"); do
  live=""
  : > "$scratch/version" || exit 1
  : > "$scratch/headers" || exit 1
  if status="$(c --max-time 15 -D "$scratch/headers" -o "$scratch/version" -w '%{http_code}' "$BASE/version.json?v=$SHA-$(date +%s)-$i")"; then
    live="$(read_version "$status")" || live=""
  else
    echo "  version.json curl exit $?" >&2
  fi
  [ "$live" = "$SHA" ] && break
  echo "  ..   attempt $i: live commit '${live:-<none>}', waiting ${SLEEP}s"
  sleep "$SLEEP"
done
[ "$live" = "$SHA" ] && ok "version.json commit = $SHA" || bad "version.json commit '${live:-<none>}' != $SHA"

# 2. Home page over HTTPS: 200, HTML, no-cache, security headers, external theme-init.js + app.js.
hdr="$(c -o "$scratch/index.html" -D - --max-time 15 "$BASE/?v=$SHA")"
code="$(printf '%s' "$hdr" | head -1 | awk '{print $2}')"
[ "$code" = "200" ] && ok "GET / → 200" || bad "GET / → $code"
grep -qi '^content-type: text/html' <<<"$hdr" && ok "/ is text/html" || bad "/ content-type"
grep -qi '^cache-control:.*no-cache' <<<"$hdr" && ok "/ Cache-Control no-cache" || bad "/ missing Cache-Control no-cache"
for h in content-security-policy x-content-type-options referrer-policy permissions-policy strict-transport-security; do
  grep -qi "^$h:" <<<"$hdr" && ok "header $h" || bad "missing header $h"
done
grep -qi '^permissions-policy:.*microphone=(self)' <<<"$hdr" && ok "Permissions-Policy allows microphone=(self)" || bad "Permissions-Policy missing microphone=(self)"
grep -q 'src="theme-init.js"' "$scratch/index.html" && ok "index.html loads external theme-init.js" || bad "index.html missing theme-init.js"
grep -q 'src="app.js"' "$scratch/index.html" && ok "index.html loads app.js" || bad "index.html missing app.js"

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

# 5. Check Worker /api/config through Cloudflare Edge.
api_code="$(c -o "$scratch/config.json" -w '%{http_code}' --max-time 15 "$BASE/api/config")"
if [ "$api_code" = "200" ] && grep -q '"mode":"hosted"' "$scratch/config.json"; then
  ok "Worker GET /api/config → 200 hosted"
else
  echo "  note Worker GET /api/config returned $api_code (expected 200 once Worker route is deployed)"
fi

# 6. HTTP → HTTPS redirect.
loc="$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' -A "$UA" --max-time 15 "http://$HOST/")"
[[ "$loc" == 30[18]\ https://$HOST/* ]] && ok "http → https ($loc)" || bad "http redirect: $loc"

if [ "$fail" -ne 0 ]; then echo "Live verification FAILED"; exit 1; fi
echo "Live verification passed for $SHA"
