# FF7EC on iOS — private-server + mods: handoff breakdown

Goal: get FINAL FANTASY VII EVER CRISIS (iOS) running against the local **Reawakened** private server, with
client mods (buff/debuff icon rows, fast downloads, future UI mods), the way it already works on **Android**.
This doc is written so another developer (and their Claude) can pick it up — ideally on a **Mac**, though a Mac may
not be strictly required (see "Signing / install").

Author context: the Android side is **done and working** (see "What we proved on Android"). iOS is **assessed, not
built** — the findings below come from static analysis of the decrypted IPA.

---

## TL;DR
- **iOS looks technically EASIER than Android**: no `pgl.ssdk` anti-tamper SDK, no `util001` string virtualization.
- The **private server already serves iOS** (`ios-index.pb`), and iOS uses the **same TLS stack** (rustls 0.22.4 +
  Cysharp YetAnotherHttpHandler) and the **same encrypted il2cpp metadata** scheme as Android.
- The real friction is **Apple's signing/install model**, not the game. Plan: a **desktop IPA patcher** (inject a
  Frida-gadget dylib + handle CA trust) → **sign** (FlareStore-type service, AltStore, or TrollStore) → install.
- **One open question to verify on-device**: whether the light iOS protection (an `embedded.mobileprovision`
  reference + jailbreak/anti-debug checks in UnityFramework) rejects a **re-signed** build. Everything else looks clear.

---

## What we proved on Android (the parts that transfer)
1. **The game, de-protected, runs rootless and connects to the local Reawakened server**, pulling all assets from the
   PC (no CDN). Full play-through is clean. See memory `ff7ec-deprotect-solved`.
2. **il2cpp metadata is encrypted** with a whole-file repeating **128-byte XOR** key that `libil2cpp` holds in its own
   `.rodata` and applies itself at load (`data[i] ^= key[i & 0x7f]`). The SDK is not involved. The embedded
   **battle/co-op cert** (`CN=*.ap-northeast-1.compute.amazonaws.com`, self-signed) is a string literal **inside** that
   metadata. See `ff7ec-metadata-decrypt`. **iOS almost certainly uses the same scheme** (metadata is encrypted,
   magic `0x41d1eec9`; the decrypt routine lives in UnityFramework).
3. **TLS/private-server:** the client trusts the Reawakened CA, and the game's hosts (`*.app.gl.ffviiec.com`,
   `*.app.jp.ffviiec.com`) are routed to the PC (DNS / Tailscale). The Reawakened server (`CN=Local game server` CA)
   serves `/api/...`, master data, and assets. Android trusted the CA via `network_security_config`; **iOS has no such
   file** — see "CA trust on iOS" below.
