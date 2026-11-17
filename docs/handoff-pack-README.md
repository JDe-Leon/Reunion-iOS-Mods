# FF7EC iOS mods — handoff pack (START HERE)

This zip lets another engineer (and their Claude Code) continue the FF7EC iOS mod project exactly where it
was left off. **Read `HANDOFF-ios-mods.md` first** — it is the full technical handoff (status, the il2cpp
adapter engine, the gotchas, every verified address, the cheap test loop, and the step-by-step plans for
the remaining work). This README just explains what's in the zip and how to wire it up.

## What's here
```
README-START-HERE.md          ← you are here
HANDOFF-ios-mods.md           ← THE handoff. Read this.
ios-mods-port.md              ← running log of every address/finding from the build sessions
drop/ffec-mods.js             ← CURRENT WORKING payload (v15): Mods tab + show-all-icons mod + toggle bind.
                                This is the file you edit and drop onto the device to iterate.
android/ffec-mods.js          ← Android reference script (7847 lines) = the source of ALL mods to port
Frameworks/
  ffec-loader.js              ← bundled loader; prefers $HOME/Documents/ffec/ffec-mods.js over the bundled copy
  ffec-probe.js               ← default fallback payload
  FridaGadget.config          ← gadget config (runs ffec-gadget.js = the loader)
  libffecmods.dylib           ← the combo4 anti-tamper wrapper (HARD TO REPRODUCE — keep this)
  libffecmods.config
il2cppdumper/out/
  dump.cs                     ← PRIMARY symbol map: TypeDefIndex + RVA per method, field offsets
  stringliteral.json
diag/
  build_loader_ipa.py         ← rebuilds FF7EC-wrap2-unsigned.ipa from the pieces
  BUILD.md
tools/
  bal5.py                     ← JS bracket-balance validator (no node on the build box; use this)
binary/
  UnityFramework.bin          ← the iOS il2cpp binary — REQUIRED for offline disassembly (ICF checks, RVAs)
  metadata.bin                ← global-metadata (magic fab11baf, v31)
```

## NOT included (regenerate if you need them)
- **`il2cpp.h` (223MB)** — struct layouts. The struct offsets you actually need are already quoted in
  `HANDOFF-ios-mods.md` §2. Regenerate the full file only if required (see below).
- **`script.json` (256MB)** — address↔name for all methods incl. generics/runtime. `dump.cs` covers the
  managed methods you'll work with. Regenerate if you need the extra coverage.
- **The signed/unsigned IPA (~1.26GB)** — deliberately excluded. Rebuild with `diag/build_loader_ipa.py`.

### Regenerating il2cpp.h / script.json / dump.cs
Run Il2CppInspector-Redux (Legacy.CLI build) or Il2CppDumper against the two files in `binary/`:
```
Il2CppInspector.Redux.CLI.exe -i binary/UnityFramework.bin -m binary/metadata.bin --json-out out.json
```
(Il2CppInspector-Redux is a free download — get the **Legacy.CLI-win-x64** build; the plain CLI is a web
frontend and will hang on "SignalR initialized!".) Il2CppDumper likewise takes the binary + metadata.

## Toolchain the next engineer needs (free downloads, not bundled)
- **Frida gadget** for iOS arm64 (`FridaGadget.dylib`) — from the Frida releases. The config expects it
  bundled as `Frameworks/ffec-gadget.js` loader + `FridaGadget.dylib`; see `diag/build_loader_ipa.py`.
- **Sideloadly** (free-cert sideload) + **StikDebug** (+ StosVPN, iLoader) for JIT on non-JB iOS 17.6.1.
- **Python 3.11** with `capstone`, `lief`, `numpy` for offline disassembly (run `numpy`+`lief` in separate
  processes; use `python -I` on anything reading the extracted binary).
- Il2CppInspector-Redux / Il2CppDumper (above).

## The iteration loop (cheap — no reinstall)
1. Edit `drop/ffec-mods.js` offline. Validate: `python -I tools/bal5.py` (point it at your path).
2. Copy it to the device: Files → On My iPad → (the app) → Documents/ffec/ffec-mods.js.
3. Relaunch the app, re-enable JIT in StikDebug.
4. Read `$HOME/Documents/ffec/ffec-probe.log` (export via Files).
Only changes to the IPA itself need a ~1.26GB reinstall — avoid that.

## The one rule that matters most
**Never call an il2cpp method by its dumped RVA without first disassembling it** to confirm it is not an
ICF-folded stub (a 1–2 instruction thunk branching into the write-barrier cluster ~0x8265488). Calling a
folded stub runs the WRONG code and corrupts memory — this caused ~6 crash cycles. Details in the handoff.
Prefer byte patches and direct memory writes (both crash-safe) over method calls wherever possible.

## Current state (2026-11-11)
✅ Mods tab in Options (repurposed Privacy tab) · ✅ show-all-buff-icons mod (3 byte patches) ·
✅ toggle on the Mods page bound to the iconrows flag · ⏳ next: multi-row icon layout (handoff §4A),
real row labels via the non-generic `Component.GetComponent(Type)` unblock (handoff §4B).
