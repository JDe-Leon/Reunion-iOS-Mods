/* ffec-drawoutfit (iOS port of the Android mod, ffec-mods.js ~5611-5905): the draw intro's swordsman.
 *  - Who: Cloud, Zack, young Sephiroth, Sephiroth, Angeal, Glenn or Matt - one of those switched on in the Mods tab,
 *    picked at random per intro (none on: Cloud). They play Cloud's own intro moves.
 *  - Outfit: a random outfit of that character; sword: the outfit's own ("drawoutfit", on unless false) or any of that
 *    character's swords ("drawoutfitmix", off unless true).
 * How (iOS): AssetManager.LoadAssetWithHandleAsync<T> is generic-shared code (0x3191f84); its MethodInfo for
 * CharacterAssetData / WeaponAssetData is HARVESTED from the game's own calls (x4, keyed by the path's folder). At
 * GachaSceneBehaviour.OnBeginLoad the chosen outfit + sword are requested (CancellationToken.None, path, false, true);
 * the returned UniTask<IAssetHandle<T>> (24 bytes, x8) carries the handle at once if cached - otherwise the load runs and
 * the call is repeated at GachaCutsceneMainBase.Setup, by then cached. AssetHandle<T>.Asset @+0x10; *AssetData.prefab
 * @+0x18. In Setup the game's own "wear the costume?" check (blr ; cmp w0,#1 ; b.ne) is forced with the chosen model as
 * _characterWearObject (@0x50); after Setup the sword is put on the model's hand bone (as Cloud's) and Cloud's hidden;
 * for anyone but Cloud the face bones are offset each frame by (own rest - Cloud's rest). Murasame draws are left alone
 * only when Cloud is picked. */
