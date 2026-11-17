#!/usr/bin/env python3
"""REMOVAL experiment build: patch2 UnityFramework + NOP the monitor-spawn blr at file offset 0xacd8664,
log-only wrapper (libffecmods-logonly.dylib, no suspend), gadget in LISTEN mode. Output: FF7EC-removal-unsigned.ipa.
If the monitor never spawns, the game survives past ~40s with no [band] lines; if it still dies ~32s or logs
[band] threads, the spawn wasn't (fully) removed or a 2nd checker caught the patch."""
import os, plistlib, shutil, struct, tempfile, zipfile

BUILD = r"C:\Ever Crisis\ff7ec-ios-build"
TEMPLATE = os.path.join(BUILD, "FF7EC-patch2-unsigned.ipa")
WRAPPER  = os.path.join(BUILD, "diag", "out", "libffecmods-logonly.dylib")
GADGET   = os.path.join(BUILD, "diag", "out", "FridaGadget-arm64.dylib")
CONFIG   = os.path.join(BUILD, "listen.config")
SCRIPT   = os.path.join(BUILD, "Frameworks", "ffec-gadget.js")
OUT      = os.path.join(BUILD, "FF7EC-removal-unsigned.ipa")

SPAWN_OFF = 0xacd8664          # blr x8 -> monitor spawn chain
NOP       = b"\x1f\x20\x03\xd5"
BLR_X8    = b"\x00\x01\x3f\xd6"

for p in (TEMPLATE, WRAPPER, GADGET, CONFIG, SCRIPT):
    if not os.path.exists(p): raise SystemExit("missing: " + p)

work = tempfile.mkdtemp(prefix="removal_")
try:
    with zipfile.ZipFile(TEMPLATE) as z: z.extractall(work)
    app = next(os.path.join(work, "Payload", n) for n in os.listdir(os.path.join(work, "Payload")) if n.endswith(".app"))

    # --- patch UnityFramework: NOP the spawn blr ---
    uf = os.path.join(app, "Frameworks", "UnityFramework.framework", "UnityFramework")
    if not os.path.exists(uf):  # some layouts keep it directly under Frameworks/
        uf = os.path.join(app, "Frameworks", "UnityFramework")
    if not os.path.exists(uf): raise SystemExit("UnityFramework not found under " + app)
    with open(uf, "r+b") as f:
        f.seek(SPAWN_OFF); cur = f.read(4)
        if cur == NOP:
            print("[*] spawn blr already NOP'd (nothing to do)")
        elif cur != BLR_X8:
            raise SystemExit("[!] UF+0x%x = %s, expected blr x8 %s -- ABORT (wrong binary/offset)" %
                             (SPAWN_OFF, cur.hex(), BLR_X8.hex()))
        else:
            f.seek(SPAWN_OFF); f.write(NOP)
            print("[*] NOP'd monitor-spawn blr at UnityFramework+0x%x (%s -> %s)" % (SPAWN_OFF, BLR_X8.hex(), NOP.hex()))

    fw = os.path.join(app, "Frameworks")
    shutil.copyfile(WRAPPER, os.path.join(fw, "libffecmods.dylib")); print("[*] LOG-ONLY wrapper -> Frameworks/libffecmods.dylib (%d bytes)" % os.path.getsize(WRAPPER))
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
