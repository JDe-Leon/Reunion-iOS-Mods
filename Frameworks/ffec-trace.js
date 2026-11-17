'use strict';
/* ffec-trace.js -- scoping probe. The trace wrapper does NOT suspend the monitor, so it RUNS. This script
 * (1) installs a catch-park (survive any kill via Process.setExceptionHandler -> wfe-spin stub), and
 * (2) NOPs the monitor's kill call at UF+0xac6efac (the `blr x8` -> UF+0xaadebb4 kill), then heartbeats.
 * READ: if [alive] continues past 32/40/60s with parked=0 and NO [EXC] lines -> the kill is neutered in
 * place and NOTHING self-detects our NOP -> clean removal works, no suspend, no deadlock. If [EXC] fires
 * -> there's another kill path / self-detection; the EXC pc/time tells us where. Logs Documents/fftrace.log. */
function homeDir(){try{var g=new NativeFunction(Module.findGlobalExportByName('getenv'),'pointer',['pointer']);var h=g(Memory.allocUtf8String('HOME'));if(!h.isNull()){var s=h.readUtf8String();if(s)return s;}}catch(e){}return null;}
var H=homeDir(),LOG=(H?H+'/Documents/fftrace.log':'/tmp/fftrace.log');
function log(s){try{var f=new File(LOG,'a');f.write(s+'\n');f.close();}catch(e){}}

var UF=Process.findModuleByName('UnityFramework'), t0=Date.now();
log('\n=== ffec-trace @'+Date.now()+' UF='+(UF?UF.base:'null')+' frida='+Frida.version+' (NO suspend; NOP kill + catch-park) ===');

/* (1) catch-park: survive null-jump kills by redirecting the faulting thread to a JIT wfe-spin stub */
var spin=null;
try{ spin=new NativeCallback(function(){},'void',[]); Memory.patchCode(spin,8,function(code){ code.writeU32(0xd503205f); code.add(4).writeU32(0x17ffffff); }); }catch(e){ log('spin-stub threw '+e); }
var parked=0;
Process.setExceptionHandler(function(d){
  try{ var c=d.context; if(parked<32) log('[EXC#'+(parked+1)+'] type='+d.type+' pc='+(c.pc?c.pc:'0')+' lr='+(c.lr?c.lr:'0')+' @+'+((Date.now()-t0)/1000).toFixed(1)+'s'); if(spin){ c.pc=spin; parked++; return true; } return false; }
  catch(e){ return false; }
});
log('[ready] catch-park installed; spin='+spin);

/* (2) NOP the kill call (blr x8) at UF+0xac6efac */
if(UF){ try{ Memory.patchCode(UF.base.add(0xac6efac),4,function(code){ code.writeU32(0xd503201f); }); log('[patch] NOP kill blr @UF+0xac6efac OK'); }catch(e){ log('[patch] kill NOP threw '+e); } }

setInterval(function(){ log('[alive] +'+((Date.now()-t0)/1000).toFixed(1)+'s parked='+parked); }, 3000);
