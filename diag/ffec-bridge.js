/* ffec-bridge.js - frida-il2cpp-bridge's API (globalThis.Il2Cpp) for iOS.
 *
 * PC and Android mods are written against frida-il2cpp-bridge: Il2Cpp.perform, domain.assembly(..).image.class(..),
 * .method(..).invoke / .implementation / .inflate / .overload, .field(..).value, Il2Cpp.string/array, value types...
 * The real bridge needs the il2cpp_* C API, which the iOS build strips. This file rebuilds the same API from:
 *   - the runtime's own structs (Il2CppClass / MethodInfo / FieldInfo / Il2CppType; layouts from il2cppdumper's il2cpp.h
 *     for this build), read straight from memory, and
 *   - managed reflection (Type.GetType, RuntimeType.GetMethods/GetFields, MakeGenericType/Method, String.Ctor,
 *     GetUninitializedObject, GCHandle), the same calls ffecR (ffec-reflect.js) already proved on the iPad.
 * So a bridge-style mod ports with its logic unchanged; only paths, the module name and logging differ.
 *
 * Load order: prelude (HOOK) -> adapter -> ffec-reflect.js (ffecR) -> THIS -> mods.
 *
 * Differences from the real bridge (iOS rules, see CLAUDE.md):
 *  - Managed calls (anything that invokes game code, makes strings/arrays/objects, or looks a class up by name the first
 *    time) must run on the main thread or inside a hook. Il2Cpp.perform / Il2Cpp.mainThread.schedule run the block on
 *    the next CanvasUpdateRegistry.PerformUpdate (ffecR.onMain). Reads (fields, .class, names) work anywhere.
 *  - Frida does not fire hooks for game code called from inside a hook or the perform block (same as every iOS mod).
 *  - .implementation patches the method's CODE: identical-code-folded or shared generic code is shared by every method
 *    that uses it (as on Android/PC). Use it on specific, non-generic methods.
 *  - Parameter NAMES are not read (metadata): method.parameters[i].name is "argN". Literal (const) field values are
 *    not readable; use the number from dump.cs.
 * Offsets/RVAs: Unity 2021.3.58f1, the iOS build dumped in il2cppdumper/out (a game update moves the RVAs; the struct
 * offsets only change with a Unity upgrade).
 */
