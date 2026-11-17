/* Read-only: are the two LoadAssetWithHandleAsync<T> MethodInfo metadata-usage slots populated, and when?
 * Slots (VA, base-relative): CHAR 0xBE10D28, WEAP 0xBE10DD0. Loader shared code 0x3191f84.
 * All reads guarded + try/catch — no il2cpp calls, so no lock/freeze risk. */
(function () {
  function L(s){ try { send('[slot] ' + s); } catch (e) {} }
  try {
    var UF = Process.getModuleByName('UnityFramework'); if (!UF) { L('no UnityFramework'); return; }
    var base = UF.base;
    var SLOTC = base.add(0xBE10D28), SLOTW = base.add(0xBE10DD0), SHARED = base.add(0x3191f84);
    L('UF base ' + base + '   loader(SHARED)=' + SHARED);

    function rd(tag, slot) {
      try {
        if (!Process.findRangeByAddress(slot)) { L(tag + ' slot ' + slot + ' NOT in a mapped range'); return null; }
        var mi = slot.readPointer();
        if (!mi || mi.isNull()) { L(tag + ' = NULL (slot not populated yet)'); return null; }
        var mp = 'n/a', kn = '?', nm = '?', match = false;
        try { mp = mi.readPointer(); match = mp.equals(SHARED); } catch (e) {}
        try { nm = mi.add(0x18).readPointer().readUtf8String(); } catch (e) {}
        try { kn = mi.add(0x20).readPointer().add(0x10).readPointer().readUtf8String(); } catch (e) {}
        L(tag + ' = ' + mi + '   methodPointer=' + mp + (match ? '  == SHARED (VALID slot)' : '  != SHARED') + '   name=' + nm + '   klass=' + kn);
        return mi;
      } catch (e) { L(tag + ' read err ' + e); return null; }
    }

    L('--- read at attach (t0) ---');
    var c0 = rd('CHAR', SLOTC), w0 = rd('WEAP', SLOTW);
    L('SUMMARY t0: char=' + (c0 ? 'POPULATED' : 'null') + '  weap=' + (w0 ? 'POPULATED' : 'null'));

    // If a character/weapon load happens during the window, confirm the slot == the harvested MethodInfo arg.
    Interceptor.attach(SHARED, { onEnter: function (a) {
      try {
        var p = ''; try { var sp = a[1], ln = sp.add(0x10).readS32(); p = (ln > 0 && ln < 600) ? sp.add(0x14).readUtf16String(ln) : ''; } catch (e) {}
        var k = p.indexOf('data/character/3d/') === 0 ? 'CHAR' : p.indexOf('data/weapon/3d/') === 0 ? 'WEAP' : null;
        if (!k) return;
        var slot = k === 'CHAR' ? SLOTC : SLOTW, cur = slot.readPointer();
        L('loader fired ' + k + ' (' + p + ')  arg-MI=' + a[4] + '  slotNow=' + cur + '  slot==arg? ' + (cur && a[4] && cur.equals(a[4])));
      } catch (e) {}
    } });

    var t = 0, iv = setInterval(function () {
      t++;
      try { var c = SLOTC.readPointer(), w = SLOTW.readPointer();
        L('[t+' + (t * 3) + 's] char=' + (c.isNull() ? 'null' : c) + '  weap=' + (w.isNull() ? 'null' : w));
      } catch (e) {}
      if (t >= 7) { clearInterval(iv); L('DONE'); }
    }, 3000);
  } catch (e) { L('ERR ' + (e && e.stack ? e.stack : e)); }
})();
