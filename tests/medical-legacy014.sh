#!/usr/bin/env bash
# Heavy cross-version civilian QA: generate two short-lived real 0.1.13
# saves from source, then load and resolve them using this working tree.
# Optional --check-baseline also verifies both old failures BEFORE the fix.
# No network: needs local commit, installed Rust/Node and cached Cargo.lock dependencies.
set -euo pipefail
base=4b65391f165ee1721fb1c7d9b02ef7571b332be2
root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
case "${1:-}" in '') negative=false ;; --check-baseline) negative=true ;; *) echo 'Usage: bash tests/medical-legacy014.sh [--check-baseline]' >&2; exit 2;; esac
git -C "$root" cat-file -e "$base^{commit}" || { echo "Needs local 0.1.13 history: $base. Deepen a shallow clone first." >&2; exit 2; }
tmp=$(mktemp -d "${TMPDIR:-/tmp}/moderton-legacy014.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
mkdir -p "$tmp/old/engine/tests/support" "$tmp/new/engine/tests" "$tmp/worlds"
git -C "$root" archive "$base" Cargo.toml Cargo.lock engine/Cargo.toml engine/src | tar x -C "$tmp/old"
cp "$root"/Cargo.{toml,lock} "$tmp/new/"
cp "$root/engine/Cargo.toml" "$tmp/new/engine/"
cp -R "$root/engine/src" "$tmp/new/engine/"
cp "$root/engine/tests/support/medical_kerb_world014.rs" "$tmp/old/engine/tests/support/"
cp "$root/tests/medical-legacy014/write.rs" "$tmp/old/engine/tests/legacy_writer.rs"
for version in old new; do cp "$root/tests/medical-legacy014/resume.rs" "$tmp/$version/engine/tests/legacy_resume.rs"; done
export MODERTON_TEST_WORLDS="$tmp/worlds"
cargo test --offline --locked --manifest-path "$tmp/old/Cargo.toml" --test legacy_writer
# Identical immutable inputs to both readers, not self-comparisons.
node --input-type=module - "$tmp/worlds" <<'NODE'
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
for (const [kind,digest] of [[36,'081e149efae567dbca24873bf8a160bbb3b6574a34170685e2a292eb06719b88'],[39,'e94e18f11e4bf04074b28d6709c083949c311cdbd981f4d627cec22bd8c8fade']]){
  const raw=readFileSync(join(process.argv[2],'stuck-'+kind+'.moderton'));
  assert.equal(createHash('sha256').update(raw).digest('hex'),digest,'legacy fixture '+kind+' drifted');
}
NODE
if "$negative"; then
  if cargo test --offline --locked --manifest-path "$tmp/old/Cargo.toml" --test legacy_resume -- --nocapture >"$tmp/control.log" 2>&1; then
    echo 'Old engine unexpectedly passed the complete regression' >&2; exit 1
  fi
  grep -q 'panel_12_checked ... FAILED' "$tmp/control.log" && grep -q 'complex_16_checked ... FAILED' "$tmp/control.log" || { cat "$tmp/control.log" >&2; exit 1; }
  test "$(grep -c 'all four patients must receive care after old mid-turn reload' "$tmp/control.log")" = 2 || { cat "$tmp/control.log" >&2; exit 1; }
  echo 'Verified both expected 0.1.13 failures (fourth patient never arrives).'
fi
cargo test --offline --locked --manifest-path "$tmp/new/Cargo.toml" --test legacy_resume -- --nocapture
