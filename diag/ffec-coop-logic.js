/* ffec-coop (iOS port of the Android co-op support, Android handoff section 6; ffec-mods.js max_damage.js parts 6/9/10).
 * Part 1 - battle-server certificates: the game's battle-server connections go through YetAnotherHttpHandler's Rust TLS
 * library (statically linked into UnityFramework on iOS) and trust only the game's own built-in root. Reunion's battle
 * servers (*.example.invalid) use a private "FF7EC Reunion Coop CA" the client doesn't have, so - as Reunion's PC co-op
 * mod and the Android build do - the certificate check is switched off for those hosts only:
 *   - the host is noted at BattleServerProxy.JoinRoomAsync(ct, host, port, ...)
 *   - native yaha_client_config_skip_certificate_verification(ctx, val) (UF+0x86daedc): val forced to true
 *   - native yaha_build_client(ctx) (UF+0x86db310): skip(ctx, true) made first if the game never asked
 * Always on for *.example.invalid (no switch), as on Android. */
(function coop() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(coop, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, A = globalThis.HOOK || Interceptor;
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', LG = GD + '/ffec-coop.log';
  var nlog = 0;
  function clog(s) { if (nlog++ > 300) return; try { send('[co-op] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }
  function rs(p) { try { if (p.isNull()) return ''; var n = p.add(0x10).readS32(); return n > 0 && n < 600 ? p.add(0x14).readUtf16String(n) : ''; } catch (e) { return ''; } }
  function reunionHost() { return /(^|[.])example[.]com$/i.test(globalThis.__ffecBattleHost || ''); }

  A.attach(base.add(0xe7871c), { onEnter: function (a) {                                                   // BattleServerProxy.JoinRoomAsync
    globalThis.__ffecBattleHost = rs(a[2]);
    clog('battle server: joining ' + globalThis.__ffecBattleHost + ':' + a[3].toInt32() + (reunionHost() ? ' (Reunion: certificate check off)' : ''));
  } });
  var skipF = new NativeFunction(base.add(0x86daedc), 'void', ['pointer', 'bool']), skipped = {}, said = 0;
  A.attach(base.add(0x86daedc), { onEnter: function (a) {                                                  // yaha_client_config_skip_certificate_verification
    if (!reunionHost()) return;
    a[1] = ptr(1); skipped[a[0].toString()] = true;
    if (said++ < 4) clog('certificate check off (game call) for ' + globalThis.__ffecBattleHost);
  } });
  A.attach(base.add(0x86db310), { onEnter: function (a) {                                                  // yaha_build_client
    if (!reunionHost()) return;
    var k = a[0].toString(); if (skipped[k]) return;
    try { skipF(a[0], 1); skipped[k] = true; if (said++ < 4) clog('certificate check off (at client build) for ' + globalThis.__ffecBattleHost); } catch (e) { clog('! skip at build: ' + e); }
  } });
  clog('ready (battle-server certificate rule for *.example.invalid)');
})();
