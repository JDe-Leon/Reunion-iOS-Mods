/* frame-hierarchy probe — assumes makeIl2 + __MAP defined above. Walks each buff-icon presenter's transform up to
 * its panel root, logging GameObject names + anchoredPositions, so we can identify the frame to lift per character. */
(function () {
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME ? HOME + '/Documents/ffec' : '/tmp', LOG = GD + '/ffec-frames.log';
  function log(s) { try { var f = new File(LOG, 'a'); f.write(s + '\n'); f.close(); } catch (e) {} }
  function clog(s) { log(s); try { console.log('[frames]' + s); } catch (e) {} }
  clog('\n=== ffec frame-hierarchy probe @' + Date.now() + ' ===');
  function go() {
    var m = Process.findModuleByName('UnityFramework'); if (!m) { clog('no UF; retry'); return false; }
    var base = m.base; clog('UF base=' + base);
    var il2; try { il2 = makeIl2(base, __MAP); } catch (e) { clog('makeIl2 err ' + e); return true; }
    try {
      var P = il2.cls('Command.Battle.CharacterStatusEffectIconPresenter');
      var uia = P.method('UpdateIconsActive');
      var getTransform = il2.cls('UnityEngine.Component').method('get_transform');
      var getParent = il2.cls('UnityEngine.Transform').method('get_parent');
      var getName = il2.cls('UnityEngine.Object').method('get_name');
      var getAP = il2.cls('UnityEngine.RectTransform').method('get_anchoredPosition');
      var seen = {}, nseen = 0;
      uia.hook({
        onEnter: function (a) { this.p = a[0]; },
        onLeave: function () {
          try {
            var key = this.p.toString(); if (seen[key] || nseen >= 7) return; seen[key] = 1; nseen++;
            clog('--- presenter #' + nseen + ' @' + this.p + ' ---');
            var t = getTransform.call(this.p);
            for (var i = 0; i < 11 && t && !t.isNull(); i++) {
              var nm = il2.readStr(getName.call(t));
              var pos = '';
              try { var ap = getAP.call(t); pos = ' ap=[' + Math.round(ap[0]) + ',' + Math.round(ap[1]) + ']'; } catch (e) {}
              clog('  L' + i + ': ' + nm + pos);
              t = getParent.call(t);
            }
          } catch (e) { clog('probe err ' + (e && e.stack || e)); }
        }
      });
      clog('frame-probe hooked by name — enter a fight to dump each panel hierarchy (top to root)');
    } catch (e) { clog('resolve err ' + (e && e.stack || e)); }
    return true;
  }
  var t = 0; (function poll() { try { if (go()) return; } catch (e) { clog('go threw ' + e); } if (++t < 40) setTimeout(poll, 2000); else clog('gave up'); })();
})();
