#!/usr/bin/env python3
"""Live-monitoring build: same combo4 wrapper + dlopen gadget as build_wrapper_ipa.py, but the gadget is in
LISTEN mode (listen.config -> Frameworks/FridaGadget.config) instead of auto-loading a script. The gadget
opens 127.0.0.1:27042 on the device (reachable from the PC via `pymobiledevice3 usbmux forward 27042 27042`
then `frida -H 127.0.0.1:27042`), so scripts load/reload live with no reinstall. Output: FF7EC-listen-unsigned.ipa."""
import os, plistlib, shutil, tempfile, zipfile

BUILD = r"C:\Ever Crisis\ff7ec-ios-build"
TEMPLATE = os.path.join(BUILD, "FF7EC-patch2-unsigned.ipa")
WRAPPER  = os.path.join(BUILD, "diag", "out", "libffecmods.dylib")
GADGET   = os.path.join(BUILD, "diag", "out", "FridaGadget-arm64.dylib")
CONFIG   = os.path.join(BUILD, "listen.config")                       # <-- listen mode
SCRIPT   = os.path.join(BUILD, "Frameworks", "ffec-gadget.js")        # bundled but unused in listen mode
OUT      = os.path.join(BUILD, "FF7EC-listen-unsigned.ipa")

for p in (TEMPLATE, WRAPPER, GADGET, CONFIG, SCRIPT):
    if not os.path.exists(p): raise SystemExit("missing: " + p)

work = tempfile.mkdtemp(prefix="listen_")
try:
    with zipfile.ZipFile(TEMPLATE) as z: z.extractall(work)
    app = next(os.path.join(work, "Payload", n) for n in os.listdir(os.path.join(work, "Payload")) if n.endswith(".app"))
    fw = os.path.join(app, "Frameworks")
    shutil.copyfile(WRAPPER, os.path.join(fw, "libffecmods.dylib")); print("[*] wrapper -> Frameworks/libffecmods.dylib (%d bytes)" % os.path.getsize(WRAPPER))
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
