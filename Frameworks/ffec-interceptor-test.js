'use strict';
/* Build 3: PRISTINE UnityFramework (no __text NOPs) + Frida boot-check defeat -- tests whether the __text
 * patches were the 32s monitor's trigger. On pristine UF the two boot checks now RUN (#1 bl @0xacd0b0c ->
 * re-sign exit; #2 blr @0x887bbdc -> exit chain), both ending in exit(), so we block the exit family.
 * We also keep the catch+park exception handler as a fallback for the 32s monitor.
 * READ: if it boots AND there are NO [EXC] lines / no kill-audio -> the __text hash WAS the trigger and
 * pristine UF is a clean, collateral-free defeat. If [EXC] still fire -> it's detecting the gadget/Frida.
 * Logs Documents/ffjit3.log. */
function homeDir(){try{var g=new NativeFunction(Module.findGlobalExportByName('getenv'),'pointer',['pointer']);var h=g(Memory.allocUtf8String('HOME'));if(!h.isNull()){var s=h.readUtf8String();if(s)return s;}}catch(e){}return null;}
var H=homeDir(),LOG=(H?H+'/Documents/ffjit3.log':'/tmp/ffjit3.log');
function log(s){try{var f=new File(LOG,'a');f.write(s+'\n');f.close();}catch(e){}}

var UF=Process.findModuleByName('UnityFramework');
var t0=Date.now();
log('\n=== ffec build3 (pristine-UF + exit-block + catch-park) @'+Date.now()+' UF='+(UF?UF.base:'null')+' frida='+Frida.version+' ===');

/* (A) block the exit family -> defeats boot check #1 and #2 (both terminate via exit) */
var exitBlocked=0;
[['exit',['int']],['_exit',['int']],['_Exit',['int']],['abort',[]]].forEach(function(e){
  try{ var p=Module.findGlobalExportByName(e[0]);
    if(p) Interceptor.replace(p,new NativeCallback(function(){ if(exitBlocked<32){exitBlocked++; log('[exit-block] '+e[0]+' @+'+((Date.now()-t0)/1000).toFixed(1)+'s');} },'void',e[1]));
  }catch(err){ log('exit-block '+e[0]+' err '+err); }
});
log('[boot] exit family blocked');

/* (B) fallback: catch the 32s monitor kill and park the faulting thread in JIT-executable wfe spin */
var spin=null;
try{ spin=new NativeCallback(function(){},'void',[]); Memory.patchCode(spin,8,function(code){ code.writeU32(0xd503205f); code.add(4).writeU32(0x17ffffff); }); }
catch(e){ log('spin-stub threw '+e); }
var parked=0;
Process.setExceptionHandler(function(d){
  try{ var c=d.context; if(parked<32) log('[EXC#'+(parked+1)+'] type='+d.type+' pc='+(c.pc?c.pc:'0')+' @+'+((Date.now()-t0)/1000).toFixed(1)+'s'); if(spin){ c.pc=spin; parked++; return true; } return false; }
  catch(e){ log('[EXC] handler err '+e); return false; }
});
log('[ready 3] catch-park installed; spin='+spin);

setInterval(function(){ log('[alive] +'+((Date.now()-t0)/1000).toFixed(1)+'s exitBlk='+exitBlocked+' parked='+parked); }, 3000);
