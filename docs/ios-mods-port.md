# FF7EC iOS — porting ffec-mods.js to the gadget (2026-11-11)

Session: porting the Android `ffec-mods.js` (native Mods menu + QoL mods) onto the solved iOS
combo4-wrapper + Frida-gadget-under-JIT foundation. Build dir `C:\Ever Crisis\ff7ec-ios-build`.

## What the port is
The ONLY real adaptation is the hardcoded Android storage path. Everything else (the Options-tab
"Mods" menu + the mods) is frida-il2cpp-bridge reflection that is cross-platform; the bridge already
resolves the iOS il2cpp module as `UnityFramework` (darwin branch, ~line 1120/1126).

- Generator: `diag/make_ios_gadget_js.py` — reads pristine `ffec-mods.js`, prepends an iOS prelude,
  and replaces the 13 Android path literals, then writes `Frameworks/ffec-gadget.js` (the file the
  gadget runs per `FridaGadget.config`). Keeps the Android source untouched; re-run it whenever
  `ffec-mods.js` changes. Asserts literal counts (log=1, GD=11, base=1) and bails if they drift.
- iOS paths: `$HOME/Documents` replaces `/storage/emulated/0/Android/data/<pkg>/files`;
  `$HOME/Documents/ffec` replaces the `.../files/ffec` GD dir (ffec-features.json, ffec-gadget.log).
  HOME read via getenv; mkdir'd in the prelude. File-sharing is on, so logs are exportable.

## Why the Android-only modules are safe on iOS (they self-skip)
- Buff-icon / page-timer **byte patches** (hardcoded Android libil2cpp.so RVAs, ~line 3579): they
  READ and byte-compare before writing (`ok = PATCHES.every(...)`), log "NOT installed: not the
  Android 4.0.0 bytes", and return. No __text write on iOS. (Also the combo4 wrapper has the monitor
  parked, but these don't fire anyway.)
- TLS/Reunion-CA module (`libCysharp...Native.so`, ~line 6280): module-existence + byte-signature
  guarded; the .so never loads on iOS, so install() never runs.
- `ilModule()` (/proc/self/maps + libil2cpp.so) is only a fallback for when the module isn't in
  Frida's list; on iOS `findModuleByName("UnityFramework")` succeeds first, so it's never used.
- `Android.apiLevel` (line 1128) is only in the non-darwin switch branch — never evaluated on iOS.

## De-risking done (against the iOS dump.cs)
Menu class names confirmed present in the **iOS** build: `Command.OutGame.Option.OptionModalView`
/ `OptionModalPresenter` / `OptionContentType` / `OptionModalTab`, `Command.UI.SwitchButton`,
`Command.TitleSceneBehaviour`, `NumericStepper`. Bracket-balance deltas between orig and generated
are equal per pair (prelude added balanced brackets, replacements preserved structure). No node on
this box, so no real JS parse check — relying on minimal-diff + the gadget's on_change reload.

## Logs to read after the test (from the app's Documents, exported via Sideloadly/Files)
- `Documents/ffec/ffec-gadget.log` — the ported script's own log. Look for:
  `=== iOS ffec-mods.js loaded ...` (prelude ran), `[ffec] bridge loaded`, `[ffec] 25 s in (prelude): module UnityFramework @...`,
  `[mods-tab] ... ready (...)` (menu hooks installed). Per-mod lines (`[all-buff-icons] ...` etc.).
- `Documents/ffgadget2.log` — the gadget confirm log (T1 rwx OK / HOOK WORKS) — should still appear.
- `Documents/ffwrap.log` — combo4 wrapper (monitor threads frozen, gadget dlopen ok).

## Build / test loop
`python diag/build_wrapper_ipa.py` -> `FF7EC-wrap1-unsigned.ipa` (~1.26 GB). User signs (Sideloadly
free cert) + enables JIT (StikDebug) + launches. DONE = menu "Mods" tab appears in Options modal.

## FIRST TEST RESULT (2026-11-11) — port clean, blocker = stripped il2cpp C API
ffwrap.log: monitor frozen, gadget dlopen ok, alive 113s (foundation perfect). ffec-gadget.log:
prelude + `[ffec] bridge loaded`, UnityFramework @0x10fbf8000 found — but EVERY Il2Cpp.perform throws
`couldn't resolve export il2cpp_get_corlib`. No menu; privacy tab still shown (withMods never ran).
ffgadget2.log absence is EXPECTED (old confirm-script only). The path port is CORRECT.

ROOT CAUSE: lief on UnityFramework-pristine → exports exactly 1 symbol (`_CRIWARE98F02F7C`), ZERO
il2cpp_* in export trie or symbol table. iOS build strips the whole il2cpp C API; Android's libil2cpp.so
exported it (bridge bootstrapped free). Bridge resolver r() (L676) only finds exports via
module.findExportByName → all fail.

