/* ffec-fps (11-26, owner): Frame Rate 30 / 60 / 120 (Mods > Menus > Display, pips; key "fps", default 30 = the game's).
 * The game targets 30 (SystemOperator.DefaultFrameRate). Every change it makes goes SetApplicationFrameRate ->
 * ResetApplicationFrameRate (UF+0x5782D8) -> Application.set_targetFrameRate (UF+0x7017F30), which this hook overrides
 * with the picked rate. A pick applies at once: set_targetFrameRate called directly on the main thread with the rate
 * (11-26 on-device: calling the game's Reset from the pump never reached our hook - Frida fires no hooks for calls made
 * inside a callback - so 120 was never applied). 120 needs a
 * 120 Hz screen (ProMotion iPads / iPhones; iPhones also need CADisableMinimumFrameDurationOnPhone, set by the SHIP
 * IPA builder) - elsewhere iOS caps it at 60. */
(function fps() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(fps, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base;
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var FF = getenv('HOME') + '/Documents/ffec/ffec-features.json';
  function say(s) { try { send('[fps] ' + s); } catch (e) {} }
  function pick() { try { var v = Number(JSON.parse(File.readAllText(FF).replace(/^﻿/, '')).fps); return v === 60 || v === 120 ? v : 30; } catch (e) { return 30; } }
  // 11-26 (on-device: one launch died while the deferred mods' hooks went in during the game's boot): this hook and the
  // saved rate wait until 30 s after load - the title runs at the game's own 30 until then
  setTimeout(start, 30000);
  function start() {
  var want = pick(), setRate = new NativeFunction(base.add(0x7017F30), 'void', ['int', 'pointer']), logs = 0;
  HOOK.attach(base.add(0x7017F30), { onEnter: function (a) {           // Application.set_targetFrameRate(int)
    var asked = a[0].toInt32();
    if (want !== 30 && asked > 0 && asked !== want) { a[0] = ptr(want); if (logs++ < 6) say('game asked ' + asked + ' fps -> ' + want); }
  } });
  function apply(why) { try { ffecR.onMain(function () { try { setRate(want, NULL); say(want + ' fps (' + why + ')'); } catch (e) { say('apply: ' + e); } }); } catch (e) { say('apply: ' + e); } }
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (k === 'fps') { var n = Number(v); want = n === 60 || n === 120 ? n : 30; apply('picked'); } };
  if (want !== 30) apply('saved setting'); else say('ready (30 fps, the game\'s own)');
  }
})();
