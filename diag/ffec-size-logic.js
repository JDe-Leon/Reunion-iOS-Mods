/* size probe — assumes makeIl2 + __MAP defined above. For each party presenter, walk up the panel chain logging
 * name + sizeDelta + anchoredPosition; and dump the main frame's (CharacterInfoRoot) children so we can design the
 * main-panel resize (shrink to friend size + reposition portrait) the way Android's compactMain did. */
(function () {
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME ? HOME + '/Documents/ffec' : '/tmp', LOG = GD + '/ffec-size.log';
  function log(s) { try { var f = new File(LOG, 'a'); f.write(s + '\n'); f.close(); } catch (e) {} }
  function clog(s) { log(s); try { console.log('[size]' + s); } catch (e) {} }
  clog('\n=== ffec size probe @' + Date.now() + ' ===');
  function ok(p) { return !!p && !p.isNull(); }
  function go() {
    var m = Process.findModuleByName('UnityFramework'); if (!m) { clog('no UF; retry'); return false; }
    var base = m.base; clog('UF base=' + base);
    var il2; try { il2 = makeIl2(base, __MAP); } catch (e) { clog('makeIl2 err ' + e); return true; }
    try {
      var P = il2.cls('Command.Battle.CharacterStatusEffectIconPresenter');
      var F = {
        uia: P.method('UpdateIconsActive'),
        getTransform: il2.cls('UnityEngine.Component').method('get_transform'),
        getParent: il2.cls('UnityEngine.Transform').method('get_parent'),
        getName: il2.cls('UnityEngine.Object').method('get_name'),
        GCC: il2.cls('UnityEngine.Transform').method('get_childCount'),
        GCH: il2.cls('UnityEngine.Transform').method('GetChild', 1),
        GAP: il2.cls('UnityEngine.RectTransform').method('get_anchoredPosition'),
        SD: il2.cls('UnityEngine.RectTransform').method('get_sizeDelta'),
        GLP: il2.cls('UnityEngine.Transform').method('get_localPosition')
      };
      function nm(t) { return il2.readStr(F.getName.call(t)) || '?'; }
      function sz(t) { try { var s = F.SD.call(t), a = F.GAP.call(t); return 'size=[' + Math.round(s[0]) + ',' + Math.round(s[1]) + '] ap=[' + Math.round(a[0]) + ',' + Math.round(a[1]) + ']'; } catch (e) { return '(sz err)'; } }
      var seen = {}, nseen = 0;
      F.uia.hook({
        onEnter: function (a) { this.p = a[0]; },
        onLeave: function () {
          try {
            var t0 = F.getTransform.call(this.p), kind = null, charInfo = NULL, chain = [];
            for (var i = 0, t = t0; i < 10 && ok(t); i++) {
              var n = nm(t); chain.push(t);
              if (n.indexOf('CharacterInfoRoot') >= 0) charInfo = t;
              if (n.indexOf('boss_status') >= 0) kind = 'boss';
              else if (n.indexOf('player_status_mini') >= 0 || n.indexOf('friend_status_mini') >= 0) kind = 'mini';
              else if (n.indexOf('player_status') >= 0) kind = 'main';
              else if (n.indexOf('friend_status_1') >= 0) kind = 'friend1';
              else if (n.indexOf('friend_status_2') >= 0) kind = 'friend2';
              if (kind) break;
              t = F.getParent.call(t);
            }
            if (!kind || kind === 'mini' || kind === 'boss') return;
            if (seen[kind] || nseen >= 3) return; seen[kind] = 1; nseen++;
            clog('--- ' + kind + ' panel chain (name : size/ap) ---');
            for (var j = 0; j < chain.length; j++) clog('  ' + nm(chain[j]) + ' : ' + sz(chain[j]));
            // dump the panel frame's children (main = CharacterInfoRoot, friends = friend_status) to compare portraits/layout
            var frameT = (kind === 'main' && ok(charInfo)) ? charInfo : t;
            clog('  >> ' + nm(frameT) + ' children:');
            var nc = F.GCC.call(frameT);
            for (var k = 0; k < nc && k < 14; k++) { var c = F.GCH.call(frameT, k); if (ok(c)) clog('     [' + k + '] ' + nm(c) + ' : ' + sz(c)); }
          } catch (e) { clog('probe err ' + (e && e.stack || e)); }
        }
      });
      clog('size probe hooked — enter a fight; dumps main/friend1/friend2 frame sizes + main children');
    } catch (e) { clog('resolve err ' + (e && e.stack || e)); }
    return true;
  }
  var t = 0; (function poll() { try { if (go()) return; } catch (e) { clog('go threw ' + e); } if (++t < 40) setTimeout(poll, 2000); else clog('gave up'); })();
})();
