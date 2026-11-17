var addrs = {
  'STUCK pc':0x1e3022ea8,'STUCK lr':0x171423ee8,
  'bt0':0x17142327c,'bt1':0x1714120f8,'bt2':0x17144d338,'bt3':0x17160d3b4,'bt4':0x171615ea4,
  'bt5':0x171616d04,'bt6':0x171616bd0,'bt9':0x171615cac,'bt10':0x171646380,'bt16':0x17143d708,
  'bt17':0x17143d7d8,'bt18':0x171452d3c,'bt19':0x1714093f8,'bt20':0x149ba80b8,
  'MON pc':0x1e30232ac,'MON lr':0x1a232c5f0
};
function one(label, a){
  var p = ptr(a), m = Process.findModuleByAddress(p), s = null;
  try { s = DebugSymbol.fromAddress(p); } catch(e){}
  send(label+' '+p+' -> '+(m?(m.name+'+0x'+p.sub(m.base).toString(16)):'(no module)')+(s&&s.name?('  ['+s.moduleName+'!'+s.name+']'):''));
}
Object.keys(addrs).forEach(function(k){ try{ one(k, addrs[k]); }catch(e){ send(k+' ERR '+e);} });
send('--- shared-cache libs ---');
Process.enumerateModules().forEach(function(m){ if(/libsystem|libc\+\+|libobjc|libdispatch|libdyld|UnityFramework/.test(m.name)) send('MOD '+m.base+' '+m.name); });
