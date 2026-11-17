# FF7EC iOS — mods port handoff (2026-11-15)

> **FOLDED IN (2026-11-17):** this file's contents were merged into `ff7ec-ios-resume-ipa-handoff.md` (same folder),
> which is now the single comprehensive doc (PART A running, PART 4 shipped mods, PART B lessons, PART D open items,
> PART E session state). Read that one. This file is kept only as the dated snapshot it was.

Continues `ff7ec-ios-resume-ipa-handoff.md` (same folder; read its Part 1 for the device / JIT / gadget setup and its
RULES). This file is the state of the **mods** after the 2026-11-15 session: what is done and confirmed on the iPad,
how the files fit together, the iOS-specific lessons, and what is open.

Work dir: `C:\Ever Crisis\ff7ec-ios-build` (WSL: `/mnt/c/Ever Crisis/ff7ec-ios-build`). All offsets are
UnityFramework-relative (`UF+0x…`). Android reference: `ffec-mods.js` in the work dir (7847 lines) and
`C:\Ever Crisis\reunion-android-mods-handoff\` (`HANDOFF.md`, `COOP-TITLES-AND-LOBBY.md`, `mod-sources\*.js`).

---

## 1. How to run it (the live loop)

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

## 2. What is DONE and confirmed by the user on the iPad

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

## 3. Parked / open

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

### 3.2 Co-op on the device (IN PROGRESS)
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

### 3.3 Later list (user-requested, after the mods)
1. LB/boss skip button should look like the **summon** skip button (solid blue), not the intro's transparent one.
2. ~6 s delay going Home after a fight: traced (tap → HTTP → timers) to the game's own async Home asset reload —
   not mods, network or timers. Idea: raise `AssetBundleAssetProvider` maxLoadThread (same ctor as fastdl).
3. A **script-mode IPA** that loads `drop/ffec-mods.js` at launch (no PC needed; makes fastdl work). Not built.
4. Remove the "visit party select first" warm-up for Draw Intro (only if Draw Intro is revived).

---

## 4. iOS lessons (don't relearn)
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

## 5. Session state at hand-off
- The game was running with `drop/ffec-mods-coopprobe.js` attached (all mods + co-op certificate rule + co-op probe).
- The user's LB / boss skip switches are ON again; Battle Turbo is at x3.
- Memory note for Claude sessions: `/root/.claude/projects/-root/memory/ff7ec-ios-mods-tab.md`.
