/* ffec-atbeven (iOS port of the Android/Reunion mod, ffec-mods.js ~4938-5170): extra max ATB (memoria etc.) gets
 * segments as wide as the normal ones. The game draws the base 7 in AtbGaugePresenter and bolts the extras on as a
 * separate AddAtbGaugePresenter squeezed to about half width. After the game's own AdjustSizeAndPosition / Setup this
 * splits the same total width evenly: gauge root + add-on gauge resized, segment lines and max-ATB glows moved. Fills
 * are the game's (sliders stretch with their rects). No segment-filled flash; all extras shown (no cap: sub-weapons give
 * up to 14). Watches only (attach onLeave) - never replaces a game method (Android crash lesson). Bars are marked and
 * laid out once per frame from the CanvasUpdateRegistry.PerformUpdate pump (before drawing). Switch "atbeven" (on unless
 * false); applied when a bar is built, so a change takes effect from the next fight. Offsets from ffec-namemap.json. */
(function atbeven() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(atbeven, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base;
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-atbeven.log';
  var nlog = 0;
  function alog(s) { if (nlog++ > 200) return; try { send('[atb] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }
  function flag(k, d) { try { var j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); return j[k] !== undefined ? j[k] !== false : d; } catch (e) { return d; } }
  var ON = flag('atbeven', true);
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (k === 'atbeven' && v !== ON) { ON = v; alog('atbeven -> ' + v + ' (from the next fight)'); } };

  // AtbGaugePresenter (M) / AddAtbGaugePresenter (A) field offsets (iOS map)
  var M = { self: 0x18, slider: 0x58, unitW: 0x60, unitPosX: 0x68, frames: 0x88, root: 0x90, add: 0xa0, loopFx: 0xa8, maxFx: 0xb0, cupY: 0xbc };
  var A = { self: 0x18, skillFx: 0x40, slider: 0x60, unitPosX: 0x68, unitFxPosX: 0x70, unitW: 0x78, frames: 0x90, cupY: 0xac };
  var M_KLASS = null;
  try { M_KLASS = base.add(0xc2924e8).readPointer().add(15490 * 8).readPointer(); } catch (e) {}
  // CAP: Android capped extras at 3 (10 total, the game's max then); sub-weapons now give up to 14 -> no cap
  var BARS = { 'pfb_ui_battle_gauge_atb': 1, 'pfb_ui_battle_gauge_atb_friend': 1 }, CAP = Infinity;

  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
  var P = 'pointer', V2 = ['float', 'float'], V3 = ['float', 'float', 'float'], R4 = ['float', 'float', 'float', 'float'];
  var F = {
    alive: nf(0x70664ec, 'bool', [P, P]), getName: nf(0x70666b4, P, [P, P]), go: nf(0x7060b10, P, [P, P]),
    activeSelf: nf(0x7062884, 'bool', [P, P]), parent: nf(0x706f3fc, P, [P, P]),
    getSD: nf(0x706e08c, V2, [P, P]), setSD: nf(0x706e134, 'void', [P, V2, P]),
    getAP: nf(0x706df40, V2, [P, P]), setAP: nf(0x706dfe8, 'void', [P, V2, P]),
    pivot: nf(0x706e1d8, V2, [P, P]), rect: nf(0x706dbfc, R4, [P, P]), pos: nf(0x706f694, V3, [P, P]), lossy: nf(0x7071c24, V3, [P, P]),
    slGet: nf(0x72a3914, 'float', [P, P]), slSet: nf(0x72a39c4, 'void', [P, 'float', P]), slFill: nf(0x72a2fa0, P, [P, P])
  };
  function ok(p) { return !!p && !p.isNull(); }
  function alive(o) { return ok(o) && !!F.alive(o, NULL); }
  function nm(t) { var s = F.getName(t, NULL); if (!ok(s)) return ''; var n = s.add(0x10).readS32(); return n > 0 && n < 256 ? s.add(0x14).readUtf16String(n) : ''; }
  function act(t) { return !!F.activeSelf(F.go(t, NULL), NULL); }
  function rp(o, off) { return o.add(off).readPointer(); }
  function arr(a) { if (!ok(a)) return []; var n = a.add(0x18).readU32(), o = []; for (var i = 0; i < n && i < 64; i++) o.push(a.add(0x20 + i * 8).readPointer()); return o; }
  function farr(a) { if (!ok(a)) return []; var n = a.add(0x18).readU32(), o = []; for (var i = 0; i < n && i < 64; i++) o.push(a.add(0x20 + i * 4).readFloat()); return o; }
  function fset(a, i, v) { a.add(0x20 + i * 4).writeFloat(v); }
  function getx(t, g) { return g(t, NULL)[0]; }
  function setx(t, g, s, x) { var v = g(t, NULL); s(t, [x, v[1]], NULL); }

  var mine = {}, origArr = {}, fails = 0, logs = 0;
  function baseline(t, g, tag) { var k = t.toString() + tag, cur = getx(t, g), m = mine[k]; return (m && Math.abs(cur - m.wrote) < 0.01) ? m.orig : cur; }
  function put(t, g, s, tag, orig, x) { setx(t, g, s, x); mine[t.toString() + tag] = { orig: orig, wrote: x }; }
  function parentIs(t, p) { try { return F.parent(t, NULL).equals(p); } catch (e) { return false; } }
  function orig(owner, off, isArr) {                    // the game's array / float before we rewrote it, per presenter
    var key = owner.toString() + ':' + off;
    if (!origArr[key]) origArr[key] = isArr ? { a: farr(rp(owner, off)) } : { n: owner.add(off).readFloat() };
    return origArr[key];
  }
  function wx(t) { var rc = F.rect(t, NULL), p = F.pos(t, NULL)[0], sc = F.lossy(t, NULL)[0], l = p + rc[0] * sc; return { l: l, r: l + rc[2] * sc, s: sc }; }

  function fix(m) {
    var self = rp(m, M.self); if (!alive(self) || !BARS[nm(self)]) return;
    // no segment-filled flash: its width is (cost - before) * _gaugeOneUnitWidth; its y parked off screen
    m.add(M.unitW).writeFloat(0); m.add(M.cupY).writeFloat(-10000);
    var add = rp(m, M.add); if (!alive(add)) return;
    add.add(A.unitW).writeFloat(0); add.add(A.cupY).writeFloat(-10000);
    var aself = rp(add, A.self);
    if (!act(aself)) {                                   // no extra ATB now: give back the game's tables if we changed them
      var kp = origArr[m.toString() + ':' + M.unitPosX];
      if (kp) { var pa = rp(m, M.unitPosX); for (var q = 0; q < kp.a.length; q++) fset(pa, q, kp.a[q]); }
      return;
    }
    var root = rp(m, M.root), fr = arr(rp(m, M.frames)), afr = arr(rp(add, A.frames));
    var nb = 1, extra = 1, i;
    for (i = 0; i < fr.length; i++) if (act(fr[i])) nb++;
    for (i = 0; i < afr.length; i++) if (act(afr[i])) extra++;
    var rootW = baseline(root, F.getSD, 'w'), addW = baseline(aself, F.getSD, 'w'), rootX = getx(root, F.getAP);
    if (!(rootW > 0 && addW > 0)) return;
    // add-on gauge: lead-in L under the base gauge's end cap + tail T after the last segment keep their size
    var upx = orig(add, A.unitPosX, true).a, unitSum = 0;
    for (i = 1; i <= extra && i < upx.length; i++) unitSum += upx[i];
    var f0 = afr[0], f0w = getx(f0, F.getSD), f0p = getx(f0, F.pivot);
    var L = extra > 1 && upx.length > 1 ? baseline(f0, F.getAP, 'x') + f0w * (0.5 - f0p) - upx[1] : 0;
    var T = addW - L - unitSum;
    if (!(L >= 0 && L < addW / 2 && T >= -2 && T < addW / 4)) { L = 0; T = 0; }
    var mfa = wx(F.parent(F.slFill(rp(m, M.slider), NULL), NULL));
    var afaT = F.parent(F.slFill(rp(add, A.slider), NULL), NULL), afa = wx(afaT), aw = wx(aself), sc = mfa.s;
    if (!(sc > 0)) return;
    var u = (afa.r - mfa.l) / sc / (nb + extra);
    var rootCur = getx(root, F.getSD), addCur = getx(aself, F.getSD);
    var newRoot = rootCur + (nb * u - (mfa.r - mfa.l) / sc);
    var a1 = mfa.l + nb * u * sc, newAdd = addCur + (afa.l - a1) / sc, Fo = (afa.l - aw.l) / sc;
    if (Fo < 0 && Fo > -1) Fo = 0;
    if (!(u > 0 && newRoot > 0 && newAdd > Fo && Fo >= 0 && Fo < newAdd / 2)) { if (fails++ < 8) alog('layout out of range: u ' + u + ' root ' + newRoot + ' add ' + newAdd + ' F ' + Fo); return; }
    var k = newRoot / rootW;
    put(root, F.getSD, F.setSD, 'w', rootW, newRoot);
    put(aself, F.getSD, F.setSD, 'w', addW, newAdd);
    try { var sep = rp(add, A.skillFx); if (alive(sep)) { var sv = F.getAP(sep, NULL); if (sv[1] > -9000) F.setAP(sep, [sv[0], -10000], NULL); } } catch (e) { if (fails++ < 8) alog('skill layer hide: ' + e); }
    function move(list, kk, wide) {
      list.forEach(function (t) {
        var x = baseline(t, F.getAP, 'x'), o = parentIs(t, root) ? 0 : rootX;
        put(t, F.getAP, F.setAP, 'x', x, o + (x - o) * kk);
        if (wide) { var w0 = baseline(t, F.getSD, 'w'); put(t, F.getSD, F.setSD, 'w', w0, w0 * kk); }
      });
    }
    move(fr, k, false); move(arr(rp(m, M.loopFx)), k, true); move(arr(rp(m, M.maxFx)), k, true);
    function scaleArr(owner, off, kk, from) { var o = orig(owner, off, true).a, a = rp(owner, off); for (var q = 0; q < o.length; q++) fset(a, q, q < from ? o[q] : o[q] * kk); }
    var r = u / ((addW - L - T) / extra);
    scaleArr(m, M.unitPosX, k, 0); m.add(M.unitW).writeFloat(0);
    scaleArr(add, A.unitFxPosX, r, 1); add.add(A.unitW).writeFloat(0);
    afr.forEach(function (t, j) { var w = getx(t, F.getSD), pv = getx(t, F.pivot); put(t, F.getAP, F.setAP, 'x', baseline(t, F.getAP, 'x'), Fo + (j + 1) * u - w * (0.5 - pv)); });
    if (logs < 12) { var a2 = wx(afaT), m2 = wx(F.parent(F.slFill(rp(m, M.slider), NULL), NULL)); alog('  fill areas: base ends ' + m2.r.toFixed(2) + ', extra starts ' + a2.l.toFixed(2) + ' (was ' + mfa.r.toFixed(2) + ' / ' + afa.l.toFixed(2) + '), unit ' + u.toFixed(1) + ', F ' + Fo.toFixed(1)); }
    if (logs++ < 12) alog(nm(self) + ': base ' + nb + ' + extra ' + extra + ' (of ' + afr.length + ' add-on lines; lead ' + L.toFixed(1) + ', tail ' + T.toFixed(1) + '), segments ' + (rootW / nb).toFixed(1) + ' / ' + ((addW - L - T) / extra).toFixed(1) + ' -> ' + u.toFixed(1));
  }

  // 10 is the cap: the add-on gauge never shows more than 3 on top of the base 7
  var realMax = {}, capLogs = 0;
  HOOK.attach(base.add(0xf9e358), { onEnter: function (a) {                 // AddAtbGaugePresenter.Refresh(int)
    if (!ON) return; var n = a[1].toInt32(); realMax[a[0].toString()] = n;
    if (n > CAP) { a[1] = ptr(CAP); if (capLogs++ < 6) alog('cap: add-on gauge ' + n + ' -> ' + CAP); }
  } });
  HOOK.attach(base.add(0xf9e5ec), { onEnter: function (a) {                 // PlayChargeCost(int,int,int,float,bool,float)
    if (!ON || a[3].toInt32() <= CAP) return; for (var q = 1; q <= 3; q++) if (a[q].toInt32() > CAP) a[q] = ptr(CAP);
  } });
  function rescale(addP) {                               // add-on slider = cost / real max -> rescaled to the 3 shown
    if (!ok(addP)) return; var rm = realMax[addP.toString()]; if (!(rm > CAP)) return;
    var sl = rp(addP, A.slider); if (!ok(sl)) return;
    F.slSet(sl, Math.min(1, F.slGet(sl, NULL) * rm / CAP), NULL);
  }
  HOOK.attach(base.add(0xf9e5c4), { onEnter: function (a) { this.p = a[0]; },  // UpdateSlider(float,float)
    onLeave: function () { if (ON) try { rescale(this.p); } catch (e) { if (fails++ < 8) alog('slider rescale: ' + e); } } });
  var O_THIS = 0x18, thisOk = 0;                         // <>c__DisplayClass0_0.<>4__this (between atbChargeModel@0x10 and isActiveAddGauge@0x20)
  HOOK.attach(base.add(0xf9fb34), { onEnter: function (a) { this.d = a[0]; },  // AtbGaugePresenter.<>c__DisplayClass0_0.<Setup>b__0
    onLeave: function () {
      if (!ON) return;
      try {
        var pr = this.d.add(O_THIS).readPointer(); if (!ok(pr)) return;
        if (M_KLASS && !pr.readPointer().equals(M_KLASS)) { if (thisOk++ === 0) alog('b__0: <>4__this at 0x18 is not an AtbGaugePresenter - lambda not used'); return; }
        rescale(rp(pr, M.add));
      } catch (e) { if (fails++ < 8) alog('slider rescale (b__0): ' + e); }
    } });

  // bars sized/set up several times in a frame are marked, laid out once before drawing (PerformUpdate pump)
  var dirty = {};
  [0xf9f598, 0xf9ec08].forEach(function (rva, i) {                                 // AdjustSizeAndPosition(float,int,int) / Setup(ICharacter)
    HOOK.attach(base.add(rva), {
      onEnter: function (a) { this.p = a[0]; if (i === 0 && ON && a[2].toInt32() > CAP) a[2] = ptr(CAP); },
      onLeave: function () { if (ON) dirty[this.p.toString()] = this.p; }
    });
  });
  HOOK.attach(base.add(0x7149f60), { onEnter: function () {
    var ks = Object.keys(dirty); if (!ks.length) return;
    var d = dirty; dirty = {};
    ks.forEach(function (k) { try { if (alive(d[k])) fix(d[k]); } catch (e) { if (fails++ < 8) alog('fix: ' + (e.stack || e)); } });
  } });
  alog('ready (on=' + ON + ')');
})();
