#!/usr/bin/env bash
# Server-side release manager for voicedemo.pickyour.ai on GoDaddy cPanel shared hosting.
# Runs on the host over SSH: ssh pyai-voicedemo 'bash -s' -- <cmd> [args] < remote-release.sh
#
# Layout (isolated from pickyour.ai's ~/pickyour-releases and ~/public_html/pickyour.ai):
#   ~/public_html/voicedemo.pickyour.ai/     live subdomain docroot
#   ~/voicedemo-releases/<sha>/              one immutable copy of dist/ per commit
#   ~/voicedemo-releases/.state/current      sha of the active release
#   ~/voicedemo-releases/.state/previous     sha that was active before it (rollback target)
#   ~/voicedemo-releases/.state/restore      sha live when the last activation began
#   ~/voicedemo-releases/.state/log          append-only activation log (UTC)
#   ~/voicedemo-releases/backups/            tarball of docroot taken before each activation
#   ~/.deploy.lock                           shared GoDaddy host deploy lock (acquired first)
#   ~/voicedemo-releases/.lock               voicedemo app release lock (acquired second)
#
# Commands: prepare | validate-staged | discard | finalize | validate | activate | restore | status | prune [keep]
set -euo pipefail
umask 022

DOCROOT="${PYAI_DOCROOT:-$HOME/public_html/voicedemo.pickyour.ai}"
RELEASES="$HOME/voicedemo-releases"
STATE="$RELEASES/.state"
BACKUPS="$RELEASES/backups"
HOST_LOCK="$HOME/.deploy.lock"
LOCK="$RELEASES/.lock"
PRESERVE=(.well-known cgi-bin)

die() { echo "remote-release: $*" >&2; exit 1; }
log() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*" >>"$STATE/log"; echo "$*"; }
need_sha() { [[ "${1:-}" =~ ^[0-9a-f]{40}$ ]] || die "expected a full 40-char commit sha, got '${1:-}'"; }

# Safety rails: refuse to touch anything outside the voicedemo subdomain docroot.
[[ "$DOCROOT" == "$HOME/public_html/voicedemo.pickyour.ai" ]] || die "unexpected docroot $DOCROOT"
[ -d "$DOCROOT" ] || die "docroot $DOCROOT does not exist (create voicedemo.pickyour.ai subdomain in cPanel first)"

# Serialize release operations across all sites on this GoDaddy host (HOST_LOCK first)
# and within voicedemo (LOCK second); `status` stays lock-free.
acquire_locks() {
  exec 8>"$HOST_LOCK"
  flock -w 300 8 || die "timed out waiting for host deploy lock"
  mkdir -p "$STATE" "$BACKUPS"
  exec 9>"$LOCK"
  flock -w 300 9 || die "timed out waiting for release lock"
}

sync_into_docroot() {
  local src="$1" mode ex=() p
  # No process substitution: CloudLinux CageFS has no /dev/fd.
  for p in "${PRESERVE[@]}"; do ex+=("--exclude=/$p"); done
  mode="$(stat -c %a "$DOCROOT")"
  rsync -rlt --delete-delay --delay-updates "${ex[@]}" "$src/" "$DOCROOT/"
  [ "$(stat -c %a "$DOCROOT")" = "$mode" ] || chmod "$mode" "$DOCROOT"
}

backup_docroot() {
  local stamp; stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  tar -C "$DOCROOT" --exclude=./.well-known --exclude=./cgi-bin -czf "$BACKUPS/docroot-$stamp.tgz" .
  ls -1t "$BACKUPS"/docroot-*.tgz 2>/dev/null | tail -n +6 | xargs -r rm -f --
}

validate() {
  local sha="$1" dir="${2:-$RELEASES/$1}"
  [ -d "$dir" ] || die "release $sha not found on host"
  local req
  for req in index.html .htaccess version.json app.js theme-init.js dictionary.json contracts/v1/baseline/core-ruleset.json; do
    [ -s "$dir/$req" ] || die "release $sha missing $req"
  done
  local bad
  for bad in server.mjs eval.mjs dictionary.local.json sessions; do
    [ ! -e "$dir/$bad" ] || die "release $sha contains forbidden path $bad"
  done
  python3 - "$dir/version.json" "$sha" <<'PY' || die "release $sha version.json does not match"
import json, sys
v = json.load(open(sys.argv[1]))
assert v["app"] == "pick-your-ai-voice-builder", f"unexpected app {v.get('app')}"
assert v["commit"] == sys.argv[2], f"commit {v['commit']} != {sys.argv[2]}"
for k in ("builtAt", "contractVersion", "contractSourceSha"):
    assert v.get(k), f"missing {k}"
PY
  echo "release $sha valid"
}

