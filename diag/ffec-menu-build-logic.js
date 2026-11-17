/* multi-row mod menu builder — assumes makeIl2 + __MAP above.
 * On the repurposed Mods tab page (OptionMainContentTrackAd), clones the toggle row prefab
 * (pfb_out_game_title_label_b: TitleText + Line + pfb_out_game_toggle_switch_button) once per mod,
 * stacks them vertically under Content, relabels each via GetComponent(Type)->TMP.set_text, sets the
 * switch to the flag's current value, and binds taps to the flag (extends the proven SW_TOGGLE hook
 * to a switch->flag map). Turbo = cycle row (x1/x2/x3). Flags persist to ffec-features.json (next launch).
 * STANDALONE live-test harness; folds into ffec-mods-body.js once confirmed. */
(function () {
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME ? HOME + '/Documents/ffec' : '/tmp', LOG = GD + '/ffec-menu.log', FF = GD + '/ffec-features.json';
  try { var mk = new NativeFunction(Module.findGlobalExportByName('mkdir'), 'int', ['pointer', 'int']); mk(Memory.allocUtf8String(HOME + '/Documents'), 0x1ff); mk(Memory.allocUtf8String(GD), 0x1ff); } catch (e) {}
  function log(s) { try { var f = new File(LOG, 'a'); f.write(s + '\n'); f.close(); } catch (e) {} }
  function clog(s) { log(s); try { console.log('[menu]' + s); } catch (e) {} }
  clog('\n=== ffec multi-row menu builder @' + Date.now() + ' ===');
  function ok(p) { return !!p && !p.isNull(); }
  function readJson() { try { return JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); } catch (e) { return {}; } }
  function flagVal(k, d) { var j = readJson(); return j[k] !== undefined ? j[k] : d; }
  function writeFlag(k, v) { try { var j = readJson(); if (j[k] === v) return; j[k] = v; var f = new File(FF, 'w'); f.write(JSON.stringify(j, null, 2)); f.close(); clog('  wrote ' + k + '=' + v + ' (next launch)'); } catch (e) { clog('  flag write err ' + e); } }

  // mod list: key=flag, label=row text, kind: 'toggle'(default) | 'cycle'(turbo). iconrows is the live one.
  var ITEMS = [
    { key: 'iconrows', label: 'Show all buff/debuff icons', group: 'Buff/Debuff Icons' },
    { key: 'bufftimers', label: 'Countdown timers on icons' },
    { key: 'atbeven', label: 'Even ATB segments', group: 'ATB Segments' },
    { key: 'lbskip', label: 'Limit Break skip button', group: 'Animation Skips' },
    { key: 'bossskip', label: 'Enemy Skill skip button' },
    { key: 'turbo', label: 'Battle speed', kind: 'cycle', max: 3, def: 1, group: 'Battle Turbo' },
    { key: 'drawoutfit', label: 'Matching outfit + sword', group: 'Draw Intro Outfit' },
    { key: 'drawoutfitmix', label: 'Mixed outfit' },
    { key: 'drawch_cloud', label: 'Cloud', def: true, group: 'Draw Intro Swordsman' },
    { key: 'drawch_zack', label: 'Zack' },
    { key: 'drawch_ysephiroth', label: 'Young Sephiroth' },
    { key: 'drawch_sephiroth', label: 'Sephiroth' },
    { key: 'drawch_angeal', label: 'Angeal' },
    { key: 'drawch_glenn', label: 'Glenn' },
    { key: 'drawch_matt', label: 'Matt' },
    { key: 'stampsheetskip', label: 'Skip to the final stamp', group: 'Stamp Sheet' },
    { key: 'noticesnew', label: 'Open only for new notices', group: 'Notices' },
    { key: 'fastdl', label: 'Fast downloads', group: 'Downloads' },
    { key: 'maxdamage', label: 'Fight on the phone', group: 'Phone Play' }
  ];
  var ROWH = 56;                 // vertical spacing per row (canvas units)
  var CONTENT_PATH = 'pfb_out_game_option_section_tracking_ad/pfb_out_game_option_parts_section_content/Content';
  var ROW_TPL = 'pfb_out_game_title_label_b';
  var SW_CHILD = 'pfb_out_game_toggle_switch_button';
  var LABEL_CHILD = 'TitleText';
  var HIDE = ['SectionDescription', 'pfb_out_game_main_tint_positive_button'];

  var swMap = {};                // switch-component ptr (hex) -> item
  var cycleSw = {};              // switch ptr (hex) -> {item, tmp}  for cycle rows
  var builtPage = null;

  function go() {
    var m = Process.findModuleByName('UnityFramework'); if (!m) { clog('no UF; retry'); return false; }
    var base = m.base; clog('UF base=' + base);
    var il2; try { il2 = makeIl2(base, __MAP); } catch (e) { clog('makeIl2 err ' + e); return true; }
    try {
      var Comp = il2.cls('UnityEngine.Component'), T = il2.cls('UnityEngine.Transform'),
          Obj = il2.cls('UnityEngine.Object'), R = il2.cls('UnityEngine.RectTransform'),
          TMP = il2.cls('TMPro.TMP_Text'), TMPU = il2.cls('TMPro.TextMeshProUGUI'),
          GO = il2.cls('UnityEngine.GameObject'), Type = il2.cls('System.Type'),
          SW = il2.cls('Command.UI.SwitchButton');
      // GetComponent(string) overload (0x7060d94): matches by type name, no System.Type object needed.
      var GetCompStr = new NativeFunction(base.add(0x7060d94), 'pointer', ['pointer', 'pointer', 'pointer']);
      var GetCompStrGO = new NativeFunction(base.add(0x7062008), 'pointer', ['pointer', 'pointer', 'pointer']);
      var F = {
        getTransform: Comp.method('get_transform'),
        getName: Obj.method('get_name'),
        Find: T.method('Find'),
        Instantiate: Obj.method('Instantiate', 2),
        setText: TMP.method('set_text'),
        SAP: R.method('set_anchoredPosition', 1),
        GAP: R.method('get_anchoredPosition'),
        SSD: R.method('set_sizeDelta', 1),
        GSD: R.method('get_sizeDelta'),
        SetState: SW.method('SetState', 2),
        GCC: T.method('get_childCount'),
        GCH: T.method('GetChild', 1),
        getParent: T.method('get_parent'),
        getGO: Comp.method('get_gameObject')
      };
      // PROVEN FIX: the adapter prepends a 'this' to every call, which is WRONG for static il2cpp methods
      // (String.Concat, Object.Instantiate) — it shifts args by one (il2.str returned only "T"; Instantiate
      // aborted). Build strings + Instantiate with this-less NativeFunctions instead.
      var toStrFn = il2.cls('System.Char').method('ToString', 0).fn();                                   // instance: (charcell, MI)
      var concatN = new NativeFunction(il2.cls('System.String').method('Concat', 2).addr, 'pointer', ['pointer', 'pointer', 'pointer']); // static (a,b,MI)
      function sstr(js) { var out = null; for (var i = 0; i < js.length; i++) { var cell = Memory.alloc(2); cell.writeU16(js.charCodeAt(i)); var one = toStrFn(cell, NULL); out = out ? concatN(out, one, NULL) : one; } return out; }
      var instN = new NativeFunction(F.Instantiate.addr, 'pointer', ['pointer', 'pointer', 'pointer']);   // static Instantiate(Object,Transform,MI)
      function getComp(tfm, typeName) { return GetCompStr(tfm, sstr(typeName), NULL); }
      function nm(t) { try { return il2.readStr(F.getName.call(t)) || '?'; } catch (e) { return '?'; } }
      // subtree walk by name (Transform.Find path-matching proved unreliable here)
      function deepFind(root, name, maxd) {
        if (!ok(root)) return null;
        if (nm(root) === name) return root;
        if (maxd <= 0) return null;
        for (var i = 0, c = F.GCC.call(root); i < c; i++) { var ch = F.GCH.call(root, i); if (!ok(ch)) continue; var r = deepFind(ch, name, maxd - 1); if (r) return r; }
        return null;
      }
      function getTMP(rowT) { var lt = deepFind(rowT, LABEL_CHILD, 4); if (!ok(lt)) return null; return getComp(lt, 'TextMeshProUGUI'); }
      function getSW(rowT) { var st = deepFind(rowT, SW_CHILD, 4); if (!ok(st)) return null; return getComp(st, 'SwitchButton'); }
      function setLabel(rowT, txt) { var c = getTMP(rowT); if (ok(c)) { F.setText.call(c, sstr(txt)); return true; } return false; }

      function build(page) {
        var pt = F.getTransform.call(page); if (!ok(pt)) { clog('no page transform'); return; }
        var tpl = deepFind(pt, ROW_TPL, 8);
        if (!ok(tpl)) { clog('row template "' + ROW_TPL + '" not found in page subtree'); return; }
        var content = F.getParent.call(tpl);
        if (!ok(content)) { clog('template has no parent'); return; }
        clog('found template=' + tpl + ' content=' + content + ' (' + nm(content) + ')');
        // idempotency: skip if we already added rows (childCount grew well past original ~3)
        var cc = F.GCC.call(content);
        if (cc > ITEMS.length) { clog('menu already built (childCount=' + cc + ')'); return; }
        clog('building ' + ITEMS.length + ' rows; Content child0=' + cc);
        // capture the section-title prefab (native X + width), then hide the original header + ad extras
        var hdrTpl = deepFind(pt, 'pfb_out_game_option_parts_section_title', 6);
        var hap = [0, 0], hsd = [0, 40];
        if (ok(hdrTpl)) { try { hap = F.GAP.call(hdrTpl); hsd = F.GSD.call(hdrTpl); } catch (e) {} try { F.SAP.call(hdrTpl, [0, 6000]); } catch (e) {} }
        clog('native hdr ap=[' + Math.round(hap[0]) + ',' + Math.round(hap[1]) + '] sd=[' + Math.round(hsd[0]) + ',' + Math.round(hsd[1]) + ']');
        for (var h = 0; h < HIDE.length; h++) { var x = deepFind(content, HIDE[h], 3); if (ok(x)) { try { F.SAP.call(x, [0, 6000]); } catch (e) {} } }
        function setHdr(hdr, txt) { var c = deepFind(hdr, 'TitleText', 4); if (ok(c)) { var tc = getComp(c, 'TextMeshProUGUI'); if (ok(tc)) { F.setText.call(tc, sstr(txt)); return true; } } return false; }
        swMap = {}; cycleSw = {};
        var y = 0, HH = 54, used = 0;
        for (var i = 0; i < ITEMS.length; i++) {
          var it = ITEMS[i], row;
          if (it.group && ok(hdrTpl)) { var hdr = instN(hdrTpl, content, NULL); if (ok(hdr)) { try { F.SAP.call(hdr, [hap[0], -y]); F.SSD.call(hdr, [hsd[0], hsd[1]]); } catch (e) {} setHdr(hdr, it.group); y += HH; } }
          if (i === 0) { row = tpl; } else { row = instN(tpl, content, NULL); }
          if (!ok(row)) { clog('  [' + i + '] ' + it.key + ' clone FAILED'); continue; }
          try { F.SAP.call(row, [-15, -y]); } catch (e) {} y += ROWH; used++;
          var labeled = setLabel(row, it.label + (it.kind === 'cycle' ? ':  x' + flagVal(it.key, it.def) : ''));
          var sw = getSW(row);
          if (ok(sw)) {
            if (it.kind === 'cycle') { cycleSw[sw.toString()] = { item: it, row: row }; try { F.SetState.call(sw, 0, 1); } catch (e) {} }
            else { var on = flagVal(it.key, it.def === true); swMap[sw.toString()] = { item: it }; try { F.SetState.call(sw, on ? 1 : 0, 1); } catch (e) {} }
          }
          if (!ok(sw) || !labeled) clog('  [' + i + '] ' + it.key + ' labeled=' + labeled + ' sw=' + sw);
        }
        // grow my Content so nothing clips internally
        try { var sd = F.GSD.call(content); F.SSD.call(content, [sd[0], Math.max(sd[1], y + 60)]); } catch (e) {}
        // lift the section_content up to remove the top gap
        try { var a1 = F.getParent.call(content); var a1p = F.GAP.call(a1); clog('section_content ap=[' + Math.round(a1p[0]) + ',' + Math.round(a1p[1]) + '] -> +64 up'); F.SAP.call(a1, [a1p[0], a1p[1] + 64]); } catch (e) {}
        // find the ScrollRect up-chain, grow its REAL m_Content, force vertical scroll on
        try {
          var sr = null, a = content, dp = 0;
          while (ok(a) && dp < 8) { var sc = getComp(a, 'ScrollRect'); if (ok(sc)) { sr = sc; break; } a = F.getParent.call(a); dp++; }
          if (ok(sr)) {
            var mContent = sr.add(24).readPointer(), vert = sr.add(33).readU8(), horiz = sr.add(32).readU8();
            clog('ScrollRect: m_Content=' + mContent + ' (' + (ok(mContent) ? nm(mContent) : '-') + ') vertical=' + vert + ' horizontal=' + horiz);
            var setEn = new NativeFunction(base.add(0x70609d0), 'void', ['pointer', 'bool', 'pointer']);  // Behaviour.set_enabled
            if (ok(mContent)) {
              var csf = getComp(mContent, 'ContentSizeFitter'), vlg = getComp(mContent, 'VerticalLayoutGroup');
              clog(' m_Content CSF=' + (ok(csf) ? 'Y' : '-') + ' VLG=' + (ok(vlg) ? 'Y' : '-'));
              if (ok(csf)) { try { setEn(csf, 0, NULL); clog(' disabled CSF on m_Content'); } catch (e) {} }
              if (ok(vlg)) { try { setEn(vlg, 0, NULL); clog(' disabled VLG on m_Content'); } catch (e) {} }
              var csd = F.GSD.call(mContent); var nh = Math.max(csd[1], y + 180); F.SSD.call(mContent, [csd[0], nh]); clog(' grew m_Content ' + Math.round(csd[1]) + '->' + Math.round(nh));
            }
            try { new NativeFunction(base.add(0x729d71c), 'void', ['pointer', 'bool', 'pointer'])(sr, 1, NULL); clog(' set_vertical(true)'); } catch (e) { clog(' set_vertical err ' + e); }
          } else clog('no ScrollRect up-chain');
        } catch (e) { clog('scroll fix err ' + e); }
        clog('build done: ' + used + ' rows, y=' + y + ', ' + Object.keys(swMap).length + ' toggles, ' + Object.keys(cycleSw).length + ' cycle');
      }

      // page-open hook
      var TA = il2.cls('Command.OutGame.Option.OptionMainContentTrackAd');
      TA.method('SetupInternal').hook({
        onEnter: function (a) {
          try {
            var page = a[0];
            if (builtPage && page.equals(builtPage)) return;
            builtPage = page;
            clog('=== Mods page opened @' + page + ' ===');
            build(page);
          } catch (e) { clog('build err ' + (e && e.stack || e)); }
        }
      });

      // tap hook: SW_TOGGLE lambda  a[0]=SwitchButton, a[1]=bool  (proven path)
      Interceptor.attach(base.add(0x8f63e4), {
        onEnter: function (a) {
          try {
            var k = a[0].toString(), onv = (a[1].toInt32() & 1) === 1;
            if (swMap[k]) { writeFlag(swMap[k].item.key, onv); }
            else if (cycleSw[k]) {
              var c = cycleSw[k], it = c.item;
              var cur = flagVal(it.key, it.def), nx = cur >= it.max ? 1 : cur + 1;
              writeFlag(it.key, nx);
              try { F.setText.call(getTMP(c.row), sstr(it.label + ':  x' + nx)); } catch (e) {}
              try { F.SetState.call(a[0], 0, 1); } catch (e) {}       // bounce knob back to neutral
            }
          } catch (e) { clog('toggle err ' + e); }
        }
      });
      clog('menu builder hooked — open Settings and go to the Mods tab');
    } catch (e) { clog('resolve err ' + (e && e.stack || e)); }
    return true;
  }
  var t = 0; (function poll() { try { if (go()) return; } catch (e) { clog('go threw ' + e); } if (++t < 40) setTimeout(poll, 2000); else clog('gave up'); })();
})();
