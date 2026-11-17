#!/usr/bin/env python3
"""Patch #2: NOP the blr in check #2's task (FUNC_C) so the exit chain (FUNC_B/FUNC_A/exit)
never executes. Operates on the patch-#1 binary, producing the combined patch-#1+#2 binary."""
import os, struct, lief, capstone
SCRATCH = r"C:\Users\user\AppData\Local\Temp\claude\d7480d82c6a2b703\788fff63-39eb-4398-baf2-a639720ac435\scratchpad"
BIN = os.path.join(SCRATCH, "UnityFramework.patched.bin")     # has patch #1
OUT = os.path.join(SCRATCH, "UnityFramework.patched2.bin")

VM_BLR = 0x0887BBDC          # `blr x8` in FUNC_C -> the exit-chain call
NOP = bytes([0x1f, 0x20, 0x03, 0xd5])

fat = lief.MachO.parse(BIN)
b = next(s for s in fat if "ARM64" in str(s.header.cpu_type))
want = bytes(b.get_content_from_virtual_address(VM_BLR, 4))
md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_ARM)
ins = next(md.disasm(want, VM_BLR))
print("[*] at 0x%x: %s %s  (bytes %s)" % (VM_BLR, ins.mnemonic, ins.op_str, want.hex()))
if ins.mnemonic != "blr":
    print("!! expected 'blr', aborting"); raise SystemExit(1)

data = bytearray(open(BIN, "rb").read())
fo = None
for s in b.sections:
    if s.virtual_address <= VM_BLR < s.virtual_address + s.size:
        cand = s.offset + (VM_BLR - s.virtual_address)
        if bytes(data[cand:cand+4]) == want:
            fo = cand
        break
assert fo is not None and bytes(data[fo:fo+4]) == want, "could not locate blr on disk"
print("[*] file offset 0x%x" % fo)
data[fo:fo+4] = NOP
with open(OUT, "wb") as f:
    f.write(data)
print("[+] patched blr -> nop; wrote", OUT, os.path.getsize(OUT), "bytes")
