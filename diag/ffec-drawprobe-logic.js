/* TEMP PROBE (not shipped): what a draw intro loads, and the shared generic loader's MethodInfo per path. Read-only. */
(function drawprobe() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(drawprobe, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, n = 0, T0 = Date.now();
  function L(s) { if (n++ < 600) send('[draw ' + ((Date.now() - T0) / 1000).toFixed(1) + 's] ' + s); }
  function rs(p) { try { if (p.isNull()) return ''; var len = p.add(0x10).readS32(); return len > 0 && len < 600 ? p.add(0x14).readUtf16String(len) : ''; } catch (e) { return '?'; } }
  function kname(o) { try { return o.readPointer().add(0x10).readPointer().readUtf8String(); } catch (e) { return '?'; } }
  var getName = new NativeFunction(base.add(0x70666b4), 'pointer', ['pointer', 'pointer']);
  var INTEREST = /chara|weapon|\/ch\d|\/we\d|ch0\d\d|we0\d\d|gacha|enemy/i, other = 0;
  function want(p) { if (INTEREST.test(p)) return true; return other++ < 15; }
  var mis = {};
  Interceptor.attach(base.add(0x3191dc8), { onEnter: function (a) { var p = rs(a[0]); if (want(p)) L('LoadAssetAsync<T>(obs) ' + p + ' MI ' + a[2]); } });
  Interceptor.attach(base.add(0x3191e90), { onEnter: function (a) { var p = rs(a[1]); if (want(p)) L('LoadAssetAsync<T>(UniTask) ' + p + ' MI ' + a[4]); } });
  Interceptor.attach(base.add(0x3191f84), { onEnter: function (a) { var p = rs(a[1]); if (want(p)) L('LoadAssetWithHandleAsync<T> ' + p + ' MI(x5?) ' + a[5] + ' x4 ' + a[4]); } });
  [['AB.LoadAsset_Internal', 0x7012200], ['AB.LoadAssetAsync_Internal', 0x7012368]].forEach(function (x) {
    Interceptor.attach(base.add(x[1]), { onEnter: function (a) { var p = rs(a[1]); if (want(p)) L(x[0] + ' ' + p); } });
  });
  Interceptor.attach(base.add(0x70129fc), { onLeave: function (r) { try { if (r.isNull()) return; var nm = rs(getName(r, NULL)); if (want(nm)) L('ABRequest.asset -> ' + nm + ' [' + kname(r) + '] @' + r); } catch (e) {} } });
  [['GetCharacter3DAssetPath', 0x6fb01c], ['GetWeapon3DAssetPath', 0x6fbde0]].forEach(function (x) {
    Interceptor.attach(base.add(x[1]), { onEnter: function (a) { this.a = a[0].toString() + ',' + a[1].toString(); }, onLeave: function (r) { L(x[0] + '(' + this.a + ') -> ' + rs(r)); } });
  });
  Interceptor.attach(base.add(0x2d5744), { onEnter: function () { L('GachaSceneBehaviour.OnBeginLoad'); } });
  Interceptor.attach(base.add(0x265e64), { onEnter: function (a) {
    var me = a[0]; function f(o) { try { var p = me.add(o).readPointer(); return p.isNull() ? 'null' : rs(getName(p, NULL)); } catch (e) { return '?'; } }
    L('GachaCutsceneMainBase.Setup [' + kname(me) + '] character=' + f(0x48) + ' wear=' + f(0x50) + ' offsetSpace=' + f(0x58));
  } });
  L('draw probe ready');
})();
