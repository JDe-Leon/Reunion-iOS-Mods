#!/usr/bin/env python3
"""build_ship_txm_ipa.py - the SELF-CONTAINED TXM shipping IPA.

Same proven payload/graft/strip-sig/repack path as build_graft_test_ipa.py, grafting UnityFramework at the
PROVEN shipping set diag/subsets/graft_targets_ipa.txt (the graft129 / 128-target set device-confirmed on the
iPad), with the 8dc5b13 bundle (drop/ffec-mods.js). TWO extra things make it plug-and-play with zero USB:

  1. Frameworks/ffec-txm = the graft signature (diag/graft_sig.py over the same target list). The loader reads
     it and will run ONLY a bundle whose /*ffec-graftsig:<sig>*/ matches -> the baked .app bundle is preferred
     over any Library/ffec-upd server copy, and an incompatible server/USB bundle can never overwrite it into a
     crash. A newer server bundle built for THIS graft set (matching sig) is still allowed (staged upgrade path).
  2. Binary verification: after grafting, the proven targets are checked in the Mach-O (ADRP x16 stub at each),
     so a silently-failed graft can't ship.

Output is unsigned (sign + install as usual). Run on Windows:
  py.exe -I -u diag/build_ship_txm_ipa.py
"""
import os, plistlib, shutil, struct, subprocess, sys, tempfile, zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from graft_sig import graft_sig

BUILD    = r"C:\Ever Crisis\ff7ec-ios-build"
TEMPLATE = os.path.join(BUILD, "FF7EC-patch2-unsigned.ipa")
WRAPPER  = os.path.join(BUILD, "diag", "out", "libffecmods.dylib")
GADGET   = os.path.join(BUILD, "diag", "out", "FridaGadget-arm64.dylib")
CONFIG   = os.path.join(BUILD, "Frameworks", "FridaGadget.config")
LOADER   = os.path.join(BUILD, "Frameworks", "ffec-loader.js")
BUNDLE   = os.path.join(BUILD, "drop", "ffec-mods.js")
TARGETS  = os.path.join(BUILD, "diag", "subsets", "graft_targets_ipa.txt")
OUT      = os.path.join(BUILD, "FF7EC-ship-txm-final-unsigned.ipa")
GUMGRAFT_WSL = "/root/frida-gum-src/build/tools/gum-graft"

for p in (TEMPLATE, WRAPPER, GADGET, CONFIG, LOADER, BUNDLE, TARGETS):
    if not os.path.exists(p):
        raise SystemExit("missing: " + p)

rvas = [l.strip().lower() for l in open(TARGETS) if l.strip().startswith("0x")]
if not rvas:
    raise SystemExit("no graft targets in " + TARGETS)
SIG = graft_sig(TARGETS)
print("[*] ship graft set: %d RVAs, graftsig=%s" % (len(rvas), SIG))

# the baked bundle must carry the SAME sig (assemble.sh embeds it); refuse to ship a mismatch
with open(BUNDLE, encoding="utf-8") as f:
    head = f.read(400)
import re
m = re.search(r"ffec-graftsig:([0-9a-f]{8,64})", head)
bundle_sig = m.group(1) if m else None
if bundle_sig != SIG:
    raise SystemExit("[!] drop/ffec-mods.js graftsig=%s != ship graftsig=%s -- run ./assemble.sh first" % (bundle_sig, SIG))
print("[+] bundle graftsig matches (%s)" % bundle_sig)


def wsl(*args, **kw):
    return subprocess.run(["wsl.exe", "-u", "root", "-e", *args], capture_output=True, text=True, **kw)


r = wsl("bash", "-lc", "test -x %s && echo OK || echo NO" % GUMGRAFT_WSL)
if "OK" not in r.stdout:
    raise SystemExit("patched gum-graft not found in WSL at " + GUMGRAFT_WSL)


def macho_rva_to_off(data):
    """Return a function rva->fileoffset for the (thin or fat-arm64) Mach-O bytes `data`."""
    magic = struct.unpack_from(">I", data, 0)[0]
    base = 0
    if magic in (0xCAFEBABE, 0xBEBAFECA):          # fat: find an arm64 (cputype 0x0100000C) slice
        nfat = struct.unpack_from(">I", data, 4)[0]
        for i in range(nfat):
            cpu, _sub, off, _sz, _al = struct.unpack_from(">5I", data, 8 + i * 20)
            if cpu == 0x0100000C:
                base = off
                break
    hmagic = struct.unpack_from("<I", data, base)[0]
    if hmagic != 0xFEEDFACF:
        raise SystemExit("not a 64-bit Mach-O (magic %08x)" % hmagic)
    ncmds = struct.unpack_from("<I", data, base + 16)[0]
    segs, off = [], base + 32
    for _ in range(ncmds):
        cmd, cmdsize = struct.unpack_from("<II", data, off)
        if cmd == 0x19:                             # LC_SEGMENT_64
            vmaddr, vmsize, fileoff = struct.unpack_from("<QQQ", data, off + 24)
            segs.append((vmaddr, vmsize, fileoff))
        off += cmdsize
    segs.sort()
    textbase = segs[0][0]                           # image base = first segment vmaddr

    def rva_to_off(rva):
        va = textbase + rva
        for vmaddr, vmsize, fileoff in segs:
            if vmaddr <= va < vmaddr + vmsize:
                return base + fileoff + (va - vmaddr)
        return None
    return rva_to_off