FIX (web-researched, frida-il2cpp-bridge issue #439): supply addresses via
`Il2Cpp.$config.exports = { il2cpp_get_corlib: () => Il2Cpp.module.base.add(RVA), ... }` set before
init_dist(). Getting the ~30 RVAs: Il2CppInspector-Redux 2026.2 (supports metadata v31) emits
metadata.json `apis` array — but it identifies the API from the export list, so a fully-stripped binary
may yield EMPTY. Downloaded to C:\Ever Crisis\tools\inspector. Sandbox blocks running downloaded exes →
user runs it. Fallback if empty: capstone signature-scan the needed fns, validate on-device.

CHEAP-ITERATION PIVOT: make bundled ffec-gadget.js a loader that evals $HOME/Documents/ffec/ffec-mods.js
(writable dev override) else the bundled script → iterate via Files-app file-drop + relaunch + re-JIT,
no 1.26GB reinstall. Build ONE loader IPA carrying the first $config.exports attempt, then iterate free.

## LOADER + PROBE (2026-11-11) — FF7EC-wrap2-unsigned.ipa
API-recovery tools dead end (Il2CppInspector apis=0; Android cross-match 0 hits). Pivoted to an
addressMap-backed adapter + cheap iteration. Built the loader IPA:
- Frameworks/ffec-loader.js -> app Frameworks/ffec-gadget.js (config target). Reads writable override
  $HOME/Documents/ffec/ffec-mods.js (Files-app droppable) else bundled Frameworks/ffec-bundled.js; evals it.
  => iterate by dropping ffec-mods.js + relaunch + re-JIT, NO 1.26GB reinstall. Log ffec-loader.log.
- Frameworks/ffec-probe.js -> app Frameworks/ffec-bundled.js (this build's default). Raw-Frida probe that
  EMPIRICALLY finds struct offsets using System.String/Object (RVAs from ffec-ios-meta.json addressMap):
  strTypeInfo 0x0BD84268, objTypeInfo 0x0BD7D4A0, strMethodMI 0x0BE52BB8, hookCode 0x073CC5E0.
  Discovers Il2CppClass.name/namespace offsets, MethodInfo.klass/name offsets; crosschecks
  MethodInfo->klass->name=="String"; hooks a method by VA to confirm Interceptor-by-VA. Log ffec-probe.log.
- Build: diag/build_loader_ipa.py (sibling of build_wrapper_ipa.py). After test, read $HOME/Documents/ffec/
  {ffec-loader.log, ffec-probe.log}. PROBE SUMMARY line gives the offsets the adapter will hardcode.

## 2026-11-11 — v12 string creation CONFIRMED; v13 Mods-tab injection built
- v12 log: `str("Hi") len=2 chars="Hi" OK`, `str("Mods") len=4 chars="Mods" OK` — managed String creation (Char.ToString 0x74b9ba0 + String.Concat 0x73bf718) works on the game thread. ENGINE COMPLETE (class via s_TypeInfoTable @RVA 0xc2924e8, method via methods[]@0x98 by code RVA, invoke via NativeFunction, hook-by-VA, null-mi OK, string creation).
- v13 = first real feature: native "Mods" tab in Options. KEY SHORTCUT: Privacy(TrackingAd=13) is present in Settings, so swapping its array slot -> MODS(100) IN PLACE keeps length => NO array creation needed yet. iOS RVAs: SetupOptionView 0x1705434, RefreshOptionView 0x170612C, OptionModalTab.SetText 0x170140C (REPLACE, _text field @0x20, TextMeshProUGUI.set_text 0x6F894AC), ActivateContentAsync 0x1705C44 (a[2]), SendLogAsync 0x1705DEC (a[3]), <SetupOptionView>b__11_0 0x170C26C (tuple a[1] low=to high=from). Array: len@0x18, vec@0x20, int32 elems. OptionContentType: Game=0..Dungeon=16, TrackingAd=13; MODS=100 free.
- Pending on-device confirm of v13 (drop ffec-mods.js, open Settings, look for Mods tab). Next after: build rows (ITEMS) onto the Game page; array creation still needed for windows where Privacy is absent + content-type arrays with length growth.

## 2026-11-11 (later) — CRITICAL: ICF folding breaks calling methods by dumped address
- The repeated Settings-open crash (fault handler: access-violation pc=0x1, caller UF+0x8b344ac, an il2cpp/Unity C++ runtime virtual-dispatch) was NOT async hooks, NOT the type-100 tab. Root cause: TextMeshProUGUI.set_text(string) dumped RVA 0x6F894AC is an ICF-FOLDED STUB: `str x1,[x0,#0x10]! ; b 0x8265488(write-barrier)`. Calling it wrote our String* into TMP+0x10 (unrelated field, NOT m_text@0xD0), corrupting the text object; the game later virtual-called through it -> vtable slot = 0x1 -> crash.
- LESSON: on this iOS binary, trivial getters/setters are ICF-folded; Il2CppDumper reports the folded representative's address, so calling them by address runs the WRONG code. Verify a method's disasm (real prologue vs 1-2 instr stub->0x8265488/0x82654xx write-barrier cluster) BEFORE NativeFunction-calling it. Char.ToString(0x74b9ba0)/String.Concat(0x73bf718) are real (v12 proved). set_text is folded.
- For setting TMP text WITHOUT set_text: overwrite the existing m_text String's chars in place (len@+0x10, chars UTF16@+0x14) + set TMP m_IsTextBackingStringDirty@0xD8=1 and m_havePropertiesChanged@0x368=1. Pure memory writes (crash-safe category). TMP text component = tab+0x20; m_text@0xD0. For real rows later, prefer the non-folded TMP.SetText(string,bool) @0x6FA5D5C (has a real body) over set_text, or in-place mutation.
- v13f = in-place label rewrite of the repurposed Privacy(13) tab -> "Mods". Pending on-device confirm.

## 2026-11-11 — Mods tab CONFIRMED on-device (v13f) + first mod built (v14 iconrows core)
- v13f WORKED: Privacy tab repurposed -> "Mods" via in-place String char overwrite (no set_text). User confirmed tab renamed, no crash. Approach for ALL UI text: mutate existing String chars + set TMP dirty flags; never call the ICF-folded set_text.
- v14 adds show-all-buff-icons mod core = 3 byte patches to Command.Battle.CharacterStatusEffectIconPresenter (TypeDefIndex 15531, iOS RVAs): UpdateIconsActive @0xFB3404 (first=_displayIndex(@0xF0)*6 at 0xFB34F0 `lsl w25,w9,#1` orig 39 79 1F 53 -> mov w25,wzr F9 03 1F 2A; last=first+5 at 0xFB34F4 `add w26,w25,#5` orig 3A 17 00 11 -> mov w26,#0x7fffffff FA 7B 00 32); page-timer lambda <Setup>b__15 @0xFB75F0 orig F4 4F BE A9 -> ret C0 03 5F D6. Applied via Memory.patchCode at +22s, gated on "iconrows" flag (default on). Pending on-device battle confirm.
- REMAINING for iconrows: the ~990-line row LAYOUT port (ffec-mods.js 3531-4550) — RectTransform repositioning per panel. Many il2cpp method calls; each must be checked for ICF folding before NativeFunction-calling (verify real prologue vs 1-2 instr stub -> write-barrier 0x8265488/0x82654e8 cluster). Also still TODO: clear Privacy content when Mods tab shown + build toggle rows (needs non-folded TMP.SetText @0x6FA5D5C or in-place mutation; Instantiate; SwitchButton wiring).

## 2026-11-11 — v15 menu toggle (repurpose Privacy page switch) + KEY BLOCKER: generics
- Privacy content page = Command.OutGame.Option.OptionMainContentTrackAd (TypeDefIndex 3955). SetupInternal @0x1731268 (real method, safe hook). Direct field _trackAdButton:SwitchButton @0x80, _detailButton:SingleTapButton @0x88. ApplyView @0x1731520.
- SwitchButton (TypeDefIndex 11185): fields _toggle@0x18,_left@0x20,_right@0x28,_knob@0x30,_easeType@0x38,_animationDuration@0x3C. Methods SetState@0x8F6050, get_IsOn@0x8F5EEC, <Start>b__22_0(bool)@0x8F63E4 — BUT SetState/get_IsOn/b__22_0 are ICF FORWARDER STUBS (ldr x0,[x0,#0x18]; cbz; b <ToggleButton method>) — do NOT NativeFunction-call them. Hooking b__22_0 onEnter to READ args (this=a0, isOn=a1) is safe though.
- v15 binds: hook SetupInternal onEnter -> capture page+0x80 (the switch); hook b__22_0 @0x8F63E4 onEnter -> if a0==captured switch, write {"iconrows": (a1&1)} to ffec-features.json. SAFE (reads + file write only, no method calls). iconrows is startup-patched so toggle = next-launch effect. Pending on-device confirm.
- **KEY BLOCKER for nice menu rows / labels:** setting arbitrary UI text needs the TMP component, reached via GetComponent<T>/GetComponentsInChildren<T> (GENERIC methods). The stripped il2cpp API + no bridge = we cannot inflate generics / call GetComponent<T>. So we can only relabel text elements reachable as DIRECT typed fields (like OptionModalTab._text@0x20 — that's why the tab relabel worked). The TrackAd page's section title/description TMPs are NOT direct fields -> can't relabel yet. SOLUTIONS to investigate: (a) find il2cpp_object_new/Object.GetComponent non-generic internal + build the generic MethodInfo/RGCTX manually; (b) locate the specific TMP via a direct field on some component; (c) find a non-generic GetComponent(Type) overload (UnityEngine.Component.GetComponent(Type) exists, non-generic!) and pass the TMP Il2CppClass's System.Type (via Type.GetTypeFromHandle or the class's byval_arg). Option (c) is the most promising and unblocks the full menu + all row text.
