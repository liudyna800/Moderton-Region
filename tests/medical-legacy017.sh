#!/usr/bin/env bash
# Optional offline regression: build the old traffic jam with the 0.1.16
# writer and require the current reader to deliver both loaded patients.
set -euo pipefail
base=ce8e9a9d43fbf688b818096ec4f023f04ad25fca
root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
case "${1:-}" in '') negative=false ;; --check-baseline) negative=true ;; *) echo 'Usage: bash tests/medical-legacy017.sh [--check-baseline]' >&2; exit 2;; esac
git -C "$root" cat-file -e "$base^{commit}" || { echo "Fetch local history for $base first." >&2; exit 2; }
tmp=$(mktemp -d "${TMPDIR:-/tmp}/moderton-legacy017.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
mkdir -p "$tmp/old/engine/tests" "$tmp/new/engine/tests"
git -C "$root" archive "$base" Cargo.toml Cargo.lock engine/Cargo.toml engine/src engine/tests/support/medical_kerb_world014.rs | tar x -C "$tmp/old"
cp "$root"/Cargo.{toml,lock} "$tmp/new/"
cp "$root/engine/Cargo.toml" "$tmp/new/engine/"
cp -R "$root/engine/src" "$tmp/new/engine/"
cp "$root/tests/medical-legacy017/write.rs" "$tmp/old/engine/tests/legacy_writer.rs"
for version in old new; do cp "$root/tests/medical-legacy017/resume.rs" "$tmp/$version/engine/tests/legacy_resume.rs"; done
export MODERTON_JAM_FILE="$tmp/two-returning.moderton"
cargo test --offline --locked --manifest-path "$tmp/old/Cargo.toml" --test legacy_writer
node --input-type=module -e "import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {createHash} from 'node:crypto';assert.equal(createHash('sha256').update(readFileSync(process.env.MODERTON_JAM_FILE)).digest('hex'),'65f52f32bef5100d4eb747077ac017846436e5e1628639637707e136c7e8112c');"
if "$negative"; then
  if cargo test --offline --locked --manifest-path "$tmp/old/Cargo.toml" --test legacy_resume -- --nocapture >"$tmp/control" 2>&1; then echo 'Expected old failure' >&2;exit 1;fi
  grep -q 'each original patient must actually reach the clinic' "$tmp/control" || { cat "$tmp/control" >&2;exit 1; }
fi
cargo test --offline --locked --manifest-path "$tmp/new/Cargo.toml" --test legacy_resume -- --nocapture
