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
  var _gvCache = {};                                            // cache get_Value per reactive-property class (RoomMembers vs PartySettingInfo differ)
  function rpValue(rp) {
    var R = globalThis.ffecR; if (!R || !rp || rp.isNull()) return null;
    try { var k = rp.readPointer().toString(); var gv = _gvCache[k]; if (!gv) { gv = R.method(R.typeOf(rp), 'get_Value', R.BF.InstAll); _gvCache[k] = gv; } var v = gv.call(rp); return (v && !v.isNull()) ? v : null; }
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

  var hostFight = false, bsObj = null, aloneFight = false;      // bsObj = the BattleSystem instance (for B5 results); aloneFight = host is the only room member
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
        if (globalThis.__ffecBuildOwners) globalThis.__ffecBuildOwners();        // build character-owner map for B4 before CreatePlayer runs
        if (globalThis.__ffecResetResults) globalThis.__ffecResetResults();      // allow B5 results to send once this fight
        if (globalThis.__ffecResetRetry) globalThis.__ffecResetRetry();          // re-arm B6 retry fix for this fight
        if (globalThis.__ffecResetReady) globalThis.__ffecResetReady();          // re-arm B8 intro-sync for this fight
        var _ids0 = roomUids(); aloneFight = !!(_ids0 && _ids0.length <= 1);      // solo lobby (timed-out matchmaking): no guests to relay to
        clog('HOST: scene usesBattleServer 1 -> 0 (fight will run on this device; no more "Connecting")' + (aloneFight ? ' [solo lobby: command relay suppressed]' : ''));
      } else {
        hostFight = false; aloneFight = false;                                    // guest OR unknown -> never flip (avoid desync)
        clog(r === 'host' ? 'HOST: scene usesBattleServer already ' + ubs + ' (no change)'
          : r === 'guest' ? 'GUEST: leaving scene flags alone (host runs the fight)'
          : 'role UNKNOWN: leaving scene flags alone (safe default)');
      }
    } catch (e) { clog('! scene: ' + (e.stack || e)); }
  } });

  // 2. BattleSystem.Setup(withLogic, isMulti, usesBattleServer, ...): host runs the logic locally
  A.attach(base.add(0xf0a58c), { onEnter: function (a) {
    bsObj = a[0];                                               // capture the BattleSystem instance for B5 results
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
    RequsetNext:56,TacticsSetWaitingTime:57,Reactive:58,SelfAttack:59,
    // COMPLETE enum (0-80) for this build (4.0.10). The table used to stop at 59, so LB/cutscene types (SpecialGaugeChange,
    // Pre/LegendarySkill, BattleTalk, …) fell to the get_CommandEntityType fallback and could be dropped on relay — that's
    // why the host's limit break never reached the guest. Hardcoding the full enum makes the relay never miss a type.
    PreNormalSkill:60,BattleTalkStart:61,BattleTalkEnd:62,SpecialGaugeChange:63,Duel:64,DuelFinish:65,FinalAttackSkill:66,
    ForceDeath:67,CountDownSyncTime:68,Bleeding:69,PreLegendarySkill:70,LegendarySkill:71,LegendarySkillSync:72,
    SelfAttackForLegendarySkill:73,PhaseTimerCancel:74,SpecialGaugeSync:75,HpGain:76,ApplyBoost:77,OverAccel:78,
    ChainGaugeChange:79,NormalSkillSync:80 };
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

  var reqType = null, nSent = 0, nSkip = 0, sendErr = '', nAlone = 0;
  var NO_RELAY = { 75: 1 }, nNoRel = 0;                                       // CommandEntityType -> skip (SpecialGaugeSync)
  function sendToHub(e) {
    try {
      if (!hub || !globalThis.__ffecHubSend) return;
      // Solo lobby: with no guests, the hub echoes the host's OWN sends back (OnAddCommands), the engine re-runs them and
      // relays again -> an endless feedback loop (the hit spark/camera shake re-fires every pass; the fight can hang).
      // Nothing to mirror when alone, so don't relay at all — breaks the loop at the source (matches Android's drop-echo-when-alone).
      if (aloneFight) { if (nAlone++ < 4) clog('solo lobby: not relaying commands (no guests; avoids echo feedback loop)'); return; }
      var ci = classInfo(e);
      if (ci.type === undefined || !ci.serFn) { if (nSkip++ < 20) clog('relay skip ' + ci.name + ' (type=' + ci.type + ' ser=' + !!ci.serFn + ')'); return; }
      // 11-18 test: SpecialGaugeSync (75) reaches a guest right before a limit combo's SpecialSkill; the host has already
      // spent the gauges, so the guest's gauges read empty and it drops the LB animation (damage still shows). Not relayed.
      if (NO_RELAY[ci.type]) { if (nNoRel++ < 20) clog('not relayed: ' + ci.name + ' (type ' + ci.type + ')'); return; }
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
      if (hostFight && types.indexOf('VoteReady') >= 0 && globalThis.__ffecGuestReady) globalThis.__ffecGuestReady();   // guest loaded -> release held intro skip (B8)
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

  // ================= B4 — character OWNERSHIP remap (the guest-kill freeze fix) =================
  // Android's finding: on the host, CharacterManager.CreatePlayer registers the GUEST's character under the HOST's id,
  // so the guest can target (needs a user) but its attacks never run (the host thinks it owns the character). Fix: at
  // CreatePlayer, replace battleUserId (a[1]) with the character's REAL owner, from the room's party-setting list.
  // Chain: BattleServerProxy._partySettingInfo @0xA0 (reactive) -> get_Value -> PartyEquipSettingParameter
  //   .partyEquipSettingInfoList @0x10 -> PartyEquipSettingInfo{battleUserId @0x10, battleCharacterInfoList @0x18}
  //   -> BattleCharacterInfo.characterId @0x88. CreatePlayer 0xDD1844: a[1]=battleUserId, a[5]=parameterInfo(BCI),
  //   uniqueId at sp+8 (iOS packs the int stack args: index sp+0, sameEnemyOrder sp+4, uniqueId sp+8).
  var ownerSeq = [];                                            // [{uid:Int64, cid:Int64, used:bool}] in party order
  function buildOwners() {
    ownerSeq = [];
    try {
      var p = proxyNow(); if (!p) return;
      var param = rpValue(p.add(0xA0).readPointer()); if (!param || param.isNull()) { clog('B4: no partySettingInfo'); return; }
      var list = param.add(0x10).readPointer(); if (!list || list.isNull()) return;
      var n = list.add(0x18).readU32(); if (n > 32) return;
      for (var i = 0; i < n; i++) {
        var pesi = list.add(0x20 + i * 8).readPointer(); if (pesi.isNull()) continue;
        var uid = pesi.add(0x10).readS64(), bcis = pesi.add(0x18).readPointer(); if (bcis.isNull()) continue;
        var m = bcis.add(0x18).readU32(); if (m > 32) continue;
        for (var j = 0; j < m; j++) { var bci = bcis.add(0x20 + j * 8).readPointer(); if (bci.isNull()) continue; ownerSeq.push({ uid: uid, cid: bci.add(0x88).readS64(), used: false }); }
      }
      clog('B4 owners: ' + ownerSeq.map(function (o) { return o.cid + '->' + o.uid; }).join(', '));
    } catch (e) { clog('B4: ! buildOwners: ' + e); }
  }
  globalThis.__ffecBuildOwners = buildOwners;                   // the scene hook calls this when it confirms we are host
  try {
    A.attach(base.add(0xDD1844), { onEnter: function (a) {       // CharacterManager.CreatePlayer(battleUserId, …, parameterInfo, …)
      if (!hostFight) return;
      try {
        if (!ownerSeq.length) buildOwners();                     // lazy, in case CreatePlayer runs before the scene built it
        var cid = a[5].add(0x88).readS64();                      // parameterInfo.characterId
        var uniqueId = this.context.sp.add(8).readS32();         // iOS-packed stack arg
        var owner = null;
        if (uniqueId >= 1 && uniqueId <= ownerSeq.length && ownerSeq[uniqueId - 1].cid.equals(cid)) owner = ownerSeq[uniqueId - 1];
        if (!owner) for (var i = 0; i < ownerSeq.length; i++) if (!ownerSeq[i].used && ownerSeq[i].cid.equals(cid)) { owner = ownerSeq[i]; break; }
        if (owner) {
          owner.used = true; owner.uniq = uniqueId;             // record uniqueId for B5 per-player score grouping
          if (!a[1].equals(ptr(owner.uid))) { clog('B4: CreatePlayer cid ' + cid + ' uniq ' + uniqueId + ': owner ' + owner.uid + ' (was ' + a[1] + ') -> remapped'); a[1] = ptr(owner.uid); }
          else clog('B4: CreatePlayer cid ' + cid + ' uniq ' + uniqueId + ': already owner ' + owner.uid);
        } else clog('B4: CreatePlayer cid ' + cid + ' uniq ' + uniqueId + ': no owner match (a[1]=' + a[1] + ')');
      } catch (e) { clog('B4: ! CreatePlayer: ' + e); }
    } });
    clog('B4 armed (CreatePlayer owner remap)');
  } catch (e) { clog('B4: ! CreatePlayer hook failed: ' + e); }

  // ================= B5 — results numbers (so the Battle Results screen isn't all zeros) =================
  // Ported from the shipping Android mod (FF7EC-Reunion.apk assets/mods/ffec-mods.js sendResults). At BattleEnd the host
  // posts a per-player numbers report as UpdateDebugInfo(-1267541849) JSON; Reunion's server reads it to fill in Total
  // Damage + the contribution titles/rewards (same server path Android already uses). The game's own ToBattleInput can't
  // run (stripped protobuf), so we read the BattleScore fields by offset. BattleScoreModel = BattleSystem @0x298.
  // CreateTotalBattleScore() 0xe09788 (party), CreateTotalBattleScore(int[]) 0xe09a28 (per player's uniqueIds). Grouping
  // reuses B4's ownerSeq (each entry's uniq recorded at CreatePlayer).
  var createTotal0 = nf(0xe09788, P, [P, P]);                   // BattleScoreModel.CreateTotalBattleScore() -> BattleScore
  var createTotalArr = nf(0xe09a28, P, [P, P, P]);              // CreateTotalBattleScore(int[] uniqueIdList)
  // BattleScore field offsets -> BattleInput JSON names (aliases already resolved to the real field)
  var SF = [['totalDamage', 0x58], ['totalHpHeal', 0x60], ['totalStatusConditionHealCount', 0x68], ['weakElementHitCount', 0x18],
    ['notesBreakCount', 0x20], ['maxBlowDamage', 0x28], ['limitBreakCount', 0x70], ['limitComboCount', 0x78], ['totalAtbCost', 0x30],
    ['totalTakenDamage', 0x40], ['deathCount', 0x48], ['tacticsSwitchingCount', 0x88], ['tacticsLevelMaxCount', 0x90],
    ['buffSuccessCount', 0x98], ['buffOffsetCount', 0xA0], ['debuffSuccessCount', 0xA8], ['debuffOffsetCount', 0xB0],
    ['statusConditionSuccessCount', 0xB8], ['phaseBreakCount', 0xE8], ['criticalHitCount', 0xF0]];
  function scoreJson(s) {
    if (!s || s.isNull()) return '{}';
    var o = [];
    for (var i = 0; i < SF.length; i++) { try { var v = Number(s.add(SF[i][1]).readS64()); if (v) o.push(JSON.stringify(SF[i][0]) + ':' + v); } catch (e) {} }
    try { var ms = Math.round(s.add(0x38).readFloat() * 1000); if (ms > 0) o.push('"totalBattleMsec":' + ms); } catch (e) {}
    return '{' + o.join(',') + '}';
  }
  var _strType = null;
  function sendResults(resultStr) {
    try {
      var R = globalThis.ffecR;
      if (!hub || !bsObj || bsObj.isNull() || !R) { clog('B5: no hub/battle/ffecR'); return; }
      var sm = bsObj.add(0x298).readPointer(); if (!sm || sm.isNull()) { clog('B5: no score model'); return; }
      var party = scoreJson(createTotal0(sm, NULL));
      var byUser = {};                                          // owner uid -> [uniqueIds]
      for (var i = 0; i < ownerSeq.length; i++) { var o = ownerSeq[i]; if (o.uniq == null) continue; var k = o.uid.toString(); if (!byUser[k]) byUser[k] = { uid: o.uid, u: [] }; byUser[k].u.push(o.uniq); }
      var parts = [];
      Object.keys(byUser).forEach(function (k) {
        var us = byUser[k].u, arr = R.array('System.Int32', us.length);
        for (var j = 0; j < us.length; j++) arr.add(0x20 + j * 4).writeS32(us[j]);   // il2cpp int[] elems @0x20, 4 bytes
        parts.push(JSON.stringify(k) + ':' + scoreJson(createTotalArr(sm, arr, NULL)));
      });
      var payload = '{"coopResult":' + JSON.stringify(resultStr) + ',"party":' + party + ',"players":{' + parts.join(',') + '}}';
      if (!_strType) _strType = R.type('System.String');
      globalThis.__ffecHubSend(hub, -1267541849, _strType, R.sstr(payload), 'results');  // UpdateDebugInfo id (FNV)
      clog('B5 results sent (' + Object.keys(byUser).length + ' players, ' + payload.length + ' chars): ' + payload.slice(0, 500));
    } catch (e) { clog('B5: ! sendResults: ' + e); }
  }
  var resultsSent = false;
  globalThis.__ffecResetResults = function () { resultsSent = false; };
  try {
    A.attach(base.add(0xd256e4), { onEnter: function (a) {       // CommandManager.Add(entity, …) — catch BattleEnd
      if (!hostFight || resultsSent) return;
      try {
        var e = a[1]; if (!e || e.isNull()) return;
        var nm = ''; try { nm = e.readPointer().add(0x10).readPointer().readUtf8String() || ''; } catch (x) {}
        if (nm !== 'BattleEndCommandEntity') return;
        resultsSent = true;
        sendResults('Win');                                     // result type defaults to Win (server uses the numbers for titles)
      } catch (e2) { clog('B5: ! BattleEnd catch: ' + e2); }
    } });
    clog('B5 armed (results numbers at BattleEnd)');
  } catch (e) { clog('B5: ! CommandManager.Add hook failed: ' + e); }

  // ================= B6 — enable RETRY on the host's results screen =================
  // Android note: the results screen greys out Retry because the host's fight ended with usesBattleServer off and the
  // proxy link cleared. When the room reaches End, restore BattleSystem.<UsesBattleServer>k__BackingField @0x252 = 1 and
  // relink <BattleServerProxy>k__BackingField @0x318 if null. Trigger: BattleServerProxy.ReceivedPropertiesChange 0xe7bdf4
  // (onLeave, after _roomStatus @0x70 updated); read status via ffecR get_Value (MultiRoomStatus enum, End=4).
  var _gvInt = null, retryFixed = false;
  globalThis.__ffecResetRetry = function () { retryFixed = false; };
  try {
    var _b6log = 0;
    A.attach(base.add(0xe7bdf4), { onLeave: function () {
      if (!hostFight || retryFixed || !feat('coopretry', true)) return;
      try {
        var p = proxyNow(); if (!p) return;
        var rp = p.add(0x70).readPointer(); if (!rp || rp.isNull()) return;      // _roomStatus SemiReactiveProperty<MultiRoomStatus>
        var status = rp.add(0x10).readS32();                                     // ReactiveProperty<T>.value (first instance field); MultiRoomStatus End=4
        if (_b6log++ < 10) clog('B6: room status = ' + status);                  // verify the offset reads sane values (Battle=3, End=4, …)
        if (status !== 4) return;
        retryFixed = true;
        if (bsObj && !bsObj.isNull()) {
          bsObj.add(0x252).writeU8(1);                                           // UsesBattleServer -> 1
          if (bsObj.add(0x318).readPointer().isNull()) bsObj.add(0x318).writePointer(p);   // relink proxy
          clog('B6: room End -> UsesBattleServer=1 + proxy relinked (Retry enabled)');
        } else clog('B6: room End but no bsObj to restore');
      } catch (e) { clog('B6: ! ' + e); }
    } });
    clog('B6 armed (host Retry fix at room End)');
  } catch (e) { clog('B6: ! ReceivedPropertiesChange hook failed: ' + e); }

  // ================= B7 — keep the host's Retry BUTTON tappable =================
  // B6 restores the battle-server flag (needed for the retry vote / next fight), but the results screen's countdown
  // actively DISABLES the button via SetEnabledPlayAgainButton(false). Force it back to true while we host a co-op room,
  // right after the button is shown. View methods: SetActivePlayAgainButton 0x103F878, SetEnabledPlayAgainButton 0x103F81C.
  var _playAgainShownAt = 0, _b7log = 0;
  try {
    A.attach(base.add(0x103F878), { onEnter: function (a) {      // SetActivePlayAgainButton(bool) — button shown
      try { if (a[1].toInt32() & 1) _playAgainShownAt = Date.now(); } catch (e) {}
    } });
    A.attach(base.add(0x103F81C), { onEnter: function (a) {      // SetEnabledPlayAgainButton(bool) — countdown disables it
      try {
        var val = a[1].toInt32() & 1;
        if (_b7log++ < 12) clog('B7: SetEnabledPlayAgainButton ' + val);
        if (!hostFight || val || !feat('coopretry', true)) return;             // only force when hosting and something is disabling
        if (Date.now() - _playAgainShownAt > 3000) return;                     // only right after the button appears
        var ids = roomUids(); if (!ids || ids.length <= 1) return;             // only a real co-op room
        a[1] = ptr(1);
        clog('B7: forced Retry button enabled (was being disabled)');
      } catch (e) { clog('B7: ! ' + e); }
    } });
    clog('B7 armed (keep host Retry button tappable)');
  } catch (e) { clog('B7: ! PlayAgainButton hooks failed: ' + e); }

  // (B8 intro-skip sync: parked — 0xf137c8 is the LB/summon cutscene skip, NOT the battle intro. The real intro-skip
  //  method + its relayed signal still need to be found. globalThis.__ffecGuestReady/__ffecResetReady kept as no-ops.)
  globalThis.__ffecResetReady = function () {};
  globalThis.__ffecGuestReady = function () {};

  // ================= B9 — no speed button on the host =================
  // 11-18 (same fix on Android and PC): a server-run co-op fight has no speed button; the host's fight, with its battle
  // server off, got one, on top of the co-op chat button. HUD.<SetupAsync>d__83 is a struct state machine: MoveNext
  // (0xF59EC8) gets its unboxed data; <>1__state @0x0, canChangeBattleSpeed @0x38. Cleared before the first step.
  // "coophostspeed": true keeps the button.
  try {
    A.attach(base.add(0xF59EC8), { onEnter: function (a) {
      try {
        if (!hostFight || feat('coophostspeed', false)) return;
        if (a[0].readS32() !== -1 || a[0].add(0x38).readU8() === 0) return;
        a[0].add(0x38).writeU8(0);
        clog('B9: speed button hidden (hosting)');
      } catch (e) { clog('B9: ! ' + e); }
    } });
    clog('B9 armed (no speed button on the host)');
  } catch (e) { clog('B9: ! HUD.SetupAsync hook failed: ' + e); }

  // ================= B10 — guests can change stance =================
  // 11-18 (same fix on Android and PC): TacticsCommandEntity.CheckCancel (0xD690F4) drops a stance change unless its
  // character is the *current* control character (ICharacter slot 14, Character 0xC666B0 / PlainCharacter 0xC8FE18 =
  // BattleSystem.IsControlCharacter(this, GetCurrentUserModel())), and "current" is this device's own player: on the
  // host a guest's character never is, so every guest stance change was dropped. While the host checks a guest's
  // stance command (CommandEntity.BattleUserId @0x28 not mine), that question is answered for the guest (its game only
  // sends it for the character it controls); the other checks (gauge: TacticsModel.CanChangeTactics 0xE6CBEC, alive)
  // stay the game's. "coopstance": false turns this off.
  try {
    var b10 = null, b10n = 0, b10me = null;
    A.attach(base.add(0xD690F4), {
      onEnter: function (a) {
        b10 = null;
        if (!hostFight || !feat('coopstance', true)) return;
        if (b10me === null) b10me = myUid();
        var bu = a[0].add(0x28).readS64();
        if (b10me === null || bu.equals(b10me) || bu.equals(int64(0)) || bu.equals(int64(-1))) return;
        b10 = { bu: bu.toString(), ctl: null, can: null };
      },
      onLeave: function (r) {
        var c = b10; b10 = null;
        if (!c || b10n >= 30) return;
        b10n++;
        clog('B10: guest stance change from ' + c.bu + ': ' + ((r.toInt32() & 1) ? 'still refused' : 'allowed') +
          ' (control check ' + (c.ctl === null ? 'not asked' : c.ctl ? 'answered yes for the guest' : 'yes') + ', gauge ready ' + (c.can === null ? '?' : c.can) + ')');
      }
    });
    [0xC666B0, 0xC8FE18].forEach(function (rva) {
      A.attach(base.add(rva), { onLeave: function (r) {
        if (!b10) return;
        if (r.toInt32() & 1) { if (b10.ctl === null) b10.ctl = false; return; }
        r.replace(ptr(1)); b10.ctl = true;
      } });
    });
    A.attach(base.add(0xE6CBEC), { onLeave: function (r) { if (b10) b10.can = !!(r.toInt32() & 1); } });
    A.attach(base.add(0x10d9410), { onEnter: function () { b10n = 0; b10me = null; } });
    clog('B10 armed (guest stance changes reach the host fight)');
  } catch (e) { clog('B10: ! stance hooks failed: ' + e); }

  // ================= B11 — a guest that loads late still skips the intro =================
  // 11-18 (same fix on Android and PC): the intro-skip vote (VoteType.WaveEnterCutsceneSkip = 4) closes on the first
  // player's skip and VoteModel.OnVoteFinish (0xE75D40) then deletes it. A guest whose intro starts after that waits for
  // a vote that no longer exists: it plays the whole intro and its own skip does nothing. The finished vote is
  // remembered; when this device's intro starts (CutsceneSkipperPresenter.Begin 0xFBB4E8) or its skip is tapped
  // (<Awake>b__14_1 0xFBB9EC) after it, the vote is made (OnVoteStart 0xE75AB4) and finished again locally on the main
  // thread, so the intro skips. "coopskiplate": false turns this off.
  try {
    var vStart = nf(0xE75AB4, 'void', [P, 'int', 'int64', 'int', P]), vFinish = nf(0xE75D40, 'void', [P, 'int', 'int64', 'int64', P]);
    var b11 = null, b11busy = false, b11open = false;   // b11open: this device's intro skip button is up (Begin, not yet End 0xFBB4F8)
    // the vote alone didn't end the intro (11-18 test): Command.Cutscene.CutsceneManager.Stop (0x7075B8) also stops the
    // intro cutscene, as the skip does; the instance comes from its PlayAsync (0x707184) / PlayHoldAsync (0x7072EC).
    var cmStop = nf(0x7075B8, 'void', [P, P]), cmInst = null;
    [0x707184, 0x7072EC].forEach(function (rva) { A.attach(base.add(rva), { onEnter: function (a) { cmInst = a[0]; } }); });
    A.attach(base.add(0x10d9410), { onEnter: function () { b11 = null; b11open = false; } });
    A.attach(base.add(0xFBB4F8), { onEnter: function () { b11open = false; } });   // CutsceneSkipperPresenter.End
    A.attach(base.add(0xE75D40), { onEnter: function (a) {
      if (b11busy || a[1].toInt32() !== 4) return;
      b11 = { vm: a[0], key: int64(a[2].toString()), result: int64(a[3].toString()), at: Date.now(), used: false, tapped: false };
      // the vote closed while this device's intro was already up (the host's skip came in during it): if the game hasn't
      // ended the intro itself 700 ms later, skip it here (before, this case needed a tap)
      if (b11open) { var d0 = b11; setTimeout(function () { if (b11open && b11 === d0) b11go("vote closed during this device's intro"); }, 700); }
    } });
    var b11go = function (why) {
      var R = globalThis.ffecR;
      if (!b11 || b11.used || Date.now() - b11.at > 60000 || !R || !feat('coopskiplate', true)) return;
      b11.used = true;
      var d = b11;
      R.onMain(function () {
        var ids = roomUids(); if (!ids || ids.length < 2) return;
        b11busy = true;
        try { vStart(d.vm, 4, d.key, 0, NULL); vFinish(d.vm, 4, d.key, d.result, NULL); if (cmInst) cmStop(cmInst, NULL); clog('B11: intro skipped here too (' + why + ': the skip vote had closed ' + (Date.now() - d.at) + ' ms earlier' + (cmInst ? ', intro cutscene stopped)' : ', ! no cutscene to stop)')); }
        catch (e) { clog('B11: ! ' + e); }
        b11busy = false;
      });
    };
    A.attach(base.add(0xFBB4E8), { onEnter: function () { b11open = true; if (b11 && !b11.used) setTimeout(function () { b11go('intro began late'); }, 700); } });
    A.attach(base.add(0xFBB9EC), { onLeave: function () { if (b11 && b11.used && !b11.tapped) { b11.tapped = true; b11.used = false; } b11go('skip tapped late'); } });
    clog('B11 armed (late guest still skips the intro)');
  } catch (e) { clog('B11: ! late-skip hooks failed: ' + e); }

  // ================= B12 — co-op timing trace =================
  // 11-18: a guest's attack animation came ~2 s after its target had died (iPad host, phone guest). In a co-op fight,
  // host or guest, every command this device runs (CommandEntity.Invoke 0xd3f1c0) is logged with its number
  // (ExecuteNumber @0x48), type, owner (OwnerId @0x20, character unique id) and player (BattleUserId @0x28), and every
  // player input as it is queued (RequestIndex @0x44 >= 0; CommandManager.Add 0xD256E4, AddSendingCommandEntityLocal
  // 0xD25914, AddReserveEntitiesLocal 0xD25A10). Same lines as Android's trace, so the two timelines line up by number.
  // Sent as '[trace] ...' (not through clog's 400-line cap); at most 1500 a fight. Off unless "cooptrace": true.
  try {
    var trN = 0, trOn = false, trT0 = 0, trNames = {};
    var trName = function (e) { var k = e.readPointer(), ks = k.toString(); if (!trNames[ks]) { try { trNames[ks] = (k.add(0x10).readPointer().readUtf8String() || '?').replace(/CommandEntity$/, ''); } catch (x) { trNames[ks] = '?'; } } return trNames[ks]; };
    var trLine = function (what, e) {
      if (!trOn || trN >= 1500) return;
      trN++;
      try { send('[trace] ' + new Date().toISOString().substr(11, 12) + ' +' + (Date.now() - trT0) + ' ' + what + ' #' + e.add(0x48).readS32() + ' ' + trName(e) + ' owner ' + e.add(0x20).readS32() +
        ' user ' + e.add(0x28).readS64().toString().slice(-4) + ' req ' + e.add(0x44).readS32() + (trN === 1500 ? ' (no more this fight)' : '')); } catch (x) {}
    };
    A.attach(base.add(0x10d9410), { onEnter: function () {
      var o = nspObj(); trOn = !!o && o.add(O_MULTI).readU8() === 1 && feat('cooptrace', false); trN = 0; trT0 = Date.now();
      if (trOn) try { send('[trace] ' + new Date().toISOString().substr(11, 12) + ' fight start (' + (hostFight ? 'iPad hosts' : 'guest') + '); +ms from here, user = last 4 digits'); } catch (x) {}
    } });
    A.attach(base.add(0xd3f1c0), { onEnter: function (a) {
      if (!trOn) return;
      trLine('run', a[0]);
      if (trName(a[0]) === 'BattleEnd') setTimeout(function () { trOn = false; }, 3000);
    } });
    [[0xD256E4, 'Add'], [0xD25914, 'AddSendingCommandEntityLocal'], [0xD25A10, 'AddReserveEntitiesLocal']].forEach(function (x) {
      A.attach(base.add(x[0]), { onEnter: function (a) { if (trOn && !a[1].isNull() && a[1].add(0x44).readS32() >= 0) trLine('input ' + x[1], a[1]); } });
    });
    clog('B12 armed (co-op timing trace)');
  } catch (e) { clog('B12: ! trace hooks failed: ' + e); }

  // ================= B14 — the host's co-op fight runs at 1x =================
  // 11-18 trace: the host's ATB filled twice as fast as the guest's; the host's characters got 2.0 s of game time per real
  // second (AtbChargeModel.Update deltaTime). The host's fight is a local one, so it applies the player's saved battle
  // speed (x2) to the Event time layer (BattleSystem.ApplyBattleSpeedIndex 0xF139F8 -> TimeLayer.set_LocalTimeScale);
  // a server-run co-op fight has no speed and the guest runs at 1x. In a hosted co-op fight that speed is set back to 1x
  // with the game's own BattleSystem.ResetEventTime 0xF13A90. The saved speed setting itself is not changed.
  // "coophostspeed": true keeps the host's speed (and its button, B9).
  try {
    var resetEv = new NativeFunction(base.add(0xF13A90), 'void', [P, P]), nB14 = 0;
    A.attach(base.add(0xF139F8), {
      onEnter: function (a) { this.bs = a[0]; },
      onLeave: function () {
        try {
          if (!hostFight || feat('coophostspeed', false)) return;
          resetEv(this.bs, NULL);
          if (nB14++ < 6) clog('B14: battle speed kept at 1x (hosting a co-op fight)');
        } catch (e) { clog('B14: ! ' + e); }
      }
    });
    clog('B14 armed (host co-op fight at 1x)');
  } catch (e) { clog('B14: ! speed hook failed: ' + e); }

  clog('ready (A + B1 + B3 + B4 + B5 + B6 + B7 + B9 + B10 + B11 + B12 + B14: full co-op fight, results, host retry, no host speed button, guest stance, late intro skip, trace (off by default), host at 1x)');
})();
