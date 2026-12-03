#!/usr/bin/env python3
"""graft_sig.py - canonical signature of a graft target set (the exact RVAs grafted into UnityFramework).

Single source of truth so a mods bundle and the binary it targets carry the SAME sig:
  - assemble.sh embeds it in drop/ffec-mods.js as a leading  /*ffec-graftsig:<sig>*/  comment.
  - the ship IPA builder bakes it into the .app as  Frameworks/ffec-txm.
The loader (Frameworks/ffec-loader.js) refuses to run any bundle whose sig != the baked marker, because a
mismatched graft set makes the prelude attach to the wrong gum-graft island -> immediate crash.

sig = first 16 hex of sha256 over the sorted, de-duped, lowercased list of 0x RVAs (one per line), joined by
'\n' with no trailing newline. 64 bits is plenty to tell two graft sets apart.

Usage:  py.exe -I diag/graft_sig.py [targets.txt]   (default diag/subsets/graft_targets_ipa.txt)
"""
import hashlib, os, sys


def graft_sig(path):
    rvas = []
    with open(path, encoding="utf-8") as f:
        for line in f:
            s = line.strip().lower()
            if s.startswith("0x"):
                rvas.append(s.split()[0])
    return hashlib.sha256("\n".join(sorted(set(rvas))).encode()).hexdigest()[:16]


if __name__ == "__main__":
    p = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "subsets", "graft_targets_ipa.txt")
    sys.stdout.write(graft_sig(p))
