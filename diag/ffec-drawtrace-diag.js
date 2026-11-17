/* TEMP DIAG (not shipped): trace the gacha cutscene after our swap + catch any logged exception, to see WHY Unity's
 * loop stops (white screen). Exception message/class read from the fresh Exception object (safe single reads). */
(function dtrace() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(dtrace, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, A = globalThis.HOOK || Interceptor, n = 0;
  function L(s) { if (n++ < 200) try { send('[dtrace] ' + s); } catch (e) {} }
  function rs(p) { try { if (!p || p.isNull()) return ''; var l = p.add(0x10).readS32(); return l > 0 && l < 800 ? p.add(0x14).readUtf16String(l) : ''; } catch (e) { return ''; } }
  function exInfo(ex) { if (!ex || ex.isNull()) return '(null)'; var cn = ''; try { cn = rs(ex.add(0x10).readPointer()); } catch (e) {} var msg = ''; try { msg = rs(ex.add(0x18).readPointer()); } catch (e) {} return (cn || '?') + ': ' + (msg || '(no message)'); }
  // exceptions (both the public Debug.LogException and the handler)
  A.attach(base.add(0x7018b6c), { onEnter: function (a) { L('LogException ' + exInfo(a[0])); } });          // Debug.LogException(Exception)
  A.attach(base.add(0x7021dc0), { onEnter: function (a) { L('LogException(handler) ' + exInfo(a[1])); } });   // DebugLogHandler.LogException(Exception, Object)
  A.attach(base.add(0x7022268), { onEnter: function (a) { try { L('LogError ' + rs(a[0])); } catch (e) {} } }); // Debug.LogError(object) - string case
  // cutscene flow
  A.attach(base.add(0x265e64), { onEnter: function () { L('> MainBase.Setup'); }, onLeave: function () { L('< MainBase.Setup done'); } });   // our swap point
  A.attach(base.add(0x266508), { onEnter: function () { L('> Braver.SetupInternal'); }, onLeave: function () { L('< Braver.SetupInternal done'); } });
  A.attach(base.add(0x25ed28), { onEnter: function () { L('> Cutscene.PlayAsync'); }, onLeave: function () { L('< Cutscene.PlayAsync returned'); } });
  A.attach(base.add(0x25eea8), { onEnter: function (a) { L('Cutscene.SetActive(' + (a[1].toInt32() & 1) + ')'); } });
  var upd = 0; A.attach(base.add(0x25f0e4), { onEnter: function () { if (upd < 3 || upd % 60 === 0) L('Cutscene.Update #' + upd); upd++; } });  // stops when white screen
  L('ready');
})();
