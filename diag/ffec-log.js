/* ONE log for troubleshooting (11-26): Documents/Reunion-log.txt, in the Files app under FF7EC (the SHIP IPA turns file
 * sharing on), so a player can send it over without a PC. It gets, per launch:
 *   - a header: date, device model, iOS, app version, which script ran, the saved mod settings
 *   - this launch's lines from the loader (ffec/ffec-loader.log) and the native wrapper (ffwrap.log), and when the
 *     PREVIOUS launch's wrapper heartbeat stopped (it beats every 3 s while the game runs: the stop = closed or crashed)
 *   - every mod message (send / console) and every line a mod writes to "its own" ffec/ffec-*.log (deduplicated)
 * Older launches are trimmed off the front past 6 MB (the last ~3 MB kept).
 * No other log files (owner 11-26: no clutter): the mods' ffec-*.log writes only go here, old ffec/*.log files are deleted
 * 30 s after start, and ffwrap.log (the native wrapper's; it opens the file per line) is emptied once copied, so it
 * only ever holds the running launch. The loader (since the 11-26 IPA) hands its lines over in __ffecLoaderLines.
 * globalThis.ffecLogPath / ffecLogText() are for a later in-game "upload log" button.
 * Runs first in the bundle; the bundle's own send / console / File are swapped below (they are parameters of the
 * function the loader runs the bundle as), and the deferred / lazy mods get the same three as parameters. */
