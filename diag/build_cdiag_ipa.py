#!/usr/bin/env python3
"""
Assemble FF7EC-cdiag-unsigned.ipa from an existing gadget build, swapping in our
compiled diagnostic dylib and removing the loose Frida files (no config to drop).

Usage (Windows):
    python build_cdiag_ipa.py
    python build_cdiag_ipa.py --template FF7EC-modded-unsigned.ipa --dylib out/libffecmods.dylib

Produces: FF7EC-cdiag-unsigned.ipa  (then sign in Sideloadly exactly like the others).
Stdlib only.
"""
import argparse, os, plistlib, shutil, sys, tempfile, zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
BUILD = os.path.dirname(HERE)  # ...\ff7ec-ios-build

def find_app_dir(root):
    payload = os.path.join(root, "Payload")
    for name in os.listdir(payload):
        if name.endswith(".app"):
            return os.path.join(payload, name)
    raise SystemExit("no Payload/*.app in template IPA")

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--template", default=os.path.join(BUILD, "FF7EC-modded-unsigned.ipa"))
    ap.add_argument("--dylib",    default=os.path.join(HERE, "out", "libffecmods.dylib"))
    ap.add_argument("--unityfw",  default=None, help="patched UnityFramework binary to swap in")
    ap.add_argument("--out",      default=os.path.join(BUILD, "FF7EC-cdiag-unsigned.ipa"))
    a = ap.parse_args()

    need = [a.template, a.dylib] + ([a.unityfw] if a.unityfw else [])
    for p in need:
        if not os.path.exists(p):
            raise SystemExit("missing: " + p)

    work = tempfile.mkdtemp(prefix="cdiag_")
    try:
        print("[*] extracting", a.template)
        with zipfile.ZipFile(a.template) as z:
            z.extractall(work)

        app = find_app_dir(work)
        fw = os.path.join(app, "Frameworks")
        print("[*] app:", os.path.relpath(app, work))

        # 1) swap the dylib
        dst = os.path.join(fw, "libffecmods.dylib")
        shutil.copyfile(a.dylib, dst)
        print("[*] replaced Frameworks/libffecmods.dylib (%d bytes)" % os.path.getsize(dst))

        # 1b) optionally swap in a patched UnityFramework
        if a.unityfw:
            ufw = os.path.join(fw, "UnityFramework.framework", "UnityFramework")
            if not os.path.exists(ufw):
                raise SystemExit("UnityFramework not found at " + ufw)
            shutil.copyfile(a.unityfw, ufw)
            print("[*] replaced UnityFramework (%d bytes)" % os.path.getsize(ufw))

        # 2) remove loose Frida files (not used by the compiled diag)
        for loose in ("libffecmods.config", "ffec-mods.js", "ffec-diag.js"):
            p = os.path.join(fw, loose)
            if os.path.exists(p):
                os.remove(p); print("[*] removed Frameworks/" + loose)

        # 3) ensure Documents is retrievable for pulling ffdiag.log
        info = os.path.join(app, "Info.plist")
        with open(info, "rb") as f:
            pl = plistlib.load(f)
        fmt = plistlib.FMT_BINARY
        changed = False
        for k in ("UIFileSharingEnabled", "LSSupportsOpeningDocumentsInPlace"):
            if pl.get(k) is not True:
                pl[k] = True; changed = True
        with open(info, "wb") as f:
            plistlib.dump(pl, f, fmt=fmt)
        print("[*] Info.plist file-sharing flags:", "set" if changed else "already set")

        # 4) drop any stale code signature (Sideloadly re-signs)
        sig = os.path.join(app, "_CodeSignature")
        if os.path.isdir(sig):
            shutil.rmtree(sig); print("[*] dropped stale _CodeSignature")

        # 5) repack
        if os.path.exists(a.out):
            os.remove(a.out)
        print("[*] repacking ->", a.out)
        with zipfile.ZipFile(a.out, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as z:
            for base, _dirs, files in os.walk(work):
                for fn in files:
                    full = os.path.join(base, fn)
                    arc = os.path.relpath(full, work).replace("\\", "/")
                    z.write(full, arc)
        print("[+] done: %s (%.1f MB)" % (a.out, os.path.getsize(a.out) / 1e6))
    finally:
        shutil.rmtree(work, ignore_errors=True)

if __name__ == "__main__":
    main()
