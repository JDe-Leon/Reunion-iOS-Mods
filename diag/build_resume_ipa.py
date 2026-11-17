#!/usr/bin/env python3
"""Resume-control build: proven combo4 wrapper + exported ffec_list_frozen/ffec_resume_frozen, gadget in
LISTEN mode on 127.0.0.1:27042. Drive the resume live from Frida (frida -H 127.0.0.1:27042 after
`pymobiledevice3 usbmux forward 27042 27042`). Output: FF7EC-resume-unsigned.ipa."""
import os, plistlib, shutil, tempfile, zipfile

BUILD = r"C:\Ever Crisis\ff7ec-ios-build"
TEMPLATE = os.path.join(BUILD, "FF7EC-patch2-unsigned.ipa")
WRAPPER  = os.path.join(BUILD, "diag", "out", "libffecmods-resume.dylib")   # <-- resume wrapper
GADGET   = os.path.join(BUILD, "diag", "out", "FridaGadget-arm64.dylib")
CONFIG   = os.path.join(BUILD, "listen.config")
SCRIPT   = os.path.join(BUILD, "Frameworks", "ffec-gadget.js")
OUT      = os.path.join(BUILD, "FF7EC-resume-unsigned.ipa")

for p in (TEMPLATE, WRAPPER, GADGET, CONFIG, SCRIPT):
    if not os.path.exists(p): raise SystemExit("missing: " + p)

work = tempfile.mkdtemp(prefix="resume_")
try:
    with zipfile.ZipFile(TEMPLATE) as z: z.extractall(work)
    app = next(os.path.join(work, "Payload", n) for n in os.listdir(os.path.join(work, "Payload")) if n.endswith(".app"))
    fw = os.path.join(app, "Frameworks")
    shutil.copyfile(WRAPPER, os.path.join(fw, "libffecmods.dylib")); print("[*] RESUME wrapper -> Frameworks/libffecmods.dylib (%d bytes)" % os.path.getsize(WRAPPER))
    shutil.copyfile(GADGET,  os.path.join(fw, "FridaGadget.dylib"));  print("[*] gadget  -> Frameworks/FridaGadget.dylib (%.1f MB)" % (os.path.getsize(GADGET)/1e6))
    shutil.copyfile(CONFIG,  os.path.join(fw, "FridaGadget.config"));  print("[*] LISTEN mode -> Frameworks/FridaGadget.config")
    shutil.copyfile(SCRIPT,  os.path.join(fw, "ffec-gadget.js"))
    for stale in ("libffecmods.config", "ffec-interceptor-test.js", "ffec-mods.js", "ffec-diag.js"):
        q = os.path.join(fw, stale)
        if os.path.exists(q): os.remove(q); print("[*] removed stale " + stale)
    info = os.path.join(app, "Info.plist")
    with open(info, "rb") as f: pl = plistlib.load(f)
    for k in ("UIFileSharingEnabled", "LSSupportsOpeningDocumentsInPlace"): pl[k] = True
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
