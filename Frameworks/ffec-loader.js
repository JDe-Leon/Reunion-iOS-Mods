'use strict';
/* iOS gadget LOADER (built into the app as Frameworks/ffec-gadget.js, the file FridaGadget.config runs).
 * The combo4 wrapper dlopens the Frida gadget under StikDebug JIT; the gadget runs this. Which script runs:
 *   1. testing copy  $HOME/Documents/ffec/ffec-mods.js  (droppable via the Files app; wins over everything)
 *   2. server update $HOME/Library/ffec-upd/ffec-mods.js (downloaded by the updater below, hash-checked, not marked bad)
 *   3. bundled       <App>.app/Frameworks/ffec-bundled.js
 * Updater (the same rules as the Android loader in Reunion's classes8.dex, so one server serves both):
 *   - ~20 s after start, GET <base>/manifest; the script's SHA-256 is manifest.ios["ffec-mods.js"]
 *     (base = https://edge.example.invalid/modder, or Documents/ffec/update-url.txt; Documents/ffec/no-update = off)
 *   - a new hash: GET <base>/ios/ffec-mods.js, kept only if its SHA-256 matches; it runs from the NEXT start
 *   - the server naming the bundled script's own hash drops any downloaded update (back to the bundled one)
 *   - every start of an update counts; it is counted fine after 90 s. 3 starts in a row that never got there mark
 *     that hash bad (back to the bundled script) until the server names a different one
 * HTTP = NSURLSession through objc_msgSend (no ObjC bridge in the gadget), SHA-256 = CommonCrypto CC_SHA256.
 * Logs (11-26): ONE file, $HOME/Documents/Reunion-log.txt, kept by the mods bundle (diag/ffec-log.js). The loader makes
 * no log files of its own: its lines wait in globalThis.__ffecLoaderLines for the bundle's launch header, later ones go
 * through globalThis.ffecLog, and if no bundle took the log over (none found, it threw, an old script) they are
 * appended to Reunion-log.txt directly. */
