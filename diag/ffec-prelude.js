/* Hook guard (as Android's safeAttach): a hook that can't be put in (e.g. "unable to intercept" after a session was cut
 * off mid-hook) is logged and retried once a second later, instead of throwing and stopping every mod after it. */
(function () {
  function say(s) { try { send('[hooks] ' + s); } catch (e) {} }
  function wrap(fn, kind) {
    return function (target, cb, data) {
      try { return fn(target, cb, data); }
      catch (e) {
        say('! ' + kind + ' at ' + target + ' refused (' + e.message + ') - trying again in 1 s');
        setTimeout(function () { try { fn(target, cb, data); say(kind + ' at ' + target + ' in on the second try'); } catch (e2) { say('! ' + kind + ' at ' + target + ' left out: ' + e2.message); } }, 1000);
        return null;
      }
    };
  }
  // ---- hook-cost profiler (11-29, test builds): on when ffec-features.json has "hookprof": true. Every HOOK.attach
  // callback is timed (mach_absolute_time); every 30 s the 20 costliest hooks are logged as [hookprof] lines: where
  // (UF+rva, #n = the n-th hook on that address), which mod put it in (the module running when it was installed), calls,
  // total ms, average and worst us. HOOK.replace callbacks are not timed (NativeCallbacks), only counted as installed.
  var PROF = null;
  try {
    var gH = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer'])(Memory.allocUtf8String('HOME'));
    var feat = JSON.parse(File.readAllText(gH.readUtf8String() + '/Documents/ffec/ffec-features.json').replace(/^\uFEFF/, ''));
    if (feat.hookprof === true) {
      var mat = new NativeFunction(Module.findGlobalExportByName('mach_absolute_time'), 'uint64', []);
      var tb = Memory.alloc(8); new NativeFunction(Module.findGlobalExportByName('mach_timebase_info'), 'int', ['pointer'])(tb);
      var nsPer = tb.readU32() / tb.add(4).readU32();
      PROF = { mat: mat, us: nsPer / 1000, rows: {}, n: {}, t0: Date.now(), replaced: [] };
    }
  } catch (e) {}
  function ufOff(t) { try { var m = Process.findModuleByName('UnityFramework'); var p = ptr(t); return m && p.compare(m.base) >= 0 && p.compare(m.base.add(m.size)) < 0 ? 'UF+0x' + p.sub(m.base).toString(16) : String(t); } catch (e) { return String(t); } }
  function profWrap(t, cb) {
    if (!PROF || !cb) return cb;
    var where = ufOff(t), k = where, i = (PROF.n[where] = (PROF.n[where] || 0) + 1);
    if (i > 1) k = where + '#' + i;
    var row = PROF.rows[k] = { mod: globalThis.__ffecMod || '?', calls: 0, ticks: 0, max: 0 };
    // 11-29: a probe (one function placed mid-function, no onEnter/onLeave) is timed as itself - the first cut dropped
    // these ("expected at least one callback"): the draw intro's costume check and two draw skips were lost
    if (typeof cb === 'function') return function (a) {
      var s0 = PROF.mat();
      try { return cb.call(this, a); }
      finally { var d = PROF.mat().sub(s0).toNumber(); row.calls++; row.ticks += d; if (d > row.max) row.max = d; }
    };
    var out = {};
    ['onEnter', 'onLeave'].forEach(function (h) {
      var f = cb[h]; if (f === undefined) return; if (typeof f !== 'function') { out[h] = f; return; }   // a native callback: passed as is
      out[h] = function (a) {
        var s0 = PROF.mat();
        try { return f.call(this, a); }
        finally { var d = PROF.mat().sub(s0).toNumber(); row.calls++; row.ticks += d; if (d > row.max) row.max = d; }
      };
    });
    return out;
  }
  if (PROF) setInterval(function () {
    var list = Object.keys(PROF.rows).map(function (k) { return [k, PROF.rows[k]]; }).filter(function (x) { return x[1].calls; });
    list.sort(function (a, b) { return b[1].ticks - a[1].ticks; });
    var secs = ((Date.now() - PROF.t0) / 1000).toFixed(0), all = list.reduce(function (s, x) { return s + x[1].ticks; }, 0);
    try { send('[hookprof] ' + secs + ' s: ' + list.length + ' hooks fired, ' + (all * PROF.us / 1000).toFixed(1) + ' ms in hook JS in total (' + Object.keys(PROF.rows).length + ' timed hooks, ' + PROF.replaced.length + ' replaced not timed)'); } catch (e) {}
    list.slice(0, 20).forEach(function (x) {
      var r = x[1];
      try { send('[hookprof]   ' + x[0] + ' (' + r.mod + '): ' + r.calls + ' calls, ' + (r.ticks * PROF.us / 1000).toFixed(1) + ' ms, avg ' + (r.ticks * PROF.us / r.calls).toFixed(0) + ' us, worst ' + (r.max * PROF.us / 1000).toFixed(1) + ' ms'); } catch (e) {}
    });
  }, 30000);
  // Interceptor's own methods are read-only: the mods call HOOK.attach / HOOK.replace instead
  globalThis.HOOK = { attach: wrap(function (t, c, d) { return Interceptor.attach(t, profWrap(t, c), d); }, 'attach'),
                      replace: wrap(function (t, c, d) { if (PROF) PROF.replaced.push(ufOff(t) + ' (' + (globalThis.__ffecMod || '?') + ')'); return Interceptor.replace(t, c, d); }, 'replace') };
})();
