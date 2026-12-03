# FF7EC iOS 26/27 (TXM) graft mods — session handoff (2026-12-03)

Audience: a Claude session that already knows the FF7EC mod stack (iPad/iOS 17.6.1, Android bridge,
PC/Reunion). This covers ONLY the A18 / iOS 26-27 **TXM** graft work layered on top of that. Read
`CLAUDE.md` + `README.md` + the prior handoff `docs/ff7ec-ios-resume-ipa-handoff.md` first.

--------------------------------------------------------------------------------
## 0a. Repo / branch policy — READ BEFORE COMMITTING
This TXM work lives on branch **`ios27-txm`**, NOT on `main`.
- **`main`** = the pristine iOS 17.6.1 iPad + Android + PC mod kit. It is the DEFAULT clone checkout, so
  anyone grabbing the repo to work on iOS 17 / Android / PC gets working code untouched by TXM changes.
- **`ios27-txm`** = this A18 / iOS 26-27 TXM graft line, layered on top of `main`.
- **NEVER merge `ios27-txm` into `main`.** The two lines rewrite shared files differently
  (`drop/ffec-mods.js`, `diag/ffec-prelude.js`, `diag/ffec_wrapper.c`, `Frameworks/ffec-loader.js`,
  `assemble.sh`); the TXM versions are NOT validated for iOS 17 and would break it. Isolation is the point.
- To move a single fix/new mod **between** the lines, cherry-pick it, don't merge:
  `git checkout main && git cherry-pick <sha>` (or `ios27-txm` ← `main`). Resolve per-file; test on the
  target platform before committing. Keeping both lines as branches (vs. a separate repo) is a deliberate
  choice so fixes can cross-pick — confirmed with the user 2026-12-03.

--------------------------------------------------------------------------------
## 0. One-paragraph state
We ship mods on a **re-signed, gum-grafted** UnityFramework so no hook writes `__text` at runtime
(A18/iOS26-27 "TXM" integrity kills any runtime code-page write at Home first-paint). The known-good
baseline is **graft126** (boots to Home, full Mods menu works — device-confirmed). This session added two
fixes on top, shipped as **graft129 — DEVICE-CONFIRMED 2026-12-03**: toggles stick across category reopen,
steppers (speed/turbo/swaptime) persist, pips still work, and mods function in a real battle:
1. **Toggle switches now persist** — flip-save hook moved to the graftable inner `ToggleButton.SetState`.
2. **Steppers now persist** — `NumericStepper.RefreshView` was wrongly cold_home-skipped; force-warmed.

--------------------------------------------------------------------------------
## 1. IMMEDIATE next step (resume here)

### 1a. Self-contained ship IPA (NEW 2026-12-03 — `FF7EC-ship-txm-final-unsigned.ipa`)
Preferred build for a fresh tester (iPhone 16 Pro Max): **plug-and-play, zero USB overrides.**
Built by `py.exe -3.11 -I -u diag/build_ship_txm_ipa.py` (graft129 set + current bundle). It differs from
the old graft129 IPA only in being self-contained:
- A **graft signature** (`diag/graft_sig.py` = first 16 hex of sha256 over the sorted graft RVA set, currently
  `c3706765e97fe107`) is baked as `Frameworks/ffec-txm` and embedded as a leading `/*ffec-graftsig:…*/` comment
  in every bundle (via `assemble.sh`).
- In a TXM build the loader (`Frameworks/ffec-loader.js`) **prefers the baked .app bundle**. A Documents
  testing copy or a `Library/ffec-upd` server update runs ONLY when its graftsig == the baked marker; a
  mismatch is logged and ignored (and a bad server bundle is refused before it is stored). This kills the
  "stale override mis-attaches → crash" trap in step 1 below — a fresh install just boots the baked mods.
- To ship a bundle update later, rebuild it for THIS graft set (`./assemble.sh` stamps the matching sig) so
  the loader accepts it; a bundle built against a different graft set is correctly rejected.
