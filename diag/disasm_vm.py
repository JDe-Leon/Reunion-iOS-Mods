#!/usr/bin/env python3
"""Disassemble the init-VM dispatcher + a handler to judge whether it's the anti-tamper."""
import os, lief, capstone
SCRATCH = r"C:\Users\user\AppData\Local\Temp\claude\d7480d82c6a2b703\788fff63-39eb-4398-baf2-a639720ac435\scratchpad"
BIN = os.path.join(SCRATCH, "UnityFramework.bin")
fat = lief.MachO.parse(BIN)
b = next(s for s in fat if "ARM64" in str(s.header.cpu_type))
md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_ARM); md.detail = True

def dis(off, n, label):
    code = bytes(b.get_content_from_virtual_address(off, n*4))
    print("\n=== %s 0x%x ===" % (label, off))
    for ins in md.disasm(code, off):
        tgt = ""
        if ins.mnemonic in ("bl","b") and ins.operands:
            tgt = "   -> 0x%x" % ins.operands[0].imm
        # flag calls to imports / interesting
        print("  0x%08x:  %-7s %s%s" % (ins.address, ins.mnemonic, ins.op_str, tgt))

dis(0x0acd4130, 48, "DISPATCHER (common target of all 512 thunks)")
print("\nDONE")