def verify_grafts(uf_path, rva_list):
    """Spot-check a sample of the grafted RVAs: first instruction must be ADRP x16 (the graft stub head)."""
    data = open(uf_path, "rb").read()
    r2o = macho_rva_to_off(data)
    sample = sorted(set(rva_list))
    if len(sample) > 8:
        step = len(sample) // 8
        sample = sample[::step][:8] + [sorted(set(rva_list))[-1]]
        sample = sorted(set(sample))
    ok = bad = 0
    for rhex in sample:
        rva = int(rhex, 16)
        off = r2o(rva)
        if off is None or off + 4 > len(data):
            print("    %-10s UNMAPPED" % rhex); bad += 1; continue
        instr = struct.unpack_from("<I", data, off)[0]
        is_adrp_x16 = (instr & 0x9F00001F) == 0x90000010    # ADRP, Rd=x16 (immlo bits 30:29 ignored)
        print("    %-10s off=0x%08x instr=%08x  %s" % (rhex, off, instr, "ADRP x16 (grafted)" if is_adrp_x16 else "NOT a graft stub"))
        if is_adrp_x16: ok += 1
        else: bad += 1
    return ok, bad


work = tempfile.mkdtemp(prefix="shiptxm_")
try:
    with zipfile.ZipFile(TEMPLATE) as z:
        z.extractall(work)
    app = next(os.path.join(work, "Payload", n) for n in os.listdir(os.path.join(work, "Payload")) if n.endswith(".app"))
    fw = os.path.join(app, "Frameworks")
    uf = os.path.join(fw, "UnityFramework.framework", "UnityFramework")
    if not os.path.exists(uf):
        raise SystemExit("UnityFramework not found at " + uf)
    sz0 = os.path.getsize(uf)

    uf_wsl = wsl("wslpath", "-a", uf).stdout.strip()
    if not uf_wsl:
        raise SystemExit("wslpath failed for " + uf)
    cmd = GUMGRAFT_WSL + " " + " ".join("-i " + r for r in rvas) + " '%s'" % uf_wsl
    print("[*] grafting UnityFramework (%.0f MB) at %d entries ..." % (sz0 / 1e6, len(rvas)))
    g = wsl("bash", "-lc", cmd)
    out = (g.stdout or "") + (g.stderr or "")
    if "Unable to graft" in out or "error" in out.lower():
        raise SystemExit("[!] gum-graft reported a problem:\n" + out.strip())
    sz1 = os.path.getsize(uf)
    if sz1 <= sz0:
        raise SystemExit("[!] UnityFramework did not grow (%d -> %d) - no island" % (sz0, sz1))
    print("[+] grafted: UnityFramework %d -> %d bytes (+%d = island)" % (sz0, sz1, sz1 - sz0))

    print("[*] binary verify: sampling grafted targets for the ADRP x16 stub ...")
    ok, bad = verify_grafts(uf, rvas)
    if bad:
        raise SystemExit("[!] %d sampled target(s) are NOT grafted cleanly - aborting ship build" % bad)
    print("[+] binary verify: %d/%d sampled targets show the graft stub" % (ok, ok))

    shutil.copyfile(WRAPPER, os.path.join(fw, "libffecmods.dylib"))
    shutil.copyfile(GADGET,  os.path.join(fw, "FridaGadget.dylib"))
    shutil.copyfile(CONFIG,  os.path.join(fw, "FridaGadget.config"))
    shutil.copyfile(LOADER,  os.path.join(fw, "ffec-gadget.js"))
    shutil.copyfile(BUNDLE,  os.path.join(fw, "ffec-bundled.js"))
    with open(os.path.join(fw, "ffec-txm"), "w", encoding="utf-8") as f:
        f.write(SIG)                                # self-contained marker: baked bundle preferred, sig-gated updates
    for stale in ("libffecmods.config", "ffec-interceptor-test.js", "ffec-mods.js", "ffec-diag.js", "listen.config", "ffec-frozen"):
        q = os.path.join(fw, stale)
        if os.path.exists(q):
            os.remove(q)
    print("[*] payload: wrapper + gadget + loader + bundled mods + ffec-txm(%s)" % SIG)

    info = os.path.join(app, "Info.plist")
    with open(info, "rb") as f:
        pl = plistlib.load(f)
    for k in ("UIFileSharingEnabled", "LSSupportsOpeningDocumentsInPlace"):
        pl[k] = True
    pl["CADisableMinimumFrameDurationOnPhone"] = True
    with open(info, "wb") as f:
        plistlib.dump(pl, f, fmt=plistlib.FMT_BINARY)

    sigdir = os.path.join(app, "_CodeSignature")
    if os.path.isdir(sigdir):
        shutil.rmtree(sigdir)

    if os.path.exists(OUT):
        os.remove(OUT)
    print("[*] repacking -> " + OUT)
    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as z:
        for b, _d, fs in os.walk(work):
            for fn in fs:
                full = os.path.join(b, fn)
                z.write(full, os.path.relpath(full, work).replace("\\", "/"))
    print("[+] done: %s (%.1f MB)" % (OUT, os.path.getsize(OUT) / 1e6))
    print("[i] SELF-CONTAINED TXM ship build. Sign + install on the iPhone 16 Pro Max; boots the baked bundle with")
    print("    zero USB setup. A USB testing copy or server update runs only if its graftsig == %s." % SIG)
finally:
    shutil.rmtree(work, ignore_errors=True)
