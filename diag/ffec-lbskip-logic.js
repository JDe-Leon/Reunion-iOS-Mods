/* ffec-lbskip (iOS port of the Android mod, ffec-mods.js ~5171-5560): Limit Break / Enemy Skill skip. Solo fights only
 * (globalThis.ffecRealSolo, from ffec-turbo-logic.js).
 *  - While a limit break or a boss skill plays, the game's own cutscene skip button (CutsceneSkipperPresenter) is shown.
 *  - Tapping it races the animation at FAST x (Time.timeScale) to its end - every frame of the fight's logic still runs,
 *    damage is applied exactly as the game does (these are real-time animations, not movies; the game's own "ignore"
 *    skip never ended one in the Android tests).
 *  - The last burst of damage numbers seen while racing (final hit + running total / each party member a boss hit) is
 *    drawn again at normal speed afterwards - display only (DamageLabelManager.PlayDamageLabel, replayed). A limit
 *    break's numbers are pinned where the game last drew a number on the boss.
 *  - A skipped limit break's sound sources (CriSEAudioSource) are faded out when it ends (CRI runs on its own clock).
 * Switches "lbskip" / "bossskip" (on unless false), live. iOS specifics: everything managed that is kept past a call is
 * held by a GCHandle; delayed work runs on the main thread from the CanvasUpdateRegistry.PerformUpdate pump; Apple arm64
 * packs stack arguments (PlayDamageLabel: chainType @sp+0, isAdditionalFixDamage @sp+4). */
