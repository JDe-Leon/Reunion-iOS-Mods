# FF7EC iOS — Non-JB Frida/Mods Handoff (2026-11-10)

Continuation doc for getting FF7EC (FINAL FANTASY VII EVER CRISIS, EoS) mods onto iOS the way
Reunion does on PC/Android (Frida scripts). Written after a long diagnostic session on a non-jailbroken
device. Read alongside memory `ff7ec-ios-boot-crack.md` (has the same findings condensed) and the older
`C:\Ever Crisis\ff7ec-ios-crack-handoff.md`.

---

## 0. TL;DR / The bottom line

**Goal:** a sign-and-install iOS IPA with Frida-gadget mods that non-JB end users download from the
private-server site and run — like Android (repackaged APK) / PC (Reunion).

**Verdict (proven this session):** a **non-JB, free-cert sideload CANNOT run Frida or any code-hook mod**,
on *any* iOS version. This is an Apple kernel/hardware constraint (W^X + code-signing), not a gap in
tooling or cleverness. Confirmed directly — see §3.

**The only ways to get code execution (which Frida AND every il2cpp method-hook mod require):**
| Path | Self-contained (no per-launch helper)? | iOS range | Mods |
|---|---|---|---|
| **Jailbreak** | yes (frida-server daemon) | device-dependent (ideal A12/A13) | full |
| **TrollStore** | **yes** (install once, runs standalone) | **≤ 17.0 only** | full |
| **Per-launch JIT helper** (StikDebug/SideJITServer/FlareStore) | **no** — helper attaches each launch | 17.4+ (incl. 17.6.1) | full |
| Mac + lldb attached at launch | no | any | full, not distributable |
| **Data-only mods** (writable-memory edits, no code-exec) | yes (plain IPA) | any | **limited** (values/stats/unlocks only) |

**Test device here:** iPad13,11 (M1/arm64), **iOS 17.6.1**, non-JB — has **no self-contained full-mod
path** (no JB, TrollStore caps at 17.0). Best it can do rootless: per-launch JIT helper, or data-only mods.

**Closest match to the host-and-download goal = TrollStore IPA for the ≤17.0 segment.** A `jitwatch`
validation build is ready (§6) to confirm code-exec + mods actually work for FF7EC before investing.

---

## 1. Device / base build

- **Device:** iPad13,11 (M1/arm64e process accepts arm64 dylibs), iOS 17.6.1, non-JB, Sideloadly free-cert
  (7-day, get-task-allow). The user signs/installs each IPA; logs are pulled from the app's `Documents/`
  (UIFileSharingEnabled set on every build) via the Files app.
- **Base template `FF7EC-patch2-unsigned.ipa`** = decrypted original IPA + free-cert re-sign + two static
  `__text` NOP patches in `UnityFramework` (thin arm64 slice; file offset == vaddr). **Boots to the title
  screen, then dies ~32s** to a native code-hash monitor.
  - **Patch #1** @ file offset `0xacd0b0c`: `bl` (pristine bytes `a6 b0 f7 97`) → NOP (`1f 20 03 d5`).
    Neutralizes an integrity check that would `exit(135)` from a dyld static initializer.
  - **Patch #2** @ `0x887bbdc`: `blr x8` (pristine `00 01 3f d6`) → NOP. Skips the `exit(0)` chain
    FUNC_C→FUNC_B(`0xaabde08`)→FUNC_A(`0xaabbe64`)→exit. (Neutering `exit` at runtime instead armed a
    fallback kill — must stop FUNC_C calling FUNC_B.)
- **Protection = VMProtect-style code virtualization** (677 `__mod_init_func`; first 512 uniform
  index-thunks → one dispatcher `0xacd4130` → VM interpreter `0xac23560`). Blanket root-removal (repoint
  512 init slots to `ret`) boots then instant-crashes — legit engine init is virtualized together with
  protection, so it is NOT separable like Android's DEX de-protect.

---

## 2. Three distinct protection layers, disentangled (the core map)