(function ffecBridge() {
  if (!Process.findModuleByName('UnityFramework') || !globalThis.ffecR) { setTimeout(ffecBridge, 1000); return; }
  if (globalThis.Il2Cpp && globalThis.Il2Cpp.__ffec && !globalThis.Il2Cpp.__stub) return;   // the lazy stub (ffec-bridge-lazy.js) is replaced
  var R = globalThis.ffecR, mod = Process.getModuleByName('UnityFramework'), base = mod.base, P = 'pointer';
  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
  function say(s) { try { send('[bridge] ' + s); } catch (e) {} }

  // ---------------------------------------------------------------- runtime layout (il2cpp.h of this build)
  var K = {                                   // Il2CppClass
    image: 0x0, name: 0x10, ns: 0x18, byval: 0x20, thisArg: 0x30, element: 0x40, declaring: 0x50, parent: 0x58,
    genericClass: 0x60, self: 0x78, fields: 0x80, methods: 0x98, nested: 0xA0, ifaces: 0xA8, staticFields: 0xB8,
    genericContainer: 0xF0, instanceSize: 0xF8, elementSize: 0x100, flags: 0x114, methodCount: 0x11C, fieldCount: 0x120,
    nestedCount: 0x124, vtableCount: 0x126, ifaceCount: 0x128, rank: 0x12E, vtable: 0x138
  };
  var MI = { ptr: 0x0, name: 0x18, klass: 0x20, ret: 0x28, params: 0x30, token: 0x48, flags: 0x4C, slot: 0x50, argc: 0x52, bits: 0x53 };
  var FI = { name: 0x0, type: 0x8, parent: 0x10, offset: 0x18, size: 0x20 };
  var OBJ = 0x10;                             // sizeof(Il2CppObject): boxed value / first field
  var ARR_LEN = 0x18, ARR_DATA = 0x20, STR_LEN = 0x10, STR_CHARS = 0x14;
  var T = { END: 0, VOID: 1, BOOLEAN: 2, CHAR: 3, I1: 4, U1: 5, I2: 6, U2: 7, I4: 8, U4: 9, I8: 0xA, U8: 0xB, R4: 0xC, R8: 0xD,
            STRING: 0xE, PTR: 0xF, BYREF: 0x10, VALUETYPE: 0x11, CLASS: 0x12, VAR: 0x13, ARRAY: 0x14, GENERICINST: 0x15,
            TYPEDBYREF: 0x16, I: 0x18, U: 0x19, FNPTR: 0x1B, OBJECT: 0x1C, SZARRAY: 0x1D, MVAR: 0x1E };
  var BF = { DeclaredOnly: 2, Instance: 4, Static: 8, Public: 16, NonPublic: 32 };
  var BF_DECL_ALL = 2 | 4 | 8 | 16 | 32;

  // ---------------------------------------------------------------- managed helpers (iOS RVAs, dump.cs)
  var F = {
    getType3: nf(0x755BA98, P, [P, 'bool', 'bool', P]),       // static Type.GetType(string, throwOnError, ignoreCase)
    fromHandle: nf(0x754E280, P, [P, P]),                     // static Type.GetTypeFromHandle(RuntimeTypeHandle)
    rtMethods: nf(0x757D2F0, P, [P, 'int', P]),               // RuntimeType.GetMethods(BindingFlags)
    rtCtors: nf(0x757D380, P, [P, 'int', P]),                 // RuntimeType.GetConstructors(BindingFlags)
    rtFields: nf(0x757D51C, P, [P, 'int', P]),                // RuntimeType.GetFields(BindingFlags)
    rtNested: nf(0x757D5A0, P, [P, 'int', P]),                // RuntimeType.GetNestedTypes(BindingFlags)
    rtFullName: nf(0x7583D1C, P, [P, P]),                     // RuntimeType.get_FullName()
    rtIsGenDef: nf(0x75803E8, 'bool', [P, P]),                // RuntimeType.get_IsGenericTypeDefinition()
    rtHasGP: nf(0x7583730, 'bool', [P, P]),                   // RuntimeType.get_ContainsGenericParameters()
    rtMakeGen: nf(0x757FF34, P, [P, P, P]),                   // RuntimeType.MakeGenericType(Type[])
    makeArrT: nf(0x755B550, P, [P, P]),                       // Type.MakeArrayType()
    makeGenM: nf(0x74767B8, P, [P, P, P]),                    // RuntimeMethodInfo.MakeGenericMethod(Type[])
    mFromHandle: nf(0x74753CC, P, [P, P]),                    // static RuntimeMethodInfo.GetMethodFromHandleNoGenericCheck(handle)
    fFromHandle: nf(0x7463B7C, P, [P, P]),                    // static FieldInfo.GetFieldFromHandle(handle)
    fGetValue: nf(0x74744D8, P, [P, P, P]),                   // RuntimeFieldInfo.GetValue(object)
    arrNew: nf(0x756750C, P, [P, 'int', P]),                  // static Array.CreateInstance(Type, int)
    uninit: nf(0x742CAF8, P, [P, P]),                         // static FormatterServices.GetUninitializedObject(Type)
    strCtor: nf(0x73CCBA8, P, [P, 'int', 'int', P]),          // static String.Ctor(char*, int, int)
    gcAlloc: nf(0x744FFF0, P, [P, 'int', P]),                 // static GCHandle.Alloc(object, GCHandleType)
    gcFree: nf(0x745005C, 'void', [P, P]),                    // GCHandle.Free() (this = &handle)
    gcTarget: nf(0x744FDB0, P, [P, P]),                       // GCHandle.get_Target() (this = &handle)
    curDomain: nf(0x758744C, P, [P]),                         // static AppDomain.get_CurrentDomain()
    assemblies: nf(0x7587454, P, [P, P]),                     // AppDomain.GetAssemblies()
    asmFullName: nf(0x7472C80, P, [P, P]),                    // RuntimeAssembly.get_FullName()
    asmTypes: nf(0x746E774, P, [P, P]),                       // Assembly.GetTypes()
    asmLoad: nf(0x746EE10, P, [P, P])                         // static Assembly.Load(string)
  };

  function ok(p) { return !!p && !(p.isNull && p.isNull()); }
  function H(x) { return (x && x.handle !== undefined) ? x.handle : x; }
  function raise(m) { var e = new Error(m); e.name = 'Il2CppError'; throw e; }
  var _cs = {};
  function cstr(p) {                                          // metadata C string (names) - cached by address
    if (!ok(p)) return null;
    var k = p.toString(); if (k in _cs) return _cs[k];
    var s = null; try { s = p.readCString(); } catch (e) {}
    return (_cs[k] = s);
  }
  function mstr(js) {                                         // JS -> managed System.String
    if (js === null || js === undefined) return NULL;
    js = String(js);
    var buf = Memory.allocUtf16String(js);
    return F.strCtor(buf, 0, js.length, NULL);
  }
  function jstr(p) {                                          // managed System.String -> JS
    if (!ok(p)) return null;
    var n = p.add(STR_LEN).readS32(); if (n < 0 || n > (1 << 24)) return null;
    return n ? p.add(STR_CHARS).readUtf16String(n) : '';
  }
  function arrLen(a) { return a.add(ARR_LEN).readU32(); }
  function arrAt(a, i) { return a.add(ARR_DATA + i * 8).readPointer(); }
  function typeArray(list) {                                  // [Il2Cpp.Class | Il2Cpp.Type | System.Type*] -> System.Type[]
    var arr = F.arrNew(sysTypeOf('System.Type'), list.length, NULL);
    for (var i = 0; i < list.length; i++) arr.add(ARR_DATA + i * 8).writePointer(typeObjOf(list[i]));
    return arr;
  }
  function typeObjOf(x) {
    if (x instanceof Il2CppClass) return x.type.object;
    if (x instanceof Il2CppType) return x.object;
    if (typeof x === 'string') return sysTypeOf(x);
    return H(x);
  }
  var _sys = {};
  function sysTypeOf(aqn) {                                   // System.Type* by assembly-qualified name (null if none)
    if (_sys[aqn]) return _sys[aqn];
    var t = F.getType3(mstr(aqn), 0, 0, NULL);
    if (ok(t)) _sys[aqn] = t;
    return t;
  }

  // Il2CppType* -> Il2CppClass*. A class's own Il2CppType is embedded at klass+0x20 (byval) / +0x30 (this_arg), and an
  // Il2CppClass points at itself at +0x78: check those first. Else ask reflection for the type's Type object (whose
  // _impl usually IS that embedded pointer), and as a last resort make an empty T[] and take its element class.
  var _k = {};
  function selfK(t, off) { try { var c = t.sub(off); return c.add(K.self).readPointer().equals(c) ? c : null; } catch (e) { return null; } }
  function klassOfType(t) {
    if (!ok(t)) return NULL;
    var key = t.toString(); if (_k[key]) return _k[key];
    var c = selfK(t, K.byval) || selfK(t, K.thisArg);
    if (!c) {
      var to = F.fromHandle(t, NULL);
      if (ok(to)) {
        var impl = to.add(0x10).readPointer();               // Type._impl (RuntimeTypeHandle.value)
        if (ok(impl) && !impl.equals(t)) c = selfK(impl, K.byval) || selfK(impl, K.thisArg);
        if (!c && !F.rtIsGenDef(to, NULL) && !F.rtHasGP(to, NULL)) {
          var e = typeEnum(t);
          if (e !== T.VOID && e !== T.BYREF && e !== T.PTR && e !== T.TYPEDBYREF && !isByRef(t)) {
            var a = F.arrNew(to, 0, NULL);
            if (ok(a)) c = a.readPointer().add(K.element).readPointer();
          }
        }
      }
    }
    if (c) _k[key] = c;
    return c || NULL;
  }
  function tbits(t) { return t.add(8).readU32(); }
  function typeEnum(t) { return (tbits(t) >>> 16) & 0xff; }
  function isByRef(t) { return ((tbits(t) >>> 29) & 1) === 1; }
  function isVT(t) { return ((tbits(t) >>> 31) & 1) === 1; }

  // ---------------------------------------------------------------- marshalling
  var _fsig = {};
  function fridaOf(t) {                                       // Il2CppType* -> NativeFunction type
    if (isByRef(t)) return P;
    switch (typeEnum(t)) {
      case T.VOID: return 'void';
      case T.BOOLEAN: return 'bool';
      case T.CHAR: return 'uint16';
      case T.I1: return 'int8'; case T.U1: return 'uint8';
      case T.I2: return 'int16'; case T.U2: return 'uint16';
      case T.I4: return 'int32'; case T.U4: return 'uint32';
      case T.I8: return 'int64'; case T.U8: return 'uint64';
      case T.R4: return 'float'; case T.R8: return 'double';
      case T.VALUETYPE: return structSig(klassOfType(t));
      case T.GENERICINST: return isVT(t) ? structSig(klassOfType(t)) : P;
      default: return P;
    }
  }
  function structSig(k) {
    if (!ok(k)) return P;
    var key = k.toString(); if (_fsig[key]) return _fsig[key];
    var c = new Il2CppClass(k);
    if (c.isEnum) return (_fsig[key] = fridaOf(c.baseType.handle));
    var fs = c.fields.filter(function (f) { return !f.isStatic; }).sort(function (a, b) { return a.offset - b.offset; });
    var out = fs.map(function (f) { return fridaOf(f.type.handle); });
    if (!out.length) out = ['uint8'];
    return (_fsig[key] = out);
  }
  function readAt(addr, t) {                                  // memory -> JS value (bridge style)
    if (isByRef(t)) return addr.readPointer();
    switch (typeEnum(t)) {
      case T.BOOLEAN: return addr.readU8() !== 0;
      case T.CHAR: return addr.readU16();
      case T.I1: return addr.readS8(); case T.U1: return addr.readU8();
      case T.I2: return addr.readS16(); case T.U2: return addr.readU16();
      case T.I4: return addr.readS32(); case T.U4: return addr.readU32();
      case T.I8: return addr.readS64(); case T.U8: return addr.readU64();
      case T.R4: return addr.readFloat(); case T.R8: return addr.readDouble();
      case T.I: case T.U: case T.PTR: case T.FNPTR: return addr.readPointer();
      case T.VALUETYPE: case T.GENERICINST:
        if (typeEnum(t) === T.VALUETYPE || isVT(t)) {
          var c = new Il2CppClass(klassOfType(t));
          if (c.isEnum) return readAt(addr, c.baseType.handle);
          return new Il2CppValueType(addr, new Il2CppType(t));
        }
        return wrapObj(addr.readPointer(), t);
      default: return wrapObj(addr.readPointer(), t);
    }
  }
  function writeAt(addr, t, v) {
    if (isByRef(t)) { addr.writePointer(H(v) || NULL); return; }
    switch (typeEnum(t)) {
      case T.BOOLEAN: addr.writeU8(v ? 1 : 0); return;
      case T.CHAR: addr.writeU16(typeof v === 'string' ? v.charCodeAt(0) : v); return;
      case T.I1: addr.writeS8(v); return; case T.U1: addr.writeU8(v); return;
      case T.I2: addr.writeS16(v); return; case T.U2: addr.writeU16(v); return;
      case T.I4: addr.writeS32(v); return; case T.U4: addr.writeU32(v); return;
      case T.I8: addr.writeS64(v); return; case T.U8: addr.writeU64(v); return;
      case T.R4: addr.writeFloat(v); return; case T.R8: addr.writeDouble(v); return;
      case T.VALUETYPE: case T.GENERICINST:
        if (typeEnum(t) === T.VALUETYPE || isVT(t)) {
          var c = new Il2CppClass(klassOfType(t));
          if (c.isEnum) { writeAt(addr, c.baseType.handle, (v && v.value__ !== undefined) ? v.value__ : v); return; }
          if (!(v instanceof Il2CppValueType)) raise('expected an Il2Cpp.ValueType for ' + c.name);
          Memory.copy(addr, v.handle, c.valueTypeSize); return;
        }
        addr.writePointer(toPtr(v, t)); return;
      case T.STRING: addr.writePointer(toPtr(v, t)); return;
      default: addr.writePointer(toPtr(v, t));
    }
  }
  function toPtr(v, t) {
    if (v === null || v === undefined) return NULL;
    if (typeof v === 'string') return mstr(v);                // convenience: JS string for a string parameter
    if (v instanceof NativePointer) return v;
    if (v.handle !== undefined) return v.handle;
    if (typeof v === 'number') return ptr(v);
    raise('cannot pass ' + v + ' as a pointer');
  }
  function wrapObj(p, t) {
    var e = t ? typeEnum(t) : T.OBJECT;
    if (e === T.STRING) return new Il2CppString(p);
    if (e === T.SZARRAY || e === T.ARRAY) return new Il2CppArray(p);
    if (!ok(p)) return new Il2CppObject(p);
    // the runtime class decides (a field typed object may hold a string)
    var k = p.readPointer(), c = new Il2CppClass(k);
    if (c.type.typeEnum === T.STRING) return new Il2CppString(p);
    if (c.rank > 0) return new Il2CppArray(p);
    return new Il2CppObject(p);
  }
  function toNative(v, t) {                                   // JS -> NativeFunction argument
    var f = fridaOf(t);
    if (Array.isArray(f)) {                                   // struct by value: flatten its fields
      if (!(v instanceof Il2CppValueType)) raise('expected an Il2Cpp.ValueType argument');
      return structToArray(v.handle, klassOfType(t));
    }
    if (f === P) return toPtr(v, t);
    if (f === 'bool') return v ? 1 : 0;
    if (v && v.value__ !== undefined) return v.value__;       // a boxed enum read from somewhere
    if (typeof v === 'boolean') return v ? 1 : 0;
    return v;
  }
  function fromNative(r, t) {                                 // NativeFunction result -> JS (bridge style)
    var f = fridaOf(t);
    if (f === 'void') return undefined;
    if (Array.isArray(f)) {
      var c = new Il2CppClass(klassOfType(t)), mem = Memory.alloc(Math.max(c.valueTypeSize, 8));
      arrayToStruct(mem, klassOfType(t), r);
      return new Il2CppValueType(mem, new Il2CppType(t));
    }
    if (f === 'bool') return !!r;
    if (f !== P) return r;
    var e = typeEnum(t);
    if (isByRef(t) || e === T.PTR || e === T.I || e === T.U || e === T.FNPTR) return r;
    return wrapObj(r, t);
  }
  function instFields(k) { return new Il2CppClass(k).fields.filter(function (f) { return !f.isStatic; }).sort(function (a, b) { return a.offset - b.offset; }); }
  function structToArray(addr, k) {                            // unboxed struct memory -> nested JS array (NativeFunction)
    var c = new Il2CppClass(k);
    if (c.isEnum) return readAt(addr, c.baseType.handle);
    var fs = instFields(k); if (!fs.length) return [0];
    return fs.map(function (f) {
      var a = addr.add(f.offset - OBJ), ft = f.type.handle, sig = fridaOf(ft);
      if (Array.isArray(sig)) return structToArray(a, klassOfType(ft));
      if (sig === P) return a.readPointer();
      var v = readAt(a, ft);
      return (typeof v === 'boolean') ? (v ? 1 : 0) : v;
    });
  }
  function arrayToStruct(addr, k, vals) {
    var c = new Il2CppClass(k);
    if (c.isEnum) { writeAt(addr, c.baseType.handle, vals); return; }
    var fs = instFields(k);
    fs.forEach(function (f, i) {
      var a = addr.add(f.offset - OBJ), ft = f.type.handle, sig = fridaOf(ft), v = vals[i];
      if (Array.isArray(sig)) arrayToStruct(a, klassOfType(ft), v);
      else if (sig === P) a.writePointer(v);
      else writeAt(a, ft, sig === 'bool' ? !!v : v);
    });
  }

  // ---------------------------------------------------------------- Il2Cpp.Type
  function Il2CppType(handle) { this.handle = handle; }
  Object.defineProperties(Il2CppType.prototype, {
    typeEnum: { get: function () { return typeEnum(this.handle); } },
    isByReference: { get: function () { return isByRef(this.handle); } },
    isPrimitive: { get: function () { var e = this.typeEnum; return (e >= T.BOOLEAN && e <= T.R8) || e === T.I || e === T.U; } },
    class: { get: function () { return new Il2CppClass(klassOfType(this.handle)); } },
    object: { get: function () { return F.fromHandle(this.handle, NULL); } },
    name: { get: function () {
      var k = this.handle.toString(); if (_tn[k]) return _tn[k];
      var n = null;
      try { var o = this.object; if (ok(o)) n = jstr(F.rtFullName(o, NULL)); } catch (e) {}
      if (!n) { var c = klassOfType(this.handle); if (ok(c)) n = new Il2CppClass(c).fullName; }
      return (_tn[k] = n || '?');
    } }
  });
  var _tn = {};
  Il2CppType.prototype.equals = function (o) { return this.handle.equals(H(o)); };
  Il2CppType.prototype.toString = function () { return this.name; };

  // ---------------------------------------------------------------- Il2Cpp.Class
  var _mcache = {}, _fcache = {};
  function Il2CppClass(handle) { if (!ok(handle)) raise('Il2Cpp.Class: null handle'); this.handle = handle; }
  function cls(p) { return ok(p) ? new Il2CppClass(p) : null; }
  Object.defineProperties(Il2CppClass.prototype, {
    name: { get: function () { return cstr(this.handle.add(K.name).readPointer()); } },
    namespace: { get: function () { return cstr(this.handle.add(K.ns).readPointer()) || ''; } },
    fullName: { get: function () {
      var d = this.declaringClass; if (d) return d.fullName + '.' + this.name;
      var ns = this.namespace; return ns ? ns + '.' + this.name : this.name;
    } },
    type: { get: function () { return new Il2CppType(this.handle.add(K.byval)); } },
    parent: { get: function () { return cls(this.handle.add(K.parent).readPointer()); } },
    declaringClass: { get: function () { return cls(this.handle.add(K.declaring).readPointer()); } },
    elementClass: { get: function () { return cls(this.handle.add(K.element).readPointer()); } },
    baseType: { get: function () { return this.elementClass.type; } },          // an enum's underlying type
    image: { get: function () { return new Il2CppImage(cstr(this.handle.add(K.image).readPointer().readPointer()) || '?'); } },
    assemblyName: { get: function () { return (this.image.name || '').replace(/\.dll$/, ''); } },
    instanceSize: { get: function () { return this.handle.add(K.instanceSize).readU32(); } },
    valueTypeSize: { get: function () { return this.instanceSize - OBJ; } },
    arrayElementSize: { get: function () { return this.handle.add(K.elementSize).readU32(); } },
    rank: { get: function () { return this.handle.add(K.rank).readU8(); } },
    flags: { get: function () { return this.handle.add(K.flags).readU32(); } },
    isValueType: { get: function () { return isVT(this.handle.add(K.byval)); } },
    isEnum: { get: function () { return this.isValueType && !this.handle.add(K.element).readPointer().equals(this.handle) && this.rank === 0; } },
    isStruct: { get: function () { return this.isValueType && !this.isEnum; } },
    isInterface: { get: function () { return (this.flags & 0x20) !== 0; } },
    isAbstract: { get: function () { return (this.flags & 0x80) !== 0; } },
    isGeneric: { get: function () { return ok(this.handle.add(K.genericContainer).readPointer()) && !ok(this.handle.add(K.genericClass).readPointer()); } },
    isInflated: { get: function () { return ok(this.handle.add(K.genericClass).readPointer()); } },
    hasStaticConstructor: { get: function () { return !!this.tryMethod('.cctor'); } },
    arrayClass: { get: function () { return new Il2CppClass(klassOfType(F.makeArrT(this.type.object, NULL).add(0x10).readPointer())); } },
    methods: { get: function () { return methodsOf(this.handle).map(function (m) { return new Il2CppMethod(m); }); } },
    fields: { get: function () { var k = this.handle; return fieldsOf(k).map(function (f) { return new Il2CppField(f); }); } },
    nestedClasses: { get: function () {
      var k = this.handle, n = k.add(K.nestedCount).readU16();
      if (n && !ok(k.add(K.nested).readPointer())) F.rtNested(this.type.object, BF_DECL_ALL, NULL);
      var arr = k.add(K.nested).readPointer(), out = [];
      for (var i = 0; ok(arr) && i < n; i++) out.push(new Il2CppClass(arr.add(i * 8).readPointer()));
      return out;
    } },
    interfaces: { get: function () {
      var k = this.handle, n = k.add(K.ifaceCount).readU16(), arr = k.add(K.ifaces).readPointer(), out = [];
      for (var i = 0; ok(arr) && i < n; i++) out.push(new Il2CppClass(arr.add(i * 8).readPointer()));
      return out;
    } },
    staticFieldsData: { get: function () { return this.handle.add(K.staticFields).readPointer(); } }
  });
  function methodsOf(k) {                                     // this class's own MethodInfo*[] (sets them up if needed)
    var key = k.toString(); if (_mcache[key]) return _mcache[key];
    var n = k.add(K.methodCount).readU16();
    if (n && !ok(k.add(K.methods).readPointer())) {
      var to = new Il2CppClass(k).type.object;
      F.rtMethods(to, BF_DECL_ALL, NULL); F.rtCtors(to, BF_DECL_ALL, NULL);   // reflection runs SetupMethods
    }
    var arr = k.add(K.methods).readPointer(), out = [];
    for (var i = 0; ok(arr) && i < n; i++) { var m = arr.add(i * 8).readPointer(); if (ok(m)) out.push(m); }
    if (ok(arr) || !n) _mcache[key] = out;
    return out;
  }
  function fieldsOf(k) {                                      // this class's own FieldInfo* list
    var key = k.toString(); if (_fcache[key]) return _fcache[key];
    var n = k.add(K.fieldCount).readU16();
    if (n && !ok(k.add(K.fields).readPointer())) F.rtFields(new Il2CppClass(k).type.object, BF_DECL_ALL, NULL);
    var arr = k.add(K.fields).readPointer(), out = [];
    for (var i = 0; ok(arr) && i < n; i++) out.push(arr.add(i * FI.size));
    if (ok(arr) || !n) _fcache[key] = out;
    return out;
  }
  Il2CppClass.prototype.tryMethod = function (name, argc) {
    if (argc === undefined) argc = -1;
    for (var k = this.handle; ok(k); k = k.add(K.parent).readPointer()) {
      var ms = methodsOf(k);
      for (var i = 0; i < ms.length; i++) {
        if (cstr(ms[i].add(MI.name).readPointer()) !== name) continue;
        if (argc >= 0 && ms[i].add(MI.argc).readU8() !== argc) continue;
        return new Il2CppMethod(ms[i]);
      }
    }
    return null;
  };
  Il2CppClass.prototype.method = function (name, argc) {
    var m = this.tryMethod(name, argc);
    if (!m) raise("couldn't find method " + name + (argc >= 0 ? '(' + argc + ')' : '') + ' in class ' + this.fullName);
    return m;
  };
  Il2CppClass.prototype.tryField = function (name) {
    for (var k = this.handle; ok(k); k = k.add(K.parent).readPointer()) {
      var fs = fieldsOf(k);
      for (var i = 0; i < fs.length; i++) if (cstr(fs[i].add(FI.name).readPointer()) === name) return new Il2CppField(fs[i]);
    }
    return null;
  };
  Il2CppClass.prototype.field = function (name) {
    var f = this.tryField(name); if (!f) raise("couldn't find field " + name + ' in class ' + this.fullName); return f;
  };
  Il2CppClass.prototype.tryNested = function (name) { var a = this.nestedClasses; for (var i = 0; i < a.length; i++) if (a[i].name === name) return a[i]; return null; };
  Il2CppClass.prototype.nested = function (name) { var c = this.tryNested(name); if (!c) raise("couldn't find nested class " + name + ' in ' + this.fullName); return c; };
  Il2CppClass.prototype.inflate = function () {
    var args = Array.prototype.slice.call(arguments);
    var t = F.rtMakeGen(this.type.object, typeArray(args), NULL);
    if (!ok(t)) raise('cannot inflate ' + this.fullName);
    return new Il2CppClass(klassOfType(t.add(0x10).readPointer()));
  };
  Il2CppClass.prototype.alloc = function () {                // object without running a constructor (il2cpp_object_new)
    var o = F.uninit(this.type.object, NULL);
    if (!ok(o)) raise('cannot allocate ' + this.fullName);
    return new Il2CppObject(o);
  };
  Il2CppClass.prototype.new = function () { var o = this.alloc(); var c = this.tryMethod('.ctor', 0); if (c) c.bind(o).invoke(); return o; };
  Il2CppClass.prototype.initialize = function () {           // run the static constructor (reading a static field does it)
    if (ok(this.staticFieldsData)) return this;
    var fs = fieldsOf(this.handle);
    for (var i = 0; i < fs.length; i++) {
      var t = fs[i].add(FI.type).readPointer(), attrs = tbits(t) & 0xffff;
      if ((attrs & 0x10) && !(attrs & 0x40)) { var rf = F.fFromHandle(fs[i], NULL); if (ok(rf)) F.fGetValue(rf, NULL, NULL); break; }
    }
    return this;
  };
  Il2CppClass.prototype.isSubclassOf = function (other, includeInterfaces) {
    var o = H(other);
    for (var k = this.handle.add(K.parent).readPointer(); ok(k); k = k.add(K.parent).readPointer()) if (k.equals(o)) return true;
    if (includeInterfaces) {
      for (var c = this; c; c = c.parent) { var ifs = c.interfaces; for (var i = 0; i < ifs.length; i++) if (ifs[i].handle.equals(o) || ifs[i].isSubclassOf(other, true)) return true; }
    }
    return false;
  };
  Il2CppClass.prototype.isAssignableFrom = function (other) { return this.handle.equals(H(other)) || new Il2CppClass(H(other)).isSubclassOf(this, true); };
  Il2CppClass.prototype.equals = function (o) { return !!o && this.handle.equals(H(o)); };
  Il2CppClass.prototype.toString = function () { return 'class ' + this.fullName; };

  // ---------------------------------------------------------------- Il2Cpp.Method
  var _nfn = {}, _keep = [], _replaced = {};
  function Il2CppMethod(handle, holder) { if (!ok(handle)) raise('Il2Cpp.Method: null handle'); this.handle = handle; this._holder = holder || null; }
  Object.defineProperties(Il2CppMethod.prototype, {
    name: { get: function () { return cstr(this.handle.add(MI.name).readPointer()); } },
    class: { get: function () { return new Il2CppClass(this.handle.add(MI.klass).readPointer()); } },
    virtualAddress: { get: function () { return this.handle.add(MI.ptr).readPointer(); } },
    relativeVirtualAddress: { get: function () { var v = this.virtualAddress; return ok(v) ? v.sub(base) : NULL; } },
    parameterCount: { get: function () { return this.handle.add(MI.argc).readU8(); } },
    flags: { get: function () { return this.handle.add(MI.flags).readU16(); } },
    isStatic: { get: function () { return (this.flags & 0x10) !== 0; } },
    isGeneric: { get: function () { return (this.handle.add(MI.bits).readU8() & 1) !== 0; } },
    isInflated: { get: function () { return (this.handle.add(MI.bits).readU8() & 2) !== 0; } },
    returnType: { get: function () { return new Il2CppType(this.handle.add(MI.ret).readPointer()); } },
    parameters: { get: function () {
      var n = this.parameterCount, arr = this.handle.add(MI.params).readPointer(), out = [];
      for (var i = 0; i < n; i++) out.push({ name: 'arg' + i, position: i, type: new Il2CppType(arr.add(i * 8).readPointer()) });
      return out;
    } },
    object: { get: function () { return F.mFromHandle(this.handle, NULL); } },  // System.Reflection.MethodInfo
    nativeFunction: { get: function () { return nativeFn(this.handle); } },
    implementation: {
      get: function () { return null; },
      set: function (block) { setImpl(this, block); }
    }
  });
  var _sig = {};
  function sigOf(mh) {                                        // -> { ret, args, types, isStatic }
    var key = mh.toString(); if (_sig[key]) return _sig[key];
    var m = new Il2CppMethod(mh), ps = m.parameters.map(function (p) { return p.type.handle; });
    var args = ps.map(fridaOf);
    if (!m.isStatic) args.unshift(P);
    args.push(P);                                             // trailing MethodInfo*
    return (_sig[key] = { ret: fridaOf(m.returnType.handle), args: args, types: ps, isStatic: m.isStatic, retType: m.returnType.handle });
  }
  function nativeFn(mh, fp) {
    var key = mh.toString() + (fp ? '@' + fp : '');
    if (_nfn[key]) return _nfn[key];
    var s = sigOf(mh), at = fp || mh.add(MI.ptr).readPointer();
    if (!ok(at)) raise('method ' + new Il2CppMethod(mh).name + ' has no code (abstract/interface, or generic: inflate it)');
    return (_nfn[key] = new NativeFunction(at, s.ret, s.args));
  }
  Il2CppMethod.prototype.bind = function (obj) { return new Il2CppMethod(this.handle, obj); };
  // frida-il2cpp-bridge's invokeRaw(instance, ...args): an explicit instance (pointer or object) instead of a bound one
  // (PC ffec-text-shadows uses it). Same marshalling as invoke.
  Il2CppMethod.prototype.invokeRaw = function (instance) {
    var a = Array.prototype.slice.call(arguments, 1), m = this.isStatic ? this : this.bind(instance);
    return m.invoke.apply(m, a);
  };
  Il2CppMethod.prototype.invoke = function () {
    var a = Array.prototype.slice.call(arguments), s = sigOf(this.handle), n = s.types.length;
    if (a.length !== n) raise(this.name + ' takes ' + n + ' argument(s), got ' + a.length);
    var mh = this.handle, fp = null, self = null;
    if (!s.isStatic) {
      var h = this._holder;
      if (!h) raise('cannot invoke non-static method ' + this.name + ' without an instance (use .bind(obj) or obj.method())');
      if (h instanceof Il2CppValueType) self = h.handle;
      else {
        self = H(h);
        if (ok(self) && new Il2CppClass(self.readPointer()).isValueType) self = self.add(OBJ);   // boxed struct: this = data
        if (!ok(this.virtualAddress) && ok(self)) {          // abstract / interface: take the instance's override
          var impl = new Il2CppObject(H(h)).class.tryMethod(this.name, n);
          if (impl && ok(impl.virtualAddress)) { mh = impl.handle; }
        }
      }
    }
    var args = a.map(function (v, i) { return toNative(v, s.types[i]); });
    if (!s.isStatic) args.unshift(self || NULL);
    args.push(mh);
    var r = nativeFn(mh, fp).apply(null, args);
    return fromNative(r, s.retType);
  };
  Il2CppMethod.prototype.tryOverload = function () {
    var want = Array.prototype.slice.call(arguments), name = this.name, holder = this._holder;
    var start = this.class.handle;
    if (holder && !(holder instanceof Il2CppValueType) && ok(H(holder))) start = H(holder).readPointer();
    for (var k = start; ok(k); k = k.add(K.parent).readPointer()) {
      var ms = methodsOf(k);
      for (var i = 0; i < ms.length; i++) {
        if (cstr(ms[i].add(MI.name).readPointer()) !== name || ms[i].add(MI.argc).readU8() !== want.length) continue;
        var m = new Il2CppMethod(ms[i], holder), ps = m.parameters, good = true;
        for (var j = 0; j < want.length && good; j++) good = typeMatches(ps[j].type, want[j]);
        if (good) return m;
      }
    }
    return null;
  };
  function typeMatches(t, want) {
    if (want instanceof Il2CppClass) want = want.type.name;
    var n = t.name, w = String(want);
    if (n === w) return true;
    var plain = n.replace(/`\d+\[.*$/, '').replace(/\[\[.*$/, '');   // List`1[[...]] -> List
    return plain === w.replace(/<.*$/, '').replace(/`\d+$/, '');
  }
  Il2CppMethod.prototype.overload = function () {
    var m = this.tryOverload.apply(this, arguments);
    if (!m) raise("couldn't find overloaded method " + this.name + '(' + Array.prototype.slice.call(arguments).join(', ') + ')');
    return m;
  };
  // frida-il2cpp-bridge's .generics: the generic arguments (an inflated class / method) or parameters (a definition) as
  // classes, by reflection (GetGenericArguments); a bare parameter T has no class: null in its place (the count is right)
  function genericsOf(reflObj) {
    try {
      var arr = new Il2CppObject(reflObj).method('GetGenericArguments', 0).invoke(), out = [];
      for (var i = 0; i < arr.length; i++) { var t = arr.get(i), c = null; try { c = new Il2CppClass(klassOfType(H(t).add(0x10).readPointer())); } catch (e) {} out.push(c); }
      return out;
    } catch (e) { return []; }
  }
  Object.defineProperty(Il2CppMethod.prototype, 'generics', { get: function () { return this.isGeneric || this.isInflated ? genericsOf(this.object) : []; } });
  Object.defineProperty(Il2CppClass.prototype, 'generics', { get: function () { return genericsOf(this.type.object); } });
  // the number of generic parameters of a generic method definition (0 for any other method)
  function genericCount(m) {
    if (!m.isGeneric) return 0;
    try { var a = new Il2CppObject(m.object).method('GetGenericArguments', 0).invoke(); return a && a.length !== undefined ? a.length : -1; }
    catch (e) { return -1; }
  }
  // every method of this name in the class and its parents (frida-il2cpp-bridge's Method.overloads(), plus this one)
  Il2CppMethod.prototype.overloads = function () {
    var out = [], nm = this.name;
    for (var k = this.class; k; k = k.parent) k.methods.forEach(function (m) { if (m.name === nm) out.push(m); });
    return out;
  };
  Il2CppMethod.prototype.inflate = function () {
    var args = Array.prototype.slice.call(arguments);
    // as frida-il2cpp-bridge (11-28): inflating a method that is not generic, or has another number of generic parameters,
    // takes the first overload of that name that fits - mods write go.method("GetComponent", 1).inflate(T), which picks
    // GetComponent(Type) and relies on this to reach GetComponent<T>() (on iOS it went to MakeGenericMethod and aborted)
    var gc0 = genericCount(this);
    if (gc0 !== -1 && gc0 !== args.length) {
      var all = this.overloads();
      for (var i = 0; i < all.length; i++) if (genericCount(all[i]) === args.length) return new Il2CppMethod(all[i].handle, this._holder).inflate.apply(new Il2CppMethod(all[i].handle, this._holder), args);
      raise('could not find inflatable signature of method ' + this.name + ' with ' + args.length + ' generic parameter(s)');
    }
    var rmi = F.mFromHandle(this.handle, NULL);
    if (!ok(rmi)) raise('no reflection object for ' + this.name);
    var inf = F.makeGenM(rmi, typeArray(args), NULL);
    if (!ok(inf)) raise('cannot inflate ' + this.name);
    return new Il2CppMethod(inf.add(0x10).readPointer(), this._holder);   // RuntimeMethodInfo.mhandle
  };
  Il2CppMethod.prototype.toString = function () {
    var ps = this.parameters.map(function (p) { return p.type.name; }).join(', ');
    return (this.isStatic ? 'static ' : '') + this.returnType.name + ' ' + this.name + '(' + ps + ') 0x' + this.relativeVirtualAddress.toString(16);
  };
  Il2CppMethod.prototype.equals = function (o) { return !!o && this.handle.equals(H(o)); };
  Il2CppMethod.prototype.revert = function () {
    var at = this.virtualAddress, k = at.toString();
    if (_replaced[k]) { Interceptor.revert(at); delete _replaced[k]; Interceptor.flush(); }
  };
  function setImpl(m, block) {
    var at = m.virtualAddress, key = at.toString();
    if (!ok(at)) raise('cannot replace ' + m.name + ': no code (abstract/generic)');
    if (block === null || block === undefined) { m.revert(); return; }
    if (_replaced[key]) { Interceptor.revert(at); Interceptor.flush(); }
    var s = sigOf(m.handle), cls0 = m.class;
    var cb = new NativeCallback(function () {
      var raw = Array.prototype.slice.call(arguments), self, args;
      if (s.isStatic) { self = cls0; args = raw.slice(0, s.types.length); }
      else {
        self = cls0.isValueType ? new Il2CppValueType(raw[0], cls0.type) : new Il2CppObject(raw[0]);
        args = raw.slice(1, 1 + s.types.length);
      }
      var wrapped = args.map(function (v, i) { return fromNative(v, s.types[i]); });
      var r;
      try { r = block.apply(self, wrapped); }
      catch (e) { say('! ' + m.class.name + '.' + m.name + ' implementation: ' + (e.stack || e)); r = undefined; }
      if (s.ret === 'void') return;
      if (r === undefined || r === null) return Array.isArray(s.ret) ? structToArray(Memory.alloc(64), klassOfType(s.retType)) : (s.ret === P ? NULL : 0);
      return toNative(r, s.retType);
    }, s.ret, s.args);
    _keep.push(cb);
    (globalThis.HOOK || Interceptor).replace(at, cb);
    _replaced[key] = true;
  }

  // ---------------------------------------------------------------- Il2Cpp.Field
  function Il2CppField(fi, holder) { this.handle = fi; this._holder = holder || null; }
  Object.defineProperties(Il2CppField.prototype, {
    name: { get: function () { return cstr(this.handle.add(FI.name).readPointer()); } },
    type: { get: function () { return new Il2CppType(this.handle.add(FI.type).readPointer()); } },
    class: { get: function () { return new Il2CppClass(this.handle.add(FI.parent).readPointer()); } },
    offset: { get: function () { return this.handle.add(FI.offset).readS32(); } },
    flags: { get: function () { return tbits(this.handle.add(FI.type).readPointer()) & 0xffff; } },
    isStatic: { get: function () { return (this.flags & 0x10) !== 0; } },
    isLiteral: { get: function () { return (this.flags & 0x40) !== 0; } },
    isThreadStatic: { get: function () { return this.offset === -1; } },
    address: { get: function () {
      if (this.isLiteral) raise('field ' + this.name + ' is a const: take its value from dump.cs');
      if (this.isThreadStatic) raise('thread-static field ' + this.name + ' is not supported');
      if (this.isStatic) {
        var c = this.class, sf = c.staticFieldsData;
        if (!ok(sf)) { c.initialize(); sf = c.staticFieldsData; }
        if (!ok(sf)) raise('static fields of ' + c.fullName + ' not ready');
        return sf.add(this.offset);
      }
      var h = this._holder;
      if (!h) raise('cannot access instance field ' + this.name + ' without an instance (use obj.field())');
      if (h instanceof Il2CppValueType) return h.handle.add(this.offset - OBJ);
      return H(h).add(this.offset);
    } },
    value: {
      get: function () { return readAt(this.address, this.type.handle); },
      set: function (v) { writeAt(this.address, this.type.handle, v); }
    }
  });
  Il2CppField.prototype.bind = function (obj) { return new Il2CppField(this.handle, obj); };
  Il2CppField.prototype.toString = function () { return (this.isStatic ? 'static ' : '') + this.type.name + ' ' + this.name + ' // 0x' + this.offset.toString(16); };

  // ---------------------------------------------------------------- Il2Cpp.Object / String / Array / ValueType
  function Il2CppObject(handle, view) { this.handle = handle || NULL; this._view = view || null; }
  Object.defineProperties(Il2CppObject.prototype, {
    class: { get: function () { return this._view || new Il2CppClass(this.handle.readPointer()); } },
    base: { get: function () { var p = this.class.parent; if (!p) raise('no base class'); return new Il2CppObject(this.handle, p); } },
    size: { get: function () { return this.class.instanceSize; } }
  });
  Il2CppObject.prototype.isNull = function () { return !ok(this.handle); };
  Il2CppObject.prototype.equals = function (o) { return !!o && this.handle.equals(H(o)); };
  Il2CppObject.prototype.tryMethod = function (name, argc) { var m = this.class.tryMethod(name, argc); return m ? m.bind(this) : null; };
  Il2CppObject.prototype.method = function (name, argc) { return this.class.method(name, argc).bind(this); };
  Il2CppObject.prototype.tryField = function (name) { var f = this.class.tryField(name); return f ? (f.isStatic ? f : f.bind(this)) : null; };
  Il2CppObject.prototype.field = function (name) { var f = this.class.field(name); return f.isStatic ? f : f.bind(this); };
  Il2CppObject.prototype.unbox = function () { return new Il2CppValueType(this.handle.add(OBJ), this.class.type); };
  Il2CppObject.prototype.ref = function (pin) { return new Il2CppGCHandle(this.handle, pin); };
  Il2CppObject.prototype.toString = function () {
    if (this.isNull()) return 'null';
    try { var s = this.class.method('ToString', 0).bind(this).invoke(); return s.content; } catch (e) { return '[' + this.class.fullName + ' ' + this.handle + ']'; }
  };

  function Il2CppString(handle) { Il2CppObject.call(this, handle); }
  Il2CppString.prototype = Object.create(Il2CppObject.prototype); Il2CppString.prototype.constructor = Il2CppString;
  Object.defineProperties(Il2CppString.prototype, {
    content: {
      get: function () { return jstr(this.handle); },
      set: function (v) {                                    // in place, same length only (strings are immutable)
        if (v.length !== this.length) raise('Il2Cpp.String.content: can only overwrite with the same length');
        this.handle.add(STR_CHARS).writeUtf16String(v);
      }
    },
    length: { get: function () { return this.isNull() ? 0 : this.handle.add(STR_LEN).readS32(); } },
    object: { get: function () { return new Il2CppObject(this.handle); } }
  });
  Il2CppString.prototype.toString = function () { return this.isNull() ? 'null' : JSON.stringify(this.content); };

  function Il2CppArray(handle) { Il2CppObject.call(this, handle); }
  Il2CppArray.prototype = Object.create(Il2CppObject.prototype); Il2CppArray.prototype.constructor = Il2CppArray;
  Object.defineProperties(Il2CppArray.prototype, {
    length: { get: function () { return this.isNull() ? 0 : arrLen(this.handle); } },
    elementType: { get: function () { return this.class.elementClass.type; } },
    elementSize: { get: function () { return this.class.arrayElementSize; } },
    object: { get: function () { return new Il2CppObject(this.handle); } },
    elements: { get: function () { var o = []; for (var i = 0, n = this.length; i < n; i++) o.push(this.get(i)); return o; } }
  });
  Il2CppArray.prototype._at = function (i) { if (i < 0 || i >= this.length) raise('index ' + i + ' out of bounds (' + this.length + ')'); return this.handle.add(ARR_DATA + i * this.elementSize); };
  Il2CppArray.prototype.get = function (i) { return readAt(this._at(i), this.elementType.handle); };
  Il2CppArray.prototype.set = function (i, v) { writeAt(this._at(i), this.elementType.handle, v); };
  Il2CppArray.prototype.toString = function () { return '[' + this.elements.map(String).join(', ') + ']'; };
  Il2CppArray.prototype[Symbol.iterator] = function () { var i = 0, me = this; return { next: function () { return i < me.length ? { value: me.get(i++), done: false } : { done: true }; } }; };

  function Il2CppValueType(handle, type) { this.handle = handle; this.type = type; }
  Object.defineProperties(Il2CppValueType.prototype, { class: { get: function () { return this.type.class; } } });
  Il2CppValueType.prototype.tryField = function (name) { var f = this.class.tryField(name); return f ? (f.isStatic ? f : f.bind(this)) : null; };
  Il2CppValueType.prototype.field = function (name) { var f = this.class.field(name); return f.isStatic ? f : f.bind(this); };
  Il2CppValueType.prototype.tryMethod = function (name, argc) { var m = this.class.tryMethod(name, argc); return m ? m.bind(this) : null; };
  Il2CppValueType.prototype.method = function (name, argc) { return this.class.method(name, argc).bind(this); };
  Il2CppValueType.prototype.box = function () {
    var c = this.class, o = F.uninit(c.type.object, NULL);
    Memory.copy(o.add(OBJ), this.handle, c.valueTypeSize);
    return new Il2CppObject(o);
  };
  Il2CppValueType.prototype.isNull = function () { return !ok(this.handle); };
  Il2CppValueType.prototype.toString = function () {
    var me = this;
    try { return this.class.fullName + ' {' + instFields(this.class.handle).map(function (f) { return f.name + ': ' + f.bind(me).value; }).join(', ') + '}'; }
    catch (e) { return '[' + this.class.fullName + ']'; }
  };

  function Il2CppGCHandle(obj, pin) {
    this._cell = Memory.alloc(8);
    this._cell.writePointer(F.gcAlloc(obj, pin ? 3 : 2, NULL));  // GCHandleType Normal=2, Pinned=3
    this.handle = this._cell.readPointer();
  }
  Object.defineProperties(Il2CppGCHandle.prototype, { target: { get: function () { var t = F.gcTarget(this._cell, NULL); return ok(t) ? wrapObj(t) : null; } } });
  Il2CppGCHandle.prototype.free = function () { if (ok(this._cell.readPointer())) { F.gcFree(this._cell, NULL); this._cell.writePointer(NULL); } };

  // ---------------------------------------------------------------- domain / assemblies / images
  var _cls = {};
  function Il2CppImage(name) { this.name = /\.dll$/.test(name) ? name : name + '.dll'; }
  Object.defineProperties(Il2CppImage.prototype, {
    assembly: { get: function () { return new Il2CppAssembly(this.name.replace(/\.dll$/, '')); } },
    classes: { get: function () {
      var a = F.asmLoad(mstr(this.name.replace(/\.dll$/, '')), NULL); if (!ok(a)) return [];
      var ts = F.asmTypes(a, NULL), out = [];
      for (var i = 0, n = ok(ts) ? arrLen(ts) : 0; i < n; i++) {
        var t = arrAt(ts, i); if (!ok(t)) continue;
        var k = klassOfType(t.add(0x10).readPointer()); if (ok(k)) out.push(new Il2CppClass(k));
      }
      return out;
    } },
    classCount: { get: function () { return this.classes.length; } }
  });
  Il2CppImage.prototype.tryClass = function (name) {
    var asm = this.name.replace(/\.dll$/, ''), key = asm + '|' + name;
    if (_cls[key]) return new Il2CppClass(_cls[key]);
    var t = sysTypeOf(name + ', ' + asm);
    if (!ok(t) && name.indexOf('.') > 0) {                    // "Ns.Outer.Inner" -> try nested forms
      var parts = name.split('.');
      for (var i = parts.length - 1; i > 0 && !ok(t); i--) t = sysTypeOf(parts.slice(0, i).join('.') + '+' + parts.slice(i).join('+') + ', ' + asm);
    }
    if (!ok(t)) return null;
    var k = klassOfType(t.add(0x10).readPointer());
    if (!ok(k)) return null;
    _cls[key] = k;
    return new Il2CppClass(k);
  };
  Il2CppImage.prototype.class = function (name) { var c = this.tryClass(name); if (!c) raise("couldn't find class " + name + ' in assembly ' + this.name); return c; };
  function Il2CppAssembly(name) { this.name = name; }
  Object.defineProperties(Il2CppAssembly.prototype, {
    image: { get: function () { return new Il2CppImage(this.name); } },
    object: { get: function () { return F.asmLoad(mstr(this.name), NULL); } }
  });
  var domain = {
    tryAssembly: function (name) { var a = F.asmLoad(mstr(name), NULL); return ok(a) ? new Il2CppAssembly(name) : null; },
    assembly: function (name) { return new Il2CppAssembly(name); },   // lazy: classes are looked up by name on first use
    get assemblies() {
      var arr = F.assemblies(F.curDomain(NULL), NULL), out = [];
      for (var i = 0, n = ok(arr) ? arrLen(arr) : 0; i < n; i++) {
        var fn = jstr(F.asmFullName(arrAt(arr, i), NULL)); if (fn) out.push(new Il2CppAssembly(fn.split(',')[0]));
      }
      return out;
    }
  };

  // ---------------------------------------------------------------- Il2Cpp
  function onMainP(block) {
    return new Promise(function (resolve, reject) {
      R.onMain(function () { try { resolve(block()); } catch (e) { say('! perform: ' + (e.stack || e)); reject(e); } });
    });
  }
  var Il2Cpp = {
    __ffec: true,
    module: mod,
    unityVersion: '2021.3.58f1',
    exports: {},                                              // the C API is stripped on iOS
    domain: domain,
    get corlib() { return new Il2CppImage('mscorlib'); },
    perform: function (block) { return onMainP(block); },
    mainThread: { schedule: function (block) { return onMainP(block); } },
    string: function (s) { return new Il2CppString(mstr(s)); },
    array: function (klass, lengthOrElements) {
      var els = Array.isArray(lengthOrElements) ? lengthOrElements : null, n = els ? els.length : lengthOrElements;
      var a = new Il2CppArray(F.arrNew(klass.type.object, n, NULL));
      if (els) els.forEach(function (v, i) { a.set(i, v); });
      return a;
    },
    delegate: function (klass, block) {                       // a game delegate whose Invoke runs block (wrapped args)
      var inv = klass.method('Invoke'), s = sigOf(inv.handle);
      var sig = { ret: s.ret, args: s.args.slice(1, 1 + s.types.length) };
      return new Il2CppObject(R.delegate(klass.type.object, function () {
        var a = Array.prototype.slice.call(arguments).map(function (v, i) { return fromNative(v, s.types[i]); });
        var r = block.apply(null, a);
        return s.ret === 'void' ? undefined : toNative(r, s.retType);
      }, sig));
    },
    Object: Il2CppObject, String: Il2CppString, Array: Il2CppArray, ValueType: Il2CppValueType,
    Class: Il2CppClass, Method: Il2CppMethod, Field: Il2CppField, Type: Il2CppType,
    Image: Il2CppImage, Assembly: Il2CppAssembly, GCHandle: Il2CppGCHandle,
    _internal: { klassOfType: klassOfType, fridaOf: fridaOf, mstr: mstr, jstr: jstr, K: K, MI: MI, FI: FI }
  };
  Il2Cpp.Type.Enum = T;
  globalThis.Il2Cpp = Il2Cpp;
  say('ready - frida-il2cpp-bridge API on iOS (globalThis.Il2Cpp)');
})();
