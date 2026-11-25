#!/usr/bin/env bash
# Rebuild drop/ffec-mods.js (the official bundle) from diag/ sources.
#   ./assemble.sh                -> drop/ffec-mods.js
#   ./assemble.sh out.js nocoop  -> without the co-op modules (co-op is in the default bundle since 11-18;
#                                   "coop" is still accepted and means the default)
#   ./assemble.sh out.js bridge      -> + ffec-bridge.js (frida-il2cpp-bridge API on iOS) and the mods ported through it
#   ./assemble.sh out.js bridgetest  -> the same + the bridge self-test (logs [bridge-test] PASS/FAIL ~10 s after launch)
#   (flags combine: ./assemble.sh drop/ffec-mods-bridge.js nocoop bridgetest)
set -euo pipefail
cd "$(dirname "$0")"
OUT="${1:-drop/ffec-mods.js}"
COOP=1; BRIDGE=0; BTEST=0
for a in "${@:2}"; do case "$a" in nocoop) COOP=0;; coop) ;; bridge) BRIDGE=1;; bridgetest) BRIDGE=1; BTEST=1;; *) echo "unknown flag $a"; exit 1;; esac; done
D=diag
MODS=(ffec-mods-body ffec-modstab-logic ffec-bufftimers-logic ffec-atbeven-logic
      ffec-maxdamage-logic ffec-scoredungeon-logic ffec-turbo-logic ffec-lbskip-logic ffec-misc-logic ffec-story-logic ffec-partyshare-logic ffec-homemusic-logic
      ffec-hb-logic ffec-drawoutfit-logic)
[ $COOP = 0 ] || MODS+=(ffec-coop-logic ffec-coophost-logic ffec-coopfight-logic)
# bridge-based mods (need ffec-bridge.js, which goes in right after ffecR)
[ $BRIDGE = 0 ] || MODS+=(ffec-gcskip-logic)
[ $BTEST = 0 ] || MODS+=(ffec-bridge-test-logic)
{
  cat $D/ffec-prelude.js; echo
  cat $D/ffec-adapter.js; echo
  printf 'var __MAP='; cat $D/ffec-namemap-mods.json; printf ';\n'
  cat $D/ffec-reflect.js; echo
  [ $BRIDGE = 0 ] || { cat $D/ffec-bridge.js; echo; }
  for m in "${MODS[@]}"; do cat "$D/$m.js"; echo; done
} > "$OUT"
if command -v node >/dev/null; then node --check "$OUT"; fi
echo "wrote $OUT ($(wc -l < "$OUT") lines)"
