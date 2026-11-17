/* ffec-coophost (iOS port of Android handoff section 6.3 / max_damage.js parts 8 + 10, and Reunion's PC ffec-co-op.js).
 * STEP 1 - room card + fighter. Right after the game tells the hub its party (BattleHubClient.UpdateParty), send:
 *   - the room card: the party's first PartyCharacterInfo as OverwriteRoomCharacter (method id 230109460)
 *   - the fighter: a PartyEquipSettingInfo {battleUserId, BattleCharacterInfo[] from BattleWork.CreateBattleCharacterInfo}
 *     as UpdateDebugInfo (method id -1267541849)
 * Reunion's hub needs both: without the host's card a guest's ConnectSession fails with an Internal error.
 * The iOS hub client has neither method, so both go through MagicOnion's generic
 * StreamingHubClientBase.WriteMessageWithResponseAsync<TRequest, Nil>, made at runtime with .NET reflection
 * (Type.GetMethod + RuntimeMethodInfo.MakeGenericMethod; RuntimeMethodInfo.mhandle @0x10 = the Il2CppMethodInfo*).
 * Shared AOT code <object,object,object,Nil> exists for it. Work runs on the main thread (PerformUpdate pump). */
(function coophost() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(coophost, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, A = globalThis.HOOK || Interceptor, P = 'pointer';
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), P, [P]); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var LG = getenv('HOME') + '/Documents/ffec/ffec-coop.log', nlog = 0;
  function clog(s) { if (nlog++ > 400) return; try { send('[co-op host] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' [host] ' + s + '\n'); f.close(); } catch (e) {} }
  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
  var TABLE = base.add(0xc2924e8).readPointer();
  function klassOf(idx) { return TABLE.add(idx * 8).readPointer(); }

  // --- game + runtime calls (RVAs from il2cppdumper dump.cs) ---
  var F = {
    charToStr: nf(0x74B9BA0, P, [P, P]),                 // System.Char.ToString (this = char*)
    concat: nf(0x73BF718, P, [P, P, P]),                 // String.Concat(string, string)
    typeGetType: nf(0x755BBBC, P, [P, P]),               // static Type.GetType(string)
    getType: nf(0x75851BC, P, [P, P]),                   // Object.GetType()
    getMethod: nf(0x755AB34, P, [P, P, 'int', P]),       // Type.GetMethod(string, BindingFlags)
    makeGeneric: nf(0x74767B8, P, [P, P, P]),            // RuntimeMethodInfo.MakeGenericMethod(Type[])
    arrNew: nf(0x756750C, P, [P, 'int', P]),             // static Array.CreateInstance(Type, int)
    newObj: nf(0x756B1A8, P, [P, P]),                    // static Activator.CreateInstance(Type)
    wmParty: nf(0x88C59C, P, [P]),                       // static WorkManager.get_Party
    wmBattle: nf(0x88CA5C, P, [P]),                      // static WorkManager.get_Battle
    getPartyInfo: nf(0x2172568, P, [P, 'int64', P]),     // PartyWork.GetPartyInfo(long)
    storeToInfo: nf(0x217F660, P, [P, P]),               // PartyWork.PartyStore.IPartyInfo.ToInfo()
    infoToInfo: nf(0x21814C0, P, [P, P]),                // PartyInfo.ToInfo()
    createBci: nf(0x237DFCC, P, [P, P, P]),              // BattleWork.CreateBattleCharacterInfo(IPartyCharacterInfo)
    proxyInst: nf(0xE77030, P, [P]),                     // static BattleServerProxy.get_Instance
    proxyUid: nf(0xE78044, 'int64', [P, P])              // BattleServerProxy.get_BattleUserId
  };
  var K_PARTYSTORE = 18209, K_PARTYINFO = 18219;
  var ID_UPDATE_DEBUG_INFO = -1267541849, ID_OVERWRITE_ROOM_CHARACTER = 230109460;

  function sstr(j) { var o = null; for (var i = 0; i < j.length; i++) { var c = Memory.alloc(2); c.writeU16(j.charCodeAt(i)); var one = F.charToStr(c, NULL); o = o ? F.concat(o, one, NULL) : one; } return o; }
  function arrLen(a) { return a.add(0x18).readU32(); }
  function arrAt(a, i) { return a.add(0x20 + i * 8).readPointer(); }
  function typeByName(n) { var t = F.typeGetType(sstr(n), NULL); if (t.isNull()) throw new Error('Type.GetType("' + n + '") = null'); return t; }

  // --- types (resolved once; System.Type objects live forever in the runtime's type cache) ---
  var T = null;
  function types() {
    if (T) return T;
    T = { type: typeByName('System.Type'), nil: typeByName('MessagePack.Nil, MessagePack'), pesi: typeByName('Command.Battle.PartyEquipSettingInfo, Assembly-CSharp') };
    clog('types ok: System.Type, MessagePack.Nil, PartyEquipSettingInfo');
    return T;
  }

  // --- the hub's generic writer, made for a request type (cached by the request Type pointer) ---
  var writers = {}, genDef = null;
  function writer(hub, reqType) {
    var key = reqType.toString(); if (writers[key]) return writers[key];
    var t = types();
    if (!genDef) {
      genDef = F.getMethod(F.getType(hub, NULL), sstr('WriteMessageWithResponseAsync'), 4 | 32, NULL);   // Instance | NonPublic
      if (genDef.isNull()) throw new Error('GetMethod(WriteMessageWithResponseAsync) = null');
    }
    var targs = F.arrNew(t.type, 2, NULL);
    targs.add(0x20).writePointer(reqType); targs.add(0x28).writePointer(t.nil);
    var rmi = F.makeGeneric(genDef, targs, NULL);
    if (rmi.isNull()) throw new Error('MakeGenericMethod = null');
    var mi = rmi.add(0x10).readPointer(), fp = mi.isNull() ? NULL : mi.readPointer();
    if (mi.isNull() || fp.isNull()) throw new Error('inflated writer has no code (mi ' + mi + ', fp ' + fp + ')');
    clog('writer made for request type ' + reqType + ': MethodInfo ' + mi + ', code UF+0x' + fp.sub(base).toString(16));
    return (writers[key] = { mi: mi, fn: new NativeFunction(fp, P, [P, 'int', P, P]) });
  }
  function hubSend(hub, id, reqType, value, label) {
    var w = writer(hub, reqType);
    var task = w.fn(hub, id, value, w.mi);
    clog(label + ' sent (method id ' + id + ', task ' + task + ')');
    if (globalThis.__ffecTaskWatch && !task.isNull()) globalThis.__ffecTaskWatch(task, label);
  }
  globalThis.__ffecHubSend = hubSend;

  // --- this player's party ---
  function partyCards(pid) {
    var store = F.getPartyInfo(F.wmParty(NULL), int64(pid), NULL);
    if (store.isNull()) throw new Error('party ' + pid + ' not found');
    var k = store.readPointer(), info;
    if (k.equals(klassOf(K_PARTYSTORE))) info = F.storeToInfo(store, NULL);
    else if (k.equals(klassOf(K_PARTYINFO))) info = F.infoToInfo(store, NULL);
    else throw new Error('party ' + pid + ': unexpected IPartyInfo class ' + k);
    var arr = info.add(0x48).readPointer(), out = [];                       // PartyInfo.partyCharacterInfos
    if (arr.isNull()) return out;
    for (var i = 0, n = arrLen(arr); i < n; i++) { var c = arrAt(arr, i); if (!c.isNull()) out.push(c); }
    return out;
  }
  function myUid() { var px = F.proxyInst(NULL); if (px.isNull()) throw new Error('no BattleServerProxy'); return F.proxyUid(px, NULL); }
  function fighter(uid, cards) {
    var bw = F.wmBattle(NULL), bcis = cards.map(function (c) { var b = F.createBci(bw, c, NULL); if (b.isNull()) throw new Error('CreateBattleCharacterInfo = null'); return b; });
    var arr = F.arrNew(F.getType(bcis[0], NULL), bcis.length, NULL);
    bcis.forEach(function (b, i) { arr.add(0x20 + i * 8).writePointer(b); });
    var info = F.newObj(types().pesi, NULL);
    info.add(0x10).writeS64(uid); info.add(0x18).writePointer(arr);           // battleUserId, battleCharacterInfoList
    return info;
  }

  // --- main-thread queue ---
  var Q = [];
  A.attach(base.add(0x7149f60), { onEnter: function () {                    // CanvasUpdateRegistry.PerformUpdate
    while (Q.length) { var job = Q.shift(); try { job(); } catch (e) { clog('! job: ' + e); } }
  } });

  A.attach(base.add(0xE9929C), {                                            // BattleHubClient.UpdateParty(long partyId)
    onEnter: function (a) { this.hub = a[0]; this.pid = a[1].toString(); },
    onLeave: function () {
      var hub = this.hub, pid = this.pid;
      Q.push(function () {
        var step = 'party';
        try {
          var cs = partyCards(pid);
          if (!cs.length) { clog('! party ' + pid + ' has no characters'); return; }
          step = 'room card'; hubSend(hub, ID_OVERWRITE_ROOM_CHARACTER, F.getType(cs[0], NULL), cs[0], 'room card (party ' + pid + ')');
          step = 'battle user id'; var uid = myUid();
          step = 'fighter'; var info = fighter(uid, cs);
          step = 'fighter send'; hubSend(hub, ID_UPDATE_DEBUG_INFO, types().pesi, info, 'fighter (battle user ' + uid.toString() + ', ' + cs.length + ' character(s))');
        } catch (e) { clog('! UpdateParty follow-up failed at [' + step + ']: ' + e); }
      });
    }
  });
  clog('ready (step 1: room card + fighter after UpdateParty)');
})();
