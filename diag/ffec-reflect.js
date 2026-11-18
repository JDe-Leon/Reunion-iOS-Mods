/* ffec-reflect.js  — the "mini-bridge": Android/PC frida-il2cpp-bridge ERGONOMICS for iOS,
 * built ENTIRELY from managed-reflection primitives that are already device-proven in
 * ffec-coophost-logic.js (Type.GetType / Type.GetMethod / MakeGenericMethod / Activator /
 * Array.CreateInstance). iOS strips every il2cpp_* C-API export, so we never touch them:
 * the il2cpp RUNTIME does the generic inflation / RGCTX / boxing for us, exactly like C# reflection.
 *
 * WHY THIS EXISTS: the static name-map adapter (ffec-adapter.js) handles NON-generic calls great,
 * but could not synthesize a generic MethodInfo on demand — so generic loads (Draw-Intro's
 * LoadAssetWithHandleAsync<CharacterAssetData>) had to be HARVESTED from the running game, which is
 * why Draw-Intro needed the party-menu warm-up. With R.generic(...) we BUILD that MethodInfo at
 * startup. No warm-up, no catch-racing. One tool, every future mod gets the Android/PC feel.
 *
 * Exposes globalThis.ffecR. Pure capability layer — attaches no hooks, spawns nothing, reads no
 * metadata region (all calls go through managed BCL on the heap -> no suspend/deadlock interaction).
 *
 * RVAs: the ones also in ffec-coophost-logic.js are DEVICE-PROVEN. The two marked [VALIDATE] are from
 * il2cppdumper/out/script.json (correct statically, exercise once on-device before relying on them).
 */
