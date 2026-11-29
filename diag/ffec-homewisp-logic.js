/* ffec-homewisp (11-28, iOS port of the Android session's mod-sources/home_wisp.js = Jabro's server build of his PC
 * ffec-home-wisp.js): a materia orb drifts on Home's Top page; tap = a gift from our server (GET /ec/wisp, ?claim=<id>.<n>;
 * the server decides when, rare or not, and what - sent to the gift box). Runs on the iOS bridge (LAZY list).
 * iOS changes: paths under Documents/ffec, log via send ([home-wisp], Reunion-log.txt), no hosts / Steam code (phones
 * only play on our server; the request says x-ffec-phone: 1 and the server goes by the account at this address), starts
 * when the bridge is built (10 s after the mods' load) instead of 22 s. No menu row (as Android / PC).
 * Android's notes: */
// ---- ffec-home-wisp (phone, built from the PC source by tools/android-home-wisp.py; owner 2026-11-28, untested first cut): a wisp that floats around the Home screen; tap it for a
// reward. The SERVER decides everything (ec_wisp.py, /ec/wisp on the game host): when one is up, whether it is rare,
// what it gives (sent to the gift box). This mod only draws it and reports the tap.
//  - Asked while Home is on its Top page (HomeTopScreenPresenter, CurrentContentState 1, as home-music does): GET
//    https://<game host>/ec/wisp with x-steam-id (this PC's Steam login, from steam_api64) through the game's own
//    UnityWebRequest; again after the "in" seconds the server answers (30 s .. 10 min).
//  - Up: a GameObject "ffec-wisp" in Home's ScreenCanvas: a soft halo (Image + Button) with a materia orb drawn by this
//    mod as its child (v2 11-28; a Home sprite only if drawing fails); it drifts on a figure-of-eight, the halo breathes. Rare = gold and
//    bigger, small = a random materia colour per spawn (v4 11-28: green/blue/red/purple/cyan; gold is only ever rare).
//    v5: very rarely a PAIR (2 small, 2 gold or one of each), each tapped and claimed on its own.
//  - Tap: UnityEngine.UI.Button.OnPointerClick with our Button as `this` -> GET /ec/wisp?claim=<id>; the wisp goes at
//    once, and the server's line ("1,200 Blue Crystal - sent to your gift box") shows for 5 s in a copy of a Home text.
// ON unless "homewisp": false in ffec-features.json. Only while the hosts file points at our server. Logged as [home-wisp].
(function () {
  if (globalThis.__ffecHomeWisp) return;
  globalThis.__ffecHomeWisp = true;
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var FF = getenv('HOME') + '/Documents/ffec/ffec-features.json';
  var HOST = "game-q74z3cyn.app.gl.ffviiec.com";
  var SPRITES = [/present/i, /gift/i, /moogle|mog/i, /chocobo/i, /crystal/i, /star/i, /badge/i];
  var nlog = 0;
  function wlog(s) { if (nlog++ > 300) return; try { send("[home-wisp] " + s); } catch (e) {} }
  var on = true, readAt = 0;
  function enabled() {
    var t = Date.now(); if (t - readAt < 1000) return on; readAt = t;
    try { on = JSON.parse(File.readAllText(FF).replace(/^\uFEFF/, "")).homewisp !== false; } catch (e) { on = true; }
    return on;
  }
  var oursVal = false, oursAt = 0;
  function ours() {
    var t = Date.now(); if (t - oursAt < 5000) return oursVal; oursAt = t;
    oursVal = true; try {} // phone: only ever plays on our servers
    catch (e) { oursVal = false; }
    return oursVal;
  }
  function install() {
    var I = globalThis.Il2Cpp;
    if (!I) { wlog("NOT installed: no Il2Cpp bridge"); return; }
    I.perform(function () {
      try {
        var img = I.domain.assembly("Assembly-CSharp").image, core = I.domain.assembly("UnityEngine.CoreModule").image;
        var ui = I.domain.assembly("UnityEngine.UI").image;
        var HOMEP = img.class("Command.OutGame.Home.HomeTopScreenPresenter");
        var UOBJ = core.class("UnityEngine.Object"), GOK = core.class("UnityEngine.GameObject"), RTK = core.class("UnityEngine.RectTransform");
        var IMGK = ui.class("UnityEngine.UI.Image"), BTNK = ui.class("UnityEngine.UI.Button"), RAWK = ui.class("UnityEngine.UI.RawImage");
        var TMPK = I.domain.assembly("Unity.TextMeshPro").image.class("TMPro.TextMeshProUGUI");
        var UWR = I.domain.assembly("UnityEngine.UnityWebRequestModule").image.class("UnityEngine.Networking.UnityWebRequest");
        var OPI = new NativeFunction(UOBJ.method("op_Implicit", 1).virtualAddress, "bool", ["pointer", "pointer"]);
        var INST = UOBJ.methods.filter(function (m) { return m.name === "Instantiate" && !m.isGeneric && m.parameterCount === 2 && m.parameters[1].type.name === "UnityEngine.Transform"; })[0];
        var DESTROY = UOBJ.methods.filter(function (m) { return m.name === "Destroy" && m.parameterCount === 1; })[0];
        var alive = function (o) {
          try {
            if (!o || o.handle.isNull()) return false;
            var k = o.handle.readPointer();
            if (!o.__k) o.__k = k; else if (!k.equals(o.__k)) return false;
            return !!OPI(o.handle, NULL);
          } catch (e) { return false; }
        };
        var nameOf = function (o) { return o.method("get_name").invoke().content || ""; };
        var kidsOf = function (go, k) { return go.method("GetComponentsInChildren").overload("System.Type", "System.Boolean").invoke(k.type.object, true); };
        var getC = function (go, k) { return go.method("GetComponent").overload("System.Type").invoke(k.type.object); };
        var addC = function (go, k) { return go.method("AddComponent").overload("System.Type").invoke(k.type.object); };
        var v2 = function (rt, getter, setter, x, y) { var v = rt.method(getter).invoke(); v.field("x").value = x; v.field("y").value = y; rt.method(setter).invoke(v); };
        var later = function (ms, fn, what) { setTimeout(function () { I.perform(function () { try { fn(); } catch (e) { wlog("! " + what + ": " + (e.stack || e)); } }, "main"); }, ms); };

        // ---- requests: the game's UnityWebRequest (its TLS already trusts our server), polled until done
        var GET = UWR.method("Get", 1);
        var ask = function (path, done) {
          // phone: no Steam id; the server goes by the account this address is playing
          var r = GET.invoke(I.string("https://" + HOST + path)), gc = null;
          try { gc = r.ref(true); } catch (e) {}
          r.method("SetRequestHeader").invoke(I.string("x-ffec-phone"), I.string("1"));
          r.method("SendWebRequest").invoke();
          var t0 = Date.now();
          var poll = function () {
            I.perform(function () {
              var out = null, fin = true;
              try {
                if (!r.method("get_isDone").invoke()) { if (Date.now() - t0 < 15000) { fin = false; setTimeout(poll, 200); return; } wlog(path + ": timed out"); }
                else {
                  var code = Number(r.method("get_responseCode").invoke()), body = "";
                  try { body = r.method("get_downloadHandler").invoke().method("get_text").invoke().content || ""; } catch (e) {}
                  try { out = JSON.parse(body); } catch (e) { wlog(path + ": HTTP " + code + " " + body.slice(0, 120)); }
                }
              } catch (e) { wlog("! " + path + ": " + e); }
              if (!fin) return;
              try { r.method("Dispose").invoke(); } catch (e) {}
              try { if (gc) gc.free(); } catch (e) {}
              try { done(out); } catch (e) { wlog("! " + path + " answer: " + e); }
            }, "main");
          };
          setTimeout(poll, 200);
        };

        // ---- Home on its Top page (as home-music)
        var homeP = null;
        var keepHome = function (a) { homeP = new I.Object(a[0]); alive(homeP); };
        HOOK.attach(HOMEP.method("ScreenWillOpen").virtualAddress, { onEnter: keepHome });
        HOOK.attach(HOMEP.method("SetEvent").virtualAddress, { onEnter: keepHome });   // iOS 11-28: OnOpenComplete is one instruction (b SetEvent) - too short to hook; the function it jumps to instead
        var onTop = function () {
          if (!homeP || !alive(homeP)) return false;
          try {
            var sv = homeP.method("get_CurrentContentState").invoke();
            var st = typeof sv === "object" && sv !== null ? Number(sv.field("value__").value) : Number(sv);
            return st === 1 && !!homeP.method("get_gameObject").invoke().method("get_activeInHierarchy").invoke();
          } catch (e) { return false; }
        };
        var canvasOf = function () {
          var ht = homeP.method("get_transform").invoke();
          for (var c = 0, n = ht.method("get_childCount").invoke(); c < n; c++) { var k = ht.method("GetChild", 1).invoke(c); if (nameOf(k) === "ScreenCanvas") return k; }
          return ht;
        };

        // ---- the wisp
        var spawn = null;            // {id, orbs: [kind..], left: [n..]} from the server
        var t0 = Date.now(), nextAsk = 0, asking = false, spriteLogged = false;
        var pickSprite = function (parent) {
          var imgs = kidsOf(parent.method("get_gameObject").invoke(), IMGK), names = [], best = null, rank = 99;
          for (var i = 0; i < imgs.length; i++) {
            var s = imgs.get(i).method("get_sprite").invoke();
            if (!s || s.isNull()) continue;
            var n = nameOf(s); if (names.length < 40) names.push(n);
            for (var p = 0; p < SPRITES.length && p < rank; p++) if (SPRITES[p].test(n)) { best = s; rank = p; }
          }
          if (!spriteLogged) { spriteLogged = true; wlog("Home sprites: " + names.join(", ")); }
          return best;
        };
        // ---- 11-28 v2 (owner: the borrowed Gifts icon read as a stray button): a materia orb drawn here - a glossy
        // sphere (green small / gold rare, inner glow, slow swirl, specular spot) on a soft halo that breathes. The
        // textures are made once (Texture2D RGBA32 + LoadRawTextureData) and kept, shown on RawImages (as home-music
        // does: Sprite.Create's Rect/Vector2 arguments failed in the bridge, "provided array length does not match
        // number of fields"); the borrowed sprite on an Image is only the fallback if that fails.
        var TEXK = core.class("UnityEngine.Texture2D"), SPRK = core.class("UnityEngine.Sprite");
        var sprites = {}, procFailed = false;
        // v4 11-28 (owner: catch the eye): small wisps take one of these per spawn (hashed from the spawn id, so it keeps
        // its colour while it is up); gold is kept for rare. Bigger orb, stronger halo.
        var PAL = [[0.18, 0.92, 0.42], [0.2, 0.55, 1], [1, 0.25, 0.25], [0.7, 0.35, 1], [0.2, 0.9, 0.95]];
        var GOLD = [1.0, 0.72, 0.16];
        var colIdx = function (id) { var h = 0; for (var i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0; return h % PAL.length; };
        var haloTint = function (c) { return [0.35 + 0.65 * c[0], 0.35 + 0.65 * c[1], 0.35 + 0.65 * c[2]]; };
        var orbPixels = function (N, kind) {
          var b = new Uint8Array(N * N * 4), c = (N - 1) / 2, R = N / 2 - 1.5;
          var base = kind === "rare" ? GOLD : kind.charAt(0) === "c" ? PAL[+kind.slice(1)] : [1, 1, 1];
          var L = [-0.45, 0.55, 0.70], Ln = Math.sqrt(L[0] * L[0] + L[1] * L[1] + L[2] * L[2]);
          for (var y = 0; y < N; y++) for (var x = 0; x < N; x++) {
            var dx = (x - c) / R, dy = (y - c) / R, r = Math.sqrt(dx * dx + dy * dy), o = (y * N + x) * 4;
            if (kind === "halo") {                                  // soft radial glow, white (tinted by the Image)
              var h = Math.max(0, 1 - r); h = h * h * (3 - 2 * h);
              b[o] = b[o + 1] = b[o + 2] = 255; b[o + 3] = Math.round(255 * h * 0.85); continue;
            }
            var edge = Math.max(0, Math.min(1, (1 - r) * R / 1.2));  // ~1px antialiased rim
            if (edge <= 0) continue;
            var rr = Math.min(r, 1), z = Math.sqrt(1 - rr * rr);
            var diff = Math.max(0, (dx * L[0] + dy * L[1] + z * L[2]) / Ln);
            var hx = dx + 0.38, hy = dy - 0.42, spec = Math.max(0, 1 - Math.sqrt(hx * hx + hy * hy) / 0.28); spec = spec * spec;
            var core = Math.pow(Math.max(0, 1 - r / 0.75), 2);      // the glow inside the orb
            var swirl = 0.09 * Math.sin(Math.atan2(dy, dx) * 3 + r * 7);
            var k = 0.30 + 0.62 * diff + swirl, rim = 0.55 + 0.45 * Math.min(1, z * 2.2);
            for (var ch = 0; ch < 3; ch++) {
              var v = base[ch] * k * rim + core * (0.35 + 0.65 * base[ch]) * 0.9 + spec * 0.95;
              b[o + ch] = Math.round(255 * Math.max(0, Math.min(1, v)));
            }
            b[o + 3] = Math.round(255 * edge);
          }
          return b;
        };
        var makeTex = function (kind) {
          if (sprites[kind] && alive(sprites[kind])) return sprites[kind];
          var N = kind === "halo" ? 128 : 160;
          var tex = TEXK.alloc(); tex.method(".ctor", 4).overload("System.Int32", "System.Int32", "UnityEngine.TextureFormat", "System.Boolean").invoke(N, N, 4, false);
          var px = orbPixels(N, kind), mem = Memory.alloc(px.length); mem.writeByteArray(px.buffer);
          var lr = TEXK.methods.filter(function (m) { return m.name === "LoadRawTextureData" && m.parameterCount === 2 && m.parameters[0].type.name === "System.IntPtr"; })[0];
          lr.bind(tex).invoke(mem, px.length);
          try { tex.method("set_wrapMode").invoke(1); } catch (e) {}
          try { tex.method("set_filterMode").invoke(1); } catch (e) {}   // bilinear
          tex.method("Apply", 2).invoke(false, false);
          try { tex.method("set_hideFlags").invoke(32); } catch (e) {}   // DontUnloadUnusedAsset
          sprites[kind] = tex; alive(tex);
          return tex;
        };
        // v5 11-28 (owner): a spawn can be TWO orbs (server "orbs"/"left"); each is its own GameObject + Button and is
        // claimed on its own (?claim=<id>.<n>). Sizes (owner, v4 was "too big"): v3's 84/112 +15% = small 97, rare 129, x0.85 as a pair.
        var ws = [];                 // the orbs up: {go, btn, rt, orbRt, halo, rare, col, n, ph}
        var kill1 = function (w) { if (w.go && alive(w.go)) try { DESTROY.invoke(w.go); } catch (e) {} };
        var kill = function () { ws.forEach(kill1); ws = []; };
        var setCol = function (im, r, g, b, a) { var col = im.method("get_color").invoke(); col.field("r").value = r; col.field("g").value = g; col.field("b").value = b; col.field("a").value = a; im.method("set_color").invoke(col); };
        var centre = function (rt, w, h) {
          v2(rt, "get_anchorMin", "set_anchorMin", 0.5, 0.5); v2(rt, "get_anchorMax", "set_anchorMax", 0.5, 0.5); v2(rt, "get_pivot", "set_pivot", 0.5, 0.5);
          v2(rt, "get_sizeDelta", "set_sizeDelta", w, h); v2(rt, "get_anchoredPosition", "set_anchoredPosition", 0, 0);
        };
        var make1 = function (n, kind, two) {
          var parent = canvasOf(), rare = kind === "rare", layer = 0, S = (rare ? 129 : 97) * (two ? 0.85 : 1);
          var ci = (colIdx(spawn.id) + n * 2) % PAL.length, hc = haloTint(rare ? GOLD : PAL[ci]);   // a pair of smalls never match
          try { layer = parent.method("get_gameObject").invoke().method("get_layer").invoke(); } catch (e) {}
          // root: the halo (its Image is also what the tap hits) + the Button
          var go = GOK.alloc(); go.method(".ctor", 1).invoke(I.string("ffec-wisp"));
          var texH = null, texO = null;
          if (!procFailed) try { texH = makeTex("halo"); texO = makeTex(rare ? "rare" : "c" + ci); }
          catch (e) { procFailed = true; wlog("! drawing the orb failed, borrowing a Home sprite: " + (e.stack || e)); }
          var GK = procFailed ? IMGK : RAWK;
          var halo = addC(go, GK), btn = addC(go, BTNK);
          try { btn.method("set_transition").invoke(0); } catch (e) {}   // no colour tint on press
          var rt = getC(go, RTK); rt.method("SetParent", 2).invoke(parent, false);
          try { go.method("set_layer").invoke(layer); } catch (e) {}
          centre(rt, S * 2.1, S * 2.1);
          // child: the orb
          var og = GOK.alloc(); og.method(".ctor", 1).invoke(I.string("ffec-wisp-orb"));
          var orb = addC(og, GK), orbRt = getC(og, RTK); orbRt.method("SetParent", 2).invoke(rt, false);
          try { og.method("set_layer").invoke(layer); orb.method("set_raycastTarget").invoke(false); } catch (e) {}
          centre(orbRt, S, S);
          var how = "drawn";
          if (!procFailed) { halo.method("set_texture").invoke(texH); orb.method("set_texture").invoke(texO); }
          else {
            var sp = pickSprite(parent); how = "borrowed " + (sp ? nameOf(sp) : "none");
            if (sp) orb.method("set_sprite").invoke(sp);
            try { orb.method("set_preserveAspect").invoke(true); } catch (e) {}
            setCol(orb, rare ? 1 : 0.4, rare ? 0.8 : 1, rare ? 0.3 : 0.55, 0.95);
          }
          if (procFailed) setCol(halo, 1, 1, 1, 0);                    // no halo texture: invisible (a bare Image is a solid square), still tappable
          else setCol(halo, hc[0], hc[1], hc[2], rare ? 0.8 : 0.7);
          rt.method("SetAsLastSibling").invoke();
          alive(go);
          ws.push({ go: go, btn: btn, rt: rt, orbRt: orbRt, halo: halo, rare: rare, col: hc, n: n, ph: ws.length });
          wlog((rare ? "RARE" : "small") + " wisp up (" + spawn.id + "." + n + (two ? ", pair" : "") + "), orb " + how);
        };
        var make = function () {
          kill();
          var two = spawn.left.length > 1;
          spawn.left.forEach(function (n) { make1(n, spawn.orbs[n], two); });
          t0 = Date.now();
        };
        var drift1 = function (w) {
          if (!w.go || !alive(w.go)) return;
          var t = (Date.now() - t0) / 1000 - w.ph * 2.6, rare = w.rare;   // a second orb trails the first along the path
          v2(w.rt, "get_anchoredPosition", "set_anchoredPosition", -120 + Math.sin(t * 0.35) * 260, 60 + Math.sin(t * 0.7) * 90 + Math.sin(t * 2.1) * 8);
          var s = 1 + Math.sin(t * (rare ? 3.2 : 2.2)) * (rare ? 0.07 : 0.04), ls = w.orbRt.method("get_localScale").invoke();
          var hs = 0.9 + 0.2 * (0.5 + 0.5 * Math.sin(t * (rare ? 2.6 : 1.6))), hl = w.rt.method("get_localScale").invoke();
          hl.field("x").value = hs; hl.field("y").value = hs; hl.field("z").value = 1;
          // the root's scale would also scale the orb: counter it so only the halo breathes
          w.rt.method("set_localScale").invoke(hl);
          ls.field("x").value = s / hs; ls.field("y").value = s / hs; ls.field("z").value = 1; w.orbRt.method("set_localScale").invoke(ls);
          if (!procFailed) setCol(w.halo, w.col[0], w.col[1], w.col[2], (rare ? 0.6 : 0.5) + 0.35 * (0.5 + 0.5 * Math.sin(t * (rare ? 2.6 : 1.6))));
        };
        var drift = function () { ws.forEach(drift1); };
        // the server's line, in a copy of one of Home's own texts, for 5 s
        var say = function (text) {
          try {
            if (!homeP || !alive(homeP)) return;
            var parent = canvasOf(), ts = kidsOf(parent.method("get_gameObject").invoke(), TMPK);
            if (!ts.length) { wlog("no text to copy: " + text); return; }
            var go = INST.invoke(ts.get(0).method("get_gameObject").invoke(), parent);
            go.method("set_name").invoke(I.string("ffec-wisp-text"));
            var tm = getC(go, TMPK), rt = getC(go, RTK);
            tm.method("set_text").invoke(I.string(text));
            try { tm.method("set_alignment").invoke(514); tm.method("set_enableWordWrapping").invoke(false); tm.method("set_fontSize").invoke(34); } catch (e) {}
            v2(rt, "get_anchorMin", "set_anchorMin", 0.5, 0.5); v2(rt, "get_anchorMax", "set_anchorMax", 0.5, 0.5); v2(rt, "get_pivot", "set_pivot", 0.5, 0.5);
            v2(rt, "get_sizeDelta", "set_sizeDelta", 1100, 80); v2(rt, "get_anchoredPosition", "set_anchoredPosition", 0, -40);
            rt.method("SetAsLastSibling").invoke(); go.method("SetActive").invoke(true);
            later(5000, function () { if (OPI(go.handle, NULL)) DESTROY.invoke(go); }, "text gone");
          } catch (e) { wlog("! say: " + e); }
        };
        // the tap: only that orb goes; the other of a pair keeps drifting
        HOOK.attach(BTNK.method("OnPointerClick").virtualAddress, { onEnter: function (a) {
          if (!spawn) return;
          var w = null; for (var i = 0; i < ws.length; i++) if (a[0].equals(ws[i].btn.handle)) w = ws[i];
          if (!w) return;
          var id = spawn.id + "." + w.n;
          ws = ws.filter(function (x) { return x !== w; });
          spawn.left = spawn.left.filter(function (n) { return n !== w.n; });
          if (!spawn.left.length) spawn = null;
          later(0, function () {
            kill1(w); wlog("tapped " + id);
            ask("/ec/wisp?claim=" + id, function (r) {
              if (r && r.ok) { wlog("claimed: " + r.text); say(r.text); }
              else { wlog("claim refused: " + JSON.stringify(r)); }
              if (!spawn) nextAsk = Date.now() + 5000;
            });
          }, "tap");
        } });

        // 25 times a second while a wisp is up (drift), 4 times a second otherwise (visibility, asking)
        var errs = 0, lastTick = 0, asks = 0;
        // 11-29 (hook-cost measure: the main-thread queue was the costliest hook): the check is only queued when it is due -
        // 25 a second while an orb drifts, 4 a second otherwise (it was queued 25 a second always and skipped there)
        (function wispLoop() { setTimeout(wispLoop, ws.length ? 40 : 250); I.perform(function () {
          try {
            var now = Date.now();
            if (!ws.length && now - lastTick < 200) return;
            lastTick = now;
            var top = enabled() && ours() && onTop();
            if (!top) { if (ws.length) kill(); return; }
            if (spawn && !ws.length) { make(); return; }
            if (ws.length) { drift(); return; }
            if (asking || now < nextAsk) return;
            asking = true;
            ask("/ec/wisp", function (r) {
              asking = false;
              // iOS 11-28 (owner: no wisp seen yet): each answer logged (the first 20), to tell "none up" from no answer
              if (asks++ < 20) wlog("asked: " + (r ? (r.up ? "UP " + (r.kind || "") + " " + r.id : "none up, next ask in " + Math.min(600, Math.max(30, Number(r["in"]) || 120)) + " s") : "no answer"));
              if (r && r.up && r.id) { var k1 = r.kind === "rare" ? "rare" : "small", orbs = Array.isArray(r.orbs) && r.orbs.length ? r.orbs.map(function (k) { return k === "rare" ? "rare" : "small"; }) : [k1];
                spawn = { id: String(r.id), orbs: orbs, left: Array.isArray(r.left) && r.left.length ? r.left.map(Number).filter(function (n) { return n >= 0 && n < orbs.length; }) : [0] };
                if (!spawn.left.length) spawn = null; nextAsk = Date.now() + 60000; }
              else nextAsk = Date.now() + Math.min(600, Math.max(30, Number(r && r["in"]) || 120)) * 1000;
            });
          } catch (e) { if (errs++ < 10) wlog("! tick: " + (e.stack || e)); }
        }, "main"); })();
        wlog("ready (on=" + enabled() + ")");
      } catch (e) { wlog("NOT installed: " + (e.stack || e)); }
    });
  }
  // iOS: switch live (no menu row, as Android / PC: on unless "homewisp": false)
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (k === "homewisp") readAt = 0; };
  install();
})();
