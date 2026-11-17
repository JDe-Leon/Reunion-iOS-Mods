/* ffec-battle-turbo (iOS port of the Android/Reunion mod, ffec-mods.js ~5563): battle speed x1-x3 on top of the game's
 * own speed setting, from the Mods tab's slider ("turbo" in ffec-features.json; 1 = off, 0.25 steps).
 * Command.Battle.BattleSystem.ApplyBattleSpeedIndex: each time the game applies its speed setting, the speed table
 * SettingData.timeScaleSetting.timeScales above index 0 (x1, kept) is multiplied - the game's own speed button still
 * works and turbo stacks on it. Only in a fight the device simulates itself (globalThis.ffecRealSolo, defined here and
 * shared with the skip mods): co-op and server-run fights stay as the game sets them. Applies from the next fight (or
 * the next press of the game's speed button). Both SettingData.Instance and the fight's OverrideSetting are scaled. */
(function turbo() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(turbo, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base;
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-turbo.log';
  var nlog = 0;
  function tlog(s) { if (nlog++ > 200) return; try { send('[turbo] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }
  var MAX = 3;
  function norm(t) { t = Number(t); if (!(t >= 1)) return 1; return Math.min(MAX, Math.round(t * 4) / 4); }
  var MULT = 1; try { MULT = norm(JSON.parse(File.readAllText(FF).replace(/^﻿/, '')).turbo); } catch (e) {}
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (k === 'turbo') { var m = norm(v); if (m !== MULT) { MULT = m; tlog('turbo -> x' + m + ' (from the next fight / speed press)'); } } };

  // ---- real solo (shared): BattleSystem.Setup(13 args) a[2] = multiplayer flag; mode @0x110 (0 = solo), battle id @0x140
  var O_MODE = 0x110, O_RES = 0x140, O_OVERRIDE = 0x118;
  var curBs = null, curMulti = false, lastKey = -1;
  var CONVERTED = {}; [11, 12, 13, 14, 15, 16, 17].forEach(function (x) { CONVERTED[x] = 1; });   // Reunion's converted battles
  function realSolo() {
    if (curMulti || !curBs) return false;
    var m = 0, r = 0; try { m = curBs.add(O_MODE).readU32(); r = curBs.add(O_RES).readS64().toNumber(); } catch (e) {}
    // a fight Fight on the phone moved onto the device (Max Damage etc.) counts as solo too: its logic runs here
    if (globalThis.ffecLocalFight && curBs.equals(globalThis.ffecLocalFight)) { if (lastKey !== -2) { lastKey = -2; tlog('battle mode ' + m + ', battle ' + r + ' - on the device (Fight on the phone) -> real solo'); } return true; }
    var conv = !!CONVERTED[r], key = m * 2 + (conv ? 1 : 0);
    if (key !== lastKey) { lastKey = key; tlog('battle mode ' + m + ', battle ' + r + (conv ? ' (converted)' : '') + ' -> ' + (m === 0 && !conv ? 'real solo' : 'not solo')); }
    return m === 0 && !conv;
  }
  if (typeof globalThis.ffecRealSolo !== 'function') globalThis.ffecRealSolo = realSolo;
  HOOK.attach(base.add(0xf0a58c), { onEnter: function (a) {                    // BattleSystem.Setup(bool, bool, bool, ...)
    try { curBs = a[0]; curMulti = (a[2].toUInt32() & 255) !== 0; } catch (e) { tlog('! Setup: ' + e); }
  } });

  // ---- the speed table
  var getInstance = new NativeFunction(base.add(0xdb2eb8), 'pointer', ['pointer']);   // SettingData.get_Instance (static)
  var orig = {}, last = {};
  function scale(sd, tag, m) {
    if (!sd || sd.isNull()) return;
    var ts = sd.add(0xa8).readPointer(); if (ts.isNull()) return;                      // timeScaleSetting
    var arr = ts.add(0x10).readPointer(); if (arr.isNull()) return;                    // float[] timeScales
    var n = arr.add(0x18).readU32(); if (n < 1 || n > 16) return;
    var k = arr.toString();
    if (!orig[k]) { orig[k] = []; for (var i = 0; i < n; i++) orig[k].push(arr.add(0x20 + i * 4).readFloat()); tlog(tag + ' battle speeds [' + orig[k].map(function (v) { return v.toFixed(2); }).join(', ') + ']'); }
    var o = orig[k];
    for (var j = 1; j < o.length; j++) arr.add(0x20 + j * 4).writeFloat(o[j] * m);
    if (last[k] !== m) { last[k] = m; tlog(tag + ' x' + m + ' -> [' + o.map(function (v, q) { return (q ? v * m : v).toFixed(2); }).join(', ') + ']'); }
  }
  HOOK.attach(base.add(0xf139f8), { onEnter: function (a) {                    // BattleSystem.ApplyBattleSpeedIndex()
    try {
      var bs = a[0]; if (!curBs || !bs.equals(curBs)) { curBs = bs; }
      var m = realSolo() ? MULT : 1;
      scale(getInstance(NULL), 'Instance', m);
      try { scale(bs.add(O_OVERRIDE).readPointer(), 'Override', m); } catch (e) {}
    } catch (e) { tlog('! ' + e); }
  } });
  tlog('ready (turbo x' + MULT + ')');
})();
