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
 *   steadytabs - steady-tabs          event stage cards stay on the tab you picked (off by default)
 *   guildtabs  - fast-guild-records   Guild Records' Guild / Individual switch without the ~340 ms freeze
 */
(function reunionPc() {
  if (!globalThis.Il2Cpp || !globalThis.Il2Cpp.__ffec) { setTimeout(reunionPc, 1000); return; }
  var I = globalThis.Il2Cpp;
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var FF = getenv('HOME') + '/Documents/ffec/ffec-features.json';
  function logger(tag) { var n = 0; return function (s) { if (n++ > 200) return; try { send('[' + tag + '] ' + s); } catch (e) {} }; }
  var ON = {}, readAt = 0, DEF = { homeloop: true, fastsave: true, drawlist: true, steadytabs: false, guildtabs: true };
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
    // ============ steady-tabs (ffec-steady-tabs.js, 10-27, after Ed's): stage cards on the event screens flip between
    // "Rewards" and "Battle Effects" every 5 s until a tab is tapped. The flip is a timer: StartModelUpdateTimerAsync waits
    // _cellDisplayAutoChangeSec (5.0) then flips, which re-arms it; a tap cancels it. On entry that wait becomes 1e7 s, so
    // the first wait never ends; leaving the screen cancels it as before. Off by default (as on PC).
    // iOS: the presenter classes are named (dump.cs: the four EventAreaScreenPresenterBase<> subclasses + the story one)
    // instead of scanning every class; the shared generic timer code is found through a subclass's parent. ARM64 returns
    // the UniTask in x0/x1, so `this` is a[0] (PC checked the first two arguments; kept, it costs nothing).
    (function () {
      var log = logger('steady-tabs');
      try {
        var off = {}, addrs = {}, WAIT = 1e7, stopped = 0;
        function note(c) { var f = c.tryField('_cellDisplayAutoChangeSec'); if (f) off[c.handle.toString()] = f.offset; }
        ['EventAreaScreenBossPresenter', 'EventAreaScreenIdlingPresenter', 'EventAreaScreenStoryPresenter', 'EventAreaTrialScreenPresenter'].forEach(function (n) {
          try {
            var c = ACS.tryClass('Command.OutGame.Event.' + n) || ACS.tryClass(n); if (!c) { log('no class ' + n); return; }
            var p = c.parent; note(c); note(p);
            var m = p.tryMethod('StartModelUpdateTimerAsync', 1);
            if (m && !m.virtualAddress.isNull()) addrs[m.virtualAddress.toString()] = p.name;
          } catch (e) { log(n + ': ' + e); }
        });
        var story = ACS.class('Command.OutGame.Event.EventAreaStoryToCategoryScreenPresenter'); note(story);
        var sm = story.method('StartModelUpdateTimerAsync', 1);
        if (!sm.virtualAddress.isNull()) addrs[sm.virtualAddress.toString()] = story.name;
        Object.keys(addrs).forEach(function (a) {
          HOOK.attach(ptr(a), { onEnter: function (args) {
            if (!on('steadytabs')) return;
            for (var i = 0; i < 2; i++) {
              try {
                var o = args[i]; if (o.isNull()) continue;
                var k = off[o.readPointer().toString()]; if (k === undefined) continue;
                o.add(k).writeFloat(WAIT);
                if (stopped++ < 5) log('card flipping stopped (' + addrs[a] + ')');
                return;
              } catch (e) {}
            }
          } });
        });
        log('ready (on=' + on('steadytabs') + '): ' + Object.keys(addrs).length + ' timer method(s), ' + Object.keys(off).length + ' presenter class(es)');
      } catch (e) { log('NOT installed: ' + e); }
    })();

    // ============ fast-guild-records (ffec-fast-guild-records.js, 10-03): Guild Records' Guild / Individual switch
    // (GuildAchieveSingleContent.<SetEvent>b__5_0) froze ~340 ms: Unity calls LayoutRebuilder.MarkLayoutForRebuild for
    // every image and text in the page, each walking up the hierarchy. While the switch runs, MarkLayoutForRebuild does
    // nothing; right after, each page and every layout controller in them is marked once, so the layout still updates.
    // iOS: PC wrote a `ret` byte into MarkLayoutForRebuild; here a do-nothing replacement is put in for the length of the
    // switch only (and a safety timer takes it out if the switch never returns).
    (function () {
      var log = logger('fast-guild-records');
      try {
        var GA = ACS.class('Command.OutGame.Guild.GuildAchieveSingleContent'), sw = GA.method('<SetEvent>b__5_0', 1);
        var LR = I.domain.assembly('UnityEngine.UI').image.class('UnityEngine.UI.LayoutRebuilder');
        var MK = LR.method('MarkLayoutForRebuild', 1).virtualAddress, mark = new NativeFunction(MK, 'void', ['pointer', 'pointer']);
        var ctlType = I.domain.assembly('UnityEngine.UI').image.class('UnityEngine.UI.ILayoutController').type.object;
        var noop = new NativeCallback(function () {}, 'void', ['pointer', 'pointer']);
        var gated = false, gatedAt = 0, fails = 0, logs = 0;
        function gate(g) { if (g === gated) return; if (g) Interceptor.replace(MK, noop); else Interceptor.revert(MK); Interceptor.flush(); gated = g; gatedAt = Date.now(); }
        setInterval(function () { if (gated && Date.now() - gatedAt > 250) { try { gate(false); log('safety: layout calls restored after a switch that never returned'); } catch (e) {} } }, 100);
        HOOK.attach(sw.virtualAddress, {
          onEnter: function (a) {
            this.self = a[0]; this.go = false;
            if (!on('guildtabs') || a[0].isNull()) return;
            try { gate(true); this.go = true; this.t0 = Date.now(); } catch (e) { if (fails++ < 5) log('gate failed: ' + e); }
          },
          onLeave: function () {
            if (!this.go) return;
            try { gate(false); } catch (e) { log('restore failed: ' + e); }
            var n = 0;
            try {
              var sc = new I.Object(this.self);
              ['_guildAchieveGuildPage', '_guildAchieveIndividualPage'].forEach(function (f) {
                var pg = sc.field(f).value; if (pg.isNull()) return;
                mark(pg.method('get_transform').invoke().handle, NULL); n++;
                var arr = pg.method('GetComponentsInChildren', 2).overload('System.Type', 'System.Boolean').invoke(ctlType, false);
                for (var i = 0; i < arr.length; i++) { mark(arr.get(i).method('get_transform').invoke().handle, NULL); n++; }
              });
            } catch (e) { if (fails++ < 5) log('re-mark failed: ' + e); }
            if (logs++ < 5) log('switch ' + (Date.now() - this.t0) + ' ms, ' + n + ' layout parts re-marked');
          }
        });
        log('ready (on=' + on('guildtabs') + ')');
      } catch (e) { log('NOT installed: ' + e); }
    })();
  });
})();
