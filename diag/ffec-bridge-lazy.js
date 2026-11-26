/* ffec-bridge lazy loader (11-25). The bridge (ffec-bridge.js) is carried as TEXT and built only when a mod first calls
 * Il2Cpp.perform / mainThread.schedule - on the main thread, after the mods have loaded. At load this defines a 3-key
 * stub and nothing else, so the bundle's load is the same as before the bridge existed. (With the bridge built at load,
 * launches died during the +15 s mod load more often: 11-25 bisect, this morning's bundle 0/6 vs + bridge 1/7 and
 * 3/9 for the session's bundles. The bridge runs no game code at load, so the cause is indirect; this removes it.)
 * A mod that captured the stub (var I = globalThis.Il2Cpp) gets the real API copied onto it when the bridge is built.
 * assemble.sh replaces __FFEC_BRIDGE_SRC__ with ffec-bridge.js as a JSON string.
 * 11-26: the bridge-ported mods (ffec-gcskip-logic, ffec-reunionpc-logic, ~58 KB) are carried as text too (LAZY) and run
 * right after the bridge is built, on the main thread after the load - two of three launches died mid-load again once
 * the bundle had grown (random module, as before the lazy bridge). All their work waited for Il2Cpp.perform anyway.
 * The build is started by the loader itself (first main-thread pump), since no mod left in the load calls perform. */
(function () {
  var SRC = __FFEC_BRIDGE_SRC__, LAZY = __FFEC_LAZY_SRC__, real = null;
  function ensure() {
    if (real) return real;
    new Function('send', 'console', 'File', SRC)(send, console, File);
    var r = globalThis.Il2Cpp;
    if (!r || r === stub || !r.domain) throw new Error('ffec-bridge did not build');
    Object.getOwnPropertyNames(r).forEach(function (k) {
      if (k === 'perform' || k === 'mainThread' || k === '__stub') return;
      Object.defineProperty(stub, k, Object.getOwnPropertyDescriptor(r, k));
    });
    real = r;
    if (LAZY) { var src = LAZY; LAZY = ''; try { new Function('send', 'console', 'File', src)(send, console, File); } catch (e) { try { send('[bridge] ! lazy mods: ' + (e.stack || e)); } catch (_) {} } }
    return real;
  }
  function onMainP(block) {
    return new Promise(function (resolve, reject) {
      (function go() {
        if (!globalThis.ffecR) { setTimeout(go, 500); return; }
        globalThis.ffecR.onMain(function () {
          try { ensure(); resolve(block()); }
          catch (e) { try { send('[bridge] ! perform: ' + (e.stack || e)); } catch (_) {} reject(e); }
        });
      })();
    });
  }
  var stub = { __ffec: true, __stub: true, perform: onMainP, mainThread: { schedule: onMainP } };
  globalThis.Il2Cpp = stub;
  // 11-26: built 10 s after the load, not on the first pump. Launch deaths cluster in the seconds around the mod load
  // while hooks go in (mid-load x2, and once 0.3 s after the load as the LAZY mods hooked ~30 methods); everything here
  // acts on Home or later, and a mod calling perform earlier still builds it at once.
  setTimeout(function () { onMainP(function () {}).catch(function () {}); }, 10000);
})();