(function lbskip() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(lbskip, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base;
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-lbskip.log';
  var nlog = 0;
  function wlog(s) { if (nlog++ > 300) return; try { send('[lbskip] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }
  function flag(k, d) { try { var j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); return j[k] !== undefined ? j[k] !== false : d; } catch (e) { return d; } }
  var LBON = flag('lbskip', true), BOSSON = flag('bossskip', true);
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) {
    if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {}
    if (k === 'lbskip' && v !== LBON) { LBON = v; wlog('lbskip -> ' + v); }
    if (k === 'bossskip' && v !== BOSSON) { BOSSON = v; wlog('bossskip -> ' + v); }
    if (k === 'speed') { var f = speedOf(v); if (f !== FAST) { FAST = f; wlog('speed -> ' + f + 'x'); } }
  };
  // "speed" (Mods > Battle > Limit break speed, x1.5..x6.0; default 6 = the speed this skip always used)
  function speedOf(v) { v = Number(v); return v >= 1.5 && v <= 6 ? v : 6; }
  var FAST = (function () { try { return speedOf(JSON.parse(File.readAllText(FF).replace(/^\uFEFF/, '')).speed); } catch (e) { return 6; } })(), TOTAL_DY = 90, BURST_MS = 40, REPLAY_DELAY_MS = 300, SND_FADE_S = 0.15;

  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
  var P = 'pointer', V2 = ['float', 'float'], V3 = ['float', 'float', 'float'];
  var F = {
    getTS: nf(0x706cf78, 'float', [P]), setTS: nf(0x706cfac, 'void', ['float', P]),
    skBegin: nf(0xfbb4e8, 'void', [P, P]), skEnd: nf(0xfbb4f8, 'void', [P, P]), skShow: nf(0xfbb86c, 'void', [P, P, P]),
    pdl: nf(0xf52244, 'void', [P, P, P, 'int', P, 'bool', 'int', 'int', 'int', V3, V3, 'bool', P]),
    tracerEnable: nf(0x1830300, 'void', [P, 'bool', P]), sndStop: nf(0x150ca90, 'void', [P, 'float', P]),
    tr: nf(0x7060ad0, P, [P, P]), go: nf(0x7060b10, P, [P, P]), getName: nf(0x70666b4, P, [P, P]), alive: nf(0x70664ec, 'bool', [P, P]),
    getAP: nf(0x706df40, V2, [P, P]), setAP: nf(0x706dfe8, 'void', [P, V2, P]),
    gcAlloc: nf(0x744ff90, P, [P, P]), gcFree: nf(0x745005c, 'void', [P, P])
  };
  function ok(p) { return !!p && !p.isNull(); }
  function alive(o) { return ok(o) && !!F.alive(o, NULL); }
  function hold(o) { return ok(o) ? F.gcAlloc(o, NULL) : null; }
  function drop(h) { if (!h || h.isNull()) return; try { var c = Memory.alloc(8); c.writePointer(h); F.gcFree(c, NULL); } catch (e) {} }
  function rs(p) { try { if (!ok(p)) return ''; var n = p.add(0x10).readS32(); return n > 0 && n < 256 ? p.add(0x14).readUtf16String(n) : ''; } catch (e) { return ''; } }
  function getTS() { return F.getTS(NULL); }
  function setTS(v) { F.setTS(v, NULL); }

  // ---- main-thread work queue (run from the per-frame pump)
  var q = [];
  function later(ms, fn) { q.push({ at: Date.now() + ms, fn: fn }); }
  HOOK.attach(base.add(0x7149f60), { onEnter: function () {
    if (!q.length) return;
    var now = Date.now(), due = q.filter(function (x) { return x.at <= now; }); if (!due.length) return;
    q = q.filter(function (x) { return x.at > now; });
    due.forEach(function (x) { try { x.fn(); } catch (e) { wlog('! later: ' + e); } });
  } });

  function realSolo() { try { return typeof globalThis.ffecRealSolo === 'function' && globalThis.ffecRealSolo(); } catch (e) { return false; } }
  function lbMode() { return realSolo() && LBON ? 'skip' : null; }
  function bossMode() { return realSolo() && BOSSON ? 'skip' : null; }

  // ---- the game's skip button
  var skipper = null, shown = false;
  HOOK.attach(base.add(0xfbb548), { onEnter: function (a) { skipper = a[0]; } });                 // CutsceneSkipperPresenter.Awake
  HOOK.attach(base.add(0xfbb6bc), { onEnter: function (a) { if (skipper && a[0].equals(skipper)) { skipper = null; shown = false; } } });
  function showBtn(on) {
    if (!skipper || shown === on) return;
    try {
      (on ? F.skBegin : F.skEnd)(skipper, NULL); shown = on;
      if (on) { skipper.add(0x30).writeFloat(600); F.skShow(skipper, NULL, NULL); }   // _skipButtonDisplaySec; <Awake>b__14_0(CancellationToken.None)
    } catch (e) { wlog('! skipper ' + (on ? 'Begin' : 'End') + ': ' + e); }
  }

  var live = {}, nLive = 0, boss = {}, nBoss = 0, baseTS = 1, pressed = null;
  function activeMode() { return nLive > 0 ? lbMode() : nBoss > 0 ? bossMode() : null; }
  function apply(why) {
    var want = baseTS;
    if ((nLive > 0 || nBoss > 0) && pressed) want = baseTS * FAST;
    if (Math.abs(getTS() - want) > 0.001) { setTS(want); wlog('speed ' + want + ' (' + why + ')'); }
  }
  function reset() { pressed = null; }
  function idle() { if (nLive === 0 && nBoss === 0) { reset(); showBtn(false); } }
  function startOne(why) {
    clearRecs();
    if (nLive + nBoss === 1) { baseTS = getTS(); if (baseTS > 1.01 && !pressed) baseTS = 1; }
    reset(); apply(why);
  }

  // ---- damage numbers seen while racing -> the last burst drawn again afterwards
  var recs = [], replaying = false, replayGen = 0;
  function clearRecs() { recs.forEach(function (r) { r.h.forEach(drop); }); recs = []; }
  function fr(c, n) { try { var v = c['s' + n]; if (typeof v === 'number') return v; } catch (e) {} try { return new Float32Array(c['q' + n])[0]; } catch (e) {} return 0; }
  var stackLog = 0;
  HOOK.attach(base.add(0xf52244), { onEnter: function (a) {                                         // DamageLabelManager.PlayDamageLabel
    if (replaying || !pressed || (nLive === 0 && nBoss === 0)) return;
    try {
      var c = this.context, sp = c.sp, now = Date.now();
      if (recs.length && now - recs[recs.length - 1].t > BURST_MS) clearRecs();
      var r = { t: now, x: [a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7]], ct: sp.readS32(), j: [fr(c, 0), fr(c, 1), fr(c, 2)], o: [fr(c, 3), fr(c, 4), fr(c, 5)], fx: sp.add(4).readU8() };
      r.h = [hold(a[1]), hold(a[2]), hold(a[4])];                                                         // dst, src, hitChain kept alive for the replay
      recs.push(r);
      if (stackLog++ < 2) wlog('damage number noted: value ' + a[6].toInt32() + ', chainType ' + r.ct + ', fix ' + r.fx + ' (sp+8 byte ' + sp.add(8).readU8() + ')');
    } catch (e) { wlog('! note damage number: ' + e); }
  } });
  // the boss spot: where the game last drew an opponent number in the normal view; replayed numbers pinned there
  var pinY = null, pinned = {}, bossSpot = null, labelKind = {}, spotLogs = 0, pinLogs = 0;
  HOOK.attach(base.add(0xf50b08), {                                                                 // DamageLabel.Play
    onEnter: function (a) {
      this.l = a[0]; this.pin = replaying ? pinY : null; this.spot = !replaying && nLive === 0 && nBoss === 0;
      var k = a[0].toString();
      if (this.pin === null && pinned[k]) { delete pinned[k]; try { var tr0 = a[0].add(0x70).readPointer(); if (ok(tr0)) F.tracerEnable(tr0, 1, NULL); } catch (e) {} }
    },
    onLeave: function () {
      var l = this.l;
      if (this.spot) {
        try {
          var k2 = l.toString(), kind = labelKind[k2];
          if (kind === undefined) kind = labelKind[k2] = /opponent/.test(rs(F.getName(F.go(l, NULL), NULL)));
          if (kind) { var h = hold(l); later(100, function () { try { if (alive(l)) { var ap = F.getAP(F.tr(l, NULL), NULL); if (Math.abs(ap[0]) < 50000 && Math.abs(ap[1]) < 50000 && !(Math.abs(ap[0]) < 1 && Math.abs(ap[1]) < 1)) { bossSpot = ap; if (spotLogs++ < 3) wlog('boss spot (' + ap[0].toFixed(0) + ', ' + ap[1].toFixed(0) + ')'); } } } catch (e) {} drop(h); }); }
        } catch (e) {}
      }
      if (this.pin === null) return;
      try {
        if (!bossSpot) { if (pinLogs++ < 4) wlog('no boss spot seen yet: number left where the game put it'); return; }
        var tr = l.add(0x70).readPointer(); if (ok(tr)) F.tracerEnable(tr, 0, NULL);
        pinned[l.toString()] = 1;
        F.setAP(F.tr(l, NULL), [bossSpot[0], bossSpot[1] + this.pin], NULL);
        if (pinLogs++ < 4) wlog('replayed number pinned on the boss');
      } catch (e) { if (pinLogs++ < 6) wlog('! pin: ' + e); }
    }
  });
  function replay(why) {
    var rr = recs; recs = [];
    if (!rr.length) return;
    var seen = {}, last = [], extra = [];
    for (var i = rr.length - 1; i >= 0; i--) { var k = rr[i].x[1] + '|' + (rr[i].x[5].toInt32() & 1); if (seen[k]) { extra.push(rr[i]); continue; } seen[k] = 1; last.unshift(rr[i]); }
    extra.forEach(function (r) { r.h.forEach(drop); });
    var gen = replayGen;
    later(REPLAY_DELAY_MS, function () {
      if (gen !== replayGen) { last.forEach(function (r) { r.h.forEach(drop); }); return; }
      replaying = true;
      try {
        var multi = last.length > 1 && why === 'limit break';
        last.forEach(function (r) {
          pinY = why !== 'limit break' ? null : (!multi ? 0 : ((r.x[5].toInt32() & 1) ? 0 : TOTAL_DY));
          try { if (alive(r.x[1])) F.pdl(r.x[0], r.x[1], r.x[2], r.x[3].toInt32(), r.x[4], r.x[5].toInt32() & 1, r.x[6].toInt32(), r.x[7].toInt32(), r.ct, r.j, r.o, r.fx & 1, NULL); }
          finally { pinY = null; }
        });
        wlog('showed the ' + why + "'s last " + last.length + ' damage number(s) again (' + last.map(function (r) { return r.x[6].toInt32(); }).join(', ') + ')');
      } catch (e) { wlog('! replay: ' + e); }
      replaying = false;
      last.forEach(function (r) { r.h.forEach(drop); });
    });
  }

  // ---- a skipped limit break's sounds
  var lbSnd = {}, lbAt = {}, lbSkipped = {}, curLB = null, sndLogs = 0;
  [0x1510440, 0x1510750].forEach(function (rva) {                                                          // CriSEAudioSource.PlayInternal x2
    HOOK.attach(base.add(rva), { onEnter: function (a) {
      if (!curLB || !live[curLB]) return;
      var k = a[0].toString(), bag = lbSnd[curLB] || (lbSnd[curLB] = {});
      if (!bag[k]) bag[k] = { o: a[0], h: hold(a[0]), t: Date.now() }; else bag[k].t = Date.now();
    } });
  });
  function hush(s) {
    var bag = lbSnd[s]; delete lbSnd[s];
    var was = lbSkipped[s]; delete lbSkipped[s];
    var started = lbAt[s]; delete lbAt[s];
    if (!bag) return;
    var laterLB = Infinity; for (var o2 in lbAt) if (lbAt[o2] > started) laterLB = Math.min(laterLB, lbAt[o2]);
    var n = 0, kept = 0;
    Object.keys(bag).forEach(function (k) {
      var b = bag[k];
      if (was && b.t < laterLB) { try { if (alive(b.o)) { F.sndStop(b.o, SND_FADE_S, NULL); n++; } } catch (e) { if (sndLogs++ < 6) wlog('! stop sound: ' + e); } }
      else if (was) kept++;
      drop(b.h);
    });
    if (was && sndLogs++ < 12) wlog("skipped limit break's sounds faded out (" + n + ' source(s)' + (kept ? ', ' + kept + ' left to the next limit break' : '') + ')');
  }

  // ---- limit breaks (SpecialSkillCommandEntity) and boss skills (BossSkillCommandEntity)
  HOOK.attach(base.add(0xd65318), { onEnter: function (a) {                                         // OnStartForLimitBreak
    try {
      var s = a[0].toString();
      if (!live[s]) { live[s] = 1; nLive++; }
      curLB = s; lbAt[s] = Date.now();
      globalThis.__ffecLB = true;
      try { if (globalThis.__ffecTimersHide) globalThis.__ffecTimersHide(); } catch (e) {}
      startOne('LB start');
      if (!lbMode()) return;
      if (shown) showBtn(false);
      showBtn(true);
    } catch (e) { wlog('! LB start: ' + e); }
  } });
  function lbDone(s) {
    if (!live[s]) return;
    try { hush(s); } catch (e) { wlog('! hush: ' + e); }
    if (curLB === s) curLB = null;
    delete live[s]; nLive--;
    if (nLive === 0) { globalThis.__ffecLB = false; replay('limit break'); }
    idle(); apply('LB end');
  }
  [0xd64eb4, 0xd65e24].forEach(function (rva) { HOOK.attach(base.add(rva), { onEnter: function (a) { try { lbDone(a[0].toString()); } catch (e) { wlog('! LB end: ' + e); } } }); });
  HOOK.attach(base.add(0xd340b0), { onEnter: function (a) {                                         // BossSkillCommandEntity.OnStart
    try {
      var s = a[0].toString();
      if (!boss[s]) { boss[s] = 1; nBoss++; }
      startOne('boss skill start');
      if (!bossMode()) return;
      later(250, function () { if (boss[s] && bossMode()) { if (shown) showBtn(false); showBtn(true); } });
    } catch (e) { wlog('! boss start: ' + e); }
  } });
  function bossDone(s, why) { if (!boss[s]) return; delete boss[s]; nBoss--; if (nBoss === 0) replay('enemy skill'); idle(); apply(why); }
  [[0xd37aac, 'boss skill end'], [0xd37dcc, 'boss skill disposed']].forEach(function (x) { HOOK.attach(base.add(x[0]), { onEnter: function (a) { try { bossDone(a[0].toString(), x[1]); } catch (e) { wlog('! ' + x[1] + ': ' + e); } } }); });
  HOOK.attach(base.add(0xde5c5c), { onEnter: function () {                                          // LimitBreakManager.OnDestroyInternal: the fight is over
    live = {}; nLive = 0; boss = {}; nBoss = 0; reset(); clearRecs(); replayGen++;
    Object.keys(lbSnd).forEach(function (s) { var bag = lbSnd[s]; Object.keys(bag).forEach(function (k) { drop(bag[k].h); }); });
    lbSnd = {}; lbAt = {}; lbSkipped = {}; curLB = null; globalThis.__ffecLB = false; shown = false; baseTS = 1; skipper = null;
    try { if (Math.abs(getTS() - 1) > 0.001) setTS(1); } catch (e) {}
  } });

  // ---- the tap
  function doSkip() {
    var mode = activeMode(); if (!mode || pressed) return false;
    pressed = { mode: 'skip' };
    if (curLB && nLive > 0) lbSkipped[curLB] = true;
    showBtn(false);
    apply('SKIP - racing to the end');
    return true;
  }
  HOOK.attach(base.add(0xfbb9ec), { onEnter: function () { doSkip(); } });
  // 11-26: "Press skip by itself" (ffec-reunionpc-logic skips) calls this directly - its BattleSystem.SkipCutscene call
  // ran from the main-thread pump hook, where the SkipCutscene replacement below does not fire (the original did nothing)
  globalThis.ffecLbSkip = function () { return activeMode() ? doSkip() : false; };                          // CutsceneSkipperPresenter.<Awake>b__14_1 (button tap)
  var scAddr = base.add(0xf137c8), scOrig = new NativeFunction(scAddr, 'void', [P, P]);                    // BattleSystem.SkipCutscene
  HOOK.replace(scAddr, new NativeCallback(function (self, mi) {
    if (activeMode()) { doSkip(); return; }
    scOrig(self, mi);
  }, 'void', [P, P]));
  wlog('ready (lbskip ' + LBON + ', bossskip ' + BOSSON + '; skip races at ' + FAST + 'x, last damage numbers shown again)');
})();
