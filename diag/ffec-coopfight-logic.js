/* ffec-coopfight (iOS port of Android max_damage.js section 10 "co-op host", MILESTONE A — get past "Connecting").
 * The lobby works (ffec-coophost sends room card + fighter). But the FIGHT never starts: both devices sit at
 * "connecting to the fight" because the HOST never takes over running the fight — the scene keeps waiting for a
 * battle server that, in phone-hosted co-op, doesn't exist. The host (room opener) must run the fight on its own
 * engine. Three flips, exactly as Android does them:
 *   1. scene: BattleSceneBehaviour.OnBeginExecute reads the static NextSetupParameter; if we're host and
 *      usesBattleServer=1, set it 0  <-- THIS is the flag that, left on, hangs the scene at "Connecting".
 *   2. BattleSystem.Setup(withLogic[a1], isMulti[a2], usesBattleServer[a3], ...): host -> withLogic=1, usesBattleServer=0
 *   3. BattleSystem.SetupLogic(isMulti[a1], usesBattleServer[a2], ...): host -> usesBattleServer=0
 * Role: host = first entry in BattleServerProxy room members matched to my battleUserId (guest must NOT flip, or it
 * would run its own fight and desync). Command relay (guests seeing the host's fight) is Milestone B, separate.
 * Switch "coophost" in ffec-features.json (default on); "coophostsolo":true forces isMulti=0 (Reunion's original way).
 * Verified offsets (Unity 2021.3.58f1 dump): Setup 0xf0a58c, SetupLogic 0xf0ad74, OnBeginExecute 0x10d9410,
 * BattleSceneBehaviour typeDefIndex 16105, Il2CppClass.static_fields @0xb8, NextSetupParameter static @0x0,
 * SetupParameter.isMulti @0x40 / usesBattleServer @0x42 / damageChallengeBattleId @0x110, proxy get_Instance 0xE77030,
 * get_BattleUserId 0xE78044, get_RoomMembers 0xe78074, RoomMember.battleUserId @0x10. */
