#!/usr/bin/env python3
"""build_vanilla_ipa.py - the tester's clean handoff build: stock game + loader infra, mods DISABLED and the
server FROZEN off.

Same payload/signing path as build_graft_subset.py but:
  - ZERO grafts (pristine UnityFramework - no Arxan/reloc risk; the stable iPad baseline).
  - the baked bundle is the no-op blank (diag/ffec-bundled-blank.js) -> boots vanilla.
  - a Frameworks/ffec-frozen marker is added -> the (frozen-aware) loader never runs OR fetches a server update,
    not even one already cached in Library, so the server can't push mods that crash the game.

The gadget + loader are still shipped, so later (no reinstall):
  - drop <app>/Documents/ffec/ffec-mods.js  -> runs our mods (testing copy wins over everything, frozen or not).
  - drop <app>/Documents/ffec/allow-update  -> turns the server back on.

Usage (Windows):
  py.exe -I -u diag/build_vanilla_ipa.py [OUT-name.ipa]
"""
import os, plistlib, shutil, sys, tempfile, zipfile

BUILD    = r"C:\Ever Crisis\ff7ec-ios-build"
TEMPLATE = os.path.join(BUILD, "FF7EC-patch2-unsigned.ipa")
WRAPPER  = os.path.join(BUILD, "diag", "out", "libffecmods.dylib")
GADGET   = os.path.join(BUILD, "diag", "out", "FridaGadget-arm64.dylib")
CONFIG   = os.path.join(BUILD, "Frameworks", "FridaGadget.config")
LOADER   = os.path.join(BUILD, "Frameworks", "ffec-loader.js")
BUNDLE   = os.path.join(BUILD, "diag", "ffec-bundled-blank.js")   # <- no-op blank, not drop/ffec-mods.js
FROZEN   = os.path.join(BUILD, "diag", "ffec-frozen")             # <- marker that freezes the loader

OUT = (sys.argv[1] if len(sys.argv) > 1 else "FF7EC-vanilla-frozen-unsigned.ipa")
OUT = OUT if os.path.isabs(OUT) else os.path.join(BUILD, OUT)

for p in (TEMPLATE, WRAPPER, GADGET, CONFIG, LOADER, BUNDLE, FROZEN):
    if not os.path.exists(p): raise SystemExit("missing: " + p)

work = tempfile.mkdtemp(prefix="vanilla_")
try:
    with zipfile.ZipFile(TEMPLATE) as z: z.extractall(work)
    app = next(os.path.join(work, "Payload", n) for n in os.listdir(os.path.join(work, "Payload")) if n.endswith(".app"))
    fw = os.path.join(app, "Frameworks")
    uf = os.path.join(fw, "UnityFramework.framework", "UnityFramework")
    if not os.path.exists(uf): raise SystemExit("UnityFramework not found at " + uf)
    print("[*] ZERO grafts -> pristine UnityFramework (%.0f MB)" % (os.path.getsize(uf) / 1e6))

    shutil.copyfile(WRAPPER, os.path.join(fw, "libffecmods.dylib"))
    shutil.copyfile(GADGET,  os.path.join(fw, "FridaGadget.dylib"))
    shutil.copyfile(CONFIG,  os.path.join(fw, "FridaGadget.config"))
    shutil.copyfile(LOADER,  os.path.join(fw, "ffec-gadget.js"))
    shutil.copyfile(BUNDLE,  os.path.join(fw, "ffec-bundled.js"))
    shutil.copyfile(FROZEN,  os.path.join(fw, "ffec-frozen"))
    for stale in ("libffecmods.config", "ffec-interceptor-test.js", "ffec-mods.js", "ffec-diag.js", "listen.config"):
        q = os.path.join(fw, stale)
        if os.path.exists(q): os.remove(q)
    print("[*] payload: wrapper + gadget + FROZEN loader + BLANK bundle + ffec-frozen marker")

    info = os.path.join(app, "Info.plist")
    with open(info, "rb") as f: pl = plistlib.load(f)
    for k in ("UIFileSharingEnabled", "LSSupportsOpeningDocumentsInPlace"): pl[k] = True   # Files-app drop-in
    pl["CADisableMinimumFrameDurationOnPhone"] = True
    with open(info, "wb") as f: plistlib.dump(pl, f, fmt=plistlib.FMT_BINARY)

    sig = os.path.join(app, "_CodeSignature")
    if os.path.isdir(sig): shutil.rmtree(sig)

    if os.path.exists(OUT): os.remove(OUT)
    print("[*] repacking -> " + OUT)
    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as z:
        for b, _d, fs in os.walk(work):
            for fn in fs:
                full = os.path.join(b, fn)
                z.write(full, os.path.relpath(full, work).replace("\\", "/"))
    print("[+] done: %s (%.1f MB)" % (OUT, os.path.getsize(OUT) / 1e6))
finally:
    shutil.rmtree(work, ignore_errors=True)
