# FF7EC iOS mods — handoff

**Goal:** bring the FF7EC (FINAL FANTASY VII EVER CRISIS) mod set — an in-game game-native **"Mods" tab**
in the Options modal plus the QoL mods used on Android/PC — to **non-jailbroken iOS**, shipped as a
sign-and-install IPA end users sideload.

**Device under test:** iPad13,11, iOS 17.6.1, non-JB. Free-cert sideload via **Sideloadly** + JIT via
**StikDebug** (StosVPN + iLoader pairing). The anti-tamper/gadget-under-JIT foundation is already solved
(see `ff7ec-ios-jit-route` memory + `ff7ec-ios-boot-crack`).

**Status (2026-11-11): foundation done, first deliverables working on-device.**
- ✅ Frida gadget runs under JIT with the game's anti-tamper intact.
- ✅ Custom il2cpp **adapter engine** works (the game's il2cpp C API is stripped — 1 export — so the
  frida-il2cpp-bridge does NOT work; we resolve everything manually). All primitives proven on-device.
- ✅ **"Mods" tab** appears in the Options modal (repurposed from the Privacy tab). Confirmed on device.
- ✅ **First mod core**: "show all buff/debuff icons" (stop the 6-at-a-time paging). Confirmed in battle.
- ⏳ **Next:** (1) wrap the now-all-visible icons into multiple **rows**; (2) make the Mods tab show a
  real mod list — clear the Privacy content and add the iconrows toggle as the first/only row.

> This session burned most of the user's weekly Claude usage on on-device guess-and-check before the
> root causes were understood. **Work OFFLINE against the binary first** (disassemble, map addresses,
> reason it through) and only send a device drop when you have a concrete, verified change. Each device
> test = drop file + relaunch + re-enable JIT (no reinstall), but it still costs the user real effort/time.

---

## 1. Key files & locations

| What | Path |
|---|---|
| Working dir | `C:\Ever Crisis\ff7ec-ios-build` |
| **Current drop file (THE thing you edit + send)** | `drop\ffec-mods.js` (currently **v14**, verified good) |
| Loader (bundled into app; prefers the dropped file) | `Frameworks\ffec-loader.js` → bundled as `ffec-gadget.js` |
| Default fallback payload | `Frameworks\ffec-probe.js` → bundled as `ffec-bundled.js` |
| Loader IPA builder | `diag\build_loader_ipa.py` (makes `FF7EC-wrap2-unsigned.ipa`) |
| combo4 anti-tamper wrapper | `Frameworks\libffecmods.dylib` (+ `.config`) |
| **Android reference script (source of all mods)** | `ffec-mods.js` (7847 lines, Android Frida + bundled frida-il2cpp-bridge) |
| **iOS symbol dump** | `il2cppdumper\out\dump.cs` (TypeDefIndex + RVA per method), `script.json` (RVA↔name, 509k methods), `il2cpp.h` (struct layouts) |
| iOS binary (for offline disasm) | `C:\Ever Crisis\UnityFramework.bin` (Mach-O; `__TEXT` vmaddr==fileoff==0, size 0x0AF98000) |
| Android reference binary | `C:\Ever Crisis\tools\inspector\androidref\libil2cpp.so` (game 4.0.10, has all 237 il2cpp_* exports) |
| Il2CppInspector-Redux output | `C:\Ever Crisis\tools\inspector\ffec-ios-meta.json` (403MB; addressMap) |
| Running shared notes (read these) | `…\side-session-notes\local_40795007-4d54-42ce-92db-9897679d1886\ios-mods-port.md` |
| Memory notes | `ff7ec-ios-jit-route.md`, `ff7ec-ios-boot-crack.md`, `ff7ec-android-mods-gadget.md` |

### The file-drop iteration loop (cheap — no reinstall)
The loader prefers `$HOME/Documents/ffec/ffec-mods.js` over the bundled script. So iterating =
**drop the new `drop\ffec-mods.js` into Files → On My iPad → (app) → Documents/ffec/ → relaunch → re-enable
JIT (StikDebug)**. Logs are written to `$HOME/Documents/ffec/ffec-probe.log` (exported via Files). Only a
change to the IPA itself (`build_loader_ipa.py`) needs a ~1.26GB reinstall — avoid that.