(function coopfight() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(coopfight, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, A = globalThis.HOOK || Interceptor, P = 'pointer';
  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), P, [P]); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-coop.log', nlog = 0;
  function clog(s) { if (nlog++ > 400) return; try { send('[coop-fight] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' [fight] ' + s + '\n'); f.close(); } catch (e) {} }
  function feat(k, defOn) { try { var v = JSON.parse(File.readAllText(FF).replace(/^﻿/, ''))[k]; return defOn ? v !== false : v === true; } catch (e) { return defOn; } }

  var TABLE = base.add(0xc2924e8).readPointer();
  function klassOf(idx) { return TABLE.add(idx * 8).readPointer(); }
  var BSB_IDX = 16105, STATIC_FIELDS = 0xb8, NSP_FIELD = 0x0;   // BattleSceneBehaviour static NextSetupParameter
  var O_MULTI = 0x40, O_UBS = 0x42, O_DCID = 0x110;             // SetupParameter object field offsets
  var proxyInst = nf(0xE77030, P, [P]);                         // static BattleServerProxy.get_Instance
  var proxyUid = nf(0xE78044, 'int64', [P, P]);                 // BattleServerProxy.get_BattleUserId
  var getRoomMembers = nf(0xe78074, P, [P, P]);                 // BattleServerProxy.get_RoomMembers -> RoomMember[]

  function proxyNow() { try { var p = proxyInst(NULL); return (p && !p.isNull()) ? p : null; } catch (e) { return null; } }
  function nspObj() {                                           // the live NextSetupParameter object (static)
    try { var sf = klassOf(BSB_IDX).add(STATIC_FIELDS).readPointer(); if (!sf || sf.isNull()) return null; var o = sf.add(NSP_FIELD).readPointer(); return (o && !o.isNull()) ? o : null; } catch (e) { return null; }
  }
  function myUid() { var p = proxyNow(); if (!p) return null; try { return proxyUid(p, NULL); } catch (e) { return null; } }
  // get_RoomMembers() returns IReadOnlyReactiveProperty<RoomMember[]> (a WRAPPER), not the array — unwrap with
  // get_Value via ffecR (runs on the main thread inside OnBeginExecute, so no onMain needed). RoomMember.battleUserId @0x10.
  var _getValue = null;
  function rpValue(rp) {
    var R = globalThis.ffecR; if (!R || !rp || rp.isNull()) return null;
    try { if (!_getValue) _getValue = R.method(R.typeOf(rp), 'get_Value', R.BF.InstAll); var v = _getValue.call(rp); return (v && !v.isNull()) ? v : null; }
    catch (e) { clog('! rpValue: ' + e); return null; }
  }
  function roomUids() {                                         // battleUserId of each room member, in order
    var p = proxyNow(); if (!p) return null;
    try {
      var rp = getRoomMembers(p, NULL);                         // the reactive property
      var arr = rpValue(rp);                                    // RoomMember[]
      if (!arr || arr.isNull()) return null;
      var n = arr.add(0x18).readU32(), out = [];
      if (n > 64) { clog('roomUids: implausible count ' + n + ' (arr ' + arr + ') — ignoring'); return null; }
      for (var i = 0; i < n; i++) { var m = arr.add(0x20 + i * 8).readPointer(); out.push(m.isNull() ? null : m.add(0x10).readS64()); }
      return out;
    } catch (e) { clog('! roomUids: ' + e); return null; }
  }
  var roleLogged = 0;
  function role() {                                             // 'host' | 'guest' | 'unknown'
    var mine = myUid(); if (mine === null) { if (roleLogged++ < 4) clog('role UNKNOWN: no proxy/uid yet — NOT hosting (safe)'); return 'unknown'; }
    var ids = roomUids();
    if (!ids || !ids.length) { if (roleLogged++ < 4) clog('role UNKNOWN: room members unreadable (me ' + mine + ') — NOT hosting (safe; check rpValue)'); return 'unknown'; }
    var host = ids[0] !== null && ids[0].equals(mine);
    if (roleLogged++ < 8) clog('room members [' + ids.join(', ') + '], me ' + mine + ' -> ' + (host ? 'HOST' : 'GUEST'));
    return host ? 'host' : 'guest';
  }

  var hostFight = false;
  // 1. the scene — flip usesBattleServer off for the host so it stops waiting for a battle server ("Connecting")
  A.attach(base.add(0x10d9410), { onEnter: function () {                         // BattleSceneBehaviour.OnBeginExecute
    try {
      if (!feat('coophost', true)) { hostFight = false; return; }
      var o = nspObj(); if (!o) { clog('scene: no NextSetupParameter object (static_fields@0x' + STATIC_FIELDS.toString(16) + ' read failed?)'); return; }
      var multi = o.add(O_MULTI).readU8(), ubs = o.add(O_UBS).readU8(), dc = o.add(O_DCID).readS64();
      clog('scene start: isMulti=' + multi + ' usesBattleServer=' + ubs + ' dcId=' + dc + ' nsp=' + o);
      if (multi !== 1) { hostFight = false; return; }                            // only co-op (multi) fights
      var r = role();
      if (r === 'host' && ubs === 1) {
        o.add(O_UBS).writeU8(0);
        hostFight = true;
        clog('HOST: scene usesBattleServer 1 -> 0 (fight will run on this device; no more "Connecting")');
      } else {
        hostFight = false;                                                        // guest OR unknown -> never flip (avoid desync)
        clog(r === 'host' ? 'HOST: scene usesBattleServer already ' + ubs + ' (no change)'
          : r === 'guest' ? 'GUEST: leaving scene flags alone (host runs the fight)'
          : 'role UNKNOWN: leaving scene flags alone (safe default)');
      }
    } catch (e) { clog('! scene: ' + (e.stack || e)); }
  } });

  // 2. BattleSystem.Setup(withLogic, isMulti, usesBattleServer, ...): host runs the logic locally
  A.attach(base.add(0xf0a58c), { onEnter: function (a) {
    if (!hostFight) return;
    var solo = feat('coophostsolo', false);
    var was = 'withLogic=' + (a[1].toInt32() & 1) + ' isMulti=' + (a[2].toInt32() & 1) + ' usesBattleServer=' + (a[3].toInt32() & 1);
    a[1] = ptr(1); a[3] = ptr(0); if (solo) a[2] = ptr(0);
    clog('HOST: BattleSystem.Setup ' + was + ' -> withLogic=1 isMulti=' + (solo ? 0 : (a[2].toInt32() & 1)) + ' usesBattleServer=0 (fight runs here)');
  } });
  // 3. BattleSystem.SetupLogic(isMulti, usesBattleServer, ...)
  A.attach(base.add(0xf0ad74), { onEnter: function (a) {
    if (!hostFight) return;
    a[2] = ptr(0); if (feat('coophostsolo', false)) a[1] = ptr(0);
    clog('HOST: SetupLogic -> isMulti=' + (a[1].toInt32() & 1) + ' usesBattleServer=0');
  } });

  // ================= MILESTONE B1 — command relay (host -> guests) =================
  // When we host, every command our engine runs must go to the hub so the guest's game plays the same fight.
  // CommandEntity.Invoke (0xd3f1c0, single base method) fires for every command; a[0] = the entity. We build an
  // AddCommandRequest { commandEntityType, serializedParameter } and send it as AddDebugCommand (FNV id 1457042912)
  // through the generic writer coophost already proved (globalThis.__ffecHubSend). CreateSerializedParameter and
  // get_CommandEntityType are per-subclass overrides, so we resolve them on the entity's real class (walk klass.methods,
  // parent @0x58, name @0x18, methodPointer @0x0) and cache per class. Runs on the game/main thread (Invoke), so the
  // ffecR managed calls (type/create) are safe here. BattleEnd rides the same relay (it's just another command).
  var ADD_DEBUG_COMMAND_ID = 1457042912;
  var CET = { Resume:0,Disconnect:1,VoteStart:2,VoteReady:3,VoteFinish:4,BattleBegin:5,BattleEnd:6,WaveBeginVoteFinish:7,
    WaveEndVoteFinish:8,KnockoutVoteFinish:9,TimedUp:10,AttackSkill:11,NormalSkill:12,GimmickSkill:13,RestoreSkill:14,
    SpecialSkill:15,Phase:16,PhaseSync:17,FinishPhaseAction:18,LimitCombo:19,LimitComboReady:20,LimitComboStart:21,
    SlipDamage:22,Restore:23,Revive:24,ApplyActiveSkillEffect:25,ApplyEffectSkill:26,ApplyStatusCondition:27,ApplyDamage:28,
    ApplySlipDamage:29,Break:30,Tactics:31,TacticsLevel:32,SelectTarget:33,SelectTargetCommandEntity:33,BreakFinish:34,
    Pyramid:35,PyramidFinish:36,Atb:37,Pause:38,Destroy:39,ChangeBrain:40,ChangeGear:41,BossSkill:42,Reinforcement:43,
    DuringPhaseAction:44,Escape:45,AtbChange:46,ChangeControlCharacter:47,ForceGaugeStart:48,ForceGaugeAddValue:49,
    ForceGaugeFinish:50,PhaseFinish:51,RelocationReady:52,CharacterControlType:53,RequsetSuccess:54,NotesCountSyncTime:55,
    RequsetNext:56,TacticsSetWaitingTime:57,Reactive:58,SelfAttack:59 };
  var hub = null;
  A.attach(base.add(0xE990FC), { onEnter: function (a) { hub = a[0]; } });   // BattleHubClient.ConnectSession -> hub instance

  function findMethod(klass, name) {                                          // resolve an override on the entity's real class
    for (var k = klass; k && !k.isNull(); ) {
      try {
        var methods = k.add(0x98).readPointer();
        if (methods && !methods.isNull()) for (var i = 0; i < 400; i++) {
          var mi = methods.add(i * 8).readPointer(); if (mi.isNull()) break;
          var np = mi.add(0x18).readPointer(); if (np.isNull()) continue;
          if (np.readUtf8String() === name) return mi;
        }
      } catch (e) {}
      try { k = k.add(0x58).readPointer(); } catch (e) { break; }             // parent @0x58
    }
    return null;
  }
  var perClass = {};
  function classInfo(e) {
    var klass = e.readPointer(), key = klass.toString(), ci = perClass[key]; if (ci) return ci;
    var nm = ''; try { nm = klass.add(0x10).readPointer().readUtf8String() || ''; } catch (x) {}
    var type = CET[nm.replace(/CommandEntity$/, '')]; if (type === undefined) type = CET[nm];
    var serMi = findMethod(klass, 'CreateSerializedParameter');
    var serFn = serMi ? new NativeFunction(serMi.readPointer(), P, [P, P]) : null;
    if (type === undefined) {                                                 // fallback: call get_CommandEntityType
      var tMi = findMethod(klass, 'get_CommandEntityType');
      if (tMi) try { type = new NativeFunction(tMi.readPointer(), 'int', [P, P])(e, tMi); } catch (x) {}
    }
    ci = { name: nm, type: type, serMi: serMi, serFn: serFn };
    perClass[key] = ci;
    return ci;
  }

  var reqType = null, nSent = 0, nSkip = 0, sendErr = '';
  function sendToHub(e) {
    try {
      if (!hub || !globalThis.__ffecHubSend) return;
      var ci = classInfo(e);
      if (ci.type === undefined || !ci.serFn) { if (nSkip++ < 20) clog('relay skip ' + ci.name + ' (type=' + ci.type + ' ser=' + !!ci.serFn + ')'); return; }
      var prm = ci.serFn(e, ci.serMi); if (!prm || prm.isNull()) return;
      if (!reqType) { reqType = globalThis.ffecR.type('Command.Battle.AddCommandRequest'); if (!reqType || reqType.isNull()) { if (nSkip++ < 3) clog('! relay: no AddCommandRequest type'); reqType = null; return; } }
      var req = globalThis.ffecR.create(reqType);
      req.add(0x10).writeS32(ci.type);                                        // commandEntityType @0x10
      req.add(0x18).writePointer(prm);                                        // serializedParameter @0x18
      globalThis.__ffecHubSend(hub, ADD_DEBUG_COMMAND_ID, reqType, req, 'cmd ' + ci.name);
      if (++nSent % 25 === 1) clog('relayed ' + nSent + ' commands (latest ' + ci.name + ' type ' + ci.type + ')');
      // always surface the death-relevant commands so we can see if the HOST computes the boss's death for a guest hit
      if (ci.type === 28 || ci.type === 39 || ci.type === 30 || ci.type === 6 || ci.type === 24 || ci.type === 29)
        clog('HOST relayed ' + ci.name + ' (type ' + ci.type + ')');
    } catch (e2) { var m = String(e2); if (m !== sendErr) { sendErr = m; clog('! sendToHub: ' + m); } }
  }

  A.attach(base.add(0xd3f1c0), { onEnter: function (a) {                      // CommandEntity.Invoke — every command the engine runs
    if (!hostFight) return;                                                   // only when WE are the host running the fight
    sendToHub(a[0]);
  } });

  // ----- OnAddCommands: what the hub delivers to us (Android piece that was skipped; also the freeze diagnostic) -----
  // On the host this carries guests' input into our engine. Android drops the host's OWN echo only when alone(); if the
  // hub echoes even in a 2-player room, the host double-processes -> likely the "guest kill not registered" freeze.
  // We log every delivered command's class + type so the next test shows whether the host is getting echoes of its own
  // sends vs real guest input. Reads: il2cpp array length@0x18, elems@0x20; element klass@0x0, name@0x10;
  // AddCommandRequest.commandEntityType@0x10.
  var oacN = 0, oacLog = 0;
  var CETN = {}; for (var _k in CET) if (CETN[CET[_k]] === undefined) CETN[CET[_k]] = _k;   // value -> name
  function arrTypes(arr) {                                                     // elements are AddCommandRequest; type @0x10
    var out = [];
    try { var n = arr.add(0x18).readU32(); for (var i = 0; i < n && i < 24; i++) { var e = arr.add(0x20 + i * 8).readPointer(); if (e.isNull()) continue; var t = e.add(0x10).readS32(); out.push(CETN[t] || ('type' + t)); } } catch (x) {}
    return out;
  }
  A.attach(base.add(0xe9a2b8), { onEnter: function (a) {                      // BattleHubReceiver.OnAddCommands(a[1]=command array)
    try {
      var arr = a[1]; if (!arr || arr.isNull()) return;
      var types = arrTypes(arr), who = hostFight ? 'HOST' : 'guest';
      if (oacLog++ < 250) clog('OnAddCommands(' + who + ') got [' + arr.add(0x18).readU32() + '] ' + types.join(','));
      // Android echo-drop ONLY when we host AND are alone in the room (hub echoes our own sends back to us then)
      if (hostFight) {
        var ids = roomUids();
        if (ids && ids.length <= 1) { if (oacN++ < 8) clog('HOST alone: dropping ' + arr.add(0x18).readU32() + ' echoed command(s)'); /* leave native handling; just note */ }
      }
    } catch (e) { if (oacLog < 3) clog('! OnAddCommands diag: ' + e); }
  } });

  // ================= MILESTONE B3 — give the guest a user (so target-picking works) =================
  // The host's fight runs the SOLO path (usesBattleServer=0), which makes a UserModel only for the host — so a guest's
  // target switches have no user and fail (abilities still work). Fix (Android's safe fallback): after the normal
  // SetupUserModels runs, manually add a user for each OTHER room member via the game's own GetOrCreateUserModel. We
  // DON'T use Android's "flip usesBattleServer=1" multi path — on iOS we have no il2cpp_runtime_invoke to catch the
  // managed exception it throws (it reaches for a battle server that isn't there). Flag "coopusers" (default on).
  function members2() {                                          // [{uid: Int64, name: String*}] of the room
    var p = proxyNow(); if (!p) return null;
    try {
      var arr = rpValue(getRoomMembers(p, NULL)); if (!arr || arr.isNull()) return null;
      var n = arr.add(0x18).readU32(); if (n > 64) return null;
      var out = [];
      for (var i = 0; i < n; i++) { var m = arr.add(0x20 + i * 8).readPointer(); if (!m.isNull()) out.push({ uid: m.add(0x10).readS64(), name: m.add(0x18).readPointer() }); }
      return out;
    } catch (e) { return null; }
  }
  // B3 v2 (MULTI path, Android's primary): the manual GetOrCreateUserModel gave a user that could TARGET but not ACT
  // (the host never ran the guest's PreNormalSkill -> no damage -> freeze). Instead, flip BattleSystem.usesBattleServer=1
  // (field @0x252) for the duration of SetupUserModels so the game's OWN "multi" path builds full user+character control
  // for every room member; lend the BattleServerProxy (field @0x318) if null so it doesn't NPE (iOS has no
  // il2cpp_runtime_invoke to catch a throw, so the proxy-lend is the safety). Restore both on the way out. Flag "coopusers".
  try {
    A.attach(base.add(0xf166d0), {                               // BattleSystem.SetupUserModels(tac, cm, chm)
      onEnter: function (a) {
        this.flipped = false;
        if (!hostFight || !feat('coopusers', true)) return;
        var self = a[0];
        this.ubsP = self.add(0x252); this.ubsWas = this.ubsP.readU8();
        this.pxP = self.add(0x318); this.pxWas = this.pxP.readPointer(); this.pxLent = false;
        if (this.pxWas.isNull()) { var px = proxyNow(); if (px && !px.isNull()) { this.pxP.writePointer(px); this.pxLent = true; } }
        this.ubsP.writeU8(1);                                    // multi path: full users for ALL members
        this.flipped = true;
      },
      onLeave: function () {
        if (!this.flipped) return;
        try { this.ubsP.writeU8(this.ubsWas); if (this.pxLent) this.pxP.writePointer(this.pxWas); } catch (e) {}
        clog('B3 multi: SetupUserModels ran usesBattleServer=1' + (this.pxLent ? ' (proxy lent)' : '') + ' -> full users for all members');
      }
    });
    clog('B3 armed (MULTI path: full user models so guests can act)');
  } catch (e) { clog('B3: ! SetupUserModels hook failed: ' + e); }

  clog('ready (Milestone A + B1 relay + B3 guest users: host runs/relays the fight, guests get users)');
})();