1. **Checks #1/#2 — RE-SIGN detectors (boot, via `exit`).** Fire on *any* decrypted+re-signed build,
   independent of `__text` (they fired on the un-patched re-signed binary at boot). Check #2 (`ffexitblock.log`):
   a **deferred main-queue block @ ~2.9s** (libdispatch → `_dispatch_main_queue_callback_4CF`) →
   `FUNC_C`(UF+`0x887bbe0`) → `FUNC_B`(`0xaabde48`) → `FUNC_A`(`0xaabc050`) → `exit(0)`. **Blocking the
   `exit` arms a SILENT fallback kill** (grey zombie, watchdog-killed ~17s, `0x8BADF00D`). On the pristine
   binary, **check #1 did NOT fire** — only check #2.
2. **~32s monitor — `__text` MODIFICATION detector (code hash).** Fires only when `__text` is modified
   (our NOP patches). Kills via an uncatchable CODESIGNING null-jump from a background thread. Re-signing
   does NOT touch `__text`, so **a pristine-`__text` re-signed binary leaves this monitor DORMANT.**
3. **§3 anti-debug — nearly absent.** `ffprobe3.log`: the ONLY anti-debug is a periodic
   `sysctl(KERN_PROC_PID)` debugger poll that reads `traced=0` (never fires). **No `ptrace(PT_DENY_ATTACH)`,
   no `csops` self-inspection, no `getppid` check.** (So bryce.co/undebuggable's PT_DENY_ATTACH bypass does
   not apply here.)

**Architecture this implied (and why it ultimately needs code-exec):** keep `__text` pristine (monitor
dormant) + defeat check #2 at RUNTIME. But defeating check #2 cleanly = dropping its `dispatch_async`
enqueue = a code hook; and the mods themselves are code hooks. **Both need code execution — which §3 proves
is blocked.**

---

## 3. THE WALL — W^X / code-exec is blocked (definitive)

`ffwx.log` (dylib `diag/ffec_wxtest.c`, our proven C harness, which boots to title and logs):
```
[cs] csops CS_OPS_STATUS flags=0x22003305  VALID=1 GET_TASK_ALLOW=1 DEBUGGED=0   (+ CS_HARD/KILL/ENFORCEMENT; no dynamic-codesigning)
[T1] vm_allocate kr=0 (ok)
[T1] vm_protect RWX kr=0 (ok)          <-- returns SUCCESS
   ...log ends here: writing+executing the self-written stub = UNCATCHABLE kill (our SIGSEGV/BUS handler never fired)
```
- `vm_protect(RWX)` **returns KERN_SUCCESS but actually writing+executing that page kills the process
  uncatchably.** On Apple Silicon a page is W xor X unless you hold `dynamic-codesigning` (JIT) OR a live
  debugger is attached (`DEBUGGED=1`). A free-cert sideload has **neither** (`GET_TASK_ALLOW=1` alone does
  NOT grant JIT).
- **This is exactly why the Frida gadget crashed with no log** (`FF7EC-gadget-test-unsigned.ipa`): Frida's
  runtime allocates+writes executable memory at init → instant uncatchable kill before it can run a script.
- It is a **kernel code-signing wall, not an injection/tooling issue** — Sideloadly's inject feature,
  renaming, re-signing, etc. cannot change it. No Apple cert (free/paid/PPQ/enterprise) grants
  `dynamic-codesigning` to an arbitrary app.

---

## 4. What WAS proven to work (so it isn't all walls)

- **Injection is tolerated.** A C dylib (`Frameworks/libffecmods.dylib`, arm64) booted to title, took input,
  survived to the ~32s monitor. The old "~1s Frida death" was check #1 on an unpatched build / bad gadget
  config, NOT injection detection. So a gadget is *injectable*; it just can't *run* (W^X).
- **Exported-symbol interposes (DYLD_INTERPOSE) are W^X-safe and work** for `exit`/`abort`/`sysctl`/etc.
- **Data writes are allowed** (only executable-code creation/modification is blocked) → the basis for
  possible data-only mods.
- **csops / Mach `thread_*` / `vm_*` read APIs all work** from an injected dylib.

---

## 5. Dead ends — DON'T retry

