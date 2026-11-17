/* TEMP PROBE (not shipped): where co-op fails on iOS. Read-only: battle server join (host:port), battle-server errors
 * (the game's own Exception.ToString), room / multi / battle web requests and their results, hub calls. */
(function coopprobe() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(coopprobe, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, n = 0, T0 = Date.now(), A = globalThis.HOOK || Interceptor;
  function L(s) { if (n++ < 400) send('[coop ' + ((Date.now() - T0) / 1000).toFixed(1) + 's] ' + s); }
  function rs(p) { try { if (p.isNull()) return ''; var len = p.add(0x10).readS32(); return len > 0 && len < 4000 ? p.add(0x14).readUtf16String(len) : ''; } catch (e) { return '?'; } }
  var exToString = new NativeFunction(base.add(0x7579620), 'pointer', ['pointer', 'pointer']);
  A.attach(base.add(0xe7871c), { onEnter: function (a) { L('JoinRoomAsync ' + rs(a[2]) + ':' + a[3].toInt32() + ' auth ' + a[5].toInt32()); } });
  A.attach(base.add(0xe90088), { onEnter: function (a) {
    var t = ''; try { var sp = exToString(a[0], NULL), ln = sp.add(0x10).readS32(); t = ln > 0 ? sp.add(0x14).readUtf16String(Math.min(ln, 1500)) : ''; } catch (e) { t = '(ToString failed: ' + e + ')'; }
    L('battle server error: ' + t.substr(0, 1500));
  } });
  A.attach(base.add(0xe9929c), { onEnter: function (a) { L('hub UpdateParty(' + a[1] + ')'); } });
  A.attach(base.add(0xe99364), { onEnter: function () { L('hub AddCommand'); } });
  var getUrl = new NativeFunction(base.add(0x72c5cfc), 'pointer', ['pointer', 'pointer']), getCode = new NativeFunction(base.add(0x72c5ba4), 'int64', ['pointer', 'pointer']);
  var reqs = {}, RX = /room|multi|coop|co_op|guild|battle\/start|battle\/end|matching|lobby/i;
  A.attach(base.add(0x72c547c), { onEnter: function (a) { var u = ''; try { u = rs(getUrl(a[0], NULL)); } catch (e) {} if (!RX.test(u)) return; reqs[a[0].toString()] = { u: u, t: Date.now() }; L('HTTP send ' + u.replace(/\?.*/, '')); } });
  A.attach(base.add(0x72c5310), { onEnter: function (a) { var r = reqs[a[0].toString()]; if (!r) return; delete reqs[a[0].toString()]; var c = -1; try { c = getCode(a[0], NULL).toNumber(); } catch (e) {} L('HTTP done ' + (Date.now() - r.t) + ' ms code ' + c + ' ' + r.u.replace(/\?.*/, '')); } });
  L('co-op probe ready');
})();
