#!/usr/bin/env python3
"""build_ship_ipa.py — the UNTETHERED end-user IPA (combo4 script-mode + mods BAKED IN).

Same combo4 base as build_wrapper_ipa.py (patch2 UnityFramework: boot NOPs + the wrapper that SUSPENDS
the integrity-monitor threads and dlopens the Frida gadget), script-mode FridaGadget.config -> ffec-gadget.js
(the loader). THE DIFFERENCE vs build_wrapper_ipa.py: it also bakes the assembled mods in as
Frameworks/ffec-bundled.js — the exact file ffec-loader.js runs when there is no Documents/ffec/ffec-mods.js
override. Without this file the wrapper build has NO mods for an end user (it only reacts to a hand-dropped
script). End users then need ONLY: this IPA + on-device JIT (StikDebug / TrollStore / SideStore) + their own
signature. No PC, no tether.

SOURCE OF TRUTH: the bundle = drop/ffec-mods.js (the official validated baseline — fold ffec-reflect in first).
Run on Windows:  py.exe -I -u diag/build_ship_ipa.py
"""
import os, hashlib, plistlib, re, shutil, sys, tempfile, zipfile

BUILD    = r"C:\Ever Crisis\ff7ec-ios-build"
TEMPLATE = os.path.join(BUILD, "FF7EC-patch2-unsigned.ipa")
WRAPPER  = os.path.join(BUILD, "diag", "out", "libffecmods.dylib")   # combo4 wrapper (suspends monitors)
GADGET   = os.path.join(BUILD, "diag", "out", "FridaGadget-arm64.dylib")
CONFIG   = os.path.join(BUILD, "Frameworks", "FridaGadget.config")   # script mode -> ffec-gadget.js
LOADER   = os.path.join(BUILD, "Frameworks", "ffec-loader.js")       # the loader (testing copy > server update > bundled); shipped AS ffec-gadget.js
# (11-18: this used to read Frameworks/ffec-gadget.js, an untracked old Android-port script, not the loader)
BUNDLE   = os.path.join(BUILD, "drop", "ffec-mods.js")              # <-- the validated mods, baked as ffec-bundled.js
OUT      = os.path.join(BUILD, "FF7EC-ship-unsigned.ipa")

for p in (TEMPLATE, WRAPPER, GADGET, CONFIG, LOADER, BUNDLE):
    if not os.path.exists(p): raise SystemExit("missing: " + p)

# guard: the bundle must be the real assembled mods, not a stub or a diag drop
sz = os.path.getsize(BUNDLE)
txt = open(BUNDLE, encoding="utf-8", errors="replace").read()
if sz < 200_000 or "globalThis.HOOK" not in txt:
    raise SystemExit("BUNDLE looks wrong (%d bytes) — expected the assembled drop/ffec-mods.js" % sz)
# markers the diag modules themselves print / call (ffecR always DEFINES selftest; a comment may name a diag file)
if "[dtrace]" in txt or "coopprobe" in txt or re.search(r"^\s*(globalThis\.)?ffecR\.selftest\(\)", txt, re.M):
    print("[!] WARNING: bundle contains a diagnostic/probe module — ship a clean baseline, not a -wd/-probe drop")
if "ffecCoopFight" not in txt and "coop-fight" not in txt:
    print("[!] NOTE: bundle has no co-op fight module - run ./assemble.sh (co-op is in the default bundle since 11-18)")
lt = open(LOADER, encoding="utf-8").read()
if "__ffecUpdateCheck" not in lt: raise SystemExit("LOADER is not the updater loader: " + LOADER)
if "ffecR" not in txt:
    print("[!] NOTE: bundle has no ffecR (reflect layer not folded in yet) — Draw-Intro will still need the party warm-up")
print("[*] bundle: drop/ffec-mods.js  %.0f KB  sha256 %s" % (sz/1024, hashlib.sha256(txt.encode()).hexdigest()[:16]))

work = tempfile.mkdtemp(prefix="ship_")
try:
    with zipfile.ZipFile(TEMPLATE) as z: z.extractall(work)
    app = next(os.path.join(work, "Payload", n) for n in os.listdir(os.path.join(work, "Payload")) if n.endswith(".app"))
    fw = os.path.join(app, "Frameworks")

    shutil.copyfile(WRAPPER, os.path.join(fw, "libffecmods.dylib")); print("[*] wrapper -> Frameworks/libffecmods.dylib (%d bytes)" % os.path.getsize(WRAPPER))
    shutil.copyfile(GADGET,  os.path.join(fw, "FridaGadget.dylib"));  print("[*] gadget  -> Frameworks/FridaGadget.dylib (%.1f MB)" % (os.path.getsize(GADGET)/1e6))
    shutil.copyfile(CONFIG,  os.path.join(fw, "FridaGadget.config"))
    shutil.copyfile(LOADER,  os.path.join(fw, "ffec-gadget.js"))
    shutil.copyfile(BUNDLE,  os.path.join(fw, "ffec-bundled.js"));    print("[*] mods    -> Frameworks/ffec-bundled.js (BAKED IN, %.0f KB)" % (sz/1024))
    print("[*] added FridaGadget.config + ffec-gadget.js (loader) + ffec-bundled.js (mods)")

    # strip any stale scripts/configs so only the ship set remains
    for stale in ("libffecmods.config", "ffec-interceptor-test.js", "ffec-mods.js", "ffec-diag.js", "listen.config"):
        q = os.path.join(fw, stale)
        if os.path.exists(q): os.remove(q); print("[*] removed stale " + stale)

    info = os.path.join(app, "Info.plist")
    with open(info, "rb") as f: pl = plistlib.load(f)
    for k in ("UIFileSharingEnabled", "LSSupportsOpeningDocumentsInPlace"): pl[k] = True   # lets users drop an override / export logs
    pl["CADisableMinimumFrameDurationOnPhone"] = True   # 11-26: lets the Frame Rate mod's 120 run on ProMotion iPhones (iPads need nothing)
    with open(info, "wb") as f: plistlib.dump(pl, f, fmt=plistlib.FMT_BINARY)
    print("[*] file-sharing flags set")

    sig = os.path.join(app, "_CodeSignature")
    if os.path.isdir(sig): shutil.rmtree(sig); print("[*] dropped stale _CodeSignature (re-sign on install)")

    if os.path.exists(OUT): os.remove(OUT)
    print("[*] repacking -> " + OUT)
    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as z:
        for b, _d, fs in os.walk(work):
            for fn in fs:
                full = os.path.join(b, fn)
                z.write(full, os.path.relpath(full, work).replace("\\", "/"))
    print("[+] done: %s (%.1f MB)" % (OUT, os.path.getsize(OUT)/1e6))
    print("[i] end users: install + enable on-device JIT (StikDebug/TrollStore/SideStore) + sign with their cert. No PC.")
finally:
    shutil.rmtree(work, ignore_errors=True)
