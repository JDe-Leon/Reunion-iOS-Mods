# FF7EC iOS crack + mods — HANDOFF (2026-11-10)

Self-contained so another developer/session can resume cold. Supersedes the older
`C:\Ever Crisis\ff7ec-ios-handoff.md`.

## Goal
Run the decrypted + free-cert-re-signed **FINAL FANTASY VII EVER CRISIS iOS, build 4.0.10** against the local
**Reawakened** private server, with mods — the way it already works on Android. All work done on **Windows**
(no Mac). Target device is **non-jailbroken**.

## TL;DR status
- **Boot anti-tamper DEFEATED** with two static patches → the re-signed app **boots to title, connects to the
  private server (Reunion DNS on the iPad), and reaches account-setup prompts.** Further than the rootless
  Android effort ever reached.
- **BLOCKER (the wall):** a **native, VM-obfuscated integrity monitor** detects the two code patches and, ~**32 s**
  after launch, makes a monitor thread **jump to a null pointer** → `EXC_BAD_ACCESS`/SIGKILL, termination
  **namespace CODESIGNING "Invalid Page"** (uncatchable). A **clean build with the patches but NO injected dylib
  still crashes identically** → it's the **code patches** being detected, not our tooling.
- Anti-cheat fully identified: **CodeStage Anti-Cheat Toolkit (ACTk)** (managed) **plus** a separate native
  obfuscated monitor. We have the full il2cpp map (Il2CppDumper output).

## Device / signing
- **iPad13,11** (iPad Pro 11" 3rd gen, **M1**), **iOS 17.6.1 (21G93)**, non-JB. UDID `<IPAD_UDID>`.
  No public jailbreak for this chip/iOS.
- **Sideloadly v0.72**, free Apple ID (≈9 App IDs left, 7-day). Re-signing reuses the SAME App ID (iterating is
  "free"; bundle id gets a team suffix). Plain sideload. "Inject dylibs/frameworks" + "+dylib/deb" is how to add a
  dylib (no built-in Frida button).
- Pull files from the app's `Documents` via **3uTools** (builds set `UIFileSharingEnabled` +
  `LSSupportsOpeningDocumentsInPlace`).

## The two boot patches (UnityFramework; thin arm64 slice → file offset == VA)
1. **Patch #1** — file offset **`0xacd0b0c`**: `bl #0xaabcda4` → **NOP** (`1f 20 03 d5`). Defeats **check #1**: an
   `exit(135)` from a **dyld static initializer** (`if (result==0) exit(135)`; we NOP the bail call).
2. **Patch #2** — file offset **`0x887bbdc`**: `blr x8` → **NOP**, inside **FUNC_C** (the main-queue block-invoke
   that funnels to the obfuscated exit chain FUNC_C→FUNC_B(`0xaabde08`)→FUNC_A(`0xaabbe64`)→`exit(0)`). Defeats
   **check #2**: a tamper check **deferred onto the main queue**. Skipping the whole chain also avoids the
   **fallback kill** that runtime `exit`-neutering tripped.

These two patches are enough to boot to title + reach setup; the 32s monitor then kills it.

## Anti-tamper structure (what we mapped)
- **VM-obfuscated (VMProtect-style).** UnityFramework has **677 `__mod_init_func`** entries; the **first 512 are
  uniform index-thunks** (`0xacd414c + i*12`: `stp;mov x0,#i;b 0xacd4130`) all funneling into one dispatcher
  `0xacd4130` → **VM interpreter `0xac23560`**. The checks/monitor run as virtualized native code.
- **il2cpp managed methods END at VA `0x75dd0c0` (~123 MB).** The native anti-tamper lives **beyond** that:
  patch #2 `0x887bbdc` (~143 MB) and patch #1 / monitor `0xaab…–0xacd…` (~179–181 MB) are all **native code**,
  not il2cpp methods.
