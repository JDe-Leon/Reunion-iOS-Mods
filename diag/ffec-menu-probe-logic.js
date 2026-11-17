/* menu structure probe — assumes makeIl2 + __MAP above. Dumps the repurposed Mods-tab page (OptionMainContentTrackAd)
 * subtree so we can see the switch row to clone + how the list is built, for the multi-row menu. */
(function () {
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME ? HOME + '/Documents/ffec' : '/tmp', LOG = GD + '/ffec-menu.log';
  function log(s) { try { var f = new File(LOG, 'a'); f.write(s + '\n'); f.close(); } catch (e) {} }
  function clog(s) { log(s); try { console.log('[menu]' + s); } catch (e) {} }
  clog('\n=== ffec menu structure probe @' + Date.now() + ' ===');
  function ok(p) { return !!p && !p.isNull(); }
  function go() {
    var m = Process.findModuleByName('UnityFramework'); if (!m) { clog('no UF; retry'); return false; }
    var base = m.base; clog('UF base=' + base);
    var il2; try { il2 = makeIl2(base, __MAP); } catch (e) { clog('makeIl2 err ' + e); return true; }
    try {
      var Comp = il2.cls('UnityEngine.Component'), T = il2.cls('UnityEngine.Transform'), Obj = il2.cls('UnityEngine.Object'), R = il2.cls('UnityEngine.RectTransform');
      var F = {
        getTransform: Comp.method('get_transform'),
        getName: Obj.method('get_name'),
        GCC: T.method('get_childCount'),
        GCH: T.method('GetChild', 1),
        GAP: R.method('get_anchoredPosition'),
        SD: R.method('get_sizeDelta')
      };
      function nm(t) { return il2.readStr(F.getName.call(t)) || '?'; }
      function dumpTree(t, depth, pre) {
        if (depth > 5 || !ok(t)) return;
        var n = nm(t), extra = '';
        try { var a = F.GAP.call(t), s = F.SD.call(t); extra = ' ap=[' + Math.round(a[0]) + ',' + Math.round(a[1]) + '] sz=[' + Math.round(s[0]) + ',' + Math.round(s[1]) + ']'; } catch (e) {}
        clog(pre + n + extra);
        for (var i = 0, c = F.GCC.call(t); i < c && i < 16; i++) { var ch = F.GCH.call(t, i); if (ok(ch)) dumpTree(ch, depth + 1, pre + ' '); }
      }
      var TA = il2.cls('Command.OutGame.Option.OptionMainContentTrackAd');
      var setup = TA.method('SetupInternal');
      var dumped = false;
      setup.hook({
        onEnter: function (a) {
          if (dumped) return; dumped = true;
          try {
            var page = a[0]; clog('=== OptionMainContentTrackAd page @' + page + ' ===');
            var pt = F.getTransform.call(page); clog('page transform=' + pt + ' (' + nm(pt) + ')');
            dumpTree(pt, 0, '');
            var sw = page.add(0x80).readPointer(); clog('_trackAdButton(SwitchButton) @page+0x80 = ' + sw + (ok(sw) ? ' name=' + nm(F.getTransform.call(sw)) : ''));
          } catch (e) { clog('dump err ' + (e && e.stack || e)); }
        }
      });
      clog('menu probe hooked — open Settings and go to the Mods tab to dump its page structure');
    } catch (e) { clog('resolve err ' + (e && e.stack || e)); }
    return true;
  }
  var t = 0; (function poll() { try { if (go()) return; } catch (e) { clog('go threw ' + e); } if (++t < 40) setTimeout(poll, 2000); else clog('gave up'); })();
})();
