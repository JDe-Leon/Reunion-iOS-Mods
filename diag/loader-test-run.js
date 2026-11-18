(function () {
  var t = function (s) { try { send('[loader-test] ' + s); } catch (e) {} };
  var home = (function () { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); return g(Memory.allocUtf8String('HOME')).readUtf8String(); } catch (e) { return null; } })();
  var dir = home + '/Library/ffec-upd-test';
  try { new NativeFunction(Module.findGlobalExportByName('mkdir'), 'int', ['pointer', 'int'])(Memory.allocUtf8String(dir), 0x1ff); } catch (e) {}
  t('ios key (expect "server names no iOS script")'); globalThis.__ffecUpdateCheck({ verbose: true });
  setTimeout(function () { t('android key into ' + dir + ' (expect a download + hash match)'); globalThis.__ffecUpdateCheck({ key: 'android', dir: dir, verbose: true }); }, 4000);
  setTimeout(function () { t('android again (expect "already here")'); globalThis.__ffecUpdateCheck({ key: 'android', dir: dir, verbose: true }); }, 20000);
  setTimeout(function () {
    try { var lg = File.readAllText(home + '/Documents/ffec/ffec-update.log').split('\n'); t('update.log tail:\n' + lg.slice(-6).join('\n')); } catch (e) { t('log read: ' + e); }
    try { t('test dir: script ' + File.readAllBytes(dir + '/ffec-mods.js').byteLength + ' bytes, sha ' + File.readAllText(dir + '/ffec-mods.sha256').substr(0, 16)); } catch (e) { t('test dir: ' + e); }
  }, 30000);
})();
