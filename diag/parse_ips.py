#!/usr/bin/env python3
import json, sys

PATH = r"C:\Ever Crisis\FF7EC-2026-11-10-080336.ips"
raw = open(PATH, "r", encoding="utf-8", errors="replace").read()
# .ips = header JSON line + payload JSON
nl = raw.index("\n")
header = json.loads(raw[:nl])
rep = json.loads(raw[nl+1:])

print("=== HEADER ===")
for k in ("bug_type","os_version","app_name","app_version","timestamp"):
    if k in header: print(" ", k, "=", header[k])

print("\n=== WHY IT DIED ===")
print("  exception  :", rep.get("exception"))
print("  termination:", rep.get("termination"))
print("  isCorpse   :", rep.get("isCorpse"))
ft = rep.get("faultingThread")
print("  faultingThread:", ft)

imgs = rep.get("usedImages", [])
def img_name(i):
    try:
        n = imgs[i].get("name") or imgs[i].get("path","?")
        return n.split("/")[-1]
    except Exception:
        return "img%s" % i

threads = rep.get("threads", [])
def show_thread(idx, limit=40):
    if idx is None or idx >= len(threads): return
    t = threads[idx]
    print("\n=== faulting thread %d  (queue=%s) ===" % (idx, t.get("queue")))
    for fr in t.get("frames", [])[:limit]:
        ii = fr.get("imageIndex", -1)
        off = fr.get("imageOffset", 0)
        sym = fr.get("symbol", "")
        print("   %-26s + 0x%-8x %s" % (img_name(ii), off, sym))

show_thread(ft)
print("\n[thread 3 name]:", threads[ft].get("name"), threads[ft].get("queue"))
# main thread + any thread touching the game at crash time
show_thread(0, 30)
for i,t in enumerate(threads):
    frs=t.get("frames",[])
    mods=set(img_name(f.get("imageIndex",-1)) for f in frs)
    if ("UnityFramework" in mods or "libffecmods.dylib" in mods) and i not in (0,ft):
        show_thread(i, 24)

# UnityFramework / FF7EC / libffecmods load addresses for offset mapping
print("\n=== key image load addresses ===")
base = {}
for im in imgs:
    nm = (im.get("name") or "").split("/")[-1]
    if nm in ("UnityFramework","FF7EC","libffecmods.dylib"):
        b = im.get("base", 0); base[nm] = b
        print("  %-20s base=0x%x" % (nm, b))

def whereis(addr):
    best=None
    for nm,b in base.items():
        if addr>=b:
            if best is None or b>base[best]: best=nm
    if best: return "%s+0x%x" % (best, addr-base[best])
    return "0x%x" % addr

# faulting thread register state
t = threads[ft]
ts = t.get("threadState", {})
pc = ts.get("pc",{}).get("value") if isinstance(ts.get("pc"),dict) else ts.get("pc")
lr = ts.get("lr",{}).get("value") if isinstance(ts.get("lr"),dict) else ts.get("lr")
fp = ts.get("fp",{}).get("value") if isinstance(ts.get("fp"),dict) else ts.get("fp")
sp = ts.get("sp",{}).get("value") if isinstance(ts.get("sp"),dict) else ts.get("sp")
print("\n=== faulting thread %d registers ===" % ft)
print("  pc =", hex(pc) if pc is not None else None, "->", whereis(pc) if pc else "(null)")
print("  lr =", hex(lr) if lr is not None else None, "->", whereis(lr) if lr else "?")
print("  fp =", hex(fp) if fp else None, " sp =", hex(sp) if sp else None)
xs = ts.get("x", [])
for i,xr in enumerate(xs):
    v = xr.get("value") if isinstance(xr,dict) else xr
    if v: print("  x%-2d = 0x%x  -> %s" % (i, v, whereis(v) if v>0x100000000 else ""))

# also flag any thread whose frames mention UnityFramework heavily (the main/il2cpp thread)
print("\n=== threads summary (name/queue, top frame module) ===")
for i, t in enumerate(threads):
    frs = t.get("frames", [])
    top = img_name(frs[0]["imageIndex"]) if frs else "?"
    mark = "  <-- FAULTING" if i == ft else ""
    print("  thread %2d  queue=%-24s top=%s%s" % (i, str(t.get("queue")), top, mark))
