#!/usr/bin/env python3
"""Disassemble UnityFramework around check #2's block (FUNC_C) to find its bail."""
import os, lief, capstone
SCRATCH = r"C:\Users\user\AppData\Local\Temp\claude\d7480d82c6a2b703\788fff63-39eb-4398-baf2-a639720ac435\scratchpad"
BIN = os.path.join(SCRATCH, "UnityFramework.bin")   # pristine for analysis

# FUNC_C return address offset (thin arm64, imagebase 0), from ffdiag.log pid=634:
#   frame3 rt 0x119cd7be0  -  UnityFramework base 0x11145c000  =  0x0887BBE0
FUNC_C = 0x0887BBE0
# also re-show FUNC_B for context
FUNC_B = 0x0AABDE48

fat = lief.MachO.parse(BIN)
b = next(s for s in fat if "ARM64" in str(s.header.cpu_type))
md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_ARM); md.detail = True

def dis(label, off, before, after=0x18):
    code = bytes(b.get_content_from_virtual_address(off - before, before + after))
    print("\n=== %s : offset 0x%x ===" % (label, off))
    for ins in md.disasm(code, off - before):
        mark = "   <-- RETURN ADDR (call is line above)" if ins.address == off else ""
        tgt = "   -> 0x%x" % ins.operands[0].imm if ins.mnemonic in ("bl","b") and ins.operands else ""
        print("  0x%08x:  %-7s %s%s%s" % (ins.address, ins.mnemonic, ins.op_str, tgt, mark))

dis("FUNC_C (check #2 block)", FUNC_C, before=0xA0)
print("\nDONE")
