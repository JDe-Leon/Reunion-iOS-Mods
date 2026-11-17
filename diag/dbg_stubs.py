#!/usr/bin/env python3
import os, lief, capstone
SCRATCH = r"C:\Users\user\AppData\Local\Temp\claude\d7480d82c6a2b703\788fff63-39eb-4398-baf2-a639720ac435\scratchpad"
b = next(s for s in lief.MachO.parse(os.path.join(SCRATCH,"UnityFramework.bin")) if "ARM64" in str(s.header.cpu_type))
PC=0xaf9a6d0
print("sections touching stubs/got:")
for s in b.sections:
    tag = ""
    if s.virtual_address <= PC < s.virtual_address+s.size: tag=" <-- holds pthread_create slot"
    if any(k in s.name for k in ("stub","got","ptr","la_","auth")) or tag:
        print("  %-18s va=0x%-9x size=0x%-6x%s" % (s.name, s.virtual_address, s.size, tag))
st = next((s for s in b.sections if s.name=="__stubs"), None)
md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_ARM); md.detail=True
if st:
    sc=bytes(st.content); print("\nfirst 4 stubs @0x%x (size each?):"%st.virtual_address)
    for off in range(0,48,12):
        for ins in md.disasm(sc[off:off+12], st.virtual_address+off):
            print("  0x%x %s %s"%(ins.address,ins.mnemonic,ins.op_str))
        print("  ---")
    # scan all stubs for the one whose adrp+ldr target == PC
    found=None
    for off in range(0,len(sc)-12,4):
        ins=list(md.disasm(sc[off:off+12], st.virtual_address+off))
        if len(ins)>=2 and ins[0].mnemonic=="adrp" and ins[1].mnemonic=="ldr":
            try: slot=ins[0].operands[1].imm + ins[1].operands[1].mem.disp
            except Exception: continue
            if slot==PC: found=st.virtual_address+off; break
    print("\npthread_create stub =", hex(found) if found else "NOT FOUND")
