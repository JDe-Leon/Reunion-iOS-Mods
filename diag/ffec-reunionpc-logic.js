/* iOS ports of Reunion's PC mods (Jabro's reunion-mods/, game 4.0.0 on PC), through ffec-bridge.js (globalThis.Il2Cpp).
 * Each section keeps the PC mod's logic and switch name; only what iOS needs changed: names instead of PC addresses
 * (resolved through the bridge, so a game update doesn't break them), Documents/ffec paths, send() logging, HOOK instead
 * of Interceptor, and no PC-only checks (hosts file, x64 byte checks). Switches: ffec-features.json or the live switch
 * (globalThis.ffecOnFlag), same keys as PC.
 * Not ported: short-stage-cards (owner-only on PC: the launcher strips cardheight).
 * Also not ported: skip-logos - on iOS the mods load ~12 s after launch (after the monitor freeze), usually after the logos.
 *   plain-asset-list - tried 11-25: with the asset list saved plain, an update's new asset never finished loading
 *   (black screen after the title, one crash at start); iOS has no launcher tidying that file as PC's does.
 *   homeloop   - no-wallpaper-flash   one home wallpaper: no fade through black every ~9 s
 *   fastsave   - no-save-freeze       the ~3 s freeze after some server replies (NEW-mark save written once, not per battle)
 *   drawlist   - victory-draws        a tap in the Victory Draw list opens the draw that was tapped (after scrolling)
 *   steadytabs - steady-tabs          event stage cards stay on the tab you picked (off by default)
 *   guildtabs  - fast-guild-records   Guild Records' Guild / Individual switch without the ~340 ms freeze
 *   bonustabs  - event-bonus-tabs     Party screen: no tab per open event; a card fight shows its own event's tab
 *   exchangemax - exchange-9999       the exchange quantity picker goes to 9,999 instead of 999
 *   eventseen  - skip-card-intros     Reunion's cards (9890..9999) open without their first-time intro (off: owner-only on PC)
 *   makoheader - mako-gem-header      Mako Gem Exchange's header shows the open tab's own gems
 *   synthpages - synthesis-pages      Synthesis cards keep their orb; page 2 no longer shows "--" cards
 *   tutorialskip - close-tutorials    picture tutorials close by themselves (off by default, as on PC)
 *   exshadow   - text-shadows         soft shadow under text on Exchange tiles, the shop window and the Menu
 *   menuclean  - text-shadows         Menu: the Season Pass button hidden
 *   lbkeep     - keep-ally-limit      an ally skill's Limit gauge gain isn't lost when the receiver is mid-action
 */