### Toolchain notes
- No `node` on this machine. Validate JS with the bracket-balance script
  `…\scratchpad\bal5.py` (reads `drop\ffec-mods.js`). `python -I` for anything touching downloaded files.
- Disassembly: `capstone` (CS_ARCH_ARM64). `numpy`+`lief` must run in SEPARATE processes.
- Il2CppDumper is the source of truth for RVAs/offsets. Il2CppInspector-Redux Legacy.CLI produced the json.

---

## 2. The adapter engine (how to touch il2cpp with a stripped API)

The iOS `UnityFramework` **exports exactly 1 symbol** — the entire il2cpp C API is stripped, so
`frida-il2cpp-bridge` cannot resolve anything and **reading il2cpp metadata name strings DEADLOCKS**
under the anti-tamper. We resolve everything by hand. Proven primitives (all on-device):

- **Class by TypeDefIndex** via the static type table `s_TypeInfoTable`:
  `table = *(UFbase + 0xC2924E8)`; `Il2CppClass* = *(table + typeDefIndex*8)`. Resolves ALL classes.
- **Method by code RVA**: walk `klass->methods[]` (field `methods` @ `0x98`), each entry's
  `methodPointer` (@`0x0`) == `UFbase + knownCodeRVA` → that's the `MethodInfo*`.
- **Invoke**: `new NativeFunction(UFbase+codeRVA, ret, [args…, 'pointer'])(args…, methodInfoPtr)`.
  Every il2cpp method has a hidden trailing `const MethodInfo*` param. **MethodInfo may be 0 (NULL)** for
  pre-initialised non-generic methods (proven: `get_Length` works with NULL mi).
- **Hook**: `Interceptor.attach(UFbase+codeRVA, …)` by address. Works.
- **Strings**: build a managed `System.String` via `Char.ToString()` (RVA `0x74B9BA0`, X0 = `uint16*`)
  chained with `String.Concat(String,String)` (RVA `0x73BF718`). Proven (built "Mods").
  Il2CppString layout: klass@0, monitor@8, **length@0x10**, **chars(UTF-16)@0x14**.

### ⚠️ Hard-won gotchas — READ BEFORE WRITING ANY HOOK
1. **ICF folding breaks call-by-address.** The iOS compiler folds byte-identical functions; Il2CppDumper
   reports the folded representative's address, so calling a trivial getter/setter by its dumped RVA can
   run the WRONG code. **This is what caused ~6 crash cycles.** `TextMeshProUGUI.set_text` @`0x6F894AC`
   is a folded stub (`str x1,[x0,#0x10]! ; b <write-barrier 0x8265488>`) — calling it wrote our string
   into the wrong field and corrupted the object; the game later virtual-called through it → `pc=0x1`
   crash. **Before NativeFunction-calling any method, disassemble it:** a real method has a real prologue;
   a 1–2 instruction stub branching into the write-barrier cluster (`0x8265488`/`0x82654E8`/`0x8265610`…)
   is folded and unsafe. `Char.ToString`/`String.Concat` are real (verified). `set_text` is not.
2. **Set UI text WITHOUT set_text:** overwrite the existing String's chars in place
   (len@+0x10, chars@+0x14) and flip the TMP dirty flags (`m_IsTextBackingStringDirty`@`0xD8`,
   `m_havePropertiesChanged`@`0x368`); `m_text`@`0xD0`. Pure memory writes = the crash-safe category.
   For brand-new text, prefer the non-folded `TMP_Text.SetText(string,bool)` @`0x6FA5D5C` (has a real
   body) — **but verify it's not folded first.**
3. **Do il2cpp work only on a Unity-attached thread** → inside hook callbacks (game thread). Never during
   the gadget dlopen window (monitors suspended): defer first work to **+22s** (`setTimeout`).
4. **Never deref an unguarded pointer** — it DEADLOCKS (not throws) under the anti-tamper. Range-guard
   every read via `Process.enumerateRanges` (see `readable()`/`writableAt()` in the drop file).
