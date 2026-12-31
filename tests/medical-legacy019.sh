#!/usr/bin/env bash
# Heavy cross-version civilian QA: generate two short-lived real 0.1.18
# saves from source, then load and resolve them using this working tree.
# Optional --check-baseline also verifies both old failures BEFORE the fix.
# No network: needs local commit, installed Rust/Node and cached Cargo.lock dependencies.
set -euo pipefail
base=e0e4e920bdd9c38ae2d2ff76392d917ad7e99815
root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
case "${1:-}" in '') negative=false ;; --check-baseline) negative=true ;; *) echo 'Usage: bash tests/medical-legacy019.sh [--check-baseline]' >&2; exit 2;; esac
git -C "$root" cat-file -e "$base^{commit}" || { echo "Needs local 0.1.18 history: $base. Deepen a shallow clone first." >&2; exit 2; }
tmp=$(mktemp -d "${TMPDIR:-/tmp}/moderton-legacy019.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
mkdir -p "$tmp/old/engine/tests/support" "$tmp/new/engine/tests" "$tmp/worlds"
git -C "$root" archive "$base" Cargo.toml Cargo.lock engine/Cargo.toml engine/src | tar x -C "$tmp/old"
cp "$root"/Cargo.{toml,lock} "$tmp/new/"
cp "$root/engine/Cargo.toml" "$tmp/new/engine/"
cp -R "$root/engine/src" "$tmp/new/engine/"
cp "$root/engine/tests/support/medical_kerb_world014.rs" "$tmp/old/engine/tests/support/"
cp "$root/tests/medical-legacy019/write.rs" "$tmp/old/engine/tests/legacy_writer.rs"
for version in old new; do cp "$root/tests/medical-legacy019/resume.rs" "$tmp/$version/engine/tests/legacy_resume.rs"; done
export MODERTON_VERTICAL="$tmp/worlds"
cargo test --offline --locked --manifest-path "$tmp/old/Cargo.toml" --test legacy_writer
# Identical immutable inputs to both readers, not self-comparisons.
node --input-type=module - "$tmp/worlds" <<'NODE'
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
for (const [kind,digest] of [[16,'5852e20f510966f2c3f888cc132f2076392ed57d6086facb4249e313d702dc0a'],[18,'b1415bc4e9c8ac826cd5a26fa770c5b2537476fff1cee6ac6deb245c0fea4ece']]){
  const raw=readFileSync(join(process.argv[2],'v'+kind+'.moderton'));
  assert.equal(createHash('sha256').update(raw).digest('hex'),digest,'legacy fixture '+kind+' drifted');
}
NODE
if "$negative"; then
  if cargo test --offline --locked --manifest-path "$tmp/old/Cargo.toml" --test legacy_resume -- --nocapture >"$tmp/control.log" 2>&1; then
    echo 'Old engine unexpectedly passed the complete regression' >&2; exit 1
  fi
  grep -q 'saved16 ... FAILED' "$tmp/control.log" && grep -q 'saved18 ... FAILED' "$tmp/control.log" || { cat "$tmp/control.log" >&2; exit 1; }
  test "$(grep -c 'original four patients must have received actual clinical care' "$tmp/control.log")" = 2 || { cat "$tmp/control.log" >&2; exit 1; }
  echo 'Verified both expected 0.1.18 failures (only one patient received care).'
fi
cargo test --offline --locked --manifest-path "$tmp/new/Cargo.toml" --test legacy_resume -- --nocapture
