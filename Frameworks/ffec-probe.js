'use strict';
/* iOS primitive PROBE — proves the three primitives the stripped-export adapter will rest on, and
 * EMPIRICALLY discovers the il2cpp struct offsets (Il2CppClass.name/namespace, MethodInfo.klass/name)
 * for this exact build, without the frida-il2cpp-bridge (which can't bootstrap: the il2cpp C API is
 * stripped). Raw Frida only. Test subject = System.String / System.Object (always loaded early).
 * Addresses are UnityFramework RVAs from Il2CppInspector's addressMap (module.base + RVA at runtime).
 * Log: $HOME/Documents/ffec/ffec-probe.log */
(function () {
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME ? HOME + '/Documents/ffec' : '/tmp';
  try { var mk = new NativeFunction(Module.findGlobalExportByName('mkdir'), 'int', ['pointer', 'int']); mk(Memory.allocUtf8String(HOME + '/Documents'), 0x1ff); mk(Memory.allocUtf8String(GD), 0x1ff); } catch (e) {}
  var LOG = GD + '/ffec-probe.log';
  function log(s) { try { var f = new File(LOG, 'a'); f.write(s + '\n'); f.close(); } catch (e) {} }
  log('\n=== ffec iOS primitive probe @' + Date.now() + ' ===');

  // RVAs (UnityFramework preferred base 0) from ffec-ios-meta.json addressMap:
  var VA = {
    strTypeInfo: 0x0BD84268,    // System.String  TypeInfo global (holds Il2CppClass* after init)
    objTypeInfo: 0x0BD7D4A0,    // System.Object  TypeInfo global
    strMethodMI: 0x0BE52BB8,    // String.Compare(String,String,StringComparison)  MethodInfo*
    hookCode:    0x073CC5E0     // String.StartsWith(String)  code  (hook-by-VA test)
  };
  var EXP = { name: 'String', ns: 'System', method: 'Compare' };

  function scanPtrToStr(obj, span, want) {    // offset whose pointer field -> ASCII == want
    for (var o = 0; o < span; o += 8) {
      var p; try { p = obj.add(o).readPointer(); } catch (e) { continue; }
      if (p.isNull() || p.compare(ptr('0x1000')) < 0) continue;
      var s = null; try { s = p.readUtf8String(want.length + 1); } catch (e) {}
      if (s === want) return o;
    }
    return -1;
  }

  function run() {
    var m = Process.findModuleByName('UnityFramework');
    if (!m) { log('UnityFramework not loaded yet'); return false; }
    var base = m.base;
    var strClass = base.add(VA.strTypeInfo).readPointer();
    if (strClass.isNull()) { log('String class not initialized yet (TypeInfo global NULL), retry'); return false; }
    log('UnityFramework base=' + base);
    log('P1 String Il2CppClass* = ' + strClass);

    // P1: discover Il2CppClass.name / .namespace offsets
    var nameOff = scanPtrToStr(strClass, 0x140, EXP.name);
    var nsOff   = scanPtrToStr(strClass, 0x140, EXP.ns);
    log('P1 RESULT  Il2CppClass.name off=0x' + nameOff.toString(16) + '  namespace off=0x' + nsOff.toString(16));

    // P2: discover MethodInfo.klass / .name offsets (MethodInfo of a String method -> klass == strClass)
    var mi = base.add(VA.strMethodMI);
    var klassOff = -1;
    for (var o = 0; o < 0x60; o += 8) { var p; try { p = mi.add(o).readPointer(); } catch (e) { continue; } if (p.equals(strClass)) { klassOff = o; break; } }
    var mNameOff = scanPtrToStr(mi, 0x60, EXP.method);
    log('P2 RESULT  MethodInfo.klass off=0x' + klassOff.toString(16) + '  name off=0x' + mNameOff.toString(16));
    if (klassOff >= 0 && nameOff >= 0) {
      try {
        var k = mi.add(klassOff).readPointer();
        var nm = k.add(nameOff).readPointer().readUtf8String();
        log('P2 CROSSCHECK  MethodInfo->klass->name = "' + nm + '"  (expect ' + EXP.name + ') => ' + (nm === EXP.name ? 'PASS' : 'FAIL'));
      } catch (e) { log('P2 crosscheck threw ' + e); }
    }

    // P3: hook a method by VA, confirm it fires, then detach (avoid lingering overhead on a hot method)
    try {
      var hookAddr = base.add(VA.hookCode);
      var fired = 0, listener = Interceptor.attach(hookAddr, { onEnter: function () { if (fired++ === 0) log('P3 HOOK FIRED @' + hookAddr + ' (VA 0x' + VA.hookCode.toString(16) + ')'); } });
      log('P3 Interceptor.attach installed @' + hookAddr);
      setTimeout(function () { try { listener.detach(); } catch (e) {} log('P3 fired count in 10s = ' + fired + ' (detached)'); }, 10000);
    } catch (e) { log('P3 attach threw ' + e); }

    log('=== PROBE SUMMARY  nameOff=0x' + nameOff.toString(16) + ' nsOff=0x' + nsOff.toString(16) + ' klassOff=0x' + klassOff.toString(16) + ' mNameOff=0x' + mNameOff.toString(16) + ' ===');
    return true;
  }

  var tries = 0;
  (function poll() { try { if (run()) return; } catch (e) { log('run threw ' + (e && e.stack || e)); } if (++tries < 90) setTimeout(poll, 1000); else log('gave up waiting for il2cpp'); })();
})();
