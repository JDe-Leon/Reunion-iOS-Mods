'use strict';
/* One-shot micro-benchmark: isolates Transform.GetChild and RectTransform.set_anchoredPosition cost,
 * FROZEN vs briefly-RESUMED monitors, to decide if the ~6ms/call buff-icon lag is suspend-caused or inherent.
 * Safety: only resumes if refreeze resolves via symbol; refreeze runs in finally (always re-suspends).
 * Triggers once on the first in-combat UpdateIconsActive (needs a valid icon child). Brief game freeze expected. */
(function () {
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME ? HOME + '/Documents/ffec' : '/tmp', LOG = GD + '/ffec-bench.log';
  function log(s) { try { var f = new File(LOG, 'a'); f.write(s + '\n'); f.close(); } catch (e) {} }
  function clog(s) { log(s); try { console.log('[bench]' + s); } catch (e) {} }
  clog('\n=== ffec bench (GetChild / set_anchoredPosition, frozen vs resumed) @' + Date.now() + ' ===');

  var uf = Process.findModuleByName('UnityFramework'); if (!uf) { clog('no UnityFramework'); return; }
  var base = uf.base;
  var GCH = new NativeFunction(base.add(0x7072008), 'pointer', ['pointer', 'int', 'pointer']);         // Transform.GetChild(int)
  var GAP = new NativeFunction(base.add(0x706df40), ['float', 'float'], ['pointer', 'pointer']);        // RectTransform.get_anchoredPosition
  var SAP = new NativeFunction(base.add(0x706dfe8), 'void', ['pointer', ['float', 'float'], 'pointer']); // RectTransform.set_anchoredPosition
  var GCC = new NativeFunction(base.add(0x7071900), 'int', ['pointer', 'pointer']);                      // Transform.get_childCount

  // monitor control (resolve via LC_SYMTAB symbols, per resume handoff; refreeze MUST resolve or we don't resume)
  function sym(name) { try { var m = Process.getModuleByName('libffecmods.dylib'); var ss = m.enumerateSymbols(); for (var i = 0; i < ss.length; i++) if (ss[i].name === name) return ss[i].address; } catch (e) {} return null; }
  var sList = sym('ffec_list_frozen'), sRes = sym('ffec_resume_frozen'), sRef = sym('ffec_refreeze');
  var fList = sList ? new NativeFunction(sList, 'int', []) : null;
  var fRes = sRes ? new NativeFunction(sRes, 'uint64', ['int']) : null;
  var fRef = sRef ? new NativeFunction(sRef, 'uint64', ['int']) : null;
  clog('monitor syms: list=' + sList + ' resume=' + sRes + ' refreeze=' + sRef + (fRef ? '' : '  (refreeze unresolved -> RESUMED test SKIPPED for safety)'));

  var ranges = null;
  function readable(p) { if (!p || p.isNull()) return false; if (!ranges) { try { ranges = Process.enumerateRanges('r--'); } catch (e) { return false; } } for (var i = 0; i < ranges.length; i++) { var r = ranges[i]; if (p.compare(r.base) >= 0 && p.compare(r.base.add(r.size)) < 0) return true; } return false; }

  var N = 200, done = false;
  function benchGCH(parent) { var t = Date.now(); for (var i = 0; i < N; i++) GCH(parent, 0, NULL); return Date.now() - t; }
  function benchSAP(child, bx, by) { var t = Date.now(); for (var i = 0; i < N; i++) SAP(child, [bx + (i & 1), by], NULL); return Date.now() - t; }

  function runBench(presenter) {
    try {
      var parent = presenter.add(0x20).readPointer(); if (!readable(parent)) { clog('bench: parent not readable'); done = false; return; }
      var cnt = GCC(parent, NULL); if (cnt < 1) { clog('bench: cnt=' + cnt + ' (no children yet) - will retry'); done = false; return; }
      var child = GCH(parent, 0, NULL); if (!readable(child)) { clog('bench: child0 not readable'); done = false; return; }
      var p0 = GAP(child, NULL), bx = p0[0], by = p0[1];
      clog('bench: cnt=' + cnt + ' child=' + child + ' pos=[' + Math.round(bx) + ',' + Math.round(by) + ']  (brief freeze now)');

      // warmup (exclude one-time NativeFunction codegen)
      for (var w = 0; w < 5; w++) { GCH(parent, 0, NULL); SAP(child, [bx, by], NULL); }

      // ---- FROZEN (default resume-build state) ----
      var fg = benchGCH(parent), fs = benchSAP(child, bx, by);

      // ---- RESUMED (only if refreeze is resolvable) ----
      var rg = -1, rs = -1, nfroz = fList ? fList() : -1;
      if (fRes && fRef) {
        var k;
        try {
          for (k = 0; k < (nfroz > 0 ? nfroz : 3); k++) { try { fRes(k); } catch (e) {} }
          rg = benchGCH(parent); rs = benchSAP(child, bx, by);
        } finally {
          for (k = 0; k < (nfroz > 0 ? nfroz : 3); k++) { try { fRef(k); } catch (e) {} }  // ALWAYS re-suspend
        }
      }
      try { SAP(child, [bx, by], NULL); } catch (e) {} // restore position

      clog('RESULT GetChild:            frozen ' + (fg / N).toFixed(3) + ' ms/call (' + fg + 'ms/' + N + ')' + (rg >= 0 ? '  | resumed ' + (rg / N).toFixed(3) + ' ms/call (' + rg + 'ms/' + N + ')' : '  | resumed n/a'));
      clog('RESULT set_anchoredPosition: frozen ' + (fs / N).toFixed(3) + ' ms/call (' + fs + 'ms/' + N + ')' + (rs >= 0 ? '  | resumed ' + (rs / N).toFixed(3) + ' ms/call (' + rs + 'ms/' + N + ')' : '  | resumed n/a'));
      clog('frozenMonitorCount=' + nfroz + '  N=' + N);
    } catch (e) { clog('bench err ' + (e && e.stack || e)); }
  }

  function run() {
    if (!Process.findModuleByName('UnityFramework')) return false;
    Interceptor.attach(base.add(0xfb3404), {   // CharacterStatusEffectIconPresenter.UpdateIconsActive
      onEnter: function (a) { this.p = a[0]; },
      onLeave: function () { if (done) return; try { if (readable(this.p)) { done = true; runBench(this.p); } } catch (e) { done = false; clog('onLeave err ' + e); } }
    });
    clog('bench hook installed. BE IN A FIGHT with a buff showing to trigger (one-shot). Expect a ~1-5s freeze during measurement.');
    return true;
  }
  var tries = 0;
  function poll() { try { if (run()) return; } catch (e) { clog('run threw ' + e); } if (++tries < 60) setTimeout(poll, 2000); else clog('gave up'); }
  setTimeout(poll, 8000);
})();