- **Blanket removal fails:** repointing all 512 init thunks to a `ret` (`patch_vm_inits.py`) boots but
  **instant-crashes** — the obfuscator virtualized **legit engine C++ constructors together with protection**, so
  you can't delete the init block wholesale (unlike Android's cleanly-separable `util001` bootstrap).

## The 32s monitor
- Early threads (mach ports **`0x3e03`, `0x3f0b`, `0xda03`**) run virtualized code in **`0xaaf…–0xacb…`** (around
  the VM interpreter). On detecting the patches, a thread sets **pc=0** and executes it → CODESIGNING kill.
  Crash report: `C:\Ever Crisis\FF7EC-2026-11-10-080336.ips` (parse with `diag\parse_ips.py`).
- Found with a **read-only Mach sampler** (task_threads + thread_get_state, per-thread pc/lr) in `ffec_diag.c`.
  (il2cpp worker pool clusters on `0x8ac6d70/0x8cf0678`; the monitor stands out in the `0xaaf…` region.)

## ACTk (CodeStage Anti-Cheat Toolkit) — the managed layer (separate from the native monitor)
From Il2CppDumper's `dump.cs`:
- `CodeStage.AntiCheat.Detectors`: **InjectionDetector** (detects injected native libs — would flag our dylib),
  ObscuredCheatingDetector, SpeedHackDetector, TimeCheatingDetector, WallHackDetector (all `ACTkDetectorBase<T>`).
- `CodeStage.AntiCheat.Genuine.CodeHash`: **CodeHashGenerator** (code-integrity hash).
- Game-side `Command.Security`: AssetObfuscation, MasterDataEncryption, SaveDataEncryption.
- `InjectionDetector.StartDetection` is a managed stub at VA `0x20358`. **NOTE:** the clean no-dylib build proves
  InjectionDetector is NOT the current 32s blocker — the **native monitor + our code patches** are.

## Metadata dump (key enabler — reusable)
- The game **decrypts `global-metadata.dat` fine at runtime** (it boots full il2cpp), so DON'T crack the offline
  key (it is NOT the simple Android XOR; the "key tied to signature" theory is **refuted**). Instead **dump the
  decrypted blob from memory**: `ffec_diag.c` scans its own address space (`mach_vm_region` + direct deref) for
  plaintext magic **`0xFAB11BAF`**, writes **29,151,940 bytes** to `Documents/metadata.bin` (version **31**;
  found at `0x126800000`). File now at `C:\Ever Crisis\metadata.bin`.