5. **Don't hook async/UniTask methods carelessly** — early theory, later disproven as the crash cause,
   but still: hooking methods that return structs/UniTask is riskier; prefer synchronous methods.
6. **Install a `Process.setExceptionHandler`** while diagnosing — it logs the faulting `pc`/`lr` as
   `UF+0x…` RVAs, which you map back to a function. This is how the `set_text`/ICF crash was found.

---

## 3. Current drop file (v14) — what it does

`drop\ffec-mods.js` has two independent modules, both gated/guarded, both proven:

- **Module 1 — Mods tab.** Hook `OptionModalTab.SetText` (@`0x170140C`, void/sync, safe). On the Privacy
  tab (`OptionContentType.TrackingAd = 13`), rewrite its label String in place to "Mods" (Module §2.2
  technique). We **repurpose Privacy** (which this ads-removed build hides anyway) instead of inventing a
  new tab type — a new type (100) crashed the game's tab builder `OptionLeftContent.Setup` when it indexed
  resources by the unknown enum value.
- **Module 2 — show-all-icons.** 3 byte patches (verified against the binary; self-checks originals
  before writing; gated on `"iconrows"` flag, default on). See §4 for addresses.

---

## 4. Remaining work (with everything needed to do it)

### 4A. Multi-row icon layout  ← **do this next**
**What:** the show-all-icons patch makes `UpdateIconsActive` lay every icon in **one line** (overflowing).
Wrap them into rows (Android default 7/row, up to 3 rows, 90% scale, extra rows below; and lift the party
panels to make room).

**Android reference:** `ffec-mods.js` lines **3531–4550** (the `all-buff-icons` module). The core patches
are already ported (see below); the **layout** is the `UpdateIconsActive` `Interceptor.attach` **onLeave**
handler that repositions each icon's `RectTransform` into a grid, plus the panel-lift code (`shiftXY`,
`compactMain`, etc.).

**iOS addresses (verified):**
- Class `Command.Battle.CharacterStatusEffectIconPresenter` — TypeDefIndex **15531**.
- `UpdateIconsActive()` RVA **0xFB3404**; field `_displayIndex` @ **0xF0**; `MaxDisplayCount = 6`.
- The icon containers are the `Dictionary<int, StatusEffectIcon>` fields @ `0x40`–`0xE8` and the
  `_activeIconInfos` list @ `0x108` (each `ActiveIconInfo` has `statusIcon`@`0x18`, `positive`@`0x20`,
  `priority`@`0x24`). `StatusEffectIcon` is the per-icon component (a `GameObject`/`RectTransform`).
- **Already-applied patches (the core "show all"):**
  | site | orig bytes | patched | meaning |
  |---|---|---|---|
  | `0xFB75F0` (`<Setup>b__15` page-timer) | `F4 4F BE A9` | `C0 03 5F D6` (`ret`) | stop page flips |
  | `0xFB34F0` (`first=_displayIndex*6`) | `39 79 1F 53` | `F9 03 1F 2A` (`mov w25,wzr`) | first=0 |
  | `0xFB34F4` (`last=first+5`) | `3A 17 00 11` | `FA 7B 00 32` (`mov w26,#0x7fffffff`) | last=all |

**Approach for the layout (onLeave of UpdateIconsActive @0xFB3404):**
1. Enumerate the active icon RectTransforms (walk `_activeIconInfos` @0x108 → each `statusIcon`@0x18 →
   its `transform`), skipping inactive.
2. Position each into a grid: `col = i % perRow`, `row = floor(i/perRow)`; set `anchoredPosition` and
   `localScale`. **CAUTION:** `RectTransform.get_anchoredPosition`/`set_anchoredPosition`/`get_localScale`/
   `set_localScale` return/take `Vector2`/`Vector3` by value — **disassemble each to confirm it's not
   ICF-folded before NativeFunction-calling** (follow §2.1). If a setter is folded, set the backing field
   directly (RectTransform `m_AnchoredPosition` offset — find in dump.cs) via memory writes instead.
