/* TEMP DIAG (not shipped): timeline of Settings close -> navigation delay. Web requests (URL, time to Dispose, HTTP
 * code), the options window's log sends / close / destroy, and main-thread frame gaps > 300 ms. */
(function navdiag() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(navdiag, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, T0 = Date.now(), n = 0, lastTap = 0;
  function L(s) { if (n++ < 1500) send('[nav ' + ((Date.now() - T0) / 1000).toFixed(2) + 's] ' + s); }
  function rs(p) { try { if (p.isNull()) return ''; var len = p.add(0x10).readS32(); return len > 0 && len < 600 ? p.add(0x14).readUtf16String(len) : ''; } catch (e) { return '?'; } }
  var getUrl = new NativeFunction(base.add(0x72c5cfc), 'pointer', ['pointer', 'pointer']);
  var getCode = new NativeFunction(base.add(0x72c5ba4), 'int64', ['pointer', 'pointer']);
  var reqs = {};
  Interceptor.attach(base.add(0x72c547c), { onEnter: function (a) {
    var u = ''; try { u = rs(getUrl(a[0], NULL)); } catch (e) {}
    reqs[a[0].toString()] = { u: u, t: Date.now() }; L('HTTP send ' + u.replace(/\?.*/, '').slice(-90));
  } });
  Interceptor.attach(base.add(0x72c5310), { onEnter: function (a) {
    var r = reqs[a[0].toString()]; if (!r) return; delete reqs[a[0].toString()];
    var c = -1; try { c = getCode(a[0], NULL).toNumber(); } catch (e) {}
    L('HTTP done ' + (Date.now() - r.t) + ' ms code ' + c + ' ' + r.u.replace(/\?.*/, '').slice(-90));
  } });
  [['options: SendLogAsync(content type)', 0x1705dec], ['options: SendLogAsync(dict)', 0x1705f84], ['options: ModalWillCloseAsync', 0x1704e1c],
   ['options: OnDestroyInternal', 0x1704c14], ['options: ModalWillOpenAsync', 0x1704c9c]].forEach(function (x) {
    Interceptor.attach(base.add(x[1]), { onEnter: function () { L(x[0]); } });
  });
  var lastF = 0;
  Interceptor.attach(base.add(0x7149f60), { onEnter: function () { var t = Date.now(); if (lastF && t - lastF > 300) L('FRAME GAP ' + (t - lastF) + ' ms'); lastF = t; } });
  setInterval(function () { var now = Date.now(); Object.keys(reqs).forEach(function (k) { var r = reqs[k]; if (!r.w && now - r.t > 2000) { r.w = 1; L('HTTP still waiting ' + (now - r.t) + ' ms ' + r.u.replace(/\?.*/, '').slice(-90)); } }); }, 1000);

  // taps: which button (game's SingleTapButton / uGUI Button)
  var goOf = new NativeFunction(base.add(0x7060b10), 'pointer', ['pointer', 'pointer']), nameOf = new NativeFunction(base.add(0x70666b4), 'pointer', ['pointer', 'pointer']);
  [['SingleTapButton', 0x8f27fc], ['uGUI Button', 0x7149584]].forEach(function (x) {
    Interceptor.attach(base.add(x[1]), { onEnter: function (a) { var nm = '?'; try { nm = rs(nameOf(goOf(a[0], NULL), NULL)); } catch (e) {} lastTap = Date.now(); L('TAP ' + x[0] + ' "' + nm + '"'); } });
  });
  // native sockets + DNS (anything outside UnityWebRequest: realtime / chat sockets, etc.)
  function sa(p) {
    try { var fam = p.add(1).readU8(), port = (p.add(2).readU8() << 8) | p.add(3).readU8();
      if (fam === 2) return [p.add(4).readU8(), p.add(5).readU8(), p.add(6).readU8(), p.add(7).readU8()].join('.') + ':' + port;
      if (fam === 30) { var h = []; for (var i = 0; i < 16; i += 2) h.push(((p.add(8 + i).readU8() << 8) | p.add(9 + i).readU8()).toString(16)); return '[' + h.join(':') + ']:' + port; }
      return 'family ' + fam; } catch (e) { return '?'; }
  }
  var cn = Module.findGlobalExportByName('connect');
  if (cn) Interceptor.attach(cn, { onEnter: function (a) { this.d = sa(a[1]); this.t = Date.now(); }, onLeave: function (r) { L('connect ' + this.d + ' -> ' + r.toInt32() + ' in ' + (Date.now() - this.t) + ' ms'); } });
  var gai = Module.findGlobalExportByName('getaddrinfo');
  if (gai) Interceptor.attach(gai, { onEnter: function (a) { try { this.h = a[0].isNull() ? '(null)' : a[0].readUtf8String(); } catch (e) { this.h = '?'; } this.t = Date.now(); }, onLeave: function (r) { L('DNS ' + this.h + ' -> ' + r.toInt32() + ' in ' + (Date.now() - this.t) + ' ms'); } });

  // timed waits: UniTask.Delay / Task.Delay / CancellationTokenSource.CancelAfter / WaitForSeconds(+Realtime) >= 500 ms,
  // with the caller (UnityFramework offset -> dump.cs method)
  function who(ra) { try { var o = ra.sub(base); return o.compare(ptr(0x10000000)) < 0 ? 'UF+0x' + o.toString(16) : String(ra); } catch (e) { return '?'; } }
  function ms(v) { return v >= 500; }
  var seenW = {}; function W(key, line) { var c = seenW[key] = (seenW[key] || 0) + 1; if (c <= 3 || Date.now() - lastTap < 10000) L(line); }
  [['UniTask.Delay(ms)', 0x6d39d00, 0, 'ms'], ['UniTask.Delay(TimeSpan)', 0x6d39db4, 0, 'ticks'], ['UniTask.Delay(TimeSpan,type)', 0x6d39e34, 0, 'ticks'],
   ['Task.Delay(ms)', 0x75caeb0, 0, 'ms'], ['Task.Delay(ms,ct)', 0x75cab2c, 0, 'ms'], ['Task.Delay(TimeSpan,ct)', 0x75caa00, 0, 'ticks'],
   ['CTS.CancelAfter(TimeSpan)', 0x75ab220, 1, 'ticks'], ['CTS.CancelAfter(ms)', 0x75ab310, 1, 'ms']].forEach(function (x) {
    Interceptor.attach(base.add(x[1]), { onEnter: function (a) {
      var v = x[3] === 'ms' ? a[x[2]].toInt32() : Math.round(Number(a[x[2]].toString()) / 10000);
      if (ms(v)) { var w = who(this.returnAddress); W(x[0] + w + v, 'WAIT ' + x[0] + ' ' + v + ' ms from ' + w); }
    } });
  });
  [['WaitForSeconds', 0x7068adc], ['WaitForSecondsRealtime', 0x7068bf4]].forEach(function (x) {
    Interceptor.attach(base.add(x[1]), { onEnter: function (a) { this.o = a[0]; this.ra = this.returnAddress; }, onLeave: function () {
      var v = 0; try { v = Math.round(this.o.add(0x10).readFloat() * 1000); } catch (e) {}
      if (ms(v)) { var w = who(this.ra); W(x[0] + w + v, 'WAIT ' + x[0] + ' ' + v + ' ms from ' + w); }
    } });
  });
  L('navdiag ready');
})();
