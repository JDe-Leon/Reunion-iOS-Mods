var b=Process.getModuleByName('UnityFramework').base;
function arr(h){var n=h.add(0x18).readU32(),o=[];for(var i=0;i<n&&i<40;i++)o.push(h.add(0x20+i*4).readS32());return o;}
[['SetupOptionView',0x1705434],['RefreshOptionView',0x170612c]].forEach(function(x){
 Interceptor.attach(b.add(x[1]),{onEnter:function(a){try{send(x[0]+' '+JSON.stringify(arr(a[1])));}catch(e){send(x[0]+' err '+e);}}});});
Interceptor.attach(b.add(0x1705c44),{onEnter:function(a){send('activate '+a[2].toInt32());}});
Interceptor.attach(b.add(0x1701d10),{onEnter:function(a){send('select '+a[1].toInt32());}});
Interceptor.attach(b.add(0x170c26c),{onEnter:function(a){send('tabchange from '+a[1].shr(32).toInt32()+' to '+a[1].and(0xffffffff).toInt32());}});
send('probe armed - open Settings, click a few tabs');