3. Lift the party panels (Android `shiftXY`/`compactMain`): pure RectTransform moves, same ICF caveat.
4. Keep it minimal for the PoC — the user explicitly wants rows shown first, tuning later. Hard-code
   perRow=7, maxRows=3, scale=0.9 initially; wire to `ffec-features.json` keys later (Android `LAYOUT`).

**Test:** one battle with ≥8 icons on a character; confirm they wrap into rows without overlap/crash.

### 4B. Mods tab content — clear Privacy, add the iconrows toggle row
**What:** when the Mods (repurposed Privacy) tab is shown, replace the Privacy page content with our mod
list; first/only row = an **"Show all icons"** toggle bound to the `iconrows` flag.

**Android reference:** `ffec-mods.js` lines **7276–7847** (the `mods-tab` module). It: appends a MODS type,
replaces `OptionModalTab.SetText`, intercepts `ActivateContentAsync` to show the Game page, then **builds
rows** by `Instantiate`-ing the Game page's section prefab (`pfb_out_game_option_section_weapon`), setting
texts, and wiring `Command.UI.SwitchButton`. The restart-dialog/stepper/gap-evening parts are polish — skip
for the PoC.

**iOS specifics & cautions:**
- We use the **repurpose-Privacy** model, not the new-type model (new type crashes the tab builder). So:
  don't touch the type array. Instead, when the user activates the Privacy(13) tab, swap in our content.
- **Do NOT hook `ActivateContentAsync` @0x1705C44** the way v13 did — it's async and was on every crashing
  build's path. Route clicks via a SYNCHRONOUS method instead: `OptionModalView.ActivateContent(type)`
  @`0x1708AB4` (void) or `OptionModalPresenter.SetupOptionContent`/`SetupOptionContentView` @`0x1705B7C`.
  Verify behavior with the exception handler before relying on it.
- Relevant classes/offsets already mapped: `OptionModalView.SetupOptionView` @0x1705434 (returns a 24-byte
  struct via X8 — hooking it is OK, but its struct return is why NOT to also do heavy work there);
  `RefreshOptionView` @0x170612C; `OptionModalTab._text`@0x20; `OptionContentType` enum Game=0 … Dungeon=16,
  TrackingAd=13 (highest real = 16, so values ≥17 are "unknown" and crash the builder).
- **Text on rows:** use in-place String mutation or the verified-non-folded `SetText`. Never `set_text`.
- `SwitchButton` = `Command.UI.SwitchButton` (TypeDefIndex 11185) — find `SetState`/`<Start>b__22_0`
  (the toggle callback) RVAs in dump.cs; on toggle, write `{"iconrows": bool}` to `ffec-features.json`.
- This is the **biggest remaining piece** and the most ICF-exposed (Instantiate, GetComponent, set text,
  layout). Budget several careful offline+device passes. Consider a minimal first version: a single static
  label row ("Show all icons: ON") before a real interactive switch.

### 4C. The rest of the mods (later)
The full `ITEMS` list is in `ffec-mods.js` ~7280–7319 (iconrows, bufftimers, atbeven, lbskip, bossskip,
turbo, draw-intro options, stampsheetskip, noticesnew, fastdl, maxdamage). Each has its own module in the
Android script (search by key). Port the same way: find the Android hook targets, map to iOS RVAs via
dump.cs, check ICF, prefer byte patches over method calls where possible.

---

## 5. Quick-start for the next engineer
1. Read this file, then `…\side-session-notes\…\ios-mods-port.md` (running log of every address/finding).
2. Open `drop\ffec-mods.js` (v14) — that's the live baseline; it works. Keep it working.
3. For 4A: disassemble the icon RectTransform setters offline (capstone), confirm non-folded, draft the
   onLeave layout, validate with `bal5.py`, send ONE drop, test in battle, read `ffec-probe.log`.
4. Always keep the `Process.setExceptionHandler` block while iterating; it turns a crash into an address.
5. Never call a method by RVA without checking it isn't an ICF stub (§2.1). That single rule prevents the
   crash class that cost this project most of its budget.
