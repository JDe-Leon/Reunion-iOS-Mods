#!/usr/bin/env bash
# Rebuild drop/ffec-mods.js (the official bundle) from diag/ sources.
#   ./assemble.sh                -> drop/ffec-mods.js
#   ./assemble.sh out.js coop    -> baseline + co-op modules (test drop)
set -euo pipefail
cd "$(dirname "$0")"
OUT="${1:-drop/ffec-mods.js}"
D=diag
MODS=(ffec-mods-body ffec-modstab-logic ffec-bufftimers-logic ffec-atbeven-logic
      ffec-maxdamage-logic ffec-turbo-logic ffec-lbskip-logic ffec-misc-logic
      ffec-hb-logic ffec-drawoutfit-logic)
[ "${2:-}" = coop ] && MODS+=(ffec-coop-logic ffec-coophost-logic ffec-coopfight-logic)
{
  cat $D/ffec-prelude.js; echo
  cat $D/ffec-adapter.js; echo
  printf 'var __MAP='; cat $D/ffec-namemap-mods.json; printf ';\n'
  cat $D/ffec-reflect.js; echo
  for m in "${MODS[@]}"; do cat "$D/$m.js"; echo; done
} > "$OUT"
if command -v node >/dev/null; then node --check "$OUT"; fi
echo "wrote $OUT ($(wc -l < "$OUT") lines)"
