/* Party Copy / Paste with Reunion team codes: iOS port of Android's party_share.js (tested there 11-18).
 * Reunion's server shares teams through the party-name request: a slot renamed "!share" is answered with an error popup
 * whose number is the team code (ErrorResponse.code_, e.g. 236406; control Stay; a notice holds a QR); a slot renamed
 * "!copy 236406" is answered "Team copied. Returning to Home." (control Home) and that slot holds the team at Home. The
 * rename itself is never applied, so the player's party name doesn't change.
 *  Copy   after the game's own copy (its "Party copied." banner), "!share" is sent for that party through the rename
 *         window's own call (UpdatePartyInfoAsync(ct, -1, target = the party, updated = the party named "!share")). The
 *         code is put on the clipboard (GUIUtility.systemCopyBuffer), and the server's "Team Code" popup gets a line
 *         saying so: its text (LocalizeText id 129002) is looked up while "!share" waits, so LocalizeText.Get /
 *         GetOrDefault are hooked only then (every text in the game goes through them), 15 s at most.
 *  Paste  usable on every slot of a screen with party buttons (an empty slot comes with canEditParty off). It opens the
 *         game's rename window as "Paste/Import Team": an empty code box, "6 digits", Import under it (the game's
 *         Confirm: sends "!copy <code>"), and Cancel / Paste in the bottom row (Paste: a copy of Cancel that runs the
 *         game's own paste of this device's in-game copy; greyed when there's none).
 * Every party screen is a PartySelectScreenPresenterBase<T> with T a class: one shared copy of each method (the <object>
 * RVAs below), hooked once. Calls into them go through ffecR from the screen's own base type, so the runtime supplies
 * the right MethodInfo. Non-generic targets by name through the adapter (__MAP = ffec-namemap-mods.json). Prologues
 * checked against UnityFramework (11-18): ErrorResponse.MergeFrom(CodedInputStream) is a forwarder, so the real parser
 * InternalMergeFrom is hooked; the rename window's OnDestroyInternal is too small to hook (its end is seen with op_Implicit).
 * ON unless "partyshare": false (Mods tab "Party Copy / Paste"). Logs [partyshare] to Documents/ffec/ffec-partyshare.log. */
