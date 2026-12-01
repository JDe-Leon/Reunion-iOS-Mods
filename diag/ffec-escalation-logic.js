// 12-01: taken as-is from the iOS server update (816cf1ce8b04, Jabro's tools/phone-port.py build on our bridge) so our
// bundle carries it too. Turn it off for a test with "modsoff": ["ffec-escalation-logic"] in ffec-features.json.
// ---- ffec-escalation-to-bosses (iOS, built from mods/escalation-to-bosses.js by tools/phone-port.py, on Nyx's iOS bridge)
// ---- ffec-carddirect (10-13, owner: "when i click the card, it goes directly here" - like Critical Threats). Cards
// 9971 Escalation, 9972 Escalation Co-op and 9973 Critical Threats Co-op open Square's event screen
// Command.OutGame.Event.EventAreaStoryToCategoryScreenPresenter, which starts on the event page (layout InfoPanel = 1:
// art, "Battles - Select") and shows the boss list only after Select (layout AreaList = 2, same screen).
// v1 set the layout in the parameter's constructor and did nothing: the game sets it back to 1 after that. Frida
// probe 10-13 (cardprobe4 mode 1, owner: "that worked"): writing 2 into the parameter where the screen reads it -
// OnSetupAsync (RVA 0x1ABE070, game 4.0.0; args: return buffer, this, token, parameter) - opens on the list.
// Parameter fields: EventBaseInfo @0x50, EventAreaLayoutType @0x58. Off with "carddirect": false in
// ffec-features.json. Logged to ffec-gadget.log as [escalation-to-bosses].
// v3 (10-13, owner: "the back button there goes to that screen we skipped, not all the way back to the events page";
// cardprobe5, owner: "it went where i wanted it to this time"): Back on a card's list asks the view for the event page
// (View.ChangeLayoutAsync(1), RVA 0x1AD18F0). That is turned into "stay on the list" and the game's own
// ScreenManager.HistoryBack (RVA 0xD7F930) runs on the next frame from Command.Device.Update (RVA 0x17F98B0, main
// thread), the same step as Esc on the event page. The ScreenManager comes from ChangeWindow (RVA 0xD7DED0). Off with
// "cardback": false.
(function () {
  // game methods by name, not per-build addresses: cls is "Namespace.Class" or "Namespace.Class/Nested"; types only for overloads
  function gameFn(I, cls, name, types) {
    var path = cls.split("/"), k = null;
    I.domain.assemblies.some(function (a) { k = a.image.tryClass(path[0]); return !!k; });
    for (var i = 1; k && i < path.length; i++) { var nn = path[i]; k = k.nestedClasses.filter(function (c) { return c.name === nn; })[0] || null; }
    if (!k) throw new Error("no class " + cls);
    var ms = k.methods.filter(function (m) { return m.name === name && (!types || m.parameters.map(function (p) { return p.type.name; }).join(",") === types.join(",")); });
    if (ms.length !== 1) throw new Error(cls + "." + name + ": " + ms.length + " matches");
    return ms[0].virtualAddress;
  }
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var GD = getenv('HOME') + '/Documents/ffec';
  var RD = globalThis.__ffecRd || (globalThis.__ffecRd = (function () { var c = {}; function ld(p) { var o = c[p] || (c[p] = {}); try { o.t = File.readAllText(p); o.e = null; } catch (e) { o.t = null; o.e = e; } return o; } setInterval(function () { for (var p in c) ld(p); }, 2000); var rd = function (p) { var o = c[p] || ld(p); if (o.e) throw o.e; return o.t; }; rd.forget = function (p) { delete c[p]; }; return rd; })());   // 11-30: one shared, cached read of ffec-features.json / hosts for every mod (refreshed every 2 s on the JS thread), so no game-thread hook reads a file
  var FF = GD + "/ffec-features.json", LG = GD.replace(/\/ffec$/, "") + "/Reunion-log.txt";
  function clog(s) { try { var f = new File(LG, "a"); f.write(new Date().toISOString().substr(11, 12) + " [escalation-to-bosses] " + s + "\n"); f.close(); } catch (e) {} }
  var on = false, readAt = 0;   // 10-15 (owner): off for everyone; on only with "carddirect": true
  function enabled() {
    var t = Date.now(); if (t - readAt < 2000) return on; readAt = t;
    try { on = JSON.parse(RD(FF).replace(/^﻿/, "")).carddirect === true; } catch (e) { on = false; }
    return on;
  }
  var CARDS = { 9971: 1, 9972: 1, 9973: 1 }, AREA_LIST = 2, EVENT_PAGE = 1, logs = 0, fails = 0;
  var cardScreen = false, cardView = NULL, backPending = false, sm = NULL, backOn = true;
  var I = globalThis.Il2Cpp;
  if (!I) { clog("NOT installed: no Il2Cpp bridge"); return; }
  I.perform(function () {
    try {
      var EV = "Command.OutGame.Event.EventAreaStoryToCategoryScreen", SM = "Command.UI.ScreenManager";
      var par = I.domain.assembly("Assembly-CSharp").image.class(EV + "Parameter");
      var OFF_INFO = par.field("<EventBaseInfo>k__BackingField").offset, OFF_LAYOUT = par.field("<EventAreaLayoutType>k__BackingField").offset;
      var historyBack = new NativeFunction(gameFn(I, SM, "HistoryBack"), "bool", ["pointer", "pointer"]);
      HOOK.attach(gameFn(I, EV + "Presenter", "OnSetupAsync"), {
        onEnter: function (a) {
          cardScreen = false; cardView = NULL;
          try {
            var p = a[3]; if (p.isNull() || !enabled()) return;
            var info = p.add(OFF_INFO).readPointer(); if (info.isNull()) return;
            var id = Number(new I.Object(info).method("get_EventBaseId").invoke());
            if (!CARDS[id]) return;
            p.add(OFF_LAYOUT).writeS32(AREA_LIST);
            cardScreen = true;
            try { backOn = JSON.parse(RD(FF).replace(/^﻿/, "")).cardback !== false; } catch (e) { backOn = true; }
            if (logs++ < 20) clog("card " + id + ": opens on the boss list");
          } catch (e) { if (fails++ < 5) clog("failed: " + e); }
        }
      });
      HOOK.attach(gameFn(I, EV + "View", "ChangeLayoutAsync"), {
        onEnter: function (a) {
          try {
            var lay = a[3].toInt32();
            if (lay === AREA_LIST && cardScreen) { cardView = a[1]; cardScreen = false; return; }
            if (lay === EVENT_PAGE && backOn && !cardView.isNull() && a[1].equals(cardView)) {
              a[3] = ptr(AREA_LIST); backPending = true; armBack();
            }
          } catch (e) { if (fails++ < 5) clog("layout failed: " + e); }
        }
      });
      HOOK.attach(gameFn(I, SM, "ChangeWindow", ["System.Type", "Command.UI.IScreenSetupParameter", "System.Boolean", "System.Boolean"]), { onEnter: function (a) { sm = a[0]; } });
      // 11-30: Device.Update is hooked only while a Back is pending (it was hooked every frame for the whole game)
      var UPD = gameFn(I, "Command.Device", "Update"), updL = null;
      function armBack() { if (!updL) updL = HOOK.attach(UPD, updCb); }
      function disarm() { setTimeout(function () { if (updL && !backPending) { updL.detach(); updL = null; } }, 0); }
      var updCb = {
        onEnter: function () {
          if (!backPending) { disarm(); return; } backPending = false; cardView = NULL; disarm();
          if (sm.isNull()) { clog("back: no ScreenManager seen"); return; }
          try { var ok = historyBack(sm, NULL); if (logs++ < 40) clog("back: to Events (" + ok + ")"); } catch (e) { if (fails++ < 5) clog("back failed: " + e); }
        }
      };
      clog("ready");
    } catch (e) { clog("NOT installed: " + e); }
  });
})();
// ---- the 4.0.0 PC addresses this mod used to hard-code; it now finds them by name at startup. Reference only.
//   0x1ABE070  Command.OutGame.Event.EventAreaStoryToCategoryScreenPresenter.OnSetupAsync(CancellationToken, EventAreaStoryToCategoryScreenParameter)
//   0x1AD18F0  Command.OutGame.Event.EventAreaStoryToCategoryScreenView.ChangeLayoutAsync(CancellationToken, EventAreaStoryToCategoryScreenModel+EventAreaLayoutType)
//   0xD7DED0  Command.UI.ScreenManager.ChangeWindow(Type, IScreenSetupParameter, Boolean, Boolean)
//   0xD7F930  Command.UI.ScreenManager.HistoryBack()
//   0x17F98B0  Command.Device.Update()
//   fields  EventAreaStoryToCategoryScreenParameter: +0x50 <EventBaseInfo> (OFF_INFO), +0x58 <EventAreaLayoutType> (OFF_LAYOUT)
;