- Verified at build time: all 128 targets grafted (+32 KB island), sampled targets show the ADRP x16 stub.
- **Device confirmation on the A18 iPhone still pending** (§6 item 3) — the graft set is iPad-confirmed only.

Also shipped in the current bundle (iPad-confirmed 2026-12-03): the **shop-cols typed trampoline** (GetCellSize
is passthrough=False → needs a `natsig` typed trampoline, not a skip, under TXM; shopcols=5 now renders) and a
**boot-hang revert** (retrySwap bounded back to an 18-try/~18 s window; ensureRec/swapReplace/HOOK dispatch
hardened with try/catch). The minutes-long retry polling raced il2cpp class-init and hung before title.

### 1b. Manual-override path (the old graft129 IPA, still valid)
graft129 IPA is `FF7EC-ship-txm-graft129-unsigned.ipa` (supersedes graft127/128, which are stale — ignore).
Use 1a instead for a fresh install; this path is for pushing a USB testing copy during development.

1. User installs graft129 (do NOT launch yet, or the stale override crashes it — see §4).
2. Push the matching bundle + clear log:
   `py.exe -3.11 -I diag/ios_dev.py push`  (pushes drop/ffec-mods.js → Documents/ffec override)
   then truncate the log:
   `py.exe -3.11 -I -c "import sys;sys.path.insert(0,'diag');import ios_dev as x;a=x.connect();a.set_file_contents(x.LOG,b'');print('ok')"`
   Confirm `py.exe -3.11 -I diag/ios_dev.py status` says "next launch runs: the TESTING COPY".
3. User relaunches. Verify in `diag/ios_dev.py log 150`:
   - boots to Home, `built N rows` per category (menu-open OK),
   - flip a toggle + change a stepper, switch category and back → both STAY,
   - NO mass `key -> false` cascade on category open (that was the bug we fixed),
   - pips still save (`shopcols -> 5` etc).
   If toggles persist but **inverted**, flip the `a[1]&1` read in the `0x8edecc` hook. If a flip still
   doesn't save, the `0x8edecc` graft/hook didn't install — check `status`/override match and the log for
   the hook. If Home crashes, `0x8edecc` or `0x7b3b84` is a real cold page (unlikely); re-cold it.

--------------------------------------------------------------------------------
## 2. Key RVAs (THIS game build only — Unity 2021.3.58f1; a game update invalidates all of these)
Resolve names from `il2cppdumper/out/script.json`. SwitchButton (outer) wraps an inner **ToggleButton** at
`field_0x18`; the inner holds the real state.

| RVA | method | role / note |
|-----|--------|-------------|
| `0x8f63e4` | SwitchButton.`<Start>b__22_0` | onValueChanged lambda. **8-byte thunk** `ldr s0,[x0,#0x3c]; b 0x8f61d8`. UNGRAFTABLE (12-byte stub would clobber adjacent TintButton.get_NormalColor @0x8f63ec). route=skip. Do not use. |
| `0x8f61d8` | SwitchButton.PlayAnimation | thunk's tail-call target. Graftable BUT fires on the **entrance/visual animation** too → saving here clobbers state to the animated default. **Do NOT hook for save.** |
| `0x8f6050` | SwitchButton.SetState | reloc-unsafe forwarder (`ldr x0,[x0,#0x18]; cbz; b 0x8edecc`) to the inner. Ungraftable. |
| **`0x8edecc`** | **ToggleButton.SetState** | **THE toggle-save hook (graft129).** Clean prologue → grafts. Fires ONLY on a value set (user tap, or our `syncing`-wrapped swState), never on entrance anim. `a[0]` = inner ToggleButton (key via `swInner`, built from `sw+0x18`), `a[1]` = new bool. |
| **`0x7b3b84`** | **NumericStepper.RefreshView** | **stepper-save hook** (`NS.refresh`, modstab ~L522). Must be **warm** (grafted into IPA) or steppers don't persist. |
| `0x8EDBD0` | ToggleButtonGroup.Select | pip-save hook (modstab ~L574). Already works. |
| `0x8f6050` fields | — | SwitchButton.SetState(this, bool state, bool animate, ptr). `field_0x3c` = animation target float (0/1). `field_0x18` = inner ToggleButton. |

