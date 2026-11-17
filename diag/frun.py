#!/usr/bin/env python3
"""Live Frida runner: attach to the FF7EC gadget (via the pymobiledevice3 usbmux forward on 127.0.0.1:27042)
and run a JS file against it, streaming send()/console.log. Usage: python frun.py <script.js> [seconds]."""
import frida, time, sys
try: sys.stdout.reconfigure(encoding="utf-8", errors="replace"); sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception: pass

js_path = sys.argv[1]
secs = float(sys.argv[2]) if len(sys.argv) > 2 else 3.0
dev = frida.get_device_manager().add_remote_device("127.0.0.1:27042")
procs = None
for i in range(10):
    try:
        procs = dev.enumerate_processes(); break
    except Exception as e:
        print("[retry %d] %s" % (i, e)); time.sleep(1)
if not procs:
    print("NO GADGET (is the game running + forward up?)"); sys.exit(1)
pid = procs[0].pid
session = dev.attach(pid)

def on_message(m, data):
    t = m.get("type")
    if t == "send": print(m["payload"])
    elif t == "log": print("[log]", m.get("payload"))
    else: print("ERR:", m)

with open(js_path, encoding="utf-8") as f: src = f.read()
script = session.create_script(src)
script.on("message", on_message)
script.load()
time.sleep(secs)
try: session.detach()
except Exception: pass
