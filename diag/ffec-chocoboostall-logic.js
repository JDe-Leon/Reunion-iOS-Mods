// 12-01: taken as-is from the iOS server update (816cf1ce8b04, Jabro's tools/phone-port.py build on our bridge) so our
// bundle carries it too. Turn it off for a test with "modsoff": ["ffec-chocoboostall-logic"] in ffec-features.json.
// ---- ffec-chocobo-boost-all (iOS, built from mods/chocobo-boost-all.js by tools/phone-port.py, on Nyx's iOS bridge)
// ---- ffec-chocobo-boost-all (11-25, owner: "use chocoboosters on ALL the chocobos at once. and like, overflow, the way
// the highwind boosters work"). The server (handlers/40_chocobo.py, 11-25) now spends a booster once for every chocobo
// out and pays boosted time past Max Items. Three client limits stood in the way:
// 1) The booster popup (ChocoboExpeditionShortenItemModalPresenter.Refresh) caps the slider at
//    min(ceil(time left to Max Items / booster time), today's remaining uses, owned) - a full bird gets 0. On entry to
//    ItemCountSelectCell.Refresh / SetupAsync for that popup's model, SelectableMaxCount and DisplayMaxCount become
//    owned (IItemInfo.Count - no 999, no daily cap), the stepper is set up with that max, and the slider starts
//    there, so boosting every bird is: open, confirm.
// 2) A full bird's booster button is disabled (ChocoboExpeditionDeckInfoPanelPresenter.<Bind>b__31_3 and
//    <<Bind>b__31_1>d.MoveNext: SingleTapButton.SetEnabled(current < max)). While those run, that panel's _itemButton
//    is kept enabled when a bird is out (current count >= 1).
// 3) After a boost the screen redraws only the deck it was opened on (UpdateData(int, IChocoboExpeditionDeckInfo)
//    from <OpenChocoboExpeditionShortenItemModalAsync>d__35); right after it, UpdateAllData redraws every deck.
// Only while the game points at our server. Off with "chocoboostall": false in ffec-features.json.
// Logged to ffec-gadget.log as [choco-boost-all].
(function () {
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var GD = getenv('HOME') + '/Documents/ffec';
  var RD = globalThis.__ffecRd || (globalThis.__ffecRd = (function () { var c = {}; function ld(p) { var o = c[p] || (c[p] = {}); try { o.t = File.readAllText(p); o.e = null; } catch (e) { o.t = null; o.e = e; } return o; } setInterval(function () { for (var p in c) ld(p); }, 2000); var rd = function (p) { var o = c[p] || ld(p); if (o.e) throw o.e; return o.t; }; rd.forget = function (p) { delete c[p]; }; return rd; })());   // 11-30: one shared, cached read of ffec-features.json / hosts for every mod (refreshed every 2 s on the JS thread), so no game-thread hook reads a file
  var FF = GD + "/ffec-features.json", LG = GD.replace(/\/ffec$/, "") + "/Reunion-log.txt";
  var logs = 0;
  function blog(s) { if (logs++ > 200) return; try { var f = new File(LG, "a"); f.write(new Date().toISOString().substr(11, 12) + " [choco-boost-all] " + s + "\n"); f.close(); } catch (e) {} }
  var on = true, readAt = 0;
  function enabled() {
    var t = Date.now(); if (t - readAt < 1000) return on; readAt = t;
    try { on = JSON.parse(RD(FF).replace(/^\uFEFF/, "")).chocoboostall !== false; } catch (e) { on = true; }
    return on;
  }
  var HOSTS = "";   // phone: no hosts file
  var ours = false, hostsAt = 0;
  function ourServer() {    // same test as the launcher's Get-HostsTarget; re-read at most every 5 s
    var t = Date.now(); if (t - hostsAt < 5000) return ours; hostsAt = t;
    ours = true; try {} // phone: only ever plays on our servers (the PC line's catch may follow)
    catch (e) { ours = false; }
    return ours;
  }
  function live() { return enabled() && ourServer(); }
  var I = globalThis.Il2Cpp;
  if (!I) { blog("NOT installed: no Il2Cpp bridge"); return; }
  I.perform(function () {
    var img, step = "start";
    try {
      img = I.domain.assembly("Assembly-CSharp").image;
      var NS = "Command.OutGame.Chocobo.";
      var modal = img.class(NS + "ChocoboExpeditionShortenItemModalPresenter");
      var cellC = img.class("Command.OutGame.ItemCountSelectCell");
      var modelC = img.class("Command.OutGame.ItemCountSelectModel");
      var M_ITEM = modal.field("_itemModel").offset, M_REMAIN = modal.field("_userRemainUsableItemCount").offset;
      var F_INFO = modelC.field("<ItemInfo>k__BackingField").offset;
      var F_SEL = modelC.field("<SelectableMaxCount>k__BackingField").offset;   // Nullable<int>: hasValue @0, value @4
      var F_DISP = modelC.field("<DisplayMaxCount>k__BackingField").offset;

      // ---- 1) the slider
      step = "slider";
      var popup = ptr(0), countGetter = {};
      function owned(infoPtr) {
        var o = new I.Object(infoPtr), k = o.class.handle.toString();
        if (!(k in countGetter)) {
          var m = o.class.tryMethod("get_Count", 0) || o.class.tryMethod("Command.Work.IItemInfo.get_Count", 0);
          countGetter[k] = m || null;
          if (!m) blog("no Count on " + o.class.name);
        }
        var g = countGetter[k];
        // 11-29 owner holds 99,999,999: a popup at that count overflowed the game's own math (Picked Up -766411) and
        // crashed it. 999 is the stepper's own 3-digit top, so the number, the slider and the max are one value.
        return g ? Math.min(g.bind(o).invoke(), 999) : -1;
      }
      // 1.6.168 (11-29, from the decompiled NumericStepper): the 999 wall is NumericStepper.Setup's digitsCount. The cell
      // passes 3, Setup stores _defaultSelectableMaxCount = ToMaxValueByDigitCount(3) = 999, and every later
      // SetSelectableMaxCount does Min(value, that). So for this popup's stepper only, Setup gets
      // max = selected = selectable = owned and enough digits. Nothing else in the stepper is touched, so the
      // number and the slider stay one value (the slider's maxValue is _internalMaxCount = owned).
      var F_UPPER = modelC.field("<IsUpperLimit>k__BackingField").offset;
      var F_SELCNT = modelC.field("<SelectedCount>k__BackingField").offset;
      var M_CELL = modal.field("_shortenItemSelectCell").offset, C_STEP = cellC.field("_numericStepper").offset;
      var stepC = img.class("Command.UI.NumericStepper"), S_SLIDER = stepC.field("_slider").offset;
      var stepper = ptr(0), topMax = 0;
      function popupModel() {
        if (popup.isNull()) return null;
        var m = popup.add(M_ITEM).readPointer(); return m.isNull() ? null : m;
      }
      function lift(model) {      // model as the popup's Refresh left it -> the real max (it computes min(time left, today's uses, owned))
        try {
          if (model.isNull() || !live() || !model.equals(popupModel() || ptr(0))) return;
          var info = model.add(F_INFO).readPointer(); if (info.isNull()) return;
          var have = owned(info); if (have < 0) return;
          model.add(F_SEL).writeU8(1); model.add(F_SEL + 4).writeS32(have);
          model.add(F_DISP).writeS32(have); model.add(F_UPPER).writeU8(0);
        } catch (e) { blog("slider left to the game: " + e); }
      }
      HOOK.attach(modal.method("Setup", 2).virtualAddress, { onEnter: function (a) { popup = a[0]; stepper = ptr(0); topMax = 0; } });
      HOOK.attach(modal.method("Refresh", 0).virtualAddress, { onEnter: function (a) { popup = a[0]; } });
      HOOK.attach(cellC.method("Refresh", 1).virtualAddress, { onEnter: function (a) { lift(a[1]); } });
      // async: UniTask comes back through a hidden first pointer -> (ret, this, token, model)
      HOOK.attach(cellC.method("SetupAsync", 2).virtualAddress, { onEnter: function (a) { lift(a[3]); } });
      // Setup(this, isSetupEvent, maxCount, selectedCount, minCount, stepCount, Nullable<long>* selectableMax, isEnable, digits, useSelectableForSlider)
      HOOK.attach(stepC.method("Setup", 9).virtualAddress, { onEnter: function (a) {
        try {
          var model = popupModel(); if (!model || !live()) return;
          var cell = popup.add(M_CELL).readPointer(); if (cell.isNull() || !cell.add(C_STEP).readPointer().equals(a[0])) return;
          var info = model.add(F_INFO).readPointer(); if (info.isNull()) return;
          var have = owned(info); if (have <= 0) return;
          stepper = a[0]; topMax = have;
          model.add(F_SELCNT).writeS32(have);          // the popup's own Refresh re-applies SelectedCount right after
          a[2] = ptr(have); a[3] = ptr(have);
          if (!a[6].isNull()) { a[6].writeU8(1); a[6].add(8).writeS64(have); }
          a[8] = ptr(Math.max(3, String(have).length));
          blog("popup: slider 0.." + have + " (owned), starts at max");
        } catch (e) { blog("stepper left to the game: " + e); }
      } });
      // SetupSlider clamps the slider to 99999; above that, give ours its real top back
      HOOK.attach(stepC.method("SetupSlider", 3).virtualAddress, {
        onEnter: function (a) { this.o = topMax > 99999 && a[0].equals(stepper); },
        onLeave: function () {
          if (!this.o) return;
          try { var sp = stepper.add(S_SLIDER).readPointer(); if (!sp.isNull()) new I.Object(sp).method("set_maxValue", 1).invoke(topMax); }
          catch (e) { blog("slider top left at 99999: " + e); }
        } });
      HOOK.attach(modal.method("OnDestroy", 0).virtualAddress, { onEnter: function (a) { if (a[0].equals(popup)) { popup = ptr(0); stepper = ptr(0); topMax = 0; } } });
      // 1b) the slider starts at max (owner 11-28: open it and confirm). SetEvent runs once per open (ModalDidOpen);
      // right after it, the slider's own handler <SetEvent>b__20_2(selectCount) is called with max, the same as
      // dragging it to the end: it sets SelectedCount and _changeValue, then Refresh redraws the popup.
      var pick = new NativeFunction(modal.method("<SetEvent>b__20_2", 1).virtualAddress, "void", ["pointer", "int64", "pointer"]);
      HOOK.attach(modal.method("SetEvent", 0).virtualAddress, {
        onEnter: function (a) { this.p = a[0]; },
        onLeave: function () {
          try {
            var p = this.p; if (p.isNull() || !live()) return;
            var model = p.add(M_ITEM).readPointer(); if (model.isNull()) return;
            var info = model.add(F_INFO).readPointer(); if (info.isNull()) return;
            var have = owned(info);
            if (have > 0) { popup = p; pick(p, have, ptr(0)); }
          } catch (e) { blog("start-at-max left to the game: " + e); }
        }
      });

      // ---- 2) the booster button on a full bird
      step = "button";
      var panel = img.class(NS + "ChocoboExpeditionDeckInfoPanelPresenter");
      var P_VIEW = panel.field("_view").offset, P_MODEL = panel.field("_model").offset;
      var V_BTN = img.class(NS + "ChocoboExpeditionDeckInfoPanelView").field("_itemButton").offset;
      var pm = img.class(NS + "ChocoboExpeditionDeckInfoPanelModel");
      var PM_CUR = pm.field("_currentExpeditionCount").offset;
      var keepOn = ptr(0);
      function birdOut(p) {
        var m = p.add(P_MODEL).readPointer(); if (m.isNull()) return false;
        var rp = m.add(PM_CUR).readPointer(); if (rp.isNull()) return false;
        var o = new I.Object(rp);
        return o.handle.add(o.class.field("value").offset).readS32() >= 1;
      }
      function arm(p) {
        keepOn = ptr(0);
        try {
          if (p.isNull() || !live() || !birdOut(p)) return;
          var v = p.add(P_VIEW).readPointer(); if (v.isNull()) return;
          keepOn = v.add(V_BTN).readPointer();
        } catch (e) { blog("button left to the game: " + e); }
      }
      HOOK.attach(panel.method("<Bind>b__31_3", 1).virtualAddress, { onEnter: function (a) { arm(a[0]); }, onLeave: function () { keepOn = ptr(0); } });
      HOOK.attach(panel.method("<Bind>b__31_1", 2).virtualAddress, { onEnter: function (a) { arm(a[1]); }, onLeave: function () { keepOn = ptr(0); } });
      HOOK.attach(img.class("Command.UI.SingleTapButton").method("SetEnabled", 2).virtualAddress, {
        onEnter: function (a) { if (!keepOn.isNull() && a[0].equals(keepOn) && (a[1].toInt32() & 0xff) === 0) a[1] = ptr(1); }
      });

      // ---- 3) redraw every deck after a boost
      step = "redraw";
      var topC = img.class(NS + "ChocoboExpeditionTopScreenPresenter");
      var allM = topC.method("UpdateAllData", 0);
      var updateAll = new NativeFunction(allM.virtualAddress, "void", ["pointer", "pointer"]);
      var boosted = 0, inAll = false;
      HOOK.attach(modal.method("<SetEvent>b__20_1", 1).virtualAddress, { onEnter: function () { boosted = Date.now(); } });   // confirm tapped
      var upd = topC.methods.filter(function (m) { return m.name === "UpdateData" && m.parameterCount === 2; })[0];
      HOOK.attach(upd.virtualAddress, {
        onEnter: function (a) { this.t = a[0]; },
        onLeave: function () {
          if (inAll || !boosted || Date.now() - boosted > 30000 || !live()) return;
          boosted = 0; inAll = true;
          try { updateAll(this.t, allM.handle); blog("boost: every deck redrawn"); }
          catch (e) { blog("redraw failed: " + e); }
          finally { inAll = false; }
        }
      });
      blog("ready (on=" + enabled() + ", our server=" + ourServer() + ")");
    } catch (e) { blog("NOT installed at " + step + ": " + e); }
  });
})();
;
