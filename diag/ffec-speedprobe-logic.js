/* TEST ONLY (11-26): where loading / transitions spend time. Appended to a copy of the bundle, never shipped:
 *   cat drop/ffec-mods.js diag/ffec-speedprobe-logic.js > drop/ffec-mods-speedprobe.js; ios_dev.py push it
 * Findings 11-26 (iPad Pro M1): fades 0.1-0.67 s; no blocking fixed waits on the way Home (tips 5 s, Preloader 0.3/1 s,
 * battle sync timeouts 3/7 s all run beside the load); battle -> Home ~6 s = scene load ~1 s + ~4 s of the game's own
 * Home setup (no network / instantiation / bundle loads). Frame Rate 120 shortens it (Unity time-slices loading per
 * frame); forcing loading priority High (below) did NOT help (same ~6 s) and dropped in-fight fps to 71-94: kept off.
 * Logs [speed] lines: the game's frame-rate settings and loading priority, every ColorFader fade (which fader, length),
 * and each WaitForStableFrameRate wait (frames and ms). */
setTimeout(function speedprobe() {
  var base = Process.getModuleByName('UnityFramework').base;
  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
  function say(s) { try { send('[speed] ' + s); } catch (e) {} }
  var P = 'pointer', NULL0 = ptr(0);
  var getName = nf(0x70666b4, P, [P, P]), goOf = nf(0x7060b10, P, [P, P]);
  function rs(s) { try { return s.isNull() ? '' : s.add(0x14).readUtf16String(s.add(0x10).readS32()); } catch (e) { return '?'; } }
  function who(c) { try { return rs(getName(goOf(c, NULL0), NULL0)); } catch (e) { return '?'; } }
  ffecR.onMain(function () {
    try {
      var lp = nf(0x7017FF0, 'int', [P])(NULL0), tfr = nf(0x576FD0, 'int', [P])(NULL0), cfr = nf(0x577094, 'int', [P])(NULL0);
      say('loading priority ' + lp + ' (0 low .. 4 high), game target fps ' + tfr + ', current ' + cfr);
    } catch (e) { say('settings: ' + e); }
  });
  var n = 0;
  HOOK.attach(base.add(0x1D49680), { onEnter: function (a) {           // ColorFader.FadeOutAsyncInternal(token, Color, duration)
    if (n++ < 200) say('fade OUT ' + this.context.s4.toFixed(2) + ' s on ' + who(a[0]));
  } });
  HOOK.attach(base.add(0x1D4983C), { onEnter: function (a) {           // ColorFader.FadeInAsyncInternal(token, alpha, duration)
    if (n++ < 200) say('fade IN  ' + this.context.s1.toFixed(2) + ' s on ' + who(a[0]));
  } });
  var waits = {};
  HOOK.attach(base.add(0x2037DC), {                                     // <WaitForStableFrameRateCoroutine>d__29.MoveNext
    onEnter: function (a) { this.me = a[0]; var k = a[0].toString(); if (!waits[k]) waits[k] = Date.now(); },
    onLeave: function (r) {
      if ((r.toInt32() & 1) === 0) { var k = this.me.toString(), t0 = waits[k]; delete waits[k];
        try { say('stable-fps wait done: ' + this.me.add(0x20).readS32() + ' frames, ' + (Date.now() - t0) + ' ms (target ' + this.me.add(0x28).readFloat().toFixed(1) + ')'); } catch (e) {} }
    }
  });
  // network: each UnityWebRequest from send to dispose
  var getUrl = nf(0x72C5CFC, P, [P, P]), reqs = {};
  HOOK.attach(base.add(0x72C547C), { onEnter: function (a) {          // UnityWebRequest.SendWebRequest
    var u = ''; try { u = rs(getUrl(a[0], NULL0)); } catch (e) {} reqs[a[0].toString()] = { t: Date.now(), u: u };
    say('net -> ' + u.replace(/^https?:\/\/[^\/]+/, '').slice(0, 90));
  } });
  HOOK.attach(base.add(0x72C5310), { onEnter: function (a) {          // UnityWebRequest.Dispose
    var r = reqs[a[0].toString()]; if (!r) return; delete reqs[a[0].toString()];
    say('net <- ' + (Date.now() - r.t) + ' ms ' + r.u.replace(/^https?:\/\/[^\/]+/, '').slice(0, 90));
  } });
  // asset loads per second (AssetManager.LoadAssetWithHandleAsync<T>, shared)
  var nAssets = 0;
  HOOK.attach(base.add(0x3191f84), { onEnter: function () { nAssets++; } });
  setInterval(function () { if (nAssets) { say('assets loaded in the last 1 s: ' + nAssets); nAssets = 0; } }, 1000);
  // what sends the game back to the title: ResetApplication / ClearApplicationAsync / SetupApplicationAsync, with callers
  [[0x561FC0, 'ResetApplication'], [0x5774C4, 'ClearApplicationAsync'], [0x577624, 'SetupApplicationAsync']].forEach(function (h) {
    HOOK.attach(base.add(h[0]), { onEnter: function () {
      var bt = []; try { Thread.backtrace(this.context, Backtracer.FUZZY).slice(0, 10).forEach(function (p) { var o = p.sub(base); bt.push(o.compare(ptr(0xd000000)) < 0 ? 'UF+0x' + o.toString(16) : p.toString()); }); } catch (e) {}
      say('APP ' + h[1] + ' called from ' + bt.join(' < '));
    } });
  });
  // the frame rate actually reached: UI updates per second (CanvasUpdateRegistry.PerformUpdate runs once a frame)
  var frames = 0, fpsAt = Date.now();
  HOOK.attach(base.add(0x7149f60), { onEnter: function () { frames++; } });
  setInterval(function () { var t = Date.now(); say('measured ' + Math.round(frames * 1000 / (t - fpsAt)) + ' fps'); frames = 0; fpsAt = t; }, 15000);
  if (globalThis.FFEC_PROBE_PRIO) {   // the experiment above, opt-in only
  // EXPERIMENT (11-26): background loading priority forced to High (4) - the game keeps BelowNormal (1) outside its
  // scene-change step; Unity then integrates loaded scenes / assets in small per-frame slices
  HOOK.attach(base.add(0x7018024), { onEnter: function (a) { if (a[0].toInt32() !== 4) a[0] = ptr(4); } });   // Application.set_backgroundLoadingPriority
  ffecR.onMain(function () { try { nf(0x7018024, 'void', ['int', P])(4, NULL0); say('loading priority now ' + nf(0x7017FF0, 'int', [P])(NULL0)); } catch (e) { say('prio: ' + e); } });
  }
  // objects created and asset-bundle loads per second; scene loads
  var nClone = 0, nAb = 0;
  HOOK.attach(base.add(0x7066E64), { onEnter: function () { nClone++; } });
  HOOK.attach(base.add(0x706706C), { onEnter: function () { nClone++; } });
  HOOK.attach(base.add(0x7012368), { onEnter: function () { nAb++; } });
  setInterval(function () { if (nClone || nAb) { say('per 1 s: ' + nClone + ' objects created, ' + nAb + ' bundle loads'); nClone = 0; nAb = 0; } }, 1000);
  HOOK.attach(base.add(0x707DB54), { onEnter: function (a) { say('scene load ' + rs(a[0])); } });
  say('probe on');
}, 12000);