(function drawoutfit() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(drawoutfit, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, il2 = makeIl2(base, __MAP);
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-drawoutfit.log';
  var nlog = 0;
  function wlog(s) { if (nlog++ > (globalThis.FFEC_DRAW_DIAG ? 1500 : 300)) return; try { send('[draw-outfit] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }
  var DATA = {"1":{"pairs":[[1001,1001],[1003,1008],[1004,1020],[1005,1021],[1006,1022],[1007,1025],[1008,1028],[1009,1029],[1010,1031],[1011,1033],[1012,1036],[1013,1038],[1014,1039],[1016,1043],[1017,1007],[1018,1044],[1019,1048],[1020,1049],[1021,1050],[1022,1051],[1023,1055],[1024,1001]],"swords":[1001,1002,1003,1004,1006,1007,1008,1009,1012,1013,1015,1020,1021,1022,1024,1025,1028,1029,1030,1031,1032,1033,1034,1035,1036,1037,1038,1039,1040,1042,1043,1044,1045,1046,1047,1048,1049,1050,1051,1052,1053,1054,1055]},"20":{"pairs":[[20001,20001],[20002,20001],[20004,20009],[20005,20011],[20006,20003],[20007,20012],[20008,20014],[20009,20018],[20010,20019],[20011,20020],[20012,20023],[20013,20031],[20014,20032],[20015,20034],[20016,20038],[20018,20042],[20019,20001]],"swords":[20001,20002,20003,20004,20005,20006,20007,20008,20009,20010,20011,20012,20013,20014,20015,20016,20018,20019,20020,20023,20024,20025,20026,20027,20028,20029,20031,20032,20034,20035,20036,20037,20038,20039,20041,20042]},"49":{"pairs":[[49001,49001],[49002,49002],[49003,49010],[49004,49011],[49005,49005],[49006,49015],[49007,49017],[49008,49016],[49009,49018],[49010,49024],[49011,49028],[49012,49030],[49013,49032],[49014,49033],[49015,49035],[49017,49037],[49018,49039],[49019,49040],[49020,49041],[49021,49043],[49022,49001]],"swords":[49001,49002,49003,49004,49005,49006,49007,49008,49009,49010,49011,49012,49013,49015,49016,49017,49018,49019,49020,49022,49023,49024,49026,49027,49028,49029,49030,49031,49032,49033,49034,49035,49037,49039,49040,49041,49042,49043]},"60":{"pairs":[[60001,60001],[60002,60007],[60003,60005],[60004,60010],[60005,60012],[60007,60014],[60008,60001],[60009,60001],[60010,60001]],"swords":[60001,60002,60003,60004,60005,60006,60007,60008,60009,60010,60012,60014]},"56":{"pairs":[[56001,56001],[56002,56003],[56003,56010],[56004,56013],[56005,56019],[56006,56022],[56008,56026],[56009,56030],[56010,56001],[56012,56001]],"swords":[56001,56002,56003,56004,56005,56006,56007,56008,56009,56010,56011,56012,56013,56014,56015,56016,56017,56019,56020,56021,56022,56023,56025,56026,56027,56028,56029,56030,56032]},"50":{"pairs":[[50001,50001],[50002,50008],[50003,50011],[50004,50012],[50005,50013],[50006,50016],[50007,50020],[50008,50030],[50009,50031],[50010,50032],[50011,50034]],"swords":[50001,50002,50003,50004,50005,50006,50007,50008,50010,50011,50012,50013,50014,50015,50016,50018,50019,50020,50021,50022,50023,50024,50026,50027,50029,50030,50031,50032,50033,50034]},"51":{"pairs":[[51001,51001],[51002,51001],[51003,51009],[51004,51012],[51005,51015],[51006,51023],[51007,51026],[51008,51030],[51009,51032]],"swords":[51001,51002,51003,51004,51005,51006,51007,51008,51009,51010,51012,51013,51015,51016,51017,51018,51020,51021,51022,51023,51024,51025,51026,51027,51029,51030,51031,51032]}};
  var WHO = [['drawch_cloud', 1, 'Cloud', true], ['drawch_zack', 20, 'Zack', false], ['drawch_ysephiroth', 49, 'young Sephiroth', false], ['drawch_sephiroth', 60, 'Sephiroth', false], ['drawch_angeal', 56, 'Angeal', false], ['drawch_glenn', 50, 'Glenn', false], ['drawch_matt', 51, 'Matt', false]];
  function conf() {
    var j = {}; try { j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); } catch (e) {}
    var who = WHO.filter(function (w) { return w[3] ? j[w[0]] !== false : j[w[0]] === true; }).map(function (w) { return w[1]; });
    // 11-26 (owner): "Default" (both off) still swaps in the picked swordsmen, each in their own default outfit + sword;
    // with only Cloud picked that is the game's own intro, left alone
    if (!who.length) who = [1];
    var md = j.drawoutfitmix === true ? 'mix' : j.drawoutfit !== false ? 'pair' : 'base';
    return { mode: md === 'base' && who.length === 1 && who[0] === 1 ? null : md, who: who };
  }
  function nameOfChar(id) { var w = WHO.filter(function (x) { return x[1] === id; })[0]; return w ? w[2] : 'ch' + id; }
  function p3(n) { return ('00' + n).slice(-3); }

  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
  var P = 'pointer', V3 = ['float', 'float', 'float'], Q4 = ['float', 'float', 'float', 'float'];
  var F = {
    toStr: il2.cls('System.Char').method('ToString', 0).fn(),
    concat: new NativeFunction(il2.cls('System.String').method('Concat', 2).addr, P, [P, P, P]),
    load: nf(0x3191f84, [P, P, 'int16'], [P, P, 'bool', 'bool', P]),     // AssetManager.LoadAssetWithHandleAsync<T> (shared)
    charPath: nf(0x6fb01c, P, ['int64', 'int64', P]), weapPath: nf(0x6fbde0, P, ['int64', 'int64', P]),
    inst3: nf(0x7066f10, P, [P, P, 'bool', P]),                          // Object.Instantiate(Object, Transform, bool)
    alive: nf(0x70664ec, 'bool', [P, P]), getName: nf(0x70666b4, P, [P, P]), go: nf(0x7060b10, P, [P, P]), tr: nf(0x7060ad0, P, [P, P]),
    goTr: nf(0x70626d4, P, [P, P]), active: nf(0x7062834, 'void', [P, 'bool', P]), goComp: nf(0x7062008, P, [P, P, P]),
    child: nf(0x7072008, P, [P, 'int', P]), nChild: nf(0x7071900, 'int', [P, P]), parent: nf(0x706f3fc, P, [P, P]),
    getLP: nf(0x706e364, V3, [P, P]), setLP: nf(0x706e460, 'void', [P, V3, P]),
    getLR: nf(0x706fc14, Q4, [P, P]), setLR: nf(0x706fcac, 'void', [P, Q4, P]),
    getLS: nf(0x7070244, V3, [P, P]), setLS: nf(0x70702f4, 'void', [P, V3, P]),
    culling: nf(0x7004024, 'void', [P, 'int', P]), offscreen: nf(0x703ba10, 'void', [P, 'bool', P]),
    gcAlloc: nf(0x744ff90, P, [P, P]), gcFree: nf(0x745005c, 'void', [P, P])
  };
  function ok(p) { return !!p && !p.isNull(); }
  function alive(o) { return ok(o) && !!F.alive(o, NULL); }
  function sstr(j) { var o = null; for (var i = 0; i < j.length; i++) { var c = Memory.alloc(2); c.writeU16(j.charCodeAt(i)); var one = F.toStr(c, NULL); o = o ? F.concat(o, one, NULL) : one; } return o; }
  function rs(p) { try { if (!ok(p)) return ''; var n = p.add(0x10).readS32(); return n > 0 && n < 600 ? p.add(0x14).readUtf16String(n) : ''; } catch (e) { return ''; } }
  function nm(t) { return rs(F.getName(t, NULL)); }
  function kids(t) { var o = [], n = F.nChild(t, NULL); for (var i = 0; i < n; i++) o.push(F.child(t, i, NULL)); return o; }
  function findDeep(t, pred) { var ks = kids(t); for (var i = 0; i < ks.length; i++) { if (pred(nm(ks[i]))) return ks[i]; var d = findDeep(ks[i], pred); if (d) return d; } return null; }
  function findAll(t, pred, out) { kids(t).forEach(function (c) { if (pred(nm(c))) out.push(c); findAll(c, pred, out); }); return out; }
  function eachNode(t, fn) { fn(t); kids(t).forEach(function (c) { eachNode(c, fn); }); }
  function kname(o) { try { return o.readPointer().add(0x10).readPointer().readUtf8String(); } catch (e) { return '?'; } }
  function comp(t, type) { var c = F.goComp(F.go(t, NULL), sstr(type), NULL); return ok(c) ? c : null; }

  // ---- the loader's MethodInfo per asset type. First from the game's metadata-usage slots for this loader (found by a
  // static scan: characters UF+0xBE10D28, weapons UF+0xBE10DD0), accepted only when the slot holds a MethodInfo whose
  // methodPointer is the shared loader; else harvested from the game's own calls (x4, keyed by the path's folder).
  var SHARED = base.add(0x3191f84), MI = { character: null, weapon: null }, SLOT = { character: 0xbe10d28, weapon: 0xbe10dd0 };
  function slotMI(kind) {
    // RANGE-GUARDED (11-15 freeze): an unresolved slot holds an encoded token, not a pointer - reading through it hung
    // the game. Only a pointer-aligned value inside a mapped readable range is followed.
    try { var mi = base.add(SLOT[kind]).readPointer(); if (!ok(mi) || !mi.and(7).isNull()) return false;
      var rg = Process.findRangeByAddress(mi); if (!rg || rg.protection.indexOf('r') < 0) return false;
      var mp = mi.readPointer(); if (!Process.findRangeByAddress(mp)) return false;
      if (mp.equals(SHARED)) { MI[kind] = mi; wlog('loader MethodInfo for ' + kind + ' assets from its slot: ' + mi); return true; } } catch (e) {}
    return false;
  }
  // MI comes ONLY from the game's own loader calls (the SHARED hook below) - no slot reads. The slots are file-backed
  // metadata; reading them is a freeze risk, and the game harvests MI as soon as it loads any character/weapon 3D
  // (party select, a fight). slotMI() is kept but unused.
  function haveMI() { return !!(MI.character && MI.weapon); }
  HOOK.attach(SHARED, { onEnter: function (a) {
    try {
      var p = rs(a[1]), k = p.indexOf('data/character/3d/') === 0 ? 'character' : p.indexOf('data/weapon/3d/') === 0 ? 'weapon' : null;
      if (!k || MI[k]) return;
      MI[k] = a[4]; wlog('loader MethodInfo for ' + k + ' assets from the game\'s own call: ' + a[4] + ' (' + p + ')');
    } catch (e) {}
  } });
  // ---- NEW (ffecR): build the loader MethodInfo for each asset type AT STARTUP, removing the party-menu
  // warm-up. Previously MI came ONLY from the game's own 3D loads (the SHARED hook above) — so a draw before
  // any character/weapon had loaded failed. ffecR.generic inflates LoadAssetWithHandleAsync<T> on demand; we
  // accept the result only when its code pointer IS the shared loader (0x3191f84), so a wrong name/overload
  // can't poison MI. On ANY failure MI stays null and the game-harvest hook above still fills it => original
  // behaviour. Runs on the pump thread (managed calls); retried a few frames in case types resolve late.
  var miBuilt = false, miTries = 0;
  function buildMI() {
    if (miBuilt) return;
    var R = globalThis.ffecR; if (!R) return;
    // LoadAssetWithHandleAsync is STATIC (confirmed: called with self=NULL; StatAll resolves it, InstAll doesn't).
    // Type arg comes from the Il2CppClass* we already have by typeDefIndex (klassOf) -> ffecR.typeFromClass, so no
    // assembly-qualified-name guessing (CharacterAssetData isn't in Assembly-CSharp under that name).
    function one(kind) {
      if (MI[kind]) return;
      var klass = klassOf(kind); if (!klass) return;            // typeDefIndex 9959 char / 10148 weap
      try {
        var ty = R.typeFromClass(klass);
        var g = R.generic('Command.AssetManager', 'LoadAssetWithHandleAsync', [ty], R.BF.StatAll);
        if (ok(g.fp) && g.fp.equals(SHARED)) { MI[kind] = g.mi; wlog('loader MethodInfo for ' + kind + ' BUILT at startup via ffecR (no warm-up): ' + g.mi); }
        else if (ok(g.fp)) wlog('ffecR ' + kind + ' loader fp UF+0x' + g.fp.sub(base).toString(16) + ' != shared 0x3191f84 — keeping harvest');
      } catch (e) { /* leave MI null -> game-harvest fallback */ }
    }
    try { one('character'); one('weapon'); } catch (e) { wlog('! buildMI: ' + e); }
    miBuilt = haveMI();
    if (!miBuilt && miTries === 0) wlog('startup MI build incomplete (' + (MI.character ? 'char ok' : 'no char') + ', ' + (MI.weapon ? 'weap ok' : 'no weap') + ') — game-harvest fallback active');
  }
  function schedMI() {
    if (miBuilt) return;
    if (globalThis.ffecR) globalThis.ffecR.onMain(buildMI);
    if (!miBuilt && miTries++ < 8) setTimeout(schedMI, 1500);   // retry: ffecR/types may not be ready at first
  }

  var reqLogs = 0, syncLogs = 0;
  // kick off the game's own async load for a path; the result is caught at get_asset / the handle ctor (below),
  // never by scanning (scanning the async task froze the game - watchdog finding 2026-11-15). F.load returns a
  // UniTask immediately and does not block.
  // 11-18: the Android way, now that ffecR has delegates - AssetManager.LoadAssetAsync<T>(path, false) (an
  // IObservable<T>) subscribed with an Action<T> (UniRx ObservableExtensions.Subscribe<T>(source, onNext)). The game
  // calls back with the asset whether it was loaded now or was already loaded (the cached case the hooks below
  // can't see). Built once per kind; the hooks stay as the fallback.
  var SUB = { tried: false, load: {}, sub: {}, act: {} }, subLogs = 0, retryN = {};
  function subFor(kind) {
    if (SUB.load[kind]) return true;
    var R = globalThis.ffecR; if (!R || !R.delegate) return false;
    try {
      var ty = R.typeFromClass(klassOf(kind));
      var ld = R.methods('Command.AssetManager', 'LoadAssetAsync', R.BF.StatAll, 2)[0];
      var sb = R.methods('UniRx.ObservableExtensions, UniRx', 'Subscribe', R.BF.StatAll, 2)[0];
      if (!ld || !sb) { if (subLogs++ < 4) wlog('Subscribe way: ' + (ld ? '' : 'no LoadAssetAsync(path, bool) ') + (sb ? '' : 'no Subscribe(source, onNext)')); return false; }
      // both STATIC: ffecR's call(self, ...) puts "self" first, so the first parameter goes there and sig lists the rest
      SUB.load[kind] = R.inflate(ld, [ty], { ret: P, args: ['bool'] });
      SUB.sub[kind] = R.inflate(sb, [ty], { ret: P, args: [P] });
      SUB.act[kind] = R.genericType('System.Action`1, mscorlib', [ty]);
      if (subLogs++ < 4) wlog('Subscribe way built for ' + kind + ' (LoadAssetAsync UF+0x' + SUB.load[kind].rva().toString(16) + ', Subscribe UF+0x' + SUB.sub[kind].rva().toString(16) + ')');
      return true;
    } catch (e) { SUB.load[kind] = null; if (subLogs++ < 4) wlog('! Subscribe way for ' + kind + ': ' + e); return false; }
  }
  function requestSub(path, kind) {
    if (!subFor(kind)) return false;
    var R = globalThis.ffecR, my = gen, t0 = Date.now(), retries = retryN[my] || (retryN = {}, retryN[my] = {});
    var cb = R.delegate(SUB.act[kind], function (asset) {
      if (my !== gen || !ok(asset)) return;
      var pf = prefabOf(asset); if (!pf) { wlog(kind + ' delivered without a prefab'); return; }
      keep.push(F.gcAlloc(pf, NULL));
      if (kind === 'character') prefab = pf; else wprefab = pf;
      if (caughtLogs++ < 8) wlog((kind === 'character' ? 'outfit ' + outfit : 'sword ' + weapon) + ' delivered by Subscribe (' + rs(F.getName(asset, NULL)) + ') ' + (Date.now() - t0) + ' ms, alive ' + alive(pf));
      // 11-18 (tester: forced Zack 20016, every draw after the first was Cloud): asked again for the outfit the last
      // draw used, the game hands back the copy it still holds - and ~300 ms later, switching into the draw scene, it
      // clears the last draw's assets and that copy is destroyed. So it's watched (every 250 ms, on the main thread,
      // until the intro); if it goes, it's asked for again - now a fresh load (~0.5 s), in time for the intro (~2 s).
      (function watch(n) { setTimeout(function () {
        if (my !== gen || !globalThis.ffecR) return;
        globalThis.ffecR.onMain(function () {
          if (my !== gen || (kind === 'character' ? prefab : wprefab) !== pf) return;
          if (alive(pf)) { if (n < 40) watch(n + 1); return; }
          if (kind === 'character') prefab = null; else wprefab = null;
          if ((retries[kind] = (retries[kind] || 0) + 1) > 2) { wlog(kind + ' destroyed again - giving up this intro'); return; }
          wlog(kind + ' copy destroyed at ' + (Date.now() - t0) + ' ms (the last draw\'s assets cleared) - asking again');
          request(path, kind);
        });
      }, 250); })(1);
    });
    var obs = SUB.load[kind].call(sstr(path), 0);
    if (!ok(obs)) { wlog('LoadAssetAsync gave nothing for ' + path.split('/').pop()); return false; }
    var d = SUB.sub[kind].call(obs, cb);
    if (ok(d)) keep.push(F.gcAlloc(d, NULL));
    if (reqLogs++ < 8) wlog('requested ' + path.split('/').pop() + ' (Subscribe)');
    return true;
  }
  function request(path, kind) {
    try { if (requestSub(path, kind)) return; } catch (e) { wlog('! Subscribe way: ' + (e.stack || e) + ' - falling back'); }
    try {
      var r = F.load(NULL, sstr(path), 0, 1, MI[kind]);
      if (reqLogs++ < 8) wlog('requested ' + path.split('/').pop() + ' -> source ' + r[0] + ', result ' + r[1]);
      // cached asset (fallback path only; the Subscribe way above is used when ffecR is up): the load finishes inside
      // this call (r0 null, r1 = an AssetHandle<T>). An earlier swap from it white-screened the intro (11-18, Zack
      // 20006): the cached copy is destroyed ~390 ms later in the scene switch, so the swap below checks it's alive.
      // 11-18 retry (tester: forced Zack 20016 every draw; every draw after the first was Cloud): the asset is taken from
      // the handle only through consider() - the class pointer, the costume id in its name and a live prefab are all
      // checked - and the handle itself is pinned so the game can't let the asset go before the swap.
      if (r[0].isNull() && ok(r[1])) {
        var had = kind === 'character' ? prefab : wprefab, inner = null;
        // boxed AssetBundleAssetProvider.AssetHandle<T> (dump.cs): +0x10 the AssetBundleOperator, +0x18 the Asset
        try { inner = r[1].add(0x18).readPointer(); } catch (e) {}
        if (ok(inner)) { try { consider(inner); } catch (e) {} }
        var got = kind === 'character' ? prefab : wprefab;
        if (got && got !== had) {
          keep.push(F.gcAlloc(r[1], NULL));
          var info = '';
          if (syncLogs++ < 12) wlog('  cached ' + kind + ': caught through its handle' + info);
        }
        else if (syncLogs++ < 6) wlog('  cached ' + kind + ': result is a ' + kname(r[1]) + ', inner ' + (ok(inner) ? kname(inner) : 'null') + ' - not caught');
      }
    } catch (e) { wlog('! request ' + kind + ': ' + e); }
  }
  function prefabOf(asset) { var b = asset.add(0x18).readPointer(); return alive(b) ? F.go(b, NULL) : null; }   // *AssetData.prefab @+0x18

  // the loaded CharacterAssetData / WeaponAssetData, caught where the GAME delivers it (naturally sequenced on its own
  // thread): AssetBundleRequest.get_asset 0x70129fc and AssetHandle<T>..ctor 0x556711c (shared). Identified by CLASS
  // POINTER (one read of a freshly-returned managed object - no scan, no metadata deref) and the costume id in its name.
  var KL = { character: null, weapon: null };
  function klassOf(kind) {
    if (KL[kind]) return KL[kind];
    try { var k = base.add(0xc2924e8).readPointer().add((kind === 'character' ? 9959 : 10148) * 8).readPointer(); if (ok(k)) KL[kind] = k; } catch (e) {}
    return KL[kind];
  }
  function idOf(path) { var m = /(?:character_|we)(\d{5,6})/.exec(path); return m ? m[1] : null; }   // 020015 / 020034
  var caughtLogs = 0;
  function consider(asset) {
    if (!mode || (prefab && wprefab) || !ok(asset)) return;
    var kc = klassOf('character'), kw = klassOf('weapon'); if (!kc || !kw) return;
    var kp; try { kp = asset.readPointer(); } catch (e) { return; }
    var kind = kp.equals(kc) ? 'character' : kp.equals(kw) ? 'weapon' : null; if (!kind) return;
    if (kind === 'character' && prefab) return;
    if (kind === 'weapon' && wprefab) return;
    var nm2; try { nm2 = rs(F.getName(asset, NULL)); } catch (e) { return; }
    var want = kind === 'character' ? idOf(cpath) : idOf(wpath); if (!want || nm2.indexOf(want) < 0) return;
    var pf = prefabOf(asset); if (!pf) return;
    if (kind === 'character') { prefab = pf; keep.push(F.gcAlloc(pf, NULL)); if (caughtLogs++ < 8) wlog('outfit ' + outfit + ' caught (' + nm2 + ') ' + (Date.now() - reqAt) + ' ms'); }
    else { wprefab = pf; keep.push(F.gcAlloc(pf, NULL)); if (caughtLogs++ < 8) wlog('sword ' + weapon + ' caught (' + nm2 + ') ' + (Date.now() - reqAt) + ' ms'); }
  }
  HOOK.attach(base.add(0x70120f0), { onLeave: function (r) { try { consider(r); } catch (e) {} } });   // AssetBundle.LoadAsset -> the *AssetData (PROVEN delivery point)
  HOOK.attach(base.add(0x7012200), { onLeave: function (r) { try { consider(r); } catch (e) {} } });   // AssetBundle.LoadAsset_Internal (same, belt + braces)
  HOOK.attach(base.add(0x70129fc), { onLeave: function (r) { try { consider(r); } catch (e) {} } });   // AssetBundleRequest.get_asset (async path, if used)

  // ---- the plan: pick the next intro's swordsman / outfit / sword and kick off their loads. Called at a draw start
  // (OnBeginLoad) and pre-emptively after each intro (Setup.onLeave), so the next draw's models are already loading.
  // Nothing here runs per frame.
  var gen = 0, who = 1, outfit = 0, weapon = 0, mode = null, cpath = '', wpath = '', prefab = null, wprefab = null, keep = [];
  var planKey = '', reqAt = 0;
  function weaponPathFor(ch, wid) {
    var tag = 'we' + p3(ch) + p3(wid % 1000);
    var a = rs(F.weapPath(ch, wid, NULL)); if (a.indexOf(tag) >= 0) return a;
    var b = rs(F.weapPath(ch, wid % 1000, NULL)); if (b.indexOf(tag) >= 0) return b;
    wlog('no path with ' + tag + ' (got ' + a + ' / ' + b + ')'); return '';
  }
  function confKey(c) { return c.mode + '|' + c.who.join(','); }
  function plan(why) {
    var c = conf(); mode = c.mode; planKey = confKey(c); prefab = null; wprefab = null; cpath = ''; wpath = '';
    if (!mode) return;
    if (!haveMI()) { wlog('plan (' + why + '): loader not known yet (characters ' + !!MI.character + ', weapons ' + !!MI.weapon + ') - this intro left as is'); return; }
    who = c.who[Math.floor(Math.random() * c.who.length)];
    var d = DATA[who], pr = mode === 'base' ? d.pairs[0] : d.pairs[Math.floor(Math.random() * d.pairs.length)];
    if (mode === 'base' && who === 1) { wlog('next intro (' + why + '): Cloud in his default outfit - the game\'s own'); mode = null; return; }
    outfit = pr[0]; weapon = mode === 'mix' ? d.swords[Math.floor(Math.random() * d.swords.length)] : pr[1];
    // test builds only: globalThis.FFEC_DRAW_FORCE = { who, outfit, weapon } pins one outfit + sword (set by a test drop)
    var fo = globalThis.FFEC_DRAW_FORCE; if (fo && DATA[fo.who]) { who = fo.who; outfit = fo.outfit; weapon = fo.weapon; }
    cpath = rs(F.charPath(who, outfit, NULL)); wpath = weaponPathFor(who, weapon);
    reqAt = Date.now();
    wlog('next intro (' + why + '): ' + nameOfChar(who) + ' outfit ' + outfit + ', sword ' + weapon);
    request(cpath, 'character'); if (wpath) request(wpath, 'weapon');
  }
  HOOK.attach(base.add(0x2d5744), { onEnter: function () {                                         // GachaSceneBehaviour.OnBeginLoad
    gen++; globalThis.__ffecDrawActive = true;
    try { freeKeep(); } catch (e) {}                                                              // release the previous draw's pins (we re-load fresh below)
    try {
      var c = conf();
      if (!c.mode) { mode = null; return; }
      plan('draw start');                                                                        // ALWAYS load a fresh prefab this draw (never reuse a freed one)
    } catch (e) { wlog('! begin: ' + (e.stack || e)); }
  } });

  // ---- the "wear the costume?" check in Setup: blr ; cmp w0,#1 ; b.ne (first one)
  var SETUP = base.add(0x265e64), chk = null;
  try {
    for (var a = SETUP, prev = null, i = 0; i < 400 && !chk; i++) {
      var ins = Instruction.parse(a);
      if (prev && prev.mnemonic === 'blr' && ins.mnemonic === 'cmp' && /^w0, #1$/.test(ins.opStr) && Instruction.parse(ins.next).mnemonic === 'b.ne') chk = a;
      if (ins.mnemonic === 'ret') break;
      prev = ins; a = ins.next;
    }
  } catch (e) { wlog('! scan: ' + e); }
  if (!chk) { wlog('NOT installed: costume check not found in Setup'); return; }
  wlog('costume check at Setup+0x' + chk.sub(SETUP).toString(16));
  var pend = null;
  HOOK.attach(chk, function () {
    var p = pend; pend = null; if (!p) return;
    if (mode === 'base' && who === 1) return;                                                      // Default + Cloud picked: the game's own
    var murasame = (this.context.x0.toInt32() & 0xff) === 1;
    if (murasame && who === 1) { wlog('Murasame draw - Cloud picked, left alone'); return; }
    if (murasame) wlog('Murasame draw - ' + nameOfChar(who) + ' in place of it');
    if (!alive(prefab) || !alive(wprefab)) { wlog((alive(prefab) ? 'sword' : alive(wprefab) ? 'outfit' : 'outfit and sword') + ' gone before the swap - this intro left as is'); return; }
    try { p.me.add(0x50).writePointer(prefab); this.context.x0 = ptr(1); p.go = true; } catch (e) { wlog('! swap: ' + e); }
  });

  // ---- face bones (anyone but Cloud): the intro's animation is Cloud's; each frame a bone the animation moved gets
  // (its own rest - Cloud's rest) added
  var eyes = [], eyeGen = -1, FACEFIX = true;    // re-enabled; scoped to the current draw's scene (eyeGen===gen) + per-bone alive() guard
  function setupEyes(model, origT) {
    if (!FACEFIX) return;
    eyes = []; eyeGen = gen;
    var head = findDeep(model, function (n) { return /^(c_)?head$/i.test(n) || /^head/i.test(n) || /_head$/i.test(n); });
    if (!head) { wlog('face fix: no head bone'); return; }
    // whole body, not just the face (11-18, Android-tested): Cloud's animation puts Cloud's POSITIONS on every bone it
    // drives - legs, feet, toes, spine, arms, hands - so Zack's longer bare feet were squashed ("shoes too small")
    var cmap = {}; eachNode(origT, function (t) { var n = nm(t); if (!cmap[n]) cmap[n] = t; });   // Cloud's bones by name, one pass
    findAll(model, function (n) { return !/^phy_|\(Clone\)|^pfb_/i.test(n); }, []).forEach(function (b) {
      var bn = nm(b), cb = cmap[bn]; if (!cb) return;
      var own = F.getLP(b, NULL), cl = F.getLP(cb, NULL), d = [own[0] - cl[0], own[1] - cl[1], own[2] - cl[2]];
      if (Math.abs(d[0]) + Math.abs(d[1]) + Math.abs(d[2]) < 1e-6) return;
      eyes.push({ t: b, d: d, own: own, last: null });
    });
    wlog('position fix: ' + eyes.length + ' bones differ from Cloud\'s');
  }
  // test builds only (globalThis.FFEC_DRAW_DIAG): the swapped model's leg / foot bones against Cloud's rig. The intro
  // animation is Cloud's: a bone Cloud's rig lacks is never animated; a bone with a different rest pose is posed as Cloud's.
  function boneDiag(model, origT) {
    var LEG = /foot|toe|leg|knee|ankle|heel|thigh|calf|shin|hip|pelvis/i, f3 = function (v) { return v.map(function (x) { return x.toFixed(3); }).join(','); };
    var bones = findAll(model, function (n) { return !/\(Clone\)$|^pfb_|^mesh|^mdl_/i.test(n); }, []), missing = [], legs = [];
    bones.forEach(function (b) {
      var bn = nm(b), cb = findDeep(origT, function (n) { return n === bn; });
      if (!cb) { missing.push(bn); return; }
      if (!LEG.test(bn)) return;
      var op = F.getLP(b, NULL), cp = F.getLP(cb, NULL), orr = F.getLR(b, NULL), cr = F.getLR(cb, NULL), os = F.getLS(b, NULL), cs = F.getLS(cb, NULL);
      var dp = Math.abs(op[0] - cp[0]) + Math.abs(op[1] - cp[1]) + Math.abs(op[2] - cp[2]);
      var dr = Math.abs(orr[0] - cr[0]) + Math.abs(orr[1] - cr[1]) + Math.abs(orr[2] - cr[2]) + Math.abs(orr[3] - cr[3]);
      var ds = Math.abs(os[0] - cs[0]) + Math.abs(os[1] - cs[1]) + Math.abs(os[2] - cs[2]);
      legs.push(bn + (dp + dr + ds < 1e-4 ? ' same' : ' pos ' + f3(op) + ' vs ' + f3(cp) + ' rot ' + f3(orr) + ' vs ' + f3(cr) + (ds > 1e-4 ? ' scale ' + f3(os) + ' vs ' + f3(cs) : '')));
    });
    wlog('bone check ' + nameOfChar(who) + ' ' + outfit + ': ' + bones.length + ' bones, ' + missing.length + ' not in Cloud\'s rig');
    for (var i = 0; i < missing.length; i += 12) wlog('  not in Cloud\'s rig: ' + missing.slice(i, i + 12).join(', '));
    legs.forEach(function (l) { wlog('  leg ' + l); });
  }
  // ---- leg bones (anyone but Cloud): Cloud's animation writes Cloud's absolute local rotations, which drops the other
  // rig's own rest tilt. 11-18, Zack "Tropical Beach" (bare feet): rest foot rotation ~12 deg vs Cloud's identity, toe
  // and thigh differ too -> twisted foot, curled toes. Each frame a leg bone the animation rotated gets
  // q_anim * (inverse(Cloud's rest) * own rest): at Cloud's rest pose the bone sits at its own rest pose.
  var legs = [], LEGFIX = false,   // tried 11-18, did not fix the feet (positions did, above): off
      LEGB = /^(left|right)_(upleg|leg|foot|toe)$/;
  function qmul(a, b) { return [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
                                a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]]; }
  function qinv(a) { return [-a[0], -a[1], -a[2], a[3]]; }
  function qdiff(a, b) { return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) + Math.abs(a[3] - b[3]); }
  function setupLegs(model, origT) {
    legs = []; eyeGen = gen;
    if (!LEGFIX) return;
    findAll(model, function (n) { return LEGB.test(n); }, []).forEach(function (b) {
      var bn = nm(b), cb = findDeep(origT, function (n) { return n === bn; }); if (!cb) return;
      var own = F.getLR(b, NULL), cl = F.getLR(cb, NULL), fix = qmul(qinv(cl), own);
      if (qdiff(fix, [0, 0, 0, 1]) < 1e-4) return;
      legs.push({ t: b, fix: fix, last: null });
    });
    wlog('leg fix: ' + legs.length + ' leg bones rest differently from Cloud\'s');
  }
  HOOK.attach(base.add(0x7149f60), { onEnter: function () {                                         // leg-rotation fix (our own tracked bones)
    if (!legs.length) return;
    if (eyeGen !== gen) { legs = []; return; }
    try {
      for (var i = 0; i < legs.length; i++) {
        var L = legs[i]; if (!alive(L.t)) { legs = []; return; }
        var c = F.getLR(L.t, NULL);
        if (L.last && qdiff(c, L.last) < 1e-7) continue;          // not animated since our last write
        var n = qmul(c, L.fix); F.setLR(L.t, n, NULL); L.last = n;
      }
    } catch (err) { legs = []; wlog('! leg fix: ' + err); }
  } });
  HOOK.attach(base.add(0x7149f60), { onEnter: function () {                                         // face-bone fix only (reads/writes our own tracked bones)
    if (!eyes.length) return;
    if (eyeGen !== gen) { eyes = []; return; }
    try {
      for (var i = 0; i < eyes.length; i++) {
        var e = eyes[i]; if (!alive(e.t)) { eyes = []; return; }
        var c = F.getLP(e.t, NULL), ref = e.last || e.own;
        if (Math.abs(c[0] - ref[0]) + Math.abs(c[1] - ref[1]) + Math.abs(c[2] - ref[2]) < 1e-7) continue;
        var n = [c[0] + e.d[0], c[1] + e.d[1], c[2] + e.d[2]]; F.setLP(e.t, n, NULL); e.last = n;
      }
    } catch (err) { eyes = []; wlog('! face fix: ' + err); }
  } });

  // ---- hair springs (anyone but Cloud), 11-18 (tester: Zack 20016 "Festive Jacket", bangs swept to the side; PC log:
  // bangs 140 deg off their rest, the same every frame): each SpringBone.Spring keeps the rotation its bone had when it
  // started (_defaultLocalRotation @0x68, dump.cs) as the rest it springs back to; in the intro it can start after
  // Cloud's animation has put Cloud's angles on the bones of his names. The outfit's own hair rotations are read at
  // setup and put back as the springs' rest each frame they differ. Same as PC 2.2 / Android.
  var hairR = [], hairRFrames = 0, hairRFixed = [], hairRLogs = 0;
  function qAngH(x, y) { var d = x[0] * y[0] + x[1] * y[1] + x[2] * y[2] + x[3] * y[3]; return 2 * Math.acos(Math.min(1, Math.abs(d))); }
  // 11-19 (tester log, PC 2.2, Zack 20016: "phy_hair01_01 142 deg (no Spring), phy_hair01_02 127 deg (no Spring)"): the
  // bang roots are plain bones - Cloud's animation sets them to Cloud's bang angle every frame. Hair bones without a
  // Spring that share a name with Cloud's are held at the outfit's own rest: right before the springs run
  // (SpringManager.ManualUpdate 0x1e03d4, dump.cs; LateUpdate 0x1e069c is an 8-byte stub - mov w1,#1 ; b ManualUpdate -
  // too short to hook) and again before drawing. Same as PC 2.3 / Android.
  var hairH = [], hairHMax = 0, holdHooked = false;
  function holdH() {
    for (var i = 0; i < hairH.length; i++) {
      var h = hairH[i]; if (!alive(h.t)) { hairH = []; return; }
      var ang = qAngH(F.getLR(h.t, NULL), h.rest);
      if (ang < 0.5 * Math.PI / 180) continue;
      if (ang > hairHMax) hairHMax = ang;
      F.setLR(h.t, h.rest, NULL);
    }
  }
  function setupHairRest(model, origT) {
    hairR = []; hairRFrames = 0; hairRFixed = []; hairH = []; hairHMax = 0; eyeGen = gen;
    var cn = {}; eachNode(origT, function (t) { cn[nm(t)] = 1; });
    findAll(model, function (n) { return /^phy_hair/i.test(n); }, []).forEach(function (t) {
      var c = comp(t, 'Spring'), bn = nm(t);
      if (c && kname(c) === 'Spring') hairR.push({ c: c, p: c.add(0x68), rest: F.getLR(t, NULL), nm: bn });
      else if (cn[bn]) hairH.push({ t: t, rest: F.getLR(t, NULL), nm: bn });
    });
    if (hairH.length && !holdHooked) {
      holdHooked = true;
      HOOK.attach(base.add(0x1e03d4), { onEnter: function () { if (hairH.length && eyeGen === gen) try { holdH(); } catch (e) { hairH = []; } } });   // SpringManager.ManualUpdate
    }
    if (hairRLogs++ < 8) wlog('hair rest fix: ' + hairR.length + ' hair springs; ' + hairH.length + ' hair bone(s) without a Spring held at the outfit\'s own rest' + (hairH.length ? ' (' + hairH.map(function (h) { return h.nm; }).slice(0, 10).join(', ') + ')' : ''));
  }
  HOOK.attach(base.add(0x7149f60), { onEnter: function () {                                         // hair-spring rest fix (our own tracked springs)
    if (!hairR.length && !hairH.length) return;
    if (eyeGen !== gen) { hairR = []; hairH = []; return; }
    try {
      hairRFrames++;
      if (hairH.length) { holdH(); if (hairRFrames === 90 && hairRLogs++ < 8) wlog('hair hold: 1.5 s in, the held bone(s) had been turned up to ' + (hairHMax * 180 / Math.PI).toFixed(0) + ' deg off their own rest (0 = the animation left them alone)'); }
      for (var i = 0; i < hairR.length; i++) {
        var h = hairR[i]; if (!alive(h.c)) { hairR = []; return; }
        var p = h.p, d = [p.readFloat(), p.add(4).readFloat(), p.add(8).readFloat(), p.add(12).readFloat()];
        if (qAngH(d, h.rest) < 0.5 * Math.PI / 180) continue;
        if (!h.fixed) h.fixed = hairRFixed.push(h.nm + ' ' + (qAngH(d, h.rest) * 180 / Math.PI).toFixed(0));
        p.writeFloat(h.rest[0]); p.add(4).writeFloat(h.rest[1]); p.add(8).writeFloat(h.rest[2]); p.add(12).writeFloat(h.rest[3]);
      }
      if ((hairRFrames === 30 || hairRFrames === 300) && hairRLogs++ < 8) wlog('hair rest fix: ' + hairRFrames + ' frames in, rest put back on ' + hairRFixed.length + (hairRFixed.length ? ' (' + hairRFixed.slice(0, 12).join(' deg, ') + ' deg)' : ''));
    } catch (err) { hairR = []; wlog('! hair rest fix: ' + err); }
  } });

  HOOK.attach(SETUP, {
    onEnter: function (a) {
      globalThis.__ffecDrawActive = false;
      this.go = false; pend = null;
      if (!mode) return;
      if (!prefab || !wprefab) { wlog('outfit/sword not loaded in time (' + (prefab ? 'outfit ok' : 'no outfit') + ', ' + (wprefab ? 'sword ok' : 'no sword') + ', ' + (reqAt ? Date.now() - reqAt : '-') + ' ms after asking) - this intro left as is'); return; }
      this.me = a[0]; this.orig = a[0].add(0x48).readPointer(); pend = this;
    },
    onLeave: function () {
      var didIntro = !!(this.me || this.go), me = this.me, orig = this.orig, go = this.go;
      pend = null;
      function doSwap() {
        if (!go) return;
        try {
          var origT = F.goTr(orig, NULL);
          var sword = findDeep(origT, function (n) { return n.indexOf('pfb_we') === 0; });
          var tag = 'pfb_ch' + p3(who), off = me.add(0x58).readPointer();
          var model = findDeep(off, function (n) { return /\(Clone\)$/.test(n) && n.indexOf(tag) === 0; });
          if (!model) { wlog(nameOfChar(who) + ' outfit ' + outfit + ' on, model not found'); return; }
          eachNode(model, function (t) {                                      // keep animating / drawing when off screen
            var an = comp(t, 'Animator'); if (an) try { F.culling(an, 0, NULL); } catch (e) {}
            var sm = comp(t, 'SkinnedMeshRenderer'); if (sm) try { F.offscreen(sm, 1, NULL); } catch (e) {}
          });
          if (who !== 1) try { setupEyes(model, origT); } catch (e) { wlog('! face fix setup: ' + e); }
          if (who !== 1) try { setupLegs(model, origT); } catch (e) { wlog('! leg fix setup: ' + e); }
          if (who !== 1) try { setupHairRest(model, origT); } catch (e) { wlog('! hair rest fix setup: ' + e); }
          if (globalThis.FFEC_DRAW_DIAG) try { boneDiag(model, origT); } catch (e) { wlog('! bone check: ' + e); }
          if (!sword) { wlog(nameOfChar(who) + ' outfit ' + outfit + ' on, no sword on the scene\'s Cloud'); return; }
          var parentName = nm(F.parent(sword, NULL)), bone = findDeep(model, function (n) { return n === parentName; });
          if (!bone) { wlog(nameOfChar(who) + ' outfit ' + outfit + ' on, no ' + parentName + ' bone for the sword'); return; }
          var nt = F.goTr(F.inst3(wprefab, bone, 0, NULL), NULL);
          F.setLP(nt, F.getLP(sword, NULL), NULL); F.setLR(nt, F.getLR(sword, NULL), NULL); F.setLS(nt, F.getLS(sword, NULL), NULL);
          F.active(F.go(sword, NULL), 0, NULL);
          wlog(nameOfChar(who) + ' in outfit ' + outfit + ' with sword ' + weapon + (mode === 'mix' ? ' (mixed)' : mode === 'base' ? ' (default)' : ' (its own)'));
        } catch (e) { wlog('! ' + (e.stack || e)); }
      }
      doSwap();   // (no pre-load here: loader calls during scene teardown interfered with the next scene; load at draw start instead)
    }
  });
  schedMI();   // build loader MethodInfos at startup via ffecR (no party warm-up); harmless no-op if ffecR absent
  wlog('ready (' + WHO.map(function (w) { return w[2] + ' ' + DATA[w[1]].pairs.length; }).join(', ') + ' outfits)' + (globalThis.ffecR ? ' [ffecR MI-build armed]' : ' [no ffecR — game-harvest only]'));
})();
