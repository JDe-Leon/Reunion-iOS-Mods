#!/usr/bin/env python3
"""Prune the full name-map to a subset of classes (for embedding in / shipping with a mod).
Usage: python -I prune_namemap.py <full.json> <out.json> "Class.Name" "Other.Class" ...
"""
import sys, json, os
full, out = sys.argv[1], sys.argv[2]
names = sys.argv[3:]
m = json.load(open(full, encoding='utf-8'))
sub = {}
missing = []
for n in names:
    if n in m:
        sub[n] = m[n]
    else:
        missing.append(n)
json.dump(sub, open(out, 'w', encoding='utf-8'), separators=(',', ':'))
print('pruned %d classes%s -> %s (%d bytes)' % (len(sub), (' MISSING ' + str(missing)) if missing else '', out, os.path.getsize(out)))
