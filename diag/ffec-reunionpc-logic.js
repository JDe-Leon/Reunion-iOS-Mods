/* iOS ports of Reunion's PC mods (Jabro's reunion-mods/, game 4.0.0 on PC), through ffec-bridge.js (globalThis.Il2Cpp).
 * Each section keeps the PC mod's logic and switch name; only what iOS needs changed: names instead of PC addresses
 * (resolved through the bridge, so a game update doesn't break them), Documents/ffec paths, send() logging, HOOK instead
 * of Interceptor, and no PC-only checks (hosts file, x64 byte checks). Switches: ffec-features.json or the live switch
 * (globalThis.ffecOnFlag), same keys as PC.
 * Not ported: skip-logos - on iOS the mods load ~12 s after launch (after the monitor freeze), usually after the logos.
 *   plain-asset-list - tried 11-25: with the asset list saved plain, an update's new asset never finished loading
 *   (black screen after the title, one crash at start); iOS has no launcher tidying that file as PC's does.
 *   homeloop   - no-wallpaper-flash   one home wallpaper: no fade through black every ~9 s
 *   fastsave   - no-save-freeze       the ~3 s freeze after some server replies (NEW-mark save written once, not per battle)
 *   drawlist   - victory-draws        a tap in the Victory Draw list opens the draw that was tapped (after scrolling)
 */
