/* ffec-hb: bump the native wrapper's stall-watchdog heartbeat once per frame. Only active with the WATCHDOG build
 * (libffecmods-watchdog.dylib exports ffec_hb / ffec_wd_dump); a no-op on any other build. The exports are in
 * LC_SYMTAB, not the exports trie, so resolve with enumerateSymbols (handoff Part 1). globalThis.ffecWdDump() forces a
 * dump on demand. The watchdog is what makes Draw Intro debuggable: if a hook blocks the main thread, the heartbeat
 * stops and the native watchdog (which keeps running) dumps every thread's state to Documents/ffwrap.log. */
(function hb() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(hb, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base;
  function sym(name) {
    var m = Process.findModuleByName('libffecmods.dylib'); if (!m) return null;
    try { var s = m.enumerateSymbols(); for (var i = 0; i < s.length; i++) if (s[i].name === name || s[i].name === '_' + name) return s[i].address; } catch (e) {}
    return null;
  }
  var hbA = sym('ffec_hb'), dumpA = sym('ffec_wd_dump');
  if (!hbA) { try { send('[hb] no ffec_hb export - not the watchdog build; heartbeat off'); } catch (e) {} return; }
  var hbFn = new NativeFunction(hbA, 'void', []);
  globalThis.ffecWdDump = dumpA ? new NativeFunction(dumpA, 'void', []) : function () {};
  (globalThis.HOOK || Interceptor).attach(base.add(0x7149f60), { onEnter: function () { try { hbFn(); } catch (e) {} } });   // CanvasUpdateRegistry.PerformUpdate
  try { send('[hb] heartbeat on (watchdog build) - stalls dump to Documents/ffwrap.log'); } catch (e) {}
})();
