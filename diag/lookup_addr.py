#!/usr/bin/env python3
"""Map VAs to C# class::method using Il2CppDumper's dump.cs (VA-annotated)."""
import re, bisect, os
DUMP = r"C:\Ever Crisis\ff7ec-ios-build\il2cppdumper\out\dump.cs"
va_re = re.compile(r"\bVA:\s*0x([0-9A-Fa-f]+)")

pairs=[]  # (va, "Namespace.Class::method")
cur_ns=""; cur_cls=""; pend=None
for line in open(DUMP, encoding="utf-8", errors="replace"):
    s=line.strip()
    if s.startswith("// Namespace:"):
        cur_ns=s.split(":",1)[1].strip()
    elif re.match(r"(public |private |internal |protected |abstract |sealed |static |)*class |struct |enum ", s) and "class " in s:
        m=re.search(r"(class|struct|enum)\s+([A-Za-z0-9_.<>`]+)", s)
        if m: cur_cls=m.group(2)
    m=va_re.search(line)
    if m and "RVA:" in line:
        pend=int(m.group(1),16)
    elif pend is not None and s and not s.startswith("//") and not s.startswith("|-"):
        pairs.append((pend, "%s.%s :: %s" % (cur_ns, cur_cls, s[:110])))
        pend=None
pairs.sort()
vas=[p[0] for p in pairs]
print("[*] indexed %d VA-annotated methods" % len(pairs))

Q = [("monitor",0xaafa094),("monitor",0xab354b8),("monitor",0xab3b780),("monitor",0xab69f04),
     ("monitor",0xab6eda8),("monitor",0xabaa9b4),("monitor",0xabd4d8c),("monitor",0xabd6c28),
     ("monitor",0xabfec00),("monitor",0xac03ae8),("monitor",0xac6f060),("monitor",0xac7d278),
     ("monitor",0xacb0540),
     ("VM-interp",0xac23560),("check1-bail",0xacd0b10),("check1-init",0xacd635c),
     ("check2 FUNC_C",0x887bbb8),("FUNC_A",0xaabbe64),("FUNC_B",0xaabde08),("exit-helper",0xaabcda4)]
print()
for label,q in Q:
    i=bisect.bisect_right(vas,q)-1
    if i>=0:
        va,meth=pairs[i]
        print("%-14s 0x%08x  (+0x%-6x)  %s" % (label,q,q-va,meth))
    else:
        print("%-14s 0x%08x  (below first)" % (label,q))
