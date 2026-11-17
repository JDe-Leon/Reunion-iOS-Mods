/* read the device's Documents/ffwrap.log over the gadget and stream it back */
(function () {
  function getenv(n){ try{ var g=new NativeFunction(Module.findGlobalExportByName('getenv'),'pointer',['pointer']); var h=g(Memory.allocUtf8String(n)); return h.isNull()?null:h.readUtf8String(); }catch(e){return null;} }
  var LG=(getenv('HOME')||'/tmp')+'/Documents/ffwrap.log';
  try { var txt=File.readAllText(LG); send('BYTES '+txt.length); var L=txt.split('\n'); for(var i=0;i<L.length;i++) send(L[i]); }
  catch(e){ send('READ ERR '+e+' ('+LG+')'); }
})();
