/* ffec-buff-timers (iOS port of the Android/Reawakened mod, ffec-mods.js ~4620-4945): a countdown on each
 * buff/debuff/status icon for its last 9 seconds. Command.Battle.StatusEffectIcon._restTime (float s, 9999 = no end)
 * is what the game counts down. Each icon gets a copy of a TextMeshPro text the battle UI already has ("ffec-timer"),
 * in a column on the icon's left edge, in its own CanvasGroup that ignores the icon's blink; its alpha follows the
 * CanvasGroups above the row (so digits vanish with the battle UI). Digits: floor(_restTime), 9..0; nothing at >= 10.
 * Rows are collected where the game lays them out (CharacterStatusEffectIconPresenter.UpdateIconsActive / Setup ->
 * _activeIconInfos), marked and read once at the next tick. Every kept object is held by a managed GCHandle (the
 * Android crash lesson: pooled icons freed after a fight). Ticks run on the main thread from the
 * CanvasUpdateRegistry.PerformUpdate per-frame pump: digits every 200 ms, their fade (row visibility) every frame. Switch: "bufftimers" (on unless false), live.
 * Assumes makeIl2 + __MAP defined above (only for String/Char helpers). */
(function bufftimers() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(bufftimers, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, il2 = makeIl2(base, __MAP);
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-bufftimers.log';
  var nlog = 0;
  function ilog(s) { if (nlog++ > 200) return; try { send('[timers] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }
  function flag(k, d) { try { var j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); return j[k] !== undefined ? j[k] !== false : d; } catch (e) { return d; } }
  var ON = flag('bufftimers', true);
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (k === 'bufftimers' && v !== ON) { ON = v; ilog('bufftimers -> ' + v + ' (live)'); } };

  var SHOW_BELOW = 10, TICK_MS = 200, NAME = 'ffec-timer';
  var RGB = [1, 1, 0.55, 1], BUFF_STROKE = [10, 45, 125], DEBUFF_STROKE = [125, 15, 25], STROKE_WIDTH = 0.15, FACE_DILATE = 0.25;
  var DIGIT_FONT = 20, DIGIT_BOX = 12, DIGIT_X = 3, DIGIT_Y = -2;
  var REST_OFF = 0xac, LIST_OFF = 0x108, L_ITEMS = 0x10, L_SIZE = 0x18, AI_ICON = 0x18, AI_POS = 0x20;

  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
  var P = 'pointer', V2 = ['float', 'float'], V3 = ['float', 'float', 'float'], C4 = ['float', 'float', 'float', 'float'];
  var F = {
    toStr: il2.cls('System.Char').method('ToString', 0).fn(),
    concat: new NativeFunction(il2.cls('System.String').method('Concat', 2).addr, P, [P, P, P]),
    alive: nf(0x70664ec, 'bool', [P, P]), getName: nf(0x70666b4, P, [P, P]), setName: nf(0x7066774, 'void', [P, P, P]),
    inst2: nf(0x7066ea4, P, [P, P, P]), inst1: nf(0x7066d64, P, [P, P]),
    tr: nf(0x7060ad0, P, [P, P]), go: nf(0x7060b10, P, [P, P]), goTr: nf(0x70626d4, P, [P, P]),
    child: nf(0x7072008, P, [P, 'int', P]), nChild: nf(0x7071900, 'int', [P, P]), parent: nf(0x706f3fc, P, [P, P]),
    active: nf(0x7062834, 'void', [P, 'bool', P]), activeH: nf(0x70628c4, 'bool', [P, P]), pos: nf(0x706f694, ['float', 'float', 'float'], [P, P]), goComp: nf(0x7062008, P, [P, P, P]), addComp: nf(0x7062684, P, [P, P, P]),
    getType: nf(0x75851bc, P, [P, P]), enabled: nf(0x70609d0, 'void', [P, 'bool', P]),
    aMin: nf(0x706dd50, 'void', [P, V2, P]), aMax: nf(0x706de9c, 'void', [P, V2, P]), pivot: nf(0x706e280, 'void', [P, V2, P]),
    setSD: nf(0x706e134, 'void', [P, V2, P]), setAP: nf(0x706dfe8, 'void', [P, V2, P]), scale: nf(0x70702f4, 'void', [P, V3, P]),
    setText: nf(0x6fa02c0, 'void', [P, P, P]), autoSize: nf(0x6fa1818, 'void', [P, 'bool', P]), fontSize: nf(0x6fa15dc, 'void', [P, 'float', P]),
    wrap: nf(0x6fa1c84, 'void', [P, 'bool', P]), align: nf(0x6fa19f8, 'void', [P, 'int', P]),
    getFSM: nf(0x6fa04c8, P, [P, P]), setFSM: nf(0x6fa04d0, 'void', [P, P, P]), setColor: nf(0x6fa07a4, 'void', [P, C4, P]),
    raycast: nf(0x71500a4, 'void', [P, 'bool', P]), maskable: nf(0x7296d34, 'void', [P, 'bool', P]),
    cgIgnore: nf(0x728971c, 'void', [P, 'bool', P]), cgIgnoreGet: nf(0x72896dc, 'bool', [P, P]), cgAlpha: nf(0x728956c, 'void', [P, 'float', P]),
    cgAlphaGet: nf(0x728952c, 'float', [P, P]), cgBlocks: nf(0x728968c, 'void', [P, 'bool', P]), cgInter: nf(0x72895fc, 'void', [P, 'bool', P]),
    matGetColor: nf(0x7034468, C4, [P, P, P]), matSetColor: nf(0x703459c, 'void', [P, P, C4, P]), matSetFloat: nf(0x70384fc, 'void', [P, P, 'float', P]),
    gcAlloc: nf(0x744ff90, P, [P, P]), gcFree: nf(0x745005c, 'void', [P, P])
  };
  function ok(p) { return !!p && !p.isNull(); }
  function sstr(j) { var o = null; for (var i = 0; i < j.length; i++) { var c = Memory.alloc(2); c.writeU16(j.charCodeAt(i)); var one = F.toStr(c, NULL); o = o ? F.concat(o, one, NULL) : one; } return o; }
  function alive(o) { return ok(o) && !!F.alive(o, NULL); }
  function nm(t) { return il2.readStr(F.getName(t, NULL)) || ''; }
  function comp(goOrNull, type) { if (!ok(goOrNull)) return null; var c = F.goComp(goOrNull, sstr(type), NULL); return ok(c) ? c : null; }
  // managed GCHandle: keeps the managed wrapper from being collected/reused while we hold its pointer
  function hold(o) { return ok(o) ? F.gcAlloc(o, NULL) : null; }
  function drop(h) { if (!h || h.isNull()) return; try { var cell = Memory.alloc(8); cell.writePointer(h); F.gcFree(cell, NULL); } catch (e) {} }

  var icons = {}, source = null, sourceH = null, CGTYPE = null, logs = 0, fails = 0;
  function dropEntry(e) { drop(e.hIcon); drop(e.hText); drop(e.hGroup); drop(e.hRow); e.hIcon = e.hText = e.hGroup = e.hRow = null; e.row = null; }

  // a TextMeshPro text from the battle UI to copy: the first under the presenter's panel (names, HP...)
  function findTMP(root) {
    var q = [root], seen = 0;
    while (q.length && seen < 400) {
      var t = q.shift(); seen++;
      if (nm(t) !== NAME) { var c = comp(F.go(t, NULL), 'TextMeshProUGUI'); if (c) return { c: c, t: t }; }
      for (var i = 0, n = F.nChild(t, NULL); i < n; i++) q.push(F.child(t, i, NULL));
    }
    return null;
  }
  function findSource(p) {
    if (alive(source)) return source;
    for (var t = F.tr(p, NULL), d = 0; d < 6 && ok(t); d++, t = F.parent(t, NULL)) {
      var f = findTMP(t);
      if (f) { drop(sourceH); source = f.c; sourceH = hold(source); ilog('text to copy: ' + nm(f.t) + ' (under ' + nm(t) + ')'); return source; }
    }
    return null;
  }
  function cgType(icon) {                                // harvest System.Type of CanvasGroup from a live one (3.10 Route A)
    if (CGTYPE) return CGTYPE;
    for (var x = F.tr(icon, NULL), d = 0; d < 24 && ok(x); d++, x = F.parent(x, NULL)) { var g = comp(F.go(x, NULL), 'CanvasGroup'); if (g) { CGTYPE = F.getType(g, NULL); ilog('CanvasGroup type harvested'); return CGTYPE; } }
    return null;
  }
  function makeText(icon) {
    var it = F.tr(icon, NULL), go = F.inst2(F.go(source, NULL), it, NULL);
    F.setName(go, sstr(NAME), NULL);
    var tr = F.goTr(go, NULL), text = comp(go, 'TextMeshProUGUI');
    var ad = comp(go, 'TextMeshProLocalizeTextAdapter'); if (ad) F.enabled(ad, 0, NULL);
    F.aMin(tr, [0, 0], NULL); F.aMax(tr, [0, 1], NULL); F.pivot(tr, [0.5, 0.5], NULL);
    F.setSD(tr, [DIGIT_BOX, 0], NULL); F.setAP(tr, [DIGIT_X, DIGIT_Y], NULL); F.scale(tr, [1, 1, 1], NULL);
    try { F.autoSize(text, 0, NULL); F.fontSize(text, DIGIT_FONT, NULL); F.wrap(text, 0, NULL); F.align(text, 514, NULL); F.raycast(text, 0, NULL); F.maskable(text, 0, NULL); } catch (e) { if (fails++ < 4) ilog('text setup: ' + e); }
    var g = null, T = cgType(icon);
    if (T) try {
      g = comp(go, 'CanvasGroup'); if (!g) g = F.addComp(go, T, NULL);
      if (ok(g)) { F.cgIgnore(g, 1, NULL); F.cgAlpha(g, 1, NULL); F.cgBlocks(g, 0, NULL); F.cgInter(g, 0, NULL); } else g = null;
    } catch (e) { g = null; if (fails++ < 4) ilog('canvas group: ' + e); }
    F.setText(text, sstr(' '), NULL);
    F.active(go, 1, NULL);
    return { text: text, group: g };
  }
  // two stroke materials (buff / debuff) shared by every digit, made once from the copied text's material
  var MATS = {}, MATH = {};
  function sharedMat(positive) {
    var k = positive ? 'b' : 'd';
    if (MATS[k] && alive(MATS[k])) return MATS[k];
    var m = F.inst1(F.getFSM(source, NULL), NULL), st = positive ? BUFF_STROKE : DEBUFF_STROKE;
    F.matSetColor(m, sstr('_OutlineColor'), [st[0] / 255, st[1] / 255, st[2] / 255, 1], NULL);
    F.matSetFloat(m, sstr('_OutlineWidth'), STROKE_WIDTH, NULL); F.matSetFloat(m, sstr('_FaceDilate'), FACE_DILATE, NULL);
    drop(MATH[k]); MATH[k] = hold(m); MATS[k] = m;
    ilog('shared ' + (positive ? 'buff' : 'debuff') + ' digit material made');
    return m;
  }
  function setColour(text, positive) { F.setColor(text, RGB, NULL); try { F.setFSM(text, sharedMat(positive), NULL); } catch (e) { if (fails++ < 4) ilog('material: ' + e); } }

  // visibility of a row: the CanvasGroups above it, alphas multiplied up to the first that ignores its parents
  var rowGroups = {}, visVal = {};
  function groupsAbove(t) {
    var k = t.toString(), have = rowGroups[k];
    if (have && have.every(function (g) { return alive(g); })) return have;
    var out = [];
    for (var d = 0, x = t; d < 24 && ok(x); d++, x = F.parent(x, NULL)) { var g = comp(F.go(x, NULL), 'CanvasGroup'); if (g) { out.push(g); if (F.cgIgnoreGet(g, NULL)) break; } }
    if (have) have.hs.forEach(drop);
    out.hs = out.map(hold); rowGroups[k] = out;
    return out;
  }
  globalThis.__ffecTimersHide = function () {
    Object.keys(icons).forEach(function (k) { var e = icons[k]; try { if (e.group && e.alpha !== 0 && alive(e.group)) { F.cgAlpha(e.group, 0, NULL); e.alpha = 0; } } catch (x) {} });
    rowFrame = {};
  };

  // rows: an icon shows a digit only while it is in a live presenter's CURRENT _activeIconInfos (re-read from memory
  // every tick - the game reshuffles its pooled icons between panels on a character hop without always re-running
  // UpdateIconsActive/Setup, so a list remembered from the last layout went stale: Cloud's countdown on Aerith's icon)
  // and is active on screen.
  var pres = {}, live = {}, moveLogs = 0;
  function entry(ip, pos, pk) {
    var k = ip.toString(), e = icons[k];
    if (!e) e = icons[k] = { icon: ip, hIcon: hold(ip), text: null, group: null, row: null, hRow: null, shown: -2, alpha: -1, colour: null };
    if (e.pk && e.pk !== pk && e.shown >= 0 && moveLogs++ < 20) ilog('icon ' + k.slice(-5) + ' moved panel ' + e.pk.slice(-5) + ' -> ' + pk.slice(-5) + ' while showing ' + e.shown);
    if (e.row && e.pk !== pk) { drop(e.hRow); e.hRow = null; e.row = null; }       // new row: its fade groups re-found
    e.positive = pos; e.pk = pk;
  }
  function readLists() {
    live = {};
    Object.keys(pres).forEach(function (pk) {
      var r = pres[pk];
      if (!alive(r.o)) { drop(r.h); delete pres[pk]; return; }
      var lp = r.o.add(LIST_OFF).readPointer(); if (lp.isNull()) return;
      var arr = lp.add(L_ITEMS).readPointer(), n = lp.add(L_SIZE).readS32(); if (arr.isNull() || n < 0 || n > 64) return;
      for (var i = 0; i < n; i++) {
        var info = arr.add(0x20 + i * 8).readPointer(); if (info.isNull()) continue;
        var ip = info.add(AI_ICON).readPointer(); if (ip.isNull()) continue;
        var pos = info.add(AI_POS).readU8() !== 0;
        live[ip.toString()] = true; entry(ip, pos, pk);
      }
    });
  }
  // a shown digit's alpha = the fade of the groups above its row; run EVERY frame (character hops fade the row out
  // between 200 ms ticks - the digit lingered a frame or two). Per-row result cached within the same frame.
  var frame = 0, rowFrame = {};
  function applyVis(e) {
    if (!e.group || !alive(e.group)) return;
    var a;
    if (globalThis.__ffecLB) a = 0;
    else {
      if (!e.row) { var r = F.parent(F.tr(e.icon, NULL), NULL); if (!ok(r)) return; e.row = r; e.hRow = hold(r); }
      if (!alive(e.row)) return;
      var k = e.row.toString();
      if (rowFrame[k] !== frame) { rowFrame[k] = frame; visVal[k] = groupsAbove(e.row).reduce(function (x, g) { return x * F.cgAlphaGet(g, NULL); }, 1); }
      a = visVal[k];
    }
    if (Math.abs(a - e.alpha) > 0.01) { F.cgAlpha(e.group, a, NULL); e.alpha = a; }
  }
  function visPass() {
    frame++;
    for (var k in icons) { var e = icons[k]; if (e.text && e.act && e.shown >= 0) try { applyVis(e); } catch (x) {} }
  }
  function tick() {
    if (!ON) {                                             // off: hide what was shown
      Object.keys(icons).forEach(function (k) { var e = icons[k]; if (e.text && e.shown !== -1 && alive(e.text)) { if (e.act !== false) { F.active(F.go(e.text, NULL), 0, NULL); e.act = false; } e.shown = -1; } });
      return;
    }
    readLists();
    Object.keys(icons).forEach(function (k) {
      var e = icons[k];
      try {
        if (!alive(e.icon)) { dropEntry(e); delete icons[k]; return; }
        var listed = !!live[k] && !!F.activeH(F.go(e.icon, NULL), NULL);
        if (!listed && !e.text) return;
        var rest = e.icon.add(REST_OFF).readFloat();
        var digit = (listed && rest > 0 && rest < SHOW_BELOW) ? Math.floor(rest) : -1;
        if (digit >= 0 && (!e.text || !alive(e.text))) {
          if (!alive(source)) return;
          var made = makeText(e.icon);
          drop(e.hText); drop(e.hGroup);
          e.text = made.text; e.group = made.group; e.hText = hold(e.text); e.hGroup = hold(e.group); e.shown = -2; e.alpha = -1; e.colour = null; e.act = true;
          if (logs++ < 3) ilog('timer added to an icon (' + rest.toFixed(1) + ' s left)');
        }
        if (!e.text) return;
        if (digit >= 0 && e.colour !== e.positive) { setColour(e.text, e.positive); e.colour = e.positive; }
        if (digit !== e.shown) {
          if (!alive(e.text)) { drop(e.hText); e.text = null; return; }
          var want = digit >= 0;
          if (want) F.setText(e.text, sstr(String(digit)), NULL);
          if (e.act !== want) { F.active(F.go(e.text, NULL), want ? 1 : 0, NULL); e.act = want; }
          e.shown = digit;
        }
        if (digit >= 0) applyVis(e);
      } catch (err) { if (fails++ < 8) ilog('tick: ' + err); dropEntry(e); delete icons[k]; }
    });
  }
  var pendingRows = {};
  function readPending() {
    var ks = Object.keys(pendingRows); if (!ks.length) return;
    var rows = pendingRows; pendingRows = {};
    ks.forEach(function (k) {
      var r = rows[k];
      try { if (alive(r.o)) { findSource(r.o); if (!pres[k]) { pres[k] = r; return; } } } catch (e) { if (fails++ < 8) ilog('track: ' + e); }
      drop(r.h);
    });
  }
  [0xfb3404, 0xfaefdc].forEach(function (rva) {          // UpdateIconsActive / Setup(ICharacter)
    HOOK.attach(base.add(rva), { onEnter: function (a) { this.p = a[0]; }, onLeave: function () {
      if (!ON) return;
      var k = this.p.toString(); if (!pendingRows[k]) try { pendingRows[k] = { o: this.p, h: hold(this.p) }; } catch (e) { if (fails++ < 8) ilog('mark: ' + e); }
    } });
  });
  var lastTick = 0, offShown = true;
  HOOK.attach(base.add(0x7149f60), { onEnter: function () {      // main-thread pump (CanvasUpdateRegistry.PerformUpdate)
    if (ON) try { visPass(); } catch (e) {}
    var now = Date.now(); if (now - lastTick < TICK_MS) return; lastTick = now;
    var any = false; for (var k in pres) { any = true; break; } if (!any) for (var k2 in pendingRows) { any = true; break; }
    if (!any || (!ON && offShown)) return; offShown = !ON;
    try { readPending(); } catch (e) { if (fails++ < 8) ilog('rows: ' + e); }
    try { tick(); } catch (e) { if (fails++ < 8) ilog('tick: ' + e); }
  } });
  ilog('ready (on=' + ON + ')');
})();
