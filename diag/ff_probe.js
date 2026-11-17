'use strict';
/* First Frida script: confirm we attached, show module bases, catch any exit live. */
function bt(ctx){
  return Thread.backtrace(ctx, Backtracer.ACCURATE).map(function(a){
    var s; try { s = DebugSymbol.fromAddress(a); } catch(e){ s = null; }
    return '    ' + a + (s ? ('  ' + s.moduleName + '!' + (s.name || '?')) : '');
  }).join('\n');
}
console.log('[probe] ATTACHED  pid=' + Process.id + '  arch=' + Process.arch + '  platform=' + Process.platform);
Process.enumerateModules().forEach(function(m){
  if (/FF7EC|UnityFramework|FridaGadget|gadget/i.test(m.name))
    console.log('[mod] ' + m.name + '  base=' + m.base + '  size=0x' + m.size.toString(16));
});
['exit','_exit','_Exit','abort','__exit'].forEach(function(n){
  var p = Module.findExportByName(null, n);
  if (p) {
    Interceptor.attach(p, { onEnter: function(a){
      console.log('\n>>> ' + n + '  arg0=' + a[0] + '  tid=' + this.threadId);
      console.log(bt(this.context));
    }});
    console.log('[hook] ' + n + ' @ ' + p);
  }
});
console.log('[probe] ready — resume the app and watch for >>> exit lines');
