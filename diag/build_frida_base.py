#!/usr/bin/env python3
"""Build FF7EC-frida-base.ipa: the ORIGINAL decrypted app with only check #1 patched
(UnityFramework swapped), no injected dylib. Sideloadly will add its own Frida gadget."""
import os, plistlib, shutil, tempfile, zipfile

ORIG = r"C:\Ever Crisis\com.square-enix.ff7ecww_4.0.10_und3fined.ipa"
SCRATCH = r"C:\Users\user\AppData\Local\Temp\claude\d7480d82c6a2b703\788fff63-39eb-4398-baf2-a639720ac435\scratchpad"
UFW = os.path.join(SCRATCH, "UnityFramework.patched2.bin")         # patch #1 + #2
OUT = r"C:\Ever Crisis\ff7ec-ios-build\FF7EC-clean.ipa"

for p in (ORIG, UFW):
    assert os.path.exists(p), "missing " + p

work = tempfile.mkdtemp(prefix="fridabase_")
try:
    print("[*] extracting", ORIG)
    with zipfile.ZipFile(ORIG) as z:
        z.extractall(work)
    app = next(os.path.join(work, "Payload", n)
               for n in os.listdir(os.path.join(work, "Payload")) if n.endswith(".app"))
    print("[*] app:", os.path.relpath(app, work))

    ufw = os.path.join(app, "Frameworks", "UnityFramework.framework", "UnityFramework")
    assert os.path.exists(ufw), "UnityFramework not found"
    shutil.copyfile(UFW, ufw)
    print("[*] swapped UnityFramework (patch #1)")

    info = os.path.join(app, "Info.plist")
    with open(info, "rb") as f:
        pl = plistlib.load(f)
    for k in ("UIFileSharingEnabled", "LSSupportsOpeningDocumentsInPlace"):
        pl[k] = True
    with open(info, "wb") as f:
        plistlib.dump(pl, f, fmt=plistlib.FMT_BINARY)
    print("[*] Info.plist file-sharing flags set")

    sig = os.path.join(app, "_CodeSignature")
    if os.path.isdir(sig):
        shutil.rmtree(sig); print("[*] dropped stale _CodeSignature")

    if os.path.exists(OUT):
        os.remove(OUT)
    print("[*] repacking ->", OUT)
    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as z:
        for base, _d, files in os.walk(work):
            for fn in files:
                full = os.path.join(base, fn)
                z.write(full, os.path.relpath(full, work).replace("\\", "/"))
    print("[+] done: %s (%.1f MB)" % (OUT, os.path.getsize(OUT) / 1e6))
finally:
    shutil.rmtree(work, ignore_errors=True)
