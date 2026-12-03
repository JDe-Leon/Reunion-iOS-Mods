#!/usr/bin/env python3
"""graft_audit.py — offline triage of diag/graft_targets.txt against Il2CppDumper's dump.cs.

For each grafted RVA (a mod hook point = a method ENTRY), resolve the exact method in dump.cs
and classify how it could be hooked on A18/TXM WITHOUT editing signed __text:

  VTABLE   = method sits in a vtable slot (Slot: N + virtual/override/abstract) -> a klass->vtable[slot]
             methodPointer swap intercepts every VIRTUALLY-DISPATCHED call. Zero __text edit, no Arxan trip.
  DEVIRT?  = vtable method but on a sealed class / sealed override / value-type -> il2cpp may emit DIRECT
             bl at some call sites (devirtualized); a vtable swap catches virtual dispatch only. Needs
             on-device confirmation that the hooked caller dispatches virtually.
  DIRECT   = non-virtual instance or static method (no Slot) -> callers use a hardcoded bl to native code;
             neither methodPointer nor vtable swap redirects them. MUST code-patch (graft) -> the shortlist.
  UNRESOLVED = no exact method-entry match at that RVA (computed/mid-method hook, thunk, or build drift).

Usage (Windows):  py.exe -I -u diag/graft_audit.py
Outputs: diag/graft_audit.json (full per-target) and diag/graft_audit_report.txt (human shortlist).
"""
import re, json, os

BUILD = r"C:\Ever Crisis\ff7ec-ios-build"
DUMP  = os.path.join(BUILD, "il2cppdumper", "out", "dump.cs")
TGTS  = os.path.join(BUILD, "diag", "graft_targets.txt")
OUTJS = os.path.join(BUILD, "diag", "graft_audit.json")
OUTTX = os.path.join(BUILD, "diag", "graft_audit_report.txt")

RE_NS    = re.compile(r"^//\s*Namespace:\s*(.*)$")
RE_CLASS = re.compile(r"\b(class|struct|enum|interface)\s+([A-Za-z0-9_.<>`+]+)")
RE_CLASSDECL = re.compile(r"(?:^|\s)(?:public|private|internal|protected|static|sealed|abstract|readonly|partial|unsafe|new)\s")
RE_RVA   = re.compile(r"//\s*RVA:\s*(0x[0-9A-Fa-f]+|-1)\b.*?(?:Slot:\s*(\d+))?\s*$")
MOD_WORDS = ("static", "virtual", "override", "abstract", "sealed")

def is_class_line(s):
    return (" class " in " "+s or s.startswith("class ") or " struct " in " "+s
            or s.startswith("struct ") or " interface " in " "+s or s.startswith("interface ")) and "{" not in s[:2]

# --- parse dump.cs: exact RVA(int) -> method record ---
by_rva = {}
cur_ns = ""; cur_cls = ""; cur_sealed = False
pend_rva = None; pend_slot = None
n_meth = 0
with open(DUMP, encoding="utf-8", errors="replace") as f:
    for line in f:
        s = line.strip()
        m = RE_NS.match(s)
        if m:
            cur_ns = m.group(1).strip(); continue
        if ("class " in s or "struct " in s or "interface " in s) and "// TypeDefIndex" in s:
            mc = RE_CLASS.search(s)
            if mc:
                cur_cls = mc.group(2)
                cur_sealed = bool(re.search(r"\bsealed\b", s)) or mc.group(1) in ("struct", "enum")
            pend_rva = None; continue
        mr = re.search(r"//\s*RVA:\s*(0x[0-9A-Fa-f]+|-1)", s)
        if mr and "Offset:" in s:
            pend_rva = None if mr.group(1) == "-1" else int(mr.group(1), 16)
            ms = re.search(r"Slot:\s*(\d+)", s)
            pend_slot = int(ms.group(1)) if ms else None
            continue
        if pend_rva is not None and s and not s.startswith("//") and not s.startswith("|-"):
            sig = s
            before = sig.split("(", 1)[0]
            mods = set(w for w in MOD_WORDS if re.search(r"\b"+w+r"\b", before))
            # method name = last token before '('
            name = before.strip().split()[-1] if before.strip().split() else "?"
            rec = {"rva": pend_rva, "slot": pend_slot, "mods": sorted(mods),
                   "cls": (cur_ns + "." + cur_cls) if cur_ns else cur_cls,
                   "cls_sealed": cur_sealed, "sig": sig[:140], "name": name}
            # keep first seen (method entries are unique by RVA; dups are overloads sharing none)
            by_rva.setdefault(pend_rva, rec)
            n_meth += 1
            pend_rva = None; continue
        # a blank/other line clears a pending RVA only if it wasn't a sig
        if pend_rva is not None and (not s or s.startswith("//")):
            # attribute lines ([Attr]) sit between RVA and sig; keep pending through them
            if s.startswith("[") or s.startswith("//"):
                continue
            pend_rva = None

