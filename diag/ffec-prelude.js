/* Hook guard (as Android's safeAttach): a hook that can't be put in (e.g. "unable to intercept" after a session was cut
 * off mid-hook) is logged and retried once a second later, instead of throwing and stopping every mod after it. */
(function () {
  function say(s) { try { send('[hooks] ' + s); } catch (e) {} }
  function wrap(fn, kind) {
    return function (target, cb, data) {
      try { return fn(target, cb, data); }
      catch (e) {
        say('! ' + kind + ' at ' + target + ' refused (' + e.message + ') - trying again in 1 s');
        setTimeout(function () { try { fn(target, cb, data); say(kind + ' at ' + target + ' in on the second try'); } catch (e2) { say('! ' + kind + ' at ' + target + ' left out: ' + e2.message); } }, 1000);
        return null;
      }
    };
  }
  // Interceptor's own methods are read-only: the mods call HOOK.attach / HOOK.replace instead
  globalThis.HOOK = { attach: wrap(function (t, c, d) { return Interceptor.attach(t, c, d); }, 'attach'), replace: wrap(function (t, c, d) { return Interceptor.replace(t, c, d); }, 'replace') };
})();