(function () {
  function nf(name, ret, args) { var p = Module.findGlobalExportByName(name); return p ? new NativeFunction(p, ret, args) : null; }
  function getenv(n) {
    try { var h = nf('getenv', 'pointer', ['pointer'])(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); }
    catch (e) { return null; }
  }
  var HOME = getenv('HOME');
  var GD = HOME ? HOME + '/Documents/ffec' : null;
  var UPD = HOME ? HOME + '/Library/ffec-upd' : null;
  var UF = UPD + '/ffec-mods.js', USHA = UPD + '/ffec-mods.sha256', UBAD = UPD + '/bad', UBOOTS = UPD + '/boots';
  var MAX_BAD_BOOTS = 3, GOOD_AFTER_MS = 90000, CHECK_AFTER_MS = 20000;
  var BASE_URL = 'https://edge.example.invalid/modder', KEY = 'ios', NAME = 'ffec-mods.js';

  function app(p, s) { try { var f = new File(p, 'a'); f.write(s + '\n'); f.close(); } catch (e) {} }
  var LINES = globalThis.__ffecLoaderLines = [], MASTER = HOME ? HOME + '/Documents/Reunion-log.txt' : null;
  var direct = false;                                   // after the run with no bundle log: lines appended here
  function log(s) {
    if (typeof globalThis.ffecLog === 'function') { try { globalThis.ffecLog('[loader] ' + s); return; } catch (e) {} }
    if (direct && MASTER) app(MASTER, stamp() + ' [loader] ' + s); else LINES.push(s);
  }
  // no bundle took the log over: the loader's lines go to Reunion-log.txt itself
  function flushDirect(why) {
    if (!MASTER || typeof globalThis.ffecLog === 'function') return;
    app(MASTER, '\n========== ' + stamp() + ' launch (' + why + ') ==========');
    LINES.forEach(function (s) { app(MASTER, '[loader] ' + s); }); LINES.length = 0; direct = true;
  }
  function stamp() { var d = new Date(), z = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()) + ' ' + z(d.getHours()) + ':' + z(d.getMinutes()) + ':' + z(d.getSeconds()); }
  function ulog(s) { log('[update] ' + s); }
  function readText(p) { try { return File.readAllText(p); } catch (e) { return null; } }
  function writeText(p, s) { var f = new File(p, 'w'); f.write(s); f.close(); }
  var unlinkF = nf('unlink', 'int', ['pointer']), renameF = nf('rename', 'int', ['pointer', 'pointer']);
  function rm(p) { try { unlinkF(Memory.allocUtf8String(p)); } catch (e) {} }

  try {
    var mk = nf('mkdir', 'int', ['pointer', 'int']);
    if (HOME) [HOME + '/Documents', GD, HOME + '/Library', UPD].forEach(function (d) { mk(Memory.allocUtf8String(d), 0x1ff); });
  } catch (e) {}
  var src = null, from = null;

  // ---- SHA-256 (CommonCrypto)
  var ccSha = nf('CC_SHA256', 'pointer', ['pointer', 'uint32', 'pointer']);
  function sha256(ab) {
    var n = ab.byteLength, buf = Memory.alloc(Math.max(n, 1)), md = Memory.alloc(32);
    if (n) buf.writeByteArray(ab);
    ccSha(buf, n, md);
    var b = new Uint8Array(md.readByteArray(32)), h = '';
    for (var i = 0; i < 32; i++) h += (b[i] < 16 ? '0' : '') + b[i].toString(16);
    return h;
  }
  function sha256File(p) { try { return sha256(File.readAllBytes(p)); } catch (e) { return null; } }
  function trim(s) { return (s || '').replace(/^\s+|\s+$/g, ''); }

  // ---- pick the script
  var override = GD ? GD + '/ffec-mods.js' : null, bundled = null, frozenMark = null, txmMark = null;
  try { var mp = Process.mainModule.path, fwd = mp.substring(0, mp.lastIndexOf('/')) + '/Frameworks'; bundled = fwd + '/ffec-bundled.js'; frozenMark = fwd + '/ffec-frozen'; txmMark = fwd + '/ffec-txm'; }
  catch (e) { log('mainModule.path err ' + e); }
  // TXM / grafted shipping build: Frameworks/ffec-txm holds this build's graft signature (16 hex = sha256 of the
  // grafted RVA set). A mods bundle carries the sig it targets as a leading /*ffec-graftsig:<sig>*/ comment. If
  // they differ the bundle must NOT run on this binary - a mismatched graft set makes the prelude attach to the
  // wrong island -> immediate crash (seen when a stale override didn't match the installed graft129). So in a TXM
  // build the baked .app bundle (always matching) is PREFERRED over a Library/ffec-upd server copy, and a testing
  // override or server copy is used ONLY when its sig matches. Non-TXM builds have no marker (txmSig null) and keep
  // the original precedence untouched -> the shipping .ipa is self-contained / plug-and-play with zero USB setup.
  var txmSig = txmMark ? trim(readText(txmMark)) : ''; if (!txmSig) txmSig = null;
  function graftSigOf(s) { if (!s) return null; var m = /ffec-graftsig:([0-9a-f]{8,64})/.exec(s.substring(0, 400)); return m ? m[1] : null; }
  // "frozen" build (the vanilla handoff IPA): a baked Frameworks/ffec-frozen marker makes the loader NEVER run or fetch
  // a server update - not even one already cached in Library - so the server can't push mods that crash the game. The
  // Documents testing copy still wins (drop ffec/ffec-mods.js to run our own mods), and dropping an empty file at
  // Documents/ffec/allow-update turns the server back on with no rebuild. A normal build has no marker (frozen=false).
  var frozen = !!(frozenMark && readText(frozenMark) !== null) && !(GD && readText(GD + '/allow-update') !== null);

  var TEST = !!globalThis.__ffecLoaderTest;            // PC test harness: only the updater, no script picked or run
  if (TEST) override = null;
  if (override) { var s0 = readText(override); if (s0 && s0.length) {
    if (txmSig && graftSigOf(s0) !== txmSig) ulog('testing copy graftsig ' + (graftSigOf(s0) || 'absent') + ' != build ' + txmSig + ', ignored (would mis-attach) - using baked bundle');
    else { src = s0; from = override; ulog('using ffec/ffec-mods.js (testing copy)'); }
  } }
  if (!src && UPD && !TEST && !frozen) {
    var want = trim(readText(USHA)), have = want ? readText(UF) : null;
    if (want && have) {
      var short = want.substr(0, 12);
      if ((readText(UBAD) || '').indexOf(want) >= 0) ulog('update ' + short + ' is marked bad, bundled script used');
      else if (sha256File(UF) !== want) { ulog('update: hash mismatch, dropped'); rm(UF); rm(USHA); }
      // 11-19: an update has to be an iOS script (they all run against UnityFramework; Android's never name it) - an
      // on-device updater test once fetched the Android one (manifest "android" key)
      else if (have.indexOf('UnityFramework') < 0) { ulog('update ' + short + ' is not an iOS script, dropped'); rm(UF); rm(USHA); }
      else if (txmSig && graftSigOf(have) !== txmSig) ulog('update ' + short + ' graftsig ' + (graftSigOf(have) || 'absent') + ' != this grafted build, ignored (baked bundle used)');
      else {
        var boots = parseInt(readText(UBOOTS), 10) || 0;
        if (boots >= MAX_BAD_BOOTS) {
          ulog('update ' + short + ': ' + boots + ' starts in a row never finished, marked bad');
          app(UBAD, want); writeText(UBOOTS, '0');
        } else {
          writeText(UBOOTS, String(boots + 1));
          src = have; from = UF;
          ulog('using update ' + short + ' (start ' + (boots + 1) + ')');
          setTimeout(function () { try { writeText(UBOOTS, '0'); ulog('update ' + short + ' ran 90 s, counted fine'); } catch (e) {} }, GOOD_AFTER_MS);
        }
      }
    }
  }
  if (!src && bundled) { var b0 = readText(bundled); if (b0 && b0.length) { src = b0; from = bundled; } else log('read bundled failed (' + bundled + ')'); }

  // ---- HTTP: NSURLSession dataTask with a hand-made global block as the completion handler
  var msgSend = Module.findGlobalExportByName('objc_msgSend'), keep = [];
  var getClass = nf('objc_getClass', 'pointer', ['pointer']), selReg = nf('sel_registerName', 'pointer', ['pointer']);
  function C(n) { return getClass(Memory.allocUtf8String(n)); }
  function S(n) { return selReg(Memory.allocUtf8String(n)); }
  function M(ret, args) { return new NativeFunction(msgSend, ret, ['pointer', 'pointer'].concat(args)); }
  var m0p = M('pointer', []), m1p = M('pointer', ['pointer']), m2p = M('pointer', ['pointer', 'pointer']);
  var mU64 = M('uint64', []), mI64 = M('int64', []), mReq = M('pointer', ['pointer', 'uint64', 'double']);
  function nsString(s) { return m1p(C('NSString'), S('stringWithUTF8String:'), Memory.allocUtf8String(s)); }
  function cstr(o) { try { var p = m0p(o, S('UTF8String')); return p.isNull() ? '' : p.readUtf8String(); } catch (e) { return '?'; } }
  function httpGet(url, done) {                         // done(err, ArrayBuffer, status) on an NSURLSession queue
    var cb = new NativeCallback(function (blk, data, resp, err) {
      try {
        if (!err.isNull()) return done('network: ' + cstr(m0p(err, S('localizedDescription'))));
        var st = resp.isNull() ? 0 : Number(mI64(resp, S('statusCode')));
        var n = data.isNull() ? 0 : Number(mU64(data, S('length')));
        var ab = n ? m0p(data, S('bytes')).readByteArray(n) : new ArrayBuffer(0);
        done(null, ab, st);
      } catch (e) { done('callback: ' + e); }
    }, 'void', ['pointer', 'pointer', 'pointer', 'pointer']);
    var desc = Memory.alloc(16); desc.writeU64(0); desc.add(8).writeU64(32);
    var blk = Memory.alloc(32);
    blk.writePointer(Module.findGlobalExportByName('_NSConcreteGlobalBlock'));
    blk.add(8).writeU32(1 << 28); blk.add(12).writeU32(0);        // BLOCK_IS_GLOBAL: never copied, never freed
    blk.add(16).writePointer(cb); blk.add(24).writePointer(desc);
    keep.push(cb, desc, blk);
    var req = mReq(C('NSURLRequest'), S('requestWithURL:cachePolicy:timeoutInterval:'),
                   m1p(C('NSURL'), S('URLWithString:'), nsString(url)), 1 /* ignore local cache */, 30.0);
    var task = m2p(m0p(C('NSURLSession'), S('sharedSession')), S('dataTaskWithRequest:completionHandler:'), req, blk);
    m0p(task, S('resume'));
  }
  function text(ab) { var u = new Uint8Array(ab), s = ''; for (var i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); try { return decodeURIComponent(escape(s)); } catch (e) { return s; } }

  // ---- update check (exposed for the PC test harness as globalThis.__ffecUpdateCheck)
  function checkUpdate(opt) {
    opt = opt || {};
    var key = opt.key || KEY, dir = opt.dir || UPD, uf = dir + '/ffec-mods.js', usha = dir + '/ffec-mods.sha256';
    var base = trim(opt.base || readText(GD + '/update-url.txt')) || BASE_URL;
    base = base.replace(/\/+$/, '');
    httpGet(base + '/manifest', function (err, ab, st) {
      try {
        if (err || st !== 200) return ulog('update check: manifest ' + (err || 'HTTP ' + st));
        var j = JSON.parse(text(ab)), w = trim(((j[key] || {})[NAME]) || '').toLowerCase();
        if (!w) {
          if (!opt.key && readText(usha)) { rm(uf); rm(usha); ulog('update: server names no iOS script, the old download dropped'); }
          return ulog('update: server names no ' + (key === 'ios' ? 'iOS' : key) + ' script');
        }
        var short = w.substr(0, 12);
        if (!opt.key && bundled && sha256File(bundled) === w) {
          if (readText(usha)) { rm(uf); rm(usha); ulog('update: server names the app\'s own script, download dropped'); }
          return;
        }
        if (trim(readText(usha)) === w && readText(uf)) return opt.verbose && ulog('update ' + short + ' already here');
        if ((readText(UBAD) || '').indexOf(w) >= 0) return ulog('update ' + short + ' is marked bad, not downloaded again');
        httpGet(base + '/' + key + '/' + NAME, function (err2, ab2, st2) {
          try {
            if (err2 || st2 !== 200) return ulog('update check: script ' + (err2 || 'HTTP ' + st2));
            if (sha256(ab2) !== w) return ulog('update: download does not match the manifest, ignored');
            if (!opt.key && txmSig && graftSigOf(text(ab2.slice(0, 400))) !== txmSig) return ulog('update ' + short + ' is not graft-compatible with this TXM build, not stored');
            var tmp = uf + '.tmp', f = new File(tmp, 'wb'); f.write(ab2); f.close();
            if (renameF(Memory.allocUtf8String(tmp), Memory.allocUtf8String(uf)) !== 0) return ulog('update: could not place the download');
            writeText(usha, w); if (!opt.key) writeText(UBOOTS, '0');
            ulog('update ' + short + ' downloaded (' + ab2.byteLength + ' bytes), runs from the next start');
          } catch (e) { ulog('update: ' + e); }
        });
      } catch (e) { ulog('update: ' + e); }
    });
  }
  globalThis.__ffecUpdateCheck = checkUpdate;
  if (TEST) return log('test mode: updater only');
  if (frozen) ulog('update check off (frozen vanilla build; drop Documents/ffec/allow-update to re-enable the server)');
  else if (GD && readText(GD + '/no-update') !== null) ulog('update check off (ffec/no-update)');
  else if (HOME) setTimeout(function () { try { checkUpdate(); } catch (e) { ulog('update check: ' + e); } }, CHECK_AFTER_MS);

  if (!src) { log('NO SCRIPT found (override=' + override + ' update=' + UF + ' bundled=' + bundled + ')'); flushDirect('no mods'); return; }
  // 11-19: no PC is attached in script mode, so the mods' send() / console.log went nowhere. The bundle (since 11-26)
  // logs them into Reunion-log.txt itself (diag/ffec-log.js wraps these two); for a script without that, they are
  // appended to Reunion-log.txt here.
  var tsm = function () { var d = new Date(), z = function (n, w) { n = '' + n; while (n.length < (w || 2)) n = '0' + n; return n; }; return z(d.getHours()) + ':' + z(d.getMinutes()) + ':' + z(d.getSeconds()) + '.' + z(d.getMilliseconds(), 3); };
  var glog = function (m) { if (!MASTER || globalThis.__ffecLogIO_on) return; app(MASTER, tsm() + ' ' + (typeof m === 'string' ? m : JSON.stringify(m))); };
  var sendShim = function (m) { glog(m); }, cl = function () { glog(Array.prototype.join.call(arguments, ' ')); };
  var conShim = { log: cl, warn: cl, error: cl, info: cl, debug: cl };
  log('running ' + from + ' (' + src.length + ' bytes)');
  try { new Function('send', 'console', src)(sendShim, conShim); log('ran OK'); }
  catch (e) { log('run THREW: ' + (e && e.stack || e)); }
  flushDirect(from === override ? 'testing copy' : from === bundled ? 'built-in mods' : 'server update');
})();
