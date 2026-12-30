#!/usr/bin/env bash
# Build the Windows installer for the 2027 mainnet from a core checkout.
# Usage: scripts/build-win-2027.sh [--rehearsal] CORE_DIR [OUT_DIR]
# Writes the installer and its .sha256 to OUT_DIR. Publishes nothing.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REHEARSAL=0
if [[ "${1:-}" == "--rehearsal" ]]; then REHEARSAL=1; shift; fi
CORE="$(cd "${1:?usage: $0 [--rehearsal] CORE_DIR [OUT_DIR]}" && pwd)"
OUT="${2:-$HOME/relaunch-node-win}"
die() { echo "build-win-2027: $*" >&2; exit 1; }

if [[ $REHEARSAL == 0 ]]; then
  [[ -z "${GOLDOGRAM_BUILD_TREASURY_ADDRESS:-}" ]] || die "GOLDOGRAM_BUILD_TREASURY_ADDRESS is for rehearsals; commit the address in src/consensus/treasury_address.rs"
  grep -Eq '^pub const MAINNET_TREASURY_ADDRESS: &str = "Go' "$CORE/src/consensus/treasury_address.rs" \
    || die "no treasury address committed in $CORE/src/consensus/treasury_address.rs"
  [[ -z "$(git -C "$CORE" status --porcelain --untracked-files=no)" ]] || die "$CORE has uncommitted changes"
fi

nice -n 19 cargo build --manifest-path "$CORE/Cargo.toml" --release \
  --target x86_64-pc-windows-gnu --bin goldogram-core -j 4
EXE="${CARGO_TARGET_DIR:-$CORE/target}/x86_64-pc-windows-gnu/release/goldogram-core.exe"
mkdir -p "$ROOT/bin/win"
cp "$EXE" "$ROOT/bin/win/goldogram-core.exe"

export WINEPREFIX="${WINEPREFIX:-/tmp/goldogram-win-build-prefix}"
CHECK="$(WINEDEBUG=-all wine "$ROOT/bin/win/goldogram-core.exe" --network mainnet --consensus-check | tr -d '\r')"
echo "$CHECK"
EXPECT="$(node -p "require('$ROOT/src/genesis_guard.js').LIVE_GENESIS")"
grep -qx "genesis_hash=$EXPECT" <<<"$CHECK" || die "core genesis differs from LIVE_GENESIS in src/genesis_guard.js"
grep -qx "treasury_check=ok" <<<"$CHECK" || die "core has no valid treasury address"
grep -qx "qa_features=compiled-out" <<<"$CHECK" || die "core was built with QA features"

cd "$ROOT"
[[ -d node_modules ]] || npm ci
npx electron-builder --win --x64 --publish never
VERSION="$(node -p "require('./package.json').version")"
SHA="$(git -C "$CORE" rev-parse --short HEAD)"
NAME="Goldogram-Node-Setup-${VERSION}-${SHA}.exe"
[[ $REHEARSAL == 1 ]] && NAME="REHEARSAL-DO-NOT-PUBLISH-${NAME}"
mkdir -p "$OUT"
cp "dist/Goldogram-Node-Setup-${VERSION}.exe" "$OUT/$NAME"
(cd "$OUT" && sha256sum "$NAME" | tee "$NAME.sha256")
wineserver -k 2>/dev/null || true
echo "built $OUT/$NAME"
