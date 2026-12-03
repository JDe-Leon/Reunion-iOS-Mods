/* Unified hook chokepoint. Every mod routes attach / replace / patchCode / NativeFunction calls through
 * globalThis.HOOK so we get, in one place:
 *   - mod-name attribution (globalThis.__ffecMod, set per mod by assemble.sh)
 *   - a TXM safety guard: a target that was NOT grafted at build time cannot be Interceptor-hooked under
 *     TXM without writing __text (-> silent kill). When "txm": true, the guard LOGS and SKIPS such a hook
 *     (returns a no-op handle) instead of letting it crash. On a non-TXM device (the iPad) it proceeds, so
 *     the diagnostic pass still runs every mod and the telemetry below captures the collider.
 *   - telemetry (when "hooktrace": true): every routed op is timestamped to Documents/ffec/hook-runtime.txt,
 *     flushed continuously, so the LAST line before a silent death names the colliding mod + RVA + route.
 *   - the hook-cost profiler (when "hookprof": true), unchanged.
 * The graft routing comes from globalThis.__GRAFTMAP (graft_manifest.json, baked by assemble.sh): per RVA
 * { route: graft|swap|skip, mods, category, delayed_mods }. Looked up lazily at hook time (mods run +5 s
 * after load, long after __GRAFTMAP is published), so prelude order doesn't matter.
 * As before, a hook that can't be put in is logged and retried once a second later instead of throwing. */