- **DYLD_INTERPOSE cannot call the original here.** `dlsym(RTLD_NEXT,…)` AND `dlsym(explicit libdispatch
  handle,…)` BOTH return our own interposer → recursion (verified in `ffprobe2.log`: crash pc in `my_sysctl`;
  `ffdispdrop.log`: `after=…libffecmods`). A clean C dispatch-drop would need hand-rolled fishhook GOT
  rebinding. Interposing `dispatch_async` (the hot/early fn check #2 actually uses) also crashes boot via the
  NULL-before-resolved window (`FF7EC-dispdrop` v1 no-log crash).
- **Blocking `exit` to pass checks #1/#2** → grey zombie, watchdog kill ~17s. Not a boot path.
- **Frida-over-USB / bare gadget** on non-JB — unwinnable (W^X; ~1s race in old notes).
- **Static `__text` patches** beyond #1/#2 — any `__text` change wakes the ~32s monitor.
- **Thread-suspend of the monitor** (prior session `ffec_suspend.c`) — works as a fragile PoC but not
  shippable (sub-page interleaving of kill+engine code).
- **Self-JIT / self-debugging to self-grant code-exec** — not possible on non-JB; granting
  `DEBUGGED`/JIT requires a debugger attach via the Developer Disk Image (a separate process) or the
  `dynamic-codesigning` entitlement (TrollStore/JB only).
- **bryce.co/undebuggable** — defeats `PT_DENY_ATTACH` so an external lldb attaches on a JAILBROKEN phone;
  FF7EC doesn't use PT_DENY_ATTACH, and it gives no self-contained code-exec. Not applicable.

---

## 6. Build pipeline, tooling, files

**Toolchain:** WSL Ubuntu + distro clang/lld + iOS SDK sysroot at literal path
`/root/ios-sdk/iPhoneOS16.5.sdk` (NOTE: `source /root/ios-sdk.env` blanks `$IOS_SDK` through this shell —
use the literal path). lief+capstone on the Windows side for RE.

**Build a C dylib (from `C:\Ever Crisis\ff7ec-ios-build\diag\`):**
```
MSYS2_ARG_CONV_EXCL='*' wsl bash -c 'cd "/mnt/c/Ever Crisis/ff7ec-ios-build/diag" && bash ./build_probe.sh <source>.c'
```
→ `diag/out/libffecmods.dylib`. Run Python packagers with `dangerouslyDisableSandbox` (sandbox blocks
script-file exec = EXIT 127).

**Packagers (`diag/`):**
- `build_cdiag_ipa.py --template <ipa> --dylib out/libffecmods.dylib [--unityfw <uf>] --out <ipa>` — swaps
  `Frameworks/libffecmods.dylib` (and optionally `UnityFramework`); strips loose Frida files. For C-dylib builds.
- `build_gadget_ipa.py` — Frida gadget IPA: swaps `FridaGadget-arm64.dylib` as `libffecmods.dylib`, KEEPS
  `libffecmods.config` + script. (Gadget derives config from its on-disk filename → `libffecmods.config`.)
- `make_pristine_uf.py` — extracts patch2's `UnityFramework`, reverts the two NOPs → `out/UnityFramework-pristine`
  (byte-identical to original `__text`; 210310480 bytes, matches `C:\Ever Crisis\UnityFramework.bin`).

**Gadget asset:** `FridaGadget.dylib` (fat arm64+arm64e, 39 MB) → thinned arm64 via
`llvm-lipo FridaGadget.dylib -thin arm64 -output diag/out/FridaGadget-arm64.dylib`.

**Dylib sources (`diag/`):** `ffec_probe.c`/`ffec_probe2.c`/`ffec_probe3.c` (§3 interpose probes; probe3 =
raw-syscall passthrough, the clean one), `ffec_exitblock.c` (block exits on pristine → pinned check #2),
`ffec_dispdrop.c` (dispatch-drop, blocked by interpose limitation), `ffec_wxtest.c` (THE W^X test),
`ffec_jitwatch.c` (JIT validation, see below).

**IPAs (`C:\Ever Crisis\ff7ec-ios-build\`, ~1258 MB each, overwrite-per-iteration):**
- `FF7EC-patch2-unsigned.ipa` — boots to title (base).
- `FF7EC-probe/probe2/probe3-unsigned.ipa` — §3 probes.
- `FF7EC-exitblock-unsigned.ipa` — pristine, blocks exits (check #2 map).
- `FF7EC-dispdrop-unsigned.ipa` — pristine, dispatch-drop (interpose-limited).
- `FF7EC-wxtest-unsigned.ipa` — W^X test (the wall).
- `FF7EC-gadget-test-unsigned.ipa` — Frida gadget (crashes, W^X).
- `FF7EC-jitwatch-unsigned.ipa` — **JIT validation, ready to run** (below).

**Logs pulled (`C:\Ever Crisis\`):** `ffprobe*.log`, `ffexitblock.log`, `ffdispdrop.log`, `ffwx.log`.
(`ffgadget.log` never generated — gadget died pre-script; `ffjit.log` = pending the jitwatch run.)

---

## 7. The `jitwatch` validation (built, NOT yet run) — the next concrete step

`FF7EC-jitwatch-unsigned.ipa` (`diag/ffec_jitwatch.c`): polls the code-signing flags every 1s and attempts
RWX-write-exec the moment a JIT signal appears (`CS_DEBUGGED` set, or `mmap(MAP_JIT)` succeeds) — safe,
won't crash prematurely. Validates, on the user's own 17.6.1 device via **StikDebug (free)**, whether
code-exec actually turns on for FF7EC and whether the anti-tamper tolerates the debugger attach.

**Free-cert + StikDebug route (one-time):** sign/install the jitwatch IPA (free cert → get-task-allow);
sideload **StikDebug** (github.com/StikDebug/StikJIT, iOS 17.4–18.7+); make a pairing file once with
**JitterbugPair** on a computer, import into StikDebug; install a loopback VPN (**StosVPN**); open StikDebug
once to mount the DDI. **Run:** launch FF7EC → within ~20s switch to StikDebug, select FF7EC, Enable JIT →
export `Documents/ffjit.log`. (App still dies ~32s to the monitor — enable JIT fast; can build a
monitor-suppressed longer-window version if needed.)

Read: `[cs] … DEBUGGED=0→1`, then `[MAP_JIT] exec=0x42 => JIT WORKS` or `[dbg rwx] exec=0x42 => CODE-EXEC
WORKS` → code-exec available → Frida/mods feasible → greenlight the **TrollStore** build for ≤17.0 users.

---

## 8. Open options for a future session (pick based on priorities)

1. **Run the jitwatch test** (above) — cheap, de-risks everything. Also reveals if the debugger attach
   (P_TRACED=1) trips the game's sysctl check (hookable once code-exec works).
2. **TrollStore IPA (≤17.0) — best match to host-and-download goal.** Self-contained full mods via a baked-in
   `dynamic-codesigning` entitlement. Needs: the Frida gadget in **listen + `on_load:wait` mode** (NOT
   script-at-init — code-exec is only there after launch), the iOS-ported mods (port the Android `ffec-mods.js`
   to iOS: module name `UnityFramework`, il2cpp by-name; ACTk neutralizer by-name — classes present in iOS
   `dump.cs`), and TrollStore entitlements. Validate on a cheap ≤17.0 device.
3. **Data-only mods (self-contained, 17.6.1+).** Scope which Reunion mods are pure writable-memory edits
   (stat/value/unlock) — those need no code-exec and can ship as a plain IPA, but still must clear checks
   #1/#2 at boot. Limited subset; no method-hook behavior mods.
4. **Accept the per-launch JIT helper for 17.6.1+ users** (StikDebug/FlareStore) if that friction is OK.
5. **Focus energy on Android/PC** — both already deliver the full mods (see memory
   `ff7ec-android-mods-gadget.md`, `reawakened-reunion-mode.md`).

---

## 9. Pointers

- Memory: `ff7ec-ios-boot-crack.md` (condensed version of all this), `ff7ec-ios-assessment.md`,
  `ff7ec-android-mods-gadget.md`, `ff7ec-deprotect-solved.md`, `ff7ec-metadata-decrypt.md`.
- RE artifacts: `ff7ec-ios-build/il2cppdumper/out/` (dump.cs 83 MB, script.json; `lookup_addr.py` maps VA→C#),
  `C:\Ever Crisis\UnityFramework.bin` (pristine decrypted), in-memory `metadata.bin` dump method documented in memory.
- Anti-cheat = CodeStage Anti-Cheat Toolkit (ACTk, managed, name-addressable) + a native VMProtect-style
  monitor beyond il2cpp-end (`0x75dd0c0`); game-side `Command.Security`.
