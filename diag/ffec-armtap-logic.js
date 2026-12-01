// 12-01: taken as-is from the iOS server update (816cf1ce8b04, Jabro's tools/phone-port.py build on our bridge) so our
// bundle carries it too. Turn it off for a test with "modsoff": ["ffec-armtap-logic"] in ffec-features.json.
// ---- ffec-alexander-arm-tap (iOS, built from mods/alexander-arm-tap.js by tools/phone-port.py, on Nyx's iOS bridge)
// ---- ffec-alexander-arm-tap (11-13, owner: "the area to tap to select one arm or another is really small ... just the
// health bar"; Alexander's Rhad-style arms; was probe-armtap, live for all PCs 11-13). Why it is small: a tap on the 3D scene is a physics ray
// (Command.Battle.TargetSelector) that hits the enemies' CharacterBody._raycastColliders. Alexander's arms are Rhad's hand
// markers (generic part monster 066): an invisible object standing in an enemy slot with ONE sphere collider, radius 1,
// right behind its HP bar - nowhere near the arm you see. This mod moves each arm marker's sphere onto Alexander's real
// arm (centre = his L_/R_Forearm_a bone, the elbow, re-read every 0.1 s so it follows the animation) and sets its radius
// to RADIUS x his upper-arm-to-hand length. The marker itself, its HP bar and everything else stay where they are.
// Which marker gets which arm: the one standing nearer that arm (so the bar and the tap area are on the same side).
// Tune without a new build: <game>\ffec-armtap.json {"radius": 0.6, "bone": "forearm"|"hand"|"mid"} (read at each fight).
// Logged as [armtap] in <game>\ffec-gadget.log: old and new sphere on screen (centre, radius in pixels).
// Does nothing outside a fight with Alexander (body mo590 + arm markers mo066).
(function () {
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var GD = getenv('HOME') + '/Documents/ffec';
  var LG = GD.replace(/\/ffec$/, "") + "/Reunion-log.txt", logs = 0;
  function ilog(s) { if (logs++ > 120) return; try { var f = new File(LG, "a"); f.write(new Date().toISOString().substr(11, 12) + " [armtap] " + s + "\n"); f.close(); } catch (e) {} }
  var I = globalThis.Il2Cpp;
  if (!I) { ilog("NOT installed: no Il2Cpp bridge"); return; }
  function config() {
    var c = { radius: 0.6, bone: "forearm" };
    try { var j = JSON.parse(File.readAllText(GD + "/ffec-armtap.json")); if (+j.radius > 0) c.radius = +j.radius; if (j.bone) c.bone = "" + j.bone; } catch (e) {}
    return c;
  }
  I.perform(function () {
    try {
      function find(name) {
        var all = I.domain.assemblies;
        for (var i = 0; i < all.length; i++) { var c = all[i].image.tryClass(name); if (c) return c; }
        return null;
      }
      var Canvas = find("UnityEngine.Canvas"), HUD = find("Command.Battle.HUD"), UO = find("UnityEngine.Object");
      var CB = find("Command.CharacterBody"), TR = find("UnityEngine.Transform"), CAM = find("UnityEngine.Camera");
      if (!Canvas || !HUD || !UO || !CB || !TR || !CAM) { ilog("NOT installed: a class is missing"); return; }
      var OPI = UO.method("op_Implicit", 1);   // 11-30: looked up once, not on every check
      function alive(o) { try { return !!o && !o.isNull() && OPI.invoke(o); } catch (e) { return false; } }
      function goName(c) { try { return c.method("get_gameObject").invoke().method("get_name").invoke().content || "?"; } catch (e) { return "?"; } }
      function tf(c) { return c.method("get_transform").invoke(); }
      function pos(t) { return t.method("get_position").invoke(); }
      function xyz(v) { return [v.field("x").value, v.field("y").value, v.field("z").value]; }
      function dist(a, b) { var p = xyz(a), q = xyz(b); return Math.sqrt((p[0] - q[0]) * (p[0] - q[0]) + (p[1] - q[1]) * (p[1] - q[1]) + (p[2] - q[2]) * (p[2] - q[2])); }
      function screen(v) {   // [x, y] pixels, or null
        try { var cam = CAM.method("get_main").invoke(); if (!alive(cam)) return null; var s = xyz(cam.method("WorldToScreenPoint", 1).invoke(v)); return s[2] > 0 ? [Math.round(s[0]), Math.round(s[1])] : null; } catch (e) { return null; }
      }
      function screenRadius(center, r) {   // a world sphere's radius in pixels (camera's right axis)
        try {
          var cam = CAM.method("get_main").invoke(), right = xyz(tf(cam).method("get_right").invoke());
          var edge = pos(tf(cam)); var c = xyz(center);
          edge.field("x").value = c[0] + right[0] * r; edge.field("y").value = c[1] + right[1] * r; edge.field("z").value = c[2] + right[2] * r;
          var a = screen(center), b = screen(edge); return a && b ? Math.round(Math.sqrt((a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1]))) : -1;
        } catch (e) { return -1; }
      }
      var st = null, fails = 0;   // st: {cfg, arms:[{marker, col, bone:[t1,t2?], armLen}], body}
      function bones(body) {   // name -> Transform under Alexander's body
        var out = {}, arr = body.method("GetComponentsInChildren", 2).invoke(TR.type.object, true);
        for (var i = 0; i < arr.length; i++) { var t = arr.get(i), n = goName(t); if (/^[LR]_(UpperArm|Forearm|Hand)_a$/.test(n)) out[n] = t.ref(false); }
        return out;
      }
      function setup() {
        var all = UO.method("FindObjectsOfType", 1).invoke(CB.type.object), body = null, markers = [];
        for (var i = 0; i < all.length; i++) { var c = all.get(i), n = goName(c); if (/mo590/.test(n)) body = c; else if (/mo066/.test(n)) markers.push(c); }
        if (!body || markers.length < 1) return null;
        var B = bones(body); if (!B.L_Forearm_a || !B.R_Forearm_a) { ilog("no arm bones on " + goName(body)); freeAll(B); return null; }
        var cfg = config(), arms = [];
        markers.forEach(function (m) {
          var cols = m.field("_raycastColliders").value; if (!cols || cols.length < 1) return;
          var mp = pos(tf(m)), side = dist(mp, pos(B.L_Forearm_a.target)) <= dist(mp, pos(B.R_Forearm_a.target)) ? "L" : "R";
          arms.push({ m: m.ref(false), col: cols.get(0).ref(false), side: side, name: goName(m) });
        });
        if (arms.length === 2 && arms[0].side === arms[1].side) {   // both nearer one arm: the nearer of the two keeps it
          var s = arms[0].side, o = s === "L" ? "R" : "L", f = B[s + "_Forearm_a"].target;
          if (dist(pos(tf(arms[0].m.target)), pos(f)) <= dist(pos(tf(arms[1].m.target)), pos(f))) arms[1].side = o; else arms[0].side = o;
        }
        arms.forEach(function (a) {
          var s = a.side; a.up = B[s + "_UpperArm_a"]; a.fore = B[s + "_Forearm_a"]; a.hand = B[s + "_Hand_a"];
          a.len = a.up && a.hand ? dist(pos(a.up.target), pos(a.hand.target)) : 2.5;
          var col = a.col.target, ct = tf(col), oc = ct.method("TransformPoint", 1).invoke(col.method("get_center").invoke()), orad = col.method("get_radius").invoke();
          a.logged = false;
          ilog(a.name + " -> " + s + " arm (arm length " + a.len.toFixed(2) + "); old sphere r " + orad.toFixed(2) + " at screen " + JSON.stringify(screen(oc)) + " r " + screenRadius(oc, orad) + " px");
        });
        ilog("set up: body " + goName(body) + ", " + arms.length + " arm markers, radius " + cfg.radius + " x arm length, bone " + cfg.bone);
        return { cfg: cfg, arms: arms, body: body.ref(false), B: B };   // B: every bone handle, freed together in drop() (11-30: the unused side's were never freed)
      }
      function freeAll(B) { for (var k in B) { try { B[k].free(); } catch (e) {} } }
      function drop() { if (!st) return; st.arms.forEach(function (a) { [a.m, a.col].forEach(function (h) { try { h && h.free(); } catch (e) {} }); }); freeAll(st.B); try { st.body.free(); } catch (e) {} st = null; }
      function apply() {
        var ok = 0;
        st.arms.forEach(function (a) {
          var col = a.col.target; if (!alive(col)) return;
          var c = st.cfg.bone === "hand" && a.hand ? pos(a.hand.target) : pos(a.fore.target);
          if (st.cfg.bone === "mid" && a.hand) { var h = xyz(pos(a.hand.target)), f = xyz(c); c.field("x").value = (h[0] + f[0]) / 2; c.field("y").value = (h[1] + f[1]) / 2; c.field("z").value = (h[2] + f[2]) / 2; }
          var ct = tf(col), local = ct.method("InverseTransformPoint", 1).invoke(c);
          var sc = xyz(ct.method("get_lossyScale").invoke())[0] || 1, r = st.cfg.radius * a.len;
          col.method("set_center", 1).invoke(local); col.method("set_radius", 1).invoke(r / Math.abs(sc));
          if (!a.logged) { a.logged = true; ilog(a.name + " new sphere r " + r.toFixed(2) + " at screen " + JSON.stringify(screen(c)) + " r " + screenRadius(c, r) + " px"); }
          ok++;
        });
        return ok;
      }
      var fightFails = 0;
      function inFight() { try { return UO.method("FindObjectsOfType", 1).invoke(HUD.type.object).length > 0; } catch (e) { if (fightFails++ < 4) ilog("fight check: " + e); return false; } }
      var LOOK_MS = 100, RESCAN_MS = 2000, OTHER_FIGHT_MS = 10000, lookedAt = 0, scannedAt = 0, busy = false, otherFight = false;
      var tick = Canvas.method("SendWillRenderCanvases", 0);
      var FRAME = globalThis.__ffecFrame || (globalThis.__ffecFrame = (function () { var L = {}; function one(addr, kind) { var k = kind + addr, l = L[k]; if (l) return l; l = L[k] = []; var h = {}; h[kind] = function () { for (var i = 0; i < l.length; i++) try { l[i].call(this); } catch (e) {} }; HOOK.attach(addr, h); return l; } return function (addr, cb) { if (!cb.onLeave && typeof ffecFrame === "function") return ffecFrame(addr, cb); if (cb.onEnter) one(addr, "onEnter").push(cb.onEnter); if (cb.onLeave) one(addr, "onLeave").push(cb.onLeave); }; })());   // 11-30: one native listener per side on Canvas.SendWillRenderCanvases (every frame) shared by every mod that works there (all-buff-icons, atb-spacing, stamp-sheet, alexander-arm-tap) - was one each; on Android Nyx's ffecFrame when only onEnter
      FRAME(tick.virtualAddress, {
        onEnter: function () {
          var t = Date.now(); if (busy || t - lookedAt < LOOK_MS) return; lookedAt = t; busy = true;
          try {
            if (st && !alive(st.body.target)) { ilog("fight over"); drop(); }
            // 11-30: a fight without Alexander is rescanned every 10 s, not every 2 s (each scan walks every CharacterBody)
            if (!st) { if (t - scannedAt < (otherFight ? OTHER_FIGHT_MS : RESCAN_MS)) return; scannedAt = t; if (!inFight()) { otherFight = false; return; } st = setup(); otherFight = !st; if (!st) return; }
            if (!apply() && t - scannedAt > RESCAN_MS) { scannedAt = t; drop(); }
          } catch (e) { if (fails++ < 8) ilog("look: " + e); drop(); }
          finally { busy = false; }
        }
      });
      ilog("ready (hooked " + tick.class.name + "." + tick.name + ")");
    } catch (e) { ilog("install: " + e); }
  });
})();
;
