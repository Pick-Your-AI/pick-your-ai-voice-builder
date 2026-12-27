#!/usr/bin/env bash
# Asks GitHub whether a commit is still the newest on main. Static deploys run this before
# uploading and again before finalizing/activating; Worker deploys run it right before deploying.
# Jobs start when a runner is free, not in commit order, so an older commit's job can come last
# and put the older build back.
#
# Usage: newest-commit.sh <sha>   (env: GH_TOKEN, GITHUB_REPOSITORY)
# Writes newest=true or newest=false to $GITHUB_OUTPUT. Fails if main can't be read in three tries.
set -euo pipefail

sha="${1:?commit sha}"
for try in 1 2 3; do
  newest="$(gh api "repos/${GITHUB_REPOSITORY:?}/git/ref/heads/main" --jq .object.sha)" || newest=''
  [[ "$newest" =~ ^[0-9a-f]{40}$ ]] && break
  echo "newest-commit: could not read main (try $try of 3)" >&2
  [ "$try" = 3 ] && exit 1
  sleep "${NEWEST_SLEEP:-10}"
done

if [ "$sha" = "$newest" ]; then
  echo "newest=true" >>"$GITHUB_OUTPUT"
  echo "$sha is the newest commit on main"
else
  echo "newest=false" >>"$GITHUB_OUTPUT"
  echo "::notice title=Deploy skipped::This job skipped because main moved to $newest. Check the newer run for $newest for its deployment status; if the newer run fails CI, production stays on the previously deployed version."
  echo "**Deploy skipped:** This job skipped because \`main\` moved to \`$newest\`. Check the newer run for \`$newest\` for its deployment status; if the newer run fails CI, production stays on the previously deployed version." >>"$GITHUB_STEP_SUMMARY"
fi
