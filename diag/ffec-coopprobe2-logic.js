/* TEMP PROBE 2 (not shipped): what the hub says to this iPad. Read-only.
 * ConnectSession args; every broadcast (method id + first bytes); every response; receiver callbacks
 * (OnUnrecoverable reason/message, OnUpdateProperties); and the fate of our own sends (Task state 2 s later). */
(function coopprobe2() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(coopprobe2, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, n = 0, T0 = Date.now(), A = globalThis.HOOK || Interceptor;
  function L(s) { if (n++ < 500) send('[coop2 ' + ((Date.now() - T0) / 1000).toFixed(1) + 's] ' + s); }
  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
  var taskGetEx = nf(0x75c48ec, 'pointer', ['pointer', 'pointer']);   // Task.get_Exception -> AggregateException
  var exToString = nf(0x7579620, 'pointer', ['pointer', 'pointer']);  // Exception.ToString -> string
  function rs(p) { try { if (p.isNull()) return ''; var len = p.add(0x10).readS32(); return len > 0 && len < 2000 ? p.add(0x14).readUtf16String(len) : ''; } catch (e) { return '?'; } }
  function seg(arr, offcnt) {   // ArraySegment<byte> passed as (array, offset|count<<32)
    try {
      if (arr.isNull()) return '(null)';
      var off = offcnt.and(0xffffffff).toUInt32(), cnt = offcnt.shr(32).toUInt32();
      var b = new Uint8Array(arr.add(0x20 + off).readByteArray(Math.min(cnt, 48)));
      return cnt + ' bytes: ' + Array.prototype.map.call(b, function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join(' ');
    } catch (e) { return '(' + e + ')'; }
  }
  var NAMES = { '230109460': 'OverwriteRoomCharacter', '-1267541849': 'UpdateDebugInfo', '1457042912': 'AddDebugCommand' };
  A.attach(base.add(0xE990FC), { onEnter: function (a) { L('hub ConnectSession(battleUserId ' + a[1].toString() + ' [hex ' + a[1].toString(16) + '], display "' + rs(a[2]) + '")'); } });
  A.attach(base.add(0xE987F4), { onEnter: function (a) { L('hub broadcast id ' + a[1].toInt32() + ' ' + seg(a[2], a[3])); } });
  A.attach(base.add(0xE98DE4), { onEnter: function (a) { var id = a[1].toInt32(); L('hub response id ' + id + (NAMES[id] ? ' (' + NAMES[id] + ')' : '') + ' ' + seg(a[3], a[4])); } });
  A.attach(base.add(0xE9AAB8), { onEnter: function (a) { L('hub -> OnUnrecoverable reason ' + a[1].toInt32() + ' "' + rs(a[2]) + '"'); } });
  A.attach(base.add(0xE9A8B8), { onEnter: function () { L('hub -> OnUpdateProperties'); } });
  A.attach(base.add(0xE9A2B8), { onEnter: function () { L('hub -> OnAddCommands'); } });
  A.attach(base.add(0xE93CD0), { onEnter: function () { L('hub receiver Dispose'); } });
  // our sends: report the Task state 2 s later (m_stateFlags @0x38: 0x200000 faulted, 0x400000 canceled, 0x1000000 done)
  var hs = globalThis.__ffecHubSend;
  if (hs) {
    globalThis.__ffecTaskWatch = function (task, label) {
      setTimeout(function () {
        var f;
        try { f = task.add(0x38).readU32(); L(label + ': task ' + ((f & 0x1000000) ? 'COMPLETED' : (f & 0x200000) ? 'FAULTED' : (f & 0x400000) ? 'CANCELED' : 'still pending') + ' (flags 0x' + f.toString(16) + ')'); }
        catch (e) { L(label + ': task unreadable ' + e); return; }
        // on fault, pull the real exception (managed calls -> marshal onto the pump via ffecR.onMain)
        if ((f & 0x200000) && globalThis.ffecR) globalThis.ffecR.onMain(function () {
          try {
            var ex = taskGetEx(task, NULL);
            var s = ex.isNull() ? '(no exception object)' : rs(exToString(ex, NULL));
            L(label + ' FAULT => ' + (s || '(empty)').replace(/\s+/g, ' ').slice(0, 700));
          } catch (e) { L(label + ' fault-read err: ' + e); }
        });
      }, 2000);
    };
  }
  L('probe 2 ready');
})();
