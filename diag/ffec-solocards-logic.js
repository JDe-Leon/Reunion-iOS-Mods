// 12-01: taken as-is from the iOS server update (816cf1ce8b04, Jabro's tools/phone-port.py build on our bridge) so our
// bundle carries it too. Turn it off for a test with "modsoff": ["ffec-solocards-logic"] in ffec-features.json.
// ---- ffec-solo-cards (iOS, built from mods/solo-cards.js by tools/phone-port.py, on Nyx's iOS bridge)
// ---- ffec-solo-cards (10-17, Reunion 1.6.106; was inside ffec-core since 10-02). Events cards 9900..9930 open the quest
// screen's category (id - 9890) instead of the event page. Loads only when "solocards" is true in ffec-features.json
// (the launcher leaves it out of ffec-mods.txt otherwise; owner's PC only, card switches). Before 10-17 core replaced
// EventTopScreenPresenter.OnSelectedPlate for EVERY player even with the switch off - the same always-present wrapper
// that black-screened story Select via ranking-folders. Logged to ffec-gadget.log as [solo-cards].
(function () {
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var GD = getenv('HOME') + '/Documents/ffec';
  var RD = globalThis.__ffecRd || (globalThis.__ffecRd = (function () { var c = {}; function ld(p) { var o = c[p] || (c[p] = {}); try { o.t = File.readAllText(p); o.e = null; } catch (e) { o.t = null; o.e = e; } return o; } setInterval(function () { for (var p in c) ld(p); }, 2000); var rd = function (p) { var o = c[p] || ld(p); if (o.e) throw o.e; return o.t; }; rd.forget = function (p) { delete c[p]; }; return rd; })());   // 11-30: one shared, cached read of ffec-features.json / hosts for every mod (refreshed every 2 s on the JS thread), so no game-thread hook reads a file
  var FF = GD + "/ffec-features.json", LG = GD.replace(/\/ffec$/, "") + "/Reunion-log.txt";
  function slog(s) { try { var f = new File(LG, "a"); f.write(new Date().toISOString().substr(11, 12) + " [solo-cards] " + s + "\n"); f.close(); } catch (e) {} }
  function enabled() { try { return JSON.parse(RD(FF).replace(/^﻿/, "")).solocards === true; } catch (e) { return false; } }
  if (!enabled()) { slog("off (ffec-features.json) - nothing installed"); return; }   // an older launcher may still list it
  var I = globalThis.Il2Cpp;
  if (!I) { slog("NOT installed: no Il2Cpp bridge"); return; }
  I.perform(function () {
    try {
      var img = I.domain.assembly("Assembly-CSharp").image;
      var etp = img.class("Command.OutGame.Event.EventTopScreenPresenter");
      var setupCls = img.class("Command.OutGame.AreaBattle.AreaBattleScreenSetupParameter");
      var screenCls = img.class("Command.OutGame.AreaBattle.AreaBattleScreenPresenter");
      var uisys = img.class("UISystem");
      etp.method("OnSelectedPlate", 1).implementation = function (plate) {
        try {
          var id = Number(plate.method("get_EventBaseInfo").invoke().method("get_EventBaseId").invoke());
          if (enabled() && id >= 9900 && id <= 9930) {
            var param = setupCls.alloc();
            param.method(".ctor", 1).invoke(id - 9890);
            var sm = uisys.method("get_ScreenManager").invoke();
            // 10-28: the non-generic ChangeWindow(Type, param, isReadyStop, isStackHistory); ChangeWindow<TScreen> also has 4
            sm.class.methods.filter(function (m) { return m.name === "ChangeWindow" && m.parameterCount === 4 && !m.isGeneric; })[0]
              .bind(sm).invoke(screenCls.type.object, param, false, true);
            slog("card " + id + " -> quest screen category " + (id - 9890));
            return;
          }
        } catch (e) { slog("tap: " + e); }
        return this.method("OnSelectedPlate", 1).invoke(plate);
      };
      slog("ready");
    } catch (e) { slog("NOT installed: " + e); }
  });
})();
;
