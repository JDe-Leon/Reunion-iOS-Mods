/* ffec-noticesprobe.js (12-01, diag only - push as the testing copy, NO mods with it): why the iOS notices window
 * (AnnouncementModal) comes up with an invisible list and a close button that does nothing, even with no mods.
 * Logs to Documents/ffec/notices-probe.txt: each step of the window's opening (Setup, the async state machines'
 * MoveNext with their state before / after), list paging / area changes, and every managed exception thrown in the
 * 20 s after Setup (class + message, via __cxa_throw: il2cpp throws Il2CppExceptionWrapper{ex}) plus the ones UniTask /
 * Unity report as unobserved / logged. RVAs: iOS dump (il2cppdumper/out/dump.cs, AnnouncementModal TypeDefIndex 9033). */
(function () {
  var HOME = null;
  try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String('HOME')); if (!h.isNull()) HOME = h.readUtf8String(); } catch (e) {}
  var OUT = HOME + '/Documents/ffec/notices-probe.txt', n = 0;
  function ts() { var d = new Date(); return d.toISOString().substr(11, 12); }
  function log(s) { if (n++ > 3000) return; try { var f = new File(OUT, 'a'); f.write(ts() + ' ' + s + '\n'); f.close(); } catch (e) {} }
  log('===== probe start (no mods) =====');
  var UF = Process.getModuleByName('UnityFramework').base, setupAt = 0;
  function cname(o) { try { var k = o.readPointer(), ns = k.add(0x18).readPointer().readUtf8String(); return (ns ? ns + '.' : '') + k.add(0x10).readPointer().readUtf8String(); } catch (e) { return '?'; } }
  function mstr(s) { try { if (s.isNull()) return ''; return s.add(0x14).readUtf16String(Math.min(400, s.add(0x10).readS32())); } catch (e) { return '?'; } }
  function exc(o) { if (!o || o.isNull()) return 'null'; return cname(o) + ': ' + mstr(o.add(0x18).readPointer()); }   // System.Exception._message @0x18
  function stack(ctx) { try { return Thread.backtrace(ctx, Backtracer.FUZZY).slice(0, 8).map(function (a) { var o = a.sub(UF); return o.compare(ptr('0x10000000')) < 0 ? 'UF+0x' + o.toString(16) : DebugSymbol.fromAddress(a).name || a; }).join(' < '); } catch (e) { return ''; } }
  function at(rva, name, cb) { try { Interceptor.attach(UF.add(rva), cb); } catch (e) { log('! hook ' + name + ': ' + e); } }
  function step(rva, name) { at(rva, name, { onEnter: function (a) { this.p = a[0]; this.s = a[0].readS32(); }, onLeave: function () { var s2 = -9; try { s2 = this.p.readS32(); } catch (e) {} log(name + ' MoveNext state ' + this.s + ' -> ' + s2 + (s2 === -2 ? ' (DONE)' : '')); } }); }
  at(0x4D2EEC, 'Setup', { onEnter: function (a) { setupAt = Date.now(); log('Setup(canUseMasterData=' + (a[1].toUInt32() & 1) + ', personal=' + (a[2].toUInt32() & 1) + ', id=' + a[3].toInt32() + ') modal ' + a[0]); } });
  at(0x4D3A60, 'ModalWillOpenAsync', { onEnter: function () { log('ModalWillOpenAsync'); } });
  at(0x4D3B3C, 'ModalDidOpenAsync', { onEnter: function () { log('ModalDidOpenAsync'); } });
  at(0x4D3CBC, 'OnActionAsync', { onEnter: function () { log('OnActionAsync (close button wired)'); } });
  at(0x4D3310, 'SetEvent', { onEnter: function () { log('SetEvent'); } });
  at(0x4D42AC, 'SaveReadAnnouncement', { onEnter: function () { log('SaveReadAnnouncement'); } });
  at(0x4D48DC, 'IsReadAllAnnouncement', { onLeave: function (r) { log('IsReadAllAnnouncement -> ' + (r.toUInt32() & 1)); } });
  at(0x4D4F30, 'ChangeAnnouncementArea', { onEnter: function (a) { log('ChangeAnnouncementArea(' + a[1].toInt32() + ')'); } });
  at(0x4D4FA0, 'SetPagination', { onEnter: function (a) { log('SetPagination(cells=' + a[1].toInt32() + ', page=' + a[2].toInt32() + ')'); } });
  at(0x4D3E00, 'UpdateAnnouncementListAsync', { onEnter: function (a) { log('UpdateAnnouncementListAsync(tab=' + a[2].toInt32() + ', page=' + a[3].toInt32() + ')'); } });
  step(0x4D7474, 'SetupAsync');
  step(0x4D6A50, 'ModalDidOpenAsync');
  step(0x4D7D10, 'UpdateAllAnnouncementList');
  step(0x4D9344, 'UpdateAnnouncementListAsync');
  at(0x6D4214C, 'UniTask unobserved', { onEnter: function (a) { log('UniTask UNOBSERVED exception: ' + exc(a[0])); } });
  at(0x7021DC0, 'Unity LogException', { onEnter: function (a) { log('Unity LogException: ' + exc(a[1])); } });
  // 12-01 v2: which image the list rows ask for, the URLs sent, and the web error itself
  at(0x4C7B84, 'LoadBannerImageAsync', { onEnter: function (a) { if (setupAt && Date.now() - setupAt < 20000) log('LoadBannerImageAsync(type=' + a[1].toInt32() + ', file="' + mstr(a[2]) + '")'); } });
  at(0x4D0D4C, 'LoadAnnouncementWebImageAsync', { onEnter: function (a) { if (setupAt && Date.now() - setupAt < 20000) log('LoadAnnouncementWebImageAsync(type=' + a[1].toInt32() + ', file="' + mstr(a[2]) + '")'); } });
  var getUrl = new NativeFunction(UF.add(0x72C5CFC), 'pointer', ['pointer', 'pointer']);
  at(0x72C547C, 'SendWebRequest', { onEnter: function (a) { if (!setupAt || Date.now() - setupAt > 20000) return; try { log('SendWebRequest ' + mstr(getUrl(a[0], NULL))); } catch (e) { log('SendWebRequest (url: ' + e + ')'); } } });
  function webErr(ex) { try { return ' [result ' + ex.add(0x98).readS32() + ', HTTP ' + ex.add(0xB0).readS64() + ', error "' + mstr(ex.add(0xA0).readPointer()) + '", text "' + mstr(ex.add(0xA8).readPointer()).substr(0, 200) + '"]'; } catch (e) { return ' [' + e + ']'; } }
  var nt = 0;
  try {
    var thr = Module.findGlobalExportByName('__cxa_throw');
    Interceptor.attach(thr, { onEnter: function (a) {
      if (!setupAt || Date.now() - setupAt > 20000 || nt > 60) return;
      nt++; var ex = null; try { ex = a[0].readPointer(); } catch (e) {}
      var cn = cname(ex); if (cn === 'System.OperationCanceledException') return;   // v2: the cancels that follow are noise
      log('THROW #' + nt + ' ' + exc(ex) + (cn.indexOf('UnityWebRequestException') >= 0 ? webErr(ex) : '') + ' | ' + stack(this.context));
    } });
  } catch (e) { log('! __cxa_throw: ' + e); }
  log('hooks set (UF ' + UF + ')');
})();
