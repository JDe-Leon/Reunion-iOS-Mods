// 12-01: taken as-is from the iOS server update (816cf1ce8b04, Jabro's tools/phone-port.py build on our bridge) so our
// bundle carries it too. Turn it off for a test with "modsoff": ["ffec-hudstationary-logic"] in ffec-features.json.
// ---- ffec-stationary-hud (iOS, built from mods/stationary-hud.js by tools/phone-port.py, on Nyx's iOS bridge)
// ---- ffec-hudstationary (10-11): "Stationary HUD" - the main character's Tuning and Limit buttons sit right after the
// main panel, and the six skills follow them. Game:  main panel | skills 1 2 3 4 5 Ultimate | Tuning | Limit
//                                             this:  main panel | Tuning | Limit | skills 1 2 3 4 5 Ultimate
// Everything else (party column, menu buttons, stance diamond, enemy bars, target labels) is left as the game builds it.
// The two freed places are exactly two skill slots (128 units at the bar's 90 % = 115.2 each), so the bar (TutorialFocus)
// slides 230.4 right; Tuning moves 8 slots left in the bar's own units (-1024: six slots in the world plus the bar's two);
// Limit / Summon / Enemy Skill, their sparkles and the far end of the limit-charged trail move six slots left (-691.2).
// Tuning's slide animation is left alone: its x is 0 (not animated in x, like the skills'). Tested 10-11 with two frida
// builds (hudshift-test1/2): 0 of 9 moved pieces put back at 2 s and 12 s, character switch and limit charge looked right.
// Not with "Mirror battle HUD": that layout already places Tuning and Limit by the panel. The launcher lets only one be on;
// this mod also stays off when hudmirror is true in the file, and leaves a HUD that is already mirrored alone.
// Watches only (Interceptor.attach), all Unity calls on the game thread, nothing per frame: HUD.SetupAsync (once per fight)
// reads the option; while it is on, the first HUD status update of the fight does the work and two later looks (2 s, 12 s)
// only read. While it is off, nothing but the SetupAsync watch is attached.
// Any server. OFF unless "hudstationary": true in ffec-features.json (Reunion > Battle). Takes effect next fight.
(function () {
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var GD = getenv('HOME') + '/Documents/ffec';
  var RD = globalThis.__ffecRd || (globalThis.__ffecRd = (function () { var c = {}; function ld(p) { var o = c[p] || (c[p] = {}); try { o.t = File.readAllText(p); o.e = null; } catch (e) { o.t = null; o.e = e; } return o; } setInterval(function () { for (var p in c) ld(p); }, 2000); var rd = function (p) { var o = c[p] || ld(p); if (o.e) throw o.e; return o.t; }; rd.forget = function (p) { delete c[p]; }; return rd; })());   // 11-30: one shared, cached read of ffec-features.json / hosts for every mod (refreshed every 2 s on the JS thread), so no game-thread hook reads a file
  var FF = GD + "/ffec-features.json", LG = GD.replace(/\/ffec$/, "") + "/Reunion-log.txt";
  function mlog(s) { try { var f = new File(LG, "a"); f.write(new Date().toISOString().substr(11, 12) + " [stationary-hud] " + s + "\n"); f.close(); } catch (e) {} }
  // >>> pure (no Il2Cpp until "<<< pure")
  function z(n) { return n === 0 ? 0 : n; }   // -0 -> 0
  function g2(n) { return z(Math.round(n * 100) / 100).toString(); }
  var TACTICS = "Bottom/pfb_ui_battle_tactics";   // the stance diamond: the game anchors it at x 1, the mirror mod at 0
  var BOT = "Bottom/PlayerStatusManager/pfb_ui_battle_player_status/", SR = BOT + "StatusRoot/", FRAME = BOT + "TutorialFocus/SkillRoot/pfb_ui_battle_player_skill_frame/";
  //   game x in SkillButtons: skill 1 -256, 2 -128, 3 0, 4 128, 5 256, Ultimate 384, Tuning 512 (one slot = 128)
  var SLOT = 128, BAR_SCALE = 0.9;
  var BAR_DX = 2 * SLOT * BAR_SCALE;        // +230.4: the bar two slots right (TutorialFocus is positioned outside its own scale)
  var TUNING_DX = -8 * SLOT;                // -1024 in SkillButtons: 512 -> -512, where skill 1 was before the bar slid
  var BTN_DX = -6 * SLOT * BAR_SCALE;       // -691.2: Limit / Summon / Enemy Skill stay just right of Tuning
  function same(x) { return x; }
  function by(d) { return function (x) { return x + d; }; }
  // { path, what, pos, start, end }: pos moves the piece; start / end move its slide animation's two ends (default: like pos)
  var MOVES = [
    { path: BOT + "TutorialFocus", what: "command bar", pos: by(BAR_DX) },
    { path: FRAME + "SkillButtons/pfb_ui_battle_over_accel_button", what: "main Tuning button", pos: by(TUNING_DX), start: same, end: same },
    { path: FRAME + "pfb_ui_battle_restore_skill_button", what: "restore button", pos: by(TUNING_DX) },
    { path: SR + "pfb_ui_battle_special_skill_button_limit_break", what: "main Limit button", pos: by(BTN_DX) },
    { path: SR + "pfb_ui_battle_special_skill_button_summon", what: "main Summon button", pos: by(BTN_DX) },
    { path: SR + "pfb_ui_battle_special_skill_button_ability_enemy", what: "main Enemy Skill button", pos: by(BTN_DX) },
    { path: SR + "EffectParticle/pfb_eff_ui_battle_lb_icon", what: "button sparkle (limit)", pos: by(BTN_DX) },
    { path: SR + "EffectParticle/pfb_eff_ui_battle_ss_icon", what: "button sparkle (summon)", pos: by(BTN_DX) },
    { path: SR + "EffectParticle/pfb_eff_ui_battle_ae_icon", what: "button sparkle (enemy skill)", pos: by(BTN_DX) },
    { path: SR + "LimitBreakChargedAnimation", what: "limit-charged trail (its far end only)", pos: same, start: same, end: by(BTN_DX) }
  ];
  // X: find(root, path), posX(t), setPosX(t, x), moveTweens(t, start, end) -> count
  function applyMoves(X, safe, moved, out) {
    for (var i = 0; i < MOVES.length; i++) {
      var m = MOVES[i], t = X.find(safe, m.path); if (!t) { out.push("! " + m.what + ": not found (" + m.path + ")"); continue; }
      var x0 = X.posX(t), x1 = m.pos(x0); if (x1 !== x0) X.setPosX(t, x1);
      var tw = X.moveTweens(t, m.start || m.pos, m.end || m.pos);
      if (m.pos !== same) moved.set(m.what, { t: t, x: x1 });
      out.push("  " + m.what + ": x " + g2(x0) + " -> " + g2(x1) + (tw ? ", " + tw + " slide animation(s) adjusted" : ""));
    }
  }
  // is the option on? (the file the launcher writes; mirror wins if both say true)
  function wanted(j) { return !!j && j.hudstationary === true && j.hudmirror !== true; }
  // <<< pure
  var warns = 0;
  function warn(s) { if (warns++ < 40) mlog("! " + s); }
  function features() { try { return JSON.parse(RD(FF).replace(/^﻿/, "")); } catch (e) { return null; } }
  function install() {
    var I = globalThis.Il2Cpp;
    if (!I) { mlog("NOT installed: no Il2Cpp bridge"); return; }
    I.perform(function () {
      try {
        var cs = I.domain.assembly("Assembly-CSharp").image, core = I.domain.assembly("UnityEngine.CoreModule").image;
        var TR = core.class("UnityEngine.Transform"), RT = core.class("UnityEngine.RectTransform"), GO = core.class("UnityEngine.GameObject"), CO = core.class("UnityEngine.Component");
        var CompType = CO.type.object;
        var M = {
          go: CO.method("get_gameObject", 0), tr: CO.method("get_transform", 0), name: core.class("UnityEngine.Object").method("get_name", 0),
          find: TR.method("Find", 1), gAmin: RT.method("get_anchorMin", 0), gPos: RT.method("get_anchoredPosition", 0), sPos: RT.method("set_anchoredPosition", 1)
        };
        var getComps = GO.methods.filter(function (x) { return x.name === "GetComponents" && x.parameterCount === 1 && !x.isGeneric && x.parameters[0].type.name === "System.Type"; })[0];
        if (!getComps) { mlog("NOT installed: GameObject.GetComponents(Type) not found"); return; }
        var HUD = cs.class("Command.Battle.HUD"), ICONS = cs.class("Command.Battle.CharacterStatusEffectIconPresenter");
        function nameOf(t) { var s = M.name.bind(M.go.bind(t).invoke()).invoke().content; return s == null ? "?" : s; }
        // a Vector2 stored inside an object: x -> fn(x), in place, read back
        function mapX(owner, field, label, fn) {
          var f = owner.field(field).value.field("x"), before = f.value, want = fn(before);
          if (want === before) return;
          f.value = want;
          var after = owner.field(field).value.field("x").value;
          if (Math.abs(after - want) > 0.01) warn(label + "." + field + ": wrote " + want + ", reads back " + after);
        }
        function tweensOf(t, start, end) {
          var arr = getComps.bind(M.go.bind(t).invoke()).invoke(CompType), n = 0;
          for (var i = 0; i < arr.length; i++) {
            var c = arr.get(i); if (c.isNull() || c.class.name !== "AnchoredPositionTweenBehaviour") continue;
            var label = nameOf(t) + " slide#" + (n + 1);
            mapX(c, "_start", label, start); mapX(c, "_end", label, end);
            var fn = c.field("_function").value;
            if (!fn.isNull()) { mapX(fn, "<StartValue>k__BackingField", label + " (live)", start); mapX(fn, "<EndValue>k__BackingField", label + " (live)", end); }
            n++;
          }
          return n;
        }
        function findT(root, path) { var t = M.find.bind(root).invoke(I.string(path)); return t.isNull() ? null : t; }
        function posX(t) { return M.gPos.bind(t).invoke().field("x").value; }
        function setPosX(t, x) { var v = M.gPos.bind(t).invoke(); v.field("x").value = x; M.sPos.bind(t).invoke(v); }
        var X = { find: findT, posX: posX, setPosX: setPosX, moveTweens: tweensOf };
        function alive(o) { try { var f = o.tryField("m_CachedPtr"); return !!f && !f.value.isNull(); } catch (e) { return false; } }

        var on = false;                                   // read once per fight (HUD.SetupAsync)
        var hud = null, doneFor = "", busy = false, fails = 0, fights = 0, kept = 0;
        var moved = new Map(), appliedAt = 0, checks = 0, statusCalls = 0;
        function apply() {
          if (!on || !hud || busy) return;
          var h = hud.toString();
          if (h === doneFor) { check(); return; }
          busy = true;
          try {
            var H = new I.Object(hud); if (!alive(H)) { busy = false; return; }
            var safe = findT(M.tr.bind(H).invoke(), "2DUICanvas/SafeArea");
            if (!safe) { warn("2DUICanvas/SafeArea not found under the HUD - nothing changed"); doneFor = h; busy = false; return; }
            doneFor = h; appliedAt = 0; checks = 0;
            var tac = findT(safe, TACTICS);
            if (!tac) { warn("stance diamond (" + TACTICS + ") not found - HUD left as the game built it"); busy = false; return; }
            var ax = M.gAmin.bind(tac).invoke().field("x").value;
            if (Math.abs(ax - 1) > 0.001) { if (kept++ < 6) mlog("this HUD is mirrored (stance diamond anchored at x " + g2(ax) + ") - left as it is"); busy = false; return; }
            // already moved? (the same HUD set up twice): Tuning sits at -512 after this mod, 512 as the game builds it
            var tun = findT(safe, MOVES[1].path);
            if (tun && Math.abs(posX(tun) - 512) > 0.5) { if (kept++ < 6) mlog("Tuning is at x " + g2(posX(tun)) + ", not the game's 512 - HUD left as it is"); busy = false; return; }
            moved = new Map(); var out = [];
            applyMoves(X, safe, moved, out);
            for (var i = 0; i < out.length; i++) if (out[i].charAt(0) === "!") warn(out[i].substring(2));
            appliedAt = Date.now(); statusCalls = 0;
            if (fights++ < 12) mlog("placed " + moved.size + " pieces (Tuning + Limit beside the main panel, skills after them)");
          } catch (e) { doneFor = h; if (fails++ < 8) mlog("! placing failed part-way: " + e); }
          busy = false;
        }
        // two later looks: did the game move anything back?
        function check() {
          if (checks >= 2 || !appliedAt) return;
          var due = [2000, 12000][checks]; if (Date.now() - appliedAt < due) return;
          checks++;
          try {
            var off = [];
            moved.forEach(function (m, what) { if (!alive(m.t)) return; var x = posX(m.t); if (Math.abs(x - m.x) > 0.5) off.push(what + " x " + g2(x) + " (set " + g2(m.x) + ")"); });
            if (off.length || fights <= 12)
              mlog("after " + (due / 1000) + " s: " + off.length + " of " + moved.size + " placed pieces moved" + (off.length ? " (" + off.slice(0, 8).join("; ") + ")" : "") +
                (checks === 2 ? "; HUD status updates since: " + statusCalls : ""));
          } catch (e) { if (fails++ < 8) mlog("! check failed: " + e); }
        }
        // the watches that do the work: attached only while the option is on
        var armed = [], WATCH = [[HUD, "UpdateBattleStatus", 2, true], [HUD, "ForceRefreshStatus", 0, true], [HUD, "SetIsLastWave", 1, true], [ICONS, "UpdateIconsActive", 0, false], [ICONS, "Setup", 1, false]];
        function arm(want) {
          if (want === (armed.length > 0)) return;
          if (want) {
            WATCH.forEach(function (w) {
              try {
                armed.push(HOOK.attach(w[0].method(w[1], w[2]).virtualAddress, w[3]
                  ? { onEnter: function (args) { this.ok = args[0].readPointer().equals(HUD.handle); if (!this.ok) return; hud = args[0]; if (w[1] === "UpdateBattleStatus") statusCalls++; }, onLeave: function () { if (this.ok) apply(); } }   // 10-30 (audit): SetIsLastWave's code is shared by 8 methods (DragHandler.set_Dragging, ...): only calls on a HUD count
                  : { onLeave: function () { apply(); } }));
              } catch (e) { mlog("! " + w[1] + ": " + e); }
            });
          } else { armed.forEach(function (l) { try { l.detach(); } catch (e) { } }); armed = []; hud = null; }
          try { Interceptor.flush(); } catch (e) { }
          mlog(want ? "on (" + armed.length + " of " + WATCH.length + " watches)" : "off");
        }
        // once per fight: read the option. A new fight builds its HUD again, so the next status update places it.
        function readOption() { on = wanted(features()); doneFor = ""; hud = null; arm(on); }   // 10-30 (audit): hud = null - the last fight's HUD may be freed
        HOOK.attach(HUD.method("SetupAsync").virtualAddress, { onEnter: function () { try { readOption(); } catch (e) { if (fails++ < 8) mlog("! option read failed: " + e); } } });
        readOption();
        mlog("ready (on=" + on + ")");
      } catch (e) { mlog("NOT installed: " + e); }
    });
  }
  install();
})();
;
