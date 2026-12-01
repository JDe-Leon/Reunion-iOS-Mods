// 12-01: taken as-is from the iOS server update (816cf1ce8b04, Jabro's tools/phone-port.py build on our bridge) so our
// bundle carries it too. Turn it off for a test with "modsoff": ["ffec-hudmirror-logic"] in ffec-features.json.
// ---- ffec-mirror-hud (iOS, built from mods/mirror-hud.js by tools/phone-port.py, on Nyx's iOS bridge)
// ---- ffec-hudmirror (10-07): the battle HUD mirrored left-right - party panels on the right, menu / auto / speed buttons
// on the left, stance diamond bottom left, main panel bottom right. The game's own layout is the reference: every piece
// lands on the mirror image of where the game puts it, with three differences asked for on the test builds (10-07):
//   * the six skills keep the game's order, 1 2 3 4 5 Ultimate from left to right;
//   * the main character's Limit / Summon / Enemy Skill button and Tuning sit next to the main panel;
//   * the stance description starts clear of the diamond (the game's spacing between its lines and the diamond).
// A piece is mirrored as a block: its place flips, its inside does not (text, portraits, gauges still read left to right).
// How: once per fight, after the game has built the HUD, each piece under 2DUICanvas/SafeArea/{Left,Right,Bottom} and the
// pop-ups under Over gets anchorMin.x/anchorMax.x -> 1 - the other, pivot.x -> 1 - x, anchoredPosition.x -> -x, and the
// slide animations on it (AnchoredPositionTweenBehaviour _start/_end and its built function) get x -> -x. Target labels
// are opened and their text re-aligned. Enemy name bars: their keep-out areas (3DUICanvas/Front/ClampSafeArea/ClampArea*)
// are moved by x only, never flipped - the game reads them as rect-from-pivot + anchoredPosition
// (UITracer.CalcClampedPosition, RVA 0x191E130); flipped, every enemy bar was clamped off the screen (tests 2-4).
// Not mirrored: Top (phase line, break gauge), the 3D canvas (damage numbers, skill names follow the characters),
// text alignment outside the target labels, the ATB bar's fill direction, the order inside the F1/F2 pop-up.
// Watches only (Interceptor.attach), all Unity calls on the game thread, nothing per frame: HUD.SetupAsync (once per fight)
// reads the option; while it is on, the first HUD status update of the fight does the work and two later looks (2 s, 12 s)
// only read. While it is off, nothing but the SetupAsync watch is attached.
// With "Improve buff/debuff icon layout" on, that mod pushes the main panel's target label +targetdx on every pass and
// re-bases on whatever x it finds: the label is written one targetdx short and that mod carries it into place.
// Any server. OFF unless "hudmirror": true in ffec-features.json (Reunion > Battle). Takes effect next fight; a fight
// already on screen keeps the layout it started with.
// 10-21 (Ed, with his battle layout): fine placement on top of the mirror - score, battle time, stance diamond, command
// bar, main panel (x), the three Tuning buttons - each moved by (x, y) from where the mirror / the game put it, re-based
// like the icon layout mod's (its own last write is remembered, so a game move is followed, never doubled). Defaults in
// MIRROR_TUNE; <game>\ffec-tune.json (written by the Mirror HUD tuning window, read every second, live in the fight on
// screen) overrides them. Not the main panel's y or the party panels: the icon layout mod lifts those.
(function () {
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var GD = getenv('HOME') + '/Documents/ffec';
  var RD = globalThis.__ffecRd || (globalThis.__ffecRd = (function () { var c = {}; function ld(p) { var o = c[p] || (c[p] = {}); try { o.t = File.readAllText(p); o.e = null; } catch (e) { o.t = null; o.e = e; } return o; } setInterval(function () { for (var p in c) ld(p); }, 2000); var rd = function (p) { var o = c[p] || ld(p); if (o.e) throw o.e; return o.t; }; rd.forget = function (p) { delete c[p]; }; return rd; })());   // 11-30: one shared, cached read of ffec-features.json / hosts for every mod (refreshed every 2 s on the JS thread), so no game-thread hook reads a file
  var FF = GD + "/ffec-features.json", LG = GD.replace(/\/ffec$/, "") + "/Reunion-log.txt";
  function mlog(s) { try { var f = new File(LG, "a"); f.write(new Date().toISOString().substr(11, 12) + " [mirror-hud] " + s + "\n"); f.close(); } catch (e) {} }
  // >>> pure (no Il2Cpp until "<<< pure": exercised by tools/hudmirror-mock.mjs against a recorded HUD tree)
  // pieces that are opened so the things inside them are flipped one by one; everything else moves as one block
  var OPEN = /^(Left|Right|Bottom|pfb_common_menu_point|FriendStatusManager|PlayerStatusManager|PlayerStatusMini|pfb_ui_battle_tactics|CutsceneSkipper|LbComboCommunication|pfb_ui_battle_player_status|pfb_ui_battle_player_skill_frame|EffectParticle|TargetGroup|pfb_ui_battle_phase_target|LookTarget|pfb_ui_battle_friend_status_\d|pfb_ui_battle_friend_status_mini_\d|pfb_ui_battle_player_status_mini|TutorialFocus|StatusRoot|SkillRoot)$/;
  var MAX_OPEN_DEPTH = 8;
  // target labels: the text directly inside them is re-aligned as well (TextMeshPro alignment: low byte 1 = left, 2 = centre, 4 = right)
  var LABELS = /^(pfb_ui_battle_phase_target|LookTarget)$/;
  function mirrorAlign(v) { var h = v & 0xFF; return (v & ~0xFF) | (h & ~5) | ((h & 1) ? 4 : 0) | ((h & 4) ? 1 : 0); }
  function z(n) { return n === 0 ? 0 : n; }   // -0 -> 0
  function g2(n) { return z(Math.round(n * 100) / 100).toString(); }
  function mirrorGeo(g) { return { amin: [z(1 - g.amax[0]), g.amin[1]], amax: [z(1 - g.amin[0]), g.amax[1]], piv: [z(1 - g.piv[0]), g.piv[1]], pos: [z(-g.pos[0]), g.pos[1]] }; }
  // A: key(t), name(t), isRect(t), geo(t), apply(t, from, to), tweens(t) -> count, kids(t), alignFlip(t) -> count
  function mirrorTree(A, t, depth, done, out, inLabel) {
    var k = A.key(t); if (done.has(k)) return;
    var nm = A.name(t);
    if (A.isRect(t)) {
      var g = A.geo(t), m = mirrorGeo(g);
      A.apply(t, g, m); done.set(k, m);
      var tw = A.tweens(t), al = inLabel ? A.alignFlip(t) : 0;
      out.push(new Array(depth + 1).join("  ") + nm + ": anchor x " + g2(g.amin[0]) + ".." + g2(g.amax[0]) + " -> " + g2(m.amin[0]) + ".." + g2(m.amax[0]) + ", pivot x " + g2(g.piv[0]) + " -> " + g2(m.piv[0]) + ", pos x " + g2(g.pos[0]) + " -> " + g2(m.pos[0]) +
        (tw ? ", " + tw + " slide animation(s) flipped" : "") + (al ? ", " + al + " text(s) re-aligned" : ""));
    }
    if (depth < MAX_OPEN_DEPTH && OPEN.test(nm)) { var kids = A.kids(t), inL = LABELS.test(nm); for (var i = 0; i < kids.length; i++) mirrorTree(A, kids[i], depth + 1, done, out, inL); }
  }
  // what is flipped (paths under 2DUICanvas/SafeArea)
  var FLIP_SAFE = ["Left", "Right", "Bottom", "Over/PlayerStatusMini", "Over/CutsceneSkipper", "Over/LbComboCommunication"];
  // enemy-bar keep-out areas (under the HUD itself): NOT flipped - anchors and pivot must stay; only x moves. For a
  // full-width piece with pivot p, x and width change s, the mirror is:
  var CLAMP_HUD = ["3DUICanvas/Front/ClampSafeArea/ClampArea", "3DUICanvas/Front/ClampSafeArea/ClampAreaTrimmingPhaseLine"];
  function clampX(pos, sizeDx, pivX) { return z(-pos - sizeDx + 2 * pivX * sizeDx); }
  var TACTICS = "Bottom/pfb_ui_battle_tactics";   // the stance diamond: the game anchors it at x 1, mirrored it sits at 0 - how an already mirrored HUD is told apart
  var LABEL = "Bottom/PlayerStatusManager/pfb_ui_battle_player_status/StatusRoot/pfb_ui_battle_phase_target";   // main panel's target label
  // Without the icon layout mod the label sits at x 0 (mirror: 0). With it the icon layout mod moves it by targetdx.
  // 10-07 to 10-20 it was put just left of the main panel (-(panel width + gap)), when the label sat beside the panel.
  // 10-21 (Ed, screenshot): his layout puts every target label above its panel, and the main one sat a panel's width to
  // the left of the party ones. Now the mirror of the normal HUD's place: the normal HUD has it at x targetdx, so the
  // mirror has it at -targetdx. 10-21 (Ed: the labels jumped): the game puts a label back at x 0 now and then, and the
  // icon layout mod then applied +targetdx from 0. Now the label is left at the mirrored x 0 and the icon layout mod,
  // knowing the Mirror HUD is on, applies -targetdx itself, every time.
  function labelFinal(dx) { return z(-dx); }
  function labelX(dx) { return 0; }
  // ---- away from the mirror on purpose. All x values are AFTER the flip.
  // The skill buttons (SkillButtons' children) are NOT flipped at all: they keep the game's order and their own x.
  //   game x in SkillButtons: skill 1 -256, 2 -128, 3 0, 4 128, 5 256, Ultimate 384, Tuning 512 (one slot = 128)
  var BOT = "Bottom/PlayerStatusManager/pfb_ui_battle_player_status/", SR = BOT + "StatusRoot/", FRAME = BOT + "TutorialFocus/SkillRoot/pfb_ui_battle_player_skill_frame/";
  var SLOT = 128;                 // one skill slot, in the bar's own units
  var BAR_SCALE = 0.9;            // the bar (TutorialFocus) is drawn at 90 %
  var BAR_DX = -2 * SLOT * BAR_SCALE;        // -230.4: the bar slides two slots left (TutorialFocus is positioned outside its own scale)
  var SKILL_DX = -SLOT;                      // -128: skills 1-5 and Ultimate one slot left -> -384 .. 256, the six places the mirrored bar has
  var RESTORE_DX = 2 * SLOT;                 // +256: the restore button stays where the mirror put it
  var BTN_DX = 6 * SLOT * BAR_SCALE - 0.4;   // +690.8: Limit / Summon / Enemy Skill end with their right edge on Tuning's left edge
  var DESC_DX = 46;                          // +46: the description's lines start 12 px (at 960 wide) past the diamond's art
  // Tuning needs no move: unflipped it sits at 512, which is where it belongs (next to the main panel) once the bar has slid.
  function same(x) { return x; }
  function by(d) { return function (x) { return x + d; }; }
  var SKILLS = ["pfb_ui_battle_skill_button_1", "pfb_ui_battle_skill_button_2", "pfb_ui_battle_skill_button_3", "pfb_ui_battle_skill_button_4", "pfb_ui_battle_skill_button_5", "pfb_ui_battle_legendary_skill_button"];
  // { path, what, pos, start, end }: pos moves the piece; start / end move its slide animation's two ends (default: like pos)
  var MOVES = [
    { path: TACTICS + "/Description", what: "stance description", pos: by(DESC_DX) },
    { path: BOT + "TutorialFocus", what: "command bar", pos: by(BAR_DX) }
  ].concat(SKILLS.map(function (n, i) { return { path: FRAME + "SkillButtons/" + n, what: i < 5 ? "skill " + (i + 1) : "Ultimate skill", pos: by(SKILL_DX), start: same, end: same }; })).concat([   // their slide has x 0 (not animated in x)
    { path: FRAME + "pfb_ui_battle_restore_skill_button", what: "restore button", pos: by(RESTORE_DX) },
    { path: SR + "pfb_ui_battle_special_skill_button_limit_break", what: "main Limit button", pos: by(BTN_DX) },
    { path: SR + "pfb_ui_battle_special_skill_button_summon", what: "main Summon button", pos: by(BTN_DX) },
    { path: SR + "pfb_ui_battle_special_skill_button_ability_enemy", what: "main Enemy Skill button", pos: by(BTN_DX) },
    { path: SR + "EffectParticle/pfb_eff_ui_battle_lb_icon", what: "button sparkle (limit)", pos: by(BTN_DX) },
    { path: SR + "EffectParticle/pfb_eff_ui_battle_ss_icon", what: "button sparkle (summon)", pos: by(BTN_DX) },
    { path: SR + "EffectParticle/pfb_eff_ui_battle_ae_icon", what: "button sparkle (enemy skill)", pos: by(BTN_DX) },
    { path: SR + "LimitBreakChargedAnimation", what: "limit-charged trail (its far end only)", pos: same, start: same, end: by(BTN_DX) }
  ]);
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
  // fine placement: key -> [path under SafeArea (null: found at run time), x-only]
  var SCORE_LOOKS = ["Normal", "Good", "Excellent", "Fever"];
  var TUNE = {
    score: ["Left/pfb_ui_battle_score", false], time: ["Right/pfb_ui_battle_limit_time", false], tactics: [TACTICS, false],
    bar: [BOT + "TutorialFocus", false], main: [SR + "CharacterInfoRoot", true], tuning: [FRAME + "SkillButtons/pfb_ui_battle_over_accel_button", false],
    tuning1: [{ party: 1, re: /over_accel/ }, false], tuning2: [{ party: 2, re: /over_accel/ }, false],
    // the Limit button and what moves with it: the main panel's Limit / Summon / Enemy Skill slot and its sparkles; a party
    // panel's special buttons and sparkles, found by name under its StatusRoot
    lb: [[SR + "pfb_ui_battle_special_skill_button_limit_break", SR + "pfb_ui_battle_special_skill_button_summon", SR + "pfb_ui_battle_special_skill_button_ability_enemy",
          SR + "EffectParticle/pfb_eff_ui_battle_lb_icon", SR + "EffectParticle/pfb_eff_ui_battle_ss_icon", SR + "EffectParticle/pfb_eff_ui_battle_ae_icon"], false],
    lb1: [{ party: 1, re: /special_skill_button/, fx: true }, false], lb2: [{ party: 2, re: /special_skill_button/, fx: true }, false],
    // inside the score (read in Ed's fight 10-21): four looks, one shown at a time as the score grows - Normal, Good,
    // Excellent, Fever - each with its own word (ScoreLabelText, "DAMAGE") and its own bar under the number (Line)
    dmglabel: [SCORE_LOOKS.map(function (l) { return "Left/pfb_ui_battle_score/" + l + "/ScoreLabelText"; }), false],
    scorebar: [SCORE_LOOKS.map(function (l) { return "Left/pfb_ui_battle_score/" + l + "/Line"; }), false]
  };
  // Ed's numbers (10-21, from the slider window); <game>\ffec-tune.json still overrides them
  var MIRROR_TUNE = { scorex: -40, scorey: 0, timex: 76, timey: 0, tacticsx: 0, tacticsy: 10, barx: 20, bary: 0, mainx: 0,
                      tuningx: -22, tuningy: 0, tuning1x: -12, tuning1y: -4, tuning2x: -12, tuning2y: -4,
                      lbx: 10, lby: 0, lb1x: -10, lb1y: -4, lb2x: -10, lb2y: -4,
                      dmglabelx: 228, dmglabely: 0, scorebarx: 300, scorebary: 0 };
  function tuneValues(file) {   // MIRROR_TUNE with the file's numbers (-600..600) over it
    var out = {}, k, v;
    for (k in MIRROR_TUNE) { v = file && typeof file[k] === "number" ? file[k] : MIRROR_TUNE[k]; out[k] = (v >= -600 && v <= 600) ? v : MIRROR_TUNE[k]; }
    return out;
  }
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
          count: TR.method("get_childCount", 0), child: TR.method("GetChild", 1), find: TR.method("Find", 1),
          gAmin: RT.method("get_anchorMin", 0), gAmax: RT.method("get_anchorMax", 0), gPiv: RT.method("get_pivot", 0), gPos: RT.method("get_anchoredPosition", 0), gSize: RT.method("get_sizeDelta", 0),
          sAmin: RT.method("set_anchorMin", 1), sAmax: RT.method("set_anchorMax", 1), sPiv: RT.method("set_pivot", 1), sPos: RT.method("set_anchoredPosition", 1)
        };
        var getComps = GO.methods.filter(function (x) { return x.name === "GetComponents" && x.parameterCount === 1 && !x.isGeneric && x.parameters[0].type.name === "System.Type"; })[0];
        if (!getComps) { mlog("NOT installed: GameObject.GetComponents(Type) not found"); return; }
        var HUD = cs.class("Command.Battle.HUD"), ICONS = cs.class("Command.Battle.CharacterStatusEffectIconPresenter");
        function xy(v) { return [v.field("x").value, v.field("y").value]; }
        function set2(t, getter, setter, p) { var v = getter.bind(t).invoke(); v.field("x").value = p[0]; v.field("y").value = p[1]; setter.bind(t).invoke(v); }
        function nameOf(t) { var s = M.name.bind(M.go.bind(t).invoke()).invoke().content; return s == null ? "?" : s; }
        // a Vector2 stored inside an object: x -> fn(x), in place, read back
        function mapX(owner, field, label, fn) {
          var f = owner.field(field).value.field("x"), want = fn(f.value);
          f.value = want;
          var after = owner.field(field).value.field("x").value;
          if (Math.abs(after - want) > 0.01) warn(label + "." + field + ": wrote " + want + ", reads back " + after);
        }
        function neg(x) { return -x; }
        function compsOf(t) { return getComps.bind(M.go.bind(t).invoke()).invoke(CompType); }
        function tweensOf(t, start, end) {
          var arr = compsOf(t), n = 0;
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
        var stat = { tweens: 0, texts: 0 };
        var A = {
          key: function (t) { return t.handle.toString(); }, name: nameOf, isRect: function (t) { return t.class.name === "RectTransform"; },
          geo: function (t) { return { amin: xy(M.gAmin.bind(t).invoke()), amax: xy(M.gAmax.bind(t).invoke()), piv: xy(M.gPiv.bind(t).invoke()), pos: xy(M.gPos.bind(t).invoke()) }; },
          apply: function (t, from, to) {
            if (to.amin[0] > from.amax[0]) { set2(t, M.gAmax, M.sAmax, to.amax); set2(t, M.gAmin, M.sAmin, to.amin); }
            else { set2(t, M.gAmin, M.sAmin, to.amin); set2(t, M.gAmax, M.sAmax, to.amax); }
            set2(t, M.gPiv, M.sPiv, to.piv); set2(t, M.gPos, M.sPos, to.pos);
            nodes.set(t.handle.toString(), t);
          },
          tweens: function (t) { var n = tweensOf(t, neg, neg); stat.tweens += n; return n; },
          alignFlip: function (t) {
            var arr = compsOf(t), n = 0;
            for (var i = 0; i < arr.length; i++) {
              var c = arr.get(i); if (c.isNull() || c.class.name !== "TextMeshProUGUI") continue;
              var v = c.method("get_alignment", 0).invoke(), f = v.field("value__"), before = f.value, want = mirrorAlign(before);
              if (want === before) continue;
              f.value = want; c.method("set_alignment", 1).invoke(v);
              var after = c.method("get_alignment", 0).invoke().field("value__").value;
              if (after !== want) warn(nameOf(t) + ": text alignment wrote " + want + ", reads back " + after); else n++;
            }
            stat.texts += n; return n;
          },
          kids: function (t) { var n = M.count.bind(t).invoke(), out = []; for (var c = 0; c < n; c++) out.push(M.child.bind(t).invoke(c)); return out; }
        };
        function findT(root, path) { var t = M.find.bind(root).invoke(I.string(path)); return t.isNull() ? null : t; }
        function posX(t) { return xy(M.gPos.bind(t).invoke())[0]; }
        function setPosX(t, x) { var p = xy(M.gPos.bind(t).invoke()); set2(t, M.gPos, M.sPos, [x, p[1]]); }
        var X = { find: findT, posX: posX, setPosX: setPosX, moveTweens: tweensOf };
        function alive(o) { try { var f = o.tryField("m_CachedPtr"); return !!f && !f.value.isNull(); } catch (e) { return false; } }

        var on = false, iconDx = 0;                       // read once per fight (HUD.SetupAsync)
        var tuneSafe = null, tuneRef = null, tuneMoved = {}, tuneLogged = {}, tuneVals = tuneValues(null), tuneSig = "", TF = GD + "/ffec-tune.json";
        var hud = null, doneFor = "", busy = false, fails = 0, fights = 0, kept = 0;
        var done = new Map(), nodes = new Map(), moved = new Map(), labelT = null, labelWant = 0, appliedAt = 0, checks = 0, statusCalls = 0;
        function apply() {
          if (!on || !hud || busy) return;
          var h = hud.toString();
          if (h === doneFor) { check(); return; }
          busy = true;
          try {
            var H = new I.Object(hud); if (!alive(H)) { busy = false; return; }
            var hudT = M.tr.bind(H).invoke(), safe = findT(hudT, "2DUICanvas/SafeArea");
            if (!safe) { warn("2DUICanvas/SafeArea not found under the HUD - nothing changed"); doneFor = h; busy = false; return; }
            doneFor = h; appliedAt = 0; checks = 0;
            var tac = findT(safe, TACTICS);
            if (!tac) { warn("stance diamond (" + TACTICS + ") not found - HUD left as the game built it"); busy = false; return; }
            var ax = xy(M.gAmin.bind(tac).invoke())[0];
            if (Math.abs(ax - 1) > 0.001) { if (kept++ < 6) mlog("this HUD is already mirrored (stance diamond anchored at x " + g2(ax) + ") - left as it is"); busy = false; return; }
            done = new Map(); nodes = new Map(); moved = new Map(); stat.tweens = 0; stat.texts = 0; labelT = null;
            var out = [], out2 = [], i, t, areas = 0;
            for (i = 0; i < FLIP_SAFE.length; i++) {
              t = findT(safe, FLIP_SAFE[i]);
              if (!t) { warn(FLIP_SAFE[i] + " not found - skipped"); continue; }
              mirrorTree(A, t, 1, done, out, false);
            }
            for (i = 0; i < CLAMP_HUD.length; i++) {
              t = findT(hudT, CLAMP_HUD[i]); if (!t) { warn(CLAMP_HUD[i] + " not found - skipped"); continue; }
              var g = A.geo(t), sdx = xy(M.gSize.bind(t).invoke())[0];
              if (Math.abs(g.amin[0]) > 0.001 || Math.abs(g.amax[0] - 1) > 0.001) { warn(nameOf(t) + ": not a full-width area (anchor x " + g2(g.amin[0]) + ".." + g2(g.amax[0]) + ") - left alone"); continue; }
              setPosX(t, clampX(g.pos[0], sdx, g.piv[0])); areas++;
            }
            applyMoves(X, safe, moved, out2);
            for (i = 0; i < out2.length; i++) if (out2[i].charAt(0) === "!") warn(out2[i].substring(2));
            var lab = "not found";
            labelT = findT(safe, LABEL);
            if (labelT) {
              var was = -posX(labelT);   // its x before the flip above
              if (Math.abs(was) > 0.01 && Math.abs(was - iconDx) > 0.01) warn("main target label was at x " + g2(was) + " before the flip - expected 0" + (iconDx ? " or " + iconDx : "") + "; its end position may be off");
              labelWant = labelFinal(iconDx); setPosX(labelT, labelX(iconDx));
              lab = "x " + g2(labelX(iconDx)) + (iconDx ? " (the icon layout mod carries it to " + labelWant + ")" : "");
            } else warn("main target label not found");
            appliedAt = Date.now(); statusCalls = 0; tuneSafe = safe; tuneMoved = {}; tuneLogged = {};
            // tune() polls tuneSafe every second, also after the fight: hold it so the GC cannot free / reuse it under us
            if (tuneRef) { try { tuneRef.free(); } catch (e) { } } tuneRef = null; try { tuneRef = safe.ref(false); } catch (e) { }
            if (fights++ < 12) mlog("mirrored: " + done.size + " pieces flipped (" + stat.tweens + " slide animations, " + stat.texts + " label texts), " + areas + " enemy-bar areas moved, " + moved.size + " pieces placed, main target label " + lab);
          } catch (e) { doneFor = h; if (fails++ < 8) mlog("! mirroring failed part-way: " + e); }
          busy = false;
        }
        // two later looks: did the game put anything back? (anchors and pivot only - positions are animated by the game)
        function check() {
          if (checks >= 2 || !appliedAt) return;
          var due = [2000, 12000][checks]; if (Date.now() - appliedAt < due) return;
          checks++;
          try {
            var back = [], off = [];
            done.forEach(function (want, k) {
              var t = nodes.get(k); if (!t || !alive(t)) return;
              var g = A.geo(t);
              if (Math.abs(g.amin[0] - want.amin[0]) > 0.001 || Math.abs(g.amax[0] - want.amax[0]) > 0.001 || Math.abs(g.piv[0] - want.piv[0]) > 0.001) back.push(nameOf(t));
            });
            moved.forEach(function (m, what) { if (!alive(m.t)) return; var x = posX(m.t), tm = tuneMoved[m.t.handle.toString()], want = tm ? tm.wx : m.x; if (Math.abs(x - want) > 0.5) off.push(what + " x " + g2(x) + " (set " + g2(m.x) + ")"); });
            var lx = (labelT && alive(labelT)) ? posX(labelT) : null, labOff = lx !== null && Math.abs(lx - labelWant) > 0.5;
            if (back.length || off.length || labOff || fights <= 12)
              mlog("after " + (due / 1000) + " s: " + back.length + " of " + done.size + " flipped pieces put back by the game" + (back.length ? " (" + back.slice(0, 8).join(", ") + ")" : "") +
                ", " + off.length + " of " + moved.size + " placed pieces moved" + (off.length ? " (" + off.slice(0, 8).join("; ") + ")" : "") +
                (lx !== null ? ", main target label x " + g2(lx) + " (aim " + labelWant + ")" : "") + (checks === 2 ? "; HUD status updates since the flip: " + statusCalls : ""));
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
        // once per fight: read the option. A new fight builds its HUD again, so the next status update mirrors it.
        function readOption() {
          var j = features(), d;
          on = !!j && j.hudmirror === true;
          iconDx = 0;
          if (on && j.iconrows === true) { d = parseFloat(j.targetdx); iconDx = (d >= -600 && d <= 600) ? d : -18; }   // 10-21: the icon layout mod takes -600..600 now (Ed's package)
          doneFor = ""; hud = null;   // 10-30 (audit): a new fight - the last fight's HUD may be freed; the HUD watches set it again
          arm(on);
        }
        HOOK.attach(HUD.method("SetupAsync").virtualAddress, { onEnter: function () { try { readOption(); } catch (e) { if (fails++ < 8) mlog("! option read failed: " + e); } } });
        readOption();
        // fine placement (10-21): every second, on the game thread, each piece goes to (where the mirror / the game put it)
        // + its (x, y). A position that is not our last write is the game's (or the mirror's) and becomes the new base.
        function kids(t, re, out) {
          for (var c = 0, cn = M.count.bind(t).invoke(); c < cn; c++) { var k = M.child.bind(t).invoke(c); if (re.test(nameOf(k))) out.push(k); }
        }
        function tuneTargets(key) {   // the transforms one slider moves
          var spec = TUNE[key][0], out = [];
          if (Array.isArray(spec)) { spec.forEach(function (p) { var t = findT(tuneSafe, p); if (t) out.push(t); }); return out; }
          if (typeof spec === "string") { var t1 = findT(tuneSafe, spec); return t1 ? [t1] : out; }
          var sr = findT(tuneSafe, "Left/FriendStatusManager/pfb_ui_battle_friend_status_" + spec.party + "/TutorialFocus/StatusRoot");
          if (!sr) return out;
          kids(sr, spec.re, out);
          if (spec.fx) { var fx = findT(sr, "EffectParticle"); if (fx) kids(fx, /pfb_eff_ui_battle_(lb|ss|ae)_icon/, out); }
          if (!tuneLogged[key + "?"]) { tuneLogged[key + "?"] = true; mlog("tune " + key + ": moves " + (out.length ? out.map(nameOf).join(", ") : "nothing found")); }
          return out;
        }
        function tune() {
          if (!on || !tuneSafe) return;
          if (!alive(tuneSafe)) { tuneSafe = null; if (tuneRef) { try { tuneRef.free(); } catch (e) { } tuneRef = null; } return; }   // the fight's HUD is gone
          Object.keys(TUNE).forEach(function (key) {
            var dx = tuneVals[key + "x"] || 0, dy = TUNE[key][1] ? 0 : (tuneVals[key + "y"] || 0);
            var ts = tuneTargets(key);
            if (!ts.length) { if (!tuneLogged[key + "!"]) { tuneLogged[key + "!"] = true; if (dx || dy) warn("tune " + key + ": not found"); } return; }
            ts.forEach(function (t, i) {
              var h = t.handle.toString(), p = xy(M.gPos.bind(t).invoke()), m = tuneMoved[h];
              var bx = (m && Math.abs(p[0] - m.wx) < 0.01) ? m.bx : p[0], by = (m && Math.abs(p[1] - m.wy) < 0.01) ? m.by : p[1];
              if (!m && !dx && !dy) return;                 // never touched and nothing asked: leave it to the game
              var wx = bx + dx, wy = by + dy;
              if (Math.abs(p[0] - wx) > 0.01 || Math.abs(p[1] - wy) > 0.01) set2(t, M.gPos, M.sPos, [wx, wy]);
              tuneMoved[h] = { bx: bx, by: by, wx: wx, wy: wy };
              var lk = key + i + ":" + dx + "," + dy;
              if (!tuneLogged[lk]) { tuneLogged[lk] = true; mlog("tune " + key + " " + nameOf(t) + ": (" + g2(bx) + "," + g2(by) + ") + (" + dx + "," + dy + ") -> (" + g2(wx) + "," + g2(wy) + ")"); }
            });
          });
        }
        setInterval(function () {
          if (!on || !tuneSafe) return;   // 11-30: the tune file is only used in a mirrored fight: no read otherwise
          var j = null; try { j = JSON.parse(File.readAllText(TF).replace(/^\uFEFF/, "")); } catch (e) { }
          tuneVals = tuneValues(j);
          var sig = JSON.stringify(tuneVals);
          if (sig !== tuneSig) { tuneSig = sig; mlog("tune values: " + sig); }
          I.perform(function () { try { tune(); } catch (e) { if (fails++ < 8) mlog("! tune: " + e); } }, "main");
        }, 1000);
        mlog("ready (on=" + on + ")");
      } catch (e) { mlog("NOT installed: " + e); }
    });
  }
  install();
})();
;