(function partyshare() {
  if (!Process.findModuleByName('UnityFramework') || !globalThis.ffecR) { setTimeout(partyshare, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, R = globalThis.ffecR, P = 'pointer', il2 = makeIl2(base, __MAP);
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), P, [P]); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-partyshare.log', LAST = GD + '/ffec-party-share.json';
  var nlog = 0;
  function wlog(s) { if (nlog++ > 400) return; try { send('[partyshare] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }

  // ---- switch (live through the Mods tab's ffecOnFlag) ----
  var ON = true;
  try { ON = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')).partyshare !== false; } catch (e) {}
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (k === 'partyshare' && ON !== (v !== false)) { ON = v !== false; wlog('partyshare -> ' + ON); } };

  try {
    // ---- classes, methods, fields ----
    var VIEW = il2.cls('Command.OutGame.Party.PartySelectScreenView'), NAMEM = il2.cls('Command.OutGame.Party.PartyEditChangePartyNameModalPresenter'),
        VIF = il2.cls('Command.UI.ValidateInputField'), ERR = il2.cls('Command.Entity.ErrorResponse'), PINFO = il2.cls('Command.Work.PartyInfo'),
        GUIU = il2.cls('UnityEngine.GUIUtility'), TAP = il2.cls('Command.UI.SingleTapButton'), TMPT = il2.cls('TMPro.TMP_Text'),
        LT = il2.cls('Command.UI.LocalizeText');
    function nf(addr, ret, args) { return new NativeFunction(addr, ret, args); }
    function rv(rva) { return base.add(rva); }
    var V2 = ['float', 'float'], V3 = ['float', 'float', 'float'], R4 = ['float', 'float', 'float', 'float'], UT = [P, 'int64'];   // UniTask: 16 bytes, x0/x1
    var ctorEntry = PINFO._i.methods['.ctor'].filter(function (e) { return e.argc === 1 && /IPartyInfo/.test(e.params[0]); })[0];
    if (!ctorEntry) throw new Error('no PartyInfo..ctor(IPartyInfo)');
    var F = {
      // proven by the other iOS modules (modstab / story)
      toStr: il2.cls('System.Char').method('ToString', 0).fn(),
      concat: nf(il2.cls('System.String').method('Concat', 2).addr, P, [P, P, P]),
      inst: nf(rv(0x7066ea4), P, [P, P, P]),               // Object.Instantiate(Object, Transform)   static
      alive: nf(rv(0x70664ec), 'bool', [P, P]),            // Object.op_Implicit                      static
      go: nf(rv(0x7060b10), P, [P, P]), tr: nf(rv(0x7060ad0), P, [P, P]),   // Component.get_gameObject / get_transform
      goComp: nf(rv(0x7062008), P, [P, P, P]),             // GameObject.GetComponent(string)
      enabled: nf(rv(0x70609d0), 'void', [P, 'bool', P]),  // Behaviour.set_enabled
      child: nf(rv(0x7072008), P, [P, 'int', P]), nChild: nf(rv(0x7071900), 'int', [P, P]), parent: nf(rv(0x706f3fc), P, [P, P]),
      setText: nf(rv(0x6fa02c0), 'void', [P, P, P]),       // TMP_Text.SetText(string) (not the ICF-folded set_text)
      rect: nf(rv(0x706dbfc), R4, [P, P]), pos: nf(rv(0x706f694), V3, [P, P]), lossy: nf(rv(0x7071c24), V3, [P, P]),
      getAP: nf(rv(0x706df40), V2, [P, P]), setAP: nf(rv(0x706dfe8), 'void', [P, V2, P]),
      uninit: nf(rv(0x742caf8), P, [P, P]),                // FormatterServices.GetUninitializedObject   static
      // new here (prologues checked 11-18)
      setPos: nf(rv(0x706f744), 'void', [P, V3, P]),       // Transform.set_position
      baseType: nf(rv(0x757ee74), P, [P, P]),              // RuntimeType.get_BaseType
      fullName: nf(rv(0x7583d1c), P, [P, P]),              // RuntimeType.get_FullName
      pinfoCtor: nf(rv(ctorEntry.rva), 'void', [P, P, P]), // PartyInfo..ctor(IPartyInfo)
      copyBuf: nf(GUIU.method('set_systemCopyBuffer', 1).addr, 'void', [P, P]),
      vifText: nf(VIF.method('SetText', 1).addr, 'void', [P, P, P]), vifHint: nf(VIF.method('SetPlaceHolder', 1).addr, 'void', [P, P, P]),
      btnEnable: nf(TAP.method('SetEnabled', 2).addr, 'void', [P, 'bool', 'bool', P])
    };
    // PartySelectScreenPresenterBase<object> shared code (dump.cs GenericInstMethod RVAs)
    var PS = { playInfo: 0x49f2d40, copyModal: 0x49f41f4, pasteModal: 0x49f4ad8, nameModal: 0x49f4de0, update: 0x49f4f6c };
    var O = {
      copyInfo: 0x188,   // PartySelectScreenPresenterBase._copyPartyInfo: every concrete screen's own fields start at 0x1C0, the base's last 7 fields sit below
      mInput: NAMEM.fieldOff('_inputField'), mCancel: NAMEM.fieldOff('_cancelButton'), mOk: NAMEM.fieldOff('_changeButton'), mText: NAMEM.fieldOff('_inputText'),
      vifCount: VIF.fieldOff('_textCountText'), btnText: TAP.fieldOff('_text'),
      eCode: ERR.fieldOff('code_'), eCtl: ERR.fieldOff('controlType_'), eMsg: ERR.fieldOff('message_'), eLang: ERR.fieldOff('clientLanguageId_'),
      pName: PINFO.fieldOff('partyName'), pUser: PINFO.fieldOff('userPartyName'),
      tText: TMPT.fieldOff('m_text'), tSize: TMPT.fieldOff('m_fontSize')
    };

    // ---- helpers ----
    function ok(p) { return !!p && !p.isNull(); }
    function alive(o) { return ok(o) && !!F.alive(o, NULL); }
    function rstr(p) { return il2.readStr(p); }
    function sstr(j) { if (!j.length) return F.concat(NULL, NULL, NULL); var o = null; for (var i = 0; i < j.length; i++) { var c = Memory.alloc(2); c.writeU16(j.charCodeAt(i)); var one = F.toStr(c, NULL); o = o ? F.concat(o, one, NULL) : one; } return o; }
    function comp(c, type) { var x = F.goComp(F.go(c, NULL), sstr(type), NULL); return ok(x) ? x : null; }
    function kids(t) { var o = [], n = F.nChild(t, NULL); for (var i = 0; i < n; i++) o.push(F.child(t, i, NULL)); return o; }
    function tmpText(tm) { return rstr(tm.add(O.tText).readPointer()) || ''; }
    function setTmp(tm, s) {   // keep the game's localisation off our text, then the real SetText
      var ad = comp(tm, 'TextMeshProLocalizeTextAdapter'); if (ad) F.enabled(ad, 0, NULL);
      F.setText(tm, sstr(s), NULL);
    }
    function nameOf(p) { if (!ok(p)) return null; return rstr(p.add(O.pUser).readPointer()) || rstr(p.add(O.pName).readPointer()); }
    function setName(p, s) { var v = sstr(s); p.add(O.pUser).writePointer(v); p.add(O.pName).writePointer(v); }
    function kname(o) { try { return o.readPointer().add(0x10).readPointer().readUtf8String(); } catch (e) { return '?'; } }
    // a rect's centre / size in world units (no rotation in these windows)
    function rt(c) { return F.tr(c, NULL); }
    function size(c) { var t = rt(c), r = F.rect(t, NULL), s = F.lossy(t, NULL); return { w: r[2] * s[0], h: r[3] * s[1] }; }
    function centre(c) { var t = rt(c), r = F.rect(t, NULL), s = F.lossy(t, NULL), p = F.pos(t, NULL); return { x: p[0] + (r[0] + r[2] / 2) * s[0], y: p[1] + (r[1] + r[3] / 2) * s[1], z: p[2] }; }
    function setCentre(c, x, y) { var t = rt(c), now = centre(c), p = F.pos(t, NULL); F.setPos(t, [p[0] + (x - now.x), p[1] + (y - now.y), p[2]], NULL); }

    // the screen's own PartySelectScreenPresenterBase<T> (private methods are only found on the type that declares them)
    var psCache = {};
    function psMethod(screen, name, sig) {
      var k = screen.readPointer().toString() + ':' + name;
      if (psCache[k]) return psCache[k];
      var t = R.typeOf(screen);
      for (var i = 0; i < 8 && ok(t); i++) {
        if ((rstr(F.fullName(t, NULL)) || '').indexOf('Command.OutGame.Party.PartySelectScreenPresenterBase`1') === 0) return (psCache[k] = R.method(t, name, R.BF.InstAll, sig));
        t = F.baseType(t, NULL);
      }
      throw new Error('no PartySelectScreenPresenterBase above ' + kname(screen));
    }
    var SIG = {
      PlayInformationAsync: { ret: UT, args: [P, P] },                  // (CancellationToken, string)
      UpdatePartyInfoAsync: { ret: UT, args: [P, 'int', P, P] },        // (CancellationToken, int, PartyInfo, IPartyInfo)
      OpenPartyNameChangeModalAsync: { ret: UT, args: [P, 'int'] },     // (CancellationToken, int)
      OpenPartyPasteModalAsync: { ret: UT, args: [P] }                  // (CancellationToken)
    };
    function call(screen, name) { var a = Array.prototype.slice.call(arguments, 2); var m = psMethod(screen, name, SIG[name]); a.unshift(screen); return m.call.apply(null, a); }   // CancellationToken.None = NULL source

    // ---- main-thread delays (the CanvasUpdateRegistry.PerformUpdate pump) ----
    var q = [];
    function later(ms, fn, what) { q.push({ at: Date.now() + ms, fn: fn, what: what }); }
    HOOK.attach(rv(0x7149f60), { onEnter: function () {
      if (!q.length) return;
      var now = Date.now(), due = q.filter(function (x) { return x.at <= now; }); if (!due.length) return;
      q = q.filter(function (x) { return x.at > now; });
      due.forEach(function (x) { try { x.fn(); } catch (e) { wlog('! ' + (x.what || 'later') + ': ' + (e.stack || e)); } });
    } });

    var setupSeen = false, screen = null, copyAt = 0, shareAt = 0, pasteAt = 0, pasteModal = null, localBtn = null, localModal = null, vanilla = false, lastCode = null;
    try { lastCode = JSON.parse(File.readAllText(LAST)).code || null; } catch (e) {}
    // the Team Code popup's clipboard line (hooks live only while "!share" waits)
    var CLIP_LINE = 'The code has been copied to your clipboard.', textHooks = [], textLang = 129002, textUntil = 0, textLogs = 0;
    function disarmText() { textHooks.forEach(function (h) { try { if (h) h.detach(); } catch (e) {} }); textHooks = []; textUntil = 0; }
    function armText() {
      disarmText(); textLogs = 0; textUntil = Date.now() + 15000;
      ['Get', 'GetOrDefault'].forEach(function (n) {
        textHooks.push(HOOK.attach(LT.method(n, 1).addr, {
          onEnter: function (a) { this.id = a[1].toInt32(); },
          onLeave: function (r) {
            if (textLogs++ < 30) wlog('text lookup ' + n + '(' + this.id + ')');
            if (this.id !== textLang || r.isNull()) return;
            try {
              var t = rstr(r) || '';
              if (t.indexOf(CLIP_LINE) < 0) r.replace(sstr(t + '\n' + CLIP_LINE));
              wlog('Team Code popup text: ' + JSON.stringify(t) + ' + clipboard line');
            } catch (e) { wlog('! popup text: ' + e); }
            textUntil = Date.now() + 1000;
          } }));
      });
    }
    later(0, function tick() { if (textUntil && Date.now() > textUntil) disarmText(); later(500, tick, 'text timer'); }, 'text timer');

    // 1. Paste usable on every slot of a screen that has party buttons at all
    var flagLogs = 0;
    HOOK.attach(VIEW.method('SetPartyMenuButtonEnable', 5).addr, { onEnter: function (a) {
      // a0 view, a1 canChangeDisplay, a2 canCopy, a3 canPaste, a4 canEditParty, a5 canRecommendFormation
      var f = [1, 2, 3, 4, 5].map(function (i) { return a[i].toInt32() & 1; });
      if (flagLogs++ < 20) wlog('buttons: display ' + f[0] + ', copy ' + f[1] + ', paste ' + f[2] + ', edit ' + f[3] + ', recommend ' + f[4]);
      if (ON && !f[2] && (f[0] || f[1] || f[3] || f[4])) a[3] = ptr(1);
    } });

    // 2. Copy: the game's copy, then its "copied" banner, then "!share" for that party
    HOOK.attach(rv(PS.copyModal), { onEnter: function (a) { screen = a[0]; copyAt = Date.now(); } });
    HOOK.attach(rv(PS.playInfo), { onEnter: function (a) {
      if (!copyAt || Date.now() - copyAt > 30000 || !ON) return;
      if (screen && !a[0].equals(screen)) return;
      copyAt = 0;
      wlog('copy: the game copied the party (banner "' + rstr(a[2]) + '")');
      later(400, function () {
        var src = screen.add(O.copyInfo).readPointer();
        if (!ok(src)) { wlog('copy: no copied party on the screen (' + kname(screen) + '+0x188), nothing shared'); return; }
        var k = PINFO.klass(), ty = ok(k) ? R.typeFromClass(k) : R.type('Command.Work.PartyInfo, Command.Domain');
        var dup = function () { var c = F.uninit(ty, NULL); F.pinfoCtor(c, src, NULL); return c; };
        var target = dup(), renamed = dup();
        setName(renamed, '!share');
        shareAt = Date.now(); armText();
        wlog('copy: sending !share for "' + nameOf(src) + '" (' + kname(src) + ')');
        call(screen, 'UpdatePartyInfoAsync', NULL, -1, target, renamed);
      }, 'share');
    } });

    // 3. The server's answer: the team code is the error number
    HOOK.attach(ERR.method('pb::Google.Protobuf.IBufferMessage.InternalMergeFrom', 1).addr, {
      onEnter: function (a) { this.r = a[0]; },
      onLeave: function () {
        try {
          var o = this.r, num = o.add(O.eCode).readS32();
          wlog('server answer: code ' + num + ', control ' + o.add(O.eCtl).readS32() + ', language ' + o.add(O.eLang).readS64() + ', message ' + JSON.stringify(rstr(o.add(O.eMsg).readPointer()) || ''));
          if (!shareAt || Date.now() - shareAt > 30000 || num < 1000) return;
          shareAt = 0; lastCode = String(num);
          var lang = o.add(O.eLang).readS64().toNumber(); if (lang > 0) textLang = lang;
          try { var f = new File(LAST, 'w'); f.write(JSON.stringify({ code: lastCode, at: new Date().toISOString() })); f.close(); } catch (e) {}
          var code = lastCode;
          later(0, function () {
            F.copyBuf(sstr(code), NULL);
            wlog('team code ' + code + ' copied to the clipboard');
          }, 'code');
        } catch (e) { wlog('! answer: ' + e); }
      } });

    // 4. Paste: the rename window, as Paste/Import Team
    var pasteAddr = rv(PS.pasteModal), pasteOrig = nf(pasteAddr, UT, [P, P, P]);
    HOOK.replace(pasteAddr, new NativeCallback(function (self, ct, mi) {
      if (!ON || vanilla) { wlog('paste: the game\'s own (vanilla ' + vanilla + ')'); return pasteOrig(self, ct, mi); }
      screen = self; pasteAt = Date.now(); setupSeen = false;
      wlog('paste: code window (screen ' + self + ')');
      // Opened right here, in the game's own call, NOT from the later() pump: the pump runs inside an Interceptor
      // callback, where Frida fires no other hook. Once the window is cached the game sets it up synchronously inside
      // our call, so from the pump its Setup was never seen (11-18: laid out only the first time after the title).
      try { var r = call(screen, 'OpenPartyNameChangeModalAsync', NULL, -1); wlog('paste: rename window asked (task ' + r[0] + ', Setup seen ' + setupSeen + ')'); }
      catch (e) { wlog('! open code window: ' + e); }
      return [NULL, 0];   // a finished UniTask
    }, UT, [P, P, P]));

    function layoutWindow(m) {
      localBtn = null; localModal = null;
      var fld = m.add(O.mInput).readPointer(), cancel = m.add(O.mCancel).readPointer(), okb = m.add(O.mOk).readPointer();
      var countT = fld.add(O.vifCount).readPointer(); if (!alive(countT)) countT = null;
      var msgT = null, texts = [];
      (function walk(t, d) {
        if (d > 12) return;
        var tm = comp(t, 'TextMeshProUGUI');
        if (tm) {
          var s = tmpText(tm).trim(); texts.push(s);
          if (s === 'Change Party Name') setTmp(tm, 'Paste/Import Team');
          else if (s === 'Please enter a party name.') { msgT = tm; setTmp(tm, 'Enter a team code to import that team into this slot, or Paste the team you copied on this device.'); }
          else if (s === 'Confirm') setTmp(tm, 'Import');
        }
        kids(t).forEach(function (k) { walk(k, d + 1); });
      })(rt(m), 0);
      if (countT) setTmp(countT, '6 digits');
      wlog('code window texts: ' + JSON.stringify(texts).slice(0, 400));
      // the message: up by about two lines, clear of the box
      if (msgT) { var mr = rt(msgT), ap = F.getAP(mr, NULL); F.setAP(mr, [ap[0], ap[1] + msgT.add(O.tSize).readFloat() * 2.2], NULL); }
      else wlog('! message text not found');
      // Paste: a copy of Cancel, where the game's Confirm is; Import (the Confirm): centred under "6 digits".
      // Placed by rect centres: these buttons' pivots are not their middles (Android, 11-18).
      var copied = !!screen && ok(screen.add(O.copyInfo).readPointer());
      var btn = F.inst(cancel, F.parent(rt(cancel), NULL), NULL);
      var lbl = function () { try { setTmp(btn.add(O.btnText).readPointer(), 'Paste'); } catch (e) { wlog('! paste label: ' + e); } };
      lbl(); later(100, lbl, 'label'); later(400, lbl, 'label');
      if (!copied) F.btnEnable(btn, 0, 1, NULL);
      localBtn = btn; localModal = m;
      var okC = centre(okb); setCentre(btn, okC.x, okC.y);
      var boxC = centre(fld), under = countT ? centre(countT) : boxC, underH = countT ? size(countT).h : 0;
      setCentre(okb, boxC.x, under.y - underH / 2 - size(okb).h * 0.75);
      later(300, function () {
        var c = centre(okb), p2 = centre(btn), k = centre(cancel);
        wlog('code window laid out: box ' + boxC.x.toFixed(1) + ',' + boxC.y.toFixed(1) + ', import ' + c.x.toFixed(1) + ',' + c.y.toFixed(1) +
             ', cancel ' + k.x.toFixed(1) + ',' + k.y.toFixed(1) + ', paste ' + p2.x.toFixed(1) + ',' + p2.y.toFixed(1) + ', in-game copy ' + copied);
      }, 'layout log');
    }
    HOOK.attach(NAMEM.method('Setup', 3).addr, {
      onEnter: function (a) { this.m = a[0]; setupSeen = true; },
      onLeave: function () {
        if (!pasteAt || Date.now() - pasteAt > 5000) return;
        pasteAt = 0;
        var m = this.m; pasteModal = m;
        try {
          var fld = m.add(O.mInput).readPointer(), empty = sstr('');
          F.vifHint(fld, sstr('Team code'), NULL); F.vifText(fld, empty, NULL);
          m.add(O.mText).writePointer(empty);
        } catch (e) { wlog('! box: ' + e); }
        try { layoutWindow(m); } catch (e) { wlog('! code window layout: ' + (e.stack || e)); }
      } });
    HOOK.attach(TAP.method('OnPointerClick', 1).addr, { onEnter: function (a) {
      if (!localBtn || !a[0].equals(localBtn)) return;
      if (!screen || !ok(screen.add(O.copyInfo).readPointer())) { wlog('paste: nothing copied on this device'); return; }
      var m = localModal; localBtn = null; localModal = null; pasteModal = null;
      wlog('paste: Paste tapped, the game\'s own paste');
      later(0, function () {
        try { R.method(R.typeOf(m), 'Cancel', R.BF.InstAll | 64, { ret: 'void', args: [] }).call(m); } catch (e) { wlog('! close code window: ' + e); }
        later(350, function () { vanilla = true; try { call(screen, 'OpenPartyPasteModalAsync', NULL); } finally { vanilla = false; } }, 'vanilla paste');
      }, 'local paste');
    } });

    // the code window's Import (the rename window's Confirm): a code becomes "!copy <code>". Every rename is logged.
    HOOK.attach(rv(PS.update), { onEnter: function (a) {
      // a0 screen, a1 ct, a2 partyIndex, a3 targetPartyInfo (the party as it is), a4 updatedPartyInfo (the new name)
      wlog('rename request: slot ' + a[2].toInt32() + ', target "' + nameOf(a[3]) + '", updated "' + nameOf(a[4]) + '"');
      if (!pasteModal) return;
      var pm = pasteModal; pasteModal = null;
      if (!alive(pm)) return;
      var typed = rstr(pm.add(O.mText).readPointer());
      var mm = typed && /^\s*(?:!copy\s+)?([0-9A-Za-z]{4,16})\s*$/.exec(typed);
      if (!mm) { wlog('paste: "' + typed + '" is not a team code, sent as typed'); return; }
      [a[3], a[4]].forEach(function (p) { if (nameOf(p) === typed) { setName(p, '!copy ' + mm[1]); wlog('paste: sending !copy ' + mm[1]); } });
    } });

    wlog('ready (on=' + ON + ', last code ' + lastCode + ')');
  } catch (e) { wlog('NOT installed: ' + (e.stack || e)); }
})();
