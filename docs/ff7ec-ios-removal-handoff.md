# FF7EC iOS — anti-tamper removal / deadlock-fix handoff (2026-11-13)

Consolidated state for this workstream. For a fresh session: read this + the linked memories FIRST, and
**check the "Known walls" list before proposing any device build** (each costs a Sideloadly sign + ~1.2GB
install + run + log-export on a 7-day free cert — slow and limited).

## Goal
Run the Reunion/Android-style mods on a **non-jailbroken** iPad13,11 (M1), iOS 17.6.1, as a sign-and-install
IPA. FOUNDATION IS SOLVED (mods run in-game). Current workstream = make the anti-tamper **less of a hindrance**:
either (a) fix the dev-time metadata-read DEADLOCK caused by the thread-suspend, or (b) fully REMOVE the monitor
(prevent its spawn) so no suspend is needed. User chose the deadlock-fix first, circling back to removal.

## The working stack (PROVEN, in-game)
- **combo4 wrapper** `diag/ffec_wrapper.c` → `diag/out/libffecmods.dylib` = thread-SUSPENDS the ~2 native
  integrity-monitor threads at +12s (before they fire the ~32s null-jump kill), blocks boot exit via
  DYLD_INTERPOSE, dlopens the Frida gadget at +15s.
- **patch2 UnityFramework** = 2 static NOPs beat the boot checks: file offsets **0xacd0b0c** (check#1 bl→exit)
  and **0x887bbdc** (check#2 blr→exit chain); NOP = `1f2003d5`. `diag/make_pristine_uf.py` reverts them.
- **JIT** via StikDebug 3.2.2 + StosVPN + iLoader-placed pairing (lifts W^X so the gadget runs). See
  [[ff7ec-ios-jit-route]].
- **Live Frida**: gadget in LISTEN mode (`listen.config` → 127.0.0.1:27042). From PC:
  `pymobiledevice3 usbmux forward 27042 27042` then connect `frida.get_device_manager().add_remote_device
  ("127.0.0.1:27042")` (frida's USB backend is broken on this Windows box — use remote socket). Runner:
  `diag/frun.py <script.js> [seconds]`.
- Build IPAs via `diag/build_listen_ipa.py` (listen) / `build_wrapper_ipa.py` (script-mode). Compile dylibs:
  `diag/build_probe.sh <src.c> [outname]` (WSL clang, SDK `/root/ios-sdk/iPhoneOS16.5.sdk`). lief+capstone on PC.

## The monitor spawn site (removal target) — see [[ff7ec-ios-monitor-spawn]]
Found via a pthread_create-interpose probe + static disasm (UnityFramework-relative, pristine, file off == vaddr):
- init constructor **UF+0xacd8668** → helper **UF+0xaabdcbc** → **UF+0xaabb50c** (the pthread_create call:
  `blr x8` at **UF+0xaabb508**, attr=NULL) → monitor **start_routine UF+0xab07e90** (in the kill band).
- Kill band **[0xaaf0000, 0xac80000)**; kill loop convergence **UF+0xac6eff0**; kill `blr x8` **UF+0xac6efac**.
- combo4 freezes 2 threads (e.g. tids 942705 @+0xac03b00, 942706 @+0xac45ebc in ffwrap2.log) and correctly
  SPARES named Unity threads (UnityGfxDeviceWorker) and late-born asset workers (band_time<14s gate).

## KNOWN WALLS — do NOT retry these on a device build
1. **pthread_create DYLD_INTERPOSE cannot forward** here: `dlsym(RTLD_NEXT)` AND `dlsym(explicit image handle,
   incl. libsystem_pthread)` BOTH return OUR interposer → infinite recursion → grey-screen crash. (Burned 2
   device cycles 2026-11-13 rediscovering this; it was already in [[ff7ec-ios-boot-crack]] note (6).) To read
   the monitor spawn at runtime you'd need to bypass dlsym entirely (walk libsystem_pthread's export trie) — not
   worth it; we already have the spawn site.
2. **Static flow analysis is unreliable** on this binary: Arxan/Digital.ai obfuscation = indirect `blr x8`
   calls + junk opaque-predicate `eor x6,x6,x7;eor x6,x6,x7;mov x7,x7` loops. A static xref/"is the spawn helper
   shared" question CANNOT be answered statically → a static removal patch is a coin-flip; test it as an
   experiment, don't trust static pre-verification.
3. **Blanket init-removal fails** (repointing the 512 init thunks to ret booted but instant-crashed — legit
   engine init is virtualized together with protection). **Blocking exits fails** (watchdog 0x8badf00d zombie).
   **HW-breakpoint/Mach-exception-port tricks** clash with StikDebug's debugger (avoid in JIT builds).
4. **W^X**: without JIT, no code-gen; the Frida gadget needs JIT (StikDebug). Data writes are always fine.
5. **Metadata-read DEADLOCK**: under combo4's suspend, frida `readUtf8String` on il2cpp metadata-region pointers
   DEADLOCKS (a frozen thread holds the region lock); raw `readPointer` is SAFE. This forced the mods session to
   build a static addressMap adapter instead of frida-il2cpp-bridge. THIS is what the resume-one test attacks.

## Current experiment: resume-one test (in flight 2026-11-13)
Build **FF7EC-resume-unsigned.ipa** (src `diag/ffec_wrapper_resume.c`, builder `diag/build_resume_ipa.py`) =
combo4 + two EXPORTED functions driven live from Frida:
- `ffec_list_frozen()` → logs + returns the count of frozen tids.
- `ffec_resume_frozen(idx)` → `thread_resume` the idx-th frozen thread (re-acquires port by tid), returns its tid.
defend()'s suspend phase ends at +20s, so resume AFTER +20s (won't be re-frozen). Drive from frida:
`Module.getExportByName('libffecmods.dylib','ffec_resume_frozen')` → NativeFunction(idx)→.
**Procedure:** launch (JIT) → past +20s (both frozen) → forward 27042 → frida connect →
`ffec_list_frozen()` → `ffec_resume_frozen(0)` → watch ffwrap.log `[alive]` heartbeat + game:
- Game DIES (kill) → that thread is a live/lethal monitor → removal (prevent spawn) is the real fix.
- Game SURVIVES → retry the metadata `readUtf8String` → if it now returns, that thread was the lock-holder →
  deadlock solved by freezing only the OTHER one; removal unnecessary for the deadlock.
Repeat with idx=1 if needed. The exact deadlocking metadata pointer: ask session **ios-mods-port**
(local_80466c8a-d9d5-44b7-a099-174078562255) — it built the static addressMap adapter (s_TypeInfoTable RVA
0xc2924e8 etc.).

## Key files
- `C:\Ever Crisis\ff7ec-ios-build\` — all builds. `diag\` — sources, compile/build scripts, RE scripts.
- Working: `FF7EC-patch2-unsigned.ipa` (template), `diag/out/libffecmods.dylib` (combo4), `listen.config`.
- This experiment: `FF7EC-resume-unsigned.ipa`, `diag/ffec_wrapper_resume.c`, `diag/build_resume_ipa.py`.
- Device logs land in the app's `Documents/ffwrap.log`, exported by the user to `C:\Ever Crisis\`.
- Dead ends kept for reference: `FF7EC-probe-unsigned.ipa` + `diag/ffec_wrapper_probe.c` (the un-forwardable
  pthread_create probe — wall #1).
