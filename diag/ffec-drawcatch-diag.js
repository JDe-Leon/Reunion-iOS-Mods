/* TEMP DIAG (not shipped): during a draw, log every CharacterAssetData(9959)/WeaponAssetData(10148) that passes through
 * the candidate delivery functions, by class pointer (one safe read) + name. Shows WHERE our loaded outfit surfaces so
 * consider() can hook the right point. No scanning. Active only while a draw's OnBeginLoad..Setup window is open
 * (globalThis.__ffecDrawActive, set by drawoutfit). */
(function dcdiag() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(dcdiag, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, A = globalThis.HOOK || Interceptor, n = 0;
  function L(s) { if (n++ < 120) try { send('[dcdiag] ' + s); } catch (e) {} }
  function rs(p) { try { if (!p || p.isNull()) return ''; var l = p.add(0x10).readS32(); return l > 0 && l < 300 ? p.add(0x14).readUtf16String(l) : ''; } catch (e) { return ''; } }
  var getName = new NativeFunction(base.add(0x70666b4), 'pointer', ['pointer', 'pointer']);
  var KC = null, KW = null;
  function kl(idx) { try { return base.add(0xc2924e8).readPointer().add(idx * 8).readPointer(); } catch (e) { return null; } }
  function cls(o) { if (!o || o.isNull()) return null; if (!KC) { KC = kl(9959); KW = kl(10148); } var k; try { k = o.readPointer(); } catch (e) { return null; } return k.equals(KC) ? 'CharacterAssetData' : k.equals(KW) ? 'WeaponAssetData' : null; }
  function look(where, o) {
    if (!globalThis.__ffecDrawActive || !o || o.isNull()) return;
    var c = cls(o); if (!c) return;
    var nm = ''; try { nm = rs(getName(o, NULL)); } catch (e) {}
    L(where + ' -> ' + c + ' "' + nm + '"');
  }
  [['get_asset', 0x70129fc, 'ret'], ['LoadAsset_Internal', 0x7012200, 'ret'], ['LoadAsset', 0x70120f0, 'ret'],
   ['AssetHandle.ctor', 0x556711c, 'a1']].forEach(function (x) {
    if (x[2] === 'ret') A.attach(base.add(x[1]), { onLeave: function (r) { look(x[0], r); } });
    else A.attach(base.add(x[1]), { onEnter: function (a) { look(x[0], a[1]); } });
  });
  L('ready (logs CharacterAssetData/WeaponAssetData during a draw)');
})();
