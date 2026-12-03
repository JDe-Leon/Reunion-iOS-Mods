#!/usr/bin/env python3
"""gen_graft_subsets.py — from diag/graft_audit.json, emit target-subset files for the
on-iPad Arxan bisection.

The 61 VTABLE+DEVIRT targets are being moved to vtable/MethodInfo pointer swaps (zero __text),
so they are EXCLUDED from every graft subset. The remaining 176 (164 DIRECT + 12 UNRESOLVED)
are the only ones that still need a build-time __text graft and therefore the only ones that
can trip Arxan.

Outputs (diag/subsets/):
  nonvtable_176.txt   all 176 non-swappable targets (bisection level-0 = "the 61 are off")
  nonvtable_A_88.txt  first half  (bisection level-1 A)
  nonvtable_B_88.txt  second half (bisection level-1 B)
Each file keeps the graft_targets.txt header convention (comment lines + 0x RVAs), RVAs lowercased
to match graft_targets.txt. Order is preserved from graft_targets.txt so splits are reproducible.

Usage:  py.exe -I -u diag/gen_graft_subsets.py
"""
import json, os

BUILD = r"C:\Ever Crisis\ff7ec-ios-build"
AUDIT = os.path.join(BUILD, "diag", "graft_audit.json")
TGTS  = os.path.join(BUILD, "diag", "graft_targets.txt")
OUTD  = os.path.join(BUILD, "diag", "subsets")
os.makedirs(OUTD, exist_ok=True)

aud = json.load(open(AUDIT, encoding="utf-8"))
# class per RVA (int)
cls = {}
for r in aud["targets"]:
    cls[int(r["rva"], 16)] = r["class"]

# preserve graft_targets.txt order
order = []
for line in open(TGTS, encoding="utf-8"):
    s = line.strip()
    if s.startswith("0x"):
        order.append(int(s, 16))

SWAP = {"VTABLE", "DEVIRT?"}          # moved to pointer swaps -> never grafted
nonvtable = [r for r in order if cls.get(r) not in SWAP]  # 176 DIRECT+UNRESOLVED (+ any not in audit)

# sanity vs audit counts
c = aud["counts"]
assert len(nonvtable) == c["DIRECT"] + c["UNRESOLVED"], \
    "nonvtable %d != DIRECT+UNRESOLVED %d" % (len(nonvtable), c["DIRECT"] + c["UNRESOLVED"])

def write(name, rvas, note):
    p = os.path.join(OUTD, name)
    with open(p, "w", encoding="utf-8") as o:
        o.write("# %s\n" % note)
        o.write("# %d graft targets; 61 VTABLE/DEVIRT excluded (moved to pointer swaps)\n" % len(rvas))
        for r in rvas:
            o.write("0x%x\n" % r)
    print("[+] %-20s %3d targets -> %s" % (name, len(rvas), p))
    return p

half = len(nonvtable) // 2
A = nonvtable[:half]
B = nonvtable[half:]

write("nonvtable_176.txt", nonvtable, "bisection L0: all non-swappable targets (the 61 are off)")
write("nonvtable_A_%d.txt" % len(A), A, "bisection L1-A: first half of the 176")
write("nonvtable_B_%d.txt" % len(B), B, "bisection L1-B: second half of the 176")
print("[i] split: A=%d B=%d (total %d)" % (len(A), len(B), len(A) + len(B)))
