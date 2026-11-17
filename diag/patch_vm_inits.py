#!/usr/bin/env python3
"""Root-removal: repoint UnityFramework's 512 virtualized initializers to a bare `ret`,
so the anti-tamper VM bootstrap never runs. Legit initializers (index 512+) untouched."""
import os, struct, lief, capstone
SCRATCH = r"C:\Users\user\AppData\Local\Temp\claude\d7480d82c6a2b703\788fff63-39eb-4398-baf2-a639720ac435\scratchpad"
BIN = os.path.join(SCRATCH, "UnityFramework.bin")            # pristine
OUT = os.path.join(SCRATCH, "UnityFramework.vmkill.bin")

N_VM = 512                       # the uniform thunk table init[0..511]
FIRST_EXPECTED = 0x0acd414c      # init[0], sanity check

fat = lief.MachO.parse(BIN)
b = next(s for s in fat if "ARM64" in str(s.header.cpu_type))

# find a real `ret` in __text
text = next(s for s in b.sections if s.name == "__text")
tc = bytes(text.content)
ridx = tc.find(b"\xc0\x03\x5f\xd6")              # RET
assert ridx >= 0, "no ret found in __text"
RET_VM = text.virtual_address + ridx
md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_ARM)
ins = next(md.disasm(b"\xc0\x03\x5f\xd6", RET_VM))
assert ins.mnemonic == "ret", ins.mnemonic
print("[*] ret gadget @ 0x%x" % RET_VM)

sec = next(s for s in b.sections if s.name == "__mod_init_func")
foff = sec.offset
print("[*] __mod_init_func file offset 0x%x, %d entries total" % (foff, sec.size // 8))

data = bytearray(open(BIN, "rb").read())
first = struct.unpack_from("<Q", data, foff)[0]
assert first == FIRST_EXPECTED, "unexpected first init 0x%x (want 0x%x)" % (first, FIRST_EXPECTED)

for i in range(N_VM):
    struct.pack_into("<Q", data, foff + i * 8, RET_VM)

# show a couple before/after + confirm entry 512 (legit) is untouched
after0   = struct.unpack_from("<Q", data, foff + 0)[0]
after511 = struct.unpack_from("<Q", data, foff + 511 * 8)[0]
after512 = struct.unpack_from("<Q", data, foff + 512 * 8)[0]
print("[*] init[0]  -> 0x%x" % after0)
print("[*] init[511]-> 0x%x" % after511)
print("[*] init[512] (legit, untouched) = 0x%x" % after512)

with open(OUT, "wb") as f:
    f.write(data)
print("[+] wrote", OUT, os.path.getsize(OUT), "bytes")
