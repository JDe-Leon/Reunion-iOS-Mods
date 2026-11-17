/* Cold read, POINTER-ONLY. Are the two loader MethodInfo slots populated at cold title, and is each
 * methodPointer the shared loader? NO readUtf8String (metadata strings deadlock when monitors are frozen),
 * NO Interceptor (no code writes -> no anti-tamper trip). Cannot deadlock, cannot freeze. */
(function () {
  function L(s){ try { send('[slot2] ' + s); } catch (e) {} }
  try {
    var UF = Process.getModuleByName('UnityFramework'); if (!UF) { L('no UnityFramework'); return; }
    var base = UF.base;
    var SLOTC = base.add(0xBE10D28), SLOTW = base.add(0xBE10DD0), SHARED = base.add(0x3191f84);
    L('UF base ' + base + '   SHARED(loader)=' + SHARED);
    function rd(tag, slot) {
      try {
        var mi = slot.readPointer();
        if (!mi || mi.isNull()) { L(tag + ' = NULL (not populated)'); return false; }
        var mp = NULL; try { mp = mi.readPointer(); } catch (e) {}
        L(tag + ' = ' + mi + '   methodPointer=' + mp + (mp && !mp.isNull() && mp.equals(SHARED) ? '   == SHARED (valid)' : '   (!= SHARED)'));
        return true;
      } catch (e) { L(tag + ' read err ' + e); return false; }
    }
    function snap(t) { var c = rd('CHAR', SLOTC), w = rd('WEAP', SLOTW); L('SUMMARY ' + t + ': char=' + (c ? 'POPULATED' : 'null') + '  weap=' + (w ? 'POPULATED' : 'null')); }
    snap('t0 (cold)');
    var n = 0, iv = setInterval(function () { n++; snap('t+' + (n * 3) + 's'); if (n >= 6) { clearInterval(iv); L('DONE'); } }, 3000);
  } catch (e) { L('ERR ' + (e && e.stack ? e.stack : e)); }
})();