Menu-build warm classes (telemetry false-flagged): GlobalMenuModalView/Presenter, OptionModalPresenter/View,
OptionLeftContent/RightContent, ToggleButtonGroup, **NumericStepper** (added this session).

--------------------------------------------------------------------------------
## 3. The graft build pipeline (and its two traps)
Edit per-mod sources in `diag/*-logic.js`, then regenerate + assemble + repack. **Never hand-edit
`drop/ffec-mods.js`.**

Canonical full regen (ALWAYS pass both `--harvest` and `--cold`):
```
rm -f diag/graft_prologues.json
py.exe -3.11 -I diag/gen_graft_manifest.py  --harvest diag/_dev_harvest.txt --cold diag/graft_cold_firstfire.txt
py.exe -3.11 -I diag/gen_graft_prologues.py
py.exe -3.11 -I diag/gen_graft_manifest.py  --harvest diag/_dev_harvest.txt --cold diag/graft_cold_firstfire.txt
./assemble.sh
py.exe -3.11 -I -u diag/build_graft_subset.py diag/subsets/graft_targets_ipa.txt FF7EC-ship-txm-graftNNN-unsigned.ipa
```

**TRAP 1 — the harvest/cold args are mandatory.** Without `--harvest diag/_dev_harvest.txt` the manifest
drops the ~92 runtime-resolved RVAs the static scan can't see (267 → 176; swaps/grafts collapse). Without
`--cold diag/graft_cold_firstfire.txt` you lose 2 data-driven cold flags (AssetBundle.LoadAsset 0x70120f0,
and historically NumericStepper.RefreshView 0x7b3b84 — now force-warm) → under-protected A18. The known-good
graft126 manifest = 267 RVAs {graft 152, swap 59, skip 56}, cold_home 26. Always diff a regen against the
baked `__GRAFTMAP` in a known-good bundle; a correct single-RVA change shows exactly 1 route diff.

**TRAP 2 — prologue ordering.** `gen_graft_prologues.py` measures only `route==graft` RVAs and rewrites
`graft_prologues.json`. The 12 **reloc-unsafe** landmines (cbz/b in the first 12 displaced bytes, e.g.
`0x8f29f4` SingleTapButton.SetEnabled — the original Home crash) must be measured **while still routed
graft**, or their reloc flags get wiped and they re-graft → EXC_BAD_ACCESS at Home. Hence: delete the
prologues json → manifest (landmines graft) → prologues (flags 12) → manifest (reroutes 12 → skip).

**Routing model** (`gen_graft_manifest.py`):
- `graft_audit.json` (`targets[]`, 238 rows) resolves each RVA: `class` DIRECT→route `graft`,
  VTABLE/DEVIRT?→`swap`, absent→UNRESOLVED→`skip`. To graft a NEW RVA, append a row
  `{"rva":"0x…","class":"DIRECT","method":"Ns.Cls :: M","slot":null}` (this session added `0x8edecc`).
- `route graft` → gum-graft trampoline (zero `__text`). `route swap` → vtable/MethodInfo pointer swap
  (zero `__text`; needs `ffec-namemap-swap.json`). `route skip` → prelude guard logs + no-op under TXM.
- `cold_home` = graft RVA that executes in the Home-idle window (20-60 s, `--cold`) OR in HOME_COLD_CLASSES
  OR owned by a delayed mod — EXCLUDED from `graft_targets_ipa.txt` (the A18-safe ship set). iPad-only set is
  `graft_targets_all.txt`. `WARM_MENU_CLASSES` overrides cold for menu widgets the telemetry false-flags.
