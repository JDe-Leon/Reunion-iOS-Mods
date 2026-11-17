'use strict';
/* iOS gadget LOADER (built into the app as Frameworks/ffec-gadget.js, the file FridaGadget.config runs).
 * The combo4 wrapper dlopens the Frida gadget under StikDebug JIT; the gadget runs this. It prefers a
 * writable dev-override at  $HOME/Documents/ffec/ffec-mods.js  (droppable via the Files app, file-sharing
 * is on) so the real mods / probes can be iterated WITHOUT a 1.26 GB IPA reinstall — drop a new .js and
 * relaunch. With no override it runs the bundled default <App>.app/Frameworks/ffec-bundled.js.
 * Log: $HOME/Documents/ffec/ffec-loader.log */
(function () {
  function getenv(n) {
    try {
      var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']);
      var h = g(Memory.allocUtf8String(n));
      return h.isNull() ? null : h.readUtf8String();
    } catch (e) { return null; }
  }
  var HOME = getenv('HOME');
  var GD = HOME ? HOME + '/Documents/ffec' : null;
  function log(s) { try { if (GD) { var f = new File(GD + '/ffec-loader.log', 'a'); f.write(s + '\n'); f.close(); } } catch (e) {} }
  try {
    var mk = new NativeFunction(Module.findGlobalExportByName('mkdir'), 'int', ['pointer', 'int']);
    if (HOME) { mk(Memory.allocUtf8String(HOME + '/Documents'), 0x1ff); mk(Memory.allocUtf8String(GD), 0x1ff); }
  } catch (e) {}
  log('\n=== ffec loader @' + Date.now() + ' HOME=' + HOME + ' frida=' + (typeof Frida !== 'undefined' ? Frida.version : '?') + ' ===');

  var override = GD ? GD + '/ffec-mods.js' : null;
  var bundled = null;
  try {
    var mp = Process.mainModule.path;                 // <App>.app/<exe>
    bundled = mp.substring(0, mp.lastIndexOf('/')) + '/Frameworks/ffec-bundled.js';
  } catch (e) { log('mainModule.path err ' + e); }

  var src = null, from = null;
  if (override) { try { var s = File.readAllText(override); if (s && s.length) { src = s; from = override; } } catch (e) {} }
  if (!src && bundled) { try { var b = File.readAllText(bundled); if (b && b.length) { src = b; from = bundled; } } catch (e) { log('read bundled err ' + e); } }
  if (!src) { log('NO SCRIPT found (override=' + override + ' bundled=' + bundled + ')'); return; }

  log('running ' + from + ' (' + src.length + ' bytes)');
  try { (0, eval)(src); log('eval OK'); } catch (e) { log('eval THREW: ' + (e && e.stack || e)); }
})();
