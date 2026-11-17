#!/usr/bin/env python3
"""Find pthread_create call sites + start_routine(x2). No binding-walk (crashes lief); numpy bl scan."""
import os, sys, array, lief, capstone
SCRATCH = r"C:\Users\user\AppData\Local\Temp\claude\d7480d82c6a2b703\788fff63-39eb-4398-baf2-a639720ac435\scratchpad"
OUT = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "spawn_scan.txt"), "w")
def log(s): OUT.write(s+"\n"); OUT.flush()

PC_SLOT = 0xaf9a6d0   # pthread_create GOT slot (from v1)
b = next(s for s in lief.MachO.parse(os.path.join(SCRATCH,"UnityFramework.bin")) if "ARM64" in str(s.header.cpu_type))
md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_ARM); md.detail=True
text  = next(s for s in b.sections if s.name=="__text")
stubs = next((s for s in b.sections if s.name=="__stubs"), None)
log("__text va=0x%x size=0x%x" % (text.virtual_address, text.size))
log("__stubs %s" % (("va=0x%x size=0x%x"%(stubs.virtual_address,stubs.size)) if stubs else "NONE"))

sc=bytes(stubs.content); sb=stubs.virtual_address
pc_stub=None; dumped=0
for off in range(0,len(sc)-12,4):
    ins=list(md.disasm(sc[off:off+12], sb+off))
    if len(ins)>=2 and ins[0].mnemonic=="adrp" and ins[1].mnemonic=="ldr":
        try: slot=ins[0].operands[1].imm+ins[1].operands[1].mem.disp
        except Exception: continue
        if dumped<10: log("  stub@0x%x -> slot 0x%x"%(sb+off,slot)); dumped+=1
        if slot==PC_SLOT: pc_stub=sb+off; log("*** pthread_create stub @0x%x"%pc_stub); break
if not pc_stub:
    log("STUB NOT FOUND for slot 0x%x"%PC_SLOT); OUT.close(); sys.exit(0)

tc=bytes(text.content); tb=text.virtual_address
w=array.array("I"); w.frombytes(tc)
hits=[]
n=len(w)
for i in range(n):
    word=w[i]
    if 0x94000000<=word<=0x97FFFFFF:   # bl
        imm=word & 0x03FFFFFF
        if imm & 0x02000000: imm-=0x04000000
        a=tb+i*4
        if a+imm*4==pc_stub: hits.append(a)
log("pthread_create call sites: %d"%len(hits))

X2=capstone.arm64.ARM64_REG_X2
for h in hits:
    code=bytes(b.get_content_from_virtual_address(h-40*4,40*4))
    page=None; rt=None; how=""
    for ins in md.disasm(code, h-40*4):
        if ins.address>=h: break
        if ins.mnemonic=="adrp" and ins.operands[0].reg==X2: page=ins.operands[1].imm; rt=None
        elif ins.mnemonic=="add" and ins.operands[0].reg==X2 and page is not None: rt=page+ins.operands[2].imm; how="adrp+add"
        elif ins.mnemonic=="adr" and ins.operands[0].reg==X2: rt=ins.operands[1].imm; how="adr"
        elif ins.operands and ins.operands[0].reg==X2: rt=None; how=ins.mnemonic+"(dyn)"
    flag="   <==== ANTI-TAMPER REGION" if (rt and 0x0aa00000<=rt<0x0ad00000) else ""
    log("  bl@0x%08x  start=%s (%s)%s" % (h, ("0x%x"%rt) if rt else "?", how, flag))
log("DONE")
OUT.close()
