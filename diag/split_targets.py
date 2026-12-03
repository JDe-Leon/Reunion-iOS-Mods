#!/usr/bin/env python3
"""split_targets.py — halve a graft target-list file for the next bisection level.

Usage:  py.exe -I -u diag/split_targets.py <in.txt> <outA.txt> <outB.txt>
Preserves RVA order; first half -> outA, second half -> outB. Writes into diag/subsets/ when
the out names are bare.
"""
import os, sys

BUILD = r"C:\Ever Crisis\ff7ec-ios-build"
OUTD  = os.path.join(BUILD, "diag", "subsets")

def resolve(p, outdir=False):
    if os.path.isabs(p): return p
    if outdir and os.sep not in p and "/" not in p: return os.path.join(OUTD, p)
    return os.path.join(BUILD, p)

inp = resolve(sys.argv[1])
outA = resolve(sys.argv[2], outdir=True)
outB = resolve(sys.argv[3], outdir=True)

rvas = [l.strip() for l in open(inp, encoding="utf-8") if l.strip().startswith("0x")]
half = len(rvas) // 2
A, B = rvas[:half], rvas[half:]

def write(path, chunk, note):
    with open(path, "w", encoding="utf-8") as o:
        o.write("# %s (split of %s)\n" % (note, os.path.basename(inp)))
        o.write("# %d graft targets\n" % len(chunk))
        for r in chunk: o.write(r + "\n")
    print("[+] %-28s %3d -> %s" % (os.path.basename(path), len(chunk), path))

write(outA, A, "bisection first half")
write(outB, B, "bisection second half")
print("[i] %d -> A=%d B=%d" % (len(rvas), len(A), len(B)))
