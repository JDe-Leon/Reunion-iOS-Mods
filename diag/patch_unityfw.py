#!/usr/bin/env python3
"""Verify and NOP the exit(135) bail in UnityFramework's load-time integrity check."""
import os, sys
import lief, capstone

SCRATCH = r"C:\Users\user\AppData\Local\Temp\claude\d7480d82c6a2b703\788fff63-39eb-4398-baf2-a639720ac435\scratchpad"
BIN = os.path.join(SCRATCH, "UnityFramework.bin")
OUT = os.path.join(SCRATCH, "UnityFramework.patched.bin")

VM_BAIL = 0x0acd0b0c          # the `bl exit-helper` that must become NOP
NOP = bytes([0x1f, 0x20, 0x03, 0xd5])

fat = lief.MachO.parse(BIN)
b = next(s for s in fat if "ARM64" in str(s.header.cpu_type))

# ground-truth bytes at the vmaddr (lief maps vm->content correctly)
want = bytes(b.get_content_from_virtual_address(VM_BAIL, 4))
md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_ARM)
ins = next(md.disasm(want, VM_BAIL))
print("[*] at 0x%x: %s %s  (bytes %s)" % (VM_BAIL, ins.mnemonic, ins.op_str, want.hex()))
if ins.mnemonic != "bl":
    print("!! expected 'bl', aborting"); sys.exit(1)

# find file offset by matching the known bytes
data = bytearray(open(BIN, "rb").read())
fo = None
for s in b.sections:
    if s.virtual_address <= VM_BAIL < s.virtual_address + s.size:
        cand = s.offset + (VM_BAIL - s.virtual_address)
        if bytes(data[cand:cand + 4]) == want:
            fo = cand
        break
if fo is None:
    # fallback: unique search
    hits = []
    start = 0
    while True:
        i = data.find(want, start)
        if i < 0: break
        hits.append(i); start = i + 1
    print("[*] section map failed; byte occurrences:", [hex(h) for h in hits])
    if len(hits) == 1:
        fo = hits[0]
    else:
        print("!! cannot uniquely locate; aborting"); sys.exit(1)

print("[*] file offset 0x%x" % fo)
assert bytes(data[fo:fo + 4]) == want
data[fo:fo + 4] = NOP
with open(OUT, "wb") as f:
    f.write(data)

# re-verify the patched instruction
chk = next(md.disasm(NOP, VM_BAIL))
print("[+] patched -> %s %s  (bytes %s)" % (chk.mnemonic, chk.op_str, NOP.hex()))
print("[+] wrote", OUT, os.path.getsize(OUT), "bytes")
