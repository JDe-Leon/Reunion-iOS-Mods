#!/usr/bin/env python3
"""ios_dev.py - the dev loop for the SHIP (script-mode) build, over USB. Windows Python:

    py.exe -I diag/ios_dev.py push [file]   put a testing copy in Documents/ffec/ffec-mods.js (default drop/ffec-mods.js);
                                             it wins over the built-in mods from the NEXT game launch
    py.exe -I diag/ios_dev.py clear          remove the testing copy: the built-in mods again from the next launch
    py.exe -I diag/ios_dev.py status         which script the next launch runs, and the log sizes
    py.exe -I diag/ios_dev.py log [n]        the last n lines (default 80) of Documents/Reunion-log.txt, the ONE log
                                             (since 11-26: loader, wrapper, settings and every mod's lines)
    py.exe -I diag/ios_dev.py follow         keep printing new Reunion-log.txt lines (Ctrl+C to stop)
    py.exe -I diag/ios_dev.py loader [n]     the loader / update lines of the last n log lines
    py.exe -I diag/ios_dev.py noupdate on|off   Documents/ffec/no-update: stop / allow the server-update check

The loader (Frameworks/ffec-loader.js, shipped as ffec-gadget.js) picks: testing copy > server update > built-in.
The app is found by its bundle id prefix (Sideloadly adds a suffix); nothing device-specific is stored here.
"""
import hashlib, os, sys, time
from pymobiledevice3.lockdown import create_using_usbmux
from pymobiledevice3.services.house_arrest import HouseArrestService
from pymobiledevice3.services.installation_proxy import InstallationProxyService

PREFIX = "com.square-enix.ff7ecww"
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
D = "/Documents/ffec"


def connect():
    ld = create_using_usbmux(serial=os.environ.get("FFEC_IOS_UDID") or None)
    apps = InstallationProxyService(lockdown=ld).get_apps(application_type="User")
    ids = [k for k in apps if k.startswith(PREFIX)]
    if not ids:
        raise SystemExit("FF7EC (%s*) is not installed on this device" % PREFIX)
    if not apps[ids[0]].get("UIFileSharingEnabled"):
        raise SystemExit("this FF7EC install has no file sharing (not a SHIP build?)")
    return HouseArrestService(lockdown=ld, bundle_id=ids[0], documents_only=True)


def size(afc, p):
    try:
        return int(afc.stat(p).get("st_size", 0))
    except Exception:
        return None


LOG = "/Documents/Reunion-log.txt"


def tail(afc, name, n):
    p = name if name.startswith("/") else D + "/" + name
    if size(afc, p) is None:
        print("(no %s yet)" % name); return
    txt = afc.get_file_contents(p).decode("utf-8", "replace").splitlines()
    print("\n".join(txt[-n:]))


def main():
    try:  # the log has non-ASCII text (✓, —): don't die on a cp1252 console or a pipe
        sys.stdout.reconfigure(errors="replace")
    except Exception:
        pass
    a = sys.argv[1:] or ["status"]
    cmd = a[0]
    afc = connect()
    try:
        afc.makedirs(D)
    except Exception:
        pass
    if cmd == "push":
        src = a[1] if len(a) > 1 else os.path.join(HERE, "drop", "ffec-mods.js")
        data = open(src, "rb").read()
        if len(data) < 1000:
            raise SystemExit("%s looks too small (%d bytes)" % (src, len(data)))
        afc.set_file_contents(D + "/ffec-mods.js", data)
        print("testing copy pushed: %s (%d KB, sha256 %s) - relaunch the game to run it"
              % (os.path.basename(src), len(data) // 1024, hashlib.sha256(data).hexdigest()[:12]))
    elif cmd == "clear":
        if size(afc, D + "/ffec-mods.js") is None:
            print("no testing copy - the built-in mods run")
        else:
            afc.rm(D + "/ffec-mods.js"); print("testing copy removed - relaunch the game for the built-in mods")
    elif cmd == "status":
        t = size(afc, D + "/ffec-mods.js")
        print("next launch runs: " + ("the TESTING COPY (%d KB)" % (t // 1024) if t else "the built-in mods (or a server update)"))
        print("update check: " + ("OFF (no-update)" if size(afc, D + "/no-update") is not None else "on"))
        s = size(afc, LOG)
        print("  Reunion-log.txt  %s" % ("-" if s is None else "%d KB" % (s // 1024)))
    elif cmd == "log":
        tail(afc, LOG, int(a[1]) if len(a) > 1 else 80)
    elif cmd == "loader":
        n = int(a[1]) if len(a) > 1 else 30
        if size(afc, LOG) is None: print("(no Reunion-log.txt yet)")
        else: print("\n".join(l for l in afc.get_file_contents(LOG).decode("utf-8", "replace").splitlines()[-n:] if "[loader]" in l or "[update]" in l))
    elif cmd == "follow":
        p, seen = LOG, size(afc, LOG) or 0
        print("(following Reunion-log.txt from %d KB; Ctrl+C to stop)" % (seen // 1024))
        while True:
            s = size(afc, p) or 0
            if s < seen:
                seen = 0   # trimmed at a launch (past 6 MB), or cleared
            if s > seen:
                data = afc.get_file_contents(p)[seen:]
                sys.stdout.write(data.decode("utf-8", "replace")); sys.stdout.flush(); seen = s
            time.sleep(1.5)
    elif cmd == "noupdate":
        on = len(a) > 1 and a[1] == "on"
        if on:
            afc.set_file_contents(D + "/no-update", b""); print("update check OFF")
        else:
            if size(afc, D + "/no-update") is not None: afc.rm(D + "/no-update")
            print("update check on")
    else:
        print(__doc__)


if __name__ == "__main__":
    main()