(function () {
  function say(s) { try { send('[hooks] ' + s); } catch (e) {} }

  // ---- feature flags (read once; same source as the profiler) ----
  var FEAT = {}, HOME = null;
  try {
    HOME = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer'])(Memory.allocUtf8String('HOME')).readUtf8String();
    FEAT = JSON.parse(File.readAllText(HOME + '/Documents/ffec/ffec-features.json').replace(/^﻿/, ''));
  } catch (e) {}
  var TXM = FEAT.txm === true;
  var TRACE = FEAT.hooktrace === true;

  // ---- UF-relative resolve ----
  var _uf;
  function ufMod() { if (_uf !== undefined) return _uf; try { _uf = Process.findModuleByName('UnityFramework') || undefined; } catch (e) { _uf = undefined; } return _uf || null; }
  function ufRva(t) {                       // bare "0x..." if t is inside UnityFramework, else null
    try { var m = ufMod(); if (!m) return null; var pp = ptr(t); if (pp.compare(m.base) >= 0 && pp.compare(m.base.add(m.size)) < 0) return '0x' + pp.sub(m.base).toString(16); } catch (e) {}
    return null;
  }
  function ufOff(t) { var r = ufRva(t); return r ? 'UF+' + r : String(t); }
  function gmap(rva) { try { var g = globalThis.__GRAFTMAP; return g && g.rvas ? g.rvas[rva] : null; } catch (e) { return null; } }
  // true owner from the manifest (reliable); __ffecMod only as fallback (it mis-attributes delayed installs).
  function modOf(rva) { var e = rva ? gmap(rva) : null; if (e && e.mods && e.mods.length) return e.mods.join(','); return globalThis.__ffecMod || '?'; }

  // ---- telemetry (crash-survivable append; only when hooktrace) ----
  var TF = null;
  if (TRACE && HOME) { try { TF = new File(HOME + '/Documents/ffec/hook-runtime.txt', 'a'); TF.write('--- launch ' + Date.now() + ' txm=' + (TXM ? 1 : 0) + ' ---\n'); TF.flush(); } catch (e) { TF = null; } }
  var T0 = Date.now();
  function tlog(op, mod, where, route, grafted, note) {
    if (!TF) return;
    try {
      TF.write('+' + ((Date.now() - T0) / 1000).toFixed(1) + 's ' + op + ' ' + mod + ' ' + where +
               ' route=' + (route || '?') + ' grafted=' + (grafted ? 1 : 0) + (note ? ' ' + note : '') + '\n');
      TF.flush();
    } catch (e) {}
  }
  // ---- first-fire telemetry: log each target ONCE when its hook first EXECUTES (not when installed). The
  // install log says what a mod hooks; this says WHEN that target first runs - warm (early) vs cold (late,
  // the graft colliders). Idempotent per RVA. Wraps the (already prof-wrapped) callback. attach only. ----
  var FIRED = {};
  function fireWrap(t, cb) {
    if (!TRACE || !cb || !TF) return cb;
    var rva = ufRva(t); if (!rva) return cb;
    var where = 'UF+' + rva, ent = gmap(rva), route = ent ? ent.route : 'unlisted', mod = modOf(rva);
    function mark() { if (FIRED[rva]) return; FIRED[rva] = 1; tlog('FIRE', mod, where, route, route === 'graft'); }
    function wrapH(f) { return function (a) { mark(); return f.call(this, a); }; }
    if (typeof cb === 'function') return wrapH(cb);
    var out = {}; for (var k in cb) out[k] = cb[k];
    if (typeof cb.onEnter === 'function') out.onEnter = wrapH(cb.onEnter);
    if (typeof cb.onLeave === 'function') out.onLeave = wrapH(cb.onLeave);
    return out;
  }

  // ---- the guard: decide whether an attach/replace/patch may proceed; always record telemetry ----
  // returns true to proceed, false to skip (caller returns a no-op handle).
  function guard(op, target) {
    var rva = ufRva(target), where = rva ? 'UF+' + rva : String(target);
    var ent = rva ? gmap(rva) : null;
    var route = ent ? ent.route : (rva ? 'unlisted' : 'non-uf');
    var grafted = route === 'graft', cold = !!(ent && ent.cold_home), mod = modOf(rva);
    // Under TXM, only build-time-grafted targets are safe to Interceptor-hook, AND only when the page is warm:
    // a cold_home graft (Home first-paint; flagged by gen_graft_manifest) trips the per-page integrity check
    // on the A18 iPhone, so it is skipped too (it stays live on the M1 iPad, where TXM is off). swap targets
    // go through the vtable adapter; skip/unlisted were never grafted. Skip with a clear note.
    if (TXM && rva && (!grafted || cold)) {
      var note = cold ? 'SKIP-cold_home-under-txm' : (route === 'swap' ? 'SKIP-needs-vtable-adapter' : 'SKIP-ungrafted-under-txm');
      tlog(op, mod, where, route, 0, note);
      say('! ' + op + ' ' + where + ' (' + mod + ') ' + note);
      return false;
    }
    tlog(op, mod, where, route, grafted);
    return true;
  }
  var NOOP_ATTACH = { detach: function () {} };

  // ---- hook-cost profiler (11-29): on when ffec-features.json has "hookprof": true. ----
  var PROF = null;
  try {
    if (FEAT.hookprof === true) {
      var mat = new NativeFunction(Module.findGlobalExportByName('mach_absolute_time'), 'uint64', []);
      var tb = Memory.alloc(8); new NativeFunction(Module.findGlobalExportByName('mach_timebase_info'), 'int', ['pointer'])(tb);
      var nsPer = tb.readU32() / tb.add(4).readU32();
      PROF = { mat: mat, us: nsPer / 1000, rows: {}, n: {}, t0: Date.now(), replaced: [] };
    }
  } catch (e) {}
  function profWrap(t, cb) {
    if (!PROF || !cb) return cb;
    var where = ufOff(t), k = where, i = (PROF.n[where] = (PROF.n[where] || 0) + 1);
    if (i > 1) k = where + '#' + i;
    var row = PROF.rows[k] = { mod: globalThis.__ffecMod || '?', calls: 0, ticks: 0, max: 0 };
    if (typeof cb === 'function') return function (a) {
      var s0 = PROF.mat();
      try { return cb.call(this, a); }
      finally { var d = PROF.mat().sub(s0).toNumber(); row.calls++; row.ticks += d; if (d > row.max) row.max = d; }
    };
    var out = {};
    ['onEnter', 'onLeave'].forEach(function (h) {
      var f = cb[h]; if (f === undefined) return; if (typeof f !== 'function') { out[h] = f; return; }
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

  // ---- retry-on-refusal wrapper (as Android's safeAttach) ----
  function retry(fn, kind) {
    return function (target, cb, data) {
      try { return fn(target, cb, data); }
      catch (e) {
        say('! ' + kind + ' at ' + ufOff(target) + ' refused (' + e.message + ') - trying again in 1 s');
        setTimeout(function () { try { fn(target, cb, data); say(kind + ' at ' + ufOff(target) + ' in on the second try'); } catch (e2) { say('! ' + kind + ' at ' + ufOff(target) + ' left out: ' + e2.message); } }, 1000);
        return null;
      }
    };
  }
  var doAttach  = retry(function (t, c, d) { return Interceptor.attach(t, fireWrap(t, profWrap(t, c)), d); }, 'attach');
  var doReplace = retry(function (t, c, d) { if (PROF) PROF.replaced.push(ufOff(t) + ' (' + (globalThis.__ffecMod || '?') + ')'); return Interceptor.replace(t, c, d); }, 'replace');
  var doPatch   = retry(function (t, c, d) { return Memory.patchCode(t, c, d); }, 'patchCode');

  // ---- TXM soft-detach -------------------------------------------------------------------------------
  // Under TXM a runtime handle.detach() (or a re-attach) would restore/rewrite __text -> silent kill. So a
  // target is Interceptor-attached ONCE, permanently, and HOOK.attach hands back a handle whose detach()
  // merely DISABLES that callback (a JS flag) instead of removing the hook; a later re-attach re-enables.
  // Mods keep calling HOOK.attach / handle.detach() exactly as on PC/Android (standard Frida) - every bit of
  // TXM-safety lives here, so a mod ports in either direction untouched. Multiple mods may hook one address
  // (e.g. a shared battle method): each gets its own slot + its own per-call `this`. Disabled slots are
  // pruned on the next attach so re-arming (per fight) can't grow the list. Non-TXM path is unchanged: the
  // real Frida listener with a real detach(), so the proven M1 iPad bundle behaves exactly as before.
  var TXMREG = {};
  function gateCb(rec) {
    return {
      onEnter: function (a) { for (var i = 0; i < rec.cbs.length; i++) { var s = rec.cbs[i]; if (s.on && s.cb && s.cb.onEnter) { s.ctx = {}; try { s.cb.onEnter.call(s.ctx, a); } catch (e) {} } } },
      onLeave: function (r) { for (var i = 0; i < rec.cbs.length; i++) { var s = rec.cbs[i]; if (s.on && s.cb && s.cb.onLeave) { try { s.cb.onLeave.call(s.ctx || (s.ctx = {}), r); } catch (e) {} } } }
    };
  }
  function txmAttach(t, c, d) {
    if (!TXM) return doAttach(t, c, d);                               // iPad: real listener + real detach
    var key; try { key = ufRva(t) || ptr(t).toString(); } catch (e) { return doAttach(t, c, d); }
    var rec = TXMREG[key];
    if (!rec) { rec = TXMREG[key] = { cbs: [] }; doAttach(t, gateCb(rec), d); }   // install ONCE
    else { rec.cbs = rec.cbs.filter(function (s) { return s.on; }); }             // prune disabled first
    var slot = { cb: c, on: true, ctx: null };
    rec.cbs.push(slot);
    return { detach: function () { slot.on = false; } };
  }

  // ---- vtable / MethodInfo pointer-swap adapter (TXM) ------------------------------------------------
  // A swap-route (VTABLE / DEVIRT?) target can't be Interceptor-attached under TXM (that writes __text ->
  // silent kill), but virtual dispatch goes through each class's INLINE vtable, which lives in writable
  // DATA. So we hook it by overwriting the declaring class's vtable slot with a trampoline NativeCallback
  // (zero __text) AND every SUBCLASS whose slot N still holds the original methodPointer, so inherited
  // virtual calls on derived instances are caught too (each class has its own inline vtable copy, so a
  // subclass that doesn't override still points at the base impl and must be patched in its own vtable).
  // The manifest bakes per swap RVA: idx (s_TypeInfoTable index of the declaring class), argc (native arity
  // = argc + 2: this + params + MethodInfo*), passthrough (all args/ret ride x-registers -> an all-pointer
  // trampoline is ABI-identical to the view Interceptor.attach already gave these mods on the iPad). Only
  // passthrough targets are swapped; the rest keep route swap (so they run on the non-TXM iPad) but are
  // skipped here pending a typed trampoline. Mods call HOOK.attach exactly as on PC/Android - dispatch here
  // is automatic. handle.detach() just disables the callback slot (no vtable rewrite) - TXM-clean, same as
  // the soft-detach model; a re-attach re-enables. s_TypeInfoTable RVA / offsets are the device-proven ones.
  var IL2 = { TBL: 0xc2924e8, VT: 0x138, VID: 16, VCNT: 0x126 };   // vtable@0x138; VirtualInvokeData 16B {methodPtr@0,MethodInfo*@8}; vtableCount u16@0x126
  function il2Table() { var m = ufMod(); if (!m) return null; try { return m.base.add(IL2.TBL).readPointer(); } catch (e) { return null; } }
  function slotPtr(klass, slot) {                 // class's slot-N methodPointer, or null (too few slots / unreadable)
    try { if (slot >= klass.add(IL2.VCNT).readU16()) return null; return klass.add(IL2.VT + slot * IL2.VID).readPointer(); } catch (e) { return null; }
  }
  var _tlen = 0;
  function tableLen(tbl) {                         // length of s_TypeInfoTable (cached); probe to the end
    if (_tlen) return _tlen;
    var n = 0, miss = 0;
    for (var i = 0; i < 60000; i++) {
      var ok = false;
      try { if (!tbl.add(i * 8).readPointer().isNull()) ok = true; } catch (e) { ok = false; }
      if (ok) { n = i + 1; miss = 0; } else if (++miss > 256) break;
    }
    _tlen = n + 1;
    return _tlen;
  }
  // One rec per swap RVA, one trampoline in the vtable slot. attach callbacks go in rec.cbs; a replace sets
  // rec.repl (the mod's NativeCallback). The single trampoline composes them exactly as Interceptor does:
  //   onEnter(all live attach cbs) -> call (rec.replFn || rec.origFn) -> onLeave(all live attach cbs)
  // so replace defines the body and attach wraps it, and both can coexist on one virtual method. A replace's
  // body calls the REAL original directly (its own clickOrig NativeFunction at the method RVA, not the vtable
  // slot), so there is no recursion. detach() disables the attach slot; revert() clears the replace (slot
  // keeps the trampoline, which then calls the original) - both TXM-clean, no vtable rewrite.
  var SWAPREG = {}, PTRS = {};
  function ptrs(n) { return PTRS[n] || (PTRS[n] = (function () { var t = []; for (var i = 0; i < n; i++) t.push('pointer'); return t; })()); }
  function ensureRec(rva) {
    var rec = SWAPREG[rva];
    if (rec) return rec;
    var ent = gmap(rva);
    if (!ent || ent.idx == null || ent.slot == null) return { bad: 'no-idx/slot' };
    // Trampoline signature. passthrough -> all-pointer (every arg + ret rides an x-register; ABI-identical to
    // Interceptor, the fast path). Otherwise the manifest's typed `natsig` (float/double on v-registers, ints
    // matched to the mod's own callback). No natsig and not passthrough = by-value struct return (UniTask/
    // FrameData) we still can't express flat -> skip under TXM (route stays swap so it runs on the iPad).
    var sret, sargs;
    if (ent.passthrough === true) { sret = 'pointer'; sargs = ptrs((ent.argc || 0) + 2); }
    else if (ent.natsig && ent.natsig.args) { sret = ent.natsig.ret || 'pointer'; sargs = ent.natsig.args; }
    else return { bad: 'needs-typed-trampoline' };
    var m = ufMod(); if (!m) return { bad: 'no-UF' };
    var isVoid = (sret === 'void'), isPtr = (sret === 'pointer');
    // Build the native origFn + trampoline inside try/catch: a bad signature (a typed natsig the gadget's Frida
    // rejects) must NEVER throw into the mod's load (that would half-install and could wedge the script). On
    // failure drop the partial rec and report bad, so the swap just doesn't take (mod keeps running).
    try {
      rec = SWAPREG[rva] = { cbs: [], repl: null, replFn: null, swapped: 0, slots: [], tries: 0, ok: false,
                             declDone: false, subDone: false, idx: ent.idx, slot: ent.slot,
                             nargs: sargs.length, sret: sret, sargs: sargs };
      rec.orig = m.base.add(parseInt(rva, 16));
      rec.origFn = new NativeFunction(rec.orig, sret, sargs);
      rec.tramp = new NativeCallback(function () {
        var a = [], i, n = rec.nargs; for (i = 0; i < n; i++) a.push(arguments[i]);
        var cbs = rec.cbs, s;
        for (i = 0; i < cbs.length; i++) { s = cbs[i]; if (s.on && s.cb && s.cb.onEnter) { s.ctx = {}; try { s.cb.onEnter.call(s.ctx, a); } catch (e) {} } }
        var rv; try { rv = (rec.replFn || rec.origFn).apply(null, a); } catch (e) { rv = isPtr ? ptr(0) : 0; }
        var out = rv, shim = { replace: function (v) { out = isPtr ? ptr(v) : v; }, toString: function () { try { return '' + rv; } catch (e) { return ''; } } };
        for (i = 0; i < cbs.length; i++) { s = cbs[i]; if (s.on && s.cb && s.cb.onLeave) { try { s.cb.onLeave.call(s.ctx || (s.ctx = {}), shim); } catch (e) {} } }
        return isVoid ? undefined : out;
      }, sret, sargs);
    } catch (e) {
      delete SWAPREG[rva];
      return { bad: 'tramp-build:' + e };
    }
    return rec;
  }
  // return the vtable slot indices of `kl` whose methodPointer == orig. A method that implements an interface
  // (e.g. IPointerClickHandler.OnPointerClick) sits in BOTH its own virtual slot AND the class's interface
  // itable region - and Unity dispatches the click through the INTERFACE slot, not the plain virtual one. So
  // we must swap every slot holding orig, not just the manifest's MethodInfo.slot, or the hook is bypassed.
  function origSlots(kl, orig, cap) {
    var cnt; try { cnt = kl.add(IL2.VCNT).readU16(); } catch (e) { return []; }
    if (cnt > 4096) cnt = 4096;
    var out = [];
    for (var s = 0; s < cnt; s++) { var mp; try { mp = kl.add(IL2.VT + s * IL2.VID).readPointer(); } catch (e) { continue; } if (mp.equals(orig)) { out.push(s); if (cap && out.length >= cap) break; } }
    return out;
  }
  function writeSlots(kl, slots, tramp) { var n = 0; for (var i = 0; i < slots.length; i++) { try { kl.add(IL2.VT + slots[i] * IL2.VID).writePointer(tramp); n++; } catch (e) {} } return n; }
  // Two phases, so the retry is cheap and the startup scan is bounded:
  //   Phase 1 (cheap, retried until the class is live): resolve the DECLARING class directly via idx
  //     (s_TypeInfoTable[idx]) and swap every slot of it that holds orig. This is all the menu needs when the
  //     buttons are direct instances of the declaring class.
  //   Phase 2 (ONE pass, after phase 1 succeeds): sweep the table for SUBCLASSES that inherit the impl, but
  //     only check the specific slot indices phase 1 found (a non-overriding subclass holds orig at the same
  //     absolute slots), so it's ~len*slots reads, not len*vtableCount. Late-loading subclasses inherit the
  //     tramp for free (il2cpp copies the parent's current vtable at init), so one pass suffices.
  function pokeSwap(rec) {
    var tbl = il2Table(); if (!tbl) return 0;
    var added = 0;
    if (!rec.declDone) {
      var kl; try { kl = tbl.add(rec.idx * 8).readPointer(); } catch (e) { kl = null; }
      if (kl && !kl.isNull()) {
        var slots = origSlots(kl, rec.orig);
        if (slots.length) { added += writeSlots(kl, slots, rec.tramp); rec.slots = slots; rec.declDone = true; rec.ok = true; rec.swapped += 1; }
      }
    }
    if (rec.ok && !rec.subDone && rec.slots.length) {
      rec.subDone = true;
      var len = tableLen(tbl), slot0 = rec.slots, orig = rec.orig, tramp = rec.tramp, declPtr = null;
      try { declPtr = tbl.add(rec.idx * 8).readPointer(); } catch (e) {}
      for (var i = 0; i < len; i++) {
        var k2; try { k2 = tbl.add(i * 8).readPointer(); } catch (e) { continue; }
        if (!k2 || k2.isNull() || (declPtr && k2.equals(declPtr))) continue;
        var hit = false;
        for (var j = 0; j < slot0.length; j++) { var sp = slotPtr(k2, slot0[j]); if (sp && sp.equals(orig)) { try { k2.add(IL2.VT + slot0[j] * IL2.VID).writePointer(tramp); hit = true; added++; } catch (e) {} } }
        if (hit) rec.swapped += 1;
      }
    }
    return added;
  }
  // The declaring class may not be initialized at the mod's +5 s install (vtable[slot] != orig yet). Retry the
  // single scan up to ~20 s, until the first class takes the swap; then stop (late subclasses inherit it).
  // DO NOT extend this window: polling s_TypeInfoTable / scanning vtables for MINUTES races il2cpp class-init
  // during the title->Home navigation and intermittently corrupts a mid-init vtable -> boot hang (regressed in
  // 14aff94, reverted 12-03). A swap class that only goes live much later (the shop on some devices) must be
  // re-poked by an explicit post-Home trigger, NOT by background boot-window polling.
  function retrySwap(rva, rec, op, mod, where) {
    if (rec.ok) return;
    if (rec.tries >= 18) { tlog(op, mod, where, 'swap', 0, 'SKIP-swap-class-never-live'); say('! vtable-' + op + ' ' + where + ' (' + mod + ') class never initialized'); return; }
    rec.tries++;
    setTimeout(function () {
      try {
        if (pokeSwap(rec) > 0) { tlog(op, mod, where, 'swap', 1, 'VTABLE-' + op + '-late[slot=' + rec.slot + ' n=' + rec.swapped + ' try=' + rec.tries + ']'); say('vtable-' + op + ' (late) ' + where + ' (' + mod + ') slot=' + rec.slot + ' classes=' + rec.swapped); }
        else retrySwap(rva, rec, op, mod, where);
      } catch (e) { retrySwap(rva, rec, op, mod, where); }
    }, 1000);
  }
  function swapAttach(rva, cb) {
    var rec = ensureRec(rva), mod = modOf(rva), where = 'UF+' + rva;
    if (rec.bad) { tlog('attach', mod, where, 'swap', 0, 'SKIP-swap-' + rec.bad); say('! vtable-swap ' + where + ' (' + mod + ') skipped: ' + rec.bad); return NOOP_ATTACH; }
    rec.cbs = rec.cbs.filter(function (s) { return s.on; });   // prune disabled before re-arming
    var slot = { cb: cb, on: true, ctx: null };
    rec.cbs.push(slot);
    if (!rec.ok) { if (pokeSwap(rec) > 0) { tlog('attach', mod, where, 'swap', 1, 'VTABLE-swap[slot=' + rec.slot + ' n=' + rec.swapped + ']'); say('vtable-swap ' + where + ' (' + mod + ') slot=' + rec.slot + ' classes=' + rec.swapped); } else retrySwap(rva, rec, 'attach', mod, where); }
    return { detach: function () { slot.on = false; } };       // TXM-clean: disable, never rewrite the vtable
  }
  function swapReplace(rva, cbNative) {
    var rec = ensureRec(rva), mod = modOf(rva), where = 'UF+' + rva;
    if (rec.bad) { tlog('replace', mod, where, 'swap', 0, 'SKIP-swap-' + rec.bad); say('! vtable-replace ' + where + ' (' + mod + ') skipped: ' + rec.bad); return; }
    rec.repl = cbNative;
    try { rec.replFn = new NativeFunction(ptr(cbNative), rec.sret, rec.sargs); } catch (e) { rec.replFn = null; }
    if (!rec.ok) { if (pokeSwap(rec) > 0) { tlog('replace', mod, where, 'swap', 1, 'VTABLE-replace[slot=' + rec.slot + ' n=' + rec.swapped + ']'); say('vtable-replace ' + where + ' (' + mod + ') slot=' + rec.slot + ' classes=' + rec.swapped); } else retrySwap(rva, rec, 'replace', mod, where); }
    else { tlog('replace', mod, where, 'swap', 1, 'VTABLE-replace[reuse slot=' + rec.slot + ' n=' + rec.swapped + ']'); }
  }
  function swapRevert(rva) { var rec = SWAPREG[rva]; if (rec) { rec.repl = null; rec.replFn = null; } }

  // Interceptor's own methods are read-only: the mods call HOOK.* instead.
  globalThis.HOOK = {
    // Under TXM a swap-route (virtual) target is hooked via the vtable adapter (zero __text), not Interceptor;
    // everything else goes through the guard + soft-detach. On the non-TXM iPad, TXM is false, so swap targets
    // take the normal Interceptor path (warm virtual method, attaches fine) - no behavior change there.
    attach:  function (t, c, d) {
      if (TXM) { try { var rva = ufRva(t), ent = rva ? gmap(rva) : null; if (ent && ent.route === 'swap') return swapAttach(rva, c); } catch (e) { try { say('! HOOK.attach swap dispatch: ' + e); } catch (e2) {} return NOOP_ATTACH; } }
      return guard('attach', t)  ? txmAttach(t, c, d)  : NOOP_ATTACH;
    },
    // A swap-route replace becomes a vtable-slot replacement (the mod's NativeCallback becomes the slot's
    // body, composed with any attach cbs). Non-swap replace takes the normal Interceptor path / guard.
    replace: function (t, c, d) {
      if (TXM) { try { var rva = ufRva(t), ent = rva ? gmap(rva) : null; if (ent && ent.route === 'swap') { swapReplace(rva, c); return; } } catch (e) { try { say('! HOOK.replace swap dispatch: ' + e); } catch (e2) {} return; } }
      return guard('replace', t) ? doReplace(t, c, d) : undefined;
    },
    // Interceptor.revert / flush siblings so a mod reverts a replace through HOOK (standard Frida on PC/
    // Android). Under TXM a swap-route replace is cleared in the adapter (slot keeps the trampoline, which
    // then calls the original); other TXM replaces were guard-skipped, so there is nothing to revert/flush.
    revert:  function (t) { if (TXM) { var rva = ufRva(t), ent = rva ? gmap(rva) : null; if (ent && ent.route === 'swap') { swapRevert(rva); return; } return; } try { Interceptor.revert(t); } catch (e) {} },
    flush:   function () { if (!TXM) try { Interceptor.flush(); } catch (e) {} },
    // Memory.patchCode(addr, size, apply): guard then patch. size as 2nd arg, apply callback 3rd.
    patchCode: function (t, size, apply) { return guard('patch', t) ? doPatch(t, size, apply) : undefined; },
    // NativeFunction factory with attribution/telemetry. Calling a function writes no __text, so it is never
    // skipped; telemetry records it (a mod that CALLS into a grafted prologue, e.g. fps setRate, surfaces here).
    call: function (t, ret, args, abi) {
      var rva = ufRva(t), ent = rva ? gmap(rva) : null;
      tlog('call', modOf(rva), rva ? 'UF+' + rva : String(t), ent ? ent.route : (rva ? 'unlisted' : 'non-uf'), ent && ent.route === 'graft', 'nativefunc');
      return abi ? new NativeFunction(t, ret, args, abi) : new NativeFunction(t, ret, args);
    }
  };
})();
