#!/usr/bin/env python3
"""Disassemble UnityFramework around the SECOND exit(0) backtrace (pid 624)."""
import os, lief, capstone
SCRATCH = r"C:\Users\user\AppData\Local\Temp\claude\d7480d82c6a2b703\788fff63-39eb-4398-baf2-a639720ac435\scratchpad"
BIN = os.path.join(SCRATCH, "UnityFramework.bin")   # pristine (unpatched) for analysis

# file offsets (thin arm64, imagebase 0) from ffdiag.log run pid=624
FRAMES = [("frame2 (calls exit(0))", 0x0AABC050),
          ("frame3 (caller)",        0x0AABDE48)]

fat = lief.MachO.parse(BIN)
b = next(s for s in fat if "ARM64" in str(s.header.cpu_type))
md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_ARM); md.detail = True

def dis(label, off, before=0x60, after=0x18):
    start = off - before
    code = bytes(b.get_content_from_virtual_address(start, before + after))
    print("\n=== %s : offset 0x%x ===" % (label, off))
    for ins in md.disasm(code, start):
        mark = "   <-- RETURN ADDR (call is line above)" if ins.address == off else ""
        tgt = ""
        if ins.mnemonic in ("bl", "b") and ins.operands:
            d = ins.operands[0].imm
            tgt = "   -> 0x%x" % d
        print("  0x%08x:  %-7s %s%s%s" % (ins.address, ins.mnemonic, ins.op_str, tgt, mark))

for label, off in FRAMES:
    dis(label, off)
print("\nDONE")
