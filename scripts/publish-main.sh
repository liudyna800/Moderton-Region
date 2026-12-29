#!/usr/bin/env bash
# Publish only the exact tested commit, without rewriting main.
set -euo pipefail
usage() {
  printf '%s\n' 'Usage: bash scripts/publish-main.sh [--check] BASE_SHA TESTED_SHA' >&2
  exit 2
}
die() { printf 'Publication refused: %s\n' "$*" >&2; exit 1; }
check_only=0
if [[ ${1:-} == --check ]]; then check_only=1; shift; fi
[[ $# == 2 ]] || usage
base=$1
tested=$2
[[ $base =~ ^[0-9a-f]{40}$ && $tested =~ ^[0-9a-f]{40}$ ]] || usage
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || die 'not a checkout'
[[ -z $(git status --porcelain=v1 --untracked-files=all) ]] || die 'working tree is not clean'
[[ $(git rev-parse HEAD) == "$tested" ]] || die 'HEAD differs from the tested commit'
git cat-file -e "$base^{commit}" 2>/dev/null || die 'unknown base commit'
git merge-base --is-ancestor "$base" "$tested" || die 'tested commit is not descended from base'
git fetch --no-tags origin refs/heads/main
actual=$(git rev-parse FETCH_HEAD)
[[ "$actual" == "$base" ]] || die "main moved: expected $base, current $actual; rebase source changes and retest"
if [[ $check_only == 1 ]]; then
  printf 'Ready: main %s -> %s\n' "$base" "$tested"
  exit 0
fi
# A normal (never forced) push is atomic on the server: if another agent
# advances main to a conflicting commit after fetch, Git rejects our push.
git push origin "$tested:refs/heads/main" || die 'push rejected; fetch latest main and retest; never force push'
printf 'Published %s\n' "$tested"
