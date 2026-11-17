#!/usr/bin/env python3
"""Extract UnityFramework from the patch2 IPA and revert the two NOP patches back to pristine,
so __text is byte-identical to the original (dormant 32s monitor), structurally identical to the
build that boots. Output: out/UnityFramework-pristine."""
import zipfile, os, sys

IPA = r"C:\Ever Crisis\ff7ec-ios-build\FF7EC-patch2-unsigned.ipa"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "out", "UnityFramework-pristine")
# (file offset, pristine bytes, patched/NOP bytes we expect to find)
PATCHES = [
    (0xacd0b0c, bytes([0xa6,0xb0,0xf7,0x97]), bytes([0x1f,0x20,0x03,0xd5])),  # #1 bl -> was NOP
    (0x887bbdc, bytes([0x00,0x01,0x3f,0xd6]), bytes([0x1f,0x20,0x03,0xd5])),  # #2 blr x8 -> was NOP
]

with zipfile.ZipFile(IPA) as z:
    name = next(n for n in z.namelist() if n.endswith("UnityFramework.framework/UnityFramework"))
    data = bytearray(z.read(name))
print("[*] UnityFramework size:", len(data))

for off, pristine, patched in PATCHES:
    cur = bytes(data[off:off+4])
    print("[*] @0x%08x current=%s pristine=%s" % (off, cur.hex(), pristine.hex()))
    if cur == pristine:
        print("    already pristine")
    elif cur == patched:
        data[off:off+4] = pristine
        print("    reverted NOP -> pristine")
    else:
        print("    !! unexpected bytes; aborting"); sys.exit(1)

os.makedirs(os.path.dirname(OUT), exist_ok=True)
with open(OUT, "wb") as f:
    f.write(data)
print("[+] wrote", OUT, os.path.getsize(OUT), "bytes")
