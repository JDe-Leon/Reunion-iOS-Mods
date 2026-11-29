/* ffec-bridge self-test: exercises every part of the iOS Il2Cpp bridge (ffec-bridge.js) once, ~10 s after launch,
 * and logs PASS/FAIL per check to ffec-gadget.log ("[bridge-test]"). Only in the experimental bundle
 * (./assemble.sh drop/ffec-mods-bridge.js bridgetest); never in the official one. */
(function bridgeTest() {
  if (!globalThis.Il2Cpp || !globalThis.Il2Cpp.__ffec) { setTimeout(bridgeTest, 1000); return; }
  var I = globalThis.Il2Cpp, pass = 0, fail = 0;
  function say(s) { try { send('[bridge-test] ' + s); } catch (e) {} }
  function check(name, fn) {
    try { var r = fn(); if (r === true || (r && r.ok)) { pass++; say('PASS ' + name + (r && r.info ? '  ' + r.info : '')); } else { fail++; say('FAIL ' + name + '  got ' + (r && r.info !== undefined ? r.info : r)); } }
    catch (e) { fail++; say('FAIL ' + name + '  threw ' + (e.stack || e)); }
  }
  function okv(cond, info) { return { ok: !!cond, info: info }; }

  setTimeout(function () {
    I.perform(function () {
      var corlib = I.corlib, CORE = I.domain.assembly('UnityEngine.CoreModule').image, ACS = I.domain.assembly('Assembly-CSharp').image;
      var Int32 = corlib.class('System.Int32');

      check('class lookup + names', function () { var c = corlib.class('System.String'); return okv(c.name === 'String' && c.namespace === 'System' && c.fullName === 'System.String', c.fullName); });
      check('Il2Cpp.string round trip', function () { var s = I.string('Cloud ✓'); return okv(s.content === 'Cloud ✓' && s.length === 7, s.content + '/' + s.length); });

      var list = null;
      check('generic class inflate + new + invoke', function () {
        var L = corlib.class('System.Collections.Generic.List`1').inflate(Int32);
        list = L.new(); list.method('Add', 1).invoke(41); list.method('Add', 1).invoke(1);
        var n = list.method('get_Count').invoke(), first = list.method('get_Item', 1).invoke(0);
        return okv(n === 2 && first === 41, 'count ' + n + ' first ' + first + ' class ' + L.fullName);
      });
      check('instance field read', function () { var v = list.field('_size').value; return okv(v === 2, v); });
      check('object toString (virtual)', function () { var s = list.toString(); return okv(/List/.test(s), s); });
      check('GCHandle ref/target/free', function () { var h = list.ref(false), same = h.target.equals(list); h.free(); return okv(same, same); });

      check('Il2Cpp.array get/set', function () { var a = I.array(Int32, [3, 4, 5]); a.set(2, 9); return okv(a.length === 3 && a.get(1) === 4 && a.get(2) === 9, a.toString()); });
      check('string array', function () { var a = I.array(corlib.class('System.String'), 2); a.set(0, I.string('a')); return okv(a.get(0).content === 'a' && a.get(1).isNull(), a.get(0).content); });

      var V3 = CORE.class('UnityEngine.Vector3');
      check('struct return + field', function () { var one = V3.method('get_one').invoke(); return okv(one.field('x').value === 1 && one.field('z').value === 1, one.toString()); });
      check('struct args by value', function () { var one = V3.method('get_one').invoke(); var d = V3.method('Dot', 2).invoke(one, one); return okv(d === 3, d); });
      check('struct alloc + write + pass', function () {
        var v = V3.alloc().unbox(); v.field('x').value = 2; v.field('y').value = 0; v.field('z').value = 0;
        var m = V3.method('Magnitude', 1).invoke(v); return okv(Math.abs(m - 2) < 1e-6, m);
      });
      check('static field', function () { var e = corlib.class('System.String').field('Empty').value; return okv(e.content === '', JSON.stringify(e.content)); });
      check('enum return', function () { var p = CORE.class('UnityEngine.Application').method('get_platform').invoke(); return okv(p === 8, p + ' (8 = IPhonePlayer)'); });
      check('bool + float return', function () {
        var A = CORE.class('UnityEngine.Application'), Tm = CORE.class('UnityEngine.Time');
        var playing = A.method('get_isPlaying').invoke(), ts = Tm.method('get_timeScale').invoke();
        return okv(playing === true && typeof ts === 'number', 'isPlaying ' + playing + ' timeScale ' + ts);
      });

      check('game class: method RVA matches dump', function () {
        var c = ACS.class('Command.EntryPointSceneBehaviour'), m = c.method('OnBeginExecute', 1);
        return okv(m.relativeVirtualAddress.equals(ptr(0x3B0010)), m.toString());
      });
      check('game class: field offset matches dump', function () { var f = ACS.class('Command.EntryPointSceneBehaviour').field('_canSkip'); return okv(f.offset === 0xA4, f.toString()); });
      check('nested enum', function () { var e = ACS.class('Command.EntryPointSceneBehaviour').nested('DisplayStatus'); return okv(e.isEnum && !e.isStruct, e.fullName + ' isEnum ' + e.isEnum); });
      check('parent + isSubclassOf', function () {
        var c = ACS.class('Command.EntryPointSceneBehaviour'), mb = CORE.class('UnityEngine.MonoBehaviour');
        return okv(c.isSubclassOf(mb, false) && c.parent !== null, c.parent && c.parent.fullName);
      });
      check('overload by parameter types', function () {
        var m = CORE.class('UnityEngine.Object').method('Instantiate').overload('UnityEngine.Object', 'UnityEngine.Transform');
        return okv(m.parameterCount === 2, m.toString());
      });
      check('live object + generic method inflate', function () {
        var cam = CORE.class('UnityEngine.Camera').method('get_main').invoke();
        if (cam.isNull()) return okv(true, '(no main camera right now - skipped)');
        var go = cam.method('get_gameObject').invoke();
        var t1 = go.method('GetComponent', 0).inflate(CORE.class('UnityEngine.Transform')).invoke(), t2 = go.method('get_transform').invoke();
        return okv(t1.equals(t2), go.method('get_name').invoke().content + ': ' + t1.handle + ' vs ' + t2.handle);
      });
      // 11-28: real-bridge behaviours the iOS shim was missing (PC / Android mods rely on them)
      check('inflate falls back to the generic overload (GetComponent, 1)', function () {
        var cam = CORE.class('UnityEngine.Camera').method('get_main').invoke();
        if (cam.isNull()) return okv(true, '(no main camera right now - skipped)');
        var go = cam.method('get_gameObject').invoke(), TR = CORE.class('UnityEngine.Transform');
        var t1 = go.method('GetComponent', 1).inflate(TR).invoke(), t2 = go.method('get_transform').invoke();
        return okv(t1.equals(t2), t1.handle + ' vs ' + t2.handle);
      });
      check('inflate with no fitting overload raises (no abort)', function () {
        try { corlib.class('System.String').method('get_Length').inflate(Int32); return okv(false, 'no error'); }
        catch (e) { return okv(/inflatable signature/.test(String(e)), String(e).slice(0, 120)); }
      });
      check('invokeRaw(instance, ...)', function () {
        var n = list.class.method('get_Count').invokeRaw(list.handle); return okv(n === 2, n);
      });
      check('class / method .generics', function () {
        var L = corlib.class('System.Collections.Generic.List`1'), Li = L.inflate(Int32);
        var gc = CORE.class('UnityEngine.GameObject').methods.filter(function (m) { return m.name === 'GetComponent' && m.isGeneric; })[0];
        var a = Li.generics, b = L.generics, c = gc ? gc.generics : [];
        return okv(a.length === 1 && a[0] && a[0].name === 'Int32' && b.length === 1 && c.length === 1, 'List<Int32> ' + a.map(function (x) { return x && x.name; }) + ', List`1 ' + b.length + ', GetComponent<T> ' + c.length);
      });
      check('delegate', function () {
        var got = null, A1 = corlib.class('System.Action`1').inflate(corlib.class('System.String'));
        var d = I.delegate(A1, function (s) { got = s.content; });
        d.method('Invoke', 1).invoke(I.string('Tifa'));
        return okv(got === 'Tifa', got);
      });
      check('assemblies + image.classes', function () {
        var n = I.domain.assemblies.length, ui = I.domain.assembly('UnityEngine.UIModule').image.classes.length;
        return okv(n > 20 && ui > 3, n + ' assemblies, UIModule ' + ui + ' classes');
      });

      var calls = 0, upd = ACS.class('Command.Device').method('Update');
      check('implementation (replace + call original)', function () {
        upd.implementation = function () { calls++; return this.method('Update').invoke(); };
        return okv(true, 'installed on Command.Device.Update');
      });
      setTimeout(function () {
        I.perform(function () {
          upd.implementation = null;
          if (calls > 0) { pass++; say('PASS implementation fired ' + calls + 'x in 3 s, game kept running; reverted'); }
          else { fail++; say('FAIL implementation never fired'); }
          say('DONE: ' + pass + ' pass, ' + fail + ' fail');
        });
      }, 3000);
    });
  }, 10000);
})();
