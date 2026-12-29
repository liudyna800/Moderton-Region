#!/usr/bin/env bash
set -euo pipefail
script=$(cd "$(dirname "$0")/.." && pwd)/scripts/publish-main.sh
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export GIT_AUTHOR_NAME=Fixture GIT_AUTHOR_EMAIL=fixture@example.invalid
export GIT_COMMITTER_NAME=Fixture GIT_COMMITTER_EMAIL=fixture@example.invalid
git init -q --bare --initial-branch=main "$tmp/remote.git"
git clone -q "$tmp/remote.git" "$tmp/a"
cd "$tmp/a"
echo original > shared.txt
git add shared.txt && git commit -qm initial && git push -q origin main
base=$(git rev-parse HEAD)
git clone -q "$tmp/remote.git" "$tmp/b"
echo A > a.txt; git add a.txt; git commit -qm A
a=$(git rev-parse HEAD)
cd "$tmp/b"
echo B > b.txt; git add b.txt; git commit -qm B
b=$(git rev-parse HEAD)
bash "$script" --check "$base" "$b"
[[ $(git -C "$tmp/remote.git" rev-parse main) == "$base" ]]
cd "$tmp/a"
bash "$script" "$base" "$a"
cd "$tmp/b"
if bash "$script" "$base" "$b"; then echo 'ERROR: stale publication succeeded'; exit 1; fi
[[ $(git -C "$tmp/remote.git" rev-parse main) == "$a" ]]
git fetch -q origin main
git rebase -q origin/main
rebased=$(git rev-parse HEAD)
bash "$script" "$a" "$rebased"
[[ $(git -C "$tmp/remote.git" rev-parse main) == "$rebased" ]]
git -C "$tmp/remote.git" cat-file -e main:a.txt
git -C "$tmp/remote.git" cat-file -e main:b.txt
echo dirty > untracked.txt
if bash "$script" --check "$rebased" "$rebased"; then echo 'ERROR: dirty tree accepted'; exit 1; fi
rm untracked.txt
if bash "$script" --check "$rebased" "$a"; then echo 'ERROR: stale tested SHA accepted'; exit 1; fi
# Two different edits to the same file: the old commit must survive locally,
# and remote main must never be replaced by the stale branch.
git clone -q "$tmp/remote.git" "$tmp/c"
git clone -q "$tmp/remote.git" "$tmp/d"
cd "$tmp/c"; echo C > shared.txt; git commit -qam C; c=$(git rev-parse HEAD)
cd "$tmp/d"; echo D > shared.txt; git commit -qam D; d=$(git rev-parse HEAD)
cd "$tmp/c"; bash "$script" "$rebased" "$c"
cd "$tmp/d"
if bash "$script" "$rebased" "$d"; then echo 'ERROR: conflict was overwritten'; exit 1; fi
[[ $(git rev-parse HEAD) == "$d" ]]
[[ $(git -C "$tmp/remote.git" rev-parse main) == "$c" ]]
# Race after preflight: another writer pushes from inside a local hook
# after the first writer fetched main. The remote compare-and-swap must
# still reject the now-stale push.
git clone -q "$tmp/remote.git" "$tmp/e"
git clone -q "$tmp/remote.git" "$tmp/f"
cd "$tmp/f"; echo F > f.txt; git add f.txt; git commit -qm F
f=$(git rev-parse HEAD)
cd "$tmp/e"; echo E > e.txt; git add e.txt; git commit -qm E
e=$(git rev-parse HEAD)
cat > .git/hooks/pre-push <<HOOK
#!/usr/bin/env bash
set -e
git -C "$tmp/f" push -q origin HEAD:refs/heads/main
HOOK
chmod +x .git/hooks/pre-push
if bash "$script" "$c" "$e"; then echo 'ERROR: race overwrote new main'; exit 1; fi
[[ $(git -C "$tmp/remote.git" rev-parse main) == "$f" ]]
[[ $(git rev-parse HEAD) == "$e" ]]
printf '%s\n' 'PASS: check-only, stale main, rebase, clean tree, tested SHA, conflicting edits, post-fetch race'
