/* Battle settings page structure probe — assumes makeIl2 + __MAP above.
 * Hooks OptionMainContentBattle.SetupInternal, dumps its subtree (names+ap+sz) and walks UP to the ScrollRect,
 * logging each ancestor's ScrollRect/ContentSizeFitter/VerticalLayoutGroup/LayoutElement + size. Tells us which
 * container the rows live in and how the WORKING scroll is wired, so we can replicate it for the Mods page. READ-ONLY. */
(function () {
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME ? HOME + '/Documents/ffec' : '/tmp', LOG = GD + '/ffec-battle.log';
  function log(s) { try { var f = new File(LOG, 'a'); f.write(s + '\n'); f.close(); } catch (e) {} }
  function clog(s) { log(s); try { console.log('[batt]' + s); } catch (e) {} }
  clog('\n=== ffec Battle page probe @' + Date.now() + ' ===');
  function ok(p) { return !!p && !p.isNull(); }
  function go() {
    var m = Process.findModuleByName('UnityFramework'); if (!m) { clog('no UF; retry'); return false; }
    var base = m.base; clog('UF base=' + base);
    var il2; try { il2 = makeIl2(base, __MAP); } catch (e) { clog('makeIl2 err ' + e); return true; }
    try {
      var Comp = il2.cls('UnityEngine.Component'), T = il2.cls('UnityEngine.Transform'), Obj = il2.cls('UnityEngine.Object'),
          R = il2.cls('UnityEngine.RectTransform'), S = il2.cls('System.String'), C = il2.cls('System.Char');
      var toStrFn = C.method('ToString', 0).fn();
      var concatN = new NativeFunction(S.method('Concat', 2).addr, 'pointer', ['pointer', 'pointer', 'pointer']);
      function sstr(js) { var out = null; for (var i = 0; i < js.length; i++) { var cell = Memory.alloc(2); cell.writeU16(js.charCodeAt(i)); var one = toStrFn(cell, NULL); out = out ? concatN(out, one, NULL) : one; } return out; }
      var GetCompStr = new NativeFunction(base.add(0x7060d94), 'pointer', ['pointer', 'pointer', 'pointer']);
      var F = { getTransform: Comp.method('get_transform'), getName: Obj.method('get_name'), getParent: T.method('get_parent'),
                GCC: T.method('get_childCount'), GCH: T.method('GetChild', 1), GAP: R.method('get_anchoredPosition'), GSD: R.method('get_sizeDelta') };
      function nm(t) { try { return il2.readStr(F.getName.call(t)) || '?'; } catch (e) { return '?'; } }
      function comp(t, n) { try { return ok(GetCompStr(t, sstr(n), NULL)); } catch (e) { return false; } }
      function cs(t) { var s = ''; ['ScrollRect', 'ContentSizeFitter', 'VerticalLayoutGroup', 'HorizontalLayoutGroup', 'LayoutElement', 'RectMask2D', 'Mask'].forEach(function (k) { if (comp(t, k)) s += ' ' + k; }); return s; }
      function sz(t) { try { var a = F.GAP.call(t), s = F.GSD.call(t); return ' ap=[' + Math.round(a[0]) + ',' + Math.round(a[1]) + '] sz=[' + Math.round(s[0]) + ',' + Math.round(s[1]) + ']'; } catch (e) { return ''; } }
      function dump(t, d, pre) { if (d > 6 || !ok(t)) return; clog(pre + nm(t) + sz(t) + cs(t)); for (var i = 0, c = F.GCC.call(t); i < c && i < 20; i++) { var ch = F.GCH.call(t, i); if (ok(ch)) dump(ch, d + 1, pre + ' '); } }
      var B = il2.cls('Command.OutGame.Option.OptionMainContentBattle');
      var dumped = false;
      B.method('SetupInternal').hook({
        onEnter: function (a) {
          if (dumped) return; dumped = true;
          try {
            var page = a[0]; var pt = F.getTransform.call(page);
            clog('=== Battle page @' + page + ' transform ' + nm(pt) + ' ===');
            clog('--- ANCESTORS (up to ScrollRect) ---');
            var anc = pt, dp = 0; while (ok(anc) && dp < 10) { clog(' up[' + dp + '] ' + nm(anc) + sz(anc) + cs(anc)); anc = F.getParent.call(anc); dp++; }
            clog('--- PAGE SUBTREE ---');
            dump(pt, 0, '');
          } catch (e) { clog('dump err ' + (e && e.stack || e)); }
        }
      });
      clog('battle probe hooked — open Settings and go to the Battle tab');
    } catch (e) { clog('resolve err ' + (e && e.stack || e)); }
    return true;
  }
  var t = 0; (function poll() { try { if (go()) return; } catch (e) { clog('go threw ' + e); } if (++t < 40) setTimeout(poll, 2000); else clog('gave up'); })();
})();