print("[*] indexed %d method entries by exact RVA" % len(by_rva))

# --- load targets ---
rvas = []
for line in open(TGTS, encoding="utf-8"):
    line = line.strip()
    if line.startswith("0x"):
        rvas.append(int(line, 16))
print("[*] %d graft targets" % len(rvas))

def classify(rec):
    if rec is None:
        return "UNRESOLVED", ""
    mods = set(rec["mods"])
    vtable = rec["slot"] is not None and ({"virtual", "override", "abstract"} & mods)
    if "static" in mods or rec["slot"] is None:
        return "DIRECT", "static" if "static" in mods else "non-virtual (no slot)"
    if vtable:
        devirt = ("sealed" in mods) or rec["cls_sealed"]
        return ("DEVIRT?" if devirt else "VTABLE"), ("sealed override" if "sealed" in mods else ("sealed class" if rec["cls_sealed"] else ""))
    # has slot but no virtual/override/abstract keyword (rare) -> treat as vtable-ish, flag
    return "VTABLE", "slot w/o virtual kw"

rows = []
counts = {"VTABLE": 0, "DEVIRT?": 0, "DIRECT": 0, "UNRESOLVED": 0}
for rva in rvas:
    rec = by_rva.get(rva)
    cls, why = classify(rec)
    counts[cls] += 1
    rows.append({"rva": "0x%x" % rva, "class": cls, "why": why,
                 "method": (rec["cls"] + " :: " + rec["name"]) if rec else "",
                 "slot": rec["slot"] if rec else None,
                 "mods": rec["mods"] if rec else [],
                 "sig": rec["sig"] if rec else ""})

json.dump({"counts": counts, "targets": rows}, open(OUTJS, "w", encoding="utf-8"), indent=1)

# --- human report ---
with open(OUTTX, "w", encoding="utf-8") as o:
    tot = len(rvas)
    o.write("FF7EC graft-target audit vs dump.cs  (%d targets)\n" % tot)
    o.write("="*64 + "\n")
    o.write("VTABLE  (zero-__text vtable swap, safe)      : %3d\n" % counts["VTABLE"])
    o.write("DEVIRT? (vtable but sealed -> confirm on dev): %3d\n" % counts["DEVIRT?"])
    o.write("DIRECT  (must code-patch / graft) SHORTLIST  : %3d\n" % counts["DIRECT"])
    o.write("UNRESOLVED (no exact entry match)            : %3d\n" % counts["UNRESOLVED"])
    o.write("-"*64 + "\n")
    conv = counts["VTABLE"] + counts["DEVIRT?"]
    o.write("=> %d/%d (%.0f%%) convertible to pointer-swap; %d need code-patch; %d to investigate.\n\n"
            % (conv, tot, 100.0*conv/tot, counts["DIRECT"], counts["UNRESOLVED"]))
    for cat in ("DIRECT", "UNRESOLVED", "DEVIRT?"):
        sel = [r for r in rows if r["class"] == cat]
        o.write("\n### %s (%d)\n" % (cat, len(sel)))
        for r in sel:
            o.write("  %-10s slot=%s %-26s %s  %s\n" % (r["rva"], r["slot"], "["+",".join(r["mods"])+"]", r["method"], ("<"+r["why"]+">") if r["why"] else ""))

print(open(OUTTX, encoding="utf-8").read())
