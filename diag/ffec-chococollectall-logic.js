// 12-01: taken as-is from the iOS server update (816cf1ce8b04, Jabro's tools/phone-port.py build on our bridge) so our
// bundle carries it too. Turn it off for a test with "modsoff": ["ffec-chococollectall-logic"] in ffec-features.json.
// ---- ffec-chocobo-collect-all (iOS, built from mods/chocobo-collect-all.js by tools/phone-port.py, on Nyx's iOS bridge)
// ---- ffec-chocobo-collect-all (11-25, owner: "just show 1 page (without a next) where all the items are, all together.
// I wanna basically use a different popup type instead of this one"). Collect All on Chocobo Expeditions ends in
// ChocoboExpeditionTopScreenPresenter.ConfirmExpeditionResultModalAsync(CancellationToken,
// IEnumerable<IChocoboExpeditionResultResponseInfo>): a paged "Results" popup, one page per expedition, with Next.
// After the Collect All button (ChocoboExpeditionTopScreenPresenter.<>c__DisplayClass27_0.<SetEvent>b__7) that call is
// replaced by Command.OutGame.ReceivedConfirmUtility.OpenReceivedConfirmModalAsync(token, title, description, note,
// IReadOnlyList<IRewardResponseInfo>): the one-page scrolling reward list with a single OK. Every expedition's gil and
// medals, rare, normal and exploration finds go in it, the same item summed into one entry (the count is written into
// the first RewardResponseInfo of each item; display objects only, the items were already given by the server). A
// single deck's collect (<SetEvent>b__6) keeps the game's popup; so does anything unexpected (logged).
// Only while the game points at our server. Off with "chococollectall": false in ffec-features.json.
// Logged to ffec-gadget.log as [choco-collect-all].
(function () {
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var GD = getenv('HOME') + '/Documents/ffec';
  var RD = globalThis.__ffecRd || (globalThis.__ffecRd = (function () { var c = {}; function ld(p) { var o = c[p] || (c[p] = {}); try { o.t = File.readAllText(p); o.e = null; } catch (e) { o.t = null; o.e = e; } return o; } setInterval(function () { for (var p in c) ld(p); }, 2000); var rd = function (p) { var o = c[p] || ld(p); if (o.e) throw o.e; return o.t; }; rd.forget = function (p) { delete c[p]; }; return rd; })());   // 11-30: one shared, cached read of ffec-features.json / hosts for every mod (refreshed every 2 s on the JS thread), so no game-thread hook reads a file
  var FF = GD + "/ffec-features.json", LG = GD.replace(/\/ffec$/, "") + "/Reunion-log.txt";
  var logs = 0;
  function clog(s) { if (logs++ > 200) return; try { var f = new File(LG, "a"); f.write(new Date().toISOString().substr(11, 12) + " [choco-collect-all] " + s + "\n"); f.close(); } catch (e) {} }
  var on = true, readAt = 0;
  function enabled() {
    var t = Date.now(); if (t - readAt < 1000) return on; readAt = t;
    try { on = JSON.parse(RD(FF).replace(/^\uFEFF/, "")).chococollectall !== false; } catch (e) { on = true; }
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
  var I = globalThis.Il2Cpp;
  if (!I) { clog("NOT installed: no Il2Cpp bridge"); return; }
  var LISTS = ["expeditionRewardInfos", "rareRewardResponseInfos", "rewardResponseInfos", "adventureRewardInfos"];  // gil/medals, rare, normal, exploration
  I.perform(function () {
    try {
      var img = I.domain.assembly("Assembly-CSharp").image;
      var top = img.class("Command.OutGame.Chocobo.ChocoboExpeditionTopScreenPresenter");
      var dc = top.nestedClasses.filter(function (c) { return c.name === "<>c__DisplayClass27_0"; })[0];
      if (!dc) throw new Error("no <>c__DisplayClass27_0");
      var util = img.class("Command.OutGame.ReceivedConfirmUtility");
      var iface = img.class("Command.Api.IRewardResponseInfo");
      var rinfo = img.class("Command.Api.RewardResponseInfo");
      var OFF = { type: rinfo.field("rewardType").offset, id: rinfo.field("targetId").offset, count: rinfo.field("count").offset };
      var openM = util.method("OpenReceivedConfirmModalAsync", 5);
      // UniTask (16-byte struct) comes back through a hidden first pointer; CancellationToken is one pointer
      var open = new NativeFunction(openM.virtualAddress, "pointer", ["pointer", "pointer", "pointer", "pointer", "pointer", "pointer", "pointer"]);

      var pending = false, pendingAt = 0;
      HOOK.attach(dc.method("<SetEvent>b__7").virtualAddress, { onEnter: function () { pending = true; pendingAt = Date.now(); } });
      ["<SetEvent>b__1", "<SetEvent>b__5", "<SetEvent>b__6"].forEach(function (n) {
        HOOK.attach(dc.method(n).virtualAddress, { onEnter: function () { pending = false; } });
      });

      function onePage(ret, token, infos) {
        if (infos.isNull()) return false;
        var lst = new I.Object(infos);
        if (lst.class.name.indexOf("List`1") !== 0) { clog("left to the game: results are a " + lst.class.name); return false; }
        var items = lst.field("_items").value, size = lst.field("_size").value;
        var order = [], byKey = {}, decks = 0;
        for (var i = 0; i < size; i++) {
          var it = items.get(i);
          if (!it || it.handle.isNull()) continue;
          decks++;
          LISTS.forEach(function (fn) {
            var a = it.field(fn).value;
            if (!a || a.handle.isNull()) return;
            for (var j = 0; j < a.length; j++) {
              var r = a.get(j);
              if (!r || r.handle.isNull()) continue;
              var k = r.handle.add(OFF.type).readS32() + ":" + r.handle.add(OFF.id).readS64().toString();
              var c = r.handle.add(OFF.count).readS64();
              if (byKey[k]) byKey[k].sum = byKey[k].sum.add(c);
              else { byKey[k] = { r: r, sum: c }; order.push(k); }
            }
          });
        }
        if (!order.length) return false;
        var refs = [];
        try {
          var arr = I.array(iface, order.map(function (k) { return byKey[k].r; }));
          refs.push(arr.object.ref(true));
          var title = I.string("Results"), desc = I.string("Collected from " + decks + " expedition" + (decks === 1 ? "" : "s") + "."), note = I.string("");
          [title, desc, note].forEach(function (s) { refs.push(s.object.ref(true)); });
          order.forEach(function (k) { byKey[k].r.handle.add(OFF.count).writeS64(byKey[k].sum); });   // only after nothing can fail
          open(ret, token, title.handle, desc.handle, note.handle, arr.handle, openM.handle);
        } finally { refs.forEach(function (h) { try { h.free(); } catch (e) {} }); }
        clog("one page: " + decks + " expedition(s), " + order.length + " item(s)");
        return true;
      }

      var cm = top.method("ConfirmExpeditionResultModalAsync", 2);
      var orig = null;
      var cb = new NativeCallback(function (ret, self, token, infos, mi) {
        var mine = pending && Date.now() - pendingAt < 120000; pending = false;
        if (mine && enabled() && ourServer()) {
          try { if (onePage(ret, token, infos)) return ret; }
          catch (e) { clog("left to the game: " + e); }
        }
        return orig(ret, self, token, infos, mi);
      }, "pointer", ["pointer", "pointer", "pointer", "pointer", "pointer"]);
      orig = new NativeFunction(Interceptor.replaceFast(cm.virtualAddress, cb), "pointer", ["pointer", "pointer", "pointer", "pointer", "pointer"]);
      globalThis.__ffecChocoCollectAllCb = cb;     // keep the callback alive
      clog("ready (on=" + enabled() + ", our server=" + ourServer() + ")");
    } catch (e) { clog("NOT installed: " + e); }
  });
})();
;