var __ffecLogIO = (function () {
  // globalThis: the bundle-level `var File` at the end is hoisted, so a bare File here would be undefined
  var OF = globalThis.File, NOPE = { File: OF };
  function nf(name, ret, args) { var p = Module.findGlobalExportByName(name); return p ? new NativeFunction(p, ret, args) : null; }
  var HOME = null;
  try { var h = nf('getenv', 'pointer', ['pointer'])(Memory.allocUtf8String('HOME')); HOME = h.isNull() ? null : h.readUtf8String(); } catch (e) {}
  if (!HOME) return NOPE;
  var DOC = HOME + '/Documents', GD = DOC + '/ffec', PATH = DOC + '/Reunion-log.txt';
  var MAX = 6 * 1024 * 1024, KEEP = 3 * 1024 * 1024;
  function z(n, w) { n = '' + n; while (n.length < (w || 2)) n = '0' + n; return n; }
  function ts() { var d = new Date(); return z(d.getHours()) + ':' + z(d.getMinutes()) + ':' + z(d.getSeconds()) + '.' + z(d.getMilliseconds(), 3); }
  function readText(p) { try { return OF.readAllText(p); } catch (e) { return null; } }
  function tail(p, n) {                                  // the last n bytes of a file, as text
    try { var f = new OF(p, 'rb'); f.seek(0, OF.SEEK_END); var sz = f.tell(); f.seek(Math.max(0, sz - n)); var t = f.readText(); f.close(); return t; }
    catch (e) { return null; }
  }
  // trim old launches off the front (synchronous: nothing else writes in between)
  try {
    var f0 = new OF(PATH, 'rb'); f0.seek(0, OF.SEEK_END); var size = f0.tell();
    if (size > MAX) { f0.seek(size - KEEP); var keep = f0.readBytes(); f0.close(); var nl = new Uint8Array(keep).indexOf(10);
      var w0 = new OF(PATH, 'wb'); w0.write(keep.slice(nl + 1)); w0.close(); }
    else f0.close();
  } catch (e) {}
  var out = null;
  try { out = new OF(PATH, 'a'); } catch (e) { return NOPE; }
  function raw(s) { try { out.write(s); out.flush(); } catch (e) {} }
  function line(s) { raw(ts() + ' ' + s + '\n'); }

  // ---- header
  function sysctl(name) {
    try { var f = nf('sysctlbyname', 'int', ['pointer', 'pointer', 'pointer', 'pointer', 'size_t']), n = Memory.alloc(8), b = Memory.alloc(256);
      n.writeU64(256); return f(Memory.allocUtf8String(name), b, n, NULL, 0) === 0 ? b.readUtf8String() : '?'; } catch (e) { return '?'; }
  }
  function appVersion() {
    try {
      var ms = Module.findGlobalExportByName('objc_msgSend'), gc = nf('objc_getClass', 'pointer', ['pointer']), sr = nf('sel_registerName', 'pointer', ['pointer']);
      var m0 = new NativeFunction(ms, 'pointer', ['pointer', 'pointer']), m1 = new NativeFunction(ms, 'pointer', ['pointer', 'pointer', 'pointer']);
      var S = function (s) { return sr(Memory.allocUtf8String(s)); };
      var str = function (s) { return m1(gc(Memory.allocUtf8String('NSString')), S('stringWithUTF8String:'), Memory.allocUtf8String(s)); };
      var b = m0(gc(Memory.allocUtf8String('NSBundle')), S('mainBundle'));
      var get = function (k) { var o = m1(b, S('objectForInfoDictionaryKey:'), str(k)); return o.isNull() ? '?' : m0(o, S('UTF8String')).readUtf8String(); };
      return get('CFBundleShortVersionString') + ' (' + get('CFBundleVersion') + ')';
    } catch (e) { return '?'; }
  }
  var d = new Date();
  raw('\n========== ' + d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()) + ' ' + ts() + ' launch ==========\n');
  line('device ' + sysctl('hw.machine') + ', iOS ' + sysctl('kern.osproductversion') + ', game ' + appVersion() + ', frida ' + (typeof Frida !== 'undefined' ? Frida.version : '?'));
  // the loader's lines of this launch (the last section of its log: which script, update checks)
  var LL = globalThis.__ffecLoaderLines;
  if (LL && LL.length) LL.forEach(function (s) { line('[loader] ' + s); });
  else { var ld = readText(GD + '/ffec-loader.log');                     // an older IPA's loader: its file
    if (ld) { var i = ld.lastIndexOf('=== ffec loader'); if (i >= 0) ld.substr(i).split('\n').slice(1).forEach(function (s) { if (s) line('[loader] ' + s); }); } }
  var ft = readText(GD + '/ffec-features.json');
  line('[settings] ' + (ft ? ft.replace(/\s+/g, ' ') : '(none saved: defaults)'));
  // the native wrapper: how far the previous launch got, and this launch's lines so far
  var wt = tail(DOC + '/ffwrap.log', 96 * 1024);
  if (wt) {
    var MARK = '=== ffec_wrapper', cur = wt.lastIndexOf(MARK), prev = cur > 0 ? Math.max(0, wt.lastIndexOf(MARK, cur - 1)) : -1;
    // the previous launch: whatever it wrote after its mods emptied the file (or ALL of it, if it died before the mods
    // started) - every line but the heartbeats, then how far the heartbeat got. Nothing of ffwrap.log is lost.
    if (prev >= 0 && cur > prev) {
      var pv = wt.substring(prev, cur), beats = pv.match(/\[alive\] \+([\d.]+)s/g), last = beats ? beats[beats.length - 1] : null;
      pv.split('\n').forEach(function (s) { if (s && s.indexOf('[alive]') !== 0) line('[wrapper, previous launch] ' + s.replace(/^=== | ===$/g, '')); });
      line('[wrapper, previous launch] ' + (last ? 'last heartbeat ' + last.replace('[alive] ', '').replace(/ suspended=.*/, '') + ' - the game closed or crashed then' : 'no heartbeat - it ended within ~+15 s of starting'));
    }
    if (cur >= 0) wt.substr(cur).split('\n').forEach(function (s) { if (s && s.indexOf('[alive]') !== 0) line('[wrapper] ' + s.replace(/^=== | ===$/g, '')); });
    try { var wf = new OF(DOC + '/ffwrap.log', 'w'); wf.close(); } catch (e) {}       // emptied: from here it holds this launch only
  }

  // ---- mod messages: send / console, and the mods' own log files mirrored (a line both sent and written once)
  var recent = {}, nRecent = 0;
  function key(s) { return String(s).replace(/^\s*\[[^\]]*\]\s*/, '').replace(/\s+$/, ''); }      // without its [tag]
  // a line already logged the other way (file write first, then send - or the reverse): true, and forgotten
  // (only a match from the OTHER way counts: the same message sent twice is logged twice)
  function seen(s, how) { var k = key(s), o = recent[k]; if (o && o !== how) { delete recent[k]; return true; }
    if (nRecent > 300) { recent = {}; nRecent = 0; } recent[k] = how; nRecent++; return false; }
  function wrapSend(s0) {
    return function (m) { var s = typeof m === 'string' ? m : JSON.stringify(m); if (!seen(s, 'msg')) line(s); if (s0) try { s0(m); } catch (e) {} };
  }
  function wrapConsole(c0) {
    function mk(k) { return function () { var s = Array.prototype.join.call(arguments, ' '); if (!seen(s, 'msg')) line(s); try { c0 && c0[k] && c0[k].apply(c0, arguments); } catch (e) {} }; }
    return { log: mk('log'), warn: mk('warn'), error: mk('error'), info: mk('info'), debug: mk('debug') };
  }
  var MODLOG = /\/Documents\/ffec\/ffec-([A-Za-z0-9_-]+)\.log$/;
  function mirror(tag, data) {
    String(data).split('\n').forEach(function (s) {
      if (!s) return;
      var body = s.replace(/^(\d{4}-\d\d-\d\d[ T])?\d\d:\d\d:\d\d(\.\d+)?Z? /, '');
      if (!key(body) || seen(body, 'file')) return;
      line(/^\[/.test(body) ? body : '[' + tag + '] ' + body);
    });
  }
  function LFile(p, mode) {
    var m = MODLOG.exec(String(p));
    if (m && /^[aw]/.test(mode || '')) {                 // a mod's own log: its lines come here, no file is made
      var tag = m[1];
      return { write: function (data) { try { if (typeof data === 'string') mirror(tag, data); } catch (e) {} },
               flush: function () {}, close: function () {}, tell: function () { return 0; }, seek: function () {} };
    }
    return new OF(p, mode);
  }
  ['readAllText', 'readAllBytes', 'writeAllText', 'writeAllBytes', 'SEEK_SET', 'SEEK_CUR', 'SEEK_END'].forEach(function (k) { if (k in OF) LFile[k] = OF[k]; });
  // the old per-mod / loader / gadget logs: deleted once the launch is under way (an older IPA's loader still writes its
  // ffec-loader.log, ffec-update.log and ffec-gadget.log each start - gone again 30 s later)
  setTimeout(function () {
    try {
      var unlink = nf('unlink', 'int', ['pointer']), od = nf('opendir', 'pointer', ['pointer']), rd = nf('readdir', 'pointer', ['pointer']), cd = nf('closedir', 'int', ['pointer']);
      var dir = od(Memory.allocUtf8String(GD)), gone = [];
      if (!dir.isNull()) {
        for (var e = rd(dir); !e.isNull(); e = rd(dir)) {
          var n = e.add(21).readUtf8String();            // struct dirent (Darwin 64-bit inode): d_name at +21
          if (/\.log$/.test(n)) gone.push(n);
        }
        cd(dir);
      }
      gone.forEach(function (n) { unlink(Memory.allocUtf8String(GD + '/' + n)); });
      if (gone.length) line('[log] old log files removed: ' + gone.join(', '));
    } catch (e) { line('[log] clean-up: ' + e); }
  }, 30000);
  globalThis.ffecLogPath = PATH;
  globalThis.ffecLogText = function () { try { out.flush(); } catch (e) {} return readText(PATH); };
  globalThis.ffecLog = function (s) { line(String(s)); };
  return { wrapSend: wrapSend, wrapConsole: wrapConsole, File: LFile };
})();
// this bundle's own send / console / File (parameters when the loader runs it; a read-only global otherwise: left as is)
if (__ffecLogIO.wrapSend) {
  try { send = __ffecLogIO.wrapSend(typeof send === 'function' ? send : null); globalThis.__ffecLogIO_on = true; } catch (e) {}
  try { console = __ffecLogIO.wrapConsole(typeof console !== 'undefined' ? console : null); } catch (e) {}
}
var File = __ffecLogIO.File;
