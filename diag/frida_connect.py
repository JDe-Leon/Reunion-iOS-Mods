#!/usr/bin/env python3
"""Pre-armed Frida attach for the Sideloadly-injected gadget on a non-JB iPad.
Starts a usbmux port-forward (PC:27042 -> device:27042), then spins on connecting to
the gadget's listen socket and loads ff_probe.js the instant the app launches -- before
check #2 kills it. Avoids the device-wide enumerate hang by talking to the gadget directly.

Run this FIRST, then launch FF7EC on the iPad when it says to.
"""
import subprocess, sys, time, os, frida

HERE   = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "ff_probe.js")
PORT   = 27042
SERIAL = os.environ.get("FFEC_IOS_UDID", "")   # set FFEC_IOS_UDID to your device UDID

def on_message(message, data):
    t = message.get("type")
    if t == "error":
        print("[script-error]", message.get("stack") or message.get("description") or message)
    else:
        p = message.get("payload")
        if p is not None:
            print(p)

def main():
    if not os.path.exists(SCRIPT):
        print("missing", SCRIPT); return 1
    src = open(SCRIPT, encoding="utf-8").read()

    fwd_log = open(os.path.join(HERE, "forward.log"), "w")
    print("[*] starting usbmux forward %d -> device:%d ..." % (PORT, PORT))
    fwd = subprocess.Popen(
        [sys.executable, "-m", "pymobiledevice3", "usbmux", "forward",
         str(PORT), str(PORT), "--serial", SERIAL],
        stdout=fwd_log, stderr=subprocess.STDOUT)
    time.sleep(2.0)
    if fwd.poll() is not None:
        print("[!] forward exited early -- see", os.path.join(HERE, "forward.log")); return 1

    print("\n  ===================================================")
    print("   PRE-ARMED.   >>> LAUNCH FF7EC ON THE IPAD NOW <<<")
    print("  ===================================================\n")

    dm = frida.get_device_manager()
    session = None; t0 = time.time(); last = None
    while session is None:
        try:
            dev = dm.add_remote_device("127.0.0.1:%d" % PORT)
            session = dev.attach("Gadget")
        except Exception as e:
            last = e
            if time.time() - t0 > 180:
                print("[!] timed out waiting for gadget:", last); fwd.terminate(); return 1
            time.sleep(0.03)
    print("[+] attached to gadget in %.2fs" % (time.time() - t0))
    script = session.create_script(src)
    script.on("message", on_message)
    script.load()
    print("[+] ff_probe.js loaded -- watching (Ctrl+C to stop)")
    try:
        sys.stdin.read()
    except KeyboardInterrupt:
        pass
    fwd.terminate()
    return 0

if __name__ == "__main__":
    sys.exit(main())
