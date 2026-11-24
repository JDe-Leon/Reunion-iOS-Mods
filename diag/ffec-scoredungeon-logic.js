/* ffec-score-dungeon: dungeon-ranking (AnotherDungeon "score dungeon") fights run on the device, not a battle server.
 * On iOS the per-encounter dungeon fight posts POST /api/pvt/room/solo/create (a battle-server room); our private servers
 * have no battle server and refuse it (HTTP 400) -> "Under maintenance" (same wall co-op / Max Damage Challenge hit).
 * This is the iOS equivalent of Reunion's PC "scoreboss" branch flip (ffec-core.js): make the score-dungeon fight take
 * the LOCAL path instead of the battle-server room path.
 *
 * ENTRY. In DungeonSceneBehaviour.SetupBattleAsync (<SetupBattleAsync>d__1.MoveNext @0xC35B88) the game dispatches on
 * DungeonType; for ScoreDungeon(3) it writes usesBattleServer (the battle-server room) via the sole strb#0x42 in the
 * method (@MoveNext+0x9d0), guarded by:
 *     +0x9c0  cmp  w9, #3           ; DungeonType == 3 (ScoreDungeon)?
 *     +0x9c4  b.ne #0xC36560        ; != 3 -> generic / LOCAL path
 *     +0x9d0  strb w9, [x8, #0x42]  ; == 3 -> usesBattleServer -> battle-server room (room/solo/create -> 400)
 * We scan MoveNext for `cmp w?,#3` followed within 6 insns by `strb w?,[x?,#0x42]` (mirrors the Android fix), hook that
 * cmp, and for a ScoreDungeon fight (reg==3) force the register != 3 so b.ne is taken -> the local path; the game's own
 * on-device battle setup then runs. Only ScoreDungeon fights are affected (other types already take b.ne). Score
 * submission is handled by the END redirect below. (An earlier version hooked a hardcoded 0xC366E0 `cmp w8,#1` - the
 * wrong branch; it never fired, so fights stayed "Under maintenance". Re-derived 11-24 by disassembling MoveNext on-device.)
 *
 * END (carry-over + real scores): ScoreDungeon's BattleEndAsync ends every fight as if the battle server ran it - it
 * reads the party's HP/Limit/ATB/gauge back from battle_info (server-only -> party RESETS each fight) and copies the
 * reply's battle_input over the fight's own numbers (-> 0 scores). Crisis dungeons end in the client: keep the party
 * (carry-over between fights) and send the fight's own battle_input (real scores). Both behaviours derive from
 * DungeonTypeAnotherBehaviourBase with the same BattleEndAsync signature + vtable slot 42, and Crisis uses only base
 * fields, so we redirect DungeonTypeScoreDungeonBehaviour.BattleEndAsync (0xAC7738) -> DungeonTypeCrisisBehaviour's
 * (0xAB9A98). Crisis tags the outgoing PvtAnotherBattleEnd request dungeonType = Crisis(2); for a redirected
 * ScoreDungeon fight force it to ScoreDungeon(3) (PostPvtAnotherBattleEndRequest @0x58) so the server files it under
 * Dungeon Ranking. We detect a ScoreDungeon fight by the behaviour class at Crisis's entry. Mirrors Android's
 * score_dungeon.js part 2 and PC's ffec-dungeon-keep-party / scoreend. Not recoverable locally (battle-server only,
 * same as PC): the dungeon-clear bonuses and the final "super" boss's boosted value.
 *
 * Switch "scoredungeon" (on unless false), live for ENTRY. RVAs are for the current build (Unity 2021.3.58f1); a game
 * update invalidates them. Mid-function attach: if a future build moves the branch, re-derive 0xC366E0 from the dump + disasm. */
