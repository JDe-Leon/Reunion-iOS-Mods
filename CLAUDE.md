# Notes for Claude sessions

Read first: `README.md`, then the newest handoff in `docs/`. On THIS branch (`ios27-txm`, the A18/iOS 26-27
TXM graft line) that is `docs/ff7ec-ios27-txm-handoff.md` — read it before the older
`docs/ff7ec-ios-resume-ipa-handoff.md` (iPad/iOS 17.6.1 base). See the handoff's §0a: never merge
`ios27-txm` into `main`.
Open work is tracked as Forgejo issues on nyx/Reunion-iOS-Mods.

## Rules
- NEVER commit game binaries, IPAs, dumps, dylibs, recordings, logs, device UDIDs or account IDs.
  `.gitignore` is a whitelist: opting a new file in must be deliberate.
- Device UDID comes from env `FFEC_IOS_UDID`, never hard-coded.
- Edit the per-mod sources in `diag/`, then run `./assemble.sh`; never hand-edit `drop/ffec-mods.js`.
  Assembly order matters (maxdamage before turbo; ffecR after adapter+__MAP, before mods-body).
- Experimental assemblies (`drop/ffec-mods-<x>.js`) stay untracked; only the official bundle is committed.
- Commit after each change confirmed on device; say in the message what was verified and on what.

## Gotchas
- WSL can't reach Windows 127.0.0.1:27042: run frida via `py.exe` (Windows Python, frida 17.22.2).
- Kill an old runner in a SEPARATE Bash call: `for p in $(pgrep -f "fru""n.py"); do kill $p; done`
  (a pattern matching your own command line kills the calling shell).
- Managed calls must run on the main thread: use `ffecR.onMain` (pump at PerformUpdate 0x7149f60).
- Hooks don't fire for game code we call from inside a hook callback, the PerformUpdate pump included (`ffecR.onMain`,
  the modules' `later()`): Frida ignores interceptors while a thread is in a callback. A game call that finishes
  synchronously (a cached modal: Setup runs inside the open call) is invisible to our other hooks, while the first,
  async run (prefab load) is seen: "works only the first time after the title". Start such flows from a replacement
  the game itself calls (e.g. the button's handler via HOOK.replace), not from the pump; or do the follow-up work
  directly after the call instead of waiting for a hook. Found 11-18 in party share (rename window opened from the
  pump); the same cause fits the menu-groups "only the first group opens" bug.
- iOS strips all il2cpp_* exports; use `ffecR` (diag/ffec-reflect.js) for generics, not static harvests.
- Unity 2021.3.58f1. RVAs are for the current game build; a game update invalidates them.

## Porting PC / Android mods (11-25)
- `diag/ffec-bridge.js` = frida-il2cpp-bridge's API (`globalThis.Il2Cpp`) on iOS, built on struct reads + managed
  reflection. It goes into the bundle as TEXT and is built on first `Il2Cpp.perform` (diag/ffec-bridge-lazy.js): built at
  load it made ~1 in 3 launches die during the +15 s mod load (11-25 bisect). Keep anything new out of the load path.
  No il2cpp exports needed. A bridge-style PC/Android mod ports with its logic unchanged: swap paths/logging
  (Documents/ffec, `send`), `Interceptor` -> `HOOK`, and keep managed calls inside `Il2Cpp.perform` or hooks (main thread).
  In the official bundle since 11-25 (device-proven). Self-test: `./assemble.sh drop/ffec-mods-test.js bridgetest` (adds
  `diag/ffec-bridge-test-logic.js`, logs `[bridge-test]`). First port through it: `diag/ffec-gcskip-logic.js`.
- `diag/xport.py` = PC address translator for Reunion's hardcoded-RVA mods: `python3 -I diag/xport.py port <pc-mod.js>
  [--draft out.js]` -> each PC RVA's C# name, iOS RVA, Android bridge line; offsets PC vs iOS; PC-only code to rewrite.
  Needs the PC dump in `C:\Ever Crisis\pc-dump\out` (patched dumper, see the tool's docstring).
