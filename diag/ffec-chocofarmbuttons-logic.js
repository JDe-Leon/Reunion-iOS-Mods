// 12-01: taken as-is from the iOS server update (816cf1ce8b04, Jabro's tools/phone-port.py build on our bridge) so our
// bundle carries it too. Turn it off for a test with "modsoff": ["ffec-chocofarmbuttons-logic"] in ffec-features.json.
// ---- ffec-chocobo-farm-buttons (iOS, built from mods/chocobo-farm-buttons.js by tools/phone-port.py, on Nyx's iOS bridge)
// ---- ffec-chocobo-farm-buttons (11-29, owner: "i'd also like to add buttons here for collect all + expedite all", the
// empty bottom-right of the Chocobo Farm field). Two copies of the farm HUD's Expedition button
// (Command.Dungeon.ChocoboHeaderView._expeditionButton) sit bottom-right while the HUD is in its field layout
// (ChocoboHeaderViewType.Dungeon), labelled Collect All and Expedite All.
// A tap opens Chocobo Expeditions the game's own way (ChocoboHeaderPresenter.OpenExpedition). Once that screen is open,
// the screen's own handlers run, called on a closure built the way ChocoboExpeditionTopScreenPresenter.SetEvent builds
// <>c__DisplayClass27_0 (__4__this = the screen, chocoboExpeditionDeckIds = new List<long>(3)):
//  - Collect All:  <SetEvent>b__7(ct), the screen's Collect All button (ffec-chocobo-collect-all shows its one page).
//  - Expedite All: <SetEvent>b__5(ct, deck), a deck's booster button, on the first deck with a bird out
//    (ffec-chocobo-boost-all makes that popup boost every bird).
// Only while the game points at our server. Off with "chocofarmbuttons": false in ffec-features.json.
// Logged to ffec-gadget.log as [choco-farm-buttons].
(function () {
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var GD = getenv('HOME') + '/Documents/ffec';
  var RD = globalThis.__ffecRd || (globalThis.__ffecRd = (function () { var c = {}; function ld(p) { var o = c[p] || (c[p] = {}); try { o.t = File.readAllText(p); o.e = null; } catch (e) { o.t = null; o.e = e; } return o; } setInterval(function () { for (var p in c) ld(p); }, 2000); var rd = function (p) { var o = c[p] || ld(p); if (o.e) throw o.e; return o.t; }; rd.forget = function (p) { delete c[p]; }; return rd; })());   // 11-30: one shared, cached read of ffec-features.json / hosts for every mod (refreshed every 2 s on the JS thread), so no game-thread hook reads a file
  var FF = GD + "/ffec-features.json", LG = GD.replace(/\/ffec$/, "") + "/Reunion-log.txt";
  var logs = 0;
  function flog(s) { if (logs++ > 200) return; try { var f = new File(LG, "a"); f.write(new Date().toISOString().substr(11, 12) + " [choco-farm-buttons] " + s + "\n"); f.close(); } catch (e) {} }
  var on = true, readAt = 0;
  function enabled() {
    var t = Date.now(); if (t - readAt < 1000) return on; readAt = t;
    try { on = JSON.parse(RD(FF).replace(/^\uFEFF/, "")).chocofarmbuttons !== false; } catch (e) { on = true; }
    return on;
  }
  var HOSTS = "";   // phone: no hosts file
  var ours = false, hostsAt = 0;
  function ourServer() {
    var t = Date.now(); if (t - hostsAt < 5000) return ours; hostsAt = t;
    ours = true; try {} // phone: only ever plays on our servers (the PC line's catch may follow)
    catch (e) { ours = false; }
    return ours;
  }
  function live() { return enabled() && ourServer(); }
  var I = globalThis.Il2Cpp;
  if (!I) { flog("NOT installed: no Il2Cpp bridge"); return; }
  I.perform(function () {
    var step = "start";
    try {
      var img = I.domain.assembly("Assembly-CSharp").image;
      var UOBJ = I.domain.assembly("UnityEngine.CoreModule").image.class("UnityEngine.Object");
      var INST = UOBJ.methods.filter(function (m) { return m.name === "Instantiate" && !m.isGeneric && m.parameterCount === 2 && m.parameters[1].type.name === "UnityEngine.Transform"; })[0];
      var TMP = I.domain.assembly("Unity.TextMeshPro").image.class("TMPro.TextMeshProUGUI");
      var CANVAS = I.domain.assembly("UnityEngine.UIModule").image.class("UnityEngine.Canvas");
      var TINT = img.class("Command.UI.TintButton"), TAP = img.class("Command.UI.SingleTapButton");
      var HP = img.class("Command.Dungeon.ChocoboHeaderPresenter");
      var NS = "Command.OutGame.Chocobo.";
      var TOP = img.class(NS + "ChocoboExpeditionTopScreenPresenter");
      var DC = TOP.nestedClasses.filter(function (c) { return c.name === "<>c__DisplayClass27_0"; })[0];
      if (!DC) throw new Error("no <>c__DisplayClass27_0");
      var LONGS = I.corlib.class("System.Collections.Generic.List`1").inflate(I.corlib.class("System.Int64"));
      var none = function () { return I.corlib.class("System.Threading.CancellationToken").method("get_None").invoke(); };
      var later = function (ms, fn, what) { setTimeout(function () { I.perform(function () { try { fn(); } catch (e) { flog("! " + what + ": " + (e.stack || e)); } }, "main"); }, ms); };
      var keep = [];   // GC handles for our objects

      // ---- the two buttons on the farm HUD
      step = "buttons";
      var header = null, btns = [];    // btns: [{h: TintButton handle, go: GameObject, act: "collect"|"expedite"}]
      function alive(o) { try { return !!o && !o.handle.isNull() && UOBJ.method("op_Implicit").invoke(o); } catch (e) { return false; } }
      function v2(rt, getter, x, y) { var v = rt.method("get_" + getter).invoke(); v.field("x").value = x; v.field("y").value = y; rt.method("set_" + getter).invoke(v); }
      function label(btn, text, say) {
        // 11-29: the copy's texts are "Chocobo Expeditions" (the name) and "F1" (key hint). Picking "_text" left both
        // blank on screen, so: every text longer than a key hint becomes the label, key hints go blank.
        var ts = btn.method("get_gameObject").invoke().method("GetComponentsInChildren", 1).inflate(TMP).invoke(true), seen = [];
        for (var i = 0; i < ts.length; i++) {
          var t = ts.get(i), cur = String(t.method("get_text").invoke() || "").replace(/^"|"$/g, "");
          if (cur === "null") cur = "";
          seen.push(JSON.stringify(cur));
          if (cur === text || cur === "") continue;
          t.method("set_text").invoke(I.string(cur.length > 3 ? text : ""));
        }
        if (say) flog("label '" + text + "': texts " + seen.join(", "));
        return ts.length;
      }
      function show(v) { btns.forEach(function (b) { try { if (alive(b.go)) b.go.method("SetActive").invoke(!!v); } catch (e) {} }); }
      function build(hp) {
        btns.forEach(function (b) { try { if (alive(b.go)) UOBJ.method("Destroy", 1).invoke(b.go); } catch (e) {} });
        btns = [];
        var view = hp.field("_view").value; if (!view || view.handle.isNull()) { flog("no header view"); return; }
        var src = view.field("_expeditionButton").value; if (!src || src.handle.isNull()) { flog("no expedition button"); return; }
        // 11-29: they go in the field menu itself (ChocoboHeaderView._dungeonMenuAnimator: Expeditions, Stable, Exchange,
        // Missions, Gifts). The game shows/hides that menu with the field and destroys it with the farm, so ours follow
        // with no code of ours running. (On the root canvas they outlived the farm and leaving crashed the game.)
        var anim = view.field("_dungeonMenuAnimator").value;
        if (!anim || anim.handle.isNull()) { flog("no field menu"); return; }
        var parent = anim.method("get_transform").invoke();
        var pr = parent.method("get_rect").invoke();
        var srcRt = src.method("get_transform").invoke(), r = srcRt.method("get_rect").invoke();
        var w = r.field("m_Width").value, h = r.field("m_Height").value;
        [["collect", "Collect All"], ["expedite", "Expedite All"]].forEach(function (d, i) {
          var go = INST.invoke(src.method("get_gameObject").invoke(), parent);
          var btn = go.method("GetComponent", 1).inflate(TINT).invoke();
          var rt = go.method("get_transform").invoke();
          v2(rt, "anchorMin", 1, 0); v2(rt, "anchorMax", 1, 0); v2(rt, "pivot", 1, 0);
          v2(rt, "anchoredPosition", -40 - i * (w + 24), 40);   // Collect All in the corner, Expedite All to its left
          try { btn.field("_steamKeyActionDefault").value = 0; } catch (e) {}   // F1 stays the real Expeditions button's
          var n = label(btn, d[1], true);
          var again = function () { try { label(btn, d[1]); } catch (e) {} };   // a copy's localisation may put the old text back as it starts
          later(100, again, "label"); later(500, again, "label"); later(1500, function () { label(btn, d[1], true); }, "label");
          btns.push({ h: btn.handle, go: go, act: d[0] });
          rt.method("SetAsLastSibling").invoke();
          go.method("SetActive").invoke(true);
          if (i === 0) flog("buttons placed (" + w.toFixed(0) + "x" + h.toFixed(0) + ", " + n + " label(s), in the field menu " +
            pr.field("m_Width").value.toFixed(0) + "x" + pr.field("m_Height").value.toFixed(0) + ")");
        });
      }
      HOOK.attach(HP.method("Setup", 1).virtualAddress, {
        onEnter: function (a) { this.p = a[0]; },
        onLeave: function () {
          var p = this.p; header = new I.Object(p);
          if (!live()) return;
          later(300, function () { build(new I.Object(p)); }, "build");
        }
      });
      // leaving the farm: the game destroys the menu and ours with it; only forget them (touch nothing)
      HOOK.attach(HP.method("OnDestroy", 0).virtualAddress, { onEnter: function (a) {
        if (header && a[0].equals(header.handle)) { header = null; btns = []; }
      } });
      // NO Process.setExceptionHandler here (11-29): it routes every exception the game raises, on every thread, through
      // this script's lock, and that froze the game on Home (deadlock, 0 CPU).

      // ---- a tap: open Expeditions, then run that screen's own handler
      step = "taps";
      var want = null, wantAt = 0;
      function tapped(self) {
        for (var i = 0; i < btns.length; i++) if (self.equals(btns[i].h)) return btns[i].act;
        return null;
      }
      function onTap(a) {
        var act = tapped(a[0]); if (!act) return;
        if (!live() || !header) return;
        if (want && Date.now() - wantAt < 20000) { flog(act + ": already opening"); return; }
        want = act; wantAt = Date.now();
        flog(act + ": tapped, opening Expeditions");
        later(0, function () { header.method("OpenExpedition").invoke(); }, "open");
      }
      ["OnPointerClick", "ForceTapSteamUICursor"].forEach(function (mn) {
        var m = TAP.tryMethod(mn) || TAP.parent.tryMethod(mn);
        if (m) HOOK.attach(m.virtualAddress, { onEnter: function (a) { onTap(a); } });
      });
      function deckWithBird(top) {
        var models = top.field("_chocoboExpeditionDeckInfoPanels").value.field("_chocoboExpeditionDeckInfoModels").value;
        for (var i = 0; i < models.length; i++) {
          var m = models.get(i);
          if (!m || m.handle.isNull()) continue;
          var info = m.field("<ExpeditionDeckInfo>k__BackingField").value;
          if (info && !info.handle.isNull() && m.field("<ExpeditionMaxCount>k__BackingField").value > 0) return m;
        }
        return null;
      }
      function run(topPtr, tries) {
        var act = want;
        if (!act || Date.now() - wantAt > 20000 || !live()) { want = null; return; }
        var top = new I.Object(topPtr);
        if (!alive(top)) { want = null; flog(act + ": the screen was gone"); return; }
        // the deck panels fill in after the screen opens: wait for them (up to ~4 s more)
        var ready = false;
        try { var ms = top.field("_chocoboExpeditionDeckInfoPanels").value.field("_chocoboExpeditionDeckInfoModels").value; ready = !!ms && !ms.handle.isNull() && ms.length > 0; } catch (e) {}
        if (!ready) {
          if (tries < 12) { later(300, function () { run(topPtr, tries + 1); }, "run"); return; }
          want = null; flog(act + ": the deck panels never filled in"); return;
        }
        want = null;
        var c = DC.new();
        c.field("<>4__this").value = top;
        c.field("chocoboExpeditionDeckIds").value = LONGS.new();
        keep.push(c.ref(true)); if (keep.length > 8) { try { keep.shift().free(); } catch (e) {} }
        if (act === "collect") {
          c.method("<SetEvent>b__7").invoke(none());
          flog("collect: the screen's Collect All ran");
        } else {
          var d = deckWithBird(top);
          if (!d) { flog("expedite: no deck with a bird out"); return; }
          // b__5 = the deck's item (booster) button (_clickedItemButtonSubject). 11-29: b__1 is its LOCK button and
          // opened "Expand expedition slots".
          c.method("<SetEvent>b__5").invoke(none(), d);
          flog("expedite: booster popup opened on deck " + d.field("<OrganizationSetIndex>k__BackingField").value);
        }
      }
      // ScreenDidOpenAsync starts once the screen is on; its own intro (notices, tutorial check) gets a moment first
      HOOK.attach(TOP.method("ScreenDidOpenAsync", 1).virtualAddress, {
        onEnter: function (a) {
          // async: (ret, this, token)
          var top = a[1];
          if (!want || Date.now() - wantAt > 20000) return;
          later(800, function () { run(top, 0); }, "run");
        }
      });
      flog("ready (on=" + enabled() + ", our server=" + ourServer() + ")");
    } catch (e) { flog("NOT installed at " + step + ": " + (e.stack || e)); }
  });
})();
;
