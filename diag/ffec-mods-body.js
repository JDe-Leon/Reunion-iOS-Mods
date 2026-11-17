/* panel-aware buff-icon layout (frame-lift iteration) — assumes makeIl2 + __MAP defined above.
 * Classifies each CharacterStatusEffectIconPresenter by its pfb_ui_battle_* panel ancestor, then grids its icons
 * with PER-PANEL-TYPE params (main / friend1 / friend2 / boss / mini) so each can be positioned independently.
 * Keeps the show-all byte patches. Perf-safe (null-checks, count gate). Tune LPT below; I re-drop live. */
(function () {
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME ? HOME + '/Documents/ffec' : '/tmp', LOG = GD + '/ffec-mods.log', FF = GD + '/ffec-features.json';
  try { var mk = new NativeFunction(Module.findGlobalExportByName('mkdir'), 'int', ['pointer', 'int']); mk(Memory.allocUtf8String(HOME + '/Documents'), 0x1ff); mk(Memory.allocUtf8String(GD), 0x1ff); } catch (e) {}
  function log(s) { try { var f = new File(LOG, 'a'); f.write(s + '\n'); f.close(); } catch (e) {} }
  function clog(s) { log(s); try { console.log('[ffec]' + s); } catch (e) {} }
  clog('\n=== ffec iOS mods — Buff/Debuff Icons (Show all icons + rows + frames) @' + Date.now() + ' ===');
  function flag(k, d) { try { var j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); return j[k] !== undefined ? j[k] !== false : d; } catch (e) { return d; } }
  function ok(p) { return !!p && !p.isNull(); }
  function writeFlag(key, val) { try { var j = {}; try { j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); } catch (e) {} if (j[key] === val) return; j[key] = val; var f = new File(FF, 'w'); f.write(JSON.stringify(j, null, 2)); f.close(); log('  menu: wrote ' + key + '=' + val + ' (next launch)'); } catch (e) { log('  menu: flag write err ' + e); } }
  // range-scan guards used ONLY by the cold menu code (not the hot layout path, which uses ok())
  var ranges = null;
  function readable(p) { if (!p || p.isNull()) return false; if (!ranges) { try { ranges = Process.enumerateRanges('r--'); } catch (e) { return false; } } for (var i = 0; i < ranges.length; i++) { var r = ranges[i]; if (p.compare(r.base) >= 0 && p.compare(r.base.add(r.size)) < 0) return true; } return false; }
  function writableAt(p) { try { var wr = Process.enumerateRanges('rw-'); for (var i = 0; i < wr.length; i++) { var r = wr[i]; if (p.compare(r.base) >= 0 && p.compare(r.base.add(r.size)) < 0) return true; } } catch (e) {} return false; }

  // (Modules 1 + 3 — the Privacy-tab relabel and its switch bind — are gone: the real "Mods" tab is ffec-modstab below.)
  // Live switch: the Mods tab's "Show all icons" calls globalThis.ffecOnFlag(key, value) on a flip.
  var ICON_ON = flag('iconrows', true), ICON_BASE = null;
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) {
    if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {}
    if (k !== 'iconrows' || v === ICON_ON) return;
    ICON_ON = v; clog('iconrows -> ' + v + ' (live)');
    if (ICON_BASE) patchIcons(ICON_BASE, v);
  };

  // PER-PANEL-TYPE grid params — dial these; rowdir -1=down/+1=up, on=false hides that type's rows.
  var LPT = {
    // up = lift (canvas units). baseX/baseY = the panel frame's SETTLED anchoredPosition (from the hierarchy probe);
    // we set the frame to the ABSOLUTE target [baseX, baseY+up] — idempotent, ignores slide-in + prior lifts.
    main:    { gridx: 5, gridy: 0, perRow: 7, rowdir: -1, scale: 1, up: 0, compact: true, dx: -11.3, baseCIX: 0, baseCIY: -8, upMain: 3.5, targetDX: -30.5, targetBaseX: 0, targetBaseY: 20, on: true },  // target label LOCKED (left ~60px)
    friend1: { gridx: 0, gridy: 0, perRow: 7, rowdir: -1, scale: 1, up: 65.8, baseX: -14, baseY: 478, on: true },  // top +94px (65.8cu)
    friend2: { gridx: 0, gridy: 0, perRow: 7, rowdir: -1, scale: 1, up: 42, baseX: -14, baseY: 268, on: true },  // middle +60px (42cu)
    boss:    { gridx: 0, gridy: 0, perRow: 7, rowdir: -1, scale: 1, up: 0,   baseX: 0,   baseY: 0,   on: true },
    mini_main: { gridx: 0, gridy: 0, perRow: 7, rowdir: -1, scale: 1, up: 21.8, baseX: -122, baseY: 58,  on: true },  // bottom +45px (0.485 ratio)
    mini2:     { gridx: 0, gridy: 0, perRow: 7, rowdir: -1, scale: 1, up: 46.8, baseX: -122, baseY: 268, on: true },  // middle +95px
    mini1:     { gridx: 0, gridy: 0, perRow: 7, rowdir: -1, scale: 1, up: 72.2, baseX: -122, baseY: 478, on: true },  // top +150px
    mini:    { gridx: 0, gridy: 0, perRow: 7, rowdir: -1, scale: 1, up: 0,   baseX: 0,   baseY: 0,   on: true },
    other:   { gridx: 0, gridy: 0, perRow: 7, rowdir: -1, scale: 1, up: 0,   baseX: 0,   baseY: 0,   on: true }
  };

  // ---- show-all byte patches (iOS 4.x) ----
  var ICON_PATCHES = [
    [0xfb75f0, [0xF4, 0x4F, 0xBE, 0xA9], [0xC0, 0x03, 0x5F, 0xD6]],
    [0xfb34f0, [0x39, 0x79, 0x1F, 0x53], [0xF9, 0x03, 0x1F, 0x2A]],
    [0xfb34f4, [0x3A, 0x17, 0x00, 0x11], [0xFA, 0x7B, 0x00, 0x32]]
  ];
  function bytesEq(b, a) { for (var k = 0; k < a.length; k++) if (b[k] !== a[k]) return false; return true; }
  function patchIcons(base, on) {
    if (on === undefined) on = true;
    var sites = ICON_PATCHES.map(function (p) { return { at: base.add(p[0]), o: p[1], n: p[2], r: p[0] }; });
    for (var i = 0; i < sites.length; i++) { var c = new Uint8Array(sites[i].at.readByteArray(4)); if (!bytesEq(c, sites[i].o) && !bytesEq(c, sites[i].n)) { clog('icons: unexpected bytes @0x' + sites[i].r.toString(16) + ' — not patching'); return; } }
    try { sites.forEach(function (s) { Memory.patchCode(s.at, 4, function (cd) { cd.writeByteArray(on ? s.n : s.o); }); }); clog(on ? 'icons: show-all patched' : 'icons: show-all reverted (game default)'); } catch (e) { clog('icons: patch err ' + e); }
  }

  function go() {
    var m = Process.findModuleByName('UnityFramework'); if (!m) { clog('no UF; retry'); return false; }
    var base = m.base; clog('UF base=' + base);
    ICON_BASE = base;
    if (ICON_ON) patchIcons(base, true); else clog('iconrows off (switch on the Mods tab turns it on)');
    var il2; try { il2 = makeIl2(base, __MAP); } catch (e) { clog('makeIl2 err ' + e); return true; }
    try {
      var P = il2.cls('Command.Battle.CharacterStatusEffectIconPresenter');
      var F = {
        uia: P.method('UpdateIconsActive'),
        getTransform: il2.cls('UnityEngine.Component').method('get_transform'),
        getParent: il2.cls('UnityEngine.Transform').method('get_parent'),
        getName: il2.cls('UnityEngine.Object').method('get_name'),
        GCH: il2.cls('UnityEngine.Transform').method('GetChild', 1),
        GCC: il2.cls('UnityEngine.Transform').method('get_childCount'),
        GAP: il2.cls('UnityEngine.RectTransform').method('get_anchoredPosition'),
        SAP: il2.cls('UnityEngine.RectTransform').method('set_anchoredPosition', 1),
        SCL: il2.cls('UnityEngine.Transform').method('set_localScale', 1),
        SEN: il2.cls('UnityEngine.Behaviour').method('set_enabled', 1),
        SD: il2.cls('UnityEngine.RectTransform').method('get_sizeDelta'),
        SSD: il2.cls('UnityEngine.RectTransform').method('set_sizeDelta', 1),
        PIV: il2.cls('UnityEngine.RectTransform').method('get_pivot'),
        AMIN: il2.cls('UnityEngine.RectTransform').method('get_anchorMin'),
        AMAX: il2.cls('UnityEngine.RectTransform').method('get_anchorMax'),
        GLP: il2.cls('UnityEngine.Transform').method('get_localPosition')
      };
      // compactMain: Android port — shrink CharacterInfoRoot by K and reflow its children (relative, so portable).
      var COMPACT_K = 36, PORTRAIT_DOWN = 12;   // Android defaults; tune per-drop
      var ORIG_H = 136;   // CharacterInfoRoot original height (probe); dev-only idempotency guard (ship loads once)
      function compactMain(ci, s) {
        if (s.compacted) return;
        var sd = F.SD.call(ci), h0 = sd[1], n = F.GCC.call(ci), kids = [];
        if (h0 < ORIG_H - 8) { s.compacted = true; clog('  compactMain: frame already compacted (h=' + Math.round(h0) + '), skip'); return; }
        for (var i = 0; i < n; i++) {
          var c = F.GCH.call(ci, i); if (!ok(c)) continue;
          var amin = F.AMIN.call(c), amax = F.AMAX.call(c);
          if (Math.abs(amin[1] - amax[1]) > 0.001) continue;   // stretched with the frame -> follows by itself
          kids.push({ t: c, name: il2.readStr(F.getName.call(c)) || '', ly0: F.GLP.call(c)[1], h0: F.SD.call(c)[1], py: F.PIV.call(c)[1] });
        }
        F.SSD.call(ci, [sd[0], h0 - COMPACT_K]);
        kids.forEach(function (k) {
          var t = k.t, h = k.h0, want;
          if (k.name.indexOf('CharacterThumbnail') >= 0) { h = Math.max(4, k.h0 - COMPACT_K); want = k.ly0 + (1 - k.py) * k.h0 - (1 - k.py) * h; }   // top stays
          else if (k.name.indexOf('player_name') >= 0) want = k.ly0;                                                                                  // with top
          else if (k.name.indexOf('select_button') >= 0) { h = k.h0 - COMPACT_K; want = k.ly0 + (0.5 - k.py) * k.h0 + COMPACT_K / 2 - (0.5 - k.py) * h; }  // fills frame
          else want = k.ly0 + COMPACT_K;                                                                                                              // with bottom
          if (h !== k.h0) { var s2 = F.SD.call(t); F.SSD.call(t, [s2[0], h]); }
          var ap = F.GAP.call(t); F.SAP.call(t, [ap[0], ap[1] + want - F.GLP.call(t)[1]]);
          if (k.name.indexOf('CharacterThumbnail') >= 0 && PORTRAIT_DOWN) {
            for (var j = 0, nj = F.GCC.call(t); j < nj; j++) { var im = F.GCH.call(t, j); if (!ok(im)) continue; var ia = F.GAP.call(im); F.SAP.call(im, [ia[0], ia[1] - PORTRAIT_DOWN]); }
          }
        });
        s.compacted = true;
        clog('  compactMain: frame h ' + Math.round(h0) + ' -> ' + Math.round(h0 - COMPACT_K) + ', ' + kids.length + ' kids, portraitDown ' + PORTRAIT_DOWN);
      }
      var ACTIVE_OFF = P.fieldOff('_activeIconInfos'), INST_OFF = P.fieldOff('_instantiateTransform'), LG_OFF = P.fieldOff('_horizontalLayoutGroup');
      var st = {}, clsLog = 0;

      function classify(presenter) {
        var t = F.getTransform.call(presenter), charInfo = NULL;
        for (var i = 0; i < 10 && ok(t); i++) {
          var nm = il2.readStr(F.getName.call(t)) || '', type = null;
          if (nm.indexOf('CharacterInfoRoot') >= 0) charInfo = t;   // main's portrait/HP/icons sub-panel (NOT the action bar)
          if (nm.indexOf('boss_status') >= 0) type = 'boss';
          else if (nm.indexOf('player_status_mini') >= 0) type = 'mini_main';
          else if (nm.indexOf('friend_status_mini_1') >= 0) type = 'mini1';
          else if (nm.indexOf('friend_status_mini_2') >= 0) type = 'mini2';
          else if (nm.indexOf('player_status') >= 0) type = 'main';
          else if (nm.indexOf('friend_status_1') >= 0) type = 'friend1';
          else if (nm.indexOf('friend_status_2') >= 0) type = 'friend2';
          if (type) {
            // MAIN: lift CharacterInfoRoot, not the whole player_status frame (which includes the action/ability bar)
            var liftT = (type === 'main' && ok(charInfo)) ? charInfo : t;
            return [type, nm, liftT, t];   // t = the matched panel node (main = player_status; used to find the target label)
          }
          t = F.getParent.call(t);
        }
        return ['other', '?', NULL, NULL];
      }
      function dumpTree(t, depth, pre) {
        if (depth > 3 || !ok(t)) return;
        var nm = il2.readStr(F.getName.call(t)) || '?', ap = '';
        try { var a = F.GAP.call(t); ap = ' [' + Math.round(a[0]) + ',' + Math.round(a[1]) + ']'; } catch (e) {}
        clog(pre + nm + ap);
        if (/[Bb]utton|[Ss]kill|[Cc]ommand/.test(nm)) return;   // don't flood into the action bar
        for (var i = 0, n = F.GCC.call(t); i < n && i < 12; i++) { var c = F.GCH.call(t, i); if (ok(c)) dumpTree(c, depth + 1, pre + ' '); }
      }
      function findDesc(t, name, depth) {
        if (depth > 4 || !ok(t)) return NULL;
        if ((il2.readStr(F.getName.call(t)) || '').indexOf(name) >= 0) return t;
        for (var i = 0, n = F.GCC.call(t); i < n; i++) { var c = F.GCH.call(t, i); if (ok(c)) { var r = findDesc(c, name, depth + 1); if (ok(r)) return r; } }
        return NULL;
      }

      function layout(presenter) {
        var key = presenter.toString(), s = st[key];
        if (!s) { var c = classify(presenter); s = st[key] = { type: c[0], panelT: c[2], psNode: c[3], panelX0: 0, panelY0: null, lastN: -1 }; if (clsLog++ < 10) clog('presenter @' + presenter + ' = ' + c[0] + ' (panel ' + c[1] + ')'); }
        var lp = LPT[s.type] || LPT.other;
        if (false && s.type === 'main' && !s.treeDumped && ok(s.psNode)) { s.treeDumped = true; clog('--- main panel subtree ---'); try { dumpTree(s.psNode, 0, ''); } catch (e) { clog('tree err ' + e); } }
        // compact the main frame (Android compactMain port), once
        if (s.type === 'main' && lp.compact && ok(s.panelT)) { try { compactMain(s.panelT, s); } catch (e) { clog('compact err ' + (e && e.stack || e)); } }
        // main frame position (idempotent absolute: X = baseCIX+dx, Y = baseCIY+upMain) — one set so X and Y don't fight
        if (s.type === 'main' && ok(s.panelT) && (lp.dx || lp.upMain)) { try { F.SAP.call(s.panelT, [(lp.baseCIX || 0) + (lp.dx || 0), (lp.baseCIY || 0) + (lp.upMain || 0)]); } catch (e) {} }
        // target label (pfb_ui_battle_phase_target): move left, no vertical (idempotent absolute)
        if (s.type === 'main' && lp.targetDX && ok(s.psNode)) {
          if (s.targetT === undefined) s.targetT = findDesc(s.psNode, 'pfb_ui_battle_phase_target', 0);
          if (ok(s.targetT)) { try { F.SAP.call(s.targetT, [(lp.targetBaseX || 0) + lp.targetDX, (lp.targetBaseY !== undefined ? lp.targetBaseY : 20)]); } catch (e) {} }
        }
        // panel lift (drift-safe): cache the frame's original anchoredPosition, always set to orig + up
        if (lp.up && ok(s.panelT)) {
          var tx = lp.baseX, ty = lp.baseY + lp.up;   // ABSOLUTE target (no reading -> no compounding / slide-in capture)
          if (s.liftLogs === undefined) s.liftLogs = 0;
          if (s.liftLogs++ < 4) { var pp = F.GAP.call(s.panelT); clog('  lift ' + s.type + ': cur=[' + Math.round(pp[0]) + ',' + Math.round(pp[1]) + '] -> abs [' + tx + ',' + ty + ']'); }
          try { F.SAP.call(s.panelT, [tx, ty]); } catch (e) {}
        }
        var list = presenter.add(ACTIVE_OFF).readPointer(); if (!ok(list)) return;
        var n = list.add(0x18).readS32(); if (n === s.lastN) return; s.lastN = n;
        if (!lp.on) return;
        var parent = presenter.add(INST_OFF).readPointer(); if (!ok(parent)) return;
        var lg = presenter.add(LG_OFF).readPointer(); if (ok(lg)) { try { F.SEN.call(lg, 0); } catch (e) {} }  // disable layout group so our grid holds
        var cnt = F.GCC.call(parent); if (cnt < 1 || cnt > 128) return;
        // FIXED base relative to the icon container's origin — do NOT read a child's (already-moved) position (that drifts).
        var sc = lp.scale || 1, per = lp.perRow || 7, step = (lp.step || 34) * sc;
        if (!s.posLogged) { s.posLogged = true; clog(s.type + ': gridx=' + lp.gridx + ' gridy=' + lp.gridy + ' step=' + Math.round(step) + ' cnt=' + cnt + ' (fixed base)'); }
        for (var i = 0; i < cnt; i++) {
          var ci = F.GCH.call(parent, i); if (!ok(ci)) continue;
          var col = i % per, row = (i / per) | 0;
          try { F.SAP.call(ci, [lp.gridx + col * step, lp.gridy + lp.rowdir * row * step]); } catch (e) {}
          if (sc !== 1) { try { F.SCL.call(ci, [sc, sc, sc]); } catch (e) {} }
        }
      }

      F.uia.hook({ onEnter: function (a) { this.p = a[0]; }, onLeave: function () { if (!ICON_ON) return; try { if (ok(this.p)) layout(this.p); } catch (e) { if (clsLog < 12) { clsLog = 12; clog('layout err ' + (e && e.stack || e)); } } } });
      clog('panel-aware layout hooked — fight; I will log each presenter\'s classified type');
    } catch (e) { clog('resolve err ' + (e && e.stack || e)); }
    return true;
  }
  var t = 0; (function poll() { try { if (go()) return; } catch (e) { clog('go threw ' + e); } if (++t < 40) setTimeout(poll, 2000); else clog('gave up'); })();
})();
