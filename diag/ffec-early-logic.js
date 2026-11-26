/* The only mod that hooks at the load (11-26): fast downloads. The game builds its downloader ~0.5 s after the mods
 * load, so this cannot wait with the rest (assemble.sh runs every other mod 5 s after the load - launch deaths cluster
 * while hooks go in during the load). AssetManager+AssetBundleAssetProvider(version, maxDownloadThread, maxLoadThread,
 * enableAssetDatabase): built with 32 parallel downloads instead of 8. Switch "fastdl" (on). Was in ffec-misc-logic. */
(function early() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(early, 500); return; }
  var base = Process.getModuleByName('UnityFramework').base;
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var FF = getenv('HOME') + '/Documents/ffec/ffec-features.json';
  function wlog(s) { try { send('[fastdl] ' + s); } catch (e) {} }
  var on = true; try { on = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')).fastdl !== false; } catch (e) {}
  var WANT = 32, T0 = Date.now(), WINDOW = 90000;
  HOOK.attach(base.add(0x11048c8), { onEnter: function (a) {
    var dl = a[2].toInt32();
    if (dl < WANT && on && Date.now() - T0 < WINDOW) { a[2] = ptr(WANT); wlog('downloader built: max downloads ' + dl + ' -> ' + WANT + ' (max loads ' + a[3].toInt32() + ')'); }
    else wlog('downloader built: max downloads ' + dl + ' (left as is)');
  } });
  wlog('ready (on=' + on + '; takes effect only when loaded at game start)');
})();