(function scoredungeon() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(scoredungeon, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, A = globalThis.HOOK || Interceptor, P = 'pointer';
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), P, [P]); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-scoredungeon.log', nlog = 0;
  function dlog(s) { if (nlog++ > 200) return; try { send('[score-dungeon] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }
  function flag(k, d) { try { var j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); return j[k] !== undefined ? j[k] !== false : d; } catch (e) { return d; } }
  var ON = flag('scoredungeon', true);
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (k === 'scoredungeon' && v !== ON) { ON = v; dlog('scoredungeon -> ' + v); } };

  // SetupBattleAsync's DungeonType dispatch. In <SetupBattleAsync>d__1.MoveNext (@0xC35B88) the game compares the
  // DungeonType to 3 (ScoreDungeon) and, when ==3, writes usesBattleServer via `strb w?,[x?,#0x42]` -> the battle-server
  // room (room/solo/create -> 400 -> "Under maintenance"). Mirror Android: scan for `cmp w?,#3` followed within 6 insns
  // by `strb w?,[x?,#0x42]` (the sole strb#0x42 in the method, @MoveNext+0x9d0), hook the cmp, and for a ScoreDungeon
  // fight (reg==3) force the register != 3 so b.ne is taken -> the generic local path. (The old hardcoded 0xC366E0
  // `cmp w8,#1` was the wrong branch and never fired; re-derived 11-24 by disassembling MoveNext on-device.)
  var MN = 0xC35B88, nForced = 0, found = null;
  try {
    var p = base.add(MN), off = 0, cap = 0xc00;
    while (off < cap && !found) {
      var insn; try { insn = Instruction.parse(p); } catch (e) { break; }
      if (insn.mnemonic === 'cmp' && /\bw\d+, #(0x)?3\b/.test(insn.opStr || '')) {
        var reg = (insn.opStr.match(/^(w\d+)/) || [])[1];
        var q = p.add(insn.size), ok = false;   // p = base + MN + off (next insn after the cmp)
        for (var i = 0; i < 6; i++) { var n2; try { n2 = Instruction.parse(q); } catch (e) { break; }
          if (n2.mnemonic === 'strb' && /#(0x)?42\]/.test(n2.opStr || '')) { ok = true; break; } q = q.add(n2.size); }
        if (ok && reg) found = { off: off, reg: reg, xreg: 'x' + reg.slice(1) };
      }
      off += insn.size; p = p.add(insn.size);
    }
    if (!found) { dlog('! entry branch (cmp w?,#3 -> strb [,#0x42]) not found in MoveNext'); }
    else {
      dlog('entry branch @ MoveNext+0x' + found.off.toString(16) + ' (DungeonType in ' + found.reg + ')');
      A.attach(base.add(MN + found.off), { onEnter: function () {
        if (!ON) return;
        try { if (this.context[found.xreg].toUInt32() === 3) { this.context[found.xreg] = ptr(0); if (nForced++ < 8) dlog('ScoreDungeon fight -> local (DungeonType ' + found.reg + ' forced != 3)'); } }
        catch (e) { if (nForced++ < 3) dlog('! force ' + found.reg + ': ' + e); }
      } });
      dlog('ready (on=' + ON + '): entry forced to the local path @ MoveNext+0x' + found.off.toString(16));
    }
  } catch (e) { dlog('! entry setup: ' + (e.stack || e)); }

  // ---- END. Redirect SD.BattleEndAsync -> CR.BattleEndAsync so the party carries over and the fight's own battle_input
  // (real scores) is sent, then force the outgoing request's dungeonType to 3 (ScoreDungeon) for Dungeon Ranking.
  // Installed once when scoredungeon is on at load (the redirect is a permanent swap, like Android's Interceptor.replace).
  if (ON) {
    var SD_END = 0xAC7738, CR_END = 0xAB9A98, PAE_REQ = 0x9397E8;   // dump.cs stubs (Unity 2021.3.58f1)
    var isSD = false, nFlag = 0, nFix = 0;
    try {
      // flag: at Crisis's BattleEndAsync entry, is `this` actually a ScoreDungeon behaviour (redirected)?
      A.attach(base.add(CR_END), { onEnter: function (a) {
        try { var nm = a[0].readPointer().add(0x10).readPointer().readUtf8String();   // Il2CppObject.klass@0x0 -> Il2CppClass.name@0x10
              isSD = (nm === 'DungeonTypeScoreDungeonBehaviour');
              if (nFlag++ < 4) dlog('BattleEndAsync this=' + nm + ' -> ScoreDungeon=' + isSD); }
        catch (e) { isSD = false; }
      } });
      // force dungeonType=3 on the outgoing another/battle/end request for ScoreDungeon fights
      A.attach(base.add(PAE_REQ), { onEnter: function (a) {
        try {
          if (!isSD) return;
          var req = a[0].add(0x80).readPointer();        // PvtAnotherBattleEnd.RequestParameter@0x80 (PostPvtAnotherBattleEndRequest)
          if (req.isNull()) return;
          var was = req.add(0x58).readS32();             // dungeonType_@0x58
          req.add(0x58).writeS32(3);                     // ScoreDungeon -> files under Dungeon Ranking
          if (nFix++ < 6) dlog('outgoing another/battle/end dungeonType ' + was + ' -> 3 (ScoreDungeon)');
        } catch (e) { if (nFix++ < 3) dlog('! dungeonType fix: ' + e); }
      } });
      // redirect SD.BattleEndAsync -> CR.BattleEndAsync (mirrors PC's jmp / Android's Interceptor.replace)
      A.replace(base.add(SD_END), base.add(CR_END));
      dlog('ready (on): SD.BattleEndAsync @0x' + SD_END.toString(16) + ' -> CR @0x' + CR_END.toString(16) + ' (carry-over + real battle_input + dungeonType 3)');
    } catch (e) { dlog('! END setup: ' + (e.stack || e)); }
  }
})();
