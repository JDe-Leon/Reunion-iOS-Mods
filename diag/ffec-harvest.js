/* graft-harvest shim (diagnostic, dormant unless ffec-features.json has "harvest": true).
 *
 * Why: the gum-graft target list (diag/graft_targets.txt) was built from static `base.add(0xLITERAL)` hooks only.
 * The mods ALSO install many hooks on RUNTIME-resolved il2cpp method addresses (ffecR `.method(..).virtualAddress`,
 * `A.attach` = HOOK||Interceptor, the bridge `.implementation =` setter -> HOOK.replace, reunionpc's direct
 * Interceptor.replace/replaceFast, and the two Memory.patchCode sites). Those un-grafted writes to UnityFramework's
 * signed __TEXT are tolerated on the no-TXM iPad but SIGBUS on A18 (iOS 27 TXM).
 *
 * This shim wraps the ONE chokepoint every path funnels through - Interceptor.attach/replace/replaceFast and
 * Memory.patchCode - and logs each UnityFramework-relative target RVA exactly once. Run the normal (UNGRAFTED) build
 * on the no-TXM iPad with "harvest": true, touch every surface (title, Settings->Mods, home/event menus, one battle,
 * a gacha draw), then pull Documents/ffec/graft-harvest.txt: that is the COMPLETE empirical hook-target set to feed
 * into gum-graft for the A18 build. Frida QuickJS: these methods are writable:false but configurable:true, so
 * Object.defineProperty replaces them without a read-only TypeError.
 *
 * Captures only, changes nothing: every wrapper calls the original with the same this/args/return even if logging
 * throws. Does nothing at all unless the flag is set, so it is safe to carry in the default bundle (like hookprof). */
(function () {
  function say(s) { try { send('[harvest] ' + s); } catch (e) {} }
  var HOME = null, FFDIR = null;
  try {
    var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']);
    HOME = g(Memory.allocUtf8String('HOME')).readUtf8String();
    FFDIR = HOME + '/Documents/ffec';
  } catch (e) { return; }                                   // no HOME: cannot read the flag or write the file - stay off

  var on = false;
  try { on = JSON.parse(File.readAllText(FFDIR + '/ffec-features.json').replace(/^﻿/, '')).harvest === true; } catch (e) { on = false; }
  if (!on) return;                                          // dormant unless explicitly asked for

  var OUT = FFDIR + '/graft-harvest.txt';
  var seen = {}, count = 0, uf = null;                       // seen keyed by "op|rva"; uf resolved lazily & cached
  function ufmod() { if (uf) return uf; try { uf = Process.getModuleByName('UnityFramework'); } catch (e) { uf = null; } return uf; }

  // append across runs (never truncate): the iPad crashes variably, so several short partial runs union into the
  // complete set - merge-time uniq drops the cross-run duplicates. One run header marks each process.
  var started = false;
  function append(line) {
    try {
      if (!started) { var h = new File(OUT, 'a'); h.write('# --- run ' + new Date().toISOString() + ' ---\n'); h.close(); started = true; }
      var f = new File(OUT, 'a'); f.write(line + '\n'); f.close();
    } catch (e) { say('! write ' + e.message); }
  }

  function record(op, target) {
    try {
      var m = ufmod(); if (!m) return;
      var p = ptr(target);
      if (p.compare(m.base) < 0 || p.compare(m.base.add(m.size)) >= 0) return;   // only UnityFramework __TEXT matters
      var rva = p.sub(m.base), key = op + '|' + rva.toString();
      if (seen[key]) return;
      seen[key] = 1; count++;
      append(op + ' 0x' + rva.toString(16));
      say(op + ' UF+0x' + rva.toString(16) + '  (#' + count + ')');
    } catch (e) { /* logging must never break a hook */ }
  }

  // PRIMARY: wrap our own HOOK (a plain object from prelude, always mutable). Every runtime-resolved hook - the ~138
  // ffecR .method(..).virtualAddress attaches, A.attach (= globalThis.HOOK), and the bridge's .implementation= setter
  // (-> HOOK.replace) - funnels through here. This is the actual graft gap, and it attaches at mod-load (+5 s), before
  // the ~33 s iPad crash, so captures land even on a short run.
  (function wrapHOOK() {
    var H = globalThis.HOOK;
    if (!H || typeof H.attach !== 'function') { say('! HOOK not present - cannot wrap (mods would be uncaptured)'); return; }
    var oa = H.attach, orp = H.replace;
    var W = { attach: function (t, c, d) { try { record('attach', t); } catch (e) {} return oa(t, c, d); } };
    if (typeof orp === 'function') W.replace = function (t, c, d) { try { record('replace', t); } catch (e) {} return orp(t, c, d); };
    Object.keys(H).forEach(function (k) { if (!(k in W)) W[k] = H[k]; });   // keep any other props
    globalThis.HOOK = W;
    say('wrapped HOOK.attach/replace (primary path for runtime-resolved hooks)');
  })();

  // BEST-EFFORT: also wrap Interceptor.*/Memory.patchCode for direct callers (reunionpc's Interceptor.replace gate,
  // chococollectall replaceFast, framelift/reunionpc patchCode). On the 17.30.0 gadget these are non-configurable, so
  // this silently no-ops and those few KNOWN sites are added to the graft list by hand; it works where they aren't.
  function tryWrap(obj, name, oname) {
    var orig = obj[name];
    if (typeof orig !== 'function') return;
    try {
      Object.defineProperty(obj, name, { configurable: true, writable: false,
        value: function () { try { record(oname, arguments[0]); } catch (e) {} return orig.apply(this, arguments); } });
      say('also wrapping ' + oname);
    } catch (e) { /* non-configurable on this gadget - HOOK-wrap covers the gap; known direct sites added manually */ }
  }
  tryWrap(Interceptor, 'attach', 'attach');
  tryWrap(Interceptor, 'replace', 'replace');
  tryWrap(Interceptor, 'replaceFast', 'replaceFast');
  tryWrap(Memory, 'patchCode', 'patchCode');

  // re-emittable full dump + a periodic running total so the device run shows progress
  globalThis.__ffecHarvestDump = function () {
    var ks = Object.keys(seen).sort();
    say('DUMP ' + ks.length + ' unique targets -> ' + OUT);
    ks.forEach(function (k) { say('  ' + k); });
    return ks.length;
  };
  setInterval(function () { if (count) say('running total: ' + count + ' unique UnityFramework targets so far'); }, 15000);
  say('armed - HOOK.attach/replace wrapped (+ best-effort Interceptor/patchCode); writing ' + OUT);
})();