(function ffecReflect() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(ffecReflect, 1500); return; }
  var base = Process.getModuleByName('UnityFramework').base, P = 'pointer';
  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }

  // ---- device-proven runtime calls (RVAs identical to ffec-coophost-logic.js) ----
  var charToStr  = nf(0x74B9BA0, P, [P, P]);              // System.Char.ToString(this=char*)
  var concat     = nf(0x73BF718, P, [P, P, P]);           // String.Concat(string,string)
  var typeGetTy  = nf(0x755BBBC, P, [P, P]);              // static Type.GetType(string)
  var objGetTy   = nf(0x75851BC, P, [P, P]);              // Object.GetType()
  var typeGetMth = nf(0x755AB34, P, [P, P, 'int', P]);    // Type.GetMethod(string, BindingFlags)
  var makeGen    = nf(0x74767B8, P, [P, P, P]);           // RuntimeMethodInfo.MakeGenericMethod(Type[])
  var arrNew     = nf(0x756750C, P, [P, 'int', P]);       // static Array.CreateInstance(Type,int)
  var activNew   = nf(0x756B1A8, P, [P, P]);              // static Activator.CreateInstance(Type)
  // ---- [VALIDATE] reflective invoke (script.json) — only needed for the forgiving R.invoke path ----
  var RVA_METHODBASE_INVOKE = 0x7462FF4;                  // object MethodBase.Invoke(object, object[])

  var BF = { Instance: 4, Static: 8, Public: 16, NonPublic: 32,
             InstPub: 4 | 16, InstAll: 4 | 16 | 32, StatPub: 8 | 16, StatAll: 8 | 16 | 32 };

  // managed string (no stripped il2cpp_string_new): same trick as the adapter / coophost
  var _strc = {};
  function sstr(j) {
    // a cached managed string has no GC handle: once collected its memory is reused, so reuse it only while it still
    // reads back as the same text (a stale one made GetMethod("get_Instance") answer null, 11-18)
    var c0 = _strc[j];
    if (c0) { try { if (c0.add(0x10).readS32() === j.length && c0.add(0x14).readUtf16String(j.length) === j) return c0; } catch (e) {} delete _strc[j]; }
    var o = null;
    for (var i = 0; i < j.length; i++) { var c = Memory.alloc(2); c.writeU16(j.charCodeAt(i)); var one = charToStr(c, NULL); o = o ? concat(o, one, NULL) : one; }
    return (_strc[j] = o);
  }

  // Il2CppArray: length @0x18, element[0] @0x20
  function arrSet(a, i, p) { a.add(0x20 + i * 8).writePointer(p); }
  function arrLen(a) { return a.add(0x18).readU32(); }
  function arrAt(a, i) { return a.add(0x20 + i * 8).readPointer(); }

  // ---- System.Type resolution ----
  // name forms: "System.Type"; "Ns.T, Assembly-CSharp"; "MessagePack.Nil, MessagePack".
  // Game types live in Assembly-CSharp -> pass the AQN or let defaultAsm fill it in.
  var _tyc = {}, DEFAULT_ASM = 'Assembly-CSharp';
  function type(name) {
    if (_tyc[name]) return _tyc[name];
    var q = name.indexOf(',') >= 0 ? name : (name + ', ' + DEFAULT_ASM);
    var t = typeGetTy(sstr(q), NULL);
    if (t.isNull() && name.indexOf(',') < 0) t = typeGetTy(sstr(name), NULL);   // retry bare (corlib types)
    if (t.isNull()) throw new Error('ffecR.type: Type.GetType("' + q + '") = null');
    return (_tyc[name] = t);
  }
  function typeOf(obj) { if (!obj || obj.isNull()) throw new Error('ffecR.typeOf: null'); return objGetTy(obj, NULL); }
  // Il2CppClass* -> System.Type (NO name/assembly guessing): Type.GetTypeFromHandle(&klass->byval_arg).
  // byval_arg is the embedded Il2CppType at klass+0x20 (verified against il2cpp.h; name@0x10 matches the adapter).
  // RuntimeTypeHandle is {IntPtr value}=Il2CppType*, passed by value = one pointer. This is the robust way to get a
  // Type for a game type we already resolved by typeDefIndex (s_TypeInfoTable), e.g. CharacterAssetData (9959).
  var typeFromHandle = nf(0x754e280, P, [P, P]);     // static Type.GetTypeFromHandle(RuntimeTypeHandle)
  var BYVAL_ARG = 0x20;
  function typeFromClass(klass) {
    if (!klass || klass.isNull()) throw new Error('ffecR.typeFromClass: null klass');
    var t = typeFromHandle(klass.add(BYVAL_ARG), NULL);
    if (t.isNull()) throw new Error('ffecR.typeFromClass: GetTypeFromHandle = null');
    return t;
  }
  function typeArray(names) {                                   // [name|Type*] -> System.Type[]
    var arr = arrNew(type('System.Type'), names.length, NULL);
    for (var i = 0; i < names.length; i++) { var t = (typeof names[i] === 'string') ? type(names[i]) : names[i]; arrSet(arr, i, t); }
    return arr;
  }

  // ---- MethodInfo from a System.Type ----
  // ownerType may be a Type* or a type-name. Returns a RuntimeMethodInfo* (managed), generic DEFINITION
  // if the method is generic. flags default = Instance|Public|NonPublic (covers most game methods).
  function methodInfo(ownerType, name, flags) {
    var t = (typeof ownerType === 'string') ? type(ownerType) : ownerType;
    var rmi = typeGetMth(t, sstr(name), (flags === undefined ? BF.InstAll : flags), NULL);
    if (rmi.isNull()) throw new Error('ffecR.method: GetMethod("' + name + '") = null (flags ' + (flags || BF.InstAll) + ')');
    return rmi;
  }

  // Il2CppMethodInfo* (the real one, carries RGCTX) + native code pointer from a RuntimeMethodInfo*.
  // RuntimeMethodInfo.mhandle @0x10 = Il2CppMethodInfo*; MethodInfo.methodPointer @0x0 = code.
  function resolveMI(rmi) {
    var mi = rmi.add(0x10).readPointer();
    var fp = mi.isNull() ? NULL : mi.readPointer();
    if (mi.isNull() || fp.isNull()) throw new Error('ffecR: RuntimeMethodInfo has no code (mi ' + mi + ', fp ' + fp + ')');
    return { mi: mi, fp: fp };
  }

  // ---- the headline: a callable, inflated generic method, built at will (no game harvest) ----
  // generic(owner, name, [typeArgs], flags?, sig?) ->
  //   { mi, fp, call(self, ...args) }   // direct native call, correct MethodInfo* appended
  // sig (optional) = { ret, args:[fridaTypes] } for the direct call; omit for the common
  //   (pointer self, pointer... args, pointer MethodInfo) all-pointer shape.
  function generic(owner, name, typeArgs, flags, sig) {
    var def = methodInfo(owner, name, flags);
    var inflated = makeGen(def, typeArray(typeArgs), NULL);
    if (inflated.isNull()) throw new Error('ffecR.generic: MakeGenericMethod("' + name + '"<' + typeArgs + '>) = null');
    return wrapCallable(inflated, sig);
  }
  // inflate an already-fetched generic-definition RuntimeMethodInfo*
  function inflate(defRmi, typeArgs, sig) {
    var inflated = makeGen(defRmi, typeArray(typeArgs), NULL);
    if (inflated.isNull()) throw new Error('ffecR.inflate: MakeGenericMethod = null');
    return wrapCallable(inflated, sig);
  }
  // wrap any RuntimeMethodInfo* (generic or not) into a direct-callable
  function wrapCallable(rmi, sig) {
    var r = resolveMI(rmi);
    var ret = (sig && sig.ret) || P;
    var argc = sig && sig.args ? sig.args.length : null;   // null => infer per-call
    var fnCache = {};
    function fnFor(n) {
      var key = sig ? 'S' : ('N' + n);
      if (fnCache[key]) return fnCache[key];
      var at = sig && sig.args ? sig.args.slice() : []; // explicit types
      if (!sig) { at = []; for (var i = 0; i < n; i++) at.push(P); }  // all-pointer default
      at.unshift(P);           // instance / this
      at.push(P);              // trailing Il2CppMethodInfo*
      return (fnCache[key] = new NativeFunction(r.fp, ret, at));
    }
    return {
      rmi: rmi, mi: r.mi, fp: r.fp,
      rva: function () { return r.fp.sub(base); },
      call: function (self) {
        var a = Array.prototype.slice.call(arguments, 1);
        var fn = fnFor(a.length);
        a.unshift(self || NULL); a.push(r.mi);
        return fn.apply(null, a);
      }
    };
  }

  // non-generic method -> callable (parallels adapter, but via reflection so it works for any type by name)
  function method(owner, name, flags, sig) { return wrapCallable(methodInfo(owner, name, flags), sig); }

  // ---- object construction ----
  function create(typeNameOrPtr) { var t = (typeof typeNameOrPtr === 'string') ? type(typeNameOrPtr) : typeNameOrPtr; var o = activNew(t, NULL); if (o.isNull()) throw new Error('ffecR.create: Activator.CreateInstance = null'); return o; }
  function array(typeNameOrPtr, n) { var t = (typeof typeNameOrPtr === 'string') ? type(typeNameOrPtr) : typeNameOrPtr; return arrNew(t, n, NULL); }

  // ---- generic TYPES, overloads, and DELEGATES (11-18) ----
  // What frida-il2cpp-bridge's Il2Cpp.delegate gives Android/PC: a game delegate (Action<T>, Func<..>, any delegate
  // type) whose Invoke runs our JS. The game calls it like any of its own delegates, so receiving a game callback
  // (UniRx Subscribe, UniTask continuations, button events) works as on Android - no catching at a hook.
  // How the game invokes a delegate (Action<object>.Invoke, UF+0x45326cc, disassembled 11-18):
  //   ldr x3,[x0,#0x18] (invoke_impl) ; ldr x8,[x0,#0x40] (method_code) ; ldr x2,[x0,#0x28] (method) ; x0 = x8 ; br x3
  // i.e. invoke_impl(method_code, args..., method). System.Delegate fields (dump.cs): method_ptr 0x10, invoke_impl 0x18,
  // m_target 0x20, method 0x28, method_code 0x40, method_is_virtual 0x70. The object is made with
  // FormatterServices.GetUninitializedObject (the il2cpp C API is stripped) and pinned with a GCHandle; the
  // NativeCallback is kept alive here. NOTE the game calls our JS from ITS code: keep the callback short, and like
  // any hook callback, Frida hooks don't fire for game calls made from inside it.
  var rtGetMethods = nf(0x757d2f0, P, [P, 'int', P]);    // RuntimeType.GetMethods(BindingFlags)
  var rtMakeGenT   = nf(0x757ff34, P, [P, P, P]);        // RuntimeType.MakeGenericType(Type[])
  var uninitObj    = nf(0x742caf8, P, [P, P]);           // static FormatterServices.GetUninitializedObject(Type)
  var gcAlloc      = nf(0x744ff90, P, [P, P]);           // static GCHandle.Alloc(object)
  // generic type: genericType('System.Action`1', [T]) -> Type* of Action<T>
  function genericType(defName, typeArgs) {
    var d = (typeof defName === 'string') ? type(defName) : defName;
    var t = rtMakeGenT(d, typeArray(typeArgs), NULL);
    if (t.isNull()) throw new Error('ffecR.genericType: MakeGenericType = null');
    return t;
  }
  // all methods of a type with this name (and, if given, this many parameters) -> [RuntimeMethodInfo*]
  // (the way to pick one overload when GetMethod(name) is ambiguous)
  function methods(owner, name, flags, nparams) {
    var t = (typeof owner === 'string') ? type(owner) : owner;
    var a = rtGetMethods(t, flags === undefined ? BF.InstAll | BF.StatAll : flags, NULL), out = [];
    if (a.isNull()) return out;
    for (var i = 0, n = arrLen(a); i < n; i++) {
      var rmi = arrAt(a, i), mi = rmi.isNull() ? NULL : rmi.add(0x10).readPointer(); if (mi.isNull()) continue;
      if (mi.add(0x18).readPointer().readCString() !== name) continue;           // MethodInfo.name @0x18
      if (nparams !== undefined && mi.add(0x52).readU8() !== nparams) continue;  // parameters_count @0x52
      out.push(rmi);
    }
    return out;
  }
  // the type of a method's parameter i (Il2CppType*, MethodInfo.parameters @0x30) as a System.Type
  function paramType(rmi, i) { var mi = rmi.add(0x10).readPointer(); return typeFromHandle(mi.add(0x30).readPointer().add(i * 8).readPointer(), NULL); }
  // delegate(delegateType, fn, sig?) -> the delegate object (pinned). fn gets the delegate's arguments only;
  // sig = { ret, args:[fridaTypes] } of the delegate's Invoke (default: void, one pointer - Action<T> of a class).
  var _keepCb = [];
  function delegate(delegateType, fn, sig) {
    var t = (typeof delegateType === 'string') ? type(delegateType) : delegateType;
    var ret = (sig && sig.ret) || 'void', args = (sig && sig.args) ? sig.args.slice() : [P];
    var cb = new NativeCallback(function () {
      var a = Array.prototype.slice.call(arguments, 1, 1 + args.length);
      try { return fn.apply(null, a); } catch (e) { try { send('[ffecR delegate] ' + (e.stack || e)); } catch (_) {} }
      return ret === 'void' ? undefined : (ret === P ? NULL : 0);
    }, ret, [P].concat(args, [P]));
    var o = uninitObj(t, NULL);
    if (o.isNull()) throw new Error('ffecR.delegate: GetUninitializedObject = null');
    var inv = NULL; try { inv = resolveMI(methodInfo(t, 'Invoke', BF.InstAll)).mi; } catch (e) {}
    o.add(0x10).writePointer(cb); o.add(0x18).writePointer(cb); o.add(0x20).writePointer(o);
    o.add(0x28).writePointer(inv); o.add(0x40).writePointer(o); o.add(0x70).writeU8(0);
    gcAlloc(o, NULL);
    _keepCb.push(cb);
    return o;
  }

  // ---- forgiving reflective invoke (reference-type args only; primitives need no boxing -> use .call) ----
  // invoke(rmi, instance, [objArgs]) -> boxed result. Uses MethodBase.Invoke so the runtime coerces.
  var _mbInvoke = null;
  function invoke(rmi, instance, objArgs) {
    if (!_mbInvoke) _mbInvoke = nf(RVA_METHODBASE_INVOKE, P, [P, P, P]);
    objArgs = objArgs || [];
    var arr = arrNew(type('System.Object'), objArgs.length, NULL);
    for (var i = 0; i < objArgs.length; i++) arrSet(arr, i, objArgs[i] || NULL);  // caller passes boxed/managed objs
    return _mbInvoke(rmi, instance || NULL, arr);
  }

  // ---- main-thread marshaling (managed calls MUST run on the il2cpp-attached pump thread) ----
  // Android/PC bridge scripts call managed code from anywhere; on iOS that crashes off-main-thread.
  // ffecR.onMain(fn) queues fn to run on the next CanvasUpdateRegistry.PerformUpdate (0x7149f60),
  // lazily installing ONE pump hook (guarded by the prelude's HOOK so we never double-attach).
  var _mainQ = [], _pumpOn = false;
  function _drain() { var q = _mainQ; _mainQ = []; for (var i = 0; i < q.length; i++) { try { q[i](); } catch (e) { try { send('[ffecR onMain] ' + e.message); } catch (_) {} } } }
  function onMain(fn) {
    _mainQ.push(fn);
    if (!_pumpOn) { _pumpOn = true; (globalThis.HOOK || Interceptor).attach(base.add(0x7149f60), { onEnter: function () { if (_mainQ.length) _drain(); } }); }
  }

  var R = {
    base: base, BF: BF, nf: nf, sstr: sstr,
    type: type, typeOf: typeOf, typeFromClass: typeFromClass, typeArray: typeArray,
    method: method, methodInfo: methodInfo, resolveMI: resolveMI,
    generic: generic, inflate: inflate, wrap: wrapCallable,
    create: create, array: array, arrSet: arrSet, arrAt: arrAt, arrLen: arrLen,
    genericType: genericType, methods: methods, paramType: paramType, delegate: delegate,
    invoke: invoke, onMain: onMain,
    setDefaultAssembly: function (a) { DEFAULT_ASM = a; },

    /* self-test: proves the whole chain on-device in one shot. Call ffecR.selftest() from a script.
     * Resolves System.Type, builds List<int>, builds the Draw-Intro loader generic — all with zero game state. */
    selftest: function () { onMain(R._selftestBody); },
    _selftestBody: function () {
      var log = [];
      try { var st = type('System.Type'); log.push('Type.GetType ok ' + st); } catch (e) { log.push('FAIL type: ' + e.message); }
      try { var li = create('System.Collections.Generic.List`1[[System.Int32]], mscorlib'); log.push('Activator List<int> ok ' + li); } catch (e) { log.push('(List activ optional) ' + e.message); }
      var SHARED = base.add(0x3191f84);   // the shared LoadAssetWithHandleAsync<object> code — the build is correct iff fp matches
      try {
        var TABLE = base.add(0xc2924e8).readPointer();
        var cadKlass = TABLE.add(9959 * 8).readPointer();     // CharacterAssetData (typeDefIndex 9959)
        var cadType = typeFromClass(cadKlass);
        log.push('typeFromClass(CharacterAssetData/9959) -> ' + cadType + '  name=' + (R.typeName ? R.typeName(cadType) : '?'));
        var loader = generic('Command.AssetManager', 'LoadAssetWithHandleAsync', [cadType], R.BF.StatAll);
        var match = loader.fp.equals(SHARED);
        log.push('Draw-Intro loader built WITHOUT warm-up: code UF+0x' + loader.rva().toString(16) + ' MI ' + loader.mi + (match ? '  == shared 0x3191f84 ✓ (warm-up removable)' : '  != shared 0x3191f84 (check RGCTX/overload)'));
      } catch (e) { log.push('loader build: ' + e.message + '  -> inspect vs dump.cs'); }
      try { send('[ffecR selftest]\n  ' + log.join('\n  ')); } catch (e) {}
      return log;
    }
  };
  globalThis.ffecR = R;
  try { send('[ffecR] ready — generics/reflection mini-bridge online (globalThis.ffecR)'); } catch (e) {}
})();
