'use strict';
/* FF7EC iOS name-based il2cpp adapter.
 * Resolves mod targets BY NAME (class('X').method('Y',argc)/field('f')) against an offline name-map
 * (diag/make_namemap.py -> ffec-namemap.json) + static struct offsets. NON-GENERIC targets only;
 * generic methods (GetComponent<T> etc.) are the separate follow-on. Shipped mod stays 100% static-map:
 * no runtime name reads, no resume-window. API intentionally mirrors frida-il2cpp-bridge so Android/PC
 * scripts port with light rewrite (I.domain.assembly(..).image.class('X') -> il2.cls('X'); .method('Y',n)
 * -> .method('Y',n); .field('f').value -> il2.get/set; .invoke(args) -> .call(this,args)).
 *
 * makeIl2(moduleBase, map, opts?) -> api. map = parsed ffec-namemap.json (or a pruned subset).
 */
function makeIl2(base, map, opts) {
  opts = opts || {};
  var TBL_RVA = opts.typeInfoTableRVA || 0xc2924e8;     // s_TypeInfoTable static pointer (RVA), proven v9/v10
  var O = { methods: 0x98, mi_ptr: 0x0, mi_name: 0x18, mi_klass: 0x20, mi_pcount: 0x52, klass_name: 0x10 };
  var table = base.add(TBL_RVA).readPointer();          // Il2CppClass*[] indexed by typeDefIndex
  var clsCache = {};

  function noWs(t) { return (t || '').replace(/\s/g, ''); }
  function fridaType(t) {                                // C# type string -> Frida NativeFunction type
    switch (noWs(t)) {
      case 'void': return 'void';
      case 'bool': case 'Boolean': return 'bool';
      case 'byte': case 'Byte': return 'uint8';
      case 'sbyte': case 'SByte': return 'int8';
      case 'short': case 'Int16': return 'int16';
      case 'ushort': case 'UInt16': return 'uint16';
      case 'int': case 'Int32': return 'int';
      case 'uint': case 'UInt32': return 'uint';
      case 'long': case 'Int64': return 'int64';
      case 'ulong': case 'UInt64': return 'uint64';
      case 'float': case 'Single': return 'float';
      case 'double': case 'Double': return 'double';
      case 'IntPtr': case 'UIntPtr': return 'pointer';
      case 'Vector2': return ['float', 'float'];
      case 'Vector3': return ['float', 'float', 'float'];
      case 'Vector4': case 'Quaternion': case 'Color': return ['float', 'float', 'float', 'float'];
      default: return 'pointer';                         // classes, string, arrays, enums(≈ptr; see note)
    }
  }
  function readByType(p, t) {
    switch (noWs(t)) {
      case 'bool': case 'Boolean': return p.readU8() !== 0;
      case 'byte': case 'Byte': case 'sbyte': case 'SByte': return p.readU8();
      case 'short': case 'Int16': return p.readS16();
      case 'ushort': case 'UInt16': return p.readU16();
      case 'int': case 'Int32': return p.readS32();
      case 'uint': case 'UInt32': return p.readU32();
      case 'long': case 'Int64': return p.readS64();
      case 'float': case 'Single': return p.readFloat();
      case 'double': case 'Double': return p.readDouble();
      default: return p.readPointer();
    }
  }
  function writeByType(p, t, v) {
    switch (noWs(t)) {
      case 'bool': case 'Boolean': p.writeU8(v ? 1 : 0); break;
      case 'byte': case 'Byte': case 'sbyte': case 'SByte': p.writeU8(v); break;
      case 'short': case 'Int16': p.writeS16(v); break;
      case 'ushort': case 'UInt16': p.writeU16(v); break;
      case 'int': case 'Int32': p.writeS32(v); break;
      case 'uint': case 'UInt32': p.writeU32(v); break;
      case 'long': case 'Int64': p.writeS64(v); break;
      case 'float': case 'Single': p.writeFloat(v); break;
      case 'double': case 'Double': p.writeDouble(v); break;
      default: p.writePointer(v); break;
    }
  }

  function Method(entry, fqn) { this.addr = base.add(entry.rva); this.rva = entry.rva; this.argc = entry.argc; this._e = entry; this._fqn = fqn; this._fn = null; this._mi = undefined; }
  Method.prototype.fn = function () {
    if (this._fn) return this._fn;
    var args = this._e.params.map(fridaType);
    args.unshift('pointer');                             // instance (this); harmless extra for statics
    args.push('pointer');                               // trailing MethodInfo*
    return (this._fn = new NativeFunction(this.addr, fridaType(this._e.ret), args));
  };
  // real MethodInfo* (for the rare method that needs a non-NULL one): walk klass.methods[] matching methodPointer==addr
  Method.prototype.methodInfo = function (klass) {
    if (this._mi !== undefined) return this._mi;
    this._mi = NULL;
    try {
      var arr = klass.add(O.methods).readPointer();
      for (var i = 0; i < 2048; i++) {
        var mi = arr.add(i * 8).readPointer(); if (mi.isNull()) break;
        if (mi.add(O.mi_ptr).readPointer().equals(this.addr)) { this._mi = mi; break; }
      }
    } catch (e) {}
    return this._mi;
  };
  Method.prototype.call = function (self) {              // instance/static call, NULL MethodInfo (non-generic, pre-inited)
    var a = Array.prototype.slice.call(arguments, 1);
    a.unshift(self || NULL); a.push(NULL);
    return this.fn().apply(null, a);
  };
  Method.prototype.callMI = function (klass, self) {     // same but passes the real MethodInfo*
    var a = Array.prototype.slice.call(arguments, 2);
    a.unshift(self || NULL); a.push(this.methodInfo(klass));
    return this.fn().apply(null, a);
  };
  Method.prototype.hook = function (cbs) { return Interceptor.attach(this.addr, cbs); };

  function Cls(name, info) { this.name = name; this.idx = info.idx; this._i = info; this._m = {}; this._k = null; }
  Cls.prototype.klass = function () { return this._k || (this._k = table.add(this.idx * 8).readPointer()); };
  Cls.prototype.method = function (name, argc) {
    var key = name + '/' + (argc === undefined ? '*' : argc);
    if (this._m[key]) return this._m[key];
    var ov = this._i.methods[name];
    if (!ov || !ov.length) throw new Error('no method ' + this.name + '.' + name);
    var e = null;
    if (argc === undefined) { if (ov.length > 1) throw new Error('ambiguous ' + this.name + '.' + name + ' (' + ov.length + ' overloads) - pass argc'); e = ov[0]; }
    else for (var i = 0; i < ov.length; i++) if (ov[i].argc === argc) { e = ov[i]; break; }
    if (!e) throw new Error('no overload ' + this.name + '.' + name + '(' + argc + ')');
    return (this._m[key] = new Method(e, this.name + '.' + name));
  };
  Cls.prototype.has = function (name) { return !!this._i.methods[name]; };
  Cls.prototype.fieldOff = function (f) { var x = this._i.fields[f]; if (!x) throw new Error('no field ' + this.name + '.' + f); return x.off; };
  Cls.prototype.field = function (f) { var x = this._i.fields[f]; if (!x) throw new Error('no field ' + this.name + '.' + f); return x; };
  Cls.prototype.get = function (self, f) { var x = this.field(f); return readByType(self.add(x.off), x.type); };
  Cls.prototype.set = function (self, f, v) { var x = this.field(f); writeByType(self.add(x.off), x.type, v); };

  var api = {
    base: base, map: map, table: table,
    cls: function (name) { if (clsCache[name]) return clsCache[name]; var i = map[name]; if (!i) throw new Error('unknown class ' + name); return (clsCache[name] = new Cls(name, i)); },
    has: function (name) { return !!map[name]; },
    classOf: function (obj) { return obj.readPointer(); },          // Il2CppObject.klass @ 0x0
    // read a System.String's chars (managed heap, safe — not the metadata region): length@0x10, UTF-16 chars@0x14
    readStr: function (p) { if (!p || p.isNull()) return null; try { var len = p.add(0x10).readS32(); if (len < 0 || len > 1024) return null; return p.add(0x14).readUtf16String(len); } catch (e) { return null; } },
    fridaType: fridaType, readByType: readByType, writeByType: writeByType
  };
  // Managed string from a JS string via BCL (no stripped il2cpp_string_new): Char.ToString(c) + String.Concat.
  api.str = function (s) {
    var S = api.cls('System.String'), C = api.cls('System.Char');
    var toStr = C.method('ToString', 0), concat = S.method('Concat', 2);
    var out = null;
    for (var i = 0; i < s.length; i++) {
      var cell = Memory.alloc(2); cell.writeU16(s.charCodeAt(i));
      var one = toStr.fn()(cell, NULL);                            // Char.ToString() on the boxed-ish char cell
      out = out ? concat.call(NULL, out, one) : one;
    }
    return out;
  };
  return api;
}
if (typeof module !== 'undefined') module.exports = makeIl2;
