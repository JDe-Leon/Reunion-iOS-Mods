#!/usr/bin/env python3
"""Assemble a Frida-GADGET IPA from the boots-to-title patch2 build: swap FridaGadget (as
libffecmods.dylib, the name the main exe's load command references) and drop in the gadget config +
auto-run script. Unlike build_cdiag_ipa.py this KEEPS the loose .config/.js (the gadget needs them)."""
import os, plistlib, shutil, sys, tempfile, zipfile

BUILD = r"C:\Ever Crisis\ff7ec-ios-build"
TEMPLATE = os.path.join(BUILD, "FF7EC-patch2-unsigned.ipa")
GADGET   = os.path.join(BUILD, "diag", "out", "FridaGadget-arm64.dylib")
CONFIG   = os.path.join(BUILD, "Frameworks", "libffecmods.config")
SCRIPT   = os.path.join(BUILD, "Frameworks", "ffec-interceptor-test.js")
OUT      = os.path.join(BUILD, "FF7EC-jit3-unsigned.ipa")
PRISTINE = os.path.join(BUILD, "diag", "out", "UnityFramework-pristine")  # swapped in if present (Build 3)

for p in (TEMPLATE, GADGET, CONFIG, SCRIPT):
    if not os.path.exists(p): raise SystemExit("missing: " + p)

work = tempfile.mkdtemp(prefix="gadget_")
try:
    with zipfile.ZipFile(TEMPLATE) as z: z.extractall(work)
    app = next(os.path.join(work, "Payload", n) for n in os.listdir(os.path.join(work, "Payload")) if n.endswith(".app"))
    fw = os.path.join(app, "Frameworks")

    shutil.copyfile(GADGET, os.path.join(fw, "libffecmods.dylib"))
    print("[*] gadget -> Frameworks/libffecmods.dylib (%.1f MB)" % (os.path.getsize(GADGET)/1e6))
    shutil.copyfile(CONFIG, os.path.join(fw, "libffecmods.config"))
    shutil.copyfile(SCRIPT, os.path.join(fw, "ffec-interceptor-test.js"))
    print("[*] added libffecmods.config + ffec-interceptor-test.js")
    if os.path.exists(PRISTINE):
        ufw = os.path.join(app, "Frameworks", "UnityFramework.framework", "UnityFramework")
        shutil.copyfile(PRISTINE, ufw)
        print("[*] swapped in PRISTINE UnityFramework (%.1f MB)" % (os.path.getsize(ufw)/1e6))
    # remove any stale android mod script so only our test script is present
    for stale in ("ffec-mods.js", "ffec-diag.js", "ffec-core.js"):
        q = os.path.join(fw, stale)
        if os.path.exists(q): os.remove(q); print("[*] removed stale " + stale)

    info = os.path.join(app, "Info.plist")
    with open(info, "rb") as f: pl = plistlib.load(f)
    for k in ("UIFileSharingEnabled", "LSSupportsOpeningDocumentsInPlace"):
        pl[k] = True
    with open(info, "wb") as f: plistlib.dump(pl, f, fmt=plistlib.FMT_BINARY)
    print("[*] file-sharing flags set")

    sig = os.path.join(app, "_CodeSignature")
    if os.path.isdir(sig): shutil.rmtree(sig); print("[*] dropped stale _CodeSignature")

    if os.path.exists(OUT): os.remove(OUT)
    print("[*] repacking -> " + OUT)
    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as z:
        for b, _d, fs in os.walk(work):
            for fn in fs:
                full = os.path.join(b, fn)
                z.write(full, os.path.relpath(full, work).replace("\\", "/"))
    print("[+] done: %s (%.1f MB)" % (OUT, os.path.getsize(OUT)/1e6))
finally:
    shutil.rmtree(work, ignore_errors=True)
