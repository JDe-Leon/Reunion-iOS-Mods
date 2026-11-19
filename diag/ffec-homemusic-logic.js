/* Home music box: iOS port of Android's home_music.js (tested there 11-18). A drop-up box in Home's bottom-right corner
 * picks the song for Home and every menu screen that shares it (cue "bgm_ff7_087"); Game default, Silence, or any of
 * 287 tracks in 11 sets (list: Ed's Reawakened tools/home_music.py). Approach of Ed's ffec-home-music, written anew.
 *  Audio  every play request of Command.CriBGMAudioSource for bgm_ff7_087 (as cue sheet or cue name) gets the pick. The
 *         Play overloads call each other: the inner call already carries the pick and still counts as the home song.
 *         Silence: CriWare.CriAtomSource volume (0x2dd5288; _volume @0x7C) held at 0 while the home song plays. A pick
 *         made while it plays switches at once (Play(layer, sheet, cue, CrossFade, 0.5, 0.5, null) from the pump).
 *         Not hooked (too small, forwarders): Play(layer, cue, bool) 0x150d764 and both PrepareAsync - their targets are.
 *  Box    the Story screen's chapter dropdown: its prefab is loaded at Home from Addressables (key
 *         "Screen/Story/pfb_out_game_screen_story_select") by calling the shared LoadAssetAsync<object> (0x372bf3c) with
 *         a LoadAssetAsync<GameObject> MethodInfo built through ffecR; the prefab is read from the returned operation
 *         (Result @0x10 once m_Status @0x1C is 1). Its dropdown is copied into
 *         a hidden DontDestroyOnLoad holder (its leftover list cells destroyed), and the box made from that copy under
 *         Home's ScreenCanvas, bottom right, DisplayType.Up. Shown only while Home is on its Top page
 *         (HomeContentState @0x13C == 1), checked 4 times a second from the PerformUpdate pump (a return from a deeper
 *         screen may skip Home's open calls). Kept objects are stamped with their class: a destroyed object's memory
 *         is reused (Android 11-18).
 * Option model fields written directly (its auto-property setters are ICF-folded on iOS): Label @0x10, Index @0x18,
 * IsSelected @0x1C, IsDisabled @0x28. ON unless "homemusic": false; the pick is "homemusictrack". Logs [homemusic] to
 * Documents/ffec/ffec-homemusic.log. Assumes makeIl2 + __MAP + ffecR above. */