cmd="${1:-}"; shift || true
case "$cmd" in
  prepare)
    need_sha "${1:-}"
    acquire_locks
    staging="$RELEASES/.incoming-$1"
    rm -rf "$staging"
    seed="$(cat "$STATE/current" 2>/dev/null || true)"
    if [ -n "$seed" ] && [ -d "$RELEASES/$seed" ]; then cp -a "$RELEASES/$seed" "$staging"; else mkdir -p "$staging"; fi
    echo "$staging"
    ;;
  validate-staged)
    need_sha "${1:-}"
    acquire_locks
    validate "$1" "$RELEASES/.incoming-$1"
    ;;
  discard)
    need_sha "${1:-}"
    acquire_locks
    rm -rf "${RELEASES:?}/.incoming-$1"
    echo "discarded staging for $1"
    ;;
  finalize)
    need_sha "${1:-}"
    acquire_locks
    staging="$RELEASES/.incoming-$1"
    [ -d "$staging" ] || die "nothing staged for $1"
    rm -rf "${RELEASES:?}/$1"
    mv "$staging" "$RELEASES/$1"
    touch "$RELEASES/$1"
    echo "finalized $1"
    ;;
  validate)
    need_sha "${1:-}"
    acquire_locks
    validate "$1"
    ;;
  activate)
    need_sha "${1:-}"; sha="$1"
    acquire_locks
    validate "$sha" >/dev/null
    cur="$(cat "$STATE/current" 2>/dev/null || true)"
    existed=()
    for p in "${PRESERVE[@]}"; do [ -e "$DOCROOT/$p" ] && existed+=("$p"); done
    echo "$cur" >"$STATE/restore"
    backup_docroot
    if [ "$cur" != "$sha" ]; then echo "$cur" >"$STATE/previous"; fi
    echo "$sha" >"$STATE/current"
    sync_into_docroot "$RELEASES/$sha"
    for p in "${existed[@]}"; do [ -e "$DOCROOT/$p" ] || die "preserved path $p missing after activation"; done
    log "activated $sha (was: ${cur:-none})"
    ;;
  restore)
    acquire_locks
    target="$(cat "$STATE/restore" 2>/dev/null || true)"
    failed="$(cat "$STATE/current" 2>/dev/null || true)"
    if [ -n "$target" ] && [ -d "$RELEASES/$target" ]; then
      validate "$target" >/dev/null
      sync_into_docroot "$RELEASES/$target"
      echo "$target" >"$STATE/current"
      log "restored $target (replacing ${failed:-none})"
    else
      empty="$RELEASES/.empty"
      rm -rf "$empty"; mkdir -m 755 "$empty"
      sync_into_docroot "$empty"
      rmdir "$empty"
      : >"$STATE/current"
      log "restored empty docroot (nothing was live before; replaced ${failed:-none})"
    fi
    ;;
  status)
    echo "current=$(cat "$STATE/current" 2>/dev/null || true)"
    echo "previous=$(cat "$STATE/previous" 2>/dev/null || true)"
    echo "releases:"
    if [ -d "$RELEASES" ]; then
      ls -1t "$RELEASES" | grep -E '^[0-9a-f]{40}$' || true
    fi
    echo "docroot:"; ls -A "$DOCROOT"
    ;;
  prune)
    acquire_locks
    keep="${1:-5}"
    cur="$(cat "$STATE/current" 2>/dev/null || true)"
    prev="$(cat "$STATE/previous" 2>/dev/null || true)"
    rm -rf "$RELEASES"/.incoming-*
    n=0
    for r in $(ls -1t "$RELEASES" | grep -E '^[0-9a-f]{40}$'); do
      n=$((n + 1))
      if [ "$n" -le "$keep" ] || [ "$r" = "$cur" ] || [ "$r" = "$prev" ]; then continue; fi
      rm -rf "${RELEASES:?}/$r"
      log "pruned $r"
    done
    ;;
  *)
    die "unknown command '$cmd' (prepare|validate-staged|discard|finalize|validate|activate|restore|status|prune)"
    ;;
esac
