#!/usr/bin/env python3
"""List UnityFramework's __mod_init_func initializers; find the one behind check #1."""
import os, lief, capstone
SCRATCH = r"C:\Users\user\AppData\Local\Temp\claude\d7480d82c6a2b703\788fff63-39eb-4398-baf2-a639720ac435\scratchpad"
BIN = os.path.join(SCRATCH, "UnityFramework.bin")

CHECK1_FRAME4 = 0x0ACD635C   # return addr inside the dyld-called initializer (exit135 path)

fat = lief.MachO.parse(BIN)
b = next(s for s in fat if "ARM64" in str(s.header.cpu_type))

# locate __mod_init_func section
sec = None
for s in b.sections:
    if s.name == "__mod_init_func":
        sec = s; break
if sec is None:
    print("no __mod_init_func section; sections:")
    for s in b.sections: print("  ", s.name, hex(s.virtual_address), s.size)
    raise SystemExit

raw = bytes(sec.content)
import struct
ptrs = [struct.unpack_from("<Q", raw, i)[0] for i in range(0, len(raw), 8)]
print("[*] __mod_init_func @0x%x  count=%d" % (sec.virtual_address, len(ptrs)))
for i, p in enumerate(ptrs):
    print("  init[%2d] = 0x%x" % (i, p))

# which init's function contains CHECK1_FRAME4?  (largest ptr <= frame4)
cands = sorted([p for p in ptrs if p <= CHECK1_FRAME4])
behind = cands[-1] if cands else None
print("\n[*] check#1 frame4 = 0x%x" % CHECK1_FRAME4)
print("[*] nearest preceding initializer = %s" % (hex(behind) if behind else "none below"))

md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_ARM); md.detail = True
def show(off, n=18, label=""):
    code = bytes(b.get_content_from_virtual_address(off, n*4))
    print("\n--- %s 0x%x ---" % (label, off))
    for ins in md.disasm(code, off):
        tgt = "   -> 0x%x" % ins.operands[0].imm if ins.mnemonic in ("bl","b") and ins.operands else ""
        print("  0x%08x:  %-7s %s%s" % (ins.address, ins.mnemonic, ins.op_str, tgt))

if behind is not None:
    show(behind, 24, "initializer entry")
print("\nDONE")
