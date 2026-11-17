/* name-adapter validation — assumes makeIl2 (ffec-adapter.js) and __MAP (pruned name-map) are already defined above. */
(function () {
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME ? HOME + '/Documents/ffec' : '/tmp', LOG = GD + '/ffec-adapter-test.log';
  function log(s) { try { var f = new File(LOG, 'a'); f.write(s + '\n'); f.close(); } catch (e) {} }
  function clog(s) { log(s); try { console.log('[adapter]' + s); } catch (e) {} }
  clog('\n=== ffec name-adapter test @' + Date.now() + ' ===');
  function go() {
    var m = Process.findModuleByName('UnityFramework'); if (!m) { clog('no UF; retry'); return false; }
    var base = m.base; clog('UF base=' + base);
    var il2;
    try { il2 = makeIl2(base, __MAP); } catch (e) { clog('makeIl2 err ' + e); return true; }
    try {
      var P = il2.cls('Command.Battle.CharacterStatusEffectIconPresenter');
      var uia = P.method('UpdateIconsActive');
      var off = P.fieldOff('_activeIconInfos');
      var T = il2.cls('UnityEngine.Transform');
      var gch = T.method('GetChild', 1), gcc = T.method('get_childCount');
      var R = il2.cls('UnityEngine.RectTransform');
      var sap = R.method('set_anchoredPosition', 1);
      clog('RESOLVE idx(P)=' + P.idx + ' UpdateIconsActive=' + uia.addr.sub(base) + ' (want 0xfb3404)');
      clog('  _activeIconInfos off=0x' + off.toString(16) + ' (want 0x108)');
      clog('  Transform.GetChild=' + gch.addr.sub(base) + ' (want 0x7072008)  get_childCount=' + gcc.addr.sub(base) + ' (want 0x7071900)');
      clog('  RectTransform.set_anchoredPosition=' + sap.addr.sub(base) + ' (want 0x706dfe8)');
      var okA = uia.addr.sub(base).toInt32() === 0xfb3404 && off === 0x108 &&
        gch.addr.sub(base).toInt32() === 0x7072008 && gcc.addr.sub(base).toInt32() === 0x7071900 &&
        sap.addr.sub(base).toInt32() === 0x706dfe8;
      clog('ADDRESS MATCH (resolved-by-name == hand-verified): ' + (okA ? 'PASS' : 'FAIL'));
      // end-to-end live: hook by the name-resolved method; inside, GET a field + CALL a method, both by name
      var hits = 0;
      uia.hook({
        onEnter: function (a) { this.p = a[0]; },
        onLeave: function () {
          if (hits >= 3) return;
          try {
            var list = P.get(this.p, '_activeIconInfos');
            var cnt = (list && !list.isNull()) ? list.add(0x18).readS32() : -1;
            var parent = P.get(this.p, '_instantiateTransform');
            var kids = (parent && !parent.isNull()) ? gcc.call(parent) : -1;
            clog('HOOK FIRED #' + (hits + 1) + ': field _activeIconInfos.count=' + cnt + ', call get_childCount(instTransform)=' + kids);
            hits++;
          } catch (e) { clog('hook body err ' + e); hits++; }
        }
      });
      clog('hooked UpdateIconsActive by name — enter a fight to confirm live field-get + method-call by name');
    } catch (e) { clog('resolve err ' + (e && e.stack || e)); }
    return true;
  }
  var t = 0; (function poll() { try { if (go()) return; } catch (e) { clog('go threw ' + e); } if (++t < 40) setTimeout(poll, 2000); else clog('gave up'); })();
})();
