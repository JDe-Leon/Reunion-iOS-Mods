// 12-01: taken as-is from the iOS server update (816cf1ce8b04, Jabro's tools/phone-port.py build on our bridge) so our
// bundle carries it too. Turn it off for a test with "modsoff": ["ffec-quietstart-logic"] in ffec-features.json.
// ---- ffec-quiet-start (iOS, built from phone/quiet-start.ios.js by tools/phone-port.py, on Nyx's iOS bridge)
// ---- ffec-quietstart (iOS port of Nyx's Android quiet_start.js, quietlogs half; 11-30): the game logs thousands of
// harmless warnings ("Octo/DataManager: Record already exists but state is 'ADD'", 8600+ in 2.6 s on Android, each with
// a stack trace - building those is Unity logging's costly part). Debug.unityLogger.filterLogType is set to Assert:
// warnings and plain logs are dropped before Unity formats them; errors, asserts and exceptions still go through.
// iOS differences: the il2cpp C API is stripped, so this goes through Nyx's bridge on the main thread (Il2Cpp.perform)
// once the bridge is built (after the title's own start-up logging; login's logging is still cut).
// The noads half is already in the iOS bundle (Nyx's noads block). [timing] lines are Android only.
// ON unless "quietlogs": false in ffec-features.json. Logged as [quiet-start].
(function () {
  if (globalThis.__ffecQuietStart) return;
  globalThis.__ffecQuietStart = true;
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var GD = getenv('HOME') + '/Documents/ffec';
  var RD = globalThis.__ffecRd || (globalThis.__ffecRd = (function () { var c = {}; function ld(p) { var o = c[p] || (c[p] = {}); try { o.t = File.readAllText(p); o.e = null; } catch (e) { o.t = null; o.e = e; } return o; } setInterval(function () { for (var p in c) ld(p); }, 2000); var rd = function (p) { var o = c[p] || ld(p); if (o.e) throw o.e; return o.t; }; rd.forget = function (p) { delete c[p]; }; return rd; })());   // 11-30: one shared, cached read of ffec-features.json / hosts for every mod (refreshed every 2 s on the JS thread), so no game-thread hook reads a file
  var FF = GD + "/ffec-features.json", LG = GD.replace(/\/ffec$/, "") + "/Reunion-log.txt";
  function log(s) { try { var f = new File(LG, "a"); f.write(new Date().toISOString().substr(11, 12) + " [quiet-start] " + s + "\n"); f.close(); } catch (e) {} }
  var J = {}; try { J = JSON.parse(RD(FF).replace(/^﻿/, "")); } catch (e) {}
  if (J.quietlogs === false) { log("quietlogs: off (switch)"); return; }
  var I = globalThis.Il2Cpp;
  if (!I) { log("! quietlogs: no Il2Cpp bridge"); return; }
  I.perform(function () {
    try {
      var logger = I.domain.assembly("UnityEngine.CoreModule").image.class("UnityEngine.Debug").method("get_unityLogger").invoke();
      if (!logger || logger.isNull()) throw new Error("get_unityLogger returned null");
      var setF = logger.class.method("set_filterLogType", 1);
      new NativeFunction(setF.virtualAddress, "void", ["pointer", "int", "pointer"])(logger.handle, 1, setF.handle);   // LogType.Assert
      log("quietlogs: Unity warnings and plain logs off (errors and exceptions still logged)");
    } catch (e) { log("! quietlogs: " + e); }
  });
})();
