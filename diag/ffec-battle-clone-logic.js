/* Battle-layout clone — STAGE A: prove the swap + scroll. Assumes makeIl2 + __MAP above.
 * When the Battle tab opens, capture a detached clone of the whole Battle page (it carries the working
 * ContentSizeFitter + VerticalLayoutGroup that make it scroll). When the Mods (TrackAd) tab opens, hide the
 * TrackAd page and Instantiate the Battle clone into its slot. Keeps Battle's own rows this stage — we just
 * confirm it SCROLLS and renders in the Mods tab. Stage B will clear its rows and build ours. */
(function () {
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME ? HOME + '/Documents/ffec' : '/tmp', LOG = GD + '/ffec-clone.log';
  function log(s) { try { var f = new File(LOG, 'a'); f.write(s + '\n'); f.close(); } catch (e) {} }
  function clog(s) { log(s); try { console.log('[clone]' + s); } catch (e) {} }
  clog('\n=== ffec Battle-clone (stage A) @' + Date.now() + ' ===');
  function ok(p) { return !!p && !p.isNull(); }
  function go() {
    var m = Process.findModuleByName('UnityFramework'); if (!m) { clog('no UF; retry'); return false; }
    var base = m.base; clog('UF base=' + base);
    var il2; try { il2 = makeIl2(base, __MAP); } catch (e) { clog('makeIl2 err ' + e); return true; }
    try {
      var Comp = il2.cls('UnityEngine.Component'), T = il2.cls('UnityEngine.Transform'), Obj = il2.cls('UnityEngine.Object'), R = il2.cls('UnityEngine.RectTransform');
      var GetCompStr = new NativeFunction(base.add(0x7060d94), 'pointer', ['pointer', 'pointer', 'pointer']);
      var S = il2.cls('System.String'), C = il2.cls('System.Char');
      var toStrFn = C.method('ToString', 0).fn();
      var concatN = new NativeFunction(S.method('Concat', 2).addr, 'pointer', ['pointer', 'pointer', 'pointer']);
      function sstr(j) { var o = null; for (var i = 0; i < j.length; i++) { var cell = Memory.alloc(2); cell.writeU16(j.charCodeAt(i)); var one = toStrFn(cell, NULL); o = o ? concatN(o, one, NULL) : one; } return o; }
      var F = { getTransform: Comp.method('get_transform'), getGO: Comp.method('get_gameObject'), getName: Obj.method('get_name'),
                getParent: T.method('get_parent'), GAP: R.method('get_anchoredPosition'), SAP: R.method('set_anchoredPosition', 1), GSD: R.method('get_sizeDelta') };
      var instN1 = new NativeFunction(base.add(0x7066d64), 'pointer', ['pointer', 'pointer']);            // Instantiate(Object)
      var instN2 = new NativeFunction(base.add(0x7066ea4), 'pointer', ['pointer', 'pointer', 'pointer']); // Instantiate(Object,Transform)
      var setActive = new NativeFunction(base.add(0x7062834), 'void', ['pointer', 'bool', 'pointer']);    // GameObject.SetActive(bool)
      function nm(t) { try { return il2.readStr(F.getName.call(t)) || '?'; } catch (e) { return '?'; } }
      function comp(t, n) { try { return GetCompStr(t, sstr(n), NULL); } catch (e) { return NULL; } }
      function sz(t) { try { var s = F.GSD.call(t); return '[' + Math.round(s[0]) + ',' + Math.round(s[1]) + ']'; } catch (e) { return '?'; } }

      var battleTpl = null, swappedPage = null;

      il2.cls('Command.OutGame.Option.OptionMainContentBattle').method('SetupInternal').hook({
        onEnter: function (a) {
          if (battleTpl) return;
          try {
            var pt = F.getTransform.call(a[0]);
            battleTpl = instN1(pt, NULL);                 // detached clone (persists as template)
            clog('captured Battle template=' + battleTpl + ' (' + nm(battleTpl) + ') sz=' + sz(battleTpl));
          } catch (e) { clog('capture err ' + (e && e.stack || e)); }
        }
      });

      il2.cls('Command.OutGame.Option.OptionMainContentTrackAd').method('SetupInternal').hook({
        onEnter: function (a) {
          this.done = true;
          try {
            var page = a[0], pt = F.getTransform.call(page);
            this.pt = pt;
            if (swappedPage && page.equals(swappedPage)) return;
            swappedPage = page;
            if (!ok(battleTpl)) { clog('no Battle template yet — open the Battle tab first, then Mods'); return; }
            this.done = false;                                // let onLeave hide the TrackAd page
            var slot = F.getParent.call(pt);
            clog('Mods page=' + pt + ' slot=' + (ok(slot) ? nm(slot) + ' sz=' + sz(slot) : '-'));
            var clone = instN2(battleTpl, slot, NULL);
            if (ok(clone)) { try { F.SAP.call(clone, [0, 0]); } catch (e) {} clog(' inserted Battle clone=' + clone + ' sz=' + sz(clone)); }
            else clog(' clone FAILED');
            // point the ScrollRect at our tall Battle clone so it actually scrolls
            var anc = slot, dp = 0, sr = null;
            while (ok(anc) && dp < 8) { var c = comp(anc, 'ScrollRect'); if (ok(c)) { sr = c; break; } anc = F.getParent.call(anc); dp++; }
            if (ok(sr) && ok(clone)) { try { new NativeFunction(base.add(0x729d6fc), 'void', ['pointer', 'pointer', 'pointer'])(sr, clone, NULL); clog(' set ScrollRect.content = Battle clone sz=' + sz(clone)); } catch (e) { clog(' set_content err ' + e); } }
            else if (!ok(sr)) clog(' no ScrollRect found up-chain');
          } catch (e) { clog('swap-enter err ' + (e && e.stack || e)); }
        },
        onLeave: function () {
          if (this.done || !ok(this.pt)) return;             // hide AFTER the ad content is built
          try { setActive(F.getGO.call(this.pt), 0, NULL); clog(' hid TrackAd page (onLeave)'); } catch (e) { clog(' hide err ' + e); }
        }
      });
      clog('clone hooks installed — open the Battle tab (capture), then the Mods/Privacy tab (swap)');
    } catch (e) { clog('resolve err ' + (e && e.stack || e)); }
    return true;
  }
  var t = 0; (function poll() { try { if (go()) return; } catch (e) { clog('go threw ' + e); } if (++t < 40) setTimeout(poll, 2000); else clog('gave up'); })();
})();