- Outputs: `diag/graft_manifest.json` (+ baked into the bundle by assemble.sh as `var __GRAFTMAP=…`),
  `diag/subsets/graft_targets_ipa.txt` (feed to build_graft_subset.py), `graft_targets_all.txt`.

`build_graft_subset.py`: TEMPLATE=FF7EC-patch2-unsigned.ipa, BUNDLE=drop/ffec-mods.js, grafts the listed RVAs
into UnityFramework (+32768 island), repacks the 1.27 GB IPA. The IPA's baked bundle == drop at build time.

--------------------------------------------------------------------------------
## 4. Device test harness (`diag/ios_dev.py`) + the override rule
Loader precedence: **Documents/ffec/ffec-mods.js (testing override, WINS)** > Library/ffec-upd (server) >
baked `.app` bundle. Commands: `push [src]` (default drop/ffec-mods.js), `clear`, `status`, `log [N]`,
`loader [N]`, `follow`, `noupdate [on]`. No log-reset cmd — truncate `LOG` via the inline python in §1.

**CRITICAL (we hit this 3×): after ANY rebuild, re-push the matching bundle.** The override's `__GRAFTMAP`
and the installed binary's grafted set MUST agree, or the prelude mis-attaches to wrong island addresses →
**immediate crash**. graft126/127/128/129 each grafted a DIFFERENT set, so a graft127-binary + graft126-override
crashes. Compare: `status` shows the testing-copy size; the baked `__GRAFTMAP` 0x8edecc/0x7b3b84 routes must
match the IPA you installed. Device UDID is env `FFEC_IOS_UDID`, never hard-coded. WSL can't reach the frida
port — run everything via `py.exe`.

--------------------------------------------------------------------------------
## 5. Files changed this session
- `diag/ffec-modstab-logic.js` — added `swInner` map (keyed by `sw+0x18`), populated at row registration
  (~L413) and cleared on reset (~L657); switch-flip hook moved from `0x8f63e4` to **`0x8edecc`**
  (ToggleButton.SetState), reads `a[1]&1`, keyed via `swInner[a[0]]` (~L689).
- `diag/gen_graft_manifest.py` — `WARM_MENU_CLASSES += NumericStepper` (unbreaks stepper save).
- `diag/graft_audit.json` — added `0x8edecc` DIRECT (ToggleButton.SetState). Backup: `graft_audit.json.bak`.
- `diag/graft_cold_firstfire.txt` — NEW. Reconstructed first-fire cold telemetry (AssetBundle.LoadAsset
  0x70120f0, NumericStepper.RefreshView 0x7b3b84) so a clean `--cold` reproduces graft126's cold set.
  RefreshView is now force-warm via WARM_MENU_CLASSES; the file line is harmless (WARM overrides it).
- `diag/gen_graft_prologues.py` — (earlier in the arc) the reloc_unsafe capstone screen.
- IPAs: graft129 current (127/128 stale).

Not committed yet — commit only after graft129 is device-confirmed (CLAUDE.md rule). Never commit IPAs/dumps/
logs/UDIDs; `.gitignore` is a whitelist.