(function reunionPc() {
  if (!globalThis.Il2Cpp || !globalThis.Il2Cpp.__ffec) { setTimeout(reunionPc, 1000); return; }
  var I = globalThis.Il2Cpp;
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var FF = getenv('HOME') + '/Documents/ffec/ffec-features.json';
  var LG = getenv('HOME') + '/Documents/ffec/ffec-reunionpc.log';
  function flog(s) { try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }
  function logger(tag) { var n = 0; return function (s) { if (n++ > 200) return; try { send('[' + tag + '] ' + s); } catch (e) {} flog('[' + tag + '] ' + s); }; }
  var T = function (s) { flog('  . ' + s); };   // 11-25 step trace (written at once, so a hang shows where it stopped)
  var ON = {}, readAt = 0, DEF = { noads: true, homeloop: true, fastsave: true, drawlist: true, steadytabs: false, guildtabs: true, bonustabs: true, lbkeep: true, exchangemax: true, eventseen: false, makoheader: true, synthpages: true, tutorialskip: false, exshadow: true, menuclean: true, noticesnew: true, enemy: true, unlockskip: false, drawmovieskip: false, battleautoskip: false, intro: false, stampskip: false, introautotap: false, menuspeed: false, drawskipall: false, drawautotap: false, stampautotap: false };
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

  flog('=== loaded ' + new Date().toISOString());
  I.perform(function () {
    T('perform: bridge built, on main');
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
    // ============ event-bonus-tabs (ffec-event-bonus-tabs.js, 10-23 / 10-28): 1) the Home Party button's list of every
    // open event with bonus gear (EventWork.GetActiveEventsWithBonus) is emptied, so the Party screen stops showing ~37
    // tabs; only its two Home lambdas' calls (by return address), so the Weapon list keeps its bonus markers. 2) A fight on
    // one of Reunion's category cards (9902 Seasonal Quests, 9909 Crossovers...) reports the CARD as its event, which has
    // no bonus gear: in PartySelectScreenPresenterBase`1.ExistsBattleEventBonus the fight's area is looked up in AREA_EVENT
    // and _battleEventBaseId becomes the real event (the game then adds that one tab itself), back to the card right after
    // SetEventBaseIds. PC: always on; here switch "bonustabs" (on). iOS: lambda ranges = bridge address + size (0x208, dump).
    (function () {
      var log = logger('event-bonus-tabs');
      try {
        T('bonustabs: EventWork');
        var mth = I.domain.assembly('Command.Domain').image.class('Command.Work.EventWork').method('GetActiveEventsWithBonus', 1);
        var ranges = [];
        try {
          T('bonustabs: HomeContentParty.<>c'); var hc = ACS.class('Command.OutGame.Home.HomeContentParty').nested('<>c'); T('bonustabs: lambdas');
          ['<SetEvent>b__11_0', '<SetEvent>b__11_1'].forEach(function (n) { var va = hc.method(n, 1).virtualAddress; if (!va.isNull()) ranges.push([va, va.add(0x208)]); });
        } catch (e) { log('Home Party lambdas not found (' + e + ')'); }
        var homeOnly = ranges.length === 2, calls = 0;
        log(homeOnly ? 'bonus list emptied for the Home Party button only (Weapon list keeps its markers)' : 'Home Party lambdas not found: every caller emptied');
        T('bonustabs: attach GetActiveEventsWithBonus ' + mth.virtualAddress);
        HOOK.attach(mth.virtualAddress, { onLeave: function (ret) {
          if (!on('bonustabs')) return;
          if (homeOnly) {
            var ra = this.returnAddress.strip(), hit = false;
            for (var i = 0; i < ranges.length; i++) if (ra.compare(ranges[i][0]) >= 0 && ra.compare(ranges[i][1]) < 0) hit = true;
            if (!hit) return;
          }
          var n = -1; try { if (!ret.isNull()) n = ret.add(0x18).readS32(); } catch (e) {}
          ret.replace(ptr(0));
          if (calls++ < 10) log('event bonus list emptied (game had ' + (n < 0 ? 'none' : n) + ')');
        } });
        var AREA_EVENT = {"9902001":11004,"9902002":3053,"9902003":3052,"9902004":3050,"9902005":3048,"9902006":3042,"9902007":3041,"9902008":3040,"9902009":3039,"9902010":3038,"9902011":3035,"9902012":3029,"9902013":3028,"9902014":3027,"9902016":3025,"9902017":3020,"9902018":3018,"9902019":3016,"9902020":3015,"9902021":3012,"9902022":3011,"9902023":3004,"9904010":3009,"9904012":3006,"9904013":3004,"9904014":3003,"9909001":11003,"9909002":11002,"9909003":11001,"9909004":3047,"9909005":3037,"9909006":3036,"9909007":3031,"9909008":3030,"9909009":3017,"9909010":3013,"9909011":3003,"9910007":3026,"9910014":3008};
        var seen = 0, pending = null;
        function restore(p, id, why) { try { new I.Object(p).field('_battleEventBaseId').value = int64(id); if (seen < 40) log('event id back to card ' + id + ' (' + why + ')'); } catch (e) { log('restore failed: ' + e); } }
        function fld(o, names) { for (var i = 0; i < names.length; i++) { var f = o.class.tryField(names[i]); if (f) return o.field(names[i]).value; } return null; }
        function call(o, names) { for (var i = 0; i < names.length; i++) { var m = o.class.tryMethod(names[i]); if (m) return m.bind(o).invoke(); } throw new Error('no ' + names[0] + ' on ' + o.class.name); }
        T('bonustabs: ExistsBattleEventBonus');
        var ebb = ACS.class('Command.OutGame.Party.PartySelectScreenPresenter').parent.method('ExistsBattleEventBonus', 0);
        T('bonustabs: attach ' + ebb.virtualAddress);
        HOOK.attach(ebb.virtualAddress, {
          onEnter: function (a) {
            this.p = a[0]; this.after = 0;
            if (a[0].isNull() || !on('bonustabs')) return;
            try {
              var o = new I.Object(a[0]), id = Number(o.field('_battleEventBaseId').value);
              this.before = id;
              if (id < 9901 || id > 9999) return;
              var prm = fld(o, ['<ScreenSetupParameter>k__BackingField', '_ScreenSetupParameter_k__BackingField']);
              if (prm === null || prm.isNull()) { if (seen < 20) log('card ' + id + ': no screen parameter yet'); return; }
              var info = fld(prm, ['<EventSoloBattleInfo>k__BackingField', '_EventSoloBattleInfo_k__BackingField']);
              if (info === null || info.isNull()) { if (seen < 20) log('card ' + id + ': ' + prm.class.name + ' has no event fight'); return; }
              var area = Number(call(info, ['get_EventSoloAreaId', 'Command.Work.IEventSoloBattleInfo.get_EventSoloAreaId']));
              var ev = AREA_EVENT[String(area)];
              this.area = area;
              if (!ev) return;
              o.field('_battleEventBaseId').value = int64(ev);
              this.after = ev;
            } catch (e) { if (seen < 20) log('card lookup failed: ' + e); }
          },
          onLeave: function (r) {
            if (this.after) { if (r.toInt32() & 1) pending = { p: this.p, id: this.before }; else restore(this.p, this.before, 'no bonus'); }
            if (seen++ >= 20 || this.p.isNull() || this.before === undefined) return;
            log('party screen: event ' + this.before + (this.area ? ' (card area ' + this.area + ')' : '') + (this.after ? ' -> real event ' + this.after : '') + ' -> own-event bonus ' + (r.toInt32() & 1 ? 'yes' : 'no'));
          }
        });
        T('bonustabs: SetEventBaseIds');
        HOOK.attach(ACS.class('Command.OutGame.Party.PartySelect').method('SetEventBaseIds', 2).virtualAddress, {
          onLeave: function () { if (pending) { var q = pending; pending = null; restore(q.p, q.id, 'tab added'); } }
        });
        log('ready (on=' + on('bonustabs') + '): ' + Object.keys(AREA_EVENT).length + ' card areas mapped');
      } catch (e) { log('NOT installed: ' + e); }
    })();

    // ============ keep-ally-limit (ffec-keep-ally-limit.js, 10-14): an ally skill's "Limit gauge +N% [All Allies]"
    // (SpecialGaugeChangeCommandEntity.OnStart) puts the gain in the receiver's RESERVE (SpecialSkillModel.
    // AddReserveChargeRate), which the receiver's own action can throw away (ignored action / hit on an already-dead wave):
    // Tifa mid-swing lost Cloud's +100% while idle Aerith kept it. Fix: that call goes straight into the gauge
    // (AddChargeRate, same arguments). PC rewrote the x64 call; here AddReserveChargeRate is replaced and, only while an
    // OnStart runs on this thread, hands the rate to AddChargeRate. (11-25: the float overload - there is also
    // AddReserveChargeRate(Permil), which .method(name, 1) picked first.) Switch "lbkeep" (PC: on with our server).
    (function () {
      var log = logger('keep-ally-limit');
      try {
        T('lbkeep: SpecialSkillModel');
        var SSM = ACS.class('Command.Battle.SpecialSkillModel');
        var RES = SSM.method('AddReserveChargeRate', 1).overload('System.Single').virtualAddress, CHG = SSM.method('AddChargeRate', 1).overload('System.Single').virtualAddress;
        var onStart = ACS.class('Command.Battle.SpecialGaugeChangeCommandEntity').method('OnStart', 0).virtualAddress;
        var reserve = new NativeFunction(RES, 'void', ['pointer', 'float', 'pointer']), charge = new NativeFunction(CHG, 'void', ['pointer', 'float', 'pointer']);
        T('lbkeep: attach OnStart ' + onStart);
        var inStart = {}, n = 0;
        HOOK.attach(onStart, { onEnter: function () { inStart[this.threadId] = (inStart[this.threadId] || 0) + 1; },
                               onLeave: function () { if (--inStart[this.threadId] <= 0) delete inStart[this.threadId]; } });
        var repl = new NativeCallback(function (self, rate, mi) {
          if (inStart[Process.getCurrentThreadId()] && on('lbkeep')) {
            charge(self, rate, NULL);
            if (n++ < 8) log('ally Limit gain ' + (rate * 100).toFixed(0) + '% straight into the gauge');
            return;
          }
          reserve(self, rate, mi);
        }, 'void', ['pointer', 'float', 'pointer']);
        globalThis.__ffecLbkeepKeep = repl;
        T('lbkeep: replace ' + RES);
        HOOK.replace(RES, repl);
        log('ready (on=' + on('lbkeep') + ')');
      } catch (e) { log('NOT installed: ' + e); }
    })();
    // ============ exchange-9999 (ffec-exchange-9999.js, 10-03..10-06): the exchange quantity picker goes to 9,999
    // instead of 999. PC patched the 999s and digitsCount 3 inside the presenter; on iOS the presenter passes min(stock,
    // 999) to ShopCheckExchangeModalView.SetupNumericStepper(isActive, setEvent, maxCount, selected, min) (x3 = maxCount),
    // which calls NumericStepper.Setup with digitsCount 3 on the stack ([sp+4] at entry, disassembly of 0x1b15a14).
    // A maxCount of exactly 999 becomes 9999 and, during that call only, digitsCount 3 becomes 4. (Differs from PC only
    // for a limited listing with 999+ left, which shows 9999 - none known.) Switch "exchangemax" (PC: on with our server).
    (function () {
      var log = logger('exchange-9999');
      try {
        T('exchangemax: classes');
        var view = ACS.class('Command.OutGame.Shop.ShopCheckExchangeModalView').method('SetupNumericStepper', 5).virtualAddress;
        var step = ACS.class('Command.UI.NumericStepper').method('Setup', 9).virtualAddress;
        var inView = {}, n = 0;
        HOOK.attach(view, {
          onEnter: function (a) {
            this.on = false;
            if (!on('exchangemax') || a[3].toInt32() !== 999) return;
            a[3] = ptr(9999); this.on = true; inView[this.threadId] = true;
            if (n++ < 10) log('exchange picker max 999 -> 9999');
          },
          onLeave: function () { if (this.on) delete inView[this.threadId]; }
        });
        T('exchangemax: attach ' + view + ' / ' + step);
        HOOK.attach(step, { onEnter: function () {
          if (!inView[this.threadId]) return;
          var d = this.context.sp.add(4);
          if (d.readS32() === 3) d.writeS32(4); else if (n < 12) log('digitsCount was ' + d.readS32() + ', left alone');
        } });
        log('ready (on=' + on('exchangemax') + ')');
      } catch (e) { log('NOT installed: ' + e); }
    })();
    // ============ skip-card-intros (ffec-skip-card-intros.js, 10-13): Reunion's cards 9890..9999 (Event Stories,
    // Escalation, ...) are marked as already opened, so their first open plays no intro movie / Event Info sheet. Once per
    // game start, on OutGameSaveParameter.GetOrCreate's first answer: AddFirstOpenedEventBaseId for each id, then
    // SaveIfDirty. Switch "eventseen" (off by default: on PC it is an owner-only card mod, ff7ec-connect.ps1 Add-CardKeys).
    (function () {
      var log = logger('skip-card-intros');
      try {
        var osp = ACS.class('Command.Save.OutGameSaveParameter'), done = false;
        T('eventseen: attach GetOrCreate');
        HOOK.attach(osp.method('GetOrCreate', 0).virtualAddress, { onLeave: function (r) {
          if (done || r.isNull()) return;
          done = true;
          if (!on('eventseen')) { log('off'); return; }
          try {
            var o = new I.Object(r), add = o.method('AddFirstOpenedEventBaseId', 1), n = 0;
            for (var id = 9890; id <= 9999; id++) if (add.invoke(int64(id))) n++;
            if (n) o.method('SaveIfDirty', 0).invoke();
            log(n + ' Reunion cards (9890..9999) newly marked as opened');
          } catch (e) { log('seed failed: ' + e); }
        } });
        log('ready (on=' + on('eventseen') + ')');
      } catch (e) { log('NOT installed: ' + e); }
    })();

    // ============ mako-gem-header (ffec-mako-gem-header.js, 10-30): Mako Gem Exchange's header shows the open tab's own
    // gems. While ShopMultipleContent.RefreshCurrentShop runs on a tab in TABS (_shopId +0x78, same on iOS), its
    // display-item predicate <>c.<RefreshCurrentShop>b__13_0 answers: the Universal gem and the tab's own gems, nothing
    // else (Ultimate Weapons / Gem Swap: the Universal only). Switch "makoheader" (on).
    (function () {
      var log = logger('mako-gem-header');
      try {
        var UNIVERSAL = 1000013;
        var TABS = {"235001":[1001047,1001054],"235002":[1002036,1002044],"235003":[1003040,1003051],"235004":[1004036,1004044],
          "235005":[1005041,1005045],"235006":[1006032,1006043],"235007":[1007032,1007037],"235008":[1008025,1008029],"235009":[1009025],
          "235020":[1020028,1020041],"235049":[1049027,1049042],"235050":[1050027],"235051":[1051029],"235052":[1052032,1052036],
          "235056":[1056025],"235060":[1060008],"235101":[1000001],"235103":[1000003],"235104":[1000004],"235105":[1000005],
          "235106":[1000006],"235107":[1000007],"235108":[1000008],"235110":[1000009],"235113":[1000010],"235116":[1000011],"235121":[1000012],
          "235124":[],"235125":[]};
        T('makoheader: classes');
        var smc = ACS.class('Command.OutGame.Shop.ShopMultipleContent');
        var refresh = smc.method('RefreshCurrentShop', 3).virtualAddress, pred = smc.nested('<>c').method('<RefreshCurrentShop>b__13_0', 1).virtualAddress;
        var cur = [], fails = 0, n = 0;
        T('makoheader: attach ' + refresh + ' / ' + pred);
        HOOK.attach(refresh, { onEnter: function (a) { cur.push(a[0]); }, onLeave: function () { cur.pop(); } });
        HOOK.attach(pred, {
          onEnter: function (a) { this.x = a[1]; },
          onLeave: function (r) {
            if (!cur.length || !on('makoheader')) return;
            try {
              var tab = cur[cur.length - 1].add(0x78).readS64().toString(), own = TABS[tab];
              if (!own || this.x.isNull()) return;
              var id = Number(new I.Object(this.x).method('get_ItemId', 0).invoke().toString());
              var show = id === UNIVERSAL || own.indexOf(id) >= 0;
              r.replace(ptr(show ? 1 : 0));
              if (show && n++ < 10) log('tab ' + tab + ': header shows ' + id);
            } catch (e) { if (fails++ < 5) log('predicate: ' + e); }
          }
        });
        log('ready (on=' + on('makoheader') + ', ' + Object.keys(TABS).length + ' tabs)');
      } catch (e) { log('NOT installed: ' + e); }
    })();

    // ============ synthesis-pages (ffec-synthesis-pages.js v6, 10-30 / 11-04): two Synthesis card bugs. 1) After
    // SynthesisCellPresenter.UpdateData a running / finished card (type 2/3) replays its orb (PlaySynthesisAnimation(true)),
    // which UpdateData always cancels. 2) Page 2 (slots 6-10, our --craft-max 10) after Claim All + Synthesize All: a card
    // whose model says Empty while its slot store is running gets Synthesis / Acceptance before it draws (no "--" card).
    // Field reads/writes only before; one game call after. PC: no switch; here "synthpages" (on).
    (function () {
      var log = logger('synthesis-pages');
      try {
        var EMPTY = 1, SYNTHESIS = 2, ACCEPTANCE = 3, replays = 0, fixes = 0;
        function rpValue(rp) { return rp.handle.add(rp.field('value').offset); }
        T('synthpages: classes');
        var cell = ACS.class('Command.OutGame.Synthesis.SynthesisCellPresenter');
        HOOK.attach(cell.method('UpdateData', 3).virtualAddress, {
          onEnter: function (a) {
            this.c = a[0];
            if (!on('synthpages')) { this.c = NULL; return; }
            try {
              if (a[1].isNull()) return;
              var m = new I.Object(a[1]);
              var vt = m.field('<SynthesisViewType>k__BackingField').value;
              if (!vt || vt.isNull()) return;
              var at = rpValue(vt);
              if (at.readS32() !== EMPTY) return;
              var ip = m.field('<SynthesisInfo>k__BackingField').value;
              if (!ip || ip.isNull()) return;
              var infoPtr = ip.handle.add(ip.field('value').offset).readPointer();
              if (infoPtr.isNull()) return;
              var info = new I.Object(infoPtr);
              var fe = info.class.tryField('<IsEmpty>k__BackingField'), fc = info.class.tryField('<CraftType>k__BackingField');
              var fd = info.class.tryField('<CalcCompleteDateTime>k__BackingField'), fr = info.class.tryField('<MateriaRecipeInfo>k__BackingField');
              if (!fe || !fc || !fd) return;
              if (info.handle.add(fe.offset).readU8() !== 0) return;
              var craft = info.handle.add(fc.offset).readS32();
              if (craft !== 1 && craft !== 2) return;
              if (!fr || info.handle.add(fr.offset).readPointer().isNull()) return;
              var done = info.handle.add(fd.offset).readS64().toNumber() < Date.now();
              at.writeS32(done ? ACCEPTANCE : SYNTHESIS);
              var ic = m.field('<IsComplete>k__BackingField').value;
              if (ic && !ic.isNull()) rpValue(ic).writeU8(done ? 1 : 0);
              if (fixes++ < 30) log('slot ' + m.field('<CraftIndex>k__BackingField').value + ': stale Empty model -> ' + (done ? 'Acceptance' : 'Synthesis') + ' before drawing');
            } catch (e) { log('! before update: ' + e); }
          },
          onLeave: function () {
            try {
              if (this.c.isNull()) return;
              var c = new I.Object(this.c), m = c.field('_cellModel').value;
              if (!m || m.isNull()) return;
              var t = rpValue(m.field('<SynthesisViewType>k__BackingField').value).readS32();
              if (t !== SYNTHESIS && t !== ACCEPTANCE) return;
              c.method('PlaySynthesisAnimation', 1).invoke(true);
              if (replays++ < 20) log('slot ' + m.field('<CraftIndex>k__BackingField').value + ' type ' + t + ': animation replayed after update');
            } catch (e) { log('! after update: ' + e); }
          }
        });
        log('ready (on=' + on('synthpages') + ')');
      } catch (e) { log('NOT installed: ' + e); }
    })();
    // ============ close-tutorials (ffec-close-tutorials.js, 10-04): the game's picture tutorials (ImageTutorialModalPresenter,
    // e.g. "Force Gauge: Eclipse") close by themselves; Help opened with a "?" button (_isHelp) is left alone. PC pressed
    // OK/Next through the Steam Enter-key path, which iOS doesn't have. Here: the window's own OK handler
    // <SetEvent>b__27_0 (disassembly: _enterSubject.OnNext(1), what OK does on any page) is called on the main thread
    // 400 ms after ModalWillOpen, then every 250 ms until IsClosed (30 tries). Switch "tutorialskip" (PC default: off).
    (function () {
      var log = logger('close-tutorials');
      try {
        var P = ACS.class('Command.OutGame.ImageTutorialModalPresenter');
        var okFn = new NativeFunction(P.method('<SetEvent>b__27_0', 1).virtualAddress, 'void', ['pointer', 'pointer', 'pointer']);
        var isClosed = P.method('get_IsClosed', 0), helpOff = P.field('_isHelp').offset, closed = 0, fails = 0;
        function step(h, n, presses) {
          setTimeout(function () {
            I.perform(function () {
              try {
                var o = new I.Object(h);
                if (isClosed.bind(o).invoke()) { if (closed++ < 5) log('tutorial closed by itself (' + presses + ' OK press' + (presses === 1 ? '' : 'es') + ')'); return; }
                if (n >= 30) { log('still open after 30 tries - left to the player'); return; }
                okFn(h, NULL, NULL);
                step(h, n + 1, presses + 1);
              } catch (e) { if (fails++ < 8) log('press failed: ' + e); }
            });
          }, n === 0 ? 400 : 250);
        }
        T('tutorialskip: attach ModalWillOpen');
        HOOK.attach(P.method('ModalWillOpen', 0).virtualAddress, {
          onEnter: function (a) { this.self = a[0]; },
          onLeave: function () {
            if (this.self.isNull() || !on('tutorialskip')) return;
            try {
              if (this.self.readPointer().equals(P.handle) === false) return;
              if (this.self.add(helpOff).readU8()) return;
              step(this.self, 0, 0);
            } catch (e) { if (fails++ < 8) log('open hook failed: ' + e); }
          }
        });
        log('ready (on=' + on('tutorialskip') + ')');
      } catch (e) { log('NOT installed: ' + e); }
    })();
    // ============ text-shadows (ffec-text-shadows.js, 10-03): a soft black drop shadow (TextMeshPro underlay on each
    // text's own fontMaterial) under text on busy art - Exchange tiles (ShopGroupClusterPanel.CreateAndSetShopGroupButtonAsync,
    // ARM64 badgeButton = a[2]), the shop window (ShopModalPresenter ModalDidOpen / ChangeContent / SetEvent /
    // SetupSingleContentOnce, lighter shadow; Square's outlined / glowing text tightened instead) and product cards
    // (ShopProductCellBase.ApplyModel) - and the Menu window (GlobalMenuModalPresenter.ModalWillOpen: every label, a UGUI
    // Shadow on the icons). Menu clean-up: the Season Pass button (GlobalMenuButtonType 18) and Refund (by label; not on
    // iOS) are hidden. Not ported: PC's TextMeshProTextStyle.ApplyTextStyle hook (fires for every styled text in the
    // game; it only re-tightens shop product titles). Unity methods are picked by parameter types (.overload): their names
    // are overloaded (GetComponent(Type) / (string), SetFloat(string,..) / (int,..)...). Switches "exshadow" (shadows) and
    // "menuclean" (Season Pass hidden), both on (PC: one switch, on, no menu entry).
    (function () {
      var log = logger('text-shadows');
      try {
        var SH = { _UnderlayOffsetX: 1.0, _UnderlayOffsetY: -1.0, _UnderlayDilate: 0.55, _UnderlaySoftness: 0.35 }, SHADOW_ALPHA = 1.0;
        var SH_LIGHT = { _UnderlayOffsetX: 0.6, _UnderlayOffsetY: -0.6, _UnderlayDilate: 0.3, _UnderlaySoftness: 0.4 }, LIGHT_ALPHA = 0.85;
        var CRISP = { _UnderlaySoftness: 0.12, _UnderlayDilate: 0.25, _GlowOuter: 0.35, _GlowPower: 0.5 }, CRISP_OFF = 0.5, CRISP_ALPHA = 0.55, CRISP_SHARP = 0.3;
        var HIDE_MENU = { 18: 'Season Pass' }, HIDE_LABELS = ['Season Pass', 'Refund'];
        T('exshadow: types');
        var tmpType = I.domain.assembly('Unity.TextMeshPro').image.class('TMPro.TextMeshProUGUI').type.object;
        var Color = CORE.class('UnityEngine.Color'), Vector2 = CORE.class('UnityEngine.Vector2');
        var imgType = null, shadowType = null, tintType = null;
        function uiTypes() { if (imgType) return; var ui = I.domain.assembly('UnityEngine.UI').image; imgType = ui.class('UnityEngine.UI.Image').type.object; shadowType = ui.class('UnityEngine.UI.Shadow').type.object; }
        var MC = {}, sCache = {}, cCache = {}, fails = 0, logged = {}, shopLogs = 0, skipped = 0, crisped = 0;
        function unityAlive(o) { try { return !o.isNull() && !o.handle.add(0x10).readPointer().isNull(); } catch (e) { return false; } }
        function once(k, s) { if (!logged[k]) { logged[k] = 1; log(s); } }
        // method by name + parameter types ("System.String,UnityEngine.Color") or argc, cached per class
        function look(o, name, sig) {
          var k = o.class.handle + '|' + name + '|' + sig, m = MC[k];
          if (m === undefined) {
            if (typeof sig === 'number') m = o.class.method(name, sig);
            else { var ts = sig.split(','); m = o.class.method(name, ts.length); m = m.overload.apply(m, ts); }
            MC[k] = m;
          }
          return m;
        }
        function inv(o, name, sig) { var m = look(o, name, sig).bind(o); return m.invoke.apply(m, Array.prototype.slice.call(arguments, 3)); }
        function str(x) { try { return x === null || x.isNull() ? '' : String(x.content || ''); } catch (e) { return ''; } }
        function kwOn(mt, k) { try { return !!inv(mt, 'IsKeywordEnabled', 'System.String', I.string(k)); } catch (e) { return false; } }
        function fget(mt, k) { try { return inv(mt, 'GetFloat', 'System.String', I.string(k)); } catch (e) { return null; } }
        function fset(mt, k, x) { inv(mt, 'SetFloat', 'System.String,System.Single', I.string(k), x); }
        function cset(mt, k, c) { inv(mt, 'SetColor', 'System.String,UnityEngine.Color', I.string(k), c); }
        function styled(sm, light) {
          var key = sm.handle + '|' + light, r = sCache[key];
          if (r !== undefined) return r;
          r = false;
          try {
            var kw = ['OUTLINE_ON'].concat(light ? ['UNDERLAY_ON', 'UNDERLAY_INNER', 'GLOW_ON'] : []);
            for (var i = 0; i < kw.length && !r; i++) if (kwOn(sm, kw[i])) r = true;
            if (!r) { var ow = fget(sm, '_OutlineWidth'); r = ow !== null && ow > 0.05; }
          } catch (e) { r = false; }
          return sCache[key] = r;
        }
        function crispPlan(sm) {
          var key = sm.handle.toString(), p = cCache[key];
          if (p !== undefined) return p;
          var u = kwOn(sm, 'UNDERLAY_ON') || kwOn(sm, 'UNDERLAY_INNER'), g = kwOn(sm, 'GLOW_ON');
          var v = { us: fget(sm, '_UnderlaySoftness'), ud: fget(sm, '_UnderlayDilate'), go: fget(sm, '_GlowOuter'), gp: fget(sm, '_GlowPower') };
          p = null;
          if (u || g) {
            p = { f: [], c: null };
            if (u) {
              if (v.us !== null) p.f.push(['_UnderlaySoftness', Math.min(v.us, CRISP._UnderlaySoftness)]);
              if (v.ud !== null) p.f.push(['_UnderlayDilate', Math.min(v.ud, CRISP._UnderlayDilate)]);
              var ox = fget(sm, '_UnderlayOffsetX'), oy = fget(sm, '_UnderlayOffsetY');
              if (ox !== null) p.f.push(['_UnderlayOffsetX', ox * CRISP_OFF]); if (oy !== null) p.f.push(['_UnderlayOffsetY', oy * CRISP_OFF]);
              try { var c = inv(sm, 'GetColor', 'System.String', I.string('_UnderlayColor')); c.field('a').value = Math.min(c.field('a').value, CRISP_ALPHA); p.c = c; }
              catch (e) { if (fails++ < 8) log('crispen color: ' + e); }
              var sp = fget(sm, '_Sharpness'); if (sp !== null) p.f.push(['_Sharpness', Math.max(sp, CRISP_SHARP)]);
            }
            if (g) { if (v.go !== null) p.f.push(['_GlowOuter', v.go * CRISP._GlowOuter]); if (v.gp !== null) p.f.push(['_GlowPower', v.gp * CRISP._GlowPower]); }
          }
          return cCache[key] = p;
        }
        // iOS 11-29: the shop's pooled cells put their font material back on every redraw, so a per-text instance was made
        // again each time (2977 new materials in one shop visit). Now one derived material per source material (and light):
        // the first text builds it, every later text with that source just gets it as its shared material.
        var black = {}, derived = {}, ours = {};
        function blackA(A) { if (!black[A]) { var c = Color.method('get_black', 0).invoke(); c.field('a').value = A; black[A] = c; } return black[A]; }
        function crispMat(txt, sm) {
          var p = crispPlan(sm); if (!p) return null;
          var mat = inv(txt, 'get_fontMaterial', 0);
          for (var i = 0; i < p.f.length; i++) fset(mat, p.f[i][0], p.f[i][1]);
          if (p.c) { try { cset(mat, '_UnderlayColor', p.c); } catch (e) { if (fails++ < 8) log('crispen color: ' + e); } }
          crisped++; return mat;
        }
        function shadeText(txt, light) {
          var sm = inv(txt, 'get_fontSharedMaterial', 0); STEP = 'got shared';
          if (sm === null || sm.isNull()) return;
          var h = sm.handle.toString();
          if (ours[h]) return;
          var key = h + '|' + light, d = derived[key];
          if (d === null) { skipped++; return; }
          if (d !== undefined && unityAlive(d)) { STEP = 'set shared'; inv(txt, 'set_fontSharedMaterial', 1, d); return; }
          STEP = 'build';
          var mat = null;
          if (styled(sm, light)) { skipped++; if (light) { try { mat = crispMat(txt, sm); } catch (e) { if (fails++ < 8) log('crispen: ' + e); } } }
          else {
            var P = light ? SH_LIGHT : SH, A = light ? LIGHT_ALPHA : SHADOW_ALPHA;
            mat = inv(txt, 'get_fontMaterial', 0);
            inv(mat, 'EnableKeyword', 'System.String', I.string('UNDERLAY_ON'));
            cset(mat, '_UnderlayColor', blackA(A));
            Object.keys(P).forEach(function (k) { fset(mat, k, P[k]); });
          }
          derived[key] = mat; if (mat) ours[mat.handle.toString()] = 1;
        }
        function texts(comp) { return inv(comp, 'GetComponentsInChildren', 'System.Type,System.Boolean', tmpType, true); }
        function shadeUnder(comp, what, light) {
          var arr = texts(comp), n = 0;
          for (var i = 0; i < arr.length; i++) { try { shadeText(arr.get(i), light); n++; } catch (e) { if (fails++ < 8) log(what + ' text: ' + e); } }
          return n;
        }
        function label(comp) { try { return str(inv(inv(comp, 'GetComponentInChildren', 'System.Type,System.Boolean', tmpType, true), 'get_text', 0)); } catch (e) { return ''; } }
        function iconShadows(btn) {
          uiTypes();
          var imgs = inv(btn, 'GetComponentsInChildren', 'System.Type,System.Boolean', imgType, true), names = [];
          for (var i = 0; i < imgs.length; i++) {
            var go = inv(imgs.get(i), 'get_gameObject', 0), nm = str(inv(go, 'get_name', 0));
            names.push(nm);
            if (!/icon/i.test(nm)) continue;
            if (!inv(go, 'GetComponent', 'System.Type', shadowType).isNull()) continue;
            var sh = inv(go, 'AddComponent', 'System.Type', shadowType);
            inv(sh, 'set_effectColor', 1, blackA(1.0));
            var v = Vector2.method('get_one', 0).invoke(); v.field('x').value = 5; v.field('y').value = -5;
            inv(sh, 'set_effectDistance', 1, v);
          }
          return names;
        }
        function hide(comp) { inv(inv(comp, 'get_gameObject', 0), 'SetActive', 1, false); }
        T('exshadow: hooks');
        HOOK.attach(ACS.class('Command.UI.ShopGroupClusterPanel').method('CreateAndSetShopGroupButtonAsync', 3).virtualAddress, {
          onEnter: function (a) { this.btn = a[2]; },
          onLeave: function () {
            if (!on('exshadow') || this.btn.isNull()) return;
            try {
              var btn = new I.Object(this.btn);
              if (btn.class.name !== 'ShopTopButton') { if (fails++ < 5) log('arg is ' + btn.class.name + ', not ShopTopButton'); return; }
              var n = shadeUnder(btn, 'tile', false); once('tile', 'exchange tiles shadowed (' + n + ' texts on the first)');
            } catch (e) { if (fails++ < 8) log('tile failed: ' + e); }
          }
        });
        HOOK.attach(ACS.class('Command.OutGame.Shop.ShopProductCellBase').method('ApplyModel', 1).virtualAddress, {
          onEnter: function (a) { this.self = a[0]; },
          onLeave: function () {
            if (!on('exshadow') || this.self.isNull()) return;
            try { var n = shadeUnder(new I.Object(this.self), 'product cell', true); once('cell', 'product cells: ' + n + ' texts on the first, ' + crisped + ' tightened so far'); }
            catch (e) { if (fails++ < 8) log('product cell failed: ' + e); }
          }
        });
        var SMP = ACS.class('Command.OutGame.Shop.ShopModalPresenter');
        // iOS 11-29 (hook-cost measure: ChangeContent 53 ms avg / 452 ms worst, ModalWillOpen 30 ms): the shop's four hooks
        // fire together and each walked every text in the window inside the game's frame. Now they only queue the window;
        // one pass runs a frame later and spends up to BUDGET ms a frame, so a tab change costs the game no visible hitch.
        var BUDGET = 3, STEP = '', Q = [], qBusy = false, iconDone = {}, labels = {}, byTextOf = {};
        function shadeLater(root, what, light, after) {
          for (var i = 0; i < Q.length; i++) if (Q[i].h === root.handle.toString()) { Q[i].what = what; Q[i].redo = true; return; }
          Q.push({ h: root.handle.toString(), root: root, what: what, light: light, after: after, arr: null, i: 0, n: 0 });
          if (!qBusy) { qBusy = true; setTimeout(qStep, 16); }
        }
        function qStep() {
          I.perform(function () {
            var q = Q[0], left = 100000, t0 = Date.now();
            try {
              while (q && Date.now() - t0 < BUDGET) {
                if (q.arr === null || q.redo) {
                  if (!unityAlive(q.root)) { Q.shift(); q = Q[0]; continue; }
                  q.arr = texts(q.root); q.i = 0; q.n = 0; q.redo = false; left -= 2;
                }
                for (; q.i < q.arr.length && Date.now() - t0 < BUDGET; q.i++) {
                  var t = q.arr.get(q.i); if (!unityAlive(t)) continue;
                  try { STEP = 'start'; shadeText(t, q.light); q.n++; } catch (e) { if (fails++ < 8) log(q.what + ' text at ' + STEP + ': ' + e + (e.stack ? ' ' + e.stack.split('\n').slice(1, 4).join(' | ') : '')); }
                }
                if (q.i >= q.arr.length) {
                  if (q.after) q.after(q.n);
                  else if (shopLogs++ < 12) log(q.what + ': ' + q.n + ' texts seen, ' + skipped + ' already-outlined skipped (' + crisped + ' tightened) so far');
                  Q.shift(); q = Q[0];
                }
              }
            } catch (e) { if (fails++ < 8) log('shade pass failed: ' + e); Q.shift(); }
            if (Q.length) setTimeout(qStep, 16); else qBusy = false;
          }, 'main');
        }
        function shopHook(what) { return {
          onEnter: function (a) { this.self = a[0]; },
          onLeave: function () {
            if (!on('exshadow')) return;
            try { shadeLater(new I.Object(this.self), what, true); }
            catch (e) { if (fails++ < 8) log(what + ' failed: ' + e); }
          } }; }
        HOOK.attach(SMP.method('ModalDidOpen', 0).virtualAddress, shopHook('shop window'));
        HOOK.attach(SMP.method('ChangeContent', 1).virtualAddress, shopHook('shop tab change'));
        HOOK.attach(SMP.method('SetEvent', 0).virtualAddress, shopHook('shop SetEvent'));
        HOOK.attach(SMP.method('SetupSingleContentOnce', 2).virtualAddress, shopHook('shop content setup'));
        HOOK.attach(ACS.class('Command.OutGame.GlobalMenuModalPresenter').method('ModalWillOpen', 0).virtualAddress, {
          onEnter: function (a) { this.self = a[0]; },
          onLeave: function () {
            var sh = on('exshadow'), clean = on('menuclean');
            if (!sh && !clean) return;
            try {
              var view = new I.Object(this.self).field('_view').value;
              var infos = view.field('_buttonInfos').value, hidden = [], seen = [];
              for (var i = 0; i < infos.length; i++) {
                var info = infos.get(i); if (!info || info.isNull()) continue;
                var btn = info.field('button').value; if (!btn || btn.isNull()) continue;
                if (!tintType) tintType = btn.class.type.object;
                var bh = btn.handle.toString(), ty = Number(info.field('globalMenuButtonType').value), lb = labels[bh] || (labels[bh] = label(btn));  // iOS 11-29: labels read once per button
                seen.push(ty + ':' + lb);
                if (clean && (HIDE_MENU[ty] || HIDE_LABELS.indexOf(lb.trim()) >= 0)) { hide(btn); hidden.push(lb || ty); continue; }
                if (sh && iconDone[btn.handle.toString()]) continue;  // iOS 11-29: buttons persist between opens; scan each once
                if (sh) try { var names = iconShadows(btn); iconDone[btn.handle.toString()] = 1; once('icons', 'first menu button images: ' + names.join(', ')); } catch (e) { if (fails++ < 8) log('icons: ' + e); }
              }
              // iOS 11-29: the by-text search walked every menu text on every open; done once per menu view, the buttons kept
              var vh = view.handle.toString(), byText = byTextOf[vh];
              if (clean && byText && byText.length) byText.forEach(function (x) { if (unityAlive(x.b)) { hide(x.b); hidden.push(x.s + ' (by text)'); } });
              else if (clean && hidden.length < HIDE_LABELS.length && tintType) {
                byText = byTextOf[vh] = [];
                var arr = texts(view);
                for (var j = 0; j < arr.length; j++) {
                  var t = arr.get(j), s = str(inv(t, 'get_text', 0)).trim();
                  if (HIDE_LABELS.indexOf(s) < 0 || hidden.indexOf(s) >= 0) continue;
                  var b = inv(t, 'GetComponentInParent', 'System.Type', tintType);
                  if (!b.isNull()) { hide(b); hidden.push(s + ' (by text)'); byText.push({ b: b, s: s }); }
                }
              }
              if (sh) shadeLater(view, 'menu', false, function (n) { once('menu', 'menu: ' + n + ' texts shadowed, hidden ' + JSON.stringify(hidden) + ', buttons ' + seen.join(' | ')); });
              else once('menu', 'menu: hidden ' + JSON.stringify(hidden) + ', buttons ' + seen.join(' | '));
            } catch (e) { if (fails++ < 8) log('menu failed: ' + e); }
          }
        });
        log('ready (shadows on=' + on('exshadow') + ', menu clean-up on=' + on('menuclean') + ')');
      } catch (e) { log('NOT installed: ' + e); }
    })();
    // ============ notices, the PC way (ffec-core.js eventskip, 11-25): the game's own option "show notices on Home"
    // (OutGameSaveParameter.ShowAnnouncementInHomeTop) is turned off, as PC does, so Home opens the notices window only
    // when something new is posted. Before, iOS let Home open it every time and closed it unseen when all was read
    // (ffec-misc-logic.js; still there as the fallback) - the brief dark screen. Switch "noticesnew" (on).
    (function () {
      var log = logger('notices-home');
      try {
        var done = false;
        HOOK.attach(ACS.class('Command.Save.OutGameSaveParameter').method('GetOrCreate', 0).virtualAddress, { onLeave: function (r) {
          if (done || r.isNull() || !on('noticesnew')) return;
          done = true;
          try {
            var o = new I.Object(r), was = o.method('get_ShowAnnouncementInHomeTop', 0).invoke();
            if (was) { o.method('set_ShowAnnouncementInHomeTop', 1).invoke(false); o.method('SaveIfDirty', 0).invoke(); }
            globalThis.__ffecNoticesGameOff = true;   // 12-01: ffec-misc-logic's hide-and-check stands down (see there)
            log('Home notices window: only for new notices (game option was ' + (was ? 'on, now off' : 'already off') + ')');
          } catch (e) { log('set failed: ' + e); }
        } });
        log('ready (on=' + on('noticesnew') + ')');
      } catch (e) { log('NOT installed: ' + e); }
    })();
    // ============ noads (11-26, from Android ad45847): the ad SDK (IronSource / LevelPlay, its network adapters, web view,
    // ad-server config fetches) is started once per login by SystemOperator.LoginUserAsync. There are no ads on our
    // servers: CommandIronSourceManager.Initialize is replaced by "initialized" (static _initialized @0x2C = true) and the
    // SDK never starts. Switch "noads" (on, hidden).
    (function () {
      var log = logger('noads');
      try {
        var K = ACS.class('Command.CommandIronSourceManager'), calls = 0, T0 = Date.now();
        var init = K.method('Initialize', 0), orig = new NativeFunction(init.virtualAddress, 'void', ['pointer']);
        HOOK.replace(init.virtualAddress, new NativeCallback(function (mi) {
          if (!on('noads')) return orig(mi);
          try { var sf = K.staticFieldsData; if (!sf.isNull()) sf.add(0x2C).writeU8(1); } catch (e) {}
          if (calls++ < 3) log('the ad SDK\'s start skipped at login (marked initialized; no ads on these servers)');
        }, 'void', ['pointer']));
        log('ready (on=' + on('noads') + ')');
      } catch (e) { log('NOT installed: ' + e); }
    })();
    // ============ movie skip buttons (ffec-core.js movieskip, PC 10-xx): MoviePlayer.PlayAsync / PlayPreparedMovieAsync
    // called with skippable = false get skippable = true, skip delay 0 and SkipButtonType Display (1):
    //   - in battle (a CutsceneSkipperPresenter is alive), solo fights only: boss skill / battle movies ("enemy", on);
    //   - outside battle, by caller: a newly unlocked limit break (Status Stream's <OnReleaseSkillBranchesAsync> MoveNext,
    //     "unlockskip"), a new outfit (CostumeUtility.<PlayCosutumeAcquisitionAnimationAsync>, "drawmovieskip") and a new
    //     weapon in a draw (PlayableMovieBehaviour.PlayMovie while the draw scene runs, "drawmovieskip"); both off as on PC.
    // While the game blocks input (InputBlocker), the movie canvas goes above the blocker so the button can be tapped.
    // iOS argument places (disassembly of 0x1edff30 / 0x1ee0140): PlayAsync skippable [sp+0] (byte), skipButtonType
    // [sp+4], skipDelay s0, overrideSortOrder x5; PlayPreparedMovieAsync skippable x6, skipButtonType [sp+0], skipDelay
    // s0, overrideSortOrder x3. Caller ranges from the iOS dump (method start .. next method).
    (function () {
      var log = logger('movie-skip');
      try {
        var BASE = Process.getModuleByName('UnityFramework').base;
        var CALLERS = [[0x3dde040, 0x3de00b8, 'new limit break', 'unlockskip'], [0x1633fd8, 0x1635f10, 'new outfit', 'drawmovieskip']];
        var DRAW_WEAPON = [0x71cd18, 0x71d010, 'draw weapon', 'drawmovieskip'];
        var drawScene = false, skipper = false, n = 0;
        var gsb = ACS.class('Command.OutGame.Gacha.GachaSceneBehaviour');
        HOOK.attach(gsb.method('OnBeginExecute', 1).virtualAddress, { onEnter: function () { drawScene = true; } });
        HOOK.attach(gsb.method('OnBeginCleanup', 1).virtualAddress, { onEnter: function () { drawScene = false; } });
        var skc = ACS.class('Command.Battle.CutsceneSkipperPresenter');
        HOOK.attach(skc.method('Awake', 0).virtualAddress, { onEnter: function () { skipper = true; } });
        HOOK.attach(skc.method('OnDestroy', 0).virtualAddress, { onEnter: function () { skipper = false; } });
        var IB = ACS.class('Command.InputBlocker');
        function realSolo() { try { return typeof globalThis.ffecRealSolo === 'function' && globalThis.ffecRealSolo(); } catch (e) { return false; } }
        function above(ctx, self, orderReg) {           // the movie canvas above an input blocker, if one is up
          try {
            if (!IB.method('get_Blocking', 0).invoke()) return 'input not blocked';
            var bo = IB.parent.method('get_Instance', 0).invoke().method('get_SortingOrder', 0).invoke();
            var asked = ctx[orderReg].toInt32(), now = asked >= 0 ? asked : new I.Object(self).field('_defaultSortOrder').value;
            if (now <= bo) { ctx[orderReg] = ptr(bo + 1); return 'input blocked at order ' + bo + ': movie canvas ' + now + ' -> ' + (bo + 1); }
            return 'input blocked at order ' + bo + ', movie canvas already ' + now;
          } catch (e) { return '! input-block check: ' + e; }
        }
        function flip(name, argc, skipAt, btnAt, orderReg) {
          var at = ACS.class('Command.MoviePlayer').method(name, argc).virtualAddress;
          HOOK.attach(at, { onEnter: function (a) {
            try {
              var c = this.context, sp = c.sp;
              var skip = skipAt === 'x6' ? (c.x6.toUInt32() & 255) : sp.add(skipAt).readU8();
              // 11-26: a battle movie that already has the game's skip button (summons) - "Press skip by itself" presses it
              if (skip) { if (skipper && typeof globalThis.ffecAutoMovieSkip === 'function') { if (n++ < 30) log('battle movie (' + name + ') already skippable'); globalThis.ffecAutoMovieSkip(a[0]); } return; }
              var why = null, key = null;
              if (skipper) { if (!realSolo()) return; why = 'battle movie'; key = 'enemy'; }
              else {
                var ra = this.returnAddress.strip().sub(BASE).toUInt32(), who = null;
                for (var i = 0; i < CALLERS.length && !who; i++) if (ra >= CALLERS[i][0] && ra < CALLERS[i][1]) who = CALLERS[i];
                if (!who && drawScene && ra >= DRAW_WEAPON[0] && ra < DRAW_WEAPON[1]) who = DRAW_WEAPON;
                if (!who) return;
                why = who[2]; key = who[3];
              }
              if (!on(key)) return;
              if (skipAt === 'x6') c.x6 = ptr(1); else sp.add(skipAt).writeU8(1);
              sp.add(btnAt).writeS32(1);
              try { c.s0 = 0; } catch (e) {}
              var note = skipper ? '' : ' (' + above(c, a[0], orderReg) + ')';
              if (n++ < 30) log(why + ' movie (' + name + ') - skip button added' + note);
              if (skipper && typeof globalThis.ffecAutoMovieSkip === 'function') globalThis.ffecAutoMovieSkip(a[0]);
            } catch (e) { log('! ' + name + ': ' + e); }
          } });
        }
        flip('PlayAsync', 16, 0, 4, 'x5');
        flip('PlayPreparedMovieAsync', 13, 'x6', 0, 'x3');
        log('ready (battle movies ' + on('enemy') + ', new limit break ' + on('unlockskip') + ', weapon/outfit ' + on('drawmovieskip') + ')');
      } catch (e) { log('NOT installed: ' + e); }
    })();
    // ============ battle auto-skips, intro skip, stamp movie skip, draw standoff auto-tap, faster menus (ffec-core.js,
    // PC "battleautoskip" / "intro" / "stampskip" / "introautotap" / "menuspeed", all off by default as on PC).
    //  - battleautoskip: 300 ms after a limit break (SpecialSkillCommandEntity.OnStartForLimitBreak), a boss skill
    //    (BossSkillCommandEntity.OnStart) or the game's own cutscene skip button (CutsceneSkipperPresenter.Begin /
    //    <Awake>b__14_0) starts, BattleSystem.SkipCutscene is called - ffec-lbskip already turns that call into its
    //    race-to-the-end skip for limit breaks / boss skills, else it is the game's own skip. Solo fights only.
    //  - intro: a battle cutscene whose name holds "enter" (BattleSystem.PlayCutsceneAsyncInternal, iOS x2 = name) is
    //    skipped 500 ms after its director starts (Cutscene.OnPlayableDirectorPlayed). Solo fights only.
    //  - stampskip: the chocobo stamp movie's skip button (GachaStampAcquisitionMovieModalPresenter.<SetEvent>b__21_0)
    //    seeks the movie to 98.5% instead of the game's skip.
    //  - introautotap: in a draw, the standoff's slow-motion section (PlayableSpeedBehaviour.ProcessFrame) is ended when
    //    its curve slows (_necessarySpeedReset +0x30 = 1, as the standoff's "Tap" does).
    //  - menuspeed: TweenAnimator.Play / Resume (not looping) run at 2x (<TimeScale>k__BackingField +0x18), not in battle.
    (function () {
      var log = logger('skips');
      try {
        function realSolo() { try { return typeof globalThis.ffecRealSolo === 'function' && globalThis.ffecRealSolo(); } catch (e) { return false; } }
        var BS = ACS.class('Command.Battle.BattleSystem'), curBs = null, inBattle = false, n = 0;
        HOOK.attach(BS.method('Setup').virtualAddress, { onEnter: function (a) { curBs = a[0]; } });
        var skipCs = BS.method('SkipCutscene', 0);
        function skipLater(why, ms) {
          var bs = curBs;
          setTimeout(function () { I.perform(function () {
            try { if (!bs || bs.isNull() || !inBattle) return; skipCs.bind(new I.Object(bs)).invoke(); if (n++ < 40) log(why + ' - skip pressed'); }
            catch (e) { log('! ' + why + ': ' + e); }
          }); }, ms);
        }
        var skc = ACS.class('Command.Battle.CutsceneSkipperPresenter');
        HOOK.attach(skc.method('Awake', 0).virtualAddress, { onEnter: function () { inBattle = true; } });
        HOOK.attach(skc.method('OnDestroy', 0).virtualAddress, { onEnter: function () { inBattle = false; } });
        function auto(why) { if (on('battleautoskip') && realSolo()) skipLater('battleautoskip: ' + why, 300); }
        // 11-26: limit breaks / enemy skills go to ffec-lbskip's own skip (globalThis.ffecLbSkip): a SkipCutscene call from
        // here runs the game's original (hooks don't fire from inside the main-thread pump), which ignores them
        function autoLb(why) {
          if (!on('battleautoskip') || !realSolo()) return;
          setTimeout(function () { I.perform(function () {
            try { var r = typeof globalThis.ffecLbSkip === 'function' ? globalThis.ffecLbSkip() : 'no ffecLbSkip'; if (n++ < 40) log('battleautoskip: ' + why + ' - ' + (r === true ? 'skip pressed (racing to the end)' : 'not skipped (' + r + ': limit break skip off or not solo)')); }
            catch (e) { log('! battleautoskip ' + why + ': ' + e); }
          }); }, 300);
        }
        HOOK.attach(ACS.class('Command.Battle.SpecialSkillCommandEntity').method('OnStartForLimitBreak', 0).virtualAddress, { onEnter: function () { autoLb('limit break'); } });
        HOOK.attach(ACS.class('Command.Battle.BossSkillCommandEntity').method('OnStart', 0).virtualAddress, { onEnter: function () { autoLb('enemy skill'); } });
        HOOK.attach(ACS.class('Command.Battle.SpecialSkillCommandEntity').method('OnStartForSummonSkillOrAbilityEnemy', 0).virtualAddress, { onEnter: function () { if (on('battleautoskip') && n++ < 40) log('battleautoskip: summon started (its movie is pressed when it plays)'); } });
        // battle movies (skip button from movie-skip): MoviePlayer.ExecuteSkipAsync(token, endingDuration) 300 ms after
        // they start - what their skip button runs. ARM: this x0, CancellationToken x1, float s0; UniTask back in x0/x1.
        var MP = ACS.class('Command.MoviePlayer'), execSkip = new NativeFunction(MP.method('ExecuteSkipAsync', 2).virtualAddress, ['pointer', 'pointer'], ['pointer', 'pointer', 'float', 'pointer']);
        globalThis.ffecAutoMovieSkip = function (mp) {
          if (!on('battleautoskip') || !realSolo()) return;
          setTimeout(function () { I.perform(function () {
            try { execSkip(mp, NULL, 0, NULL); if (n++ < 40) log('battleautoskip: battle movie - skip pressed'); }
            catch (e) { log('! battleautoskip movie: ' + e); }
          }); }, 300);
        };
        HOOK.attach(skc.method('Begin', 0).virtualAddress, { onEnter: function () { auto('game skip button'); } });
        HOOK.attach(skc.method('<Awake>b__14_0', 1).virtualAddress, { onEnter: function () { auto('game skip button shown'); } });
        // intro
        var introPending = false, csName = '';
        HOOK.attach(BS.method('PlayCutsceneAsyncInternal', 9).virtualAddress, { onEnter: function (a) {
          try { curBs = a[0]; csName = a[2].isNull() ? '' : String(new I.String(a[2]).content || ''); introPending = on('intro') && realSolo() && csName.indexOf('enter') >= 0; }
          catch (e) { log('! intro name: ' + e); }
        } });
        var csCls = I.domain.assembly('Assembly-CSharp').image.class('Command.Cutscene.Cutscene');
        HOOK.attach(csCls.method('OnPlayableDirectorPlayed', 1).virtualAddress, { onEnter: function (a) {
          if (!introPending) return;
          try { var k = new I.Object(a[0]).class; if (!k.handle.equals(csCls.handle) && !k.isSubclassOf(csCls, false)) return; } catch (e) { return; }
          introPending = false;
          skipLater('intro "' + csName + '"', 500);
        } });
        // stamp movie
        var smp = ACS.class('Command.OutGame.Gacha.GachaStampAcquisitionMovieModalPresenter');
        var skAt = smp.method('<SetEvent>b__21_0', 1).virtualAddress, skOrig = new NativeFunction(skAt, 'void', ['pointer', 'pointer', 'pointer']);
        var skRepl = new NativeCallback(function (self, btn, mi) {
          if (!on('stampskip')) { skOrig(self, btn, mi); return; }
          try {
            var p = new I.Object(self), ms = p.field('_movieScreen').value;
            ms.method('SetSeekPosition', 1).overload('System.Single').bind(ms).invoke(0.985);
            var b = p.field('_skipButton').value, sd = b.class.tryMethod('SetDead', 2);
            if (sd) sd.bind(b).invoke(true, false); else b.method('SetDead', 1).invoke(true);
            log('stamp sheet movie - skipped to the end');
          } catch (e) { log('! stamp skip: ' + e + ' - game skip used'); skOrig(self, btn, mi); }
        }, 'void', ['pointer', 'pointer', 'pointer']);
        globalThis.__ffecStampSkipKeep = skRepl;
        HOOK.replace(skAt, skRepl);
        // draw standoff
        var drawScene = false, gsb = ACS.class('Command.OutGame.Gacha.GachaSceneBehaviour');
        HOOK.attach(gsb.method('OnBeginExecute', 1).virtualAddress, { onEnter: function () { drawScene = true; } });
        HOOK.attach(gsb.method('OnBeginCleanup', 1).virtualAddress, { onEnter: function () { drawScene = false; } });
        var spb = I.domain.assembly('Assembly-CSharp').image.class('Command.PlayableSpeedBehaviour'), seenSp = {};
        HOOK.attach(spb.method('ProcessFrame', 3).virtualAddress, { onEnter: function (a) {
          if (!drawScene || !on('introautotap')) return;
          var k = a[0].toString(), st = seenSp[k];
          try {
            if (st && (st.done || st.slowAt < 0)) return;
            var beh = new I.Object(a[0]), dir = beh.field('_director').value;
            if (!dir || dir.isNull()) return;
            var now = Number(dir.method('get_time', 0).invoke());
            if (!st) {
              var slowAt = -1, keys = beh.field('_speed').value.method('get_keys', 0).invoke();
              for (var i = 0; i < keys.length; i++) { var kf = keys.get(i), t = Number(kf.field('m_Time').value), v = Number(kf.field('m_Value').value); if (slowAt < 0 && v < 0.5) slowAt = t; }
              st = seenSp[k] = { start: now, slowAt: slowAt, done: false };
              log('introautotap: slow-motion section at ' + now.toFixed(2) + ', slows at +' + slowAt.toFixed(2));
            }
            if (st.slowAt >= 0 && now - st.start >= st.slowAt) { a[0].add(0x30).writeU8(1); st.done = true; log('introautotap: standoff "Tap" at ' + now.toFixed(2)); }
          } catch (e) { log('! introautotap: ' + e); seenSp[k] = { done: true }; }
        } });
        HOOK.attach(spb.method('OnPlayableCreate', 1).virtualAddress, { onEnter: function (a) { delete seenSp[a[0].toString()]; } });
        // faster menus
        var MENU_X = 2, sped = 0, menuLogs = 0;
        function onPlay(p, loopArg) {
          try {
            var cur = p.add(0x18).readFloat(), loop = (loopArg !== null && (loopArg.toUInt32() & 255) !== 0) || p.add(0x4A).readU8() !== 0;
            if (!on('menuspeed') || inBattle || loop) { if (cur === MENU_X) p.add(0x18).writeFloat(1); return; }
            if (cur !== 1 && cur !== MENU_X) return;
            p.add(0x18).writeFloat(MENU_X);
            if (sped++ < 3 || (sped % 200 === 0 && menuLogs++ < 10)) log('menuspeed: ' + sped + ' menu animations at ' + MENU_X + 'x');
          } catch (e) { log('! menuspeed: ' + e); }
        }
        ACS.class('Command.Tween.TweenAnimator').methods.filter(function (m) { return m.name === 'Play' || m.name === 'Resume'; }).forEach(function (m) {
          var li = (m.name === 'Play' && m.parameterCount === 3) || (m.name === 'Resume' && m.parameterCount === 2) ? 2 : -1;
          HOOK.attach(m.virtualAddress, { onEnter: function (a) { onPlay(a[0], li > 0 ? a[li] : null); } });
        });
        log('ready (battleautoskip ' + on('battleautoskip') + ', intro ' + on('intro') + ', stampskip ' + on('stampskip') + ', introautotap ' + on('introautotap') + ', menuspeed ' + on('menuspeed') + ')');
      } catch (e) { log('NOT installed: ' + e); }
    })();
    // ============ draw options (ffec-core.js "drawskipall" / "drawautotap" / "stampautotap", all off by default as on PC)
    //  - drawskipall: GachaSceneBehaviour.<PlaySequenceAsync>d__21.MoveNext clears _skipFlag (+0x70) at a new weapon and
    //    jumps past its "skip?" test (iOS 0x2db464 strb wzr,[x20,#0x70]; 0x2db468 b 0x2db474). PC NOPs the clear; on ARM
    //    0x2db464 becomes "b 0x2db46c" (the test) - one instruction, put back when the switch is off.
    //  - drawautotap: a draw's "Tap" (PlayableWaitForTapBehaviour) is pressed 350 ms after it waits (and again 1.5 s later):
    //    its handler closure <>c__DisplayClass4_0 is caught where ProcessFrame allocates it (0x71ea40, x0; <>4__this
    //    +0x18) and <ProcessFrame>b__0(Unit) (0x71ed74) is called with it. "Tap to skip" (PlayableTapToSkipBehaviour,
    //    closure <>c__DisplayClass6_0 caught at 0x71e15c, <>4__this +0x10) is pressed through <SetEvent>b__0 (0x71e29c),
    //    except in the draw intro's own director (GachaCutsceneMainBase._playableDirector).
    //  - stampautotap: 350 ms after the stamp sheet enables its tap area (SetTapDead(false)) the sheet is closed with
    //    ModalBase<Unit>.Cancel - its result is Unit either way, as a tap gives.
    (function () {
      var log = logger('draws');
      try {
        var B = Process.getModuleByName('UnityFramework').base, n = 0;
        // skip-all
        var SITE = B.add(0x2db464), ORIG = 0x3901C29F, JUMP = 0x14000002, patched = null;
        var now0 = SITE.readU32();
        if (now0 !== ORIG && now0 !== JUMP) throw new Error('unexpected instruction 0x' + now0.toString(16) + ' at the skip flag clear');
        patched = now0 === JUMP;
        function applySkipAll() {
          var want = !!on('drawskipall'); if (want === patched) return;
          Memory.patchCode(SITE, 4, function (c) { c.writeU32(want ? JUMP : ORIG); });
          patched = want; log('drawskipall: ' + (want ? "on - the draw's skip button skips new weapons too" : 'off - new weapons play again'));
        }
        applySkipAll(); setInterval(applySkipAll, 1000);
        // draw scene + intro director
        var drawScene = false, introDir = '', gsb = ACS.class('Command.OutGame.Gacha.GachaSceneBehaviour'), scene = null;
        HOOK.attach(gsb.method('OnBeginExecute', 1).virtualAddress, { onEnter: function (a) { drawScene = true; scene = a[0]; } });
        // 11-26 (owner): auto-tap presses the draw's own skip first - its button only sets _skipFlag (+0x70, <SetSkipButtonAction>
        // b__25_0) - so only what the game won't skip (a new weapon clears the flag) is tapped through; set again at every tap
        function gameSkip() { try { if (scene && !scene.isNull() && !scene.add(0x70).readU8()) { scene.add(0x70).writeU8(1); return true; } } catch (e) {} return false; }
        HOOK.attach(gsb.method('OnBeginCleanup', 1).virtualAddress, { onEnter: function () { drawScene = false; } });
        HOOK.attach(ACS.class('Command.OutGame.Gacha.GachaCutsceneMainBase').method('Setup', 1).virtualAddress, { onEnter: function (a) {
          try { introDir = new I.Object(a[0]).field('_playableDirector').value.handle.toString(); } catch (e) { introDir = ''; }
        } });
        function clsName(o) { try { return o.readPointer().add(0x10).readPointer().readUtf8String(); } catch (e) { return ''; } }
        // "Tap"
        var tapFn = new NativeFunction(B.add(0x71ed74), 'void', ['pointer', 'uint8', 'pointer']);
        var tapClos = [], waits = {};
        HOOK.attach(B.add(0x71ea40), function () { var c = this.context.x0; if (!c.isNull() && clsName(c).indexOf('DisplayClass4_0') >= 0) { tapClos.push(c); if (tapClos.length > 32) tapClos.shift(); } });
        function closureFor(beh, list, off) { for (var i = list.length - 1; i >= 0; i--) try { if (list[i].add(off).readPointer().equals(beh)) return list[i]; } catch (e) {} return null; }
        function tapLater(k, i) {
          setTimeout(function () { I.perform(function () {
            if (!waits[k] || !on('drawautotap') || !drawScene) return;
            try { var sk = gameSkip(), c = closureFor(ptr(k), tapClos, 0x18); if (c) tapFn(c, 0, NULL); if (n++ < 40) log('drawautotap: ' + (sk ? "game's skip pressed, " : '') + '"Tap" ' + (c ? 'pressed' : 'handler not caught') + ' (' + i + ')'); }
            catch (e) { log('! drawautotap: ' + e); }
            if (i < 2) tapLater(k, i + 1);
          }); }, i === 1 ? 350 : 1500);
        }
        var wft = I.domain.assembly('Assembly-CSharp').image.class('Command.PlayableWaitForTapBehaviour');
        HOOK.attach(wft.method('ProcessFrame', 3).virtualAddress, { onEnter: function (a) {
          if (!on('drawautotap') || !drawScene) return;
          var k = a[0].toString(); if (waits[k]) return; waits[k] = Date.now(); tapLater(k, 1);
        } });
        HOOK.attach(wft.method('OnPlayableDestroy', 1).virtualAddress, { onEnter: function (a) { delete waits[a[0].toString()]; } });
        // "Tap to skip"
        var skipFn = new NativeFunction(B.add(0x71e29c), 'void', ['pointer', 'uint8', 'pointer']);
        HOOK.attach(B.add(0x71e15c), function () {
          var c = this.context.x0; if (c.isNull() || !on('drawautotap') || !drawScene || clsName(c).indexOf('DisplayClass6_0') < 0) return;
          setTimeout(function () { I.perform(function () {
            if (!on('drawautotap') || !drawScene) return;
            try {
              var beh = c.add(0x10).readPointer(); if (beh.isNull()) return;
              gameSkip();
              var dir = new I.Object(beh).field('_director').value;
              if (dir && dir.handle.toString() === introDir) return;
              var dn = ''; try { dn = String(dir.method('get_gameObject', 0).invoke().method('get_name', 0).invoke().content); } catch (e) {}
              skipFn(c, 0, NULL);
              if (n++ < 40) log('drawautotap: "tap to skip" pressed in ' + dn);
            } catch (e) { log('! drawautotap skip: ' + e); }
          }); }, 350);
        });
        // stamp sheet
        var ssm = ACS.class('Command.OutGame.Gacha.GachaStampSheetModalPresenter'), sheets = {};
        HOOK.attach(ssm.method('OnDestroy', 0).virtualAddress, { onEnter: function (a) { delete sheets[a[0].toString()]; } });
        HOOK.attach(ssm.method('SetTapDead', 1).virtualAddress, { onEnter: function (a) {
          if ((a[1].toUInt32() & 255) !== 0 || !on('stampautotap')) return;
          var me = a[0]; sheets[me.toString()] = 1;
          setTimeout(function () { I.perform(function () {
            if (!sheets[me.toString()] || !on('stampautotap')) return;
            try { var o = new I.Object(me); if (o.method('get_IsClosed', 0).invoke()) return; o.method('Cancel', 0).invoke(); log('stampautotap: stamp sheet closed (as a tap)'); }
            catch (e) { log('! stampautotap: ' + e); }
          }); }, 350);
        } });
        log('ready (drawskipall ' + on('drawskipall') + ', drawautotap ' + on('drawautotap') + ', stampautotap ' + on('stampautotap') + ')');
      } catch (e) { log('NOT installed: ' + e); }
    })();
  });
})();
