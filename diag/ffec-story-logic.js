/* Story mods: iOS port of Android's story_scenes.js + story_extras.js (Reunion's Story > Scenes, Story Battles and
 * Story Screen switches). All off unless switched on in the Mods tab (ffec-features.json; live via ffecOnFlag).
 *  text          Command.Novel.TextTyper: type speed, default speed and new-line wait divided by 3 (by 30 while battle
 *                dialogue is being advanced by storyskip), applied at each Play/PlayAsync/SetText. (Android also hooks the
 *                three setters; on iOS they are 8-byte functions, too small to hook safely.)
 *  storyskip     DungeonSystem.Update in a story dungeon (types 1/-2/-3) with the game's skip allowed: once the scene has
 *                started and its SKIP button can be pressed, presses it the game's way (SetStorySkip(true) +
 *                DungeonLuaPlayer.Skip(); a movie is stopped). Battle dialogue is advanced line by line in solo fights.
 *  storychoice   0.5 s after a story choice window opens, one of its usable choices is tapped at random.
 *  storyretry    "retry" | "quit" | else ask: after losing a story battle the "Retry?" box answers by itself.
 *  dungeonspeed  DungeonSystem.EnableChangeMoveSpeed answers true in a story dungeon while the player has the controls;
 *                the pause menu's Options there gets the Dungeon tab.
 *  chapternames  the Story screen's chapter dropdown shows "N  ◆  <chapter name>".
 *  storyheading  the Story screen's heading shows the selected title's name instead of "Story".
 * RVAs/offsets from il2cppdumper/out/dump.cs (+ il2cpp.h); generic singletons (SharedMonoBehaviour<T>.Instance) and
 * LuaPlayer<T> members through ffecR reflection (the runtime supplies their MethodInfo). Logs [story] to
 * Documents/ffec/ffec-story.log. Assumes makeIl2 + __MAP + ffecR above. */