--------------------------------------------------------------------------------
## 6. Open work (priority order)
1. ~~Confirm graft129 on device~~ — DONE 2026-12-03: toggles + steppers persist, mods work in a fight.
2. **Shop-cols layout bug** — FIXED build-side 2026-12-03, DEVICE-TEST PENDING. Symptom: `shopcols=5` shows 5
   columns but rows keep full height (heavy padding, ~1 row), log `[shop-cols] … row grown … height not known yet`.
   NOT a logic bug — a graft-coverage bug. Root cause: the row-height `HOOK.replace` is on
   `ShopProductList.IInfiniteScroller.GetCellSize` (`UF+0x1b3675c`), route=**swap** (VTABLE interface, slot 18).
   That method returns `float` + takes an `int`, so `passthrough=False`, and the swap adapter's all-pointer
   trampoline can't carry a v-register return → it was SKIPPED under TXM (`SKIP-swap-needs-typed-trampoline`).
   So `GetCellSize` never got replaced, `SIZE` was never computed, rows never shrank. (Columns still grew because
   `RefreshView` is route=graft.) **Fix = the typed trampoline the adapter comment always anticipated:**
   - `gen_graft_manifest.py` now bakes `natsig {ret,args}` per swap RVA (float/double→v-reg, int→`int`, else
     `pointer`; `None` for UniTask/FrameData by-value struct returns → those stay skip). `GetCellSize` →
     `{ret:'float', args:['pointer','pointer','int','pointer']}`.
   - `ffec-prelude.js` `ensureRec` builds a typed `NativeCallback`/`NativeFunction` from `natsig` when not
     passthrough (return-value shim is now type-aware); `swapReplace` uses `rec.sret/rec.sargs`.
   - `retrySwap` stays at the proven ~18 s bounded window. (14aff94 extended it to a ~10 min poll to catch a
     late-opening shop class — that REGRESSED boot: polling s_TypeInfoTable / scanning vtables for minutes races
     il2cpp class-init during title→Home and intermittently corrupts a mid-init vtable → infinite pre-title/Home
     load. Reverted 12-03. On the iPad `ShopProductList` is live at mod load, so `GetCellSize` installs
     immediately — `vtable-replace UF+0x1b3675c slot=18` in the stuck-boot log confirmed the natsig trampoline
     itself is fine. If the A18 shop ever opens past the 18 s window, re-poke it from an explicit POST-HOME
     trigger, never background boot-window polling.) `ensureRec`/`swapReplace`/`HOOK.attach|replace` swap
     dispatch are now try/caught so a bad signature can't wedge a mod's load.
   Verified: graft set byte-identical to graft129 (graft129 IPA still valid, **no re-graft/reinstall** —
   push the new bundle override only), bundle parses, 48/59 swaps hook under TXM (was 47). **To test:** push
   bundle, boot should reach Home normally; open a shop with `shopcols=5`; expect short rows that stack, log
   `vtable-replace … 0x1b3675c` (not SKIP) and `GetCellSize(… ) H -> h`. Only 1 swap RVA was
   non-passthrough-but-expressible; the other 11 are struct returns (still skip under TXM, run on iPad).
3. **First real A18 iPhone install/test** — confirm which device graft127/129 ran on; the whole TXM/cold_home
   apparatus is for A18 iOS26-27. iPad (iOS 17.6.1, M1) has no TXM cold-page check (grafts cold pages fine via
   `graft_targets_all.txt`), so an iPad pass does NOT validate A18.
4. **(deferred) gum-graft Arm64Relocator patch** — emit PC-relative `adrp+add` for displaced far branch
   targets to reclaim the 12 reloc-unsafe landmines (BattleResultModalBaseView.SetActivePlayAgain,
   DungeonSystem.Update, AddAtbGaugePresenter.UpdateSlider, SimpleModalPresenter.Setup*, Dropdown…, Gacha…).
   See the memory note `ffec-ios-graft-bisect`.

--------------------------------------------------------------------------------
## 7. Cross-platform note (architecture directive)
Mods are authored PC-first and ported both ways (PC ⇄ Android ⇄ iOS). Keep ALL TXM routing encapsulated in
`ffec-prelude.js` + `gen_graft_manifest.py` so individual `diag/*-logic.js` files stay standard cross-platform
Frida JS. The `0x8edecc` hook is an iOS-RVA-specific line (modstab already carries iOS RVAs); the PC/Android
builds hook their own equivalent of the SwitchButton onValueChanged and are unaffected. `diag/xport.py`
translates PC RVAs → iOS RVA + Android bridge line; `diag/ffec-bridge.js` is the frida-il2cpp-bridge API on iOS.