- **Il2CppDumper** (self-contained win build in `C:\Ever Crisis\ff7ec-ios-build\il2cppdumper\`):
  `Il2CppDumper.exe <UnityFramework.bin> <metadata.bin> out\` → `out\dump.cs` (83 MB, every class/method with
  `VA:` annotations), `out\script.json` (256 MB, address→name), `il2cpp.h`, `stringliteral.json`. **The user must
  run the .exe** (the agent's sandbox blocks running downloaded binaries). `diag\lookup_addr.py` maps a VA → C#
  `Namespace.Class :: method` from dump.cs.

## Build pipeline (Windows)
- Source: `C:\Ever Crisis\com.square-enix.ff7ecww_4.0.10_und3fined.ipa` (decrypted, cryptid=0).
- Toolchain: **WSL Ubuntu 26.04** + distro **clang/lld** + one iOS SDK sysroot (`/root/ios-sdk/iPhoneOS16.5.sdk`).
  **theos NOT needed.** (`curl|bash` installers are blocked by the agent sandbox; apt + a sparse SDK checkout work.)
  `lief` 1.0 + `capstone` on Windows Python 3.11.
- Scripts in `C:\Ever Crisis\ff7ec-ios-build\diag\`:
  `patch_unityfw.py` (#1), `patch_check2.py` (#2), `patch_vm_inits.py` (VM-kill, failed), `compile_dylib.sh`
  (clang build of `ffec_diag.c`), `build_cdiag_ipa.py` (assemble IPA; `--unityfw` swaps UnityFramework, `--out`),
  `build_frida_base.py` (original main binary + patched UnityFramework, NO dylib), `ffec_diag.c` (the interpose +
  Mach + metadata-dump diag dylib), `analyze_exit*.py` / `dump_modinit.py` / `find_monitor_spawn.py` /
  `lookup_addr.py` (RE), `parse_ips.py` (crash reports).
- Patched binaries (scratchpad, regenerable in ~1 min from the scripts): `UnityFramework.patched.bin` (#1),
  `UnityFramework.patched2.bin` (#1+#2). Pristine copy staged at `C:\Ever Crisis\UnityFramework.bin`.
- IPAs kept in `ff7ec-ios-build\`: `FF7EC-modded-unsigned.ipa` (build TEMPLATE — don't delete),
  `FF7EC-patch2-unsigned.ipa` (boots to title, with diag dylib), `FF7EC-deathcatch-unsigned.ipa` (latest diag),
  `FF7EC-clean.ipa` (patch#1+#2, no dylib — the decisive test).

## Why iOS is a harder wall than Android
On **Android** the win was editing the separate **DEX (managed) layer** that the native file-hash didn't cover
(removed `EntryApplication`→`util001.framework.load.entry()`; then rebuilt 803 virtualized strings the packer used
to populate). On **iOS, il2cpp AOT-compiles the managed C# INTO the hashed native `__text`** — there is **no
separate editable layer**. Both the boot-bypass patches and any static mod live in hashed code → detected.
Runtime neutralization is also boxed in: an injected dylib trips **InjectionDetector**, and iOS **W^X /
code-signing forbids patching `__text` in memory**. **Crux:** the boot-bypass itself (patches #1/#2) sits in the
hashed native region, so the game won't run re-signed on this device without a change the monitor can't see.

## Dead ends — do NOT retry
- VM-kill (repoint 512 inits → ret): breaks the engine.
- Runtime `exit`-neuter (dylib interpose): check #2 fallback kill.
- Dispatch-filter (interpose dispatch_async/after to drop check #2's task): never caught the enqueue.
- Interposing `pthread_create` (to find/suppress the monitor thread): **breaks launch** (real fn unresolved at the
  earliest calls → EAGAIN starves startup threads). Use a read-only Mach sampler instead.
- Frida-over-USB on this non-JB device: gadget race unwinnable (~1s app life without patches; Sideloadly injects a
  bare gadget with no `on_load:wait`); `frida -U` enumerate hangs. (pymobiledevice3 usbmux forward works, but the
  gadget socket lives only ~1s.)
- Tooling: **numpy + lief in the same Python process crash**; **lief crashes iterating `b.bindings` fully** (break
  early). Don't linear-disassemble all 157 MB of `__text` with capstone (OOM) — numeric `bl`-opcode scan instead.
- cryptid strip: no effect. "metadata key tied to signature": refuted (app boots full il2cpp).

## Remaining leads for a continuer
1. **Pin exactly what the native monitor hashes.** If it covers only the native region (≈123–210 MB) and not the
   il2cpp managed methods (<123 MB), then data/managed-side mods might survive — BUT the boot-bypass patches are in
   the hashed native region, so you still must defeat the monitor to boot at all.
2. **Neutralize the monitor without a detectable change** — realistically needs a **jailbreak** (frida-server +
   free memory patching, no detectable dylib). None for iPad13,11 / 17.6.1 as of this writing. A permissive
   environment (jailbroken device, or possibly a different-chip device with a JB) is where this becomes tractable.
3. Study ACTk `CodeHashGenerator` + `Command.Security` in `dump.cs` for hash seeding/compare and any managed or
   unhashed hook point.
4. Server side is ready: Reawakened serves iOS; DNS routing works (the app reached account setup). The remaining
   problem is purely the client integrity monitor, not the server.

## STRATEGIC REFRAME — the end goal is Frida-script mods (2026-11-10, forked session)
The actual objective is the **Reunion-PC / Android mod style = frida-il2cpp-bridge scripts** (hook il2cpp
methods **by name** at runtime), not static binary mods. That changes everything above:

- **The entire wall in this doc exists only because we re-signed + binary-patched for a non-JB install.** The
  re-sign triggers boot check #1; the two NOP patches get past #1/#2; the ~32s native monitor detects the patches.
  All three are artifacts of the **static-patch architecture**, which is the wrong tool for Frida-script mods.
- **frida-il2cpp-bridge natively targets iOS.** The shipped loader `ffec-core.js:1092`:
  `case "darwin": return ["UnityFramework","GameAssembly.dylib"]` — it resolves the il2cpp module as
  **UnityFramework** (this very binary) and hooks by name (`il2cpp_class_from_name` /
  `il2cpp_class_get_method_from_name`). Names are shared Android/iOS; only addresses differ (resolved at runtime).
  Confirmed present in `dump.cs`: `SpecialSkillModel`, `CharacterEntity`, `SpecialGaugeChangeCommandEntity`, and the
  full ACTk set. **The Android/Reawakened bridge mods port essentially as-is.** (The PC `ffec-keep-ally-limit.js`
  uses raw GameAssembly.dll RVA byte-patching — PC-specific, not the portable path.)
- **ACTk anti-cheat is all name-addressable managed code** → neutralize with a Frida script, same as Android:
  `InjectionDetector.{StartDetection,StartDetectionAutomatically}`, `CodeHashGenerator.GenerateInternal`,
  `ACTkDetectorBase<T>.{OnCheatingDetected, InvokeCheatingDetectedEvent, set_IsCheatDetected}`.
- **The right architecture: jailbreak → frida-server → attach to the UNMODIFIED store app.** No re-sign (check #1
  passes — genuine binary), no patches (32s monitor's hash matches), no embedded gadget (no InjectionDetector trip
  from a bundle lib). The only residual adversary is the anti-cheat's *live* detection of the Frida runtime
  (managed ACTk handled by-name; the native monitor's live-injection detection = the same cat-and-mouse Android/PC
  already win, via Frida stealth — untested on-device). This is strictly easier than the static-patch wall.
- **Non-JB is architecturally CLOSED for Frida mods:** a non-JB Frida needs an embedded gadget → re-sign →
  check #1 → patches → 32s monitor (the exact dead loop documented above). So **Frida mods require a jailbreak.**

### Device gate (web-checked 2026-11-10)
- **iPad13,11 (M1 / arm64e), iOS 17.6.1 = no path right now.** Dopamine 3.0 tops out at **iOS 17.3.1** for
  A14/M1; TrollStore caps at **iOS 17.0** (CoreTrust bug fixed after); Apple **stopped signing 17.6.1** (Aug 2026)
  so no downgrade. arm64e needs a CoreTrust bypass, not just kernel r/w, so a 17.6.1 JB for this chip is not
  guaranteed to ever ship.
- **The real unlock = a jailbreakable iOS device**, ideally **A12 / A13** (iPhone XS/XR/11, 2019–2020 iPad/Air3/
  mini5) — Dopamine 3.0 covers those far more broadly (up to iOS 26). On such a device: install stock FF7EC →
  frida-server → load the ported bridge mods + ACTk neutralizer → done, identical model to Android.

### Device-free pre-staging (can do now, no device needed)
Port the Reawakened/Android bridge mods to an iOS script set; write the ACTk neutralizer (by-name, from `dump.cs`);
assemble a frida-server + load-script runbook. All validated against the il2cpp dump already in hand, so it is
plug-and-play the moment a jailbroken device is available.

## Memory
Agent memory `ff7ec-ios-boot-crack` holds the condensed version of all of the above.