(function story() {
  if (!Process.findModuleByName('UnityFramework') || !globalThis.ffecR) { setTimeout(story, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, R = globalThis.ffecR, P = 'pointer';
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), P, [P]); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-story.log';
  var nlog = 0;
  function tlog(s) { if (nlog++ > 600) return; try { send('[story] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }

  // ---- switches (all off unless set; storyretry is a string) ----
  var KEYS = ['text', 'storyskip', 'storychoice', 'storyretry', 'dungeonspeed', 'chapternames', 'storyheading'], ON = {};
  (function () { var j = {}; try { j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); } catch (e) {} KEYS.forEach(function (k) { ON[k] = j[k]; }); })();
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (KEYS.indexOf(k) >= 0 && ON[k] !== v) { ON[k] = v; tlog(k + ' -> ' + v); } };
  function on(k) { return ON[k] === true; }
  function retryChoice() { var v = ON.storyretry; return v === 'retry' || v === 'quit' ? v : ''; }
  function isStory(t) { return t === 1 || t === -2 || t === -3; }

  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
  function ok(p) { return !!p && !p.isNull(); }
  var TABLE = base.add(0xc2924e8).readPointer();
  function klassOf(idx) { return TABLE.add(idx * 8).readPointer(); }
  var F = {
    alive: nf(0x70664ec, 'bool', [P, P]),                    // UnityEngine.Object.op_Implicit        static
    actEn: nf(0x7060a20, 'bool', [P, P]),                    // Behaviour.get_isActiveAndEnabled
    btnEnabled: nf(0x8f0080, 'bool', [P, P]),                // SingleTapButton.get_IsEnabled
    btnLocked: nf(0x8f0098, 'bool', [P, P]),                 // SingleTapButton.get_IsLocked
    down: nf(0x8f264c, 'void', [P, P, P]), up: nf(0x8f2738, 'void', [P, P, P]),   // SingleTapButton.OnPointerDown / OnPointerUp
    click: nf(0x8f27fc, 'void', [P, P, P]),                  // SingleTapButton.OnPointerClick(PointerEventData)
    goOf: nf(0x7060b10, P, [P, P]), setPress: nf(0x72b1cdc, 'void', [P, P, P]),   // Component.get_gameObject, PointerEventData.set_pointerPress
    esCurrent: nf(0x72b238c, P, [P]),                        // EventSystem.get_current               static
    pedCtor: nf(0x72b1b6c, 'void', [P, P, P]),               // PointerEventData..ctor(EventSystem)
    uninit: nf(0x742caf8, P, [P, P]),                        // FormatterServices.GetUninitializedObject static
    setStorySkip: nf(0xb4f050, 'void', [P, 'bool', P]),      // DungeonSystem.SetStorySkip(bool)
    movieExec: nf(0x1edfeac, 'bool', [P, P]), movieStop: nf(0x1ee0460, 'void', [P, P]),
    skipBtn: nf(0xbc270c, P, [P, P]),                        // MenuButtonView.get_StorySkipButton
    stbActive: nf(0xbecfd4, 'bool', [P, P]), stbTarget: nf(0xbecfbc, P, [P, P]),   // SelectionTalkButton
    btalkTap: nf(0xf3c978, 'void', [P, P, P]),               // BattleScreenTalkPrinterManager.<AwakeInternal>b__7_0
    ddLabel: nf(0x14776ec, P, [P, P]), ddGetOL: nf(0x1477690, P, [P, P]), ddSetOL: nf(0x14776fc, 'void', [P, P, P]),
    ddRefresh: nf(0x147871c, 'void', [P, P])                 // DropdownPresenter.RefreshOption
  };
  function alive(o) { return ok(o) && !!F.alive(o, NULL); }
  function rstr(p) { if (!ok(p)) return null; try { var n = p.add(0x10).readS32(); if (n < 0 || n > 4096) return null; return p.add(0x14).readUtf16String(n); } catch (e) { return null; } }
  var toStr = null, concat = null;
  function sstr(j) {
    if (!toStr) { var il2 = makeIl2(base, __MAP); toStr = il2.cls('System.Char').method('ToString', 0).fn(); concat = new NativeFunction(il2.cls('System.String').method('Concat', 2).addr, P, [P, P, P]); }
    var o = null; for (var i = 0; i < j.length; i++) { var c = Memory.alloc(2); c.writeU16(j.charCodeAt(i)); var one = toStr(c, NULL); o = o ? concat(o, one, NULL) : one; } return o;
  }
  function kname(o) { try { return o.readPointer().add(0x10).readPointer().readUtf8String(); } catch (e) { return '?'; } }
  function list(l) { var out = []; if (!ok(l)) return out; var items = l.add(0x10).readPointer(), n = l.add(0x18).readS32(); for (var i = 0; i < n && i < 512; i++) out.push(items.add(0x20 + i * 8).readPointer()); return out; }

  // ---- generic singletons: SharedMonoBehaviour<T>.get_Instance, found on T itself (static | flatten hierarchy) ----
  function singleton(tn) {
    var fn = null;
    return function () {
      if (!fn) { var m = R.method(tn, 'get_Instance', R.BF.StatAll | 64); var call = new NativeFunction(m.fp, P, [P]); fn = function () { return call(m.mi); }; }
      var o = fn(); return alive(o) ? o : null;
    };
  }
  // an interface/inherited getter on an object, through its runtime type (cached per class)
  var vc = {};
  function vcall(obj, name, ret) {
    var k = obj.readPointer().toString() + ':' + name, c = vc[k];
    if (!c) c = vc[k] = R.method(R.typeOf(obj), name, R.BF.InstAll, { ret: ret || P, args: [] });
    return c.call(obj);
  }

  // ---- main-thread delays (the CanvasUpdateRegistry.PerformUpdate pump) ----
  var q = [];
  function later(ms, fn) { q.push({ at: Date.now() + ms, fn: fn }); }
  HOOK.attach(base.add(0x7149f60), { onEnter: function () {
    if (!q.length) return;
    var now = Date.now(), due = q.filter(function (x) { return x.at <= now; }); if (!due.length) return;
    q = q.filter(function (x) { return x.at > now; });
    due.forEach(function (x) { try { x.fn(); } catch (e) { tlog('! later: ' + e); } });
  } });

  // ---- a button's tap, the game's way: a finger's whole sequence (down, up, click) with one PointerEventData.
// Click alone is ignored: the button only counts a click for a pointer it saw go down (IsTapValid(pointerId)).
  var pedType = null;
  globalThis.ffecTap = function (b) {
    if (!pedType) pedType = R.type('UnityEngine.EventSystems.PointerEventData, UnityEngine.UI');
    var ped = F.uninit(pedType, NULL); if (!ok(ped)) throw new Error('no PointerEventData');
    F.pedCtor(ped, F.esCurrent(NULL), NULL);
    ped.add(0xfc).writeS32(0); ped.add(0x144).writeS32(0); ped.add(0xf8).writeU8(1);   // pointerId 0 (first touch), left button, eligibleForClick
    F.setPress(ped, F.goOf(b, NULL), NULL);
    F.down(b, ped, NULL); F.up(b, ped, NULL); F.click(b, ped, NULL);
  };

  // ================= text =================
  var TEXT_X = 3, btalkUntil = 0, ttLast = 0;
  function tdiv() { return btalkUntil > Date.now() ? 30 : on('text') ? TEXT_X : 1; }
  try {
    var TTF = [0x30, 0x2c, 0x34], trec = {};                // _typeSpeed, _defaultTypeSpeed, _newLineWaitSec
    var ensure = function (o) {
      var k = o.toString(), r = trec[k] || (trec[k] = {}), d = tdiv();
      TTF.forEach(function (off) {
        var v = o.add(off).readFloat(), e = r[off];
        if (!e || Math.abs(v - e[0] / e[1]) > 1e-6) e = r[off] = [v, 1];      // set by the game since: its new value
        if (e[1] !== d) { o.add(off).writeFloat(e[0] / d); e[1] = d; }
      });
    };
    [0xf7fedc, 0xf7fdb0, 0xf7ff7c].forEach(function (rva) {                    // Play, PlayAsync, SetText
      HOOK.attach(base.add(rva), { onEnter: function (a) { if (!ttLast) tlog('text: first TextTyper line (text ' + on('text') + ')'); ttLast = Date.now(); try { if (ok(a[0])) ensure(a[0]); } catch (e) { tlog('! text: ' + e); } } });
    });
    tlog('text: TextTyper hooks installed');
  } catch (e) { tlog('! text hooks: ' + e); }

  // ================= storyskip (dungeon scenes) =================
  var O_TYPE = 0xd4;                                         // DungeonSystem.<DungeonType>k__BackingField
  var getDsys = singleton('Command.Dungeon.DungeonSystem');
  try {
    var getHud = singleton('Command.Dungeon.HUD'), getMovie = singleton('Command.MoviePlayer'), getPlayer = singleton('Command.Lua.Dungeon.DungeonLuaPlayer');
    var LP = null;
    var lp = function () {
      if (!LP) { var T = 'Command.Lua.Dungeon.DungeonLuaPlayer'; LP = { exec: R.method(T, 'get_IsExecuting', R.BF.InstAll, { ret: 'bool', args: [] }),
        name: R.method(T, 'get_CurrentAssetName', R.BF.InstAll, { ret: P, args: [] }), idx: R.method(T, 'get_CurrentExecuteIndex', R.BF.InstAll, { ret: 'int', args: [] }),
        skip: R.method(T, 'Skip', R.BF.InstAll, { ret: 'bool', args: [] }) }; }
      return LP;
    };
    var SS_DELAY_MS = 400, SS_RETRY_MS = 250, SS_STEP_MS = 1700;
    var ssSince = 0, ssLast = 0, ssDone = '', ssWhy = '', ssErrs = 0, ssKey = '', ssKeyAt = 0;
    var note = function (s) { if (s !== ssWhy) { ssWhy = s; tlog('storyskip: ' + s); } };
    var attempt = function (s) {
      var hud = getHud();
      if (!hud) return note('waiting: no dungeon HUD');
      if (hud.add(0xb0).readU8()) return note('waiting: a menu is open');                      // _isOpenModal
      var pres = hud.add(0x38).readPointer();                                                   // _menuButtonPresenter
      if (!alive(pres)) return note('waiting: no menu buttons');
      var view = pres.add(0x18).readPointer();                                                  // _view
      if (!alive(view)) return note('waiting: no menu buttons view');
      if (!view.add(0x91).readU8()) return note('not offered: the story buttons are hidden');   // IsDisplayStoryButtons
      var mv = getMovie();
      if (mv && F.movieExec(mv, NULL)) {
        F.setStorySkip(s, 1, NULL); F.movieStop(mv, NULL);
        ssWhy = ''; tlog('storyskip: movie stopped');
        return;
      }
      var p = getPlayer();
      if (!p) return note('waiting: no scene player');
      var L = lp(), key = (rstr(L.name.call(p)) || '?') + ' #' + L.idx.call(p);
      if (key === ssDone) return;
      if (!L.exec.call(p)) return note('waiting: ' + key + ' is not running');
      var now = Date.now();
      if (key !== ssKey) { ssKey = key; ssKeyAt = now; }
      var btn = F.skipBtn(view, NULL);
      if (!alive(btn) || !F.actEn(btn, NULL) || !F.btnEnabled(btn, NULL)) return note('waiting: ' + key + ' - the SKIP button cannot be pressed yet');
      if (ttLast < ssKeyAt && now - ssKeyAt < SS_STEP_MS) return note('waiting: ' + key + ' has not started (no text yet)');
      F.setStorySkip(s, 1, NULL);
      if (!L.skip.call(p)) return note(key + ': the game refused the skip');
      ssWhy = ''; ssDone = key;
      tlog('storyskip: ' + key + ' skipped (' + (now - ssKeyAt) + ' ms into the step, text ' + (ttLast >= ssKeyAt ? 'seen' : 'never') + ')');
    };
    HOOK.attach(base.add(0xb4fee0), { onEnter: function (a) {                                   // DungeonSystem.Update
      if (!on('storyskip')) { ssSince = 0; return; }
      try {
        var s = a[0], t = s.add(O_TYPE).readS32();
        if (!isStory(t)) { ssSince = 0; return; }
        var rp = s.add(0xc0).readPointer();                                                     // _enableSkip
        if (!ok(rp)) { ssSince = 0; return; }
        if (rp.add(0x10).readU8() === 0) { ssSince = 0; ssDone = ''; ssWhy = ''; return; }      // ReactiveProperty<bool>.value
        var now = Date.now();
        if (!ssSince) ssSince = now;
        if (now - ssSince < SS_DELAY_MS || now - ssLast < SS_RETRY_MS) return;
        ssLast = now;
        attempt(s);
      } catch (e) { if (ssErrs++ < 5) tlog('! storyskip: ' + (e.stack || e)); }
    } });
    tlog('storyskip: hooks installed');
  } catch (e) { tlog('! storyskip hooks: ' + e); }

  // ================= storychoice =================
  try {
    var SEL_DELAY_MS = 500, selWin = '', selAt = 0, STB = null;
    HOOK.attach(base.add(0xbf04c8), { onEnter: function (a) { selWin = a[0].toString(); selAt = Date.now(); } });   // <SelectionObservable>b__17_0
    HOOK.attach(base.add(0xbf0474), { onEnter: function (a) {                                    // SelectionTalkWindow.Update
      if (!selWin || a[0].toString() !== selWin || Date.now() - selAt < SEL_DELAY_MS) return;
      selWin = '';
      if (!on('storychoice')) return;
      try {
        var d = getDsys();
        if (!d || !isStory(d.add(O_TYPE).readS32())) return;
        var arr = a[0].add(0x60).readPointer();                                                 // _buttonInstances
        if (!ok(arr)) return;
        if (!STB) STB = klassOf(13383);                                                         // SelectionTalkButton
        var n = arr.add(0x18).readU32(), good = [];
        for (var i = 0; i < n; i++) {
          var b = arr.add(0x20 + i * 8).readPointer();
          if (!alive(b) || !F.stbActive(b, NULL)) continue;
          if (!b.readPointer().equals(STB)) { tlog('storychoice: choice window has another kind of button - left to the player'); return; }
          var tb = F.stbTarget(b, NULL);
          if (!alive(tb) || F.btnLocked(tb, NULL) || !F.btnEnabled(tb, NULL)) continue;
          good.push(tb);
        }
        if (!good.length) { tlog('storychoice: choice window with no usable choice - left to the player'); return; }
        var k = Math.floor(Math.random() * good.length);
        globalThis.ffecTap(good[k]);
        tlog('storychoice: choice ' + (k + 1) + ' of ' + good.length + ' picked at random');
      } catch (e) { tlog('! storychoice: ' + (e.stack || e)); }
    } });
    tlog('storychoice: hooks installed');
  } catch (e) { tlog('! storychoice hooks: ' + e); }

  // ================= storyskip: battle dialogue, solo fights only =================
  try {
    var BTALK_FIRST_MS = 60, BTALK_RETRY_MS = 120, BTALK_TRIES = 25, BTALK_ARM_TRIES = 6, BTALK_FAST_MS = 8000;
    var skipper = false;
    HOOK.attach(base.add(0xfbb548), { onEnter: function () { skipper = true; } });              // CutsceneSkipperPresenter.Awake
    HOOK.attach(base.add(0xfbb6bc), { onEnter: function () { skipper = false; } });             // .OnDestroy
    var solo = function () { try { return typeof globalThis.ffecRealSolo !== 'function' || globalThis.ffecRealSolo(); } catch (e) { return false; } };
    var bOn = function () { return on('storyskip') && solo(); };
    var bmgr = null, bgen = 0, bline = 0, noSkip = 0;
    var waiting = function () { var rp = bmgr.add(0x68).readPointer(); return ok(rp) && rp.add(0x10).readU8() !== 0; };   // _waitInput.value
    var step = function (gen, n, tapped) {
      later(n === 0 ? BTALK_FIRST_MS : BTALK_RETRY_MS, function () {
        if (gen !== bgen || !bmgr) return;
        try {
          if (!skipper || !bOn() || !alive(bmgr)) return;
          if (!waiting()) {
            if (!tapped && n < BTALK_ARM_TRIES) return step(gen, n + 1, false);
            if (!tapped) tlog('storyskip: battle dialogue line ' + bline + ' never waited - nothing sent');
            return;
          }
          if (n >= BTALK_TRIES) return tlog('storyskip: battle dialogue line ' + bline + ' still waiting after ' + BTALK_TRIES + ' tries - left to the player');
          btalkUntil = Date.now() + BTALK_FAST_MS;
          F.btalkTap(bmgr, NULL, NULL);
          if (!tapped && bline <= 3) tlog('storyskip: battle dialogue line ' + bline + ' waiting - tapped (check ' + n + ')');
          step(gen, n + 1, true);
        } catch (e) { tlog('! battle dialogue tap: ' + e); }
      });
    };
    [[0xf3bf48, 'mid-battle'], [0xf2d724, 'wave start/end']].forEach(function (mw) {          // PlayTalkAsync, PlayTimingTalkAsync
      HOOK.attach(base.add(mw[0]), { onEnter: function (a) {
        if (!bOn()) return;
        bmgr = a[0]; bline = 0; btalkUntil = Date.now() + BTALK_FAST_MS; tlog('storyskip: battle dialogue (' + mw[1] + ') - advancing by itself');
      } });
    });
    HOOK.attach(base.add(0xf3da98), { onEnter: function (a) {                                   // <>c__DisplayClass4_0.<TalkAsync>b__1
      if (!bOn()) return;
      if (!skipper) { if (noSkip++ < 3) tlog('storyskip: battle dialogue line - no cutscene skipper in this fight, left to the player'); return; }
      try {
        if (!bmgr) bmgr = a[0].add(0x10).readPointer();                                         // <>4__this
        bline++; bgen++; btalkUntil = Date.now() + BTALK_FAST_MS;
        step(bgen, 0, false);
      } catch (e) { tlog('! battle dialogue line: ' + e); }
    } });
    tlog('storyskip: battle dialogue hooks installed');
  } catch (e) { tlog('! storyskip battle dialogue hooks: ' + e); }

  // ================= storyretry =================
  try {
    var ARM_MS = 30000, FIRST_MS = 500, STEP_MS = 250, TRIES = 20, armedAt = 0, armedBy = '', fails = 0, isClosed = null;
    var closed = function (p) {
      if (!isClosed) isClosed = R.method(R.typeFromClass(klassOf(10456)), 'get_IsClosed', R.BF.InstAll, { ret: 'bool', args: [] });
      return !!isClosed.call(p);
    };
    var rstep = function (p, what, n) {
      later(n === 0 ? FIRST_MS : STEP_MS, function () {
        try {
          if (!alive(p) || closed(p)) { tlog('storyretry: defeated in a story battle - ' + what + ' pressed'); return; }
          if (n >= TRIES) { tlog('storyretry: box still open after ' + TRIES + ' tries - left to the player'); return; }
          var v = p.add(0x78).readPointer();                                                    // _simpleModalView
          if (alive(v)) { var b = v.add(what === 'Retry' ? 0x28 : 0x20).readPointer(); if (alive(b)) globalThis.ffecTap(b); }   // _positiveButton / _negativeButton
          rstep(p, what, n + 1);
        } catch (e) { if (fails++ < 8) tlog('storyretry: press failed: ' + (e.stack || e)); }
      });
    };
    [[0xad4018, 'DungeonTypeStoryBehaviour'], [0xac3fac, 'DungeonTypeEventStoryBehaviour'], [0xab5e14, 'DungeonTypeCharacterStoryBehaviour']].forEach(function (g) {
      HOOK.attach(base.add(g[0]), { onEnter: function () { tlog('storyretry: ' + g[1] + '.GameOverAsync (setting ' + (retryChoice() || 'ask') + ')'); if (retryChoice()) { armedAt = Date.now(); armedBy = g[1]; tlog('storyretry: ' + g[1] + ' game over - armed'); } } });
    });
    [0x7a16c8, 0x7a179c, 0x7a1864, 0x7a193c, 0x7a19d8].forEach(function (rva) {                 // SimpleModalPresenter.Setup* (title, description, ...)
      HOOK.attach(base.add(rva), { onEnter: function (a) {
        if (!armedAt || Date.now() - armedAt > ARM_MS) return;
        var c = retryChoice(); if (!c) return;
        armedAt = 0;
        try {
          var d = (rstr(a[2]) || '').replace(/\s+/g, ' ').substr(0, 60);
          tlog('storyretry: ' + armedBy + ' battle lost (box: ' + d + ') -> ' + c);
          rstep(a[0], c === 'retry' ? 'Retry' : 'Quit', 0);
        } catch (e) { if (fails++ < 8) tlog('storyretry: box hook failed: ' + e); }
      } });
    });
    tlog('storyretry: hooks installed');
  } catch (e) { tlog('! storyretry hooks: ' + e); }

  // ================= dungeonspeed =================
  var lastStoryAt = 0;
  try {
    var ctl = false, ctlAt = 0;
    HOOK.attach(base.add(0xbb7dc4), { onLeave: function (r) { ctl = (r.toInt32() & 0xff) !== 0; ctlAt = Date.now(); } });   // InputController.get_CharacterControlEnable
    var NAMES = { '1': 'story', '-2': 'event story', '-3': 'character story' }, lastType = null, lastAt = 0, lastWhy = '', whyLogs = 0;
    var why = function (w) { if (w === lastWhy) return; lastWhy = w; if (whyLogs++ < 200) tlog('dungeonspeed: ' + w); };
    HOOK.attach(base.add(0xb4a900), {                                                           // DungeonSystem.EnableChangeMoveSpeed
      onEnter: function (a) { this.s = a[0]; },
      onLeave: function (r) {
        var t; try { t = this.s.add(O_TYPE).readS32(); } catch (e) { return; }
        if (!isStory(t)) return;
        lastStoryAt = Date.now();
        if ((r.toInt32() & 0xff) !== 0 || !on('dungeonspeed')) return;
        try {
          var ig = this.s.add(0x88).readPointer();                                              // _ignoreChangeMoveSpeed
          if (!ok(ig)) return;
          if (ig.add(0x10).readU8() !== 0) return why('x1: the game\'s ignore flag is set (map change)');
          if (!ctl) return why('x1: controls off (scripted scene)');
          if (Date.now() - ctlAt > 1000) return why('x1: controls answer stale');
          why('applied');
          r.replace(ptr(1));
          var now = Date.now();
          if (t !== lastType || now - lastAt > 600000) { lastType = t; lastAt = now; tlog('dungeonspeed: ' + NAMES[String(t)] + ' dungeon: using the Dungeon Movement Speed setting'); }
        } catch (e) { tlog('dungeonspeed: check failed: ' + e); }
      }
    });
    tlog('dungeonspeed: hooks installed');
  } catch (e) { tlog('! dungeonspeed hooks: ' + e); }
  // the pause menu's Options in a story dungeon (OptionType StoryDungeon 20 / Drama 23) has no Dungeon tab (16): add it
  try {
    var TAB_DUNGEON = 16, ctType = null;
    HOOK.attach(base.add(0x1704f9c), { onEnter: function (a) {                                  // OptionModalPresenter.SetupOption(set, type, param)
      var ot = a[2].toInt32();
      if ((ot !== 20 && ot !== 23) || Date.now() - lastStoryAt > 5000 || !on('dungeonspeed')) return;
      try {
        var set = a[1]; if (!ok(set)) return;
        var old = set.add(0x28).readPointer(); if (!ok(old)) return;                            // optionContentTypes
        var n = old.add(0x18).readU32(), types = [];
        for (var i = 0; i < n; i++) types.push(old.add(0x20 + 4 * i).readS32());
        if (types.indexOf(TAB_DUNGEON) >= 0) return;
        var at = types.indexOf(2); if (at < 0) at = types.indexOf(1); at = at < 0 ? types.length : at + 1;
        types.splice(at, 0, TAB_DUNGEON);
        if (!ctType) ctType = R.type('Command.OutGame.Option.OptionContentType');
        var arr = R.array(ctType, types.length); if (!ok(arr)) return;
        for (var j = 0; j < types.length; j++) arr.add(0x20 + 4 * j).writeS32(types[j]);
        set.add(0x28).writePointer(arr);
        tlog('dungeonspeed: options (type ' + ot + '): tabs ' + JSON.stringify(types) + ' - Dungeon tab added');
      } catch (e) { tlog('dungeonspeed: options tab failed: ' + (e.stack || e)); }
    } });
    tlog('dungeonspeed: options tab hook installed');
  } catch (e) { tlog('! dungeonspeed options tab: ' + e); }

  // ================= chapternames =================
  var SSP = 4817, lastSSP = null, lastSSPAt = 0;                                            // StorySelectScreenPresenter
  function isSSP(p) { try { return ok(p) && p.readPointer().equals(klassOf(SSP)); } catch (e) { return false; } }
  try {
    var SEP = '   <size=60%>◆</size>   ', cfails = 0, clogs = 0, busy = false;
    var rename = function (p) {
      if (busy || !isSSP(p) || !on('chapternames')) return;
      busy = true;
      try {
        var sel = p.add(0x180).readPointer(); if (!ok(sel)) return;                             // _selectChapterInfo
        var tid = vcall(sel, 'get_StoryTitleId', 'int64').toString(), byOrder = {};
        list(p.add(0x170).readPointer()).forEach(function (c) {                                // _chapterInfos
          if (!ok(c) || vcall(c, 'get_StoryTitleId', 'int64').toString() !== tid) return;
          var o = vcall(c, 'get_OrderNo', 'int'), nm = rstr(vcall(c, 'get_StoryChapterName'));
          if (nm) byOrder[o] = o + SEP + nm;
        });
        var n = 0;
        list(p.add(0x240).readPointer()).forEach(function (md) {                               // _dropdownModels
          if (!ok(md)) return;
          var s = rstr(F.ddLabel(md, NULL)) || '', k = /(\d+)\s*$/.exec(s);
          if (!k || byOrder[Number(k[1])] === undefined) return;
          var want = byOrder[Number(k[1])];
          if (rstr(F.ddGetOL(md, NULL)) === want) return;
          F.ddSetOL(md, sstr(want), NULL); n++;
        });
        if (n) { var dp = p.add(0xc8).readPointer(); if (alive(dp)) F.ddRefresh(dp, NULL); }  // _dropdownPresenter
        if (n && clogs++ < 5) tlog('chapternames: title ' + tid + ': ' + n + ' labels renamed');
      } catch (e) { if (cfails++ < 8) tlog('chapternames: rename failed: ' + (e.stack || e)); } finally { busy = false; }
    };
    [0x18fe538, 0x18fda78, 0x19017c0].forEach(function (rva) {                                  // OnEnable, OnOpenComplete, <ChangeChapterAsync>b__8_0
      HOOK.attach(base.add(rva), { onEnter: function (a) { this.p = a[0]; if (isSSP(a[0])) { lastSSP = a[0]; lastSSPAt = Date.now(); } }, onLeave: function () { rename(this.p); } });
    });
    HOOK.attach(base.add(0x18fe5f8), { onEnter: function (a) { if (lastSSP && lastSSP.equals(a[0])) lastSSP = null; } });   // OnDisable
    [0x1477844, 0x14783ec, 0x147871c].forEach(function (rva) {                                  // DropdownPresenter.Setup, OpenOption, RefreshOption
      HOOK.attach(base.add(rva), { onEnter: function () { if (lastSSP) rename(lastSSP); } });
    });
    tlog('chapternames: hooks installed');
  } catch (e) { tlog('! chapternames hook: ' + e); }

  // ================= storyheading =================
  try {
    var hlogs = 0, hfails = 0, others = 0;
    HOOK.attach(base.add(0x18fd5e4), {                                                          // StorySelectScreenPresenter.get_HeaderTitle
      onEnter: function (a) { this.p = a[0]; },
      onLeave: function (ret) {
        if (!on('storyheading')) return;
        var pp = this.p;
        if (!isSSP(pp)) {
          var fresh = lastSSP && Date.now() - lastSSPAt < 15000 && isSSP(lastSSP);
          if (others++ < 6) tlog('storyheading: getter ran with ' + kname(pp) + ' (heading "' + (rstr(ret) || '') + '")' + (fresh ? ' - the open Story screen used' : ' - no Story screen open, left as is'));
          if (!fresh) return;
          pp = lastSSP;
        }
        try {
          var t = pp.add(0x178).readPointer(), nm = null;                                   // _selectStoryTitleInfo
          if (ok(t)) { var s = vcall(t, 'get_StoryTitleName'); nm = rstr(s); if (nm) ret.replace(s); }
          if (hlogs++ < 8) tlog('storyheading: selected title ' + (ok(t) ? 'set' : 'NOT SET yet') + (nm ? ', name "' + nm + '"' : ''));
        } catch (e) { if (hfails++ < 8) tlog('storyheading: failed: ' + (e.stack || e)); }
      }
    });
    tlog('storyheading: hook installed');
  } catch (e) { tlog('! storyheading hook: ' + e); }

  tlog('ready (text ' + on('text') + ', storyskip ' + on('storyskip') + ', storychoice ' + on('storychoice') + ', storyretry ' + (retryChoice() || 'ask') +
       ', dungeonspeed ' + on('dungeonspeed') + ', chapternames ' + on('chapternames') + ', storyheading ' + on('storyheading') + ')');
})();
