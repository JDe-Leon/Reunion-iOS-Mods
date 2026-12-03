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
# Pick a working Python: python3 is the Windows Store stub on some setups (CLAUDE.md), use py.exe there.
if python3 -c '' 2>/dev/null; then PY=python3
elif command -v py.exe >/dev/null && py.exe -3 -c '' 2>/dev/null; then PY="py.exe -3"
else echo "!! no working python3 / py.exe"; exit 1; fi
OUT="${1:-drop/ffec-mods.js}"
# graft signature of the shipping graft set (diag/subsets/graft_targets_ipa.txt). Embedded as a leading
# /*ffec-graftsig:<sig>*/ comment so the TXM loader can confirm this bundle matches the installed grafted
# binary before running it (mismatch = prelude mis-attaches -> crash). Empty if the list is absent (dev builds
# before the first manifest); the baked .app bundle is trusted regardless, so only overrides/updates are gated.
SIG=""; [ -f diag/subsets/graft_targets_ipa.txt ] && SIG=$($PY -I diag/graft_sig.py diag/subsets/graft_targets_ipa.txt 2>/dev/null || true)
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
  # graft signature first, in the first bytes, so the loader can read it without parsing the whole bundle
  [ -n "${SIG:-}" ] && printf '/*ffec-graftsig:%s*/\n' "$SIG"
  # 11-26: the one troubleshooting log (Documents/Reunion-log.txt) - first, so every later part logs into it
  cat $D/ffec-log.js; echo
  cat $D/ffec-prelude.js; echo
  # 12-02: graft-harvest shim - dormant unless ffec-features.json has "harvest": true. Wraps Interceptor.attach/
  # replace/replaceFast + Memory.patchCode to log every UnityFramework-relative hook RVA (the complete set for gum-graft,
  # incl. ffecR runtime-resolved targets). Must come before any mod attaches; no-op without the flag.
  cat $D/ffec-harvest.js; echo
  # 12-01: "modsoff": [...] in ffec-features.json skips those mods at start-up (finding which mod breaks something)
  printf '%s\n' 'globalThis.__ffecOff = function (n) { try { var g = new NativeFunction(Module.findGlobalExportByName("getenv"), "pointer", ["pointer"]), h = g(Memory.allocUtf8String("HOME")), j = JSON.parse(File.readAllText(h.readUtf8String() + "/Documents/ffec/ffec-features.json").replace(/^\uFEFF/, "")); if ((j.modsoff || []).indexOf(n) < 0) return false; try { send("[load] " + n + ": off (modsoff)"); } catch (e) {} return true; } catch (e) { return false; } };'
  cat $D/ffec-adapter.js; echo
  printf 'var __MAP='; cat $D/ffec-namemap-mods.json; printf ';\n'
  # 12-02: graft manifest (diag/gen_graft_manifest.py) - per-RVA route graft|swap|skip + owning mods, so the
  # unified HOOK guard in ffec-prelude.js can skip ungrafted targets under TXM and attribute every hook.
  printf 'var __GRAFTMAP='; if [ -f $D/graft_manifest.json ]; then cat $D/graft_manifest.json; else printf '{"rvas":{}}'; fi; printf ';\n'
  cat $D/ffec-reflect.js; echo
  # the bridge goes in as text, built on first use (ffec-bridge-lazy.js explains why)
  $PY -I -c 'import json,sys; s=open(sys.argv[1],encoding="utf-8").read(); lz="\n".join("globalThis.__ffecMod = " + json.dumps(f.rsplit("/",1)[-1][:-3]) + ";\nif (!globalThis.__ffecOff(globalThis.__ffecMod)) {\n" + open(f,encoding="utf-8").read() + "\n}" for f in sys.argv[3:]); print(s.replace("var SRC = __FFEC_BRIDGE_SRC__, LAZY = __FFEC_LAZY_SRC__,", "var SRC = " + json.dumps(open(sys.argv[2],encoding="utf-8").read()) + ", LAZY = " + json.dumps(lz) + ","), end="")' $D/ffec-bridge-lazy.js $D/ffec-bridge.js $(for m in "${LAZY[@]}"; do printf "%s " "$D/$m.js"; done); echo
  cat $D/ffec-early-logic.js; echo
  # the deferred mods run by global eval, which can't see this script's own top-level names: publish them
  printf 'globalThis.makeIl2 = makeIl2; globalThis.__MAP = __MAP; globalThis.__GRAFTMAP = __GRAFTMAP; if (typeof globalThis.send !== "function") globalThis.send = send;\n'
  # 11-26: every other mod is carried as text and run 5 s after the load (global scope, one module at a time, given the
  # bundle's send / console / File so their lines reach Reunion-log.txt):
  # launch deaths cluster while hooks go in during the +15 s load. Only the helpers above and fast downloads load at once.
  printf '(function () {\n  var DEFER = '
  $PY -I -c 'import json,sys; print(json.dumps([[f, open(f,encoding="utf-8").read()] for f in sys.argv[1:]]), end="")' $(for m in "${MODS[@]}"; do printf "%s " "$D/$m.js"; done)
  printf ';\n  setTimeout(function () {\n    DEFER.forEach(function (m) { globalThis.__ffecMod = m[0].replace(/^.*\//, \"\").replace(/\.js$/, \"\"); if (globalThis.__ffecOff(globalThis.__ffecMod)) return; try { new Function("send", "console", "File", m[1])(send, console, File); } catch (e) { try { send("[load] ! " + m[0] + ": " + (e.stack || e)); } catch (_) {} } });\n    DEFER = null;\n  }, 5000);\n})();\n'
} > "$OUT"
if command -v node >/dev/null; then node --check "$OUT"
else   # no node: Windows Python's esprima (11-25: a bundle that didn't parse ran no mods at all). Feed via
       # stdin so no path conversion is needed (Git Bash has no wslpath). Try the pythons that may have esprima.
  parsed=0
  for PYE in "py.exe -3.11" "py.exe -3" python3; do
    if $PYE -I -c 'import esprima' 2>/dev/null; then
      $PYE -I -c "import esprima,sys; esprima.parseScript(sys.stdin.read())" < "$OUT" && parsed=1 || { echo "!! $OUT does not parse"; exit 1; }
      break
    fi
  done
  [ $parsed = 1 ] || echo "(parse check skipped: no esprima)"
fi
echo "wrote $OUT ($(wc -l < "$OUT") lines)"