(function homemusic() {
  if (!Process.findModuleByName('UnityFramework') || !globalThis.ffecR) { setTimeout(homemusic, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, R = globalThis.ffecR, P = 'pointer', il2 = makeIl2(base, __MAP);
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), P, [P]); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME_DIR = getenv('HOME'), GD = HOME_DIR + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-homemusic.log';
  var nlog = 0;
  function wlog(s) { if (nlog++ > 400) return; try { send('[homemusic] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }

  var HOME = 'bgm_ff7_087', STORY_KEY = 'Screen/Story/pfb_out_game_screen_story_select';
  var SETS = [["ff7","Final Fantasy VII",["001","002","003","004","005","006","007","008","009","010","011","012","013","014","015","016","017","018","019","020","021","022","023","024","025","026","027","028","029","032","034","035","036","037","039","040","041","042","043","044","045","046","047","048","049","050","051","053","054","057","058","060","061","062","063","064","065","066","067","068","069","070","072","073","074","075","076","078","082","083","086","087"]],["cc","Crisis Core",["004","005","006","007","008","009","010","011","012","013","014","015","016","017","018","019","020","021","022","023","025","026","027","028","029","030","032","033","034","035","036","037","038","040","041","042","043","044","045","046","047","050","052","053"]],["bc","Before Crisis",["001","002","003","004","005","006","007","008","009"]],["dc","Dirge of Cerberus",["001","008","010","012","014","016","018","019","020","021","022","023","024","025","026","027","033","034","036","037","038","040","041","042","043","052","053","060","062","064","066","067","068","070","071","072","073","075","079"]],["fs","The First Soldier",["002","003","004","005","006","007","008","009","010","011","012","013","014","016","017","019","020","021","022","023","024","026","027","028","029","030","031","032"]],["fs2","The First Soldier (2)",["001","002","003","004","005","006","007","008","009","010","011","012","013","014"]],["ev","Ever Crisis events",["001","002","003","004","006","007","009","010","012","014","015","017","018","020","021","023","024","025","026","027","028","029","030","031","032","034","035","036","037","038","039","040","041","044","045","046","047","048","050","051","052","053","054","055","056","057","058","059","063","064","065","066","067","071","072","074","078","079","080","081","082","083","084","086"]],["r01","Remake (r01)",["006","050","051","052","056","059","084","096","108","122","146","147"]],["r01i","Remake Intermission (r01i)",["03"]],["r01p","Remake (r01p)",["074"]],["r02","Rebirth (r02)",["021","074","151"]]];
  // 11-19: 'Random' = a different track each time the home song starts (and again on picking Random). Same as PC/Android.
  var ENTRIES = [{ label: 'Game default', cue: '' }, { label: 'Silence', cue: 'mute' }, { label: 'Random', cue: 'random' }];
  SETS.forEach(function (s) {
    ENTRIES.push({ label: '— ' + s[1] + ' —', cue: null });
    s[2].forEach(function (n) { ENTRIES.push({ label: s[0].toUpperCase() + ' ' + n + (s[0] + '_' + n === 'ff7_087' ? ' (home)' : ''), cue: 'bgm_' + s[0] + '_' + n }); });
  });

  // ---- switch + pick (features file; the Mods tab's ffecOnFlag keeps the switch live)
  var on = true, pick = '', readAt = 0;
  function read() {
    var t = Date.now(); if (t - readAt < 1000) return; readAt = t;
    try { var j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); on = j.homemusic !== false; var v = typeof j.homemusictrack === 'string' ? j.homemusictrack : ''; pick = v === 'mute' || v === 'random' || /^bgm_[a-z0-9_]+$/.test(v) ? v : ''; } catch (e) {}
  }
  function choice() { read(); return on ? pick : ''; }
  // Random: the rolled track (a different one from the last roll)
  var randCue = '';
  function roll() {
    var all = ENTRIES.filter(function (e) { return e.cue && e.cue.indexOf('bgm_') === 0 && e.cue !== randCue; });
    randCue = all[Math.floor(Math.random() * all.length)].cue;
    return randCue;
  }
  function save(v) {
    var j = null;
    for (var i = 0; i < 3 && j === null; i++) { try { j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); } catch (e) {} }
    if (j === null) { wlog('NOT saved (features file unreadable)'); return; }
    j.homemusictrack = v;
    try { var f = new File(FF, 'w'); f.write(JSON.stringify(j, null, 2)); f.close(); pick = v; readAt = Date.now(); wlog('pick -> ' + (v || 'game default')); } catch (e) { wlog('! save: ' + e); }
  }
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (k === 'homemusic') { on = v !== false; readAt = 0; wlog('homemusic -> ' + on); } };

  try {
    function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
    var V2 = ['float', 'float'], V3 = ['float', 'float', 'float'];
    var F = {
      // proven by the other iOS modules
      inst: nf(0x7066ea4, P, [P, P, P]), alive: nf(0x70664ec, 'bool', [P, P]), getName: nf(0x70666b4, P, [P, P]), setName: nf(0x7066774, 'void', [P, P, P]),
      // tr: Component.get_transform (components only); goTr: GameObject.get_transform (0x70626d4, checked 11-18)
      go: nf(0x7060b10, P, [P, P]), tr: nf(0x7060ad0, P, [P, P]), goTr: nf(0x70626d4, P, [P, P]), goComp: nf(0x7062008, P, [P, P, P]),
      active: nf(0x7062834, 'void', [P, 'bool', P]), activeSelf: nf(0x7062884, 'bool', [P, P]), activeH: nf(0x70628c4, 'bool', [P, P]),
      child: nf(0x7072008, P, [P, 'int', P]), nChild: nf(0x7071900, 'int', [P, P]), parent: nf(0x706f3fc, P, [P, P]), enabled: nf(0x70609d0, 'void', [P, 'bool', P]),
      setText: nf(0x6fa02c0, 'void', [P, P, P]), setAP: nf(0x706dfe8, 'void', [P, V2, P]), setLS: nf(0x70702f4, 'void', [P, V3, P]),
      // new here (prologues checked 11-18)
      play7: nf(0x150d1c8, 'void', [P, 'int', P, P, 'int', 'float', 'float', P, P]),   // CriBGMAudioSource.Play(layer, sheet, cue, switch, out, in, onReady)
      setVol: nf(0x2dd5288, 'void', [P, 'float', P]),                                  // CriAtomSource.set_volume
      ddSetup: nf(0x1477844, 'void', [P, P, P]), ddSelect: nf(0x1478370, 'void', [P, P, P]), ddClose: nf(0x14786cc, 'void', [P, P]),
      dontDestroy: nf(0x7067424, 'void', [P, P]), destroyImm: nf(0x70671e8, 'void', [P, P]),
      gcic: nf(0x7060f34, P, [P, P, 'bool', P]),                                        // GameObject.GetComponentsInChildren(Type, bool)
      setParent: nf(0x707059c, 'void', [P, P, 'bool', P]), lastSib: nf(0x70719c0, 'void', [P, P]),
      anchorMin: nf(0x706dd50, 'void', [P, V2, P]), anchorMax: nf(0x706de9c, 'void', [P, V2, P]), pivot: nf(0x706e280, 'void', [P, V2, P]),
      overrideSort: nf(0x728cdcc, 'void', [P, 'bool', P]), sortOrder: nf(0x728ce5c, 'void', [P, 'int', P]), cgAlpha: nf(0x728956c, 'void', [P, 'float', P]),
      addrLoad: nf(0x372bf3c, [P, 'int', P, 'bool'], [P, P])                             // Addressables.LoadAssetAsync<object>(object key)  static, shared
    };
    // class pointers read from the type table when needed, not at start-up (a class not yet initialised there reads as
    // nothing / garbage - 11-18: FindObjectsOfTypeAll with it faulted)
    var TABLE = base.add(0xc2924e8).readPointer(), KC = {};
    function klass(name) { if (KC[name]) return KC[name]; var k = TABLE.add(il2.cls(name).idx * 8).readPointer(); if (ok(k) && ok(k.add(0x10).readPointer())) KC[name] = k; return KC[name] || NULL; }
    var O = { atom: 0x18, layer: 0x3c, vol: 0x7c, display: 0x40, mLabel: 0x10, mIndex: 0x18, mSel: 0x1c, mDis: 0x28, homeState: 0x13c, btnText: 0x130 };

    function ok(p) { return !!p && !p.isNull(); }
    function rstr(p) { return il2.readStr(p); }
    function sstr(j) { return R.sstr(j); }
    function nameOf(o) { return rstr(F.getName(o, NULL)) || ''; }
    function compGO(g, type) { var c = F.goComp(g, sstr(type), NULL); return ok(c) ? c : null; }     // on a GameObject
    function comp(o, type) { return compGO(F.go(o, NULL), type); }                                   // on a Component
    function arr(a) { var out = []; if (!ok(a)) return out; var n = a.add(0x18).readU32(); for (var i = 0; i < n; i++) out.push(a.add(0x20 + i * 8).readPointer()); return out; }
    var TY = {};
    function ty(n) { return TY[n] || (TY[n] = R.type(n)); }
    function kids(g, typeName) { return arr(F.gcic(g, ty(typeName), 1, NULL)); }                     // g: a GameObject
    // a kept object: the pointer plus its class; a different class at that address means it was destroyed and reused
    function keepObj(p) { return ok(p) ? { p: p, k: p.readPointer() } : null; }
    function alive(x) { try { return !!x && ok(x.p) && x.p.readPointer().equals(x.k) && !!F.alive(x.p, NULL); } catch (e) { return false; } }

    // ---- main-thread work: the PerformUpdate pump (a later() call runs inside a hook callback: see CLAUDE.md gotcha)
    var q = [];
    function later(ms, fn, what) { q.push({ at: Date.now() + ms, fn: fn, what: what }); }
    HOOK.attach(base.add(0x7149f60), { onEnter: function () {
      if (!q.length) return;
      var now = Date.now(), due = q.filter(function (x) { return x.at <= now; }); if (!due.length) return;
      q = q.filter(function (x) { return x.at > now; });
      due.forEach(function (x) { try { x.fn(); } catch (e) { wlog('! ' + (x.what || 'later') + ': ' + (e.stack || e)); } });
    } });

    // ================= audio =================
    var src = null, homeNow = false, playing = '', heldVol = null, live = null, subAt = 0, seen = 0;
    // [rva, label, number of argument registers to scan]
    [[0x150d1c8, 'Play/7', 4], [0x150d5a4, 'Play/9', 3], [0x150d734, 'Play/8', 3], [0x150d774, 'Play/8b', 3], [0x150dbd8, 'PlayAsync/5', 4],
     [0x150dd44, 'PlayAsync/6', 5], [0x150df48, 'PlayOrRestartAsync', 6], [0x150e110, 'RestartAsync', 6], [0x150d42c, 'PrepareInternalAsync', 5]].forEach(function (h) {
      HOOK.attach(base.add(h[0]), { onEnter: function (a) {
        try {
          var cues = [], pickNow = choice(), want = pickNow === 'random' ? randCue : pickNow;
          for (var i = 0; i < h[2]; i++) {
            var p = a[i]; if (!ok(p) || p.compare(ptr(0x10000)) < 0) continue;
            var k; try { k = p.readPointer(); } catch (e) { continue; }
            if (k.equals(klass('Command.CriBGMAudioSource'))) { if (!src || !src.p.equals(p)) src = keepObj(p); continue; }
            if (!k.equals(klass('System.String'))) continue;
            var s = rstr(p) || ''; if (s.indexOf('bgm_') !== 0) continue;
            cues.push(s);
            // Random: a new roll only when the rolled track isn't already playing - the game asks for the home song again on
            // screens that share it (11-19 tester: Events staging switched tracks; a fixed pick just carries on there)
            if (s === HOME && pickNow === 'random' && (!randCue || playing !== randCue)) { want = roll(); wlog('random -> ' + want); }
            if (s === HOME && want && want !== 'mute') { a[i] = sstr(want); subAt = Date.now(); }
          }
          if (!cues.length) return;
          var last = cues[cues.length - 1];
          homeNow = last === HOME || (!!want && want !== 'mute' && last === want && Date.now() - subAt < 3000);
          playing = homeNow && want && want !== 'mute' ? want : last;
          if (seen++ < 40) wlog(h[1] + ' ' + cues.join(' / ') + (homeNow && want ? ' -> ' + want : ''));
        } catch (e) { wlog('! ' + h[1] + ': ' + e); }
      } });
    });
    function tick() {
      if (!src || !alive(src)) return;
      var pickNow = choice(), atom = src.p.add(O.atom).readPointer();
      // Random picked while the home song plays (or picked again): a new roll now
      if (pickNow === 'random' && (live !== 'random' || !randCue) && homeNow) { roll(); wlog('random -> ' + randCue); try { showSet(randCue); } catch (e) {} }
      var want = pickNow === 'random' ? randCue : pickNow;
      if (ok(atom)) {
        if (homeNow && want === 'mute') {
          var v = atom.add(O.vol).readFloat();
          if (heldVol === null) { heldVol = v > 0 ? v : 1; wlog('silence (volume ' + v + ' -> 0)'); }
          if (v !== 0) F.setVol(atom, 0, NULL);
        } else if (heldVol !== null) { F.setVol(atom, heldVol, NULL); wlog('volume back to ' + heldVol); heldVol = null; }
      }
      if (!homeNow || want === 'mute') { live = pickNow; return; }
      var target = want || HOME;
      if (live === pickNow || playing === target) { live = pickNow; return; }
      live = pickNow;
      wlog('pick changed while the home song plays: ' + playing + ' -> ' + target);
      var t = sstr(target);
      F.play7(src.p, src.p.add(O.layer).readS32(), t, t, 2, 0.5, 0.5, NULL, NULL);   // 2 = CrossFade; our own call: no hook sees it
      playing = target; homeNow = true;
    }

    // ================= the box =================
    var tpl = null, holder = null, box = null, models = [], setLabel = null, loadAsked = 0;
    // Addressables.LoadAssetAsync<GameObject>(object key), built here (not borrowed from the game's own loads: they are
    // typed per asset - 11-18, a modal's MethodInfo loaded the Story prefab as the wrong type and the game froze). The
    // definition is found among Addressables' declared static methods by name, one parameter of type object (Il2CppType
    // type 0x1C), inflated for GameObject, and accepted only if its code is the shared LoadAssetAsync (0x372bf3c).
    var goMI = null, miTried = false;
    function buildGoMI() {
      if (goMI || miTried) return; miTried = true;
      var gm = R.method(R.type('System.RuntimeType'), 'GetMethods', R.BF.InstAll | 2, { ret: P, args: ['int'] });
      var list = arr(gm.call(R.type('UnityEngine.AddressableAssets.Addressables, Unity.Addressables'), R.BF.StatAll | 2)), def = null;
      list.forEach(function (rmi) {
        if (def) return;
        var mi = rmi.add(0x10).readPointer(); if (!ok(mi)) return;
        if (mi.add(0x18).readPointer().readCString() !== 'LoadAssetAsync' || mi.add(0x52).readU8() !== 1) return;
        var t0 = mi.add(0x30).readPointer().readPointer(); if (ok(t0) && t0.add(0xa).readU8() === 0x1c) def = rmi;
      });
      if (!def) { wlog('! LoadAssetAsync(object) not found among ' + list.length + ' methods'); return; }
      var g = R.inflate(def, [R.type('UnityEngine.GameObject, UnityEngine.CoreModule')]);
      if (!g.fp.equals(base.add(0x372bf3c))) { wlog('! LoadAssetAsync<GameObject> code UF+0x' + g.fp.sub(base).toString(16) + ' is not the shared 0x372bf3c - not used'); return; }
      goMI = g.mi; wlog('LoadAssetAsync<GameObject> built (shared code confirmed)');
    }
    function park(srcDP) {
      if (alive(tpl)) return;
      if (!alive(holder)) {
        var h = R.create('UnityEngine.GameObject, UnityEngine.CoreModule');
        F.setName(h, sstr('ffec-music-box-template'), NULL); F.dontDestroy(h, NULL); F.active(h, 0, NULL);
        holder = keepObj(h);
      }
      var copy = F.inst(F.go(srcDP, NULL), F.goTr(holder.p, NULL), NULL), dead = 0;   // holder: a GameObject
      kids(copy, 'UnityEngine.Transform, UnityEngine.CoreModule').forEach(function (t) { if (/^pfb_out_game_dropdown_option_cell/.test(nameOf(t))) { F.destroyImm(F.go(t, NULL), NULL); dead++; } });
      tpl = keepObj(compGO(copy, 'DropdownPresenter'));
      wlog('template kept: a copy of ' + nameOf(F.go(srcDP, NULL)) + ' (' + dead + ' list cells removed)');
    }
    // the load: LoadAssetAsync returns AsyncOperationHandle<T> (32 bytes); its m_InternalOp is an AsyncOperationBase<T>:
    // <Result> @0x10, m_Status @0x1C (1 Succeeded, 2 Failed). The prefab is read from there, never searched for (11-18:
    // FindObjectsOfTypeAll gave an object every call on faulted). Every object is checked by class before any call on it.
    var op = null;
    function isA(p, name) { try { return ok(p) && p.readPointer().equals(klass(name)); } catch (e) { return false; } }
    function loadTemplate() {
      if (alive(tpl)) return;
      if (!op) {
        step = 'build loader'; buildGoMI(); if (!goMI) return;
        if (Date.now() - loadAsked < 15000) return;
        step = 'addrLoad'; var r = F.addrLoad(sstr(STORY_KEY), goMI); op = ok(r[0]) ? r[0] : null; loadAsked = Date.now();
        wlog('Addressables: asked for ' + STORY_KEY + (op ? '' : ' - no operation returned'));
        return;
      }
      step = 'load status'; var st = op.add(0x1c).readS32();
      if (st === 2) { wlog('Addressables: ' + STORY_KEY + ' failed'); op = null; return; }
      if (st !== 1) return;
      var go = op.add(0x10).readPointer(); op = null;
      if (!isA(go, 'UnityEngine.GameObject')) { wlog('Addressables: the result is not a GameObject - not used'); return; }
      step = 'prefab dropdowns'; var ds = kids(go, 'Command.OutGame.DropdownPresenter, Assembly-CSharp').filter(function (d) { return isA(d, 'Command.OutGame.DropdownPresenter'); });
      wlog('Addressables: ' + nameOf(go) + ' loaded, ' + ds.length + ' dropdown(s)');
      if (ds.length) { step = 'park'; park(ds[0]); }
    }
    function setOf(cue) { var m = /^bgm_([a-z0-9]+)_/.exec(cue || ''); if (!m) return ''; var s = SETS.filter(function (x) { return x[0] === m[1]; })[0]; return s ? s[1] : ''; }
    function showSet(cue) {
      if (!alive(setLabel)) return;
      try { var ad = comp(setLabel.p, 'TextMeshProLocalizeTextAdapter'); if (ad) F.enabled(ad, 0, NULL); F.setText(setLabel.p, sstr(setOf(cue)), NULL); } catch (e) {}
    }
    function fill() {
      var list = R.create('System.Collections.Generic.List`1[[Command.OutGame.DropdownOptionModel, Assembly-CSharp]], mscorlib');
      var add = R.method(R.typeOf(list), 'Add', R.BF.InstAll, { ret: 'void', args: [P] });
      var cur = choice(), sel = 0; models = [];
      ENTRIES.forEach(function (e, i) {
        var m = R.create('Command.OutGame.DropdownOptionModel');
        m.add(O.mLabel).writePointer(sstr(e.label)); m.add(O.mIndex).writeS32(i);
        if (e.cue === null) m.add(O.mDis).writeU8(1);
        if (e.cue === cur) sel = i;
        add.call(list, m); models.push(m);
      });
      models[sel].add(O.mSel).writeU8(1);
      F.ddSetup(box.p, list, NULL);
      try { F.ddSelect(box.p, models[sel], NULL); } catch (e) { wlog('! select: ' + e); }
      showSet(ENTRIES[sel].cue);
    }
    function showBox(show) {
      if (!alive(box)) return;
      if (!show) try { F.ddClose(box.p, NULL); } catch (e) {}
      F.active(F.go(box.p, NULL), show && on ? 1 : 0, NULL);
    }
    function addBox(home) {
      if (alive(box)) return;
      box = null; setLabel = null;
      if (!on) return;
      loadTemplate();
      if (!alive(tpl)) return;
      var ht = F.tr(home.p, NULL), parent = ht;
      for (var c = 0, n = F.nChild(ht, NULL); c < n; c++) { var k = F.child(ht, c, NULL); if (nameOf(k) === 'ScreenCanvas') parent = k; }
      var go = F.inst(F.go(tpl.p, NULL), parent, NULL);
      F.setName(go, sstr('ffec-music-box'), NULL); F.active(go, 1, NULL);
      box = keepObj(compGO(go, 'DropdownPresenter'));
      box.p.add(O.display).writeS32(1);   // DropdownOption.DisplayType.Up
      var rt = F.goTr(go, NULL);                                                       // go: a GameObject
      // the bottom-right corner (11-19, tester's pick; the new-account guide-mission bar is raised above it instead, below)
      F.anchorMin(rt, [1, 0], NULL); F.anchorMax(rt, [1, 0], NULL); F.pivot(rt, [1, 0], NULL); F.setAP(rt, [-26, 23.5], NULL);
      F.setLS(rt, [1, 1, 1], NULL); F.lastSib(rt, NULL);
      try { kids(go, 'UnityEngine.CanvasGroup, UnityEngine.UIModule').forEach(function (g) { F.cgAlpha(g, 1, NULL); }); } catch (e) { wlog('! fade groups: ' + e); }
      try { kids(go, 'UnityEngine.Canvas, UnityEngine.UIModule').forEach(function (cv, i) { F.overrideSort(cv, 1, NULL); F.sortOrder(cv, 50 + i, NULL); }); } catch (e) { wlog('! canvases: ' + e); }
      try { kids(go, 'TMPro.TextMeshProUGUI, Unity.TextMeshPro').forEach(function (t) { if (!setLabel && nameOf(F.go(t, NULL)) === 'ChapterNameLabel') setLabel = keepObj(t); }); } catch (e) {}
      fill();
      wlog('box on Home (bottom right, opens upward; ' + ENTRIES.length + ' entries)');
    }
    var homeP = null, lastTry = 0, lastSeen = '', visErrs = 0;
    [0x20276b8, 0x202773c].forEach(function (rva) { HOOK.attach(base.add(rva), { onEnter: function (a) { homeP = keepObj(a[0]); } }); });   // ScreenWillOpen, OnOpenComplete
    // 11-19 (tester: the box in the corner covered the new-account guide-mission bar's claim button; the box should stay
    // in the corner): the bar (Command.OutGame.GuideMission.GuideMissionPopupManager) is raised by "homemusicbarlift"
    // (default 85) when it's set up (Setup 0x1757aec), while the box is on. Once per bar: its GameObject's name is marked.
    // Same as PC 2.4 / Android.
    var getAP = nf(0x706df40, V2, [P, P]);                                                   // RectTransform.get_anchoredPosition
    HOOK.attach(base.add(0x1757aec), { onEnter: function (a) { this.me = a[0]; }, onLeave: function () {
      try {
        read(); if (!on || !ok(this.me)) return;
        var go = F.go(this.me, NULL), nm0 = nameOf(go);
        if (/ \[ffec\]$/.test(nm0)) return;
        var lift = 85; try { var jl = JSON.parse(File.readAllText(FF).replace(/^\uFEFF/, '')).homemusicbarlift; if (typeof jl === 'number' && jl >= 0 && jl < 400) lift = jl; } catch (e) {}
        var rt = F.tr(this.me, NULL), ap = getAP(rt, NULL);
        F.setAP(rt, [ap[0], ap[1] + lift], NULL);
        F.setName(go, sstr(nm0 + ' [ffec]'), NULL);
        wlog('guide-mission bar raised ' + lift + ' above the box (y ' + ap[1].toFixed(1) + ' -> ' + (ap[1] + lift).toFixed(1) + ')');
      } catch (e) { wlog('! guide-mission bar: ' + e); }
    } });
    function onTop() {
      var why, top = false;
      if (!on) why = 'off'; else if (!homeP) why = 'no Home seen'; else if (!alive(homeP)) why = 'Home gone';
      else { var st = homeP.p.add(O.homeState).readS32(), act = !!F.activeH(F.go(homeP.p, NULL), NULL); top = st === 1 && act; why = 'Home page ' + st + (st === 1 ? ' (Top)' : '') + (act ? '' : ', not on screen'); }
      if (why !== lastSeen) { lastSeen = why; wlog('visibility: ' + why); }
      return top;
    }
    var nextVis = 0, step = '', broken = false;
    HOOK.attach(base.add(0x7149f60), { onEnter: function () {
      var now = Date.now(); if (now < nextVis) return; nextVis = now + 250;
      if (broken) { try { tick(); } catch (e) {} return; }
      try {
        step = 'tick'; tick();
        step = 'onTop'; var top = onTop();
        if (top && !alive(box)) { if (now - lastTry > 1000) { lastTry = now; step = 'addBox'; addBox(homeP); } return; }
        step = 'show'; if (alive(box) && !!F.activeSelf(F.go(box.p, NULL), NULL) !== top) showBox(top);
      } catch (e) {
        wlog('! visibility [' + step + ']: ' + (e.stack || e));
        if (++visErrs >= 3) { broken = true; wlog('music box off for this session after 3 errors (the music swap stays on)'); }
      }
    } });
    // a pick in our box (the game's own tap: hooks fire here)
    HOOK.attach(base.add(0x1478ab4), { onEnter: function (a) {
      if (!alive(box) || !a[0].equals(box.p)) return;
      try {
        var i = a[1].add(O.mIndex).readS32(), e = ENTRIES[i];
        if (!e || e.cue === null) return;
        save(e.cue); live = null; showSet(e.cue);
        wlog('picked ' + e.label);
      } catch (err) { wlog('! pick: ' + err); }
    } });
    read();
    wlog('ready (on=' + on + ', ' + (ENTRIES.length - 3 - SETS.length) + ' tracks)');
  } catch (e) { wlog('NOT installed: ' + (e.stack || e)); }
})();
