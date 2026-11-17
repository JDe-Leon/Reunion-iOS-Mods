/* ffec-max-damage (iOS port of the Android/Reunion mod, ffec-mods.js ~6047-6200, steps 1-5): the Max Damage Challenge
 * (and other solo fights the game sends to a battle server) fought on the device. Our servers have no battle server:
 * the game asks for a solo room, the server refuses, the game shows "Under maintenance". So:
 *  1. SoloPartySelectScreenParameter.Create(IDamageChallengeBattleInfo): <UsesBattleServer> (+0x9c) -> false
 *  2. SoloPartySelectScreenPresenter.ConnectBattleServerAsync(ct, battleType, partyId, stamina, targetId): not run - a
 *     finished UniTask (null source) handed back
 *  3. BattleSceneBehaviour.OnBeginExecute: NextSetupParameter (static) isMulti (+0x40) / usesBattleServer (+0x42) -> false
 *  4. BattleSystem.Setup: withLogic 1, isMulti 0, usesBattleServer 0 (the fight's logic runs here)
 *  5. the fight's total damage (TotalDamageScoreModel) goes to the server in the end request's battle id:
 *     id + (score << 20), which the private servers decode.
 * The battle-server certificate / co-op parts of the Android file (6-10) are not ported. Switch "maxdamage" (on unless
 * false), live. Assembled BEFORE ffec-turbo-logic.js so its Setup hook (step 4) runs before turbo's solo check. */
(function maxdamage() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(maxdamage, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base;
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-maxdamage.log';
  var nlog = 0;
  function dlog(s) { if (nlog++ > 200) return; try { send('[max-damage] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }
  function flag(k, d) { try { var j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); return j[k] !== undefined ? j[k] !== false : d; } catch (e) { return d; } }
  var ON = flag('maxdamage', true);
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (k === 'maxdamage' && v !== ON) { ON = v; dlog('maxdamage -> ' + v); } };
  var A = globalThis.HOOK || Interceptor;
  var SHIFT = 20, DC_TYPE = 15;
  var O = { partyUbs: 0x9c, multi: 0x40, ubs: 0x42, dcId: 0x110, reqId: 0x18, staticFields: 0xb8 };
  var BSB_IDX = 16105;
  var dcLocal = false, dcFight = false, srvSolo = false, total = 0;

  // NextSetupParameter: BattleSceneBehaviour's static field 0 (klass->static_fields @0xb8)
  function param() {
    try {
      var k = base.add(0xc2924e8).readPointer().add(BSB_IDX * 8).readPointer(); if (k.isNull()) return null;
      var sf = k.add(O.staticFields).readPointer(); if (sf.isNull()) return null;
      var p = sf.readPointer(); return p.isNull() ? null : p;
    } catch (e) { return null; }
  }
  function dcId(p) { if (!p) return 0; try { var v = p.add(O.dcId).readS64().toNumber(); return v >= 1 && v <= 1e5 ? v : 0; } catch (e) { return 0; } }

  // 1. the party screen's parameter for a Max Damage fight
  A.attach(base.add(0x1dd2bd8), { onLeave: function (r) {
    if (r.isNull() || !ON) return;
    try { r.add(O.partyUbs).writeU8(0); dlog('Max Damage party screen: UsesBattleServer -> false'); } catch (e) { dlog('! party: ' + e); }
  } });

  // 2. the battle server connection: not made, a finished task returned (UniTask {source, token}: x0/x1)
  var cbAddr = base.add(0x1db783c), RET = ['pointer', 'pointer'], ARGS = ['pointer', 'pointer', 'int', 'int64', 'int', 'int64', 'pointer'];
  var cbOrig = new NativeFunction(cbAddr, RET, ARGS);
  A.replace(cbAddr, new NativeCallback(function (self, ct, type, party, stamina, target, mi) {
    if (ON) {
      dcLocal = true; srvSolo = type !== DC_TYPE;
      dlog('battle server skipped (type ' + type + ', target ' + target + '): fought on the device');
      return [NULL, NULL];
    }
    return cbOrig(self, ct, type, party, stamina, target, mi);
  }, RET, ARGS));

  // 3. the battle scene's setup parameter
  A.attach(base.add(0x10d9410), { onEnter: function () {                                                   // BattleSceneBehaviour.OnBeginExecute
    try {
      var p = param(); if (!p || !ON) return;
      var was = 'isMulti=' + p.add(O.multi).readU8() + ' usesBattleServer=' + p.add(O.ubs).readU8(), id = dcId(p);
      if (!id) {
        if (srvSolo) { p.add(O.multi).writeU8(0); p.add(O.ubs).writeU8(0); srvSolo = false; dlog('scene for a battle-server solo fight (' + was + ') -> both off'); }
        return;
      }
      p.add(O.multi).writeU8(0); p.add(O.ubs).writeU8(0);
      dcLocal = true; dcFight = true; total = 0;
      dlog('scene for Max Damage battle ' + id + ' (' + was + ') -> both off');
    } catch (e) { dlog('! scene: ' + e); }
  } });

  // 4. the fight's logic on the device: BattleSystem.Setup(withLogic, isMulti, usesBattleServer, ...)
  A.attach(base.add(0xf0a58c), { onEnter: function (a) {
    globalThis.ffecLocalFight = null;
    if (!ON) return;
    if (!dcLocal) {
      var id = dcId(param()); if (!id) return;
      dcFight = true; total = 0; dlog('Setup for Max Damage battle ' + id + ' without a fresh start (Retry)');
    }
    dcLocal = false;
    a[1] = ptr(1); a[2] = ptr(0); a[3] = ptr(0);
    globalThis.ffecLocalFight = a[0];                 // this fight runs on the device: the skips count it as solo
    dlog('BattleSystem.Setup -> withLogic=1 isMulti=0 usesBattleServer=0');
  } });

  // 5. the score: highest total seen in the fight, sent in the end request's id
  var readT = new NativeFunction(base.add(0xe70004), 'int', ['pointer', 'pointer']), firstAdd = true;
  A.attach(base.add(0xe70604), { onEnter: function (a) { this.s = a[0]; }, onLeave: function () {         // TotalDamageScoreModel.AddTotalDamage
    if (!dcFight) return;
    try { var v = readT(this.s, NULL); if (v > total) total = v; } catch (e) {}
    if (firstAdd) { firstAdd = false; dlog('AddTotalDamage in a Max Damage fight: total ' + total); }
  } });
  [['CalculateSize', 0x2bf16f0], ['WriteTo', 0x2bf1668]].forEach(function (x) {                             // PostPvtDamageChallengeBattleEndRequest
    A.attach(base.add(x[1]), { onEnter: function (a) {
      if (!dcFight) return;
      var f = a[0].add(O.reqId), id = f.readS64();
      dcFight = false;
      if (id.compare(int64(0)) <= 0 || id.compare(int64(1 << SHIFT)) >= 0) { dlog('end request id ' + id + ' out of range: score not attached'); return; }
      if (total <= 0) { dlog('end request for battle ' + id + ': no total damage seen, sent as is'); return; }
      var sent = id.add(int64(total).shl(SHIFT));
      f.writeS64(sent);
      dlog('damage challenge end: battle ' + id + ' score ' + total + ' -> id ' + sent + ' (' + x[0] + ')');
    } });
  });
  dlog('ready (on=' + ON + ')');
})();
