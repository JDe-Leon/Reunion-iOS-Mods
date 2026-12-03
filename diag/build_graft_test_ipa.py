#!/usr/bin/env python3
"""build_graft_test_ipa.py — TEST IPA: combo4 ship build + UnityFramework GRAFTED (gum-graft, patched).

Same as build_ship_ipa.py, but before repacking it runs our RANGE-INDEPENDENT gum-graft (patched
gumdarwingrafter.c: adrp+add+br redirect, +-4GB) on UnityFramework at every static entry-hook RVA the
mods use (diag/graft_targets.txt). Grafted + re-signed, Interceptor claims the blessed trampoline instead
of writing UnityFramework's signed __TEXT -> under TXM (A18) the mod hooks stop SIGBUS'ing.

PURPOSE of this build: validate on the M1 iPad FIRST (no TXM) that the grafted binary still BOOTS past
Arxan/combo4 and the grafted-function hooks still work. Then the same build proves the TXM benefit on A18.

NOT the ship build. Output: FF7EC-graft-test-unsigned.ipa. The 3 non-entry mod sites (drawoutfit Setup+0x1ac,
framelift/reunionpc patchCode) are NOT grafted here (computed addrs) — they stay on the runtime path (fine on
the no-TXM iPad); they get static build-time patches only once the graft mechanism is device-proven.

Run on Windows:  py.exe -I -u diag/build_graft_test_ipa.py
"""
import os, plistlib, re, shutil, subprocess, sys, tempfile, zipfile

BUILD    = r"C:\Ever Crisis\ff7ec-ios-build"
TEMPLATE = os.path.join(BUILD, "FF7EC-patch2-unsigned.ipa")
WRAPPER  = os.path.join(BUILD, "diag", "out", "libffecmods.dylib")
GADGET   = os.path.join(BUILD, "diag", "out", "FridaGadget-arm64.dylib")
CONFIG   = os.path.join(BUILD, "Frameworks", "FridaGadget.config")
LOADER   = os.path.join(BUILD, "Frameworks", "ffec-loader.js")
BUNDLE   = os.path.join(BUILD, "drop", "ffec-mods.js")
TARGETS  = os.path.join(BUILD, "diag", "graft_targets.txt")
OUT      = os.path.join(BUILD, "FF7EC-graft-test-unsigned.ipa")
# patched gum-graft built in WSL from frida-gum @17.30.0 (range-independent redirect)
GUMGRAFT_WSL = "/root/frida-gum-src/build/tools/gum-graft"

for p in (TEMPLATE, WRAPPER, GADGET, CONFIG, LOADER, BUNDLE, TARGETS):
    if not os.path.exists(p): raise SystemExit("missing: " + p)

rvas = [l.strip() for l in open(TARGETS) if l.strip() and l.strip().startswith("0x")]
print("[*] graft targets: %d RVAs from %s" % (len(rvas), os.path.basename(TARGETS)))

def wsl(*args, **kw):
    return subprocess.run(["wsl.exe", "-u", "root", "-e", *args],
                          capture_output=True, text=True, **kw)

# sanity: patched gum-graft present in WSL
r = wsl("bash", "-lc", "test -x %s && echo OK || echo NO" % GUMGRAFT_WSL)
if "OK" not in r.stdout: raise SystemExit("patched gum-graft not found in WSL at " + GUMGRAFT_WSL)

work = tempfile.mkdtemp(prefix="graft_")
try:
    with zipfile.ZipFile(TEMPLATE) as z: z.extractall(work)
    app = next(os.path.join(work, "Payload", n) for n in os.listdir(os.path.join(work, "Payload")) if n.endswith(".app"))
    fw = os.path.join(app, "Frameworks")
    uf = os.path.join(fw, "UnityFramework.framework", "UnityFramework")
    if not os.path.exists(uf): raise SystemExit("UnityFramework not found at " + uf)
    sz0 = os.path.getsize(uf)

    # --- GRAFT UnityFramework in place (WSL) ---
    uf_wsl = wsl("wslpath", "-a", uf).stdout.strip()
    if not uf_wsl: raise SystemExit("wslpath failed for " + uf)
    cmd = GUMGRAFT_WSL + " " + " ".join("-i " + r for r in rvas) + " '%s'" % uf_wsl
    print("[*] grafting UnityFramework (%.0f MB) at %d entries ..." % (sz0/1e6, len(rvas)))
    g = wsl("bash", "-lc", cmd)
    out = (g.stdout or "") + (g.stderr or "")
    if "Unable to graft" in out or "error" in out.lower():
        raise SystemExit("[!] gum-graft reported a problem:\n" + out.strip())
    sz1 = os.path.getsize(uf)
    if sz1 <= sz0:
        raise SystemExit("[!] UnityFramework did not grow (%d -> %d) — graft produced no island" % (sz0, sz1))
    print("[+] grafted: UnityFramework %d -> %d bytes (+%d = island)" % (sz0, sz1, sz1 - sz0))

    # --- normal ship payload ---
    shutil.copyfile(WRAPPER, os.path.join(fw, "libffecmods.dylib"))
    shutil.copyfile(GADGET,  os.path.join(fw, "FridaGadget.dylib"))
    shutil.copyfile(CONFIG,  os.path.join(fw, "FridaGadget.config"))
    shutil.copyfile(LOADER,  os.path.join(fw, "ffec-gadget.js"))
    shutil.copyfile(BUNDLE,  os.path.join(fw, "ffec-bundled.js"))
    for stale in ("libffecmods.config", "ffec-interceptor-test.js", "ffec-mods.js", "ffec-diag.js", "listen.config"):
        q = os.path.join(fw, stale)
        if os.path.exists(q): os.remove(q)
    print("[*] payload: wrapper + gadget + loader + bundled mods")

    info = os.path.join(app, "Info.plist")
    with open(info, "rb") as f: pl = plistlib.load(f)
    for k in ("UIFileSharingEnabled", "LSSupportsOpeningDocumentsInPlace"): pl[k] = True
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
    print("[+] done: %s (%.1f MB)" % (OUT, os.path.getsize(OUT)/1e6))
    print("[i] GRAFTED TEST build. Sign + install, test on the iPad FIRST (boot/Arxan), then the A18 (TXM).")
finally:
    shutil.rmtree(work, ignore_errors=True)