(function reunionPc() {
  if (!globalThis.Il2Cpp || !globalThis.Il2Cpp.__ffec) { setTimeout(reunionPc, 1000); return; }
  var I = globalThis.Il2Cpp;
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var FF = getenv('HOME') + '/Documents/ffec/ffec-features.json';
  function logger(tag) { var n = 0; return function (s) { if (n++ > 200) return; try { send('[' + tag + '] ' + s); } catch (e) {} }; }
  var ON = {}, readAt = 0, DEF = { homeloop: true, fastsave: true, drawlist: true };
  function on(k) {
    var t = Date.now();
    if (t - readAt > 1000) {
      readAt = t;
      var j = {}; try { j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); } catch (e) {}
      for (var key in DEF) ON[key] = (j[key] === undefined) ? DEF[key] : j[key] !== false;
    }
    return ON[k];
  }
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (k in DEF) { on(k); ON[k] = v !== false; readAt = Date.now(); } };

  I.perform(function () {
    var ACS = I.domain.assembly('Assembly-CSharp').image, CORE = I.domain.assembly('UnityEngine.CoreModule').image;

    // ============ no-wallpaper-flash (ffec-no-wallpaper-flash.js, 10-05 / #1264 11-11): with ONE home wallpaper,
    // StartLoopPlay still switches to "the next" movie (the same one) every ~9 s through HomeBackgroundSwitcher.SwitchMovie,
    // which fades through black. Skip a switch to the movie already showing - only when the controller holds exactly one
    // wallpaper (HomeBackgroundController.Setup: _movieModels.Count == 1); with several, every switch goes through.
    (function () {
      var log = logger('no-wallpaper-flash');
      try {
        var single = null, slogs = 0;
        try {
          var C = ACS.class('Command.OutGame.HomeBackground.HomeBackgroundController');
          var setup = C.methods.find(function (m) { return m.name === 'Setup' && m.parameterCount === 4; }) || C.method('Setup');
          HOOK.attach(setup.virtualAddress, {
            onEnter: function (a) { this.self = a[0]; },
            onLeave: function () {
              try {
                var l = new I.Object(this.self).field('_movieModels').value;
                single = l.isNull() ? null : l.method('get_Count').invoke() === 1;
              } catch (e) { single = null; if (slogs++ < 3) log('wallpaper count not read: ' + e); return; }
              if (slogs++ < 6) log('home wallpapers: ' + (single === null ? 'none' : single ? 'one' : 'several'));
            }
          });
        } catch (e) { log('no wallpaper count (same-movie switches all go through): ' + e); }
        var K = ACS.class('Command.OutGame.Home.HomeBackgroundSwitcher'), last = null, logs = 0;
        K.method('SwitchMovie', 3).implementation = function (path, sprite, cb) {
          var p = path && !path.isNull() ? path.content : null;
          if (on('homeloop') && single === true && p && p === last) { if (logs++ < 3) log('same movie again (' + p + ') - kept playing, no switch'); return; }
          last = p;
          return this.method('SwitchMovie', 3).invoke(path, sprite, cb);
        };
        log('ready (on=' + on('homeloop') + ')');
      } catch (e) { log('NOT installed: ' + e); }
    })();

    // ============ no-save-freeze (ffec-no-save-freeze.js, 10-03): MultiAreaBattleNewArrivalSaveUpdater.
    // UpdateIsNewParameter walks every co-op battle and, for each cleared one, calls NewArrivalSaveParameter.RemoveIsNew(
    // category, id, withSave: TRUE), which re-encrypts and writes the whole NEW-badge save file every time. PC patched that
    // call site's x64 byte; here the same is done by hook: inside the loop RemoveIsNew gets withSave = false, and after the
    // loop the file is written once, only if something changed (SaveIfDirty; RemoveIsNew sets _isDirty when it removes).
    (function () {
      var log = logger('no-save-freeze');
      try {
        var U = ACS.class('Command.Save.MultiAreaBattleNewArrivalSaveUpdater'), NP = ACS.class('Command.Save.NewArrivalSaveParameter');
        var loop = U.method('UpdateIsNewParameter', 1), getOrCreate = NP.method('GetOrCreate', 0);
        var remove = NP.methods.find(function (m) { return m.name === 'RemoveIsNew' && m.parameterCount === 3; });
        var inLoop = {}, saves = 0, runs = 0, held = 0;
        HOOK.attach(remove.virtualAddress, { onEnter: function (a) {     // x0 this, w1 category, x2 id, w3 withSave
          if (inLoop[this.threadId] && (a[3].toUInt32() & 0xff)) { a[3] = ptr(0); held++; }
        } });
        HOOK.attach(loop.virtualAddress, {
          onEnter: function () { this.go = on('fastsave'); if (this.go) { inLoop[this.threadId] = true; held = 0; } },
          onLeave: function () {
            if (!this.go) return;
            delete inLoop[this.threadId];
            try {
              var p = getOrCreate.invoke(); if (p.isNull()) return;
              var dirty = p.field('_isDirty').value;
              if (dirty) { p.method('SaveIfDirty', 0).invoke(); saves++; }
              if (runs++ < 5) log('loop done: ' + held + ' per-battle save(s) held back, ' + (dirty ? 'changed - saved once' : 'nothing changed - no save') + ' (' + saves + ' saves so far)');
            } catch (e) { log('save after loop failed: ' + e); }
          }
        });
        log('ready (on=' + on('fastsave') + ')');
      } catch (e) { log('NOT installed: ' + e); }
    })();

    // ============ victory-draws (ffec-victory-draws.js, 10-19): the Victory Draw list (BoxGachaModalPresenter, one
    // InfiniteScroller) builds only the buttons on screen and reuses them while scrolling, but a tap is turned into a
    // draw number by the button's place in its ToggleButtonGroup - so after a scroll a tap opened the wrong draw. When the
    // list asks how many draws there are (its IInfiniteScroller.GetNumberOfCells, before it builds buttons), its scroller
    // gets a 1,000,000 px look-ahead both ways and looping off: one button per draw, in draw order, never reused.
    // (PC also required its own server via the hosts file; the change is harmless with any number of draws.)
    (function () {
      var log = logger('victory-draws');
      try {
        var BG = ACS.class('Command.OutGame.Event.BoxGachaModalPresenter');
        var fn = BG.methods.find(function (m) { return /GetNumberOfCells$/.test(m.name); });
        if (!fn) throw new Error('GetNumberOfCells not found');
        var said = 0;
        HOOK.attach(fn.virtualAddress, { onEnter: function (a) {
          if (!on('drawlist') || a[1].isNull()) return;
          try {
            var sc = new I.Object(a[1]), lb = sc.field('_lookAheadBefore'), la = sc.field('_lookAheadAfter'), lp = sc.tryField('_loop');
            if (said++ < 3) log('list opened: look-ahead was ' + lb.value + ' / ' + la.value + (lp ? ', loop ' + lp.value : ''));
            lb.value = 1000000; la.value = 1000000; if (lp) lp.value = false;
          } catch (e) { log('write failed: ' + e); }
        } });
        log('ready (on=' + on('drawlist') + ')');
      } catch (e) { log('NOT installed: ' + e); }
    })();
  });
})();
