# FF7EC iOS — resume IPA + de-protection handoff (2026-11-14)

> **THIS IS THE COMPREHENSIVE DOC (updated 2026-11-17).** Parts 1–2 and the toolkit (3.0–3.3, 3.10, 3.11) are the
> foundation. **Part 3's planning sub-sections 3.4–3.9 are DONE** — how every shipped mod actually works is now in
> **PART 4 (shipped mods)**; running/assembling in **PART A**; iOS lessons in **PART B**; and **PART D (open items)**
> covers Draw Intro's title-screen-reliability work, the native **watchdog** (`ffec_hb`/`ffec_wd_dump` stall-dump tool
> + findings), and co-op. `ff7ec-ios-mods-handoff-2026-11-15.md` was folded into this file; where anything differs, the
> later dated note wins.
>
> **Current baseline:** `drop/ffec-mods.js` = all 10 mods + Draw Intro + the watchdog heartbeat + **`ffec-reflect` (the
> `ffecR` reflection mini-bridge, PART F)**. The 10 user-confirmed mods: Mods tab, Show-all-icons, Countdown timers,
> Even ATB, Battle Turbo, LB/Enemy-Skill skip, Fight-on-the-phone (Max Damage), Stamp-sheet skip, Notices, Fast
> downloads. **Draw Intro NO LONGER needs the party-screen warm-up** — the loader MethodInfo is now built at startup via
> `ffecR` (VALIDATED on-device 2026-11-17, 4 cold draws; PART F). **Co-op fights now RUN on iOS both directions** (host
> runs the fight + command relay, built on `ffecR`) — **PART D 3.2a–3.2f**; 3.2f is the fight port, open blocker is the
> guest-kill freeze, currently paused on a Reunion account lockout.
>
> **NEW 2026-11-17 — read PART F first for mod development.** `ffecR` is the iOS answer to frida-il2cpp-bridge (which
> can't bootstrap here: every `il2cpp_*` export is stripped). It gives generics / reflection / object construction from
> managed-BCL primitives, so new mods port from Android/PC without harvesting MethodInfos from the running game. PART F
> also covers the **untethered end-user ship build** (`build_ship_ipa.py`): IPA + on-device JIT, no PC.


For any session that needs to **drive the `FF7EC-resume` build** (read live metadata, run scripts) or that
wants to know **what's been tried against the anti-tamper**. Written because the mods-port session couldn't
drive the build blind — its exact connect path and monitor handling live here. Companion docs:
`ff7ec-ios-removal-handoff.md` (same folder) and memory notes `ff7ec-ios-boot-crack`, `ff7ec-ios-monitor-spawn`,
`ff7ec-ios-jit-route`, `ff7ec-check-known-walls`.

Device: iPad13,11 (M1/arm64), iOS 17.6.1, **non-jailbroken**, free-cert sideload (Sideloadly). All offsets are
UnityFramework-relative on the pristine binary (file offset == vaddr for the thin arm64 slice).

---

## PART 1 — Driving the resume IPA (no rebuild needed)

### What the build is
`C:\Ever Crisis\ff7ec-ios-build\FF7EC-resume-unsigned.ipa` (~1.27 GB). Inside:
- **patch2 UnityFramework** — 2 static NOPs beat the boot checks (offsets `0xacd0b0c`, `0x887bbdc`; NOP = `1f2003d5`).
- **`libffecmods.dylib`** = the combo4 wrapper (`diag/ffec_wrapper_resume.c`): thread-SUSPENDS the 2–3 native
  integrity-monitor threads at +12s (before they fire the ~32s kill), blocks boot `exit` via DYLD_INTERPOSE,
  and `dlopen`s the Frida gadget at +15s. Plus three EXPORTED control functions (below).
- **FridaGadget.dylib + listen.config** → gadget in **LISTEN mode** on `127.0.0.1:27042`.
Rebuild (only if source changes): `diag/build_probe.sh ffec_wrapper_resume.c libffecmods-resume.dylib` (WSL
clang, SDK `/root/ios-sdk/iPhoneOS16.5.sdk`) then `python diag/build_resume_ipa.py`.

### Prereqs to drive it
1. Install the IPA via Sideloadly; **launch it under StikDebug JIT** (the gadget needs JIT, or it grey-crashes).
2. Let the game reach the **title (~20s+)** so the monitors are frozen and the gadget is listening.
3. On the PC, one background process: `pymobiledevice3 usbmux forward 27042 27042`.
   (Frida's USB backend is broken on this Windows box — connect as a REMOTE SOCKET, not `frida -U`.)

### Connect + run a script
Use `diag/frun.py <script.js> [seconds]` — it does:
`frida.get_device_manager().add_remote_device("127.0.0.1:27042")` → `enumerate_processes()` (retry ~10×) →
`attach(procs[0].pid)` → `create_script(src)` → stream `send()`/console.log. Scripts use `send("...")` to report.
No reinstall needed to load/reload scripts while the game runs.

### The exported control functions (call from Frida)
Resolve them with **`enumerateSymbols`**, NOT `Module.getExportByName` — lld emitted them into LC_SYMTAB, not the
exports trie, so `getExportByName` returns null. Helper:
```js
function sym(name){ const m=Process.getModuleByName('libffecmods.dylib');
  for(const s of m.enumerateSymbols()) if(s.name===name) return s.address; return null; }
```
(Fallback offsets from module base if ever needed: `ffec_list_frozen`=+0x4000, `ffec_resume_frozen`=+0x41cc.)
- `ffec_list_frozen()` → `int` : count of currently-frozen monitor threads (logs their tids to Documents/ffwrap.log).
- `ffec_resume_frozen(idx)` → `uint64` tid : thread_resume the idx-th frozen monitor.
- `ffec_refreeze(idx)` → `uint64` tid : thread_suspend it again.
NativeFunction sigs: `new NativeFunction(sym('ffec_resume_frozen'),'uint64',['int'])`, etc.

### The RESUME-WINDOW — how to read live metadata (the dev-time unblock)
Monitors frozen → game stable but metadata reads DEADLOCK. Monitors running → metadata reads WORK but the
game is killed ~20s later. So open a SHORT window:
```
resume all frozen  →  read the metadata you need  →  refreeze all   (keep the whole window < ~10s)
```
Re-freezing fast aborts the monitor's detection pass before it poisons/kills — proven to survive 32s+.
For a large enumeration, CHUNK it across several short windows. Reference script: scratchpad `ffec-window.js`.

Metadata read recipe (H1-confirmed — `readUtf8String` works while monitors run):
```js
const uf = Process.getModuleByName('UnityFramework');
const table = uf.base.add(0xc2924e8).readPointer();        // s_TypeInfoTable (static ptr RVA 0xc2924e8)
const cls   = table.add(i*8).readPointer();                // Il2CppClass*
const name  = cls.add(0x10).readPointer();                 // class name char* (readPointer is SAFE)
// RANGE-GUARD before reading as a string (blind deref of garbage HANGS):
if (Process.findRangeByAddress(name)) { const s = name.readUtf8String(); }
```
Method resolution (name-free, from the mods adapter): walk `class.methods[]` @ +0x98, match
`MethodInfo.methodPointer` (@+0x0) == `base+codeRVA`; `runtime_invoke` = `NativeFunction(methodPointer)(args…, MethodInfo)`.

### RULES — do not break these
- **Do NOT modify the IPA or UnityFramework bytes.** The anti-tamper is beaten by the EXACT combo4 mechanism;
  any new `__text` edit re-arms the monitor (it hashes code). Add behavior via the gadget SCRIPT, not patches.
- **Never leave monitors resumed > ~15s** — the kill fires ~20s after resume. Always refreeze.
- **Range-guard every il2cpp pointer** before deref; unguarded bad pointers HANG (not throw).
- Do NOT register Mach exception ports / HW breakpoints in a script — they clash with StikDebug's debugger.
- The shipped mods run through the gadget script; the resume-window is DEV-ONLY and does not change shipped-mod behavior or runtime performance.

---

## PART 2 — De-protection effort: what works and what doesn't

**The protection = Arxan / Digital.ai Application Protection** (same product that protects Pokémon GO). A MESH of
small guards (checksum, repair, anti-debug, damage, notification, state) injected post-build, interleaved through
the binary — control-flow flattening + opaque predicates + junk code (`eor x6,x6,x7; eor x6,x6,x7; mov x7,x7`),
NOT code virtualization (the "VM interpreter" earlier notes mention is really the CFF dispatcher). Guards checksum
other guards; there is NO separable wrapper and NO single unpack stub. Removal is a network-wide problem.

### WORKS
- **combo4 (the shipping foundation):** patch2 (2 static NOPs beat boot checks #1/#2) + **thread-SUSPEND** the
  2–3 monitor threads at +12s (frozen guards can't checksum or kill — this is why it beats the mesh) + Frida
  gadget under StikDebug JIT. Boots, connects to the Reawakened private server, plays, mods run. This is the CEILING.
- **Resume-window** (dev-time live metadata) — see Part 1. H1 confirmed: the deadlock is the SUSPEND, not the region.
- **JIT** via StikDebug 3.2.2 + StosVPN + iLoader-placed pairing → Frida Interceptor.attach/replace both run on-device.

### DEAD ENDS — do not retry
- **pthread_create interpose** to find/stop the monitor spawn → `dlsym(RTLD_NEXT or explicit handle)` returns OUR
  interposer → infinite recursion → grey crash. (Cost us 2 device cycles; it was already in boot-crack note (6).)
- **Remove the monitor spawn** (NOP `blr` at UF+0xacd8664) → boots to an EARLY grey screen and HANGS. The monitor
  thread does load-bearing early init; it's boot-coupled, can't be deleted.
- **Resume a frozen monitor and leave it running** → lethal kill ~20s later (tested idx 0 AND idx 1 — both monitors).
- **Hook the kill convergence helper** (`Interceptor.replace` UF+0xaadebb4) → killhits=0, still died ~20s. The kill
  is the decoupled "zero-registers-jump-to-null" corruption, NOT a call through that helper — so it isn't hookable
  as a function.
- **Static NOP the kill** → detected (self-hash + decoupled detection fires it anyway).
- **Blanket init removal** (repoint the 512 `__mod_init_func` thunks to `ret`) → instant crash (legit engine init
  virtualized together with protection).
- **HW-breakpoint route** beats boot check #2 on a PRISTINE binary (no __text edit, monitor dormant) — but its Mach
  exception port CLASHES with StikDebug's JIT debugger, so it can't be combined with the Frida gadget.
- **frida-il2cpp-bridge** cannot bootstrap: iOS UnityFramework has EVERY `il2cpp_*` export STRIPPED (1 export total,
  `_CRIWARE98F02F7C`). Needs ~30 API RVAs fed to `Il2Cpp.$config.exports`; recovery dead-ended (Il2CppInspector-Redux
  apis=0 because it's export-based; Android cross-match 0 hits; only capstone signature-scanning left). The static
  addressMap adapter (name-free, typeDefIndex/RVA from dump.cs/script.json) is the working substitute.
- **Hooking the detection CRC** (UF+0xaafa110) to defeat the kill → research-grade: it's obfuscated and compares a
  computed hash against an unknown expected value elsewhere, behind the guard mesh. Not attempted beyond analysis.

### NOT POSSIBLE
- **Rebuild / replace UnityFramework without Arxan.** il2cpp AOT is one-way (no recoverable compilable C#); Il2CppDumper
  gives a structural skeleton only (no method bodies). Android is also il2cpp (no shipped managed DLLs) and its native
  `.so` is wrong-platform (ELF/JNI vs Mach-O/ObjC). No pre-Arxan iOS build exists. The only copy of the game logic is
  the Arxan-fused binary — which is why the architecture is "manage the running binary," not "replace it."

### Why Android fell but iOS is harder
Android's protection was in a SEPARABLE managed layer (classes8.dex / EntryApplication) the native hash didn't cover —
edit that layer, done. iOS has no separable layer: il2cpp AOT-compiles the C# INTO the hashed native binary and Arxan's
mesh is woven through it. Same arch (arm64), incompatible binaries. So the Android win does not transfer.

---

## KEY OFFSETS (UnityFramework-relative, pristine)
- Monitor spawn chain: constructor `UF+0xacd8668` → helper `UF+0xaabdcbc` → pthread_create call `UF+0xaabb508`
  → monitor start_routine `UF+0xab07e90`.
- Kill band (suspend targets): `[0xaaf0000, 0xac80000)`. Kill loop convergence `UF+0xac6eff0`; kill `blr` `UF+0xac6efac`;
  kill helper `UF+0xaadebb4` (0 direct call sites). Hash/CRC check `UF+0xaafa110`.
- Boot check #1 `0xacd0b0c`, check #2 `0x887bbdc` (NOP = `1f2003d5`; pristine bytes `a6b0f797` / `00013fd6`).
- `s_TypeInfoTable` static ptr RVA `0xc2924e8`. il2cpp managed methods end ~VA `0x75dd0c0` (everything above is native Arxan).

## FILES
- Build: `C:\Ever Crisis\ff7ec-ios-build\FF7EC-resume-unsigned.ipa`; source `diag/ffec_wrapper_resume.c`;
  builder `diag/build_resume_ipa.py`; compile `diag/build_probe.sh`; pristine UF `diag/out/UnityFramework-pristine`.
- Live scripts (scratchpad): `ffec-list2.js` (resolve+list), `ffec-window.js` (resume→read→refreeze), `frun.py` (runner).
- Device log: app `Documents/ffwrap.log` (user exports to `C:\Ever Crisis\`). Mods: `Frameworks/ffec-gadget.js`.

---

## PART 3 — iOS MOD TOOLKIT + porting the Android mods (the real work)

Goal: bring the **Android mod set** to iOS — an in-game **"Mods" tab** in the Options modal with ~19 toggles
(incl. a battle-speed stepper) + the QoL/visual mods behind them. Everything runs through the gadget script
(`ffec-mods.js`), loaded live via `frun.py`; the shipped gadget loads it ONCE at boot. NO binary patches for
mods (beats anti-tamper) — the only byte patches used are the buff-icon show-all ones, which the monitor doesn't
cover at the frozen stage. Work in `C:\Ever Crisis\ff7ec-ios-build`. All offsets UnityFramework-relative.

**CONFIRMED so far (build on these):** the name adapter + static-call fix (3.1a) resolve and call any il2cpp UI
method by name; GetComponent-by-name + `sstr`/`instN` manipulate the live UI; **duplicating the Battle page and
pointing its ScrollRect at the duplicate (`set_content` 0x729d6fc) gives a real scrollable page with toggle rows on
iOS**; the buff/debuff icon mod (3.5) ships. The menu approach to follow is the Android one — a NEW "Mods" tab with
the Battle page duplicated onto it (3.6) — which is what keeps it scrollable AND overlay-free.

### 3.0 Live-test loop (same foundation as Part 1)
- Keep `pymobiledevice3 usbmux forward 27042 27042` running in background. Game at title under StikDebug JIT.
- Edit `diag/<name>-logic.js` → assemble a drop (adapter + map + logic) → `python -I bal5.py drop/X.js` (bracket check)
  → `python -I -u diag/frun.py drop/X.js <seconds>` (background; `-u` streams console.log). 500–600s windows so
  re-attaches/retries are safe. **Only ONE frun attached at a time** — `TaskStop` the prior before relaunching
  (two attaches conflict on the single gadget session). Logs also go to device `Documents/ffec/ffec-*.log`.
- Assemble pattern (bash):
  `{ cat diag/ffec-adapter.js; printf '\nvar __MAP='; cat diag/<map>.json; printf ';\n'; cat diag/<logic>.js; } > drop/X.js`

### 3.1 The name-based il2cpp adapter — `diag/ffec-adapter.js`  (THE core tool)
Why it exists: all `il2cpp_*` exports are stripped, so frida-il2cpp-bridge can't bootstrap (Part 2). This adapter
resolves classes/methods/fields **by name** from an offline map + static struct offsets. 100% static — no runtime
name reads, no resume-window — so it's shippable. API mirrors the bridge for easy Android→iOS porting.
```js
var il2 = makeIl2(base, __MAP);                       // base = UnityFramework module base
var C   = il2.cls('Namespace.ClassName');             // -> Cls
C.klass();                                            // Il2CppClass* (table[idx], table @ base+0xc2924e8)
var m   = C.method('MethodName', argc);               // argc REQUIRED if overloaded (else ambiguous throw)
m.call(selfOrNULL, arg0, arg1, ...);                  // non-generic, NULL MethodInfo (pre-inited methods)
m.callMI(klass, self, ...args);                       // same but passes the real MethodInfo* (rare)
m.hook({onEnter,onLeave});  m.addr;  m.fn();           // Interceptor / raw NativeFunction
C.get(self,'field');  C.set(self,'field',val);  C.fieldOff('field');
il2.str("text");                                      // BROKEN past 1 char — see 3.1a. Use the this-less sstr() helper.
il2.readStr(ptr);                                     // managed String -> JS (len@0x10, UTF16@0x14)
il2.classOf(obj);                                     // obj.klass @ +0x0
```
Static offsets baked in: `TBL_RVA=0xc2924e8` (s_TypeInfoTable), `klass.methods@0x98`, `MethodInfo{ptr@0x0,
name@0x18, klass@0x20, pcount@0x52}`, `klass.name@0x10`, String `{len@0x10, chars@0x14}`.
C#→Frida type map handles Vector2/3/4/Color/Quaternion as HFA float arrays (pass `[x,y]` for a Vector2 arg;
a Vector2 return comes back as `[x,y]`).
**Helper to always use in hot paths:** `function ok(p){return !!p && !p.isNull();}` — NEVER use a region/range
scan (`Process.enumerateRanges`/`readable()`) per-frame; that was the entire buff-icon LAG cause (see 3.5). il2cpp
calls are cheap (~5µs even with monitors frozen); region scans are not.

### 3.1a CRITICAL — calling STATIC il2cpp methods (this unblocks ALL UI work)
The adapter's `m.call(self, ...)` prepends a `this` pointer. That is correct for **instance** methods but **WRONG
for static il2cpp methods** (`String.Concat`, `Object.Instantiate`, `Type.GetTypeFromHandle`): it shifts every arg
by one. Symptom when you hit it: `il2.str` returns only the first character; `Instantiate` aborts. **Fix: call every
static method through a raw `this`-less `NativeFunction` built from `m.addr`.** Proven helpers (copy verbatim):
```js
var S = il2.cls('System.String'), C = il2.cls('System.Char');
var toStrFn = C.method('ToString', 0).fn();                                                 // Char.ToString (instance)
var concatN = new NativeFunction(S.method('Concat', 2).addr, 'pointer', ['pointer','pointer','pointer']); // static
function sstr(j){ var o=null; for(var i=0;i<j.length;i++){ var cell=Memory.alloc(2); cell.writeU16(j.charCodeAt(i));
  var one=toStrFn(cell,NULL); o=o?concatN(o,one,NULL):one; } return o; }                     // USE THIS for every string
var instN = new NativeFunction(il2.cls('UnityEngine.Object').method('Instantiate',2).addr,
  'pointer', ['pointer','pointer','pointer']);                                               // Instantiate(obj,parent)
```
Use `sstr("...")` everywhere a managed `System.String` is needed (labels, GetComponent-by-name) and `instN(prefab,
parent,NULL)` to clone. `deepFind` (subtree walk by name via `GetChild`/`get_childCount`/`get_name`) is the reliable
way to locate a child — `Transform.Find` slash-paths proved unreliable here. GetComponent-by-name (3.3) needs no Type.

### 3.2 Map generation — `diag/make_namemap.py`, `diag/prune_namemap.py`
- `python -I make_namemap.py` parses `dump.cs` (Il2CppDumper output already in the build dir) →
  `ffec-namemap.json`: `name -> {idx, methods{name:[{rva,argc,ret,params}]}, fields{name:{off,type}}}`
  (~38k classes / 222k methods / 92k fields, ~9s). Feed the FULL map to makeIl2 for probing.
- `python -I prune_namemap.py <full.json> <out.json> "Ns.ClassA" "Ns.ClassB" ...` → a tiny per-mod subset to embed
  in a shipped drop (keeps the script small). Existing subsets: `ffec-namemap-frames.json` (buff-icon layout, 6 cls),
  `ffec-namemap-menu.json` (menu, 15 cls: OptionMainContentTrackAd, OptionModalView/Tab, OptionContentType,
  SwitchButton, NumericStepper, Object, GameObject, Component, Transform, RectTransform, Behaviour, TMP_Text,
  TextMeshProUGUI, Type).
- dump.cs RVAs are the ground truth for method addresses; `base.add(rva)` is the function. Fields are instance
  offsets. **Always get offsets from the map, never guess.**

### 3.3 UI call cookbook (RVAs CONFIRMED present in this build; from the menu map)
- `Object.Instantiate(Object, Transform)` **0x7066ea4** (argc2) → clone a prefab under a parent; returns a Transform
  when you pass a Transform. (other overloads: 0x7066d64 argc1, 0x7066f10 argc3 +worldPositionStays bool.)
- `Component.GetComponent(string)` **0x7060d94** → **USE THIS** to fetch a component by type NAME (e.g.
  `"TextMeshProUGUI"`, `"SwitchButton"`). No System.Type needed. `GameObject.GetComponent(string)=0x7062008`.
- `Component.GetComponent(Type)` 0x7060b50 / `GameObject.AddComponent(Type)` — need a System.Type. GetComponent-by-name
  (string) sidesteps GetComponent(Type) entirely. For AddComponent(Type) (and any genuine Type need) the fix is in
  **3.10: HARVEST a live Type via `Object.GetType()` (Route A — VALIDATED on-device).** Do NOT try to manufacture one
  via `GetTypeFromHandle` — the byval_arg offset is a trap on this build and a wrong pointer FREEZES the game (3.10
  Route B). Harvest, don't manufacture.
- `Transform.Find(string)` **0x7071b40** (supports `"a/b/c"` paths), `GetChild(int)=0x7072008`,
  `get_childCount=0x7071900`, `SetParent(Transform,bool)=0x707059c`.
- `RectTransform.set_anchoredPosition(Vector2)` **0x706dfe8** (pass `[x,y]`), `get_anchoredPosition=0x706df40`,
  `set_sizeDelta=0x706e134`, `get_sizeDelta=0x706e08c`.
- `UI.ScrollRect.set_content(RectTransform)` **0x729d6fc** — **THE scroll fix.** A ScrollRect scrolls whatever its
  `m_Content` (@+24) points at; point it at your tall container and it scrolls. `set_vertical(bool)=0x729d71c`.
- `TMP_Text.set_text(string)` **0x6fa02c0** (works on a TextMeshProUGUI instance via the base method).
- `Component.get_transform=0x7060ad0`, `get_gameObject=0x7060b10`; `Object.get_name=...` (readStr it).
- `Command.UI.SwitchButton`: `SetState(bool on, bool immediate)` **0x8f6050**, `get_IsOn=0x8f5eec`,
  `get_Toggle=0x8f5ee4`. **Tap event path (PROVEN):** the lambda `<Start>b__22_0(bool)` at **0x8f63e4** fires on a
  user tap with `a[0]=SwitchButton*`, `a[1]=bool newState`. Hook it once, map `a[0]`→your flag. (This is how the
  single iconrows toggle already works.)
- `Command.UI.NumericStepper` (for a real battle-speed slider later): `Setup(bool,long max,long sel,long min,long
  step, Nullable<long>, bool enable,int digits,bool)` 0x7b31e4, `SetCount(long)=0x7b3b10`, `get_CurrentSelectedCount
  =0x7b30e0`, fields `_selectedCount@256`, `_maxCount@152`, `_upButton@24/_downButton@32`, `_selectedCountText@40`.

> **3.4–3.9 are the ORIGINAL PLAN and are now DONE.** Kept for background/detail. For how each shipped mod actually
> works (addresses, final mechanisms), read **PART 4** below. Notably the final Mods tab did NOT duplicate the Battle
> page — it shows the **Game page** with its sections hidden and clones `pfb_out_game_option_section_weapon` per row
> (see PART 4), and the 19th item count became 10 mods + draw intro.

### 3.4 The "Mods" tab + flag store — `diag/ffec-mods-body.js` (Modules 1 & 3, WORKING)
- **Tab (Module 1, `installTab`):** TARGET (the Android method, 3.6) = create a **new** "Mods" tab below Chat-Settings
  and duplicate the Battle page onto it — a new game-owned tab has correct lifecycle, so no overlay. Mirror the
  new-tab creation in the Android `ffec-mods.js`. An earlier in-place relabel path also exists: hook
  `OptionModalTab.SetText`-ish at **0x170140c**; when `type==PRIVACY(13)` rewrite its TMP string to `"Mods"` (offsets
  `TOFF={tabText:0x20, mText:0xd0, strLen:0x10, strChars:0x14, backingDirty:0xd8, propsChanged:0x368}`). Use it only as
  a fallback if the new-tab creation genuinely can't be reproduced on iOS — relabelling a live tab and swapping its
  page in place is what caused content to bleed across tabs.
- **Flag store:** `Documents/ffec/ffec-features.json` (Android keys). `flag(k,d)` reads (`!==false` convention);
  `writeFlag(k,v)` persists (takes effect next launch for boot-time mods; live for anything re-read each frame).
- **Toggle bind (Module 3, `installMenuBind`):** hook `OptionMainContentTrackAd.SetupInternal`-area setup at
  **0x1731268** → the page's switch is at `page+0x80` (OFF_TRACKADBTN). Hook SW_TOGGLE **0x8f63e4** → if
  `a[0]==thatSwitch`, `writeFlag('iconrows', a[1]&1)`. This is the pattern to generalize into a switch→flag MAP.

### 3.5 DONE mod — buff/debuff icon layout (ships in `drop/ffec-mods.js`)
- **Show-all byte patches** `ICON_PATCHES` (UF-rel): `[0xfb75f0→C003 5FD6 (ret)]`, `[0xfb34f0→...]`, `[0xfb34f4→...]`
  (guarded: only patch if bytes match expected orig OR already-patched). Safe at frozen stage.
- **Layout:** hook `CharacterStatusEffectIconPresenter.UpdateIconsActive`; classify each presenter by its
  `pfb_ui_battle_*` panel ancestor (main/friend1/friend2/boss/mini → mini_main/mini1/mini2); grid its icons with
  per-panel-type params `LPT` (fixed base `[gridx+col*step, rowdir*row*step]`, step 34, perRow 7); `compactMain`
  shrinks the main CharacterInfoRoot to friend size + reflows children relative to their own pivot (idempotent
  guard: skip if frame height already < ORIG_H-8); lift each panel to an ABSOLUTE settled base (not relative — slide-in
  + re-attach compounding bug). Final tuned LPT values are in the shared note `ios-mods-port.md` and in
  `diag/ffec-framelift-logic.js` / baked into `diag/ffec-mods-body.js`.
- **LESSONS (don't relearn):** canvas ratio ≈ **0.5 px→canvas-unit both axes** (NOT 0.703). Panels **slide in from
  left** at battle start — read anchoredPosition only AFTER settle, or use hardcoded settled bases. Lifting
  `CharacterInfoRoot` (not the whole status root) keeps the ability bar put. Current settled bases are **iPad-specific**
  (friend -14/478/268, mini -122 +58/268/478, CharacterInfoRoot -8, phase_target 0/20, ORIG_H 136) → for iPhone ship,
  capture settled values at runtime instead. Boss + cutscene-mini frames are DONE, user said don't touch.

### 3.6 THE MENU APPROACH — duplicate the Battle page (proven on Android; scroll proven on iOS)
**The Android method that works (replicate this):** don't build a custom page and don't repurpose a live tab in place.
Instead (1) **hide** the Privacy/track-ad tab, (2) **create a NEW tab** below the Chat-Settings tab and name it
**"Mods"**, (3) **duplicate the Battle tab/page onto that new Mods tab**. Result on Android: a fully **scrollable**
page with **toggle rows and NO overlay**. The new, game-owned tab is what gives correct lifecycle — so it does not
bleed over other tabs. Read the exact new-tab creation in the Android reference `ffec-mods.js` and mirror it.

**iOS building block — PROVEN on device:** the Battle page already carries a working scroll container
(`ContentSizeFitter` + `VerticalLayoutGroup` under a `ScrollRect`). So:
- Capture a detached template when `OptionMainContentBattle.SetupInternal` fires:
  `battleTpl = instN1(battlePageTransform, NULL)` where `instN1 = NativeFunction(base.add(0x7066d64),'pointer',
  ['pointer','pointer'])` (Instantiate(Object), this-less). The clone persists as a template.
- Duplicate it onto the Mods tab's content slot: `clone = instN(battleTpl, slot, NULL)`.
- **Make it scroll:** point the tab's `ScrollRect` at the clone — `set_content(0x729d6fc)(sr, clone, NULL)` after
  finding the ScrollRect up-chain (`GetComponent(string)` for `"ScrollRect"`). **This is what made it scroll on iOS.**

Battle page structure (from the probe, for Stage B): page `pfb_out_game_option_main_content_battle(Clone)` →
`Content` (CSF+VLG) → section cells `pfb_out_game_option_section_battle_auto_cell` (VLG+LayoutElement), each holding a
`pfb_out_game_option_parts_section_title` + rows `pfb_out_game_option_parts_section_content > Content >
pfb_out_game_title_label_b` (children `TitleText`, `Line`) + `SectionDescription` + a sibling
`pfb_out_game_toggle_switch_button`. Ancestors: page < Content < Viewport(`RectMask2D`) < ScrollView(`ScrollRect`).

**Stage B (next):** on the duplicated Battle page, clear Battle's own rows and build our 19 mod rows + section
headers into its `Content`: clone `pfb_out_game_title_label_b` per item with `instN`, label `TitleText` via
`GetComponent(string)"TextMeshProUGUI"` → `set_text(sstr(label))`, set each switch via `SwitchButton.SetState`, and
route taps through the SW_TOGGLE lambda `0x8f63e4` (a[0]=SwitchButton, a[1]=bool) into the flag store. Clone
`pfb_out_game_option_parts_section_title` for the grouped section headers. Turbo = a cycle row (x1→x2→x3,
relabel itself); a real battle-speed stepper can be cloned from the Sounds menu's `NumericStepper` (RVAs in 3.3).
Because the rows live in the duplicated page under its own CSF+VLG, scrolling and alignment come for free — lean on
the layout group rather than positioning rows by hand.

### 3.7 THE 19 MODS to port (Android `ffec-mods.js` ITEMS, lines ~7280-7319 — the spec)
Menu writes a flag per item; each backing mod reads its flag. Only **iconrows** is live on iOS so far. Keys/labels/behavior:
1. `iconrows` Show all buff/debuff icons — DONE (3.5).
2. `bufftimers` Countdown timers on icons (sub of iconrows) — NEXT. Draw seconds on each icon in its last ~9s.
3. `atbeven` Even ATB segments — equalize ATB gauge segment widths.
4. `lbskip` Limit Break skip button — add a skip button during LB cutscene.
5. `bossskip` Enemy Skill skip button (sub) — skip enemy-skill cutscene.
6. `turbo` Battle speed **stepper x1–x3** — set battle time-scale/speed multiplier.
7. `drawoutfit` / 8. `drawoutfitmix` (mutually exclusive) Draw-intro outfit swap.
9-15. `drawch_cloud`(default on)/`_zack`/`_ysephiroth`/`_sephiroth`/`_angeal`/`_glenn`/`_matt` — Draw-intro swordsman
   (radio group).
16. `stampsheetskip` Skip to the final stamp. 17. `noticesnew` Open only for new notices. 18. `fastdl` Fast downloads.
19. `maxdamage` "Fight on the phone" (unlock phone play / damage cap).
For each: read the Android implementation in `C:\Ever Crisis\ff7ec-ios-build\ffec-mods.js` (the 7847-line Android
reference — same il2cpp classes, so the hook targets translate; resolve each class/method BY NAME with the adapter +
a pruned map, then port the logic). The PC/Reunion mods are a second reference. Android menu used array-injection +
`Object.Instantiate` + `GetComponent<TMP>` — on iOS use GetComponent(string) and the repurposed-tab row-clone (3.6).

### 3.8 FILE INVENTORY (mods)
- Adapter: `diag/ffec-adapter.js`. Map gen: `diag/make_namemap.py`, `diag/prune_namemap.py`; maps
  `diag/ffec-namemap.json` (full), `-frames.json`, `-menu.json`. Bracket check: scratchpad `bal5.py`. Runner: `diag/frun.py`.
- Mod logic: `diag/ffec-mods-body.js` (tab + toggle + layout), `diag/ffec-framelift-logic.js` (layout dev),
  `diag/ffec-battle-clone-logic.js` (**duplicates the Battle page + set_content → PROVEN scroll on iOS; the 3.6
  starting point**), `diag/ffec-battle-probe-logic.js` (Battle page structure probe, read-only),
  `diag/ffec-menu-build-logic.js` (earlier custom-row builder; superseded by the Battle-duplicate approach).
- Assembled drops (what frun runs): `drop/ffec-mods.js` (official: adapter+frames-map+body), `drop/ffec-menu-build.js`,
  `drop/ffec-menu-probe.js`.
- Android/PC references: `ffec-mods.js` (Android, 7847 lines), plus the Reunion/PC mod set.
- Shared design note (READ IT — has all the tuned layout values + lessons): the side-session-notes folder,
  `.../local_40795007-.../ios-mods-port.md`.
- Memory notes: `ff7ec-ios-name-adapter`, `ff7ec-ios-mods-perf-gotcha`, `ff7ec-android-mods-gadget`,
  `ff7ec-ios-jit-route`, `ff7ec-ios-boot-crack`, `ff7ec-check-known-walls`.

### 3.9 Suggested order for the fresh session
1. **Build the Mods tab the Android way (3.6):** create a NEW "Mods" tab below Chat-Settings + duplicate the Battle
   page onto it (read the Android `ffec-mods.js` for the exact new-tab creation). Confirm it scrolls (point its
   ScrollRect at the duplicate via `set_content` 0x729d6fc — proven) and that switching tabs shows NO overlay.
2. **Stage B:** on the duplicated page clear Battle's rows and build our 19 mod rows + section headers + the turbo
   cycle / Sounds-menu stepper (3.6). Lean on the page's CSF+VLG for scroll/alignment; use `sstr`/`instN`/
   GetComponent(string) (3.1a, 3.3).
3. Fold the finished menu into `drop/ffec-mods.js` alongside the tab + layout (one assembled file).
4. Port backing mods cheaply (offline-first, minimal device cycles): `bufftimers` → `atbeven` → `turbo` →
   `lbskip`/`bossskip` → draw-intro group → the rest. Use the Android file as the per-mod blueprint.
5. Before wide ship: replace iPad-specific settled bases with runtime capture (iPhone users).

### 3.10 Getting a `System.Type` for `AddComponent(Type)` — SOLVED (supersedes the 3.3 "open bug")
First, the thing that actually unblocks the menu: **you almost never need this.** The proven path (3.6) *duplicates*
the Battle page, which already carries `ScrollRect` + `RectMask2D` + `ContentSizeFitter` + `VerticalLayoutGroup`.
Cloning an object copies its components, so "build a scroll container from scratch with AddComponent" is a **detour** —
skip it. Reach for `AddComponent(Type)` only to attach a component to an object that genuinely doesn't already have one.

When you do need it: the earlier `Type.GetTypeFromHandle` → NULL was caused by two traps (the byval_arg *offset* was fine
at 0x20). The real fix is to stop *manufacturing* a Type and start *harvesting* one.

**Why the old attempt returned NULL — two traps, both in play:**
1. **Static-call `this`-prepend (the main one).** `Type.GetTypeFromHandle` is **static**. Calling it via `m.call(...)`
   prepends a `this` and shifts every arg (exactly the 3.1a bug): the handle lands in the MethodInfo slot and the real
   handle slot gets `this` → null handle → null Type. It MUST go through a this-less NativeFunction from `m.addr`.
2. **Wrong handle value.** `RuntimeTypeHandle.value` must be the **address of** the class's embedded `byval_arg`
   (`klass.add(BYVAL_OFF)`), NOT `klass.add(BYVAL_OFF).readPointer()` (that's `byval_arg.data`, the class self-pointer;
   passing it gives a bogus Il2CppType → null/crash).

**Route A — HARVEST a live Type (bulletproof; default to this). VALIDATED on-device 2026-11-14:** `Object.GetType()` on
a live Transform returned a valid non-null `System.Type*` at the frozen-monitor stage with **no freeze**, and that
harvested Type was then **ACCEPTED by `GetComponent(Type)`** (returned the component) — proving the exact Type contract
`AddComponent(Type)` uses. End-to-end validated. Never synthesize; reuse a Type the runtime already made. Every standard UI component you'd want (ScrollRect, RectMask2D, ContentSizeFitter, VerticalLayoutGroup, Image, …)
exists live on the Battle page. Grab an instance, call `System.Object.GetType()` on it (an **instance** method — `.call
(inst)` is correct, no static trap), cache the `System.Type*`, reuse forever:
```js
var getType = il2.cls('System.Object').method('GetType', 0).fn();   // (this, MethodInfo)
var typeCache = {};
// srInst = a live ScrollRect, e.g. GetComponent(string)"ScrollRect" up-chain from the Battle page
typeCache['ScrollRect'] = getType(srInst, NULL);                    // System.Type* — valid, cache it
// later, on any GameObject (resolve AddComponent BY NAME, don't hardcode an RVA):
var addComp = il2.cls('UnityEngine.GameObject').method('AddComponent', 1);
new NativeFunction(addComp.addr,'pointer',['pointer','pointer','pointer'])(targetGO, typeCache['ScrollRect'], NULL);
```
Build the cache once by walking the Battle-page subtree, `GetComponent(string)`-ing each type name you care about, then
`GetType` + store. That turns "no System.Type" into a one-time harvest.

**Route B — `GetTypeFromHandle` — DISCOURAGED; the self-pointer scan is a TRAP (froze the game 2026-11-14).** Do NOT
locate `byval_arg` by scanning the Il2CppClass for a qword == klass. In THIS il2cpp build `byval_arg.data` is NOT the
klass pointer (it holds a metadata type handle), so the scan's first self-pointer is `castClass`/`element_class` (hit at
**0x40**), not `byval_arg`. Feeding that wrong pointer to `GetTypeFromHandle` **faulted inside il2cpp while holding the
reflection lock → deadlocked the whole game** (audio kept running; `access violation accessing 0x28`). If you ever truly
need `GetTypeFromHandle`, get `byval_arg`'s offset from the Il2CppClass layout for this exact metadata version and
VALIDATE it against a known type before the call — never a blind scan. Easier: **just use Route A** (it returns the same
`System.Type` with no offset hunting and no freeze risk).

**Route C — `Type.GetType(assemblyQualifiedName)` (fussy fallback).** Static too (this-less NF), takes a `System.String`
via `sstr`: `getTypeStr(sstr("UnityEngine.UI.ScrollRect, UnityEngine.UI"), NULL)`. Returns null on the slightest name
mismatch — use only if A and B are unavailable.

### 3.11 Design method — how NOT to go in circles
Durable habits that keep a fresh session from thrashing (most were learned the hard way here):
- **Clone, don't construct.** Duplicate an existing game object that already has the structure/components you want (3.6
  Battle-page duplicate) instead of building hierarchies and adding components by hand. The game's prefabs are correct,
  lifecycle-managed, and free.
- **Harvest, don't manufacture.** Need a `System.Type`, a prefab, a material, a style? Find a live one and reuse it
  (3.10 Route A) before synthesizing it from metadata.
- **NULL / abort from a native call → suspect the calling convention FIRST.** The #1 recurring failure on this target is
  the static-vs-instance `this`-prepend (3.1a): static il2cpp methods MUST go through a this-less `NativeFunction` from
  `m.addr`, never `m.call`. Check that before you blame an offset or the game.
- **Resolve + verify offline before spending a device cycle.** Confirm every class/method/field exists in `dump.cs`
  (RVA, argc, declaring class) and prune a per-mod map first. A device run should test *behavior*, not *whether the
  symbol exists*.
- **One variable per device cycle.** Install + JIT + title is expensive. Change one thing, log decisively (counts /
  addresses, not vibes), read the log, then change the next. Resist stacking three speculative fixes into one run.
- **Lean on the engine's layout, not hand-positioning.** Rows under a `ContentSizeFitter` + `VerticalLayoutGroup` lay
  themselves out; scrolling comes from pointing `ScrollRect.content` (0x729d6fc) at your container. Don't compute row Y
  by hand when a layout group will.
- **Hook timing = build-then-read.** UI content is populated during setup, so read/modify on the setup method's
  **`onLeave`** (page already built), not `onEnter`. (The onEnter→onLeave TrackAd-hide fix is one instance of this.)
- **Never touch UnityFramework bytes for a mod.** Mods live in the gadget script. The only sanctioned byte patches are
  the buff-icon show-all ones (3.5), safe only because the monitor is frozen; any other `__text` edit re-arms the
  anti-tamper.
- **One `frun` attached at a time** (3.0); range-guard every il2cpp pointer; cheap null-checks only in hot paths, never
  per-frame region scans (3.1 / the 3.5 lag lesson).


---

# ===== MODS: the full picture (folded in from the 2026-11-15 mods handoff, current to 2026-11-17) =====

Everything below documents the actual SHIPPED mods and the open work. It supersedes Part 3's plan (3.4-3.9) where they
differ. The toolkit in Part 3 (the name adapter 3.1, static-call fix 3.1a, UI cookbook 3.3, Type harvest 3.10, design
method 3.11) is still the foundation every mod is built on.

## PART A — Running & assembling the mods (the live loop)

- The installed IPA is the **listen-mode resume build**: mods run only while a PC session is attached. Every game
  relaunch drops them; reattach after reaching the title.
- WSL cannot reach the Windows-side usbmux forward on 127.0.0.1:27042. Run Frida through **Windows Python**
  (frida 17.22.2 is installed there):
  `cd "/mnt/c/Ever Crisis/ff7ec-ios-build"; py.exe -I -u diag/frun.py drop/ffec-mods.js 3600`
  (run it in the background and log to a file; `pymobiledevice3 usbmux forward 27042 27042` must be running on
  Windows — it was already running as `pymobiledevice3.exe`).
- **One attach at a time.** Stop the previous runner first, in a SEPARATE shell command:
  `for p in $(pgrep -f "fru""n.py"); do kill $p; done`
  (a `pkill -f "frun.py"` in the same command line as the new `frun.py` kills your own shell — exit 144).
- **Stopping the runner unloads every hook.** If the game "freezes", first stop the runner: so far every freeze was the
  game's main thread blocked inside one of OUR hooks, and it recovered the moment the script detached. But a session cut
  off while a thread is inside a hook can leave a hook half-removed; the next attach then fails with
  `unable to intercept function at …` → relaunch the game for a clean process.
- Logs: everything also goes to the device's `Documents/ffec/ffec-*.log`.

### Assembling the official drop
```
{ cat diag/ffec-prelude.js; printf '\n'; cat diag/ffec-adapter.js; printf '\nvar __MAP='; cat diag/ffec-namemap-mods.json; printf ';\n';
  for f in ffec-mods-body ffec-modstab-logic ffec-bufftimers-logic ffec-atbeven-logic ffec-maxdamage-logic \
           ffec-turbo-logic ffec-lbskip-logic ffec-misc-logic ffec-hb-logic ffec-drawoutfit-logic; do cat diag/$f.js; printf '\n'; done; } > drop/ffec-mods.js
```
- **OFFICIAL BASELINE 2026-11-17:** `drop/ffec-mods.js` now includes ALL mods + the watchdog heartbeat
  (`ffec-hb-logic`, no-op off the watchdog build) + Draw Intro (`ffec-drawoutfit-logic`, needs the party warm-up; see
  3.1-UPDATE). ~2003 lines. NO diagnostic modules. The session was left running the `-wd` variant
  (`drop/ffec-mods-wd.js` = baseline + `ffec-drawtrace-diag`) on `FF7EC-watchdog-unsigned.ipa`; both are fine.
- Order matters: `ffec-maxdamage-logic` BEFORE `ffec-turbo-logic` (its BattleSystem.Setup hook must run before turbo's
  solo check). Frida runs listeners in attach order.
- Add `ffec-coop-logic` after `ffec-misc-logic` once co-op is confirmed (it is NOT in `drop/ffec-mods.js` yet; it is in
  `drop/ffec-mods-coopprobe.js` together with the read-only co-op probe).
- `diag/ffec-namemap-mods.json` = pruned map (26 classes) for the adapter; `diag/ffec-namemap.json` = full map for
  lookups. `diag/ffec-prelude.js` defines `globalThis.HOOK.attach/replace` (Frida's `Interceptor.attach` is read-only,
  so it can't be wrapped): a hook that fails is logged and retried once after 1 s instead of stopping every later mod.
  All modules use `HOOK.attach/replace`.

---

## PART 4 — THE SHIPPED MODS (how each one works) — DONE & confirmed on the iPad

| Mod (features.json key) | File | Notes |
|---|---|---|
| **Mods tab** | `diag/ffec-modstab-logic.js` | Android method: Privacy (13) removed from the OptionContentType[] and MODS (100) appended **in place** (same length, no allocation) in `OptionModalView.SetupOptionView` 0x1705434 / `RefreshOptionView` 0x170612c. `OptionModalTab.SetText` 0x170140c replaced for 100 → "Mods". Mods is shown as the **Game page** (presenter told GAME at `ActivateContentAsync` 0x1705c44, `SendLogAsync` 0x1705dec, tab-change lambda 0x170c26c, highlight `OptionLeftContent.Select` 0x1701d10); Game's sections hidden and one clone of `pfb_out_game_option_section_weapon` per mod shown; sub rows lose their title bar; spacing evened to the game's own gap; scroll content grown to fit. 18 switch rows + Battle Turbo stepper. Switch taps: `SwitchButton.<Start>b__22_0` 0x8f63e4 → `Documents/ffec/ffec-features.json`; `writeFeat` calls `globalThis.ffecOnFlag(k,v)` so mods react live. |
| Battle Turbo row | same | Clone of the Sound page's `pfb_out_game_option_section_volume` (NumericStepper, Setup 0x7b31e4 with real MethodInfo). Template from the live Sound page, else the **Sound page prefab** (presenter+0x80 `SerializableDictionary` → `_keyValuePairs`+0x10 → 16-byte entries, key 1 → OptionContentSet+0x10). Label/description right edge aligned to the minus button by measuring the copied row (40 cu). **Never cache the row across Settings windows** (stale pointer → Instantiate fault → soft-lock; fixed). |
| **Show all icons** (`iconrows`) | `diag/ffec-mods-body.js` | The previous session's buff-icon mod; now live: switching off restores the original bytes + stops the layout. Old Privacy relabel/bind modules removed. |
| **Countdown timers** (`bufftimers`) | `diag/ffec-bufftimers-logic.js` | Managed **GCHandle** (`Alloc` 0x744ff90 / `Free` 0x745005c) replaces the bridge's `ref()`; CanvasGroup type harvested via `Object.GetType()`; digits every 200 ms and their fade **every frame** from the `CanvasUpdateRegistry.PerformUpdate` 0x7149f60 pump; icon lists (`_activeIconInfos` +0x108) **re-read every tick** (the game moves pooled icons between panels on a character hop without re-running its layout — that was "Cloud's countdown on Aerith's icon"). |
| **Even ATB** (`atbeven`) | `diag/ffec-atbeven-logic.js` | **No cap** (Android's 10-cap was wrong now: sub-weapons give up to 14). Laid out once per frame from the pump. |
| **Fight on the phone / Max Damage** (`maxdamage`) | `diag/ffec-maxdamage-logic.js` | Android steps 1–5: party param UsesBattleServer +0x9c off (Create 0x1dd2bd8); `ConnectBattleServerAsync` 0x1db783c replaced (finished UniTask); `NextSetupParameter` (static, `BattleSceneBehaviour` klass idx 16105 → static_fields +0xb8) isMulti +0x40 / usesBattleServer +0x42 off; `BattleSystem.Setup` 0xf0a58c a[1..3] = 1,0,0; score `id + (score << 20)` in `PostPvtDamageChallengeBattleEndRequest` (+0x18). Sets `globalThis.ffecLocalFight` so the skips treat it as solo. |
| **Battle Turbo** (`turbo`) | `diag/ffec-turbo-logic.js` | Multiplies `SettingData.timeScaleSetting.timeScales` (Instance 0xdb2eb8 + fight's OverrideSetting) **above index 0** at `ApplyBattleSpeedIndex` 0xf139f8 → only affects the game's fast-forward speed (as the user wants). Defines `globalThis.ffecRealSolo` (Setup a[2] multi flag, mode +0x110, battle id +0x140; also true for `ffecLocalFight`). |
| **LB / Enemy Skill skip** (`lbskip`/`bossskip`) | `diag/ffec-lbskip-logic.js` | Game's skip button (CutsceneSkipperPresenter), race at 6x, last damage numbers replayed (pinned on the boss), skipped LB sounds faded. **Apple arm64 packs stack args**: PlayDamageLabel chainType @sp+0, bool @sp+4 (Android had +8). Works in Max Damage fights too. |
| **Stamp sheet skip** (`stampsheetskip`) | `diag/ffec-misc-logic.js` | Tap while stamping → 100x until the sheet takes taps again. |
| **Notices** (`noticesnew`) | same | Closes the auto-opened notices window when the game says all are read. Needed the **real MethodInfo** for the generic base `ModalBase<int>.Cancel` 0x4864e70 / `get_ModalBackground` 0x48640ec (NULL MI faulted @0x20) — found by walking klass → parent (+0x58), methods (+0x98). **Known bug (Android too), user said leave it:** it closes even when a notice is new (the game's own `IsReadAllAnnouncement` answers true). |
| **Fast downloads** (`fastdl`) | same | `AssetBundleAssetProvider..ctor` 0x11048c8 maxDownloadThread 8→32. **Only works when the mods load at game start** — never takes effect with a late PC attach. |

---

## PART D — Parked / open items

### 3.1-UPDATE (2026-11-17) Draw Intro — further along, still not 100%; GOAL = match Android/PC (no party warm-up)
Current state after the watchdog work: the SWAP mechanism is solid and the white-screen is understood, but reliability
isn't there. **The user's target: the swordsman appears on 100% of draws with NO need to visit the party screen first,
exactly as Android/PC do.** Android/PC achieve it because the Frida il2cpp BRIDGE can (a) build the generic loader's
MethodInfo directly from il2cpp exports and (b) properly AWAIT the load. iOS has neither (exports stripped), so the
current port works around both imperfectly — that's the whole problem.

Two iOS-only gaps cause every remaining symptom:
1. **MethodInfo warm-up.** `LoadAssetWithHandleAsync<T>` is generic-shared (0x3191f84); to call it we need its
   per-T MethodInfo (x4 arg). We HARVEST it from the game's own character/weapon 3D loads (the SHARED hook) — which only
   happen after party select / a fight. Hence "go to party first." The slots UF+0xBE10D28/0xBE10DD0 hold it but are
   empty at cold launch and reading them risked a freeze. → Need a reliable way to obtain the MethodInfo at startup.
2. **No proper await.** We fire `F.load` and try to CATCH the result (at AssetBundle.LoadAsset 0x70120f0 for async, or
   from the returned UniTask r[1] when it completes synchronously/cached). This races: some draws the asset is already
   in memory (sync) and we catch it, some it's async and we catch it at LoadAsset, some we miss → Cloud. Inconsistent.
   → Need to drive/await the load to completion deterministically, or use a synchronous load.

White-screen (now understood, and currently NOT occurring with the latest build): when we DID swap a model, Unity's
player loop sometimes stopped (watchdog: always the same idle `CFRunLoopRun/mach_msg2_trap` — loop stopped, NOT a lock,
process alive). It is NOT caused by the face/eye fix (that was a red herring the user correctly flagged) and NOT by
cache per se. It correlates with the swap itself occasionally failing the cutscene's scene build. A `[dtrace]` module
exists (diag/ffec-drawtrace-diag.js) that hooks Debug.LogException (0x7018b6c) / DebugLogHandler.LogException (0x7021dc0)
and traces GachaCutscene Setup(0x265e64)/SetupInternal(0x266508)/PlayAsync(0x25ed28)/Update(0x25f0e4) — attach it and
reproduce ONE white screen to capture the thrown exception (never captured yet; that is the missing fact).

RECOMMENDED next approach (stop bolting onto the async-catch; match Android/PC properly):
- **Get the MethodInfo at startup without the game's help.** Options, in order of promise: (a) resolve the generic
  method definition + inflate for CharacterAssetData/WeaponAssetData via the runtime's generic machinery reachable
  from il2cpp internal funcs (needs a few RVAs recovered by signature scan — capstone); (b) safely read the two
  usage slots once, guarded, maybe only after first frame; (c) find a NON-generic load wrapper the game exposes.
- **Load synchronously if at all possible.** `AssetBundle.LoadAsset(string, System.Type)` 0x70120f0 is SYNCHRONOUS and
  returns the *AssetData directly — if we can resolve the right AssetBundle + asset name + a harvested System.Type
  (Route A in 3.10), we skip async/await/catch entirely and get 100% determinism. Mapping path→bundle is the work.
- Alternatively, drive the returned `UniTask<IAssetHandle<T>>` to completion (GetResult once Status==Succeeded) instead
  of catching side-channel.
Confirmed facts to reuse: swap writes `_characterWearObject`@0x50 + forces costume check (Setup+0x1ac) → replaces BOTH
default and Murasame Cloud (except Cloud-picked Murasame draws); on SYNC completion `F.load` returns the *AssetData
directly in r[1] (NOT a handle); async delivery is at AssetBundle.LoadAsset 0x70120f0; face fix (30 bones for Zack) is
correct and safe. Files: `diag/ffec-drawoutfit-logic.js` (+ `.v2scan.js` backup), `diag/ffec-drawtrace-diag.js`,
`diag/ffec-drawcatch-diag.js`.

### 3.1 Draw Intro outfit + swordsman — EARLIER analysis (superseded by 3.1-UPDATE above)
`diag/ffec-drawoutfit-logic.js` (+ `.v1.js` backup), probe `diag/ffec-drawprobe-logic.js`.
- Facts: the intro is `GachaCutsceneMainBraver`; its Cloud (`_characterObject` +0x48 = `pfb_ch001_001_cutscene`) and
  Murasame Cloud (`_characterWearObject` +0x50) are **baked prefab fields**, not path lookups. `Setup` 0x265e64; the
  "wear the costume?" check (blr; cmp w0,#1; b.ne) is found at **Setup+0x1ac**. `GachaSceneBehaviour.OnBeginLoad`
  0x2d5744 runs ~2.5 s before Setup.
- Loader: `AssetManager.LoadAssetWithHandleAsync<T>` **shared code 0x3191f84** `(CancellationToken, path, bool, bool,
  MethodInfo in x4)` → `UniTask<IAssetHandle<T>>` (24 bytes, x8). `AssetHandle<T>.Asset` +0x10; `*AssetData.prefab`
  +0x18. Paths: `AssetPathManager.GetCharacter3DAssetPath` 0x6fb01c / `GetWeapon3DAssetPath` 0x6fbde0 (charId,
  costumeId/weaponId). MethodInfo per T: harvested from the game's own calls (x4; character / weapon paths), or the
  metadata-usage slots **UF+0xBE10D28 (character) / UF+0xBE10DD0 (weapon)** — empty at cold launch, filled after party
  select / a fight. Read slots only range-guarded (an unresolved slot is an encoded token; following it HUNG the game).
- What failed: our requests start (return an async source) but the result was never caught — the
  `AssetHandle<T>..ctor` 0x556711c never fired, and **scanning the task object's memory froze the game 3 times**
  (even with an anonymous-rw-only guard). Don't scan memory for it.
- Next idea: catch the result through a game function that receives the loaded asset (e.g. the party code's
  `Party.<>c__DisplayClass6_1.<CreateAsync>b__3(CharacterAssetData)` 0xD81E14 / `<CreateAsync>b__1(WeaponAssetData)`
  0xD81EE0 style callbacks), or drive the game's own code path that loads a costume, instead of reading memory.
- Android also had giant variants (Astral / Unyielding Iron Giant) — not ported.

### 3.1a What would let Draw Intro be worked on without freezes
What we know about the freezes:
- All three Draw Intro freezes happened while the script was reading memory it didn't own: the loader's async task
  object, and a metadata-usage slot that held an unresolved token. Every one cleared the moment the Frida session
  detached. So the game's main thread was blocked waiting on our script, not crashed.
- The likely chain: some thread (often not the main one — the loader and `AssetHandle` hooks can run on worker
  threads) was inside our JS doing a read that blocked. Frida's JS runtime is single-threaded, so the main thread
  queued behind it at the next hook (the per-frame pump) and the game stopped drawing. The read most likely blocked on
  something one of the **suspended monitor threads** holds: a lock, or a page the protector maps in on demand. That
  matches resume-handoff Part 1, H1: "the deadlock is the SUSPEND, not the region" (monitors frozen → metadata reads
  deadlock; monitors running → they work).
- This is an inference. It wasn't proven by a backtrace, because nothing could be captured while frozen. Getting that
  proof is the first item below.

What would remove the block. Ranked by how much it frees up, cheapest first:
1. **A stall watchdog in the wrapper (`libffecmods.dylib`, `diag/ffec_wrapper_resume.c`), native C, not JS.**
   - A background thread checks a heartbeat. The heartbeat is an exported counter the script bumps from the
     per-frame pump.
   - If it doesn't move for about 3 s, the watchdog writes every thread's PC/LR plus a short frame-pointer walk
     (`task_threads` + `thread_get_state(ARM_THREAD_STATE64)`) to `Documents/ffwrap.log`, marking which threads are
     the frozen monitors.
   - That shows exactly which lock or page the blocked thread waits on, and which frozen monitor holds it.
   - It's a wrapper rebuild only: `diag/build_probe.sh` + `diag/build_resume_ipa.py`. No UnityFramework bytes are
     touched, so the RULES still hold.
2. **Freeze the monitors only at a safe point.**
   - Once item 1 names the lock, the wrapper can check each monitor thread's PC after `thread_suspend`.
   - If the PC is inside a lock-holding routine (e.g. the il2cpp metadata or loader lock, or a malloc zone lock),
     resume it for a few ms and suspend again, until it stops outside.
   - Monitors frozen while holding nothing would mean metadata, class names and loader internals could be read
     freely. That makes the async-load result, generic MethodInfos and object scans safe, and Draw Intro becomes
     ordinary work. It also helps every later mod: class names, `ToString`, the full bridge-style API.
3. **More resume-window helpers for dev.** These already exist: `ffec_resume_frozen` / `ffec_refreeze`, keep each
   window under ~10 s.
   - Add one exported call, e.g. `ffec_window(ms)`, that resumes all monitors, sleeps `ms`, then refreezes them
     natively. JS timing can't overrun it, and the script can then do its risky reads inside that window.
   - Fine for probing what the loader task holds once. Not for shipping.
4. **The script-mode IPA** (later list 3.3 #3).
   - Mods load at game start, so the loader's MethodInfo slots are filled by the game's own early loads before any
     draw, which removes the warm-up step.
   - Fast downloads also start working.
   - It doesn't fix the freezes by itself.
5. **Code-side workarounds that need none of the above** (try first if the wrapper isn't rebuilt):
   - Never read unowned memory from hooks that can run on worker threads. Only hook functions that receive the asset
     as an argument (e.g. the party code's `<CreateAsync>b__3(CharacterAssetData)` 0xD81E14 /
     `<CreateAsync>b__1(WeaponAssetData)` 0xD81EE0, or the gacha scene's own weapon-load continuation).
   - Do no `Process.findRangeByAddress` or reads through untrusted pointers inside the per-frame pump.

Recommended order: 1, then 2 (one wrapper rebuild can do both), then retry Draw Intro with item 5's approach. For
items 1–3 the user only has to reinstall the rebuilt IPA via Sideloadly and relaunch it under JIT.

**BUILT 2026-11-15 (item 1 — watchdog):**
- `diag/ffec_wrapper_watchdog.c` = the resume wrapper + heartbeat/watchdog. New exports: `ffec_hb()` (script bumps it
  each frame), `ffec_wd_dump()` (force a dump). Watchdog thread dumps every thread (tid, name, pc/lr/sp/fp UF-rel,
  bounded fp backtrace), flagging `PUMP/STUCK` (the heartbeat thread) and `FROZEN-MONITOR` (g_susp), when the heartbeat
  is silent ≥ 3 s. `STALL_MS`/`WD_POLL_MS` tunable. Uses `vm_read_overwrite` for fault-safe stack reads.
- Build: `bash diag/build_probe.sh ffec_wrapper_watchdog.c libffecmods-watchdog.dylib` then
  `py.exe -I diag/build_watchdog_ipa.py` → **`FF7EC-watchdog-unsigned.ipa`** (1.27 GB, listen mode, built).
- Script side: `diag/ffec-hb-logic.js` resolves `ffec_hb`/`ffec_wd_dump` via `enumerateSymbols` (LC_SYMTAB, not the
  trie) and calls `ffec_hb` from the PerformUpdate pump; `globalThis.ffecWdDump()` forces a dump. No-op on non-watchdog
  builds.
- Repro drop: **`drop/ffec-mods-wd.js`** = all working mods + `ffec-hb-logic` + `ffec-drawoutfit-logic` (the version
  that froze). Install `FF7EC-watchdog-unsigned.ipa` via Sideloadly, launch under JIT, attach this drop, reproduce the
  Draw Intro freeze → `Documents/ffwrap.log` gets the `===== [wd] STALL DUMP =====` with the stuck thread's backtrace.
- Build v2 added `dladdr` symbolication (each frame → `lib+off (symbol)`) + a one-time slid module map. Rebuilt dylib,
  not re-IPA'd (the captured dump was symbolicated offline instead — see below).

**WATCHDOG FINDINGS (2026-11-15/17, `ffwrap.log` from the 05:30 freeze — the first dump, hb=34, is the party-setup
freeze):** overturns the "monitors hold a lock" theory.
- Symbolication trick: iOS slides the dyld shared cache **once per boot**, shared by all processes. So as long as the
  device hasn't rebooted, a dead dump's system addresses resolve by attaching to ANY live process and using
  `Process.findModuleByAddress` / `DebugSymbol.fromAddress` (`drop/symbolicate.js`). UF addresses still differ per
  launch (use `ufrel`).
- **The two FROZEN-MONITOR threads are in `nanosleep → __semwait_signal`** — i.e. just sleeping on a timer, holding no
  lock. **Item 2 (safe-point monitor freeze) is therefore unnecessary and would not help. Do NOT build it.**
- In the party-setup freeze EVERY thread is idle: main/pump thread in `nanosleep`; monitors in `nanosleep`; the
  `AssetGarbageCollectorHelper` / `Job.Worker` / `Background Job.Worker` pool all parked in libdispatch waits (no job
  queued); GC Finalizer / eventfetch waiting. It is a **quiescent main-thread sleep-wait deadlock**: our Draw Intro
  code, running in the per-frame `PerformUpdate` pump, put the main thread into a sleep-wait for an async result that
  can only be delivered by the main loop continuing — which it can't, because it is stuck inside our hook. The culprit
  is our own main-thread work: the async generic loader call and/or the `pollPending` task-memory scan (memory scans on
  this target were already flagged as freezers).
- **Fix = get Draw Intro's heavy work OFF the main-thread pump and stop driving the async loader / scanning memory
  ourselves** (handoff item 5, now the plan — NOT item 2):
  - Remove `pollPending` and every per-frame slot/memory read from `ffec-drawoutfit-logic.js`.
  - Load the chosen costume/sword through the GAME's own async pipeline and catch the finished asset from a function
    the GAME calls with it, so it is naturally sequenced on the main loop. Candidate receivers:
    `Party.<>c__DisplayClass6_1.<CreateAsync>b__3(CharacterAssetData)` **0xD81E14** /
    `<CreateAsync>b__1(WeaponAssetData)` **0xD81EE0** (these fire during the game's own character build — hook to learn
    the shape, then find the gacha intro's equivalent load continuation).
  - Never call `Process.findRangeByAddress` or read unowned pointers from the pump.
- The watchdog + `ffec_hb` + `ffec-hb-logic.js` stay as a permanent safety net for any future deep work (a stall now
  self-dumps a symbolicated thread list). `ffec_wd_dump()` forces one on demand.

### 3.2 Co-op on the device (WORKING) — read 3.2g first, then 3.2a–3.2f
> **STATUS 2026-11-18:** iPad hosting an Android guest works end to end (commit ec27960). See **3.2g**.
> **STATUS 2026-11-17:** lobby + cert solved; the FIGHT port (`ffec-coopfight-logic.js`) is DONE through **Milestone A**
> (host runs the fight) and **B1** (command relay) — confirmed on-device, co-op fights run both directions. **B3** (guest
> fighter) in progress; open blocker is the guest-kill freeze. **It all rides on `ffecR` (PART F).** Jump to **3.2f** for
> the fight work; 3.2a–3.2e are the lobby/cert groundwork. PAUSED on a Reunion account lockout, not a code issue.

#### 3.2a Which server co-op works on
- **Reunion only.** Multi-player co-op (Android phone host + PC guest, tested) runs on **Reunion's** hub/battle servers
  (`b<N>.example.invalid:5139`, e.g. `b7.example.invalid`).
- **Ed's Reawakened (2.134.3 mobile) refuses co-op** (`engine/coop.py`: "matching and co-op stay refused here,
  COOP_REFUSED"). Its battle server only serves solo rooms (Max Damage), and on iOS the `maxdamage` mod already fights
  those locally without a battle server.
- **Original ECReawakened** does "co-op" as a room of one: no parties, so nothing to host.
- So "co-op on iOS" = the iPad joining/hosting rooms on Reunion. Point the iPad at Reunion's API for co-op testing.

#### 3.2b The certificate wall (the thing that was "disabled" on Android/PC)
- The game's battle-server connection (MagicOnion over gRPC, via **YetAnotherHttpHandler**, a Rust/rustls TLS library)
  trusts **only the game's own built-in root**. It ignores the OS trust store, iOS profiles and Android's network
  security config. Installing a CA profile on the iPad will NOT help.
- Reunion's battle servers use a private **"FF7EC Reunion Coop CA"** that clients don't have, so the TLS handshake
  fails.
- On iOS this is exactly the symptom already seen: **"Lobby Creation Error / Failed to create lobby."**
  `api/pvt/room/private/create` → 200, then `BattleServerProxy.JoinRoomAsync` 0xe7871c to `b7.example.invalid:5139`
  fails within 0.1–0.4 s (`BattleServerApiExtensions.OnException` 0xe90088).
- **How each platform got past it:**
  - **PC (Reunion `coop-patch.ps1` / `ffec-co-op.js`):** a 2-byte in-memory patch in
    `BattleServerProxy.CreateInstance` (`xor edx,edx` → `mov dl,1`, i.e. `SkipCertificateVerification = true`).
    Because the proxy is made early, the PC mod then re-creates it (`set_Instance(null)` + `CreateInstance()`) on the
    main thread, at the home screen, on every attach. Without the re-create, the already-built proxy still failed
    with UnknownIssuer.
  - **Android (`reunion-android-mods-handoff/mod-sources/max_damage.js` part 6, HANDOFF.md §6.2):** hooks in the
    native TLS library (`libCysharp.Net.Http.YetAnotherHttpHandler.Native.so`, fixed offsets checked against the first
    instruction words). Two rules:
    - **(a) Skip the check for hosts ending `.example.invalid` only.** The host is learned at `JoinRoomAsync`
      (`a[2]` = host string, `a[3]` = port).
      - `yaha_client_config_skip_certificate_verification(ctx, val)` gets `val` forced to 1.
      - `yaha_build_client(ctx)` calls `skip(ctx, 1)` itself if the game never asked.
      - The build-time skip is the important one: the library loaded at the lobby, so the skip hook alone went in a
        moment late, and the result was UnknownIssuer plus a crash.
    - **(b) Always append ISRG Root X1 (Let's Encrypt) + "FF7EC private server CA" to every client's roots.**
      - Done at `yaha_client_config_add_root_certificates(ctx, StringBuffer*)`, and at `yaha_build_client` if the game
        never called it.
      - `StringBuffer` = `{u8* ptr @0, i32 len @8}`.
      - This is for battle servers with a public cert (a Reawakened DuckDNS host). Reunion itself only needs (a).
      - The PEM strings are in `max_damage.js` (~lines 183 and 209); copy them verbatim.
  - **Not used (FYI):** the trusted cert is also a string literal in `global-metadata.dat` (memory note
    `ff7ec-metadata-decrypt`). A data edit is impossible on iOS anyway, since it would touch the signed bundle.

#### 3.2c iOS cert port — what exists (`diag/ffec-coop-logic.js`)
- iOS links the Rust library **statically into UnityFramework**, so there is no separate module to wait for: the hooks
  can go in at script start.
- Native functions (UF-relative), reached from the P/Invoke stubs in `dump.cs`:
  | Native function | UF offset | P/Invoke stub | Status |
  |---|---|---|---|
  | `yaha_client_config_skip_certificate_verification` | **0x86daedc** | 0x2E0D948 | hooked |
  | `yaha_build_client` | **0x86db310** | 0x2E0D9C4 | hooked |
  | `yaha_client_config_add_root_certificates` | **0x86da944** | 0x2E0D980 | not hooked |
- Managed side, if ever needed:
  - `YetAnotherHttpHandler.set_SkipCertificateVerification(Nullable<bool>)` 0x2E1A39C
  - `set_RootCertificates(string)` 0x2E1A3B8
  - `NativeClientSettings.get_RootCertificates` 0x2E1AAE8 / `get_SkipCertificateVerification` 0x2E1AAC8
  - `BattleServerProxy.CreateInstance` 0xE770F8, `get_Instance` 0xE77030, `CreateSslCredentials` 0xE79CD4
- **Rule (a) is ported** (example-only skip: game call + build time) and logs to `Documents/ffec/ffec-coop.log`:
  - `battle server: joining <host>:<port> (Reunion: certificate check off)`
  - `certificate check off (game call|at client build) for <host>`
- **Rule (b) is NOT ported.** It's only needed for a battle server with a Let's Encrypt cert. If one is ever needed,
  hook 0x86da944 the Android way, but first confirm the `StringBuffer*` argument shape by disassembling the pristine UF
  (capstone).
- **Evidence the skip works on iOS (inferred, not a clean A/B):** after it was added, the later probes and
  `ffec-coophost-logic.js` ran against the live hub (`ConnectSession`, `UpdateParty`, hub writers built on-device; PART
  F calls co-op "proven live"). Those steps need the battle-server TLS to succeed.
  - **To confirm:** create a private lobby with the coop drop attached and look for both the `certificate check off`
    and `joining …example.invalid` lines, plus no "Lobby Creation Error".
- **Timing gotcha (listen-mode builds):** the skip only affects clients built AFTER the script is attached.
  - Attach at the title, before opening any co-op screen. If co-op was opened before attaching, relaunch the game.
  - The PC's proxy re-create trick shouldn't be needed here, because the rule acts at every `yaha_build_client`. If an
    UnknownIssuer still shows after a late attach, that's the reason.
  - The ship (script-mode) build loads at start, so it isn't affected.
- **If the host isn't `*.example.invalid`** (a different Reunion name, or a test server), widen the regex in
  `reunionHost()`. Check the `joining` log line for the real host first. Keep the skip host-scoped: never turn it off
  globally, since Square's original servers' cert is still checked normally.

#### 3.2d Drops
- `drop/ffec-mods-coop.js` = baseline + `ffec-coop-logic` + `ffec-coophost-logic`.
- `drop/ffec-mods-coopdiag.js` = the same + `ffec-coopprobe2-logic` (read-only hub trace: ConnectSession, broadcasts,
  responses, OnUnrecoverable, and our sends' Task state 2 s later).
- `drop/ffec-mods-coopprobe.js` = the older lobby probe (prints the JoinRoom exception text via `Exception.ToString`
  0x7579620).
- To ship: add `ffec-coop-logic` (+ `ffec-coophost-logic` once host works) after `ffec-misc-logic` in the PART A
  assembly. **Not in `drop/ffec-mods.js` yet.**

#### 3.2e Host port — status and what's left (from Android §6.3)
- **Done (step 1, `ffec-coophost-logic.js`):** after `BattleHubClient.UpdateParty` 0xE9929C, it sends the room card
  (`OverwriteRoomCharacter`, id 230109460) and the fighter (`PartyEquipSettingInfo{battleUserId, BattleCharacterInfo[]
  from BattleWork.CreateBattleCharacterInfo}` as `UpdateDebugInfo`, id -1267541849).
  - Both go through `WriteMessageWithResponseAsync<TReq, Nil>`, made with `Type.GetMethod` + `MakeGenericMethod` and run
    on the PerformUpdate pump.
  - Reunion's hub needs both, or a guest's ConnectSession fails with an Internal error.
- **Left, in Android order:**
  1. Host commands out as `AddDebugCommand` (id 1457042912) through the same writer; guests' actions back via
     `OnAddCommands` (receiver 0xE9A2B8).
  2. Fighters from each player's `UpdateParty` (`GetBattleCharacterInfoTupleList` is filled only by a stat-engine
     server).
  3. A real multi-player fight: `SetupUserModels` multi path with `BattleServerProxy` lent; owner per fighter slot via
     `CharacterManager.CreatePlayer(battleUserId, …)`. Without it the guest has no character and the game crashes on any
     enemy death.
  4. Results: build per-player `BattleInput` JSON from `BattleScore` (the game's `ToBattleInput` always fails because of
     the cut-down Protobuf). Send it at fight end as `UpdateDebugInfo`
     `{"coopResult":"Win","party":{…},"players":{"<uid>":{…}}}`.
  5. Retry: turn the fight's battle-server flag back on when the room switches to End.
- **Interplay with the other mods:**
  - `maxdamage` turns `UsesBattleServer`/`isMulti` off **only for the Max Damage Challenge**, so it must not touch co-op
    fights.
  - `turbo` and `lbskip` use `globalThis.ffecRealSolo` to stay off in co-op.
  - Re-check both once a co-op fight actually runs on iOS.
- **Simplest first milestone:** the iPad as a **guest** of a PC/Android host. It needs only the cert rule plus Reunion's
  hub (the host runs the fight). Host mode is the bigger port.

Design (Reunion Android handoff §6): whoever opens the room hosts; the fight runs on the host's engine; commands go
out through the hub (`AddDebugCommand`, sent via the hub's generic writer by method id), guests' come back via
`OnAddCommands`; fighters built from each `UpdateParty` with `BattleWork.CreateBattleCharacterInfo`; results report
`UpdateDebugInfo` JSON; retry fix; certificates.
- iOS state: creating a private lobby showed **"Lobby Creation Error / Failed to create lobby."** The probe showed
  `api/pvt/room/private/create` → 200, then `BattleServerProxy.JoinRoomAsync` 0xe7871c to **`b7.example.invalid:5139`**
  (Reunion's battle server) failing within 0.1–0.4 s (`BattleServerApiExtensions.OnException` 0xe90088). Most likely
  the private "FF7EC Reunion Coop CA" certificate.
- Written, attached, **NOT yet tested**: `diag/ffec-coop-logic.js` part 1 = certificate check off for
  `*.example.invalid` only: native (statically linked Rust, reached from the P/Invoke stubs at 0x2E0D9xx)
  `yaha_client_config_skip_certificate_verification` **UF+0x86daedc** (val forced true) and `yaha_build_client`
  **UF+0x86db310** (skip(ctx,true) first if the game didn't). `add_root_certificates` is UF+0x86da944 (not used yet).
  The probe (`diag/ffec-coopprobe-logic.js`) now prints the first 1500 chars of the exception via the game's own
  `Exception.ToString` 0x7579620.
- Next test: create a private lobby with `drop/ffec-mods-coopprobe.js` attached. If it opens, port the host parts.
- iOS hub client (`Command.Battle.BattleHubClient`) has `AddCommand` 0xe99364 and `UpdateParty` 0xe9929c but, like
  Android, **no `AddDebugCommand` / `UpdateDebugInfo` / `OverwriteRoomCharacter`** → needs the generic
  `WriteMessageWithResponseAsync<TReq,TRes>` with a harvested MethodInfo (e.g. from the game's own `AddCommand`
  call), plus creating managed objects/arrays without il2cpp exports (use managed helpers, e.g.
  `RuntimeHelpers.GetUninitializedObject` / `Array.CreateInstance` with harvested `System.Type`s).

#### 3.2f Host FIGHT port — DONE through B3, on-device (2026-11-17); supersedes the 3.2e "Left" plan
> This is where co-op actually got running. The lobby (3.2a–3.2e) was the prerequisite; this is the in-fight work.
> **Module: `diag/ffec-coopfight-logic.js`. Test drop: `drop/ffec-mods-coopfight.js`** (baseline + `ffec-reflect` +
> `ffec-coop-logic` + `ffec-coophost-logic` + `ffec-coopfight-logic` + `ffec-coopprobe2-logic`). **PAUSED 2026-11-17**
> on a server-side account lockout (see "Testing gotcha" below), not a code blocker.

**Why this was even possible on iOS — it rides entirely on `ffecR` (PART F).** The Android/PC co-op mod is
`frida-il2cpp-bridge` code (`cls().method().invoke()`, `il2cpp_runtime_invoke`, `I.Object`/`I.Array`). iOS strips every
`il2cpp_*` export so the bridge can't bootstrap — the *same* wall that forced the Draw-Intro loader to be harvested from a
party warm-up. `ffecR` (the reflection mini-bridge built to kill that warm-up) is what makes the co-op port tractable:
- **Role detection** needs `BattleServerProxy.get_RoomMembers()` — but it returns an `IReadOnlyReactiveProperty<RoomMember[]>`
  *wrapper*, not the array. Unwrapped with **`ffecR.method(ffecR.typeOf(rp),'get_Value').call(rp)`** (safe to call inline —
  `OnBeginExecute` is the main thread). Without this the role read garbage and the guest wrongly hosted (desync).
- **The relay** builds an `AddCommandRequest` per command with **`ffecR.create(ffecR.type('Command.Battle.AddCommandRequest'))`**
  and sends it via `globalThis.__ffecHubSend` (coophost's generic `WriteMessageWithResponseAsync<TReq,Nil>` writer).
- **`ffecR.generic` / `.typeFromClass` / `.onMain`** are reused throughout. Net: the co-op port is "Android's logic,
  re-expressed through `ffecR`."

**Milestone A — host runs the fight locally (the "stuck at Connecting" fix) — DONE, confirmed both directions.**
Phone-hosted co-op makes the *host* phone the battle server; the host must stop waiting for a real one. Three flips when
we are host (role = first room member == our `battleUserId`):
1. **Scene:** `BattleSceneBehaviour.OnBeginExecute` **0x10d9410** reads the static `NextSetupParameter`
   (BattleSceneBehaviour typeDefIndex **16105** → `Il2CppClass.static_fields @0xb8` → field @0x0 →
   `BattleSceneBehaviour.SetupParameter`: `isMulti @0x40`, `usesBattleServer @0x42`, `damageChallengeBattleId @0x110`).
   If host & `usesBattleServer==1`, write it 0 — **this is the exact flag that hangs the scene at "Connecting".**
2. **`BattleSystem.Setup` 0xf0a58c** `(withLogic a1, isMulti a2, usesBattleServer a3, …13 args)`: host → `withLogic=1,
   usesBattleServer=0` (`isMulti=0` only if `"coophostsolo"`).
3. **`BattleSystem.SetupLogic` 0xf0ad74** `(isMulti a1, usesBattleServer a2, …)`: host → `usesBattleServer=0`.
Role RVAs: proxy `get_Instance` 0xE77030, `get_BattleUserId` 0xE78044, `get_RoomMembers` 0xe78074, `RoomMember.battleUserId @0x10`.
(NB: `get_BattleUserId` logged a value that *looked* off vs the member list — that was only JS Number precision mangling the
printed 64-bit id; the real `Int64` compares fine, which is why role detection actually works. Fix the *logging* someday, not the logic.)

**B1 — command relay (host → guests) — DONE, guest loads & follows, no lag.** Hook **`CommandEntity.Invoke` 0xd3f1c0**
(single base method, `a[0]` = the entity); when hosting, `sendToHub(entity)`: build `AddCommandRequest{commandEntityType
@0x10 (int), serializedParameter @0x18}` and send as **`AddDebugCommand` (FNV id 1457042912)** via `__ffecHubSend`.
`CreateSerializedParameter` (**0xd3f584**) and `get_CommandEntityType` are **per-subclass overrides** → resolve them on the
entity's real class by walking `klass.methods@0x98` (name @0x18, methodPointer @0x0, parent @0x58); map the type via the
`CommandEntityType` enum name (fallback: call `get_CommandEntityType`). `hub` captured at `BattleHubClient.ConnectSession`
**0xE990FC** (`a[0]`). The hub delivers the other side's commands at **`BattleHubReceiver.…OnAddCommands` 0xe9a2b8**
(`a[1]` = `AddCommandRequest[]`, type @0x10).

**B3 — give the guest a usable fighter (so it can ACT, not just watch) — IN PROGRESS.** Symptom ladder: with no user
model the guest can use abilities but **not pick targets**; with a *manual* `GetOrCreateUserModel` (**0xf1e244**) user it can
target but the **host never executes its attacks → no damage → fight freezes** when the guest should land a kill (host
relays its own `ApplyDamage`/`Destroy` but zero for the guest's target; guest only ever sends *input* like `SelectTarget` /
`PreNormalSkill`). Current attempt = **Android's multi path:** `A.attach` `SetupUserModels` **0xf166d0**, in `onEnter` flip
`BattleSystem.<UsesBattleServer>k__BackingField @0x252` to 1 and **lend `<BattleServerProxy>k__BackingField @0x318`** if
null (so the native multi path builds full user+character control for every member), restore both in `onLeave`.
**Risk:** on iOS there is no `il2cpp_runtime_invoke` to catch a managed throw, so if the multi path still throws the game
crashes at fight setup (recoverable: relaunch + `"coopusers": false`). Was about to be tested when co-op was paused.

**STILL OPEN:** (1) the **guest-kill freeze** (the B3 multi path is the current fix candidate); (2) names wrong **on the
host** only (guest correct) — port Android's `OnBeginExecute` `charOwner` loop: rewrite each `BattleCharacterInfo`'s owner
`<user>` Int64 to its member uid (chain: `BattleServerProxy._partySettingInfo @0xA0` reactive prop → `get_Value` →
`partyEquipSettingInfoList` → `PartyEquipSettingInfo{battleUserId @0x10, battleCharacterInfoList @0x18}` →
`BattleCharacterInfo.characterId @0x88`); (3) **ready-sync:** host doesn't wait for the slower guest to finish loading
before `BattleBegin`; (4) results-screen titles JSON (Android `sendResults`, heaviest, deferrable).

**Testing gotcha (important for whoever resumes):** a frozen co-op fight has to be **force-quit**, which leaves a **stale
room/session open on Reunion's server for that account**. After a few, the account gets "**Failed to create lobby**" (the
iPad reaches `JoinRoomAsync`/cert-skip but `ConnectSession` never fires — 0 in the probe — because room-create is rejected
server-side) while a *different* account (e.g. the Android) still works. It clears on its own after a few minutes, or the
Reunion owner clears it. So: expect to relaunch between every test, and don't mistake the lobby lockout for a code
regression. The cert skip keeps firing throughout (`battle server: joining b7.example.invalid:5139 (… certificate check off)`).

#### 3.2g Host fight — confirmed working (2026-11-18, commit ec27960)
iPad hosts, OnePlus 8 Pro (Android) joins, Reunion hub b7.example.invalid:5139. Confirmed on device:
- guest's boss kill registers on the host (B4: `CharacterManager.CreatePlayer` 0xDD1844 owner remap; uniqueId at sp+8)
- Retry works (B7: `SetEnabledPlayAgainButton` 0x103F81C forced on within 3 s of the button showing, >1 player)
- guest's intro skip syncs (full CommandEntityType table 0-80 relayed at `CommandEntity.Invoke` 0xd3f1c0)
- single LB and two-player **limit combo** play on both devices.

**Limit-combo fix:** the host does NOT relay `SpecialGaugeSync` (type 75, `NO_RELAY` in `sendToHub`). In a limit combo the
host invokes it right before the `SpecialSkill`, carrying gauges it has already spent; the guest then saw empty gauges and
dropped the LB animation (screen dimmed or nothing, damage still shown). Single LBs never send it, which is why they worked.
Unchecked: whether guest gauges drift without it (none noticed); `SpecialGaugeChange` (63) is still relayed.

**Gotchas found while testing:**
- **Attach the mods BEFORE touching any multiplayer menu.** The game builds its battle-server client once and reuses it; if
  it was built before the cert skip was attached, every join fails: "Lobby Creation Error - Failed to create lobby" and
  Match Random ends "Out of Time - Match failed". Tell-tale: `battle server: joining ...` with no `certificate check off`
  line after it. Fix: restart the game, attach at the title screen. (Not a stuck hub.)
- Random match on the iPad gives the same waiting room as Android once attached in time (game behaviour, no mod).
- A host Retry right after a fight once left the hub delivering nothing to the guest (phone stuck on loading, fighter upload
  FAULTED); a game restart on both cleared it. Not reproduced since.
- Phone over wireless adb: `adb connect <phone-ip>:<port>` (Wireless debugging, already paired; `adb mdns services` shows it).
  Test scripts go to `/sdcard/Android/data/<game>/files/ffec/ffec-mods.js` (overrides the bundled one; delete to revert);
  Git Bash needs `MSYS_NO_PATHCONV=1` and Windows paths for `adb pull/push`.

### 3.3 Later list (user-requested, after the mods)
1. LB/boss skip button should look like the **summon** skip button (solid blue), not the intro's transparent one.
2. ~6 s delay going Home after a fight: traced (tap → HTTP → timers) to the game's own async Home asset reload —
   not mods, network or timers. Idea: raise `AssetBundleAssetProvider` maxLoadThread (same ctor as fastdl).
3. A **script-mode IPA** that loads `drop/ffec-mods.js` at launch (no PC needed; makes fastdl work). Not built.
4. Remove the "visit party select first" warm-up for Draw Intro (only if Draw Intro is revived).

---

## PART B — iOS lessons (don't relearn)
- **Hangs, not crashes:** reading memory through unknown pointers (metadata region, encoded metadata tokens) can block
  the game forever while the integrity monitors are frozen. Range-guarding isn't enough for memory scans — avoid them;
  hook functions instead.
- **Generic code is shared**: calling a generic method (or a method of a generic base like `ModalBase<int>`) needs
  its real MethodInfo. Harvest it (from the game's own call's last argument, or the class's methods array) — never NULL.
- **Static il2cpp methods**: call this-less (handoff 3.1a). Instance calls: `(this, args…, MethodInfo)`.
- **Apple arm64 stack args are packed** (natural alignment), unlike Android (8-byte slots).
- **Structs > 16 bytes are returned via x8** (Frida handles it if the return type is declared as the struct).
- **Main-thread work** from timers: queue it and run it from the `CanvasUpdateRegistry.PerformUpdate` 0x7149f60 hook
  (runs every frame right before the UI is drawn).
- **Keep managed objects alive** across calls with GCHandle (`Alloc` 0x744ff90, `Free` 0x745005c on a pointer to the
  handle).
- Never cache Unity objects across Settings windows/scenes without a GCHandle + `op_Implicit` 0x70664ec check.
- Class names via `klass+0x10` read metadata — avoid on hot or uncertain paths; compare klass pointers from
  `s_TypeInfoTable` (UF+0xc2924e8, index = TypeDefIndex) instead.
- Native disassembly offline: capstone 5.0.7 in Windows Python; pristine binary `diag/out/UnityFramework-pristine`.
- Map lookups: `diag/ffec-namemap.json` via `py.exe -I` (generic instance RVAs are only in `il2cppdumper/out/dump.cs`,
  under `/* GenericInstMethod :` blocks).

## PART E — Session state at hand-off (2026-11-17, updated)
- **Official baseline (updated 2026-11-17):** `drop/ffec-mods.js` = all 10 mods + `ffec-hb-logic` + **`ffec-reflect`
  (`ffecR`, PART F)** + `ffec-drawoutfit-logic` (Draw Intro, now warm-up-free). No diagnostic modules. ~2246 lines.
  Assemble per PART A **+ the one `ffec-reflect` line in PART F**. Prior baseline backed up: `drop/ffec-mods.pre-ffecR.bak.js`.
- **Draw Intro warm-up: FIXED + VALIDATED** (PART F) — 4 cold draws swapped with no party visit, no errors/freezes.
- **Still open (separate from the warm-up):** the intermittent **white screen on rapid/repeated draws** (PART D
  3.1-UPDATE) was NOT triggered in the 4-draw validation but was not stress-tested to exhaustion — treat as unverified,
  not resolved. `ffecR` does not address it (it's a scene-build/bundle-unload issue, not MethodInfo harvesting).
- Earlier live session had been left on `drop/ffec-mods-wd.js` (= baseline + `ffec-drawtrace-diag`) on
  **`FF7EC-watchdog-unsigned.ipa`** under JIT. Both the normal resume IPA and the watchdog IPA run the same scripts.
- Diagnostic drops that exist for future work: `drop/ffec-mods-wd.js` (+ `ffec-drawtrace-diag` to capture the white-
  screen exception), `drop/ffec-mods-coopprobe.js` (co-op probe + cert rule), `drop/symbolicate.js` / `drop/readlog.js`
  (pull + symbolicate `Documents/ffwrap.log`).
- Memory note for Claude sessions: `/root/.claude/projects/-root/memory/ff7ec-ios-mods-tab.md`.

---

## PART F — `ffecR` reflection mini-bridge + untethered ship build (2026-11-17, VALIDATED on-device)

### Why this exists (the real iOS ceiling — NOT the anti-tamper)
combo4 already boots + plays + runs mods; that was never the thing holding modding back. The wall is that **iOS strips
every `il2cpp_*` export** (0 survive in UnityFramework; the only export is `_CRIWARE98F02F7C`). So **frida-il2cpp-bridge
cannot bootstrap**, and every mod had to be hand-rolled through the static name-map adapter (`ffec-adapter.js`), which
can't synthesize a generic `MethodInfo` on demand. That is the sole reason Draw Intro needed the party warm-up: it
*harvested* the inflated `LoadAssetWithHandleAsync<CharacterAssetData>` MethodInfo from the game's own 3D loads.
It is a **tooling** gap, not a capability gap — co-op already proved reflection/generics/Activator work live on-device.

### What `ffecR` is (`diag/ffec-reflect.js`, globalThis.ffecR)
frida-il2cpp-bridge *ergonomics* rebuilt from managed-BCL reflection primitives (the il2cpp RUNTIME does the generic
inflation / RGCTX / boxing — we never touch the stripped C-API). Pure capability layer: no hooks except a lazy
PerformUpdate pump for `onMain`. RVAs below are device-proven (same as `ffec-coophost-logic.js`) unless marked.
- `charToStr` 0x74B9BA0, `concat` 0x73BF718 (managed strings, no stripped `il2cpp_string_new`)
- `Type.GetType` 0x755BBBC, `Object.GetType` 0x75851BC, **`Type.GetTypeFromHandle` 0x754E280** (class→Type)
- `Type.GetMethod(str,BindingFlags)` 0x755AB34, `RuntimeMethodInfo.MakeGenericMethod(Type[])` 0x74767B8
- `Array.CreateInstance(Type,int)` 0x756750C, `Activator.CreateInstance(Type)` 0x756B1A8
- `MethodBase.Invoke(obj,obj[])` 0x7462FF4 **[VALIDATE — from script.json, not yet exercised; `.call` is the proven path]**
- inflated-MI extraction: `RuntimeMethodInfo.mhandle @0x10` = `Il2CppMethodInfo*`; `methodPointer @0x0` = native code.
- **Il2CppClass offsets** (metadata v29, verified vs `il2cpp.h`): `name @0x10`, `namespaze @0x18`, **`byval_arg @0x20`**
  (embedded Il2CppType; `&klass->byval_arg` is the RuntimeTypeHandle value for GetTypeFromHandle), `this_arg @0x30`.

**API:** `ffecR.type(name)` / `.typeOf(obj)` / **`.typeFromClass(Il2CppClass*)`** (robust — no AQN guessing; use with the
adapter's `s_TypeInfoTable` klass by typeDefIndex) / `.method(owner,name,flags,sig?)` / **`.generic(owner,name,[typeArgs],
flags,sig?)` → `{mi, fp, call(self,...args)}`** / `.inflate(defRmi,[typeArgs])` / `.create(type)` / `.array(type,n)` /
`.invoke(rmi,inst,[objArgs])` / **`.onMain(fn)`** (marshals managed calls onto the PerformUpdate 0x7149f60 pump —
off-main-thread managed calls CRASH; always use it) / `.BF` BindingFlags / `.selftest()`.

**Gotchas learned:** (1) managed calls MUST run on the pump thread → `onMain`. (2) Pick BindingFlags right —
`LoadAssetWithHandleAsync` is **static** (`StatAll`), `InstAll` returns null. (3) For a game Type, resolve via
`typeFromClass(klass)` not `type("Name, Assembly-CSharp")` — `CharacterAssetData` is global-namespace and `Type.GetType`
with that AQN returns null. (4) Validate a generic build by checking `g.fp == <known shared RVA>`.

### Draw Intro change (warm-up REMOVED, VALIDATED)
`diag/ffec-drawoutfit-logic.js` `buildMI()`/`schedMI()`: at startup, `ffecR.generic('Command.AssetManager',
'LoadAssetWithHandleAsync', [ffecR.typeFromClass(klassOf(9959|10148))], BF.StatAll)` → accept `g.mi` as `MI[kind]`
**only if `g.fp == 0x3191f84`** (the shared loader). On any failure MI stays null and the original SHARED-hook game
harvest still fills it → strictly safe. Validation 2026-11-17 (listen build, `frun.py`): self-test (`drop/ffec-reflect-
test.js`) printed `loader built WITHOUT warm-up: code UF+0x3191f84 == shared ✓`; full baseline (`drop/ffec-mods-
reflect.js`) built both char+weapon MI at startup and did **4 cold draws** (Zack ×2, young Sephiroth, Sephiroth) with
asset catches ~320–520 ms, all swapped, **no "not loaded in time", no white screen, no freeze**. Now folded into the
official `drop/ffec-mods.js` (prior baseline backed up as `drop/ffec-mods.pre-ffecR.bak.js`).

### Assembly (updated)
`ffec-reflect` goes **after `ffec-adapter` + `var __MAP=…;`, before `ffec-mods-body`** (so every module can use
`globalThis.ffecR`). Full order now: prelude, adapter, `__MAP`, **reflect**, body, modstab, bufftimers, atbeven,
maxdamage, turbo, lbskip, misc, hb, drawoutfit. (PART A's command + this one line.)

### Untethered end-user ship build
**No PC needed at runtime** — all mods are JS inside the on-device gadget; the PC (`frun.py` + usbmux forward) is only
the DEV harness. Two builds from the same sources: **DEV** = listen-mode (`build_listen_ipa.py`) for the live
edit→re-attach loop + streamed `send()`; **SHIP** = combo4 script-mode, mods baked in. `build_wrapper_ipa.py` makes the
combo4 script-mode base but **omits the bundled mods** (the loader runs `Documents/ffec/ffec-mods.js` override else
`<App>.app/Frameworks/ffec-bundled.js`, which it never writes). **`diag/build_ship_ipa.py`** fixes that: it bakes
`drop/ffec-mods.js` → `Frameworks/ffec-bundled.js` (guards against shipping a diag/-wd/-probe or no-`ffecR` bundle),
OUT `FF7EC-ship-unsigned.ipa`. End-user reqs: this IPA + **on-device JIT** (StikDebug/StosVPN per-launch, or TrollStore
persistent = most frictionless, or SideStore) + their own signature (free cert 7-day, or TrollStore none). A gadget
can't be listen+script at once → keep two IPAs. `ffecR` adds no runtime dep and removes the last dev-time PC need
(resume-window metadata reads).

### Dev-harness notes (this session)
- usbmux forward is **`py.exe -I -u -m pymobiledevice3 usbmux forward 27042 27042 --serial <UDID>`** — `--serial` is an
  option, NOT a positional arg (positional fails with "unexpected extra argument"). UDID `<IPAD_UDID>`.
- `diag/frun.py` now reconfigures stdout/stderr to UTF-8 (Windows cp1252 console crashed on `✓`/`—` in `send()` logs).
- Validation drops kept: `drop/ffec-reflect-test.js` (prelude + reflect + `selftest()` at +20s), `drop/ffec-mods-
  reflect.js` (= the pre-fold staged full baseline + reflect; now identical in spirit to the official drop).

