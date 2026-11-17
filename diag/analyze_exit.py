#!/usr/bin/env python3
"""Disassemble UnityFramework around the exit(135) backtrace frames to find the patch site."""
import os, sys, zipfile
try:
    import lief, capstone
except ImportError as e:
    print("MISSING_TOOLING:", e); sys.exit(2)

IPA = r"C:\Ever Crisis\com.square-enix.ff7ecww_4.0.10_und3fined.ipa"
SCRATCH = r"C:\Users\user\AppData\Local\Temp\claude\d7480d82c6a2b703\788fff63-39eb-4398-baf2-a639720ac435\scratchpad"
OUT = os.path.join(SCRATCH, "UnityFramework.bin")

IMG_BASE = 0x10f870000                       # from ffdiag.log [img] line
FRAMES = [("frame2 (calls exit)", 0x11a32cf8c),
          ("frame3",              0x11a540b10),
          ("frame4 (initializer)",0x11a54635c)]

if not os.path.exists(OUT):
    with zipfile.ZipFile(IPA) as z:
        names = [n for n in z.namelist()
                 if n.endswith("UnityFramework.framework/UnityFramework")]
        if not names:
            print("UnityFramework not found in IPA"); sys.exit(1)
        with z.open(names[0]) as s, open(OUT, "wb") as d:
            d.write(s.read())
    print("[*] extracted", OUT, os.path.getsize(OUT), "bytes")

fat = lief.MachO.parse(OUT)
slices = list(fat)
for b in slices:
    print("[*] slice cpu_type=%s subtype=%s imagebase=0x%x" %
          (b.header.cpu_type, b.header.cpu_subtype, b.imagebase))

def is_arm64e(b):
    return "ARM64" in str(b.header.cpu_type) and (int(b.header.cpu_subtype) & 0xff) == 2
target = next((b for b in slices if is_arm64e(b)), None) \
      or next((b for b in slices if "ARM64" in str(b.header.cpu_type)), None)
print("[*] using slice subtype=%s" % target.header.cpu_subtype)

# map imported symbol stubs so we can name the bl targets (esp. exit)
md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_ARM)
md.detail = True

def dis(label, rt):
    off = rt - IMG_BASE
    vmaddr = target.imagebase + off
    start = vmaddr - 0x28
    try:
        code = bytes(target.get_content_from_virtual_address(start, 0x38))
    except Exception as e:
        print("  <no content:", e, ">"); return
    print("\n=== %s : file-offset 0x%x (rt 0x%x) ===" % (label, off, rt))
    for ins in md.disasm(code, start):
        mark = "  <-- RETURN ADDR (call is the line above)" if ins.address == vmaddr else ""
        tgt = ""
        if ins.mnemonic in ("bl","b") and ins.operands:
            dest = ins.operands[0].imm
            tgt = "   -> 0x%x (file 0x%x)" % (dest, dest - target.imagebase)
        print("  0x%08x:  %-8s %s%s%s" % (ins.address, ins.mnemonic, ins.op_str, tgt, mark))

for label, rt in FRAMES:
    dis(label, rt)
print("\nDONE")