4. **Mods run via a Frida gadget + hot-reload JS script** in the de-protected game (`libffecmods.so` loaded by
   EntryApplication; script `ffec-mods.js` in the app's files dir; toggles via `ffec-features.json`). The scripts are
   **frida-il2cpp-bridge** ports of Reunion's `ffec-core.js` + Ed's `ffec-all-buff-icons.js` + `ffec-fast-downloads.js`.
   See `ff7ec-android-mods-gadget`. **The same JS hooks are reusable on iOS** (frida-il2cpp-bridge is cross-platform;
   only the hooked method addresses/signatures differ, and the bridge resolves those by name at runtime).

---

## iOS IPA findings (static analysis, build 4.0.10)
IPA on disk: `C:\Ever Crisis\com.square-enix.ff7ecww_4.0.10_und3fined.ipa` (1.25 GB).

- **Decrypted** — main exe `Payload/FF7EC.app/FF7EC` and `Frameworks/UnityFramework.framework/UnityFramework` both have
  `cryptid=0`. (Leftover `SC_Info/*.sinf` is harmless; the decrypt tool patched cryptid.) So it's **analyzable and
  re-signable** as-is. A fresh App Store download would be FairPlay-**encrypted** and unusable until dumped — make sure
  any replacement IPA is a **decrypted** dump.
- **No heavy anti-tamper.** The ByteDance strings present are **ads only** (`com.bytedance.adsdk`, `pagadsdk`,
  `ADUnion`, `SMLByteDanceBridge/EmptyDelegate`). **No `pgl.ssdk`, no `lib__57d5__`, no `util001`** anywhere. The entire
  Android de-protect problem (packer kill-chain + 803 virtualized strings) **appears absent on iOS**.
- **Lighter protection in UnityFramework** (static-linked): jailbreak detection (`Jailbreak…`, `/Applications/Cydia`,
  `/bin/bash`), anti-debug (`ptrace`, `sysctl`), and one `embedded.mobileprovision` reference.
  - Jailbreak detection is **irrelevant on a non-jailbroken re-signed install** (device isn't JB → passes).
  - An in-process Frida **gadget** doesn't `ptrace` itself, so the anti-debug shouldn't trip (unlike Frida's default
    *inject* mode). **OPEN:** confirm the `embedded.mobileprovision` reference is just informational and not a
    re-sign/signature rejection. This is the single most important thing to verify on-device.
- **Metadata encrypted** (`Data/Managed/Metadata/global-metadata.dat`, 29,151,940 B, magic `0x41d1eec9` — not the
  plaintext `0xFAB11BAF`). Embedded cert strings aren't visible until decrypted (same as Android). The decrypt key +
  routine are in UnityFramework; recover them the same way as Android (find the decrypt loop, read the key from
  `.rodata` — it's Mach-O/ARM64 here, use the matching UnityFramework for the key or an on-device dump).
- **Same TLS:** rustls 0.22.4 + YetAnotherHttpHandler strings are present → cert trust works like Android (RootCertStore
  passed from C#, embedded cert in metadata).

---

## Proposed iOS pipeline
### 1. Build the modified (unsigned) IPA — **can be done on Windows/Linux, no Mac**
- Unzip IPA → `Payload/FF7EC.app`.
- **Inject the Frida gadget dylib**: add e.g. `Frameworks/libffecmods.dylib` (Frida gadget 17.x **arm64, iOS/Mach-O**
  build — note: iOS gadget, not the Android .so) + a gadget config, and add an **`LC_LOAD_DYLIB`** load command to the
  main `FF7EC` Mach-O pointing at it (tools: `insert_dylib`, `optool`, or hand-patch the load commands — all doable
  cross-platform). Config the gadget to run the mod script from a path inside the app bundle or app container.
- **Mod script**: reuse the Android `ffec-mods.js` (frida-il2cpp-bridge). The il2cpp class/method **names** are the same
  as Android (and should be clean on iOS — no `util001`); only the **native addresses differ**, and the bridge resolves
  by name, so the existing hooks (buff rows, fastdl) likely work with little change. Generator: Android session's
  `scratchpad js/make.py` (session `a7ed179c`) — get those JS sources.
- **CA trust** (pick one):
  - (a) Ship the Reawakened CA as a **configuration profile** the user installs once (Settings → VPN & Device
    Management). Simple, no binary edits, but a manual step.
  - (b) **Swap the embedded cert in the metadata** (data edit, like Android's cert approach) — decrypt metadata, replace
    the server-API/battle cert with the Reawakened CA (or a cert chaining to it), re-encrypt with the 128-byte XOR key,
    write back into the app bundle. No profile needed. More work; needs the metadata key.
  - Note: iOS has **no `network_security_config`**; whichever route, confirm how the iOS client validates the
    `*.app.gl.ffviiec.com` API cert (rustls RootCertStore from metadata vs system trust).
- Re-zip as an **unsigned** IPA.

### 2. Sign + install (the Apple-model friction)
- **FlareStore / signing-service** (AppDB, Signulous, Scarlet, Esign, UDID stores): upload the modified IPA → signed with
  **their** dev/enterprise cert + your **UDID**, installed **over-the-air**. ~1-year validity, **no PC needed**. Costs a
  subscription; you upload the modified game IPA to a third party; **cert-revocation risk** (Apple revokes these certs
  periodically → apps stop launching until re-signed). *Confirm the chosen store accepts custom IPA uploads.*
- **AltStore/SideStore + user's own Apple ID**: free = **7-day** re-sign (needs a PC/Mac running AltServer, or SideStore
  with a JIT setup); paid dev account = 1 year. Your cert, your problem (no shared-revocation).
- **TrollStore**: permanent, no cert games — but only on iOS versions with the CoreTrust bug (≤ ~16.6.1 / specific
  builds). Best option **if the device's iOS is compatible**.
- **Cross-platform signing** (if not using a store): `zsign` runs on Windows/Linux/iOS and signs IPAs with a cert — so
  even the signing step doesn't strictly need a Mac. A Mac mainly helps for **on-device debugging/iteration**
  (Xcode devices, console, Frida over USB).

### 3. Server side — already done
- Reawakened serves iOS (`engine/data/phone-lists/ios-index.pb`, `IOS_ID=123173179`, `PHONE_FINAL` has iOS). Same
  `serve_object` PC-first-then-CDN. Routing: point the iOS device's DNS for `*.ffviiec.com` at the PC (Tailscale split
  DNS / local DNS), same as Android.

---

## Open questions for the continuer (verify on-device)
1. **Does the `embedded.mobileprovision` check reject a re-signed build?** (The one real risk.) Re-sign + install (even
   unmodified) and see if it launches. If it rejects, locate/neutralize that check in UnityFramework (Mach-O patch) —
   still far lighter than Android.
2. **Metadata XOR key for iOS 4.0.10** — find the decrypt loop in UnityFramework (Mach-O/ARM64), read the 128-byte key;
   confirm the embedded cert(s) and the API-cert trust path.
3. **Frida gadget on a non-JB re-signed app** — confirm the gadget loads and frida-il2cpp-bridge attaches (should, in
   gadget mode). Then port the buff-rows + fastdl hook addresses for 4.0.10.
4. **Which install/sign route** the owner wants (FlareStore vs AltStore vs TrollStore) — drives UX and renewal.

## Tooling checklist
- Decrypted IPA (have it). Cross-platform: `python` (Mach-O load-command patching), `zsign`, `insert_dylib`/`optool`.
- **Frida gadget for iOS (arm64 Mach-O dylib)** + frida-il2cpp-bridge.
- The Android mod JS + `make.py` from session `a7ed179c` (reuse).
- A signing path (FlareStore account / Apple ID + AltServer / TrollStore-compatible device).
- Device UDID (for store/AltStore provisioning).

## Key references (this project)
- Memory: `ff7ec-deprotect-solved`, `ff7ec-metadata-decrypt`, `ff7ec-android-mods-gadget`, `eds-reawakened-mobile`.
- Server: `C:\Ever Crisis\Ed's\Mobile access 2.134.3\Reawakened-Prototype` (engine/mobile.py, net.py, phone-lists).
- Android companion (de-protect + cert): `C:\Ever Crisis\ff7ec-reawakened-android` (GamePatcher.java now does de-protect).
- Android de-protect artifacts: `C:\Ever Crisis\ff7ec-deprotect\`.

---

## iOS BUILD — concrete progress (2026-11-05)
Done on Windows (no Mac needed for this part). Artifacts in `C:\Ever Crisis\ff7ec-ios-build\`.

- **Gadget injection works (verified):** added an `LC_LOAD_DYLIB` to the real `FF7EC` Mach-O →
  `@executable_path/Frameworks/libffecmods.dylib` (12 KB header padding free, no binary slide). File: `FF7EC.patched`.
- **iOS Frida gadget** (`frida-gadget-17.22.2-ios-universal.dylib`, arm64+arm64e) placed as
  `Frameworks/libffecmods.dylib`; config `Frameworks/libffecmods.config` → `{"interaction":{"type":"script",
  "path":"ffec-mods.js","on_change":"reload"}}` (path is relative to the gadget dir); the Android mod script copied to
  `Frameworks/ffec-mods.js`.
- **Modified unsigned IPA** assembled as `FF7EC-modded-unsigned.ipa` (original IPA with `FF7EC` replaced, the 3 gadget
  files added under `.app/Frameworks/`, stale `_CodeSignature` dropped for re-signing).
- **Mod script is ~99.5% portable:** 599 by-name il2cpp-bridge resolutions, only **3 hardcoded Android RVAs**. All 3 can
  be made **method-relative** (works on iOS unchanged, guarded by the original-bytes check):
  - `0x8071084` page-timer lambda → `<>c__DisplayClass37_0.<Setup>b__15` **first instr → `ret`** (offset 0).
  - `0x806CFE0` → `Command.Battle.CharacterStatusEffectIconPresenter.UpdateIconsActive` **base + 0xEC** (`mov w25,wzr`).
  - `0x806CFE8` → same method **base + 0xF4** (`orr w26,wzr,#0x7fffffff`).
  (The script already resolves `UpdateIconsActive` by name and logs its RVA, so wiring base+offset is a tiny edit.)

### Remaining to a working iOS build
1. **Convert the 3 RVAs to method-relative** in the iOS copy of `ffec-mods.js` (coordinate with the Android session so
   the shared script stays unified — the change is strictly more portable and also valid on Android).
2. **Sign** `FF7EC-modded-unsigned.ipa`: FlareStore (upload → OTA, ~1yr, no PC; cost + UDID + revocation risk) / AltStore
   (own Apple ID, 7-day free) / TrollStore (permanent, iOS-version-gated) / `zsign` (cross-platform CLI). The signer
   re-generates `_CodeSignature`, signs the injected dylib, and adds entitlements. No special entitlement needed for an
   in-process gadget.
3. **CA trust:** either install the Reawakened/Reunion CA as a config profile on the device (one-time), or swap the
   embedded cert in the (encrypted) metadata (needs the iOS metadata XOR key from UnityFramework). Confirm how the iOS
   client validates the `*.app.gl.ffviiec.com`/`*.example.invalid` API certs (rustls RootCertStore vs system trust).
4. **Routing:** point the device's DNS for the game hosts at the PC (Tailscale split DNS / local DNS), same as Android.
5. **Test on device** (Mac helps for console/Frida-over-USB but isn't required): confirm the gadget loads, the bridge
   attaches, both buff-row patches apply (check via `ffec-gadget.log`), then verify the rest of the Mods tab.
6. **OPEN RISK to check first:** re-sign + install even the *unmodified* IPA and confirm it launches — i.e. that the
   `embedded.mobileprovision` reference in UnityFramework doesn't reject a re-signed build.

---

## 2026-11-05 — ON-DEVICE RESULT: re-signed build makes a "voluntary" exit ~1s after launch

Tested on iPad, iOS 17.6.1 (non-JB), re-signed with Sideloadly (free Apple ID; bundle id became
`com.square-enix.ff7ecww.M7KD5UQXY6`). Both the **modded** and the **unmodified** re-signed IPA behave the same.

**3uTools syslog (`C:\Ever Crisis\05112026_045737_443_*.log`) shows:**
- App launches as PID 646, goes **foreground**, even activates a short audio session (`FF7EC(646) 'auxi'`).
- Then at the same second: `Scene update failed` → `Process exited ... <RBSProcessExitContext| voluntary>`.
- **No** amfid / dyld / "Library not loaded" / "Symbol not found" / CoreTrust / code-signature error. **No** crash
  report (.ips) is generated — consistent with a deliberate `exit()`, not a signal/jetsam kill.

**Conclusions (proven):** iOS *accepts* the re-signed binary and runs it well into Unity startup. This is NOT a
signing / dyld / CoreTrust failure and NOT caused by our mods (the mod-free re-sign dies identically). The app's **own
code calls exit()** shortly after boot, triggered by the re-sign itself.

**NOT yet proven:** the exact reason. String-hunt of UnityFramework found no convincing re-sign kill-check — the
`ByteDance` hits are IronSource/LevelPlay ad-mediation adapters (`SMLByteDanceEmptyDelegate`, etc.), and the only
`embedded.mobileprovision` string is a benign log (`Error reading embedded.mobileprovision: %@`). 3uTools syslog does
not capture the app's own stderr/Unity log, which is where the reason lives.

**Diagnostic built (no Mac needed):** `C:\Ever Crisis\ff7ec-ios-build\FF7EC-diag-unsigned.ipa`. Identical to the modded
IPA except `Payload/FF7EC.app/Frameworks/ffec-mods.js` is replaced by `ffec-diag.js` (source kept at
`C:\Ever Crisis\ff7ec-ios-build\ffec-diag.js`). The gadget autoruns it; it hooks `exit/_exit/_Exit/abort/pthread_exit/
kill/raise/__cxa_throw/objc_exception_throw/__assert_rtn` and `-[NSException raise]`, printing a symbolicated backtrace
to the device syslog, every line prefixed `[FFDIAG]`. It also prints the base+size of `FF7EC`, `UnityFramework`,
`libffecmods.dylib` so backtrace addresses convert to module offsets.

**Run it:** sign `FF7EC-diag-unsigned.ipa` with Sideloadly exactly like before → install → start 3uTools real-time log
→ clear → tap the app → let it die → export log. Then grep the log for `[FFDIAG]`. The backtrace under
`>>> exit CALLED` (or abort/throw) names the module!function doing the self-exit:
  - If it's inside `UnityFramework` native code at a fixed offset → that's the self-check → NOP/patch it in the Mach-O
    (small, like the Android de-protect but far lighter), then re-sign.
  - If the top frames are managed/il2cpp (a thrown C# exception during init) → the re-sign broke something the game
    reads at startup; the exception type/frames tell us what, and we patch that path instead.
If NO `[FFDIAG]` lines appear at all, the exit happens before the gadget's script loads (check that `[FFDIAG] diag
script loaded` prints at all) — then the check is in a `+load`/static-init that runs before the dylib's script engine.

### 2026-11-05 (later) — console route failed; switched diag to a FILE

First diag build produced ZERO `[FFDIAG]` lines in the 3uTools syslog (log `05112026_051538_641_*.log`), yet the app
again reached foreground (PID 662) + initialized its audio session (AVAudioSession `auxi`, NOT an audible sound) then
`voluntary` exit. Since the gadget is a **required** `LC_LOAD_DYLIB` (`@executable_path/Frameworks/libffecmods.dylib`,
41 load cmds) the app could not have reached foreground unless the dylib loaded — so the gadget IS active; its
`console.log` just doesn't surface in idevicesyslog on a non-JB device.

Fix: `ffec-diag.js` v2 writes everything to `<sandbox>/Documents/ffdiag.log` (ObjC `NSString writeToFile`, whole buffer
rewritten per line so it survives an abrupt exit), and the build now sets `UIFileSharingEnabled` +
`LSSupportsOpeningDocumentsInPlace = True` in Info.plist so Documents is retrievable via 3uTools/Finder. It hooks the
same exit/abort/throw set plus `-[UIApplication _terminateWithStatus:]`, and emits a 100ms heartbeat so the last line ≈
time of death. Rebuilt into the same `FF7EC-diag-unsigned.ipa`. Retrieve `Documents/ffdiag.log` after the run.

### 2026-11-05 (later still) — CORRECTION + pivot to Frida-over-USB

**Retraction:** earlier "re-sign / Frida / integrity anti-tamper in UnityFramework" was a FALSE ALARM from
case-insensitive string noise. Full-context check: every `Resign` = `applicationWillResignActive` lifecycle or a CA
name (`SecureSign Root CA`); `Frida` = the word "Friday"; `integrity` = gRPC/ALTS/SQLite/PKCS12; `Shield` = Facebook
ads. The jailbreak-path strings (Cydia/Substrate/`/private/jailbreak.txt`/iGameGuardian) belong to the ad SDKs
(IronSource/AppLovin/Pangle) as fraud telemetry — they report, don't exit, and pass on a non-JB device anyway.
**Conclusion: no commercial protection SDK and no re-sign/repackaging/Frida kill-check in the binary.** Cause of the
`voluntary` exit is still UNKNOWN — stop guessing from strings.

**Why the file-logging diag produced nothing:** gadget is valid + loads (required dylib, app reaches foreground), and
the `.config`/`ffec-mods.js` ARE in the IPA pre-sign — so either the signer drops the loose `.config`, or (likelier)
script-mode loads the JS asynchronously and the app quits in the ~1s before the first write lands. Both are races the
embedded-script approach can't guarantee against.

**Sign economy (confirmed by user):** re-signing the SAME app reuses the SAME App ID — all the FF7EC builds so far cost
ONE App ID, not one each. User is at 9/10. Iterating builds is effectively free (just the 7-day reinstall). So the
driver for USB was determinism, not sign conservation.

**PIVOT — Frida over USB (non-JB, Windows):** built `FF7EC-listen-unsigned.ipa` with gadget config
`{"interaction":{"type":"listen","address":"127.0.0.1","port":27042,"on_port_conflict":"fail","on_load":"wait"}}` —
`on_load:wait` pauses the app at load until a client attaches, so hooks go in before anything runs (no race, no config
auto-detect dependency). PC side: `pip install "frida==17.*" frida-tools`; `frida-ps -U` (usbmux via the Apple driver
3uTools already installed); install+launch (app hangs waiting); `frida -U Gadget -l exit_hooks.js` attaches, installs
exit/abort/throw/`_terminateWithStatus:` hooks + symbolicated backtraces, resumes. Script: `C:\Ever Crisis\
ff7ec-ios-build\exit_hooks.js`. The backtrace under the exit call names the module!func doing it → then patch/fix.
Bonus: once attached, scripts iterate live with NO re-sign.

### 2026-11-05 — CONFIRMED self-integrity check; static RE + cryptid-strip experiment

User ruled out the server theory definitively: FF7EC reaches the **title screen offline** on Steam, Android, AND the
**stock iOS app** (EoS message only appears when you try to pass title). So our grey-screen ~2s `voluntary` exit before
title is the app stopping ITSELF on the decrypted+re-signed build — not server, not our mods (unmodified re-sign dies
too). This is the iOS analog of the Android anti-tamper, just lighter.

**Why Frida-on-device is blocked:** the listen+wait build did NOT hang → the signer (Sideloadly) isn't honoring the
loose gadget `.config` (likely dropped during re-sign), so the gadget never enters its interaction mode. All three gadget
builds produced no script output for the same reason. Dynamic instrumentation here needs either a signer that preserves
the config (zsign w/ a real cert — user lacks one) or a Mac+lldb.

**Static RE (tooling: lief + capstone on Windows):** UnityFramework `EncryptionInfo cryptid=0` confirmed (stock app =
cryptid=1 — the one differosser). Imports present for a self-check: `_dyld_get_image_header/name/vmaddr_slide`,
`getsectiondata`, `sysctl`/`sysctlbyname`; NO `csops`, NO `ptrace` (so not codesign/debugger-based — consistent with a
cryptid/decryption check). Mapped all 1794 stubs; `_exit` has 75 sites, `__exit` 1 (a libc++ terminate thunk, not it),
`_abort` 913, `__assert_rtn` 641. Correlated dyld/getsectiondata/sysctl calls with nearby exits → 7 hits, but the top
two (0x957fb60 cluster, 0x8443820 cluster) are Swift runtime (`getsectiondata("__TEXT","__swift5_proto")` conformance
scan) and libc allocator wrappers (`hw.ncpu`, malloc/abort-on-OOM) — NOT the check. Blind static pinpointing is slow
because these primitives are everywhere in Swift/libc++ runtime. Needs a live breakpoint-on-exit to catch it in the act.

**Cheap experiment built (0 new signs):** `C:\Ever Crisis\ff7ec-ios-build\FF7EC-nocrypt-unsigned.ipa` = the PRISTINE
decrypted IPA with ONLY `LC_ENCRYPTION_INFO` removed from both `FF7EC` (main) and `UnityFramework` (via lief; re-parsed
valid, 0 remaining encryption cmds). dyld still loads them (already cryptid=0). If a cryptid-style check does
"find LC_ENCRYPTION_INFO && cryptid==0 -> exit", removing the command bypasses it. Sign+install+launch: reaches title =
cryptid check confirmed+defeated; still dies = cause is elsewhere (team-id/signature/hash). No gadget in this build (clean
test). Strip helper logic in scratchpad build_nocrypt_ipa.py; stripped binaries at scratch/*.nocrypt.

**If the strip works:** fold the cryptid-strip into the real modded build (gadget + mods) — but note the gadget-config
delivery still needs solving for mods to load. **If it fails:** next step is Mac+lldb (owner) — `br set -n exit -n _exit
-n abort`, launch, read backtrace → exact check function → patch; all groundwork above makes that surgical.

### 2026-11-05 — cryptid-strip FAILED; narrowing to a managed (C#) boot check

`FF7EC-nocrypt-unsigned.ipa` (LC_ENCRYPTION_INFO removed from both binaries) STILL grey-screens and quits → cryptid /
encryption-command detection is NOT the cause. Eliminated so far: server, our mods, cryptid.

Other leads chased and dropped: the `get-task-allow` + `Error reading embedded.mobileprovision` strings are **AppsFlyer**
attribution (the IPA has `applinks:ff7ecww-ios.onelink.me` = AppsFlyer), not an anti-tamper exit. The heavy
`_dyld_get_image_header`/`getsectiondata`/`dladdr` usage is **Firebase Crashlytics** (present), not a check. IPA
Frameworks are all standard (AppLovin, Firebase*, Google*, Promises, nanopb, libswift_Concurrency, UnityFramework) —
**NO discrete protection library** like Android's pgl.ssdk, so there's nothing analogous to just delete.

**Best current read:** the exit is most likely in the game's **managed C# boot code** (a gacha-style integrity/anti-cheat
check that runs in early il2cpp startup and quits) — which lives in the ENCRYPTED global-metadata inside
UnityFramework.framework and is invisible to native string/xref RE (hence the dead ends). The native exit mechanism is
drowned in libc++/Swift/Crashlytics noise, so blind static pinpointing isn't converging.

**Two definitive paths (pick one):**
1. **Live debug (fast, surgical):** break on exit the moment the check fires → backtrace names it (native or managed) in
   one shot. On this non-JB device our Frida gadget is blocked (Sideloadly drops the loose `.config`), so the clean route
   is the **server owner's Mac + lldb/Xcode**: install the sideloaded app, attach debugserver at launch,
   `br set -n exit -n _exit -n abort -n __exit`, launch, read the backtrace. ~15 min. All groundwork here makes it
   surgical. (Alt: get Frida working by signing with a tool that preserves the gadget config, e.g. zsign + a real cert.)
2. **Decrypt the iOS metadata** (reuse the Android XOR technique [[ff7ec-metadata-decrypt]]; iOS key lives in
   UnityFramework ARM64, not yet extracted) → read the managed anti-cheat/integrity C# → patch it. Heavier, but
   Windows-only and handoff-friendly.

Artifacts ready: FF7EC-nocrypt-unsigned.ipa (cryptid-stripped, failed), FF7EC-listen-unsigned.ipa (frida listen, config
not honored), FF7EC-diag-unsigned.ipa (file-log, config not honored), exit_hooks.js, lief+capstone RE scripts in scratch.

---
## ★ HANDOFF — START HERE (consolidated 2026-11-05) ★

**Goal:** run the re-signed/decrypted FF7EC IPA on a non-JB iPad (iOS 17.6.1) so mods (Frida gadget + ffec-mods.js,
same as Android) can load. **Blocker:** the re-signed build launches, shows Unity's grey splash, then makes a
`RBSProcessExitContext| voluntary` exit in ~2s, BEFORE title. No crash report, no dyld/codesign/CoreTrust error.

**PROVEN (by elimination):**
- NOT the server — game reaches title offline on Steam/Android/stock-iOS (user confirmed); EoS msg only past title.
- NOT our mods — the UNMODIFIED re-sign dies identically.
- NOT cryptid — `FF7EC-nocrypt-unsigned.ipa` (LC_ENCRYPTION_INFO stripped from both binaries) still dies.
- NOT a discrete protection lib — IPA frameworks are only AppLovin/Firebase*/Google*/Promises/nanopb/UnityFramework.
  Nothing like Android's pgl.ssdk to delete.
- Red herrings cleared: `get-task-allow`/`embedded.mobileprovision` strings = AppsFlyer (onelink.me); the
  `_dyld_get_image_header`/`getsectiondata`/`dladdr` calls = Firebase Crashlytics.

**LEADING HYPOTHESIS:** a MANAGED (C#/il2cpp) boot-time integrity/anti-cheat check that runs in early startup and
quits. It lives in the ENCRYPTED global-metadata, so it's invisible to native string/xref RE (which is why the static
hunt only found library noise). The app IS the thing quitting (voluntary exit after a managed init stage).

**FASTEST WAY TO FINISH (recommended — needs the Mac, ~15 min):**
  1. Install the sideloaded app (any of our builds). On the Mac: `Xcode > Devices`, or `debugserver`/`lldb`.
  2. Attach at launch and: `br set -n exit -n _exit -n abort -n __exit -n __cxa_throw` ; continue ; launch app.
  3. When it breaks, `bt` → the backtrace names the exact function (native frame, or an il2cpp managed frame via the
     method name) that triggers the quit. That instantly says native-vs-managed and where.
  4. Patch: if native, NOP the branch-to-exit in UnityFramework (lief/capstone, same as the scripts here). If managed,
     it's an il2cpp method — patch its native-compiled code (the il2cpp code IS in UnityFramework __text; the backtrace
     gives its address) to return early / skip the quit.
(Why not Frida on the iPad: our gadget loads but Sideloadly drops the loose `.config` on re-sign, so it never enters
listen/script mode. A signer that preserves bundle files, e.g. zsign + a real cert/profile, would unblock Frida and let
you do steps 2-3 on Windows with `frida -U Gadget -l exit_hooks.js`.)

**WINDOWS-ONLY ALT (no Mac, heavier):** decrypt the iOS global-metadata to read the managed check.
  - metadata: `Payload/FF7EC.app/Data/Managed/Metadata/global-metadata.dat` (29,151,940 B, enc magic 0x41d1eec9,
    real magic 0xFAB11BAF). iOS is NOT the Android simple 128-byte XOR (tested: no key makes it readable). Only
    `key[0:4]=66f560bb` is known (from magic). The real decrypt routine + key are in UnityFramework ARM64 — find the
    il2cpp metadata-load/decrypt function (xref the loaded file bytes / the magic constant 0xFAB11BAF) and lift the
    algorithm. Then decrypt, read C# type/method names, find the anti-cheat class, and patch its il2cpp code.

**ARTIFACTS (all under C:\Ever Crisis\ff7ec-ios-build\ unless noted):**
- `FF7EC-nocrypt-unsigned.ipa` — cryptid-stripped (clean test, FAILED).
- `FF7EC-modded-unsigned.ipa` — gadget + full ffec-mods.js injected.
- `FF7EC-diag-unsigned.ipa` / `FF7EC-listen-unsigned.ipa` — gadget diag builds (config not honored by signer).
- `ffec-diag.js`, `exit_hooks.js` — Frida exit/abort/throw backtrace hooks (for Mac lldb-via-frida or future gadget).
- `global-metadata.ios.dec` — INVALID (simple-XOR attempt; ignore/delete).
- original decrypted IPA: `C:\Ever Crisis\com.square-enix.ff7ecww_4.0.10_und3fined.ipa` (1.25GB, cryptid=0).
- RE scripts (scratchpad): stub/exit-site mapper, string-xref, cryptid strip (build_nocrypt_ipa.py), key-recovery.
- Signing: Sideloadly free Apple ID; re-sign reuses the SAME App ID (bundle `com.square-enix.ff7ecww.M7KD5UQXY6`),
  so iterating builds costs no extra App ID.
