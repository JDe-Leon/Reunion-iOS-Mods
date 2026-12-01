#!/usr/bin/env bash
# Rebuild drop/ffec-mods.js (the official bundle) from diag/ sources.
#   ./assemble.sh                -> drop/ffec-mods.js
#   ./assemble.sh out.js nocoop  -> without the co-op modules (co-op is in the default bundle since 11-18;
#                                   "coop" is still accepted and means the default)
#   ./assemble.sh out.js bridgetest  -> + the Il2Cpp bridge self-test (logs [bridge-test] PASS/FAIL ~10 s after launch)
#   (flags combine: ./assemble.sh drop/ffec-mods-test.js nocoop bridgetest)
# ffec-bridge.js (frida-il2cpp-bridge API on iOS, device-proven 11-25) is always in, right after ffecR, as text built on
# first use (diag/ffec-bridge-lazy.js).
set -euo pipefail
cd "$(dirname "$0")"
OUT="${1:-drop/ffec-mods.js}"
COOP=1; BTEST=0
for a in "${@:2}"; do case "$a" in nocoop) COOP=0;; coop) ;; bridge) ;; bridgetest) BTEST=1;; *) echo "unknown flag $a"; exit 1;; esac; done
D=diag
MODS=(ffec-mods-body ffec-modstab-logic ffec-bufftimers-logic ffec-atbeven-logic
      ffec-maxdamage-logic ffec-scoredungeon-logic ffec-turbo-logic ffec-lbskip-logic ffec-misc-logic ffec-story-logic ffec-partyshare-logic
      ffec-hb-logic ffec-drawoutfit-logic ffec-fps-logic)
[ $COOP = 0 ] || MODS+=(ffec-coop-logic ffec-coophost-logic ffec-coopfight-logic)
# mods ported through the bridge: carried as text and run after the bridge is built (ffec-bridge-lazy.js, 11-26)
LAZY=(ffec-gcskip-logic ffec-reunionpc-logic ffec-shopcols-logic ffec-swapspeed-logic ffec-homemusic-logic ffec-homewisp-logic
      ffec-reuniontitle-logic ffec-storysynopsis-logic ffec-armtap-logic ffec-chocoboostall-logic ffec-chococollectall-logic
      ffec-chocofarmbuttons-logic ffec-escalation-logic ffec-hudmirror-logic ffec-hudstationary-logic ffec-solocards-logic ffec-quietstart-logic)
# 12-01: the last 11 came from the server update (Jabro's phone-port build); any mod can be skipped at start-up for a test
# with "modsoff": ["ffec-xxx-logic", ...] in ffec-features.json (globalThis.__ffecOff below)
[ $BTEST = 0 ] || LAZY+=(ffec-bridge-test-logic)
{
  # 11-26: the one troubleshooting log (Documents/Reunion-log.txt) - first, so every later part logs into it
  cat $D/ffec-log.js; echo
  cat $D/ffec-prelude.js; echo
  # 12-01: "modsoff": [...] in ffec-features.json skips those mods at start-up (finding which mod breaks something)
  printf '%s\n' 'globalThis.__ffecOff = function (n) { try { var g = new NativeFunction(Module.findGlobalExportByName("getenv"), "pointer", ["pointer"]), h = g(Memory.allocUtf8String("HOME")), j = JSON.parse(File.readAllText(h.readUtf8String() + "/Documents/ffec/ffec-features.json").replace(/^\uFEFF/, "")); if ((j.modsoff || []).indexOf(n) < 0) return false; try { send("[load] " + n + ": off (modsoff)"); } catch (e) {} return true; } catch (e) { return false; } };'
  cat $D/ffec-adapter.js; echo
  printf 'var __MAP='; cat $D/ffec-namemap-mods.json; printf ';\n'
  cat $D/ffec-reflect.js; echo
  # the bridge goes in as text, built on first use (ffec-bridge-lazy.js explains why)
  python3 -I -c 'import json,sys; s=open(sys.argv[1],encoding="utf-8").read(); lz="\n".join("globalThis.__ffecMod = " + json.dumps(f.rsplit("/",1)[-1][:-3]) + ";\nif (!globalThis.__ffecOff(globalThis.__ffecMod)) {\n" + open(f,encoding="utf-8").read() + "\n}" for f in sys.argv[3:]); print(s.replace("var SRC = __FFEC_BRIDGE_SRC__, LAZY = __FFEC_LAZY_SRC__,", "var SRC = " + json.dumps(open(sys.argv[2],encoding="utf-8").read()) + ", LAZY = " + json.dumps(lz) + ","), end="")' $D/ffec-bridge-lazy.js $D/ffec-bridge.js $(for m in "${LAZY[@]}"; do printf "%s " "$D/$m.js"; done); echo
  cat $D/ffec-early-logic.js; echo
  # the deferred mods run by global eval, which can't see this script's own top-level names: publish them
  printf 'globalThis.makeIl2 = makeIl2; globalThis.__MAP = __MAP; if (typeof globalThis.send !== "function") globalThis.send = send;\n'
  # 11-26: every other mod is carried as text and run 5 s after the load (global scope, one module at a time, given the
  # bundle's send / console / File so their lines reach Reunion-log.txt):
  # launch deaths cluster while hooks go in during the +15 s load. Only the helpers above and fast downloads load at once.
  printf '(function () {\n  var DEFER = '
  python3 -I -c 'import json,sys; print(json.dumps([[f, open(f,encoding="utf-8").read()] for f in sys.argv[1:]]), end="")' $(for m in "${MODS[@]}"; do printf "%s " "$D/$m.js"; done)
  printf ';\n  setTimeout(function () {\n    DEFER.forEach(function (m) { globalThis.__ffecMod = m[0].replace(/^.*\//, \"\").replace(/\.js$/, \"\"); if (globalThis.__ffecOff(globalThis.__ffecMod)) return; try { new Function("send", "console", "File", m[1])(send, console, File); } catch (e) { try { send("[load] ! " + m[0] + ": " + (e.stack || e)); } catch (_) {} } });\n    DEFER = null;\n  }, 5000);\n})();\n'
} > "$OUT"
if command -v node >/dev/null; then node --check "$OUT"
elif command -v py.exe >/dev/null; then   # no node in WSL: Windows Python's esprima (11-25: a bundle that didn't parse ran no mods at all)
  py.exe -3.11 -I -c "import esprima,sys; esprima.parseScript(open(sys.argv[1],encoding='utf-8').read())" "$(wslpath -w "$OUT")" || { echo "!! $OUT does not parse"; exit 1; }
fi
echo "wrote $OUT ($(wc -l < "$OUT") lines)"
