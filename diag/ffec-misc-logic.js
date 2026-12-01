/* Small mods (iOS ports of the Android ones, ffec-mods.js): stamp sheet skip, notices only when new, fast downloads.
 * Main-thread work runs from the CanvasUpdateRegistry.PerformUpdate pump. Switches live via globalThis.ffecOnFlag. */
(function misc() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(misc, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base;
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-misc.log';
  var nlog = 0;
  function wlog(tag, s) { if (nlog++ > 300) return; try { send('[' + tag + '] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' [' + tag + '] ' + s + '\n'); f.close(); } catch (e) {} }
  function flag(k, d) { try { var j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); return j[k] !== undefined ? j[k] !== false : d; } catch (e) { return d; } }
  var ON = { stampsheetskip: flag('stampsheetskip', true), noticesnew: flag('noticesnew', true), fastdl: flag('fastdl', true) };
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (k in ON && ON[k] !== v) { ON[k] = v; wlog('misc', k + ' -> ' + v); } };

  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
  var P = 'pointer', V3 = ['float', 'float', 'float'];
  var F = {
    getTS: nf(0x706cf78, 'float', [P]), setTS: nf(0x706cfac, 'void', ['float', P]),
    mouseDown: nf(0x70c0204, 'bool', ['int', P]),
    alive: nf(0x70664ec, 'bool', [P, P]), go: nf(0x7060b10, P, [P, P]), tr: nf(0x7060ad0, P, [P, P]), parent: nf(0x706f3fc, P, [P, P]),
    goComp: nf(0x7062008, P, [P, P, P]), addComp: nf(0x7062684, P, [P, P, P]), getType: nf(0x75851bc, P, [P, P]),
    cgAlpha: nf(0x728956c, 'void', [P, 'float', P]),
    getScale: nf(0x7070244, V3, [P, P]), setScale: nf(0x70702f4, 'void', [P, V3, P]),
    getName: nf(0x70666b4, P, [P, P]), child: nf(0x7072008, P, [P, 'int', P]), nChild: nf(0x7071900, 'int', [P, P]),
    readAll: nf(0x4d48dc, 'bool', [P, P]), modalBg: nf(0x48640ec, P, [P, P]), cancel: nf(0x4864e70, 'void', [P, P]),
    toStr: null
  };
  function ok(p) { return !!p && !p.isNull(); }
  function alive(o) { return ok(o) && !!F.alive(o, NULL); }

  // main-thread queue + per-frame hooks
  var q = [], frameFns = [];
  function later(ms, fn) { q.push({ at: Date.now() + ms, fn: fn }); }
  HOOK.attach(base.add(0x7149f60), { onEnter: function () {
    for (var i = 0; i < frameFns.length; i++) try { frameFns[i](); } catch (e) {}
    if (!q.length) return;
    var now = Date.now(), due = q.filter(function (x) { return x.at <= now; }); if (!due.length) return;
    q = q.filter(function (x) { return x.at > now; });
    due.forEach(function (x) { try { x.fn(); } catch (e) { wlog('misc', '! later: ' + e); } });
  } });

  // ================= stamp sheet: a tap while the stamps play races to the final stamp =================
  // GachaStampSheetModalPresenter.PlayAnimations arms it; a screen tap (Input.GetMouseButtonDown(0), touches count) runs
  // the game at SHEET_X until the sheet takes taps again (SetTapDead(false)) or closes (OnDestroy).
  (function () {
    var SHEET_X = 100, fast = false, armed = false, was = 1, at = 0;
    function back(why) {
      if (armed) { armed = false; wlog('stamp-sheet', 'played out untapped (' + why + ')'); }
      if (!fast) return;
      fast = false; F.setTS(was, NULL);
      wlog('stamp-sheet', 'done (' + why + ') after ' + (Date.now() - at) + ' ms - speed back to ' + was + 'x');
    }
    HOOK.attach(base.add(0x2292b4), { onEnter: function () { if (!ON.stampsheetskip || fast) return; armed = true; at = Date.now(); } });
    frameFns.push(function () {
      if (!armed || !F.mouseDown(0, NULL)) return;
      armed = false;
      was = F.getTS(NULL); if (!(was > 0) || was > 4) was = 1;
      fast = true; at = Date.now(); F.setTS(SHEET_X, NULL);
      wlog('stamp-sheet', 'tapped - ' + SHEET_X + 'x to the final stamp');
    });
    HOOK.attach(base.add(0x228fd0), { onEnter: function (a) { if ((a[1].toUInt32() & 255) === 0) back('taps on'); } });
    HOOK.attach(base.add(0x22924c), { onEnter: function () { back('sheet closed'); } });
    wlog('stamp-sheet', 'ready (on=' + ON.stampsheetskip + ')');
  })();

  // ================= notices: the window Home opens by itself is shown only if a notice is unread =================
  // HomeTopScreenPresenter.ShowAnnouncementAsync -> AnnouncementModal.Setup: kept invisible (CanvasGroup alpha 0, or
  // scale 0 when it has none) while it loads; at its first SaveReadAnnouncement the game's IsReadAllAnnouncement decides:
  // all read -> closed unseen (ModalBase<int>.Cancel), else shown. The notices button is untouched. 6 s without an
  // answer -> shown.
  (function () {
    var autoAt = 0, cur = null, saved = {};
    // ModalBase<int>.Cancel / get_ModalBackground are generic-shared code: they need their real MethodInfo (NULL faulted
    // at 0x20). Found once by walking the modal's class and its parents (Il2CppClass.parent @0x58, methods @0x98) for
    // the MethodInfo whose methodPointer is the RVA.
    var MI = {};
    function miFor(obj, rva) {
      if (MI[rva]) return MI[rva];
      var want = base.add(rva);
      try {
        for (var k = obj.readPointer(), d = 0; d < 6 && ok(k); d++, k = k.add(0x58).readPointer()) {
          var arr = k.add(0x98).readPointer(); if (!ok(arr)) continue;
          for (var i = 0; i < 400; i++) {
            var mi; try { mi = arr.add(i * 8).readPointer(); } catch (e) { break; }
            if (!ok(mi)) break;
            try { if (mi.readPointer().equals(want)) { var nm = ''; try { nm = k.add(0x10).readPointer().readUtf8String(); } catch (e) {} wlog('notices', 'MethodInfo for 0x' + rva.toString(16) + ' found in ' + nm + ' (depth ' + d + ')'); return (MI[rva] = mi); } } catch (e) { break; }
          }
        }
      } catch (e) { wlog('notices', '! MethodInfo walk: ' + e); }
      wlog('notices', '! no MethodInfo for 0x' + rva.toString(16));
      return null;
    }
    // 11-26 (owner: the notices list came up shifted left, unreadable / untappable, when an unread notice made it show):
    // a window with no CanvasGroup was hidden by scale 0, and its scroll list laid itself out at scale 0. Such a window
    // now gets a CanvasGroup (type taken from the shared dimmer's) and is faded instead; scale 0 only if that fails.
    var cgType = null;
    function vis(comp, on) {
      if (!alive(comp)) return;
      var go = F.go(comp, NULL), cg = F.goComp(go, sstr('CanvasGroup'), NULL);
      if (!ok(cg) && !on && cgType) { try { cg = F.addComp(go, cgType, NULL); if (ok(cg)) wlog('notices', 'window had no CanvasGroup - one added to fade it'); } catch (e) { cg = null; wlog('notices', '! add CanvasGroup: ' + e); } }
      if (ok(cg)) { F.cgAlpha(cg, on ? 1 : 0, NULL); return; }
      if (!on) wlog('notices', '! hidden by scale 0 (no CanvasGroup)');
      var t = F.tr(comp, NULL), k = t.toString();
      if (!on) { if (!saved[k]) saved[k] = F.getScale(t, NULL); F.setScale(t, [0, 0, 0], NULL); }
      else if (saved[k]) { F.setScale(t, saved[k], NULL); delete saved[k]; }
    }
    function hide(m, on) { vis(m, on); try { var mi = miFor(m, 0x48640ec); if (mi) { var bg = F.modalBg(m, mi); if (alive(bg)) vis(bg, on); } } catch (e) { wlog('notices', '! background: ' + e); } }
    // 11-26: the dark flash was the modal manager's SHARED dimmer (pfb_out_game_modal_manager/pfb_out_game_modal_background,
    // Canvas order 21, CanvasGroup), not the window's own background (probe: ffec-reunionpc notices-probe). Its alpha is
    // held at 0 every frame while the window is hidden and for 1 s after it is closed unseen (the manager's fade-out).
    function oname(o) { var s = F.getName(o, NULL); return ok(s) ? s.add(0x14).readUtf16String(s.add(0x10).readS32()) : ''; }
    var dimCG = null, dimUntil = 0;
    function dimmer(m) {
      var t = F.tr(m, NULL);
      for (var i = 0; i < 8 && ok(t); i++) {
        t = F.parent(t, NULL); if (!ok(t)) break;
        if (oname(t) !== 'pfb_out_game_modal_manager') continue;
        for (var j = 0, n = F.nChild(t, NULL); j < n; j++) { var c = F.child(t, j, NULL); if (oname(c) === 'pfb_out_game_modal_background') { var cg = F.goComp(F.go(c, NULL), sstr('CanvasGroup'), NULL); return ok(cg) ? cg : null; } }
      }
      return null;
    }
    frameFns.push(function () { if (dimCG && (cur || Date.now() < dimUntil)) { if (alive(dimCG)) F.cgAlpha(dimCG, 0, NULL); else dimCG = null; } else if (dimCG && !cur) dimCG = null; });
    function show(why) { var m = cur; cur = null;
      if (dimCG) { try { if (alive(dimCG)) F.cgAlpha(dimCG, 1, NULL); } catch (e) {} dimCG = null; dimUntil = 0; } if (!m) return; try { if (alive(m)) hide(m, true); } catch (e) { wlog('notices', '! show: ' + e); } wlog('notices', 'window shown (' + why + ')'); }
    // 11-26 (owner: a notices window HE opened came up hidden-then-shown and shifted): the Notices button goes through
    // ShowAnnouncementAsync too. Only the first call after a login is Home's own opening: armed at the mods' load and by
    // each SystemOperator.LoginUserAsync (a return to the title logs in again), used up by that first call.
    var armed = true;
    HOOK.attach(base.add(0x577DF0), { onEnter: function () { armed = true; } });                     // SystemOperator.LoginUserAsync
    HOOK.attach(base.add(0x2028f3c), { onEnter: function () { if (!armed) return; armed = false; if (ON.noticesnew) autoAt = Date.now(); } });   // HomeTopScreenPresenter.ShowAnnouncementAsync
    HOOK.attach(base.add(0x4d2eec), {                                                                // AnnouncementModal.Setup(bool,bool,long)
      // 12-01 (owner: a new notice arrived; the window came back with an invisible list and no way to close it): with
      // the game's own Home option off (ffec-reunionpc notices-home), Home opens this window only for a new notice, so
      // hiding it is pointless - and the "no answer in 6 s" re-show left it broken. Hidden only when that option is on.
      onEnter: function (a) { this.m = null; if (!autoAt || Date.now() - autoAt > 5000) { autoAt = 0; return; } autoAt = 0;
        if (globalThis.__ffecNoticesGameOff) { wlog('notices', 'Home opened the notices window: a new notice (game option off) - left alone'); return; }
        this.m = a[0]; },
      onLeave: function () {
        if (!this.m) return;
        cur = this.m;
        try { dimCG = dimmer(cur); if (dimCG) { F.cgAlpha(dimCG, 0, NULL); if (!cgType) cgType = F.getType(dimCG, NULL); } wlog('notices', dimCG ? 'shared modal dimmer held clear' : '! shared modal dimmer not found'); } catch (e) { wlog('notices', '! dimmer: ' + e); }
        try { hide(cur, false); } catch (e) { wlog('notices', '! hide: ' + e); cur = null; return; }
        wlog('notices', 'Home opened the notices window by itself - hidden while it checks for unread notices');
        var mine = cur; later(6000, function () { if (cur && mine.equals(cur)) show('no answer in 6 s'); });
      }
    });
    HOOK.attach(base.add(0x4d3b3c), { onEnter: function (a) { if (cur && a[0].equals(cur)) try { hide(cur, false); } catch (e) {} } });   // ModalDidOpenAsync
    HOOK.attach(base.add(0x4d42ac), { onEnter: function (a) {                                         // SaveReadAnnouncement
      if (!cur || !a[0].equals(cur)) return;
      var m = cur, all;
      try { all = !!F.readAll(m, NULL); } catch (e) { wlog('notices', '! read check: ' + e); show('check failed'); return; }
      if (!all) { show("there's an unread notice"); return; }
      cur = null; dimUntil = Date.now() + 1000;
      wlog('notices', 'no new notices - window closed unseen');
      later(50, function () { try { var mi = miFor(m, 0x4864e70); if (!mi) throw new Error('no MethodInfo'); if (alive(m)) F.cancel(m, mi); } catch (e) { wlog('notices', '! close: ' + e); try { hide(m, true); } catch (e2) {} } });
    } });
    // 12-01 (owner: an empty notices window that would not close; the probe diag/ffec-noticesprobe.js found it): the
    // window builds its list with AnnouncementScrollList.Setup(10) (AnnouncementModal.Setup: mov w1, #0xa) - 10 rows -
    // and UpdateCells takes row i for every notice the server sends on the page. Our server sent 11 -> row 10 does not
    // exist -> ArgumentOutOfRangeException -> the list never shows and the close button is never wired. Not a switch:
    // 30 rows, so a longer page from the server can't lock the window again.
    HOOK.attach(base.add(0x4cdc98), { onEnter: function (a) {                                         // AnnouncementScrollList.Setup(int maxCellCount)
      var n = a[1].toInt32(); if (n > 0 && n < 30) { a[1] = ptr(30); wlog('notices', 'list rows ' + n + ' -> 30 (the server can send more than ' + n + ' notices a page)'); }
    } });
    wlog('notices', 'ready (on=' + ON.noticesnew + ')');
  })();

  // fast downloads moved to ffec-early-logic.js (11-26): it must hook at the load, the rest of the bundle starts later

  function sstr(j) {
    if (!F.toStr) { var il2 = makeIl2(base, __MAP); F.toStr = il2.cls('System.Char').method('ToString', 0).fn(); F.concat = new NativeFunction(il2.cls('System.String').method('Concat', 2).addr, P, [P, P, P]); }
    var o = null; for (var i = 0; i < j.length; i++) { var c = Memory.alloc(2); c.writeU16(j.charCodeAt(i)); var one = F.toStr(c, NULL); o = o ? F.concat(o, one, NULL) : one; } return o;
  }
})();
