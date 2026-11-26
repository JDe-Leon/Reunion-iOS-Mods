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

var __MAP={"Command.Battle.CharacterStatusEffectIconPresenter":{"idx":15531,"methods":{"Setup":[{"rva":16445404,"argc":1,"ret":"void","params":["ICharacter"]}],"Cleanup":[{"rva":16457216,"argc":0,"ret":"void","params":[]}],"CleanupPermanentBuff":[{"rva":16460604,"argc":0,"ret":"void","params":[]}],"CleanupForceGauge":[{"rva":16461544,"argc":0,"ret":"void","params":[]}],"UpdateIconsActive":[{"rva":16462852,"argc":0,"ret":"void","params":[]}],"CleanupResistIcons":[{"rva":16458928,"argc":0,"ret":"void","params":[]}],"ApplyBuffDebuffIcon":[{"rva":16453016,"argc":6,"ret":"void","params":["SkillBuffDeBuffType","int","float","bool","bool","bool"]}],"ApplyStatusConditionIcon":[{"rva":16453928,"argc":2,"ret":"void","params":["SkillStatusConditionType","float"]}],"ApplyStatusChangeIcon":[{"rva":16454472,"argc":2,"ret":"void","params":["SkillStatusChangeType","float"]}],"ApplyInvincibleIcon":[{"rva":16455052,"argc":2,"ret":"void","params":["bool","float"]}],"ApplyResistUpDamageIcon":[{"rva":16465100,"argc":1,"ret":"void","params":["SkillResistDamageType"]}],"ApplyResistDownDamageIcon":[{"rva":16465532,"argc":1,"ret":"void","params":["SkillResistDamageType"]}],"ApplyResistUpDebuffIcon":[{"rva":16465964,"argc":1,"ret":"void","params":["SkillBuffDeBuffType"]}],"ApplyResistDownDebuffIcon":[{"rva":16466400,"argc":1,"ret":"void","params":["SkillBuffDeBuffType"]}],"ApplyResistElementIcon":[{"rva":16466836,"argc":1,"ret":"void","params":["ElementType"]}],"ApplyWeakElementIcon":[{"rva":16467272,"argc":1,"ret":"void","params":["ElementType"]}],"ApplyResistUpStatusConditionIcon":[{"rva":16467708,"argc":1,"ret":"void","params":["SkillStatusConditionType"]}],"ApplyResistDownStatusConditionIcon":[{"rva":16468144,"argc":1,"ret":"void","params":["SkillStatusConditionType"]}],"ApplyPermanentBuffDebuffParameterIcon":[{"rva":16468580,"argc":2,"ret":"void","params":["ParameterType","bool"]}],"ApplyPermanentBuffDebuffElementDamageIcon":[{"rva":16469152,"argc":2,"ret":"void","params":["ElementType","bool"]}],"ApplyForceGaugeParameterIcon":[{"rva":16469724,"argc":2,"ret":"void","params":["ParameterType","BoolType"]}],"ApplyForceGaugeElementAttackIcon":[{"rva":16470300,"argc":2,"ret":"void","params":["ElementType","BoolType"]}],"ApplyForceGaugeElementDefenseIcon":[{"rva":16470876,"argc":2,"ret":"void","params":["ElementType","BoolType"]}],"SetupActiveIconInfo":[{"rva":16463596,"argc":9,"ret":"void","params":["StatusEffectIcon","int","float","Sprite","bool","int","bool","bool","bool"]}],"CleanupActiveIconInfo":[{"rva":16458084,"argc":2,"ret":"void","params":["StatusEffectIcon","bool cancel ="]}],"DisableIcon":[{"rva":16471468,"argc":2,"ret":"void","params":["StatusEffectIcon","CharacterStatusEffectIconPresenter.ActiveIconInfo"]}],"OnDestroy":[{"rva":16471748,"argc":0,"ret":"void","params":[]}],".ctor":[{"rva":16471848,"argc":0,"ret":"void","params":[]}]},"fields":{"_statusEffectIconTemplate":{"off":24,"type":"StatusEffectIcon"},"_instantiateTransform":{"off":32,"type":"Transform"},"_alternateTime":{"off":40,"type":"float"},"_horizontalLayoutGroup":{"off":48,"type":"CommandHorizontalLayoutGroup"},"_characterInformationPresenter":{"off":56,"type":"CharacterInformationPresenter"},"_buffDebuffIcons":{"off":64,"type":"Dictionary<int, StatusEffectIcon>"},"_statusConditionIcons":{"off":72,"type":"Dictionary<int, StatusEffectIcon>"},"_statusChangeIcons":{"off":80,"type":"Dictionary<int, StatusEffectIcon>"},"_invincibleIcon":{"off":88,"type":"StatusEffectIcon"},"_resistResistUpDamageInfoIcons":{"off":96,"type":"Dictionary<int, StatusEffectIcon>"},"_resistResistDownDamageInfoIcons":{"off":104,"type":"Dictionary<int, StatusEffectIcon>"},"_resistDebuffUpTypeIcons":{"off":112,"type":"Dictionary<int, StatusEffectIcon>"},"_resistDebuffDownTypeIcons":{"off":120,"type":"Dictionary<int, StatusEffectIcon>"},"_resistElementTypeIcons":{"off":128,"type":"Dictionary<int, StatusEffectIcon>"},"_weakElementTypeIcons":{"off":136,"type":"Dictionary<int, StatusEffectIcon>"},"_resistUpSkillStatusConditionTypeIcons":{"off":144,"type":"Dictionary<int, StatusEffectIcon>"},"_resistDownSkillStatusConditionTypeIcons":{"off":152,"type":"Dictionary<int, StatusEffectIcon>"},"_permanentBuffParameterUpTypeIcons":{"off":160,"type":"Dictionary<int, StatusEffectIcon>"},"_permanentBuffParameterDownTypeIcons":{"off":168,"type":"Dictionary<int, StatusEffectIcon>"},"_permanentBuffElementDamageUpTypeIcons":{"off":176,"type":"Dictionary<int, StatusEffectIcon>"},"_permanentBuffElementDamageDownTypeIcons":{"off":184,"type":"Dictionary<int, StatusEffectIcon>"},"_forceGaugeParameterUpIcons":{"off":192,"type":"Dictionary<int, StatusEffectIcon>"},"_forceGaugeParameterDownIcons":{"off":200,"type":"Dictionary<int, StatusEffectIcon>"},"_forceGaugeElementAttackUpIcons":{"off":208,"type":"Dictionary<int, StatusEffectIcon>"},"_forceGaugeElementAttackDownIcons":{"off":216,"type":"Dictionary<int, StatusEffectIcon>"},"_forceGaugeElementDefenseUpIcons":{"off":224,"type":"Dictionary<int, StatusEffectIcon>"},"_forceGaugeElementDefenseDownIcons":{"off":232,"type":"Dictionary<int, StatusEffectIcon>"},"_displayIndex":{"off":240,"type":"int"},"_timeLayer":{"off":248,"type":"TimeLayer"},"_setupDisposables":{"off":256,"type":"LiteDisposable"},"_activeIconInfos":{"off":264,"type":"List<CharacterStatusEffectIconPresenter.ActiveIconInfo>"},"_activeIconUpdateSubject":{"off":272,"type":"Subject<int>"},"_inActiveConditionInfos":{"off":280,"type":"List<StatusConditionModel.ActiveInfo>"},"_inActiveChangeInfos":{"off":288,"type":"List<StatusChangeModel.ActiveInfo>"},"initialized":{"off":296,"type":"bool"}}},"Command.Entity.ErrorResponse":{"idx":19622,"methods":{"get_Parser":[{"rva":37385124,"argc":0,"ret":"MessageParser<ErrorResponse>","params":[]}],"get_Descriptor":[{"rva":37385216,"argc":0,"ret":"MessageDescriptor","params":[]}],"pb::Google.Protobuf.IMessage.get_Descriptor":[{"rva":37385480,"argc":0,"ret":"MessageDescriptor","params":[]}],".ctor":[{"rva":37385560,"argc":0,"ret":"void","params":[]},{"rva":37385744,"argc":1,"ret":"void","params":["ErrorResponse"]}],"Clone":[{"rva":37385940,"argc":0,"ret":"ErrorResponse","params":[]}],"get_Code":[{"rva":37386048,"argc":0,"ret":"int","params":[]}],"set_Code":[{"rva":37386056,"argc":1,"ret":"void","params":["int"]}],"get_ControlType":[{"rva":37386064,"argc":0,"ret":"ErrorControlType","params":[]}],"set_ControlType":[{"rva":37386072,"argc":1,"ret":"void","params":["ErrorControlType"]}],"get_Message":[{"rva":37386080,"argc":0,"ret":"string","params":[]}],"set_Message":[{"rva":37386088,"argc":1,"ret":"void","params":["string"]}],"get_IsDisplayCode":[{"rva":37386224,"argc":0,"ret":"bool","params":[]}],"set_IsDisplayCode":[{"rva":37386232,"argc":1,"ret":"void","params":["bool"]}],"get_ClientLanguageId":[{"rva":37386240,"argc":0,"ret":"long","params":[]}],"set_ClientLanguageId":[{"rva":37386248,"argc":1,"ret":"void","params":["long"]}],"get_ClientTitleLanguageId":[{"rva":37386256,"argc":0,"ret":"long","params":[]}],"set_ClientTitleLanguageId":[{"rva":37386264,"argc":1,"ret":"void","params":["long"]}],"Equals":[{"rva":37386272,"argc":1,"ret":"bool","params":["object"]},{"rva":37386384,"argc":1,"ret":"bool","params":["ErrorResponse"]}],"GetHashCode":[{"rva":37386644,"argc":0,"ret":"int","params":[]}],"ToString":[{"rva":37386992,"argc":0,"ret":"string","params":[]}],"WriteTo":[{"rva":37387092,"argc":1,"ret":"void","params":["CodedOutputStream"]}],"pb::Google.Protobuf.IBufferMessage.InternalWriteTo":[{"rva":37387128,"argc":1,"ret":"void","params":["WriteContext"]}],"CalculateSize":[{"rva":37387568,"argc":0,"ret":"int","params":[]}],"MergeFrom":[{"rva":37388020,"argc":1,"ret":"void","params":["ErrorResponse"]},{"rva":37388260,"argc":1,"ret":"void","params":["CodedInputStream"]}],"pb::Google.Protobuf.IBufferMessage.InternalMergeFrom":[{"rva":37388296,"argc":1,"ret":"void","params":["ParseContext"]}],".cctor":[{"rva":37388788,"argc":0,"ret":"void","params":[]}]},"fields":{"_parser":{"off":0,"type":"MessageParser<ErrorResponse>"},"_unknownFields":{"off":16,"type":"UnknownFieldSet"},"code_":{"off":24,"type":"int"},"controlType_":{"off":28,"type":"ErrorControlType"},"message_":{"off":32,"type":"string"},"isDisplayCode_":{"off":40,"type":"bool"},"clientLanguageId_":{"off":48,"type":"long"},"clientTitleLanguageId_":{"off":56,"type":"long"},"_repeated_clientLanguageArgList_codec":{"off":8,"type":"FieldCodec<string>"},"clientLanguageArgList_":{"off":64,"type":"RepeatedField<string>"}}},"Command.OutGame.Option.OptionLeftContent":{"idx":3837,"methods":{"Setup":[{"rva":24122068,"argc":1,"ret":"void","params":["OptionContentType[]"]}],"Select":[{"rva":24124688,"argc":1,"ret":"void","params":["OptionContentType"]}],"OnSelectToggleChangedAsObservable":[{"rva":24124852,"argc":0,"ret":"IObservable<ValueTuple<OptionContentType, OptionContentType>>","params":[]}],"Refresh":[{"rva":24125072,"argc":1,"ret":"void","params":["OptionContentType[]"]}],".ctor":[{"rva":24125912,"argc":0,"ret":"void","params":[]}],"<OnSelectToggleChangedAsObservable>b__6_0":[{"rva":24126060,"argc":1,"ret":"ValueTuple<OptionContentType, OptionContentType>","params":["ToggleButton"]}]},"fields":{"_toggleButtonGroup":{"off":24,"type":"ToggleButtonGroup"},"_optionModalTabPrefab":{"off":32,"type":"OptionModalTab"},"_cachedButtons":{"off":40,"type":"Dictionary<OptionContentType, OptionModalTab>"},"_currentOptionContentType":{"off":48,"type":"OptionContentType"}}},"Command.OutGame.Option.OptionMainContentGame":{"idx":3930,"methods":{"get_EnableRecommendText":[{"rva":24280752,"argc":0,"ret":"bool","params":[]}],"SetupInternal":[{"rva":24280760,"argc":4,"ret":"void","params":["OptionType","ModalManager","Scrollbar","OptionModalPresenter.IOptionModalSetupParameter"]}],"OnDestroy":[{"rva":24282540,"argc":0,"ret":"void","params":[]}],"ApplyView":[{"rva":24282592,"argc":3,"ret":"void","params":["OptionType","OptionSettingGame","bool immediate ="]}],"OnInit":[{"rva":24282808,"argc":2,"ret":"void","params":["OptionType","OptionSettingGame"]}],"QualityLevelToToggleIndex":[{"rva":24282784,"argc":1,"ret":"int","params":["QualitySettingsManager.Level"]}],"ToggleIndexToQualityLevel":[{"rva":24284040,"argc":1,"ret":"QualitySettingsManager.Level","params":["int"]}],"SetupGroup":[{"rva":24282184,"argc":1,"ret":"void","params":["OptionType"]}],"SetupRecommendText":[{"rva":24282452,"argc":1,"ret":"void","params":["QualitySettingsManager.Level"]}],"OnUpdateQualityLevel":[{"rva":24284060,"argc":1,"ret":"void","params":["OptionType"]}],".ctor":[{"rva":24284248,"argc":0,"ret":"void","params":[]}]},"fields":{"_weaponAutoChangeGroup":{"off":128,"type":"Transform"},"_dialogDisplaySettingGroup":{"off":136,"type":"Transform"},"_dialogGroup":{"off":144,"type":"Transform"},"_qualityLevelToggleButtonGroup":{"off":152,"type":"ToggleButtonGroup"},"_weaponAutoChangeSwitchButton":{"off":160,"type":"SwitchButton"},"_weaponConversionDialogSwitchButton":{"off":168,"type":"SwitchButton"},"_purchaseAlertSwitchButton":{"off":176,"type":"SwitchButton"},"_recommendTextLocators":{"off":184,"type":"Transform[]"},"_recommendText":{"off":192,"type":"RectTransform"},"_outGameSaveParameter":{"off":200,"type":"OutGameSaveParameter"}}},"Command.OutGame.Option.OptionModalLayoutContent":{"idx":3844,"methods":{"get_HeaderContentParent":[{"rva":24135232,"argc":0,"ret":"Transform","params":[]}],"get_MainContentParent":[{"rva":24135240,"argc":0,"ret":"Transform","params":[]}],"get_FooterContentParent":[{"rva":24135248,"argc":0,"ret":"Transform","params":[]}],"get_ExtraContentParent":[{"rva":24135256,"argc":0,"ret":"Transform","params":[]}],"get_Scroller":[{"rva":24135264,"argc":0,"ret":"CommandScrollRect","params":[]}],"get_Scrollbar":[{"rva":24135272,"argc":0,"ret":"Scrollbar","params":[]}],"get_ScrollbarRootTransform":[{"rva":24135280,"argc":0,"ret":"RectTransform","params":[]}],"get_OptionLeftContent":[{"rva":24135288,"argc":0,"ret":"OptionLeftContent","params":[]}],"get_ScrollDividers":[{"rva":24135296,"argc":0,"ret":"GameObject[]","params":[]}],".ctor":[{"rva":24135304,"argc":0,"ret":"void","params":[]}]},"fields":{"_headerContentParent":{"off":24,"type":"Transform"},"_mainContentParent":{"off":32,"type":"Transform"},"_footerContentParent":{"off":40,"type":"Transform"},"_extraContentParent":{"off":48,"type":"Transform"},"_scroller":{"off":56,"type":"CommandScrollRect"},"_scrollbar":{"off":64,"type":"Scrollbar"},"_scrollbarRootTransform":{"off":72,"type":"RectTransform"},"_optionLeftContent":{"off":80,"type":"OptionLeftContent"},"_scrollDividers":{"off":88,"type":"GameObject[]"}}},"Command.OutGame.Option.OptionModalPresenter":{"idx":3860,"methods":{"get_CancelValue":[{"rva":24135312,"argc":0,"ret":"OptionResultType","params":[]}],"Setup":[{"rva":24135320,"argc":1,"ret":"void","params":["OptionType"]},{"rva":24135872,"argc":2,"ret":"void","params":["OptionType","OptionContentType"]},{"rva":24135472,"argc":3,"ret":"void","params":["OptionType","OptionContentType","OptionModalPresenter.IOptionModalSetupParameter"]}],"RefreshModalAsync":[{"rva":24135888,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"OnActionAsync":[{"rva":24136272,"argc":0,"ret":"IObservable<OptionResultType>","params":[]}],"OnDestroyInternal":[{"rva":24136724,"argc":0,"ret":"void","params":[]}],"ModalWillOpenAsync":[{"rva":24136860,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"ModalWillCloseAsync":[{"rva":24137244,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"SetupOption":[{"rva":24137628,"argc":3,"ret":"void","params":["OptionModalPresenter.OptionSet","OptionType","OptionModalPresenter.IOptionModalSetupParameter"]}],"SetupOptionContent":[{"rva":24139624,"argc":4,"ret":"void","params":["OptionModalPresenter.OptionContentSet","OptionContentType","OptionType","OptionModalPresenter.IOptionModalSetupParameter"]}],"ActivateContentAsync":[{"rva":24140868,"argc":4,"ret":"UniTask","params":["CancellationToken","OptionContentType","OptionType","OptionModalPresenter.IOptionModalSetupParameter"]}],"SendLogAsync":[{"rva":24141292,"argc":3,"ret":"UniTask","params":["CancellationToken","OptionType","OptionContentType"]},{"rva":24141700,"argc":3,"ret":"UniTask","params":["CancellationToken","OptionType","Dictionary<string, string>"]}],"RefreshOption":[{"rva":24142088,"argc":1,"ret":"void","params":["OptionModalPresenter.OptionSet"]}],"GetDesplayOptionTypesAsync":[{"rva":24142160,"argc":2,"ret":"UniTask<OptionContentType[]>","params":["CancellationToken","OptionModalPresenter.OptionSet"]}],".ctor":[{"rva":24142388,"argc":0,"ret":"void","params":[]}],"<SetupOption>b__20_0":[{"rva":24142936,"argc":1,"ret":"void","params":["OptionResultType"]}],"<SetupOptionContent>b__21_0":[{"rva":24143036,"argc":1,"ret":"UniTask","params":["CancellationToken"]}]},"fields":{"_optionDictionary":{"off":120,"type":"SerializableDictionary<OptionType, OptionModalPresenter.OptionSet>"},"_optionContentDictionary":{"off":128,"type":"SerializableDictionary<OptionContentType, OptionModalPresenter.OptionContentSet>"},"_view":{"off":136,"type":"OptionModalView"},"_contentTypeChangedSubject":{"off":144,"type":"Subject<ValueTuple<OptionContentType, OptionMainContent>>"},"_resultSubject":{"off":152,"type":"Subject<OptionResultType>"},"_setupDisposables":{"off":160,"type":"LiteDisposable"},"_cachedMainContent":{"off":168,"type":"Dictionary<OptionContentType, OptionMainContent>"},"_initialOptionType":{"off":176,"type":"OptionType"},"_initialOptionContentType":{"off":180,"type":"OptionContentType"},"_parameter":{"off":184,"type":"OptionModalPresenter.IOptionModalSetupParameter"}}},"Command.OutGame.Option.OptionModalTab":{"idx":3861,"methods":{"get_ToggleButton":[{"rva":24166496,"argc":0,"ret":"ToggleButton","params":[]}],"SetText":[{"rva":24122380,"argc":1,"ret":"void","params":["OptionContentType"]}],".ctor":[{"rva":24166504,"argc":0,"ret":"void","params":[]}]},"fields":{"_toggleButton":{"off":24,"type":"ToggleButton"},"_text":{"off":32,"type":"TextMeshProUGUI"}}},"Command.OutGame.Option.OptionModalView":{"idx":3862,"methods":{"get_OnTabChangedAsObservable":[{"rva":24166512,"argc":0,"ret":"IObservable<ValueTuple<OptionContentType, OptionContentType>>","params":[]}],"get_CurrentLayoutContent":[{"rva":24166520,"argc":0,"ret":"OptionModalLayoutContent","params":[]}],"set_CurrentLayoutContent":[{"rva":24166528,"argc":1,"ret":"void","params":["OptionModalLayoutContent"]}],"SetupOptionView":[{"rva":24138804,"argc":4,"ret":"ValueTuple<OptionHeaderContent, OptionFooterContent, OptionExtraContent>","params":["OptionContentType[]","OptionHeaderContent","OptionFooterContent","OptionExtraContent"]}],"RefreshOptionView":[{"rva":24142124,"argc":1,"ret":"void","params":["OptionContentType[]"]}],"SetTitle":[{"rva":24139592,"argc":1,"ret":"void","params":["string"]}],"SetupOptionContentView":[{"rva":24140668,"argc":1,"ret":"OptionMainContent","params":["OptionMainContent"]}],"ActivateContent":[{"rva":24152756,"argc":1,"ret":"void","params":["OptionContentType"]},{"rva":24152316,"argc":2,"ret":"void","params":["OptionContentType","float"]}],"SetActiveScrollDivider":[{"rva":24166536,"argc":1,"ret":"void","params":["OptionContentType"]}],"OnDestroy":[{"rva":24166712,"argc":0,"ret":"void","params":[]}],".ctor":[{"rva":24166812,"argc":0,"ret":"void","params":[]}],"<SetupOptionView>b__11_0":[{"rva":24167020,"argc":1,"ret":"void","params":["ValueTuple<OptionContentType, OptionContentType>"]}]},"fields":{"_normalLayout":{"off":24,"type":"OptionModalLayoutContent"},"_headerLayout":{"off":32,"type":"OptionModalLayoutContent"},"_titleText":{"off":40,"type":"TextMeshProUGUI"},"_tabChangeSubject":{"off":48,"type":"Subject<ValueTuple<OptionContentType, OptionContentType>>"},"_setupDisposables":{"off":56,"type":"CompositeDisposable"}}},"Command.OutGame.Party.PartyEditChangePartyNameModalPresenter":{"idx":6215,"methods":{"get_CancelValue":[{"rva":29739648,"argc":0,"ret":"IPartyInfo","params":[]}],"Setup":[{"rva":29739656,"argc":3,"ret":"void","params":["IPartyInfo","int","Func<CancellationToken, int, PartyInfo, IPartyInfo, UniTask>"]}],"OnActionAsync":[{"rva":29741296,"argc":0,"ret":"IObservable<IPartyInfo>","params":[]}],"OnDestroyInternal":[{"rva":29741984,"argc":0,"ret":"void","params":[]}],"SetEvent":[{"rva":29740612,"argc":0,"ret":"void","params":[]}],".ctor":[{"rva":29742012,"argc":0,"ret":"void","params":[]}],"<OnActionAsync>b__12_0":[{"rva":29742240,"argc":1,"ret":"IPartyInfo","params":["SingleTapButton"]}],"<SetEvent>b__14_0":[{"rva":29742256,"argc":1,"ret":"void","params":["string"]}],"<SetEvent>b__14_1":[{"rva":29742360,"argc":1,"ret":"void","params":["string"]}],"<SetEvent>b__14_2":[{"rva":29742400,"argc":1,"ret":"UniTask","params":["CancellationToken"]}]},"fields":{"_inputField":{"off":120,"type":"ValidateInputField"},"_cancelButton":{"off":128,"type":"TintButton"},"_changeButton":{"off":136,"type":"TintButton"},"_inputText":{"off":144,"type":"string"},"_partyInfo":{"off":152,"type":"IPartyInfo"},"_eventDisposables":{"off":160,"type":"CompositeDisposable"},"_changeSubject":{"off":168,"type":"Subject<IPartyInfo>"},"_onTapAction":{"off":176,"type":"Func<CancellationToken, int, PartyInfo, IPartyInfo, UniTask>"},"_partyIndex":{"off":184,"type":"int"}}},"Command.OutGame.Party.PartySelectScreenView":{"idx":6525,"methods":{"get_OnTapPasteObservable":[{"rva":30519712,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_OnTapCopyObservable":[{"rva":30519748,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_OnTapPartyNameObservable":[{"rva":30519784,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_OnDisableTapPasteObservable":[{"rva":30519820,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_OnDisableTapCopyObservable":[{"rva":30519856,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_OnDisableTapPartyNameObservable":[{"rva":30519892,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_OnTapPartyMemberChangeObservable":[{"rva":30519928,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_OnDisableTapPartyMemberChangeObservable":[{"rva":30519964,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_OnTapMemberChangeObservable1":[{"rva":30520000,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_OnDisableTapMemberChangeObservable1":[{"rva":30520036,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_OnTapMemberChangeObservable2":[{"rva":30520072,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_OnDisableTapMemberChangeObservable2":[{"rva":30520108,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_OnTapPartyMemberChangeDecideObservable":[{"rva":30520144,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_OnTapChangeDisplayTypeObservable":[{"rva":30520180,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_OnDisableTapChangeDisplayTypeObservable":[{"rva":30520216,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_OnTapSelectFormationObservable":[{"rva":30520252,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_OnDisableTapSelectFormationObservable":[{"rva":30520288,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_OnTapRightCellObservable":[{"rva":30520324,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_OnTapLeftCellObservable":[{"rva":30520360,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_OnTapEventBonusDetailObservable":[{"rva":30520396,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_OnTapTtemplatePartyCreationObservable":[{"rva":30520432,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_OnPartyMemberChangeObservable":[{"rva":30520468,"argc":0,"ret":"IObservable<bool>","params":[]}],"SetPartyMemberChangeActive":[{"rva":30520476,"argc":3,"ret":"void","params":["bool","bool","bool"]}],"SetPartyMenuButtonEnable":[{"rva":30520724,"argc":5,"ret":"void","params":["bool","bool","bool","bool","bool"]}],"SetActivePartyMoveCellButton":[{"rva":30520924,"argc":1,"ret":"void","params":["bool"]}],"SetActiveChangeDisplayTypeButton":[{"rva":30521036,"argc":1,"ret":"void","params":["bool"]}],"SetActivePartyMemberChangeButton":[{"rva":30521048,"argc":1,"ret":"void","params":["bool"]}],"SetActiveRecommendButton":[{"rva":30521060,"argc":1,"ret":"void","params":["bool"]}],"SetRecommendButtonDead":[{"rva":30521072,"argc":1,"ret":"void","params":["bool"]}],"SetTotalPower":[{"rva":30521104,"argc":1,"ret":"void","params":["long"]}],"SetPartyName":[{"rva":30521616,"argc":1,"ret":"void","params":["string"]}],"SetMemberChangeButton1Enable":[{"rva":30521648,"argc":1,"ret":"void","params":["bool"]}],"SetMemberChangeButton2Enable":[{"rva":30521680,"argc":1,"ret":"void","params":["bool"]}],"SetPartyMemberCaution":[{"rva":30521712,"argc":3,"ret":"void","params":["bool","int","int"]}],"SetActiveEventBonusDetailButton":[{"rva":30521908,"argc":1,"ret":"void","params":["bool"]}],"GetTutorialRectTransform":[{"rva":30521920,"argc":0,"ret":"RectTransform","params":[]}],"OnDestroy":[{"rva":30521932,"argc":0,"ret":"void","params":[]}],".ctor":[{"rva":30522016,"argc":0,"ret":"void","params":[]}]},"fields":{"_totalPowerText":{"off":24,"type":"TextMeshProUGUI"},"_partyNameText":{"off":32,"type":"TextMeshProUGUI"},"_pasteButton":{"off":40,"type":"TintButton"},"_copyButton":{"off":48,"type":"TintButton"},"_partyNameButton":{"off":56,"type":"TintButton"},"_partyMemberChangeButton":{"off":64,"type":"TintButton"},"_memberChangeButton1":{"off":72,"type":"TintButton"},"_memberChangeButton2":{"off":80,"type":"TintButton"},"_partyMemberChangeDecideButton":{"off":88,"type":"TintButton"},"_recommendFormationButton":{"off":96,"type":"TintButton"},"_templatePartyCreationButton":{"off":104,"type":"TintButton"},"_changeDisplayTypeButton":{"off":112,"type":"TintButton"},"_rightCellButton":{"off":120,"type":"TintButton"},"_leftCellButton":{"off":128,"type":"TintButton"},"_partyMemberCaution":{"off":136,"type":"TextMeshProUGUI"},"_eventBonusButton":{"off":144,"type":"TintButton"},"_partyMemberChangeSubject":{"off":152,"type":"Subject<bool>"}}},"Command.UI.CommandScrollRect":{"idx":11052,"methods":{"get_IsDragging":[{"rva":9247356,"argc":0,"ret":"bool","params":[]}],"set_IsDragging":[{"rva":9247364,"argc":1,"ret":"void","params":["bool"]}],"SetParentScrollRect":[{"rva":9247372,"argc":1,"ret":"void","params":["CommandScrollRect"]}],"Awake":[{"rva":9247384,"argc":0,"ret":"void","params":[]}],"SetDragEnabled":[{"rva":9247504,"argc":1,"ret":"void","params":["bool"]}],"OnScroll":[{"rva":9247512,"argc":1,"ret":"void","params":["PointerEventData"]}],"OnInitializePotentialDrag":[{"rva":9247920,"argc":1,"ret":"void","params":["PointerEventData"]}],"OnBeginDrag":[{"rva":9248088,"argc":1,"ret":"void","params":["PointerEventData"]}],"OnDrag":[{"rva":9248296,"argc":1,"ret":"void","params":["PointerEventData"]}],"OnEndDrag":[{"rva":9248612,"argc":1,"ret":"void","params":["PointerEventData"]}],"IsParentScroll":[{"rva":9247648,"argc":3,"ret":"bool","params":["Vector2","PointerEventData","bool"]}],"OnRectTransformDimensionsChange":[{"rva":9248736,"argc":0,"ret":"void","params":[]}],".ctor":[{"rva":9248968,"argc":0,"ret":"void","params":[]}]},"fields":{"onPotentialDrag":{"off":296,"type":"Action"},"onRectChanged":{"off":304,"type":"Action"},"_isDragEnabled":{"off":312,"type":"bool"},"_previousRect":{"off":316,"type":"Rect"},"_parentScrollRect":{"off":336,"type":"CommandScrollRect"},"_isNotifyParentScrollStart":{"off":344,"type":"bool"},"_isChildScrolling":{"off":345,"type":"bool"}}},"Command.UI.LocalizeText":{"idx":10258,"methods":{"get_CategoryName":[{"rva":7663700,"argc":0,"ret":"string","params":[]}],"set_CategoryName":[{"rva":7663708,"argc":1,"ret":"void","params":["string"]}],"Setup":[{"rva":7656892,"argc":1,"ret":"void","params":["string"]}],"Get":[{"rva":7663716,"argc":1,"ret":"string","params":["long"]}],"GetOrDefault":[{"rva":7663856,"argc":1,"ret":"string","params":["long"]}],".ctor":[{"rva":7655684,"argc":0,"ret":"void","params":[]}]},"fields":{"data":{"off":16,"type":"List<LocalizeTextData>"},"_dataTable":{"off":24,"type":"ListDictionary<long, string>"}}},"Command.UI.NumericStepper":{"idx":10501,"methods":{"get_CurrentSelectedCount":[{"rva":8073440,"argc":0,"ret":"IReadOnlyReactiveProperty<long>","params":[]}],"get_OnTapUpButtonForDisableStateAsObservable":[{"rva":8073448,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"get_DefaultSelectableMaxCount":[{"rva":8073484,"argc":0,"ret":"long","params":[]}],"get_ColorAnimationGraphics":[{"rva":8073492,"argc":0,"ret":"Graphic[]","params":[]}],"Setup":[{"rva":8073700,"argc":9,"ret":"void","params":["bool","long","long selectedCount =","long minCount =","long stepCount =","Nullable<long>","bool isEnable =","int digitsCount =","bool isUseSelectableMaxForSlider ="]}],"ResetSelectedCount":[{"rva":8077128,"argc":0,"ret":"void","params":[]}],"SetSelectedCount":[{"rva":8077168,"argc":1,"ret":"void","params":["long"]}],"SetSelectableMaxCount":[{"rva":8077212,"argc":1,"ret":"void","params":["Nullable<long>"]}],"SetupEvent":[{"rva":8074308,"argc":0,"ret":"void","params":[]}],"SetDisableCountUp":[{"rva":8077504,"argc":1,"ret":"void","params":["bool"]}],"SetEnable":[{"rva":8076720,"argc":1,"ret":"void","params":["bool"]}],"PlayFocusAnimationAsync":[{"rva":8077748,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"GetButtons":[{"rva":8078128,"argc":0,"ret":"List<SingleTapButton>","params":[]}],"OnDestroy":[{"rva":8078460,"argc":0,"ret":"void","params":[]}],"GetMaxSelectableCount":[{"rva":8078628,"argc":1,"ret":"int","params":["int"]}],"SetupSlider":[{"rva":8076572,"argc":3,"ret":"void","params":["long","long selectedCount =","long minCount ="]}],"ChangeCount":[{"rva":8078672,"argc":2,"ret":"void","params":["long","bool"]}],"SetCount":[{"rva":8076048,"argc":1,"ret":"void","params":["long"]}],"RefreshView":[{"rva":8076164,"argc":0,"ret":"void","params":[]}],"SetMaxSelectCount":[{"rva":8075660,"argc":2,"ret":"void","params":["long","int"]}],"SetMinSelectCount":[{"rva":8075900,"argc":1,"ret":"void","params":["long"]}],"LongTapLoopAction":[{"rva":8078952,"argc":2,"ret":"void","params":["long","bool"]}],"StartColorTween":[{"rva":8077512,"argc":3,"ret":"void","params":["Graphic","Color","float duration ="]}],"GetTextMeshProTextStyleType":[{"rva":8078780,"argc":1,"ret":"TextMeshProTextStyleType","params":["TextMeshProTextStyleType"]}],".ctor":[{"rva":8079436,"argc":0,"ret":"void","params":[]}],"<SetupEvent>b__49_0":[{"rva":8079800,"argc":1,"ret":"void","params":["SingleTapButton"]}],"<SetupEvent>b__49_2":[{"rva":8079812,"argc":1,"ret":"void","params":["bool"]}],"<SetupEvent>b__49_3":[{"rva":8079856,"argc":1,"ret":"void","params":["SingleTapButton"]}],"<SetupEvent>b__49_5":[{"rva":8079868,"argc":1,"ret":"void","params":["bool"]}],"<SetupEvent>b__49_6":[{"rva":8079912,"argc":1,"ret":"void","params":["float"]}],"<SetupEvent>b__49_7":[{"rva":8080168,"argc":1,"ret":"void","params":["long"]}]},"fields":{"_upButton":{"off":24,"type":"TintButton"},"_downButton":{"off":32,"type":"TintButton"},"_selectedCountText":{"off":40,"type":"TextMeshProUGUI"},"_maxCountText":{"off":48,"type":"TextMeshProUGUI"},"_minCountText":{"off":56,"type":"TextMeshProUGUI"},"_enoughStyle":{"off":64,"type":"TextMeshProTextStyleType"},"_shortageStyle":{"off":68,"type":"TextMeshProTextStyleType"},"_slider":{"off":72,"type":"Slider"},"_focusObject":{"off":80,"type":"FocusObject"},"_colorAnimationRoot":{"off":88,"type":"GameObject"},"_defaultColor":{"off":96,"type":"Color"},"_disableColor":{"off":112,"type":"Color"},"_uiStyleChanger":{"off":128,"type":"UIStyleChanger"},"_overrideSEType":{"off":136,"type":"SEType"},"_colorAnimationGraphics":{"off":144,"type":"Graphic[]"},"_maxCount":{"off":152,"type":"long"},"_minCount":{"off":160,"type":"long"},"_stepCount":{"off":168,"type":"long"},"_defaultSelectableMaxCount":{"off":176,"type":"int"},"_selectableMaxCount":{"off":184,"type":"long"},"_fixedValue":{"off":192,"type":"long"},"_fixedStepSec":{"off":200,"type":"float"},"_accelerationStartThresholdSec":{"off":204,"type":"float"},"_accelerationValue":{"off":208,"type":"float"},"_internalMaxCount":{"off":216,"type":"long"},"_internalMinCount":{"off":224,"type":"long"},"_internalSelectableMaxCount":{"off":232,"type":"long"},"_isUseSelectableMaxForSlider":{"off":240,"type":"bool"},"_internalSelectedCount":{"off":248,"type":"ReactiveProperty<long>"},"_selectedCount":{"off":256,"type":"ReactiveProperty<long>"},"_eventDisposables":{"off":264,"type":"CompositeDisposable"},"_longTapDisposables":{"off":272,"type":"CompositeDisposable"},"_isDisableCountUp":{"off":280,"type":"bool"}}},"Command.UI.SingleTapButton":{"idx":11183,"methods":{"get_Text":[{"rva":9371640,"argc":0,"ret":"TextMeshProUGUI","params":[]}],"get_CurrentSeSetting":[{"rva":9371648,"argc":0,"ret":"ButtonSESetting","params":[]}],"get_IsEnabled":[{"rva":9371776,"argc":0,"ret":"bool","params":[]}],"get_IsDisabled":[{"rva":9371784,"argc":0,"ret":"bool","params":[]}],"get_IsLocked":[{"rva":9371800,"argc":0,"ret":"bool","params":[]}],"get_IsDead":[{"rva":9371944,"argc":0,"ret":"bool","params":[]}],"set_IsDead":[{"rva":9371952,"argc":1,"ret":"void","params":["bool"]}],"get_IsMaintenance":[{"rva":9371960,"argc":0,"ret":"bool","params":[]}],"set_IsMaintenance":[{"rva":9371968,"argc":1,"ret":"void","params":["bool"]}],"get_LockObject":[{"rva":9371976,"argc":0,"ret":"LockObject","params":[]}],"get_MaintenanceObject":[{"rva":9371984,"argc":0,"ret":"MaintenanceObject","params":[]}],"get_FocusObject":[{"rva":9371992,"argc":0,"ret":"FocusObject","params":[]}],"get_AnimationDuration":[{"rva":9372000,"argc":0,"ret":"float","params":[]}],"get_FeatureLockDescription":[{"rva":9372188,"argc":0,"ret":"string","params":[]}],"set_FeatureLockDescription":[{"rva":9372196,"argc":1,"ret":"void","params":["string"]}],"get_CanTap":[{"rva":9372208,"argc":0,"ret":"bool","params":[]}],"set_CanTap":[{"rva":9372216,"argc":1,"ret":"void","params":["bool"]}],"get_IsEnabledScaleAnimation":[{"rva":9372224,"argc":0,"ret":"bool","params":[]}],"get_PressScaleSize":[{"rva":9372368,"argc":0,"ret":"float","params":[]}],"get_EnableStateSeType":[{"rva":9372512,"argc":0,"ret":"SEUiCommon","params":[]}],"get_DisableStateSeType":[{"rva":9372700,"argc":0,"ret":"SEUiCommon","params":[]}],"get_LockStateSeType":[{"rva":9372888,"argc":0,"ret":"SEUiCommon","params":[]}],"get_LongTapSeType":[{"rva":9373076,"argc":0,"ret":"SEUiCommon","params":[]}],"get_OnChangeIsLockedObservable":[{"rva":9373172,"argc":0,"ret":"IObservable<ValueTuple<bool, bool>>","params":[]}],"get_OnChangeIsDeadObservable":[{"rva":9373180,"argc":0,"ret":"IObservable<ValueTuple<bool, bool>>","params":[]}],"get_OnChangeIsMaintenanceObservable":[{"rva":9373188,"argc":0,"ret":"IObservable<ValueTuple<bool, bool>>","params":[]}],"get_PressedAnimationDuration":[{"rva":9373196,"argc":0,"ret":"double","params":[]}],"get_DefaultEffectCanvasGroup":[{"rva":9373348,"argc":0,"ret":"CanvasGroup","params":[]}],"get_LongTapPreMotionTime":[{"rva":9373356,"argc":0,"ret":"float","params":[]}],"get_LongTapThresholdSec":[{"rva":9373500,"argc":0,"ret":"float","params":[]}],"get_ShortTapThresholdSec":[{"rva":9373644,"argc":0,"ret":"float","params":[]}],"OnTapAsObservable":[{"rva":9373736,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"OnTapAsObservableAnimationCompleted":[{"rva":9375132,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"OnTapForDisableStateAsObservable":[{"rva":9375520,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"OnLongTapAsObservable":[{"rva":9375908,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"OnLongTapForDisableStateAsObservable":[{"rva":9377468,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"OnTapForLockStateAsObservable":[{"rva":9377864,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"OnLongTapForLockStateAsObservable":[{"rva":9378252,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"OnTapForDeadStateAsObservable":[{"rva":9378648,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"OnLongTapForDeadStateAsObservable":[{"rva":9379036,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"OnTapExitAsObservable":[{"rva":9379432,"argc":0,"ret":"IObservable<Unit>","params":[]}],"OnTapExitForDisableStateAsObservable":[{"rva":9380032,"argc":0,"ret":"IObservable<Unit>","params":[]}],"OnHoldAsObservable":[{"rva":9380252,"argc":0,"ret":"IObservable<bool>","params":[]}],"OnHoldForDisableStateAsObservable":[{"rva":9381176,"argc":0,"ret":"IObservable<bool>","params":[]}],"OnClickAsObservable":[{"rva":9381396,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"OnPointerDownAsObservable":[{"rva":9381412,"argc":0,"ret":"IObservable<PointerEventData>","params":[]}],"OnPointerUpAsObservable":[{"rva":9381420,"argc":0,"ret":"IObservable<PointerEventData>","params":[]}],"OnPointerClickAsObservable":[{"rva":9381428,"argc":0,"ret":"IObservable<PointerEventData>","params":[]}],"OnPointerEnterAsObservable":[{"rva":9381436,"argc":0,"ret":"IObservable<PointerEventData>","params":[]}],"OnPointerExitAsObservable":[{"rva":9381444,"argc":0,"ret":"IObservable<PointerEventData>","params":[]}],"OnPointerDown":[{"rva":9381452,"argc":1,"ret":"void","params":["PointerEventData"]}],"OnPointerUp":[{"rva":9381688,"argc":1,"ret":"void","params":["PointerEventData"]}],"OnPointerClick":[{"rva":9381884,"argc":1,"ret":"void","params":["PointerEventData"]}],"OnPointerEnter":[{"rva":9382052,"argc":1,"ret":"void","params":["PointerEventData"]}],"OnPointerExit":[{"rva":9382220,"argc":1,"ret":"void","params":["PointerEventData"]}],"SetEnabled":[{"rva":9382388,"argc":2,"ret":"void","params":["bool","bool immediate ="]}],"SetDisabled":[{"rva":9382740,"argc":2,"ret":"void","params":["bool","bool immediate ="]}],"SetIconActive":[{"rva":9382748,"argc":1,"ret":"void","params":["bool"]}],"SetIconSprite":[{"rva":9382760,"argc":1,"ret":"void","params":["Sprite"]}],"SetBackGroundSprite":[{"rva":9382772,"argc":1,"ret":"void","params":["Sprite"]}],"ApplyFeatureLock":[{"rva":9382784,"argc":2,"ret":"void","params":["IFeatureLockInfo","bool immediate ="]}],"SetLocked":[{"rva":9383784,"argc":2,"ret":"void","params":["bool","bool immediate ="]}],"SetIconLocked":[{"rva":9384172,"argc":1,"ret":"void","params":["bool"]}],"SetMaintenance":[{"rva":9383976,"argc":2,"ret":"void","params":["bool","bool immediate ="]}],"SetDead":[{"rva":9384672,"argc":2,"ret":"void","params":["bool","bool immediate ="]}],"SetDeadAndCanTap":[{"rva":9384700,"argc":3,"ret":"void","params":["bool","bool","bool immediate ="]}],"SetCanTap":[{"rva":9384724,"argc":1,"ret":"void","params":["bool"]}],"DisposeLongTapEffect":[{"rva":9384908,"argc":0,"ret":"void","params":[]}],"OverrideShortTapThresholdSec":[{"rva":9385016,"argc":1,"ret":"void","params":["float"]}],"ResetPressedEffect":[{"rva":9385144,"argc":0,"ret":"void","params":[]}],"Awake":[{"rva":9385328,"argc":0,"ret":"void","params":[]}],"OnEnable":[{"rva":9385940,"argc":0,"ret":"void","params":[]}],"OnDisable":[{"rva":9386124,"argc":0,"ret":"void","params":[]}],"StateUpdate":[{"rva":9386164,"argc":0,"ret":"void","params":[]}],"OnApplicationFocus":[{"rva":9387608,"argc":1,"ret":"void","params":["bool"]}],"OnDestroy":[{"rva":9387732,"argc":0,"ret":"void","params":[]}],"IsTapValid":[{"rva":9388068,"argc":1,"ret":"bool","params":["int"]}],"IsTapInvalid":[{"rva":9381648,"argc":1,"ret":"bool","params":["int"]}],"SetInternalLockedState":[{"rva":9384320,"argc":2,"ret":"void","params":["bool","bool immediate ="]}],"SetInternalDeadState":[{"rva":9384732,"argc":2,"ret":"void","params":["bool","bool immediate ="]}],"SetInternalMaintenanceState":[{"rva":9384496,"argc":2,"ret":"void","params":["bool","bool immediate ="]}],"OnTapAsObservableInternal":[{"rva":9374124,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"OnLongTapAsObservableInternal":[{"rva":9376948,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"OnLongTapPointerUpAsObservableInternal":[{"rva":9388660,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"OnLongTapCompleteAsObservableInternal":[{"rva":9389096,"argc":0,"ret":"IObservable<SingleTapButton>","params":[]}],"OnLongTapPreMotionAsObservableInternal":[{"rva":9388104,"argc":0,"ret":"IObservable<Vector2>","params":[]}],"OnTapExitAsObservableInternal":[{"rva":9379652,"argc":0,"ret":"IObservable<Unit>","params":[]}],"OnHoldAsObservableInternal":[{"rva":9380472,"argc":0,"ret":"IObservable<bool>","params":[]}],"IsInputBlocked":[{"rva":9389540,"argc":0,"ret":"bool","params":[]}],"ReservePlaySe":[{"rva":9390196,"argc":1,"ret":"void","params":["bool forceLongTap ="]}],"PlaySeIfNeedEnabled":[{"rva":9386472,"argc":0,"ret":"void","params":[]}],"PlaySeIfNeedDisabled":[{"rva":9387040,"argc":0,"ret":"void","params":[]}],"SetOverrideEnableSe":[{"rva":9390448,"argc":1,"ret":"void","params":["SEUiCommon"]},{"rva":9390848,"argc":1,"ret":"void","params":["ButtonSESetting"]}],"SetOverrideDisableSe":[{"rva":9390588,"argc":1,"ret":"void","params":["SEUiCommon"]}],"SetOverrideLongTapSe":[{"rva":9390728,"argc":1,"ret":"void","params":["SEUiCommon"]}],"SetActiveDefaultEffect":[{"rva":9382516,"argc":1,"ret":"void","params":["bool"]}],"SetupLongTapEffect":[{"rva":9376304,"argc":0,"ret":"void","params":[]}],"PlayPressedEffect":[{"rva":9390860,"argc":0,"ret":"void","params":[]}],"PlayPressedEffectAsync":[{"rva":9391044,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"PlayRichPressEffect":[{"rva":9391604,"argc":0,"ret":"void","params":[]}],".ctor":[{"rva":9391900,"argc":0,"ret":"void","params":[]}],"<OnTapAsObservable>b__126_0":[{"rva":9392608,"argc":1,"ret":"bool","params":["SingleTapButton"]}],"<OnTapAsObservable>b__126_1":[{"rva":9392704,"argc":1,"ret":"void","params":["SingleTapButton"]}],"<OnTapAsObservableAnimationCompleted>b__127_0":[{"rva":9392752,"argc":1,"ret":"bool","params":["SingleTapButton"]}],"<OnTapAsObservableAnimationCompleted>b__127_1":[{"rva":9392848,"argc":1,"ret":"IObservable<SingleTapButton>","params":["SingleTapButton"]}],"<OnTapForDisableStateAsObservable>b__128_0":[{"rva":9393236,"argc":1,"ret":"bool","params":["SingleTapButton"]}],"<OnTapForDisableStateAsObservable>b__128_1":[{"rva":9393328,"argc":1,"ret":"void","params":["SingleTapButton"]}],"<OnLongTapAsObservable>b__129_0":[{"rva":9393336,"argc":1,"ret":"bool","params":["SingleTapButton"]}],"<OnLongTapAsObservable>b__129_1":[{"rva":9393432,"argc":1,"ret":"void","params":["SingleTapButton"]}],"<OnLongTapForDisableStateAsObservable>b__130_0":[{"rva":9393440,"argc":1,"ret":"bool","params":["SingleTapButton"]}],"<OnLongTapForDisableStateAsObservable>b__130_1":[{"rva":9393532,"argc":1,"ret":"void","params":["SingleTapButton"]}],"<OnTapForLockStateAsObservable>b__131_0":[{"rva":9393540,"argc":1,"ret":"bool","params":["SingleTapButton"]}],"<OnTapForLockStateAsObservable>b__131_1":[{"rva":9393620,"argc":1,"ret":"void","params":["SingleTapButton"]}],"<OnLongTapForLockStateAsObservable>b__132_0":[{"rva":9393628,"argc":1,"ret":"bool","params":["SingleTapButton"]}],"<OnLongTapForLockStateAsObservable>b__132_1":[{"rva":9393708,"argc":1,"ret":"void","params":["SingleTapButton"]}],"<OnTapForDeadStateAsObservable>b__133_0":[{"rva":9393716,"argc":1,"ret":"bool","params":["SingleTapButton"]}],"<OnTapForDeadStateAsObservable>b__133_1":[{"rva":9393796,"argc":1,"ret":"void","params":["SingleTapButton"]}],"<OnLongTapForDeadStateAsObservable>b__134_0":[{"rva":9393804,"argc":1,"ret":"bool","params":["SingleTapButton"]}],"<OnLongTapForDeadStateAsObservable>b__134_1":[{"rva":9393884,"argc":1,"ret":"void","params":["SingleTapButton"]}],"<OnTapExitAsObservable>b__135_0":[{"rva":9393892,"argc":1,"ret":"bool","params":["Unit"]}],"<OnTapExitForDisableStateAsObservable>b__136_0":[{"rva":9393936,"argc":1,"ret":"bool","params":["Unit"]}],"<OnHoldAsObservable>b__137_0":[{"rva":9393976,"argc":1,"ret":"bool","params":["bool"]}],"<OnHoldForDisableStateAsObservable>b__138_0":[{"rva":9394020,"argc":1,"ret":"bool","params":["bool"]}],"<Awake>b__165_0":[{"rva":9394060,"argc":1,"ret":"void","params":["bool"]}],"<Awake>b__165_1":[{"rva":9394200,"argc":1,"ret":"void","params":["Unit"]}],"<OnTapAsObservableInternal>b__176_1":[{"rva":9394204,"argc":1,"ret":"SingleTapButton","params":["PointerEventData"]}],"<OnTapAsObservableInternal>b__176_2":[{"rva":9394208,"argc":1,"ret":"bool","params":["Vector2"]}],"<OnTapAsObservableInternal>b__176_4":[{"rva":9394240,"argc":1,"ret":"SingleTapButton","params":["PointerEventData"]}],"<OnLongTapAsObservableInternal>b__177_0":[{"rva":9394244,"argc":1,"ret":"SingleTapButton","params":["IList<SingleTapButton>"]}],"<OnLongTapPointerUpAsObservableInternal>b__178_0":[{"rva":9394248,"argc":1,"ret":"bool","params":["PointerEventData"]}],"<OnLongTapPointerUpAsObservableInternal>b__178_1":[{"rva":9394256,"argc":1,"ret":"SingleTapButton","params":["PointerEventData"]}],"<OnLongTapCompleteAsObservableInternal>b__179_0":[{"rva":9394260,"argc":1,"ret":"IObservable<long>","params":["PointerEventData"]}],"<OnLongTapCompleteAsObservableInternal>b__179_1":[{"rva":9394452,"argc":1,"ret":"SingleTapButton","params":["long"]}],"<OnLongTapPreMotionAsObservableInternal>b__180_0":[{"rva":9394456,"argc":1,"ret":"IObservable<PointerEventData>","params":["PointerEventData"]}],"<SetupLongTapEffect>b__192_0":[{"rva":9394824,"argc":1,"ret":"void","params":["Vector2"]}],"<SetupLongTapEffect>b__192_1":[{"rva":9394992,"argc":1,"ret":"void","params":["Unit"]}],"<PlayPressedEffectAsync>b__194_0":[{"rva":9395132,"argc":0,"ret":"void","params":[]}]},"fields":{"_buttonSetting":{"off":256,"type":"ButtonSetting"},"_buttonSESetting":{"off":264,"type":"ButtonSESetting"},"_enableSingleTapMode":{"off":272,"type":"bool"},"_enableScaleAnimation":{"off":273,"type":"bool"},"_pressScaleSize":{"off":276,"type":"float"},"_scaleAnimationRoot":{"off":280,"type":"RectTransform"},"_enableStateSEType":{"off":288,"type":"SEUiCommon"},"_disableStateSEType":{"off":292,"type":"SEUiCommon"},"_lockStateSEType":{"off":296,"type":"SEUiCommon"},"_longTapSEType":{"off":300,"type":"SEUiCommon"},"_text":{"off":304,"type":"TextMeshProUGUI"},"_isEnable":{"off":312,"type":"bool"},"_lockedObject":{"off":320,"type":"LockObject"},"_focusObject":{"off":328,"type":"FocusObject"},"_maintenanceObject":{"off":336,"type":"MaintenanceObject"},"_icon":{"off":344,"type":"Image"},"_backGroundImage":{"off":352,"type":"Image"},"_defaultEffect":{"off":360,"type":"UIParticle"},"_defautEffectCanvasGroup":{"off":368,"type":"CanvasGroup"},"_pressedEffect":{"off":376,"type":"PlayableDirector"},"_enableLongTapEffect":{"off":384,"type":"bool"},"_enableShortTap":{"off":385,"type":"bool"},"_enableRichPressEffect":{"off":386,"type":"bool"},"_disableSE":{"off":387,"type":"bool"},"_steamKeyActionDefault":{"off":388,"type":"KeyAction"},"_steamKeyConfigGuidePrefab":{"off":392,"type":"KeyConfigGuide"},"_steamKeyConfigGuideAnchor":{"off":400,"type":"TextAnchor"},"_steamKeyConfigGuideParentRectTransform":{"off":408,"type":"RectTransform"},"_steamKeyConfigGuideMargin":{"off":416,"type":"Vector2"},"_steamCursorRectTransform":{"off":424,"type":"RectTransform"},"_steamMouseOverIsEnable":{"off":432,"type":"bool"},"_onPointerDownSubject":{"off":440,"type":"Subject<PointerEventData>"},"_onPointerUpSubject":{"off":448,"type":"Subject<PointerEventData>"},"_onPointerClickSubject":{"off":456,"type":"Subject<PointerEventData>"},"_onPointerEnterSubject":{"off":464,"type":"Subject<PointerEventData>"},"_onPointerExitSubject":{"off":472,"type":"Subject<PointerEventData>"},"_onApplicationPauseSubject":{"off":480,"type":"Subject<Unit>"},"_onChangeIsLockedSubject":{"off":488,"type":"Subject<ValueTuple<bool, bool>>"},"_onChangeIsDeadSubject":{"off":496,"type":"Subject<ValueTuple<bool, bool>>"},"_onChangeIsMaintenanceSubject":{"off":504,"type":"Subject<ValueTuple<bool, bool>>"},"_onDisposeLongTapEffectSubject":{"off":512,"type":"Subject<Unit>"},"_sharedTapObservable":{"off":520,"type":"IObservable<SingleTapButton>"},"_sharedTapForDisableStateObservable":{"off":528,"type":"IObservable<SingleTapButton>"},"_sharedTapForDeadStateObservable":{"off":536,"type":"IObservable<SingleTapButton>"},"_sharedLongTapObservable":{"off":544,"type":"IObservable<SingleTapButton>"},"_sharedLongTapForDisableStateObservable":{"off":552,"type":"IObservable<SingleTapButton>"},"_sharedLongTapForDeadStateObservable":{"off":560,"type":"IObservable<SingleTapButton>"},"_sharedTapForLockStateObservable":{"off":568,"type":"IObservable<SingleTapButton>"},"_sharedLongTapForLockStateObservable":{"off":576,"type":"IObservable<SingleTapButton>"},"_activeDisposable":{"off":584,"type":"LiteDisposable"},"_longTapEffectDisposable":{"off":592,"type":"LiteDisposable"},"_isLockedInternal":{"off":600,"type":"bool"},"_isDeadInternal":{"off":601,"type":"bool"},"_isMaintenanceInternal":{"off":602,"type":"bool"},"_scaleAnimation":{"off":608,"type":"UIScaleAnimation"},"_needPlaySe":{"off":616,"type":"bool"},"_playSeType":{"off":620,"type":"Nullable<SEUiCommon>"},"_overrideEnableStateSe":{"off":628,"type":"Nullable<SEUiCommon>"},"_overrideDisableStateSe":{"off":636,"type":"Nullable<SEUiCommon>"},"_overrideLongTapSe":{"off":644,"type":"Nullable<SEUiCommon>"},"_overrideSeSetting":{"off":656,"type":"ButtonSESetting"},"_isSetupLongTapEffect":{"off":664,"type":"bool"},"_duringLongTap":{"off":665,"type":"bool"},"_shortTapOverrideThresholdSec":{"off":668,"type":"Nullable<float>"}}},"Command.UI.SwitchButton":{"idx":11185,"methods":{"get_Toggle":[{"rva":9395940,"argc":0,"ret":"ToggleButton","params":[]}],"get_IsOn":[{"rva":9395948,"argc":0,"ret":"bool","params":[]}],"get_IsOff":[{"rva":9396080,"argc":0,"ret":"bool","params":[]}],"get_OnChangeState":[{"rva":9396220,"argc":0,"ret":"IObservable<bool>","params":[]}],"get_OnTapButtonObservable":[{"rva":9396244,"argc":0,"ret":"IObservable<bool>","params":[]}],"SetEnable":[{"rva":9396268,"argc":2,"ret":"void","params":["bool","bool immediate ="]}],"SetState":[{"rva":9396304,"argc":2,"ret":"void","params":["bool","bool immediate ="]}],"SetLocked":[{"rva":9396328,"argc":2,"ret":"void","params":["bool","bool immediate ="]}],"SetDead":[{"rva":9396364,"argc":2,"ret":"void","params":["bool","bool"]}],"Start":[{"rva":9396404,"argc":0,"ret":"void","params":[]}],"OnDestroy":[{"rva":9396964,"argc":0,"ret":"void","params":[]}],"PlayAnimation":[{"rva":9396696,"argc":2,"ret":"void","params":["bool","float"]}],".ctor":[{"rva":9397036,"argc":0,"ret":"void","params":[]}],"<Start>b__22_0":[{"rva":9397220,"argc":1,"ret":"void","params":["bool"]}]},"fields":{"_toggle":{"off":24,"type":"ToggleButton"},"_left":{"off":32,"type":"RectTransform"},"_right":{"off":40,"type":"RectTransform"},"_knob":{"off":48,"type":"RectTransform"},"_easeType":{"off":56,"type":"EaseType"},"_animationDuration":{"off":60,"type":"float"},"_disposable":{"off":64,"type":"LiteDisposable"},"_animationDisposable":{"off":72,"type":"LiteDisposable"}}},"Command.UI.TextMeshProLocalizeTextAdapter":{"idx":11219,"methods":{"get_TargetText":[{"rva":9430928,"argc":0,"ret":"TMP_Text","params":[]}],"ApplyText":[{"rva":9431136,"argc":1,"ret":"void","params":["string"]}],".ctor":[{"rva":9431308,"argc":0,"ret":"void","params":[]}]},"fields":{"_targetText":{"off":48,"type":"TMP_Text"}}},"Command.UI.TintButton":{"idx":11189,"methods":{"get_NormalColor":[{"rva":9397228,"argc":0,"ret":"Color","params":[]}],"get_HighlightColor":[{"rva":9397444,"argc":0,"ret":"Color","params":[]}],"get_PressedColor":[{"rva":9397660,"argc":0,"ret":"Color","params":[]}],"get_SelectedColor":[{"rva":9397876,"argc":0,"ret":"Color","params":[]}],"get_DisabledColor":[{"rva":9398092,"argc":0,"ret":"Color","params":[]}],"get_LockedColor":[{"rva":9398308,"argc":0,"ret":"Color","params":[]}],"get_DeadColor":[{"rva":9398312,"argc":0,"ret":"Color","params":[]}],"get_MaintenanceColor":[{"rva":9398528,"argc":0,"ret":"Color","params":[]}],"get_IsPressColor":[{"rva":9398532,"argc":0,"ret":"bool","params":[]}],"get_IsChangeDisabledColor":[{"rva":9398676,"argc":0,"ret":"bool","params":[]}],"get_IsChangeLockedColor":[{"rva":9398820,"argc":0,"ret":"bool","params":[]}],"get_IsChangeDeadColor":[{"rva":9398964,"argc":0,"ret":"bool","params":[]}],"get_IsChangeMaintenanceColor":[{"rva":9399108,"argc":0,"ret":"bool","params":[]}],"get_ColorMultiplier":[{"rva":9399252,"argc":0,"ret":"float","params":[]}],"get_UnlockAnimationDuration":[{"rva":9399440,"argc":0,"ret":"float","params":[]}],"get_UnlockAnimationDelay":[{"rva":9399576,"argc":0,"ret":"float","params":[]}],"get_UnlockAnimationEaseType":[{"rva":9399712,"argc":0,"ret":"EaseType","params":[]}],"get_ColorAnimationGraphics":[{"rva":9399852,"argc":0,"ret":"Graphic[]","params":[]}],"Awake":[{"rva":9400344,"argc":0,"ret":"void","params":[]}],"DoStateTransition":[{"rva":9400760,"argc":2,"ret":"void","params":["Selectable.SelectionState","bool"]}],"ChangeColor":[{"rva":9401072,"argc":2,"ret":"void","params":["Color","bool"]}],"StartColorTween":[{"rva":9401252,"argc":3,"ret":"void","params":["Graphic","Color","bool"]}],"GetTintColor":[{"rva":9400988,"argc":1,"ret":"Color","params":["Selectable.SelectionState"]}],"ClearColorAnimationGraphicsCache":[{"rva":9401508,"argc":1,"ret":"void","params":["bool isUpdateColor ="]}],"UpdateColor":[{"rva":9401576,"argc":0,"ret":"void","params":[]}],"UnlockAsync":[{"rva":9401780,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"ResetLockAnimation":[{"rva":9402164,"argc":0,"ret":"void","params":[]}],".ctor":[{"rva":9402312,"argc":0,"ret":"void","params":[]}],"<Awake>b__40_0":[{"rva":9402324,"argc":1,"ret":"void","params":["ValueTuple<bool, bool>"]}],"<Awake>b__40_1":[{"rva":9402500,"argc":1,"ret":"void","params":["ValueTuple<bool, bool>"]}],"<Awake>b__40_2":[{"rva":9402676,"argc":1,"ret":"void","params":["ValueTuple<bool, bool>"]}]},"fields":{"_enableColorAnimation":{"off":689,"type":"bool"},"_colorAnimationRoot":{"off":696,"type":"GameObject"},"_ignoreColorAnimationRoots":{"off":704,"type":"GameObject[]"},"_colorAnimationGraphics":{"off":712,"type":"Graphic[]"}}},"Command.UI.ValidateInputField":{"idx":10775,"methods":{"IsOnlyAlphanumeric":[{"rva":8589612,"argc":1,"ret":"bool","params":["string"]}],"IsOnlyNumeric":[{"rva":8589736,"argc":1,"ret":"bool","params":["string"]}],"IsOverStringLength":[{"rva":8589860,"argc":2,"ret":"bool","params":["string","int"]}],"IsSurrogate":[{"rva":8589932,"argc":1,"ret":"bool","params":["string"]}],"IsMatchEmoticons":[{"rva":8590192,"argc":1,"ret":"bool","params":["string"]}],"IsContainsTag":[{"rva":8590548,"argc":1,"ret":"bool","params":["string"]}],"get_LockObject":[{"rva":8590808,"argc":0,"ret":"LockObject","params":[]}],"get_FocusObject":[{"rva":8590816,"argc":0,"ret":"FocusObject","params":[]}],"get_OnValidateObservable":[{"rva":8590824,"argc":0,"ret":"IObservable<string>","params":[]}],"get_OnSelectAsObservable":[{"rva":8590832,"argc":0,"ret":"IObservable<string>","params":[]}],"Setup":[{"rva":8591056,"argc":3,"ret":"void","params":["int","string","bool controlTextCountText ="]}],"SetText":[{"rva":8591604,"argc":1,"ret":"void","params":["string"]}],"SetPlaceHolder":[{"rva":8591668,"argc":1,"ret":"void","params":["string"]}],"SetDisableErrorText":[{"rva":8591700,"argc":1,"ret":"void","params":["bool"]}],"GetText":[{"rva":8591708,"argc":0,"ret":"string","params":[]}],"GetPlaceHolderText":[{"rva":8591736,"argc":0,"ret":"string","params":[]}],"SetEnable":[{"rva":8591772,"argc":1,"ret":"void","params":["bool"]}],"SetLock":[{"rva":8591800,"argc":1,"ret":"void","params":["bool"]}],"SetCaution":[{"rva":8591868,"argc":1,"ret":"void","params":["bool"]}],"SetStringPosition":[{"rva":8591936,"argc":1,"ret":"void","params":["int"]}],"OnDestroy":[{"rva":8591964,"argc":0,"ret":"void","params":[]}],"SetErrorText":[{"rva":8591552,"argc":1,"ret":"void","params":["string"]}],"ShowErrorText":[{"rva":8591584,"argc":1,"ret":"void","params":["bool"]}],"ValidateCheck":[{"rva":8592060,"argc":1,"ret":"bool","params":["string"]}],"ReplaceInvalidCharacters":[{"rva":8592236,"argc":1,"ret":"string","params":["string"]}],"OnValueChangedText":[{"rva":8592552,"argc":1,"ret":"void","params":["string"]}],"OnEndEdit":[{"rva":8593676,"argc":0,"ret":"void","params":[]}],".ctor":[{"rva":8593904,"argc":0,"ret":"void","params":[]}],"<get_OnSelectAsObservable>b__32_0":[{"rva":8594068,"argc":1,"ret":"string","params":["BaseEventData"]}],"<Setup>b__33_0":[{"rva":8594096,"argc":1,"ret":"void","params":["string"]}]},"fields":{"_inputField":{"off":24,"type":"TMP_InputField"},"_plaseholder":{"off":32,"type":"TextMeshProUGUI"},"_isNumInput":{"off":40,"type":"bool"},"_validateCheckMask":{"off":44,"type":"ValidateInputField.ValidateCheckMask"},"_errorTextObject":{"off":48,"type":"TextMeshProUGUI"},"_textCountText":{"off":56,"type":"TextMeshProUGUI"},"_lockObject":{"off":64,"type":"LockObject"},"_cautionObject":{"off":72,"type":"GameObject"},"_focusObject":{"off":80,"type":"FocusObject"},"_isRemoveLineFeed":{"off":88,"type":"bool"},"_isFixLength":{"off":89,"type":"bool"},"_isDisplayEmptyTextOnlyEmpty":{"off":90,"type":"bool"},"_onValueChangedTextSubject":{"off":96,"type":"Subject<string>"},"_maxStringLength":{"off":104,"type":"int"},"_inputLengthBuffer":{"off":108,"type":"int"},"_disableErrorText":{"off":112,"type":"bool"},"_emptyText":{"off":120,"type":"string"},"_currentText":{"off":128,"type":"string"}}},"Command.Work.PartyInfo":{"idx":18219,"methods":{".ctor":[{"rva":35132500,"argc":0,"ret":"void","params":[]},{"rva":35132508,"argc":1,"ret":"void","params":["PartyInfo"]},{"rva":35124940,"argc":1,"ret":"void","params":["IPartyInfo"]}],"get_IsLock":[{"rva":35132512,"argc":0,"ret":"bool","params":[]}],"get_IsPartyActive":[{"rva":35132520,"argc":0,"ret":"bool","params":[]}],"Command.Work.IPartyInfo.get_PartyId":[{"rva":35132528,"argc":0,"ret":"long","params":[]}],"Command.Work.IPartyInfo.get_PartyName":[{"rva":35132536,"argc":0,"ret":"string","params":[]}],"Command.Work.IPartyInfo.get_DefaultPartyName":[{"rva":35132544,"argc":0,"ret":"string","params":[]}],"Command.Work.IPartyInfo.get_UserPartyName":[{"rva":35132552,"argc":0,"ret":"string","params":[]}],"Command.Work.IPartyInfo.get_PartyIndex":[{"rva":35132560,"argc":0,"ret":"long","params":[]}],"Command.Work.IPartyInfo.get_IsDisplay":[{"rva":35132568,"argc":0,"ret":"bool","params":[]}],"Command.Work.IPartyInfo.get_CombatPower":[{"rva":35132576,"argc":0,"ret":"long","params":[]}],"Command.Work.IPartyInfo.get_PartyCharacterInfos":[{"rva":35132584,"argc":0,"ret":"IReadOnlyList<IPartyCharacterInfo>","params":[]}],"Command.Work.IPartyInfo.get_PartyArmouryInfos":[{"rva":35132592,"argc":0,"ret":"IReadOnlyList<IPartyArmouryInfo>","params":[]}],"Command.Work.IPartyInfo.get_MemoriaInfo":[{"rva":35132600,"argc":0,"ret":"IMemoriaInfo","params":[]}],"ToInfo":[{"rva":35132608,"argc":0,"ret":"PartyInfo","params":[]}]},"fields":{"partyId":{"off":16,"type":"long"},"partyIndex":{"off":24,"type":"long"},"isDisplay":{"off":32,"type":"bool"},"combatPower":{"off":40,"type":"long"},"partyName":{"off":48,"type":"string"},"defaultPartyName":{"off":56,"type":"string"},"userPartyName":{"off":64,"type":"string"},"partyCharacterInfos":{"off":72,"type":"PartyCharacterInfo[]"},"partyArmouryInfos":{"off":80,"type":"PartyArmouryInfo[]"},"isLock":{"off":88,"type":"bool"},"isPartyActive":{"off":89,"type":"bool"},"memoriaInfo":{"off":96,"type":"MemoriaInfo"}}},"System.Char":{"idx":24316,"methods":{"IsLatin1":[{"rva":122466852,"argc":1,"ret":"bool","params":["char"]}],"IsAscii":[{"rva":122466864,"argc":1,"ret":"bool","params":["char"]}],"GetLatin1UnicodeCategory":[{"rva":122466876,"argc":1,"ret":"UnicodeCategory","params":["char"]}],"GetHashCode":[{"rva":122467012,"argc":0,"ret":"int","params":[]}],"Equals":[{"rva":122467036,"argc":1,"ret":"bool","params":["object"]},{"rva":122467200,"argc":1,"ret":"bool","params":["char"]}],"CompareTo":[{"rva":122467232,"argc":1,"ret":"int","params":["object"]},{"rva":122467464,"argc":1,"ret":"int","params":["char"]}],"ToString":[{"rva":122395552,"argc":0,"ret":"string","params":[]},{"rva":122467504,"argc":1,"ret":"string","params":["IFormatProvider"]},{"rva":122467488,"argc":1,"ret":"string","params":["char"]}],"Parse":[{"rva":122467616,"argc":1,"ret":"char","params":["string"]}],"TryParse":[{"rva":122467792,"argc":2,"ret":"bool","params":["string","char"]}],"IsDigit":[{"rva":122437220,"argc":1,"ret":"bool","params":["char"]}],"CheckLetter":[{"rva":122467868,"argc":1,"ret":"bool","params":["UnicodeCategory"]}],"IsLetter":[{"rva":122467880,"argc":1,"ret":"bool","params":["char"]}],"IsWhiteSpaceLatin1":[{"rva":122468096,"argc":1,"ret":"bool","params":["char"]}],"IsWhiteSpace":[{"rva":122457100,"argc":1,"ret":"bool","params":["char"]},{"rva":122473552,"argc":2,"ret":"bool","params":["string","int"]}],"IsUpper":[{"rva":122468136,"argc":1,"ret":"bool","params":["char"]}],"IsLower":[{"rva":122468324,"argc":1,"ret":"bool","params":["char"]}],"CheckPunctuation":[{"rva":122468512,"argc":1,"ret":"bool","params":["UnicodeCategory"]}],"IsPunctuation":[{"rva":122468528,"argc":1,"ret":"bool","params":["char"]}],"CheckLetterOrDigit":[{"rva":122468704,"argc":1,"ret":"bool","params":["UnicodeCategory"]}],"IsLetterOrDigit":[{"rva":122468728,"argc":1,"ret":"bool","params":["char"]},{"rva":122472084,"argc":2,"ret":"bool","params":["string","int"]}],"ToUpper":[{"rva":122468920,"argc":2,"ret":"char","params":["char","CultureInfo"]},{"rva":122469064,"argc":1,"ret":"char","params":["char"]}],"ToUpperInvariant":[{"rva":122469200,"argc":1,"ret":"char","params":["char"]}],"ToLower":[{"rva":122469336,"argc":2,"ret":"char","params":["char","CultureInfo"]},{"rva":122469480,"argc":1,"ret":"char","params":["char"]}],"ToLowerInvariant":[{"rva":122469616,"argc":1,"ret":"char","params":["char"]}],"GetTypeCode":[{"rva":122469752,"argc":0,"ret":"TypeCode","params":[]}],"System.IConvertible.ToBoolean":[{"rva":122469768,"argc":1,"ret":"bool","params":["IFormatProvider"]}],"System.IConvertible.ToChar":[{"rva":122469924,"argc":1,"ret":"char","params":["IFormatProvider"]}],"System.IConvertible.ToSByte":[{"rva":122469940,"argc":1,"ret":"sbyte","params":["IFormatProvider"]}],"System.IConvertible.ToByte":[{"rva":122470148,"argc":1,"ret":"byte","params":["IFormatProvider"]}],"System.IConvertible.ToInt16":[{"rva":122470356,"argc":1,"ret":"short","params":["IFormatProvider"]}],"System.IConvertible.ToUInt16":[{"rva":122470560,"argc":1,"ret":"ushort","params":["IFormatProvider"]}],"System.IConvertible.ToInt32":[{"rva":122470672,"argc":1,"ret":"int","params":["IFormatProvider"]}],"System.IConvertible.ToUInt32":[{"rva":122470784,"argc":1,"ret":"uint","params":["IFormatProvider"]}],"System.IConvertible.ToInt64":[{"rva":122470896,"argc":1,"ret":"long","params":["IFormatProvider"]}],"System.IConvertible.ToUInt64":[{"rva":122471012,"argc":1,"ret":"ulong","params":["IFormatProvider"]}],"System.IConvertible.ToSingle":[{"rva":122471128,"argc":1,"ret":"float","params":["IFormatProvider"]}],"System.IConvertible.ToDouble":[{"rva":122471284,"argc":1,"ret":"double","params":["IFormatProvider"]}],"System.IConvertible.ToDecimal":[{"rva":122471440,"argc":1,"ret":"Decimal","params":["IFormatProvider"]}],"System.IConvertible.ToDateTime":[{"rva":122471596,"argc":1,"ret":"DateTime","params":["IFormatProvider"]}],"System.IConvertible.ToType":[{"rva":122471752,"argc":2,"ret":"object","params":["Type","IFormatProvider"]}],"IsControl":[{"rva":122471936,"argc":1,"ret":"bool","params":["char"]}],"CheckNumber":[{"rva":122472444,"argc":1,"ret":"bool","params":["UnicodeCategory"]}],"IsNumber":[{"rva":122472460,"argc":1,"ret":"bool","params":["char"]},{"rva":122472672,"argc":2,"ret":"bool","params":["string","int"]}],"CheckSeparator":[{"rva":122473052,"argc":1,"ret":"bool","params":["UnicodeCategory"]}],"IsSeparatorLatin1":[{"rva":122473068,"argc":1,"ret":"bool","params":["char"]}],"IsSeparator":[{"rva":122473084,"argc":1,"ret":"bool","params":["char"]}],"IsSurrogate":[{"rva":122473260,"argc":1,"ret":"bool","params":["char"]},{"rva":122473280,"argc":2,"ret":"bool","params":["string","int"]}],"GetUnicodeCategory":[{"rva":122473908,"argc":1,"ret":"UnicodeCategory","params":["char"]},{"rva":122474052,"argc":2,"ret":"UnicodeCategory","params":["string","int"]}],"IsHighSurrogate":[{"rva":122474376,"argc":1,"ret":"bool","params":["char"]},{"rva":122474396,"argc":2,"ret":"bool","params":["string","int"]}],"IsLowSurrogate":[{"rva":122474672,"argc":1,"ret":"bool","params":["char"]}],"IsSurrogatePair":[{"rva":122474692,"argc":2,"ret":"bool","params":["char","char"]}],"ConvertFromUtf32":[{"rva":122474724,"argc":1,"ret":"string","params":["int"]}],"ConvertToUtf32":[{"rva":122475020,"argc":2,"ret":"int","params":["char","char"]}],".cctor":[{"rva":122475324,"argc":0,"ret":"void","params":[]}]},"fields":{"m_value":{"off":0,"type":"char"},"s_categoryForLatin1":{"off":0,"type":"byte[]"}}},"System.Object":{"idx":24572,"methods":{"Equals":[{"rva":123288440,"argc":1,"ret":"bool","params":["object"]},{"rva":123288452,"argc":2,"ret":"bool","params":["object","object"]}],".ctor":[{"rva":123226552,"argc":0,"ret":"void","params":[]}],"Finalize":[{"rva":123288496,"argc":0,"ret":"void","params":[]}],"GetHashCode":[{"rva":123288500,"argc":0,"ret":"int","params":[]}],"GetType":[{"rva":123228604,"argc":0,"ret":"Type","params":[]}],"MemberwiseClone":[{"rva":123263124,"argc":0,"ret":"object","params":[]}],"ToString":[{"rva":123288508,"argc":0,"ret":"string","params":[]}],"ReferenceEquals":[{"rva":123288544,"argc":2,"ret":"bool","params":["object","object"]}],"InternalGetHashCode":[{"rva":123288504,"argc":1,"ret":"int","params":["object"]}]},"fields":{}},"System.String":{"idx":24265,"methods":{"EqualsHelper":[{"rva":121416824,"argc":2,"ret":"bool","params":["string","string"]}],"CompareOrdinalHelper":[{"rva":121416880,"argc":6,"ret":"int","params":["string","int","int","string","int","int"]},{"rva":121416940,"argc":2,"ret":"int","params":["string","string"]}],"Compare":[{"rva":121417368,"argc":3,"ret":"int","params":["string","string","bool"]},{"rva":121417372,"argc":3,"ret":"int","params":["string","string","StringComparison"]},{"rva":121418116,"argc":4,"ret":"int","params":["string","string","CultureInfo","CompareOptions"]},{"rva":121418284,"argc":4,"ret":"int","params":["string","string","bool","CultureInfo"]},{"rva":121418300,"argc":5,"ret":"int","params":["string","int","string","int","int"]},{"rva":121418308,"argc":6,"ret":"int","params":["string","int","string","int","int","bool"]},{"rva":121418640,"argc":6,"ret":"int","params":["string","int","string","int","int","StringComparison"]}],"CompareOrdinal":[{"rva":121419744,"argc":2,"ret":"int","params":["string","string"]},{"rva":121419812,"argc":2,"ret":"int","params":["ReadOnlySpan<char>","ReadOnlySpan<char>"]},{"rva":121419964,"argc":5,"ret":"int","params":["string","int","string","int","int"]}],"CompareTo":[{"rva":121420480,"argc":1,"ret":"int","params":["object"]},{"rva":121420688,"argc":1,"ret":"int","params":["string"]}],"EndsWith":[{"rva":121420696,"argc":1,"ret":"bool","params":["string"]},{"rva":121420704,"argc":2,"ret":"bool","params":["string","StringComparison"]},{"rva":121421432,"argc":1,"ret":"bool","params":["char"]}],"Equals":[{"rva":121421524,"argc":1,"ret":"bool","params":["object"]},{"rva":121421692,"argc":1,"ret":"bool","params":["string"]},{"rva":121421756,"argc":2,"ret":"bool","params":["string","StringComparison"]},{"rva":121422448,"argc":2,"ret":"bool","params":["string","string"]},{"rva":121422524,"argc":3,"ret":"bool","params":["string","string","StringComparison"]}],"op_Equality":[{"rva":121358880,"argc":2,"ret":"bool","params":["string","string"]}],"op_Inequality":[{"rva":121423216,"argc":2,"ret":"bool","params":["string","string"]}],"GetHashCode":[{"rva":121423240,"argc":0,"ret":"int","params":[]}],"GetLegacyNonRandomizedHashCode":[{"rva":121423244,"argc":0,"ret":"int","params":[]}],"StartsWith":[{"rva":121423328,"argc":1,"ret":"bool","params":["string"]},{"rva":121423428,"argc":2,"ret":"bool","params":["string","StringComparison"]}],"CheckStringComparison":[{"rva":121418088,"argc":1,"ret":"void","params":["StringComparison"]}],".ctor":[{"rva":121424180,"argc":1,"ret":"void","params":["char[]"]},{"rva":121424348,"argc":3,"ret":"void","params":["char[]","int","int"]},{"rva":121424804,"argc":3,"ret":"void","params":["char*","int","int"]},{"rva":121425216,"argc":3,"ret":"void","params":["sbyte*","int","int"]},{"rva":121425756,"argc":4,"ret":"void","params":["sbyte*","int","int","Encoding"]},{"rva":121426280,"argc":2,"ret":"void","params":["char","int"]},{"rva":121426568,"argc":1,"ret":"void","params":["ReadOnlySpan<char>"]}],"Ctor":[{"rva":121424184,"argc":1,"ret":"string","params":["char[]"]},{"rva":121424352,"argc":3,"ret":"string","params":["char[]","int","int"]},{"rva":121424808,"argc":3,"ret":"string","params":["char*","int","int"]},{"rva":121425220,"argc":3,"ret":"string","params":["sbyte*","int","int"]},{"rva":121425760,"argc":4,"ret":"string","params":["sbyte*","int","int","Encoding"]},{"rva":121426284,"argc":2,"ret":"string","params":["char","int"]},{"rva":121426572,"argc":1,"ret":"string","params":["ReadOnlySpan<char>"]}],"CreateStringForSByteConstructor":[{"rva":121425616,"argc":2,"ret":"string","params":["byte*","int"]}],"op_Implicit":[{"rva":121426752,"argc":1,"ret":"ReadOnlySpan<char>","params":["string"]}],"Clone":[{"rva":121426836,"argc":0,"ret":"object","params":[]}],"CopyTo":[{"rva":121426840,"argc":4,"ret":"void","params":["int","char[]","int","int"]}],"ToCharArray":[{"rva":121427260,"argc":0,"ret":"char[]","params":[]},{"rva":121427448,"argc":2,"ret":"char[]","params":["int","int"]}],"IsNullOrEmpty":[{"rva":121427820,"argc":1,"ret":"bool","params":["string"]}],"IsNullOrWhiteSpace":[{"rva":121427848,"argc":1,"ret":"bool","params":["string"]}],"GetRawStringData":[{"rva":121416872,"argc":0,"ret":"ref char","params":[]}],"CreateStringFromEncoding":[{"rva":121428016,"argc":3,"ret":"string","params":["byte*","int","Encoding"]}],"CreateFromChar":[{"rva":121428228,"argc":1,"ret":"string","params":["char"]}],"wstrcpy":[{"rva":121424336,"argc":3,"ret":"void","params":["char*","char*","int"]}],"ToString":[{"rva":121428276,"argc":0,"ret":"string","params":[]},{"rva":121428280,"argc":1,"ret":"string","params":["IFormatProvider"]}],"System.Collections.Generic.IEnumerable<System.Char>.GetEnumerator":[{"rva":121428284,"argc":0,"ret":"IEnumerator<char>","params":[]}],"System.Collections.IEnumerable.GetEnumerator":[{"rva":121428396,"argc":0,"ret":"IEnumerator","params":[]}],"wcslen":[{"rva":121428508,"argc":1,"ret":"int","params":["char*"]}],"GetTypeCode":[{"rva":121428780,"argc":0,"ret":"TypeCode","params":[]}],"System.IConvertible.ToBoolean":[{"rva":121428788,"argc":1,"ret":"bool","params":["IFormatProvider"]}],"System.IConvertible.ToChar":[{"rva":121428896,"argc":1,"ret":"char","params":["IFormatProvider"]}],"System.IConvertible.ToSByte":[{"rva":121429004,"argc":1,"ret":"sbyte","params":["IFormatProvider"]}],"System.IConvertible.ToByte":[{"rva":121429112,"argc":1,"ret":"byte","params":["IFormatProvider"]}],"System.IConvertible.ToInt16":[{"rva":121429220,"argc":1,"ret":"short","params":["IFormatProvider"]}],"System.IConvertible.ToUInt16":[{"rva":121429328,"argc":1,"ret":"ushort","params":["IFormatProvider"]}],"System.IConvertible.ToInt32":[{"rva":121429436,"argc":1,"ret":"int","params":["IFormatProvider"]}],"System.IConvertible.ToUInt32":[{"rva":121429544,"argc":1,"ret":"uint","params":["IFormatProvider"]}],"System.IConvertible.ToInt64":[{"rva":121429652,"argc":1,"ret":"long","params":["IFormatProvider"]}],"System.IConvertible.ToUInt64":[{"rva":121429760,"argc":1,"ret":"ulong","params":["IFormatProvider"]}],"System.IConvertible.ToSingle":[{"rva":121429868,"argc":1,"ret":"float","params":["IFormatProvider"]}],"System.IConvertible.ToDouble":[{"rva":121429976,"argc":1,"ret":"double","params":["IFormatProvider"]}],"System.IConvertible.ToDecimal":[{"rva":121430084,"argc":1,"ret":"Decimal","params":["IFormatProvider"]}],"System.IConvertible.ToDateTime":[{"rva":121430192,"argc":1,"ret":"DateTime","params":["IFormatProvider"]}],"System.IConvertible.ToType":[{"rva":121430300,"argc":2,"ret":"object","params":["Type","IFormatProvider"]}],"Normalize":[{"rva":121430424,"argc":1,"ret":"string","params":["NormalizationForm"]}],"FillStringChecked":[{"rva":121430532,"argc":3,"ret":"void","params":["string","int","string"]}],"Concat":[{"rva":121430672,"argc":2,"ret":"string","params":["object","object"]},{"rva":121430864,"argc":3,"ret":"string","params":["object","object","object"]},{"rva":121431312,"argc":1,"ret":"string","params":["object[]"]},{"rva":121370392,"argc":2,"ret":"string","params":["string","string"]},{"rva":121431116,"argc":3,"ret":"string","params":["string","string","string"]},{"rva":121431900,"argc":4,"ret":"string","params":["string","string","string","string"]},{"rva":121432180,"argc":1,"ret":"string","params":["string[]"]}],"Format":[{"rva":121358544,"argc":2,"ret":"string","params":["string","object"]},{"rva":121432956,"argc":3,"ret":"string","params":["string","object","object"]},{"rva":121433036,"argc":4,"ret":"string","params":["string","object","object","object"]},{"rva":121433116,"argc":2,"ret":"string","params":["string","object[]"]},{"rva":121433296,"argc":3,"ret":"string","params":["IFormatProvider","string","object"]},{"rva":121433384,"argc":4,"ret":"string","params":["IFormatProvider","string","object","object"]},{"rva":121353536,"argc":5,"ret":"string","params":["IFormatProvider","string","object","object","object"]},{"rva":121433476,"argc":3,"ret":"string","params":["IFormatProvider","string","object[]"]}],"FormatHelper":[{"rva":121432696,"argc":3,"ret":"string","params":["IFormatProvider","string","ParamsArray"]}],"Insert":[{"rva":121433664,"argc":2,"ret":"string","params":["int","string"]}],"Join":[{"rva":121434000,"argc":2,"ret":"string","params":["string","string[]"]},{"rva":121434244,"argc":2,"ret":"string","params":["string","object[]"]},{"rva":121434796,"argc":2,"ret":"string","params":["string","IEnumerable<string>"]},{"rva":121434104,"argc":4,"ret":"string","params":["string","string[]","int","int"]}],"JoinCore":[{"rva":121434360,"argc":3,"ret":"string","params":["char*","int","object[]"]},{"rva":121436060,"argc":5,"ret":"string","params":["char*","int","string[]","int","int"]}],"PadLeft":[{"rva":121437008,"argc":1,"ret":"string","params":["int"]},{"rva":121437016,"argc":2,"ret":"string","params":["int","char"]}],"PadRight":[{"rva":121437520,"argc":2,"ret":"string","params":["int","char"]}],"Remove":[{"rva":121438076,"argc":2,"ret":"string","params":["int","int"]},{"rva":121438520,"argc":1,"ret":"string","params":["int"]}],"Replace":[{"rva":121439144,"argc":3,"ret":"string","params":["string","string","StringComparison"]},{"rva":121441140,"argc":2,"ret":"string","params":["char","char"]},{"rva":121440304,"argc":2,"ret":"string","params":["string","string"]}],"ReplaceCore":[{"rva":121439648,"argc":4,"ret":"string","params":["string","string","CultureInfo","CompareOptions"]}],"ReplaceHelper":[{"rva":121441364,"argc":3,"ret":"string","params":["int","string","ReadOnlySpan<int>"]}],"Split":[{"rva":121442188,"argc":2,"ret":"string[]","params":["char","StringSplitOptions options ="]},{"rva":121443204,"argc":1,"ret":"string[]","params":["char[]"]},{"rva":121443324,"argc":2,"ret":"string[]","params":["char[]","int"]},{"rva":121443456,"argc":2,"ret":"string[]","params":["char[]","StringSplitOptions"]},{"rva":121443588,"argc":3,"ret":"string[]","params":["char[]","int","StringSplitOptions"]},{"rva":121446140,"argc":2,"ret":"string[]","params":["string","StringSplitOptions options ="]},{"rva":121447560,"argc":2,"ret":"string[]","params":["string[]","StringSplitOptions"]}],"SplitInternal":[{"rva":121442296,"argc":3,"ret":"string[]","params":["ReadOnlySpan<char>","int","StringSplitOptions"]},{"rva":121446276,"argc":4,"ret":"string[]","params":["string","string[]","int","StringSplitOptions"]},{"rva":121447580,"argc":3,"ret":"string[]","params":["string","int","StringSplitOptions"]}],"SplitKeepEmptyEntries":[{"rva":121444780,"argc":4,"ret":"string[]","params":["ReadOnlySpan<int>","ReadOnlySpan<int>","int","int"]}],"SplitOmitEmptyEntries":[{"rva":121445344,"argc":4,"ret":"string[]","params":["ReadOnlySpan<int>","ReadOnlySpan<int>","int","int"]}],"MakeSeparatorList":[{"rva":121443724,"argc":2,"ret":"void","params":["ReadOnlySpan<char>","ValueListBuilder<int>"]},{"rva":121449084,"argc":2,"ret":"void","params":["string","ValueListBuilder<int>"]},{"rva":121448188,"argc":3,"ret":"void","params":["string[]","ValueListBuilder<int>","ValueListBuilder<int>"]}],"Substring":[{"rva":121449816,"argc":1,"ret":"string","params":["int"]},{"rva":121438716,"argc":2,"ret":"string","params":["int","int"]}],"InternalSubString":[{"rva":121450004,"argc":2,"ret":"string","params":["int","int"]}],"ToLower":[{"rva":121450096,"argc":0,"ret":"string","params":[]},{"rva":121450232,"argc":1,"ret":"string","params":["CultureInfo"]}],"ToLowerInvariant":[{"rva":121450380,"argc":0,"ret":"string","params":[]}],"ToUpper":[{"rva":121450516,"argc":0,"ret":"string","params":[]},{"rva":121450652,"argc":1,"ret":"string","params":["CultureInfo"]}],"ToUpperInvariant":[{"rva":121450800,"argc":0,"ret":"string","params":[]}],"Trim":[{"rva":121450936,"argc":0,"ret":"string","params":[]},{"rva":121451268,"argc":1,"ret":"string","params":["char"]},{"rva":121451672,"argc":1,"ret":"string","params":["char[]"]}],"TrimStart":[{"rva":121451720,"argc":0,"ret":"string","params":[]},{"rva":121451728,"argc":1,"ret":"string","params":["char[]"]}],"TrimEnd":[{"rva":121451776,"argc":0,"ret":"string","params":[]},{"rva":121451784,"argc":1,"ret":"string","params":["char"]},{"rva":121451828,"argc":1,"ret":"string","params":["char[]"]}],"TrimWhiteSpaceHelper":[{"rva":121450944,"argc":1,"ret":"string","params":["string.TrimType"]}],"TrimHelper":[{"rva":121451312,"argc":3,"ret":"string","params":["char*","int","string.TrimType"]}],"CreateTrimmedString":[{"rva":121451876,"argc":2,"ret":"string","params":["int","int"]}],"Contains":[{"rva":121452024,"argc":1,"ret":"bool","params":["string"]},{"rva":121452080,"argc":2,"ret":"bool","params":["string","StringComparison"]},{"rva":121452120,"argc":1,"ret":"bool","params":["char"]}],"IndexOf":[{"rva":121452160,"argc":1,"ret":"int","params":["char"]},{"rva":121452176,"argc":2,"ret":"int","params":["char","int"]},{"rva":121452416,"argc":2,"ret":"int","params":["char","StringComparison"]},{"rva":121452188,"argc":3,"ret":"int","params":["char","int","int"]},{"rva":121454192,"argc":1,"ret":"int","params":["string"]},{"rva":121454208,"argc":2,"ret":"int","params":["string","int"]},{"rva":121452064,"argc":2,"ret":"int","params":["string","StringComparison"]},{"rva":121454224,"argc":3,"ret":"int","params":["string","int","StringComparison"]},{"rva":121454240,"argc":4,"ret":"int","params":["string","int","int","StringComparison"]}],"IndexOfAny":[{"rva":121453020,"argc":1,"ret":"int","params":["char[]"]},{"rva":121453488,"argc":2,"ret":"int","params":["char[]","int"]},{"rva":121453032,"argc":3,"ret":"int","params":["char[]","int","int"]},{"rva":121453500,"argc":4,"ret":"int","params":["char","char","int","int"]},{"rva":121453640,"argc":5,"ret":"int","params":["char","char","char","int","int"]}],"IndexOfCharArray":[{"rva":121453716,"argc":3,"ret":"int","params":["char[]","int","int"]}],"InitializeProbabilisticMap":[{"rva":121449828,"argc":2,"ret":"void","params":["uint*","ReadOnlySpan<char>"]}],"ArrayContains":[{"rva":121454076,"argc":2,"ret":"bool","params":["char","char[]"]}],"IsCharBitSet":[{"rva":121449980,"argc":2,"ret":"bool","params":["uint*","byte"]}],"SetCharBit":[{"rva":121454160,"argc":2,"ret":"void","params":["uint*","byte"]}],"LastIndexOf":[{"rva":121455124,"argc":1,"ret":"int","params":["char"]},{"rva":121455140,"argc":2,"ret":"int","params":["char","int"]},{"rva":121455148,"argc":3,"ret":"int","params":["char","int","int"]},{"rva":121456088,"argc":1,"ret":"int","params":["string"]},{"rva":121457072,"argc":2,"ret":"int","params":["string","StringComparison"]},{"rva":121456104,"argc":4,"ret":"int","params":["string","int","int","StringComparison"]}],"LastIndexOfAny":[{"rva":121455388,"argc":1,"ret":"int","params":["char[]"]},{"rva":121455720,"argc":2,"ret":"int","params":["char[]","int"]},{"rva":121455400,"argc":3,"ret":"int","params":["char[]","int","int"]}],"LastIndexOfCharArray":[{"rva":121455728,"argc":3,"ret":"int","params":["char[]","int","int"]}],"get_Length":[{"rva":121457088,"argc":0,"ret":"int","params":[]}],"IndexOfUnchecked":[{"rva":121457096,"argc":3,"ret":"int","params":["string","int","int"]}],"IndexOfUncheckedIgnoreCase":[{"rva":121457368,"argc":3,"ret":"int","params":["string","int","int"]}],"LastIndexOfUnchecked":[{"rva":121457840,"argc":3,"ret":"int","params":["string","int","int"]}],"LastIndexOfUncheckedIgnoreCase":[{"rva":121458120,"argc":3,"ret":"int","params":["string","int","int"]}],"StartsWithOrdinalUnchecked":[{"rva":121458604,"argc":1,"ret":"bool","params":["string"]}],"FastAllocateString":[{"rva":121424332,"argc":1,"ret":"string","params":["int"]}],"InternalIntern":[{"rva":121458688,"argc":1,"ret":"string","params":["string"]}],"memset":[{"rva":121458692,"argc":3,"ret":"void","params":["byte*","int","int"]}],"memcpy":[{"rva":121458884,"argc":3,"ret":"void","params":["byte*","byte*","int"]}],"bzero":[{"rva":121458896,"argc":2,"ret":"void","params":["byte*","int"]}],"bzero_aligned_1":[{"rva":121458908,"argc":2,"ret":"void","params":["byte*","int"]}],"bzero_aligned_2":[{"rva":121458916,"argc":2,"ret":"void","params":["byte*","int"]}],"bzero_aligned_4":[{"rva":121458924,"argc":2,"ret":"void","params":["byte*","int"]}],"bzero_aligned_8":[{"rva":121458932,"argc":2,"ret":"void","params":["byte*","int"]}],"memcpy_aligned_1":[{"rva":121458940,"argc":3,"ret":"void","params":["byte*","byte*","int"]}],"memcpy_aligned_2":[{"rva":121458952,"argc":3,"ret":"void","params":["byte*","byte*","int"]}],"memcpy_aligned_4":[{"rva":121458964,"argc":3,"ret":"void","params":["byte*","byte*","int"]}],"memcpy_aligned_8":[{"rva":121458976,"argc":3,"ret":"void","params":["byte*","byte*","int"]}],"CreateString":[{"rva":121426264,"argc":3,"ret":"string","params":["sbyte*","int","int"]},{"rva":121458988,"argc":3,"ret":"string","params":["char*","int","int"]},{"rva":121459004,"argc":3,"ret":"string","params":["char[]","int","int"]},{"rva":121416816,"argc":1,"ret":"string","params":["char[]"]},{"rva":121459020,"argc":2,"ret":"string","params":["char","int"]},{"rva":121459032,"argc":4,"ret":"string","params":["sbyte*","int","int","Encoding"]},{"rva":121459052,"argc":1,"ret":"string","params":["ReadOnlySpan<char>"]}],"get_Chars":[{"rva":121403564,"argc":1,"ret":"char","params":["int"]}],"Intern":[{"rva":121459064,"argc":1,"ret":"string","params":["string"]}]},"fields":{"_stringLength":{"off":16,"type":"int"},"_firstChar":{"off":20,"type":"char"},"Empty":{"off":0,"type":"string"}}},"TMPro.TMP_Text":{"idx":32114,"methods":{"get_text":[{"rva":117047764,"argc":0,"ret":"string","params":[]}],"set_text":[{"rva":117048000,"argc":1,"ret":"void","params":["string"]}],"get_textPreprocessor":[{"rva":117048168,"argc":0,"ret":"ITextPreprocessor","params":[]}],"set_textPreprocessor":[{"rva":117048176,"argc":1,"ret":"void","params":["ITextPreprocessor"]}],"get_isRightToLeftText":[{"rva":117048184,"argc":0,"ret":"bool","params":[]}],"set_isRightToLeftText":[{"rva":117048192,"argc":1,"ret":"void","params":["bool"]}],"get_font":[{"rva":117048280,"argc":0,"ret":"TMP_FontAsset","params":[]}],"set_font":[{"rva":117048288,"argc":1,"ret":"void","params":["TMP_FontAsset"]}],"get_fontSharedMaterial":[{"rva":117048520,"argc":0,"ret":"Material","params":[]}],"set_fontSharedMaterial":[{"rva":117048528,"argc":1,"ret":"void","params":["Material"]}],"get_fontSharedMaterials":[{"rva":117048732,"argc":0,"ret":"Material[]","params":[]}],"set_fontSharedMaterials":[{"rva":117048748,"argc":1,"ret":"void","params":["Material[]"]}],"get_fontMaterial":[{"rva":117048836,"argc":0,"ret":"Material","params":[]}],"set_fontMaterial":[{"rva":117048856,"argc":1,"ret":"void","params":["Material"]}],"get_fontMaterials":[{"rva":117049124,"argc":0,"ret":"Material[]","params":[]}],"set_fontMaterials":[{"rva":117049144,"argc":1,"ret":"void","params":["Material[]"]}],"get_color":[{"rva":117049232,"argc":0,"ret":"Color","params":[]}],"set_color":[{"rva":117049252,"argc":1,"ret":"void","params":["Color"]}],"get_alpha":[{"rva":117049372,"argc":0,"ret":"float","params":[]}],"set_alpha":[{"rva":117049380,"argc":1,"ret":"void","params":["float"]}],"get_enableVertexGradient":[{"rva":117049424,"argc":0,"ret":"bool","params":[]}],"set_enableVertexGradient":[{"rva":117049432,"argc":1,"ret":"void","params":["bool"]}],"get_colorGradient":[{"rva":117049476,"argc":0,"ret":"VertexGradient","params":[]}],"set_colorGradient":[{"rva":117049496,"argc":1,"ret":"void","params":["VertexGradient"]}],"get_colorGradientPreset":[{"rva":117049536,"argc":0,"ret":"TMP_ColorGradient","params":[]}],"set_colorGradientPreset":[{"rva":117049544,"argc":1,"ret":"void","params":["TMP_ColorGradient"]}],"get_spriteAsset":[{"rva":117049608,"argc":0,"ret":"TMP_SpriteAsset","params":[]}],"set_spriteAsset":[{"rva":117049616,"argc":1,"ret":"void","params":["TMP_SpriteAsset"]}],"get_tintAllSprites":[{"rva":117049700,"argc":0,"ret":"bool","params":[]}],"set_tintAllSprites":[{"rva":117049708,"argc":1,"ret":"void","params":["bool"]}],"get_styleSheet":[{"rva":117049752,"argc":0,"ret":"TMP_StyleSheet","params":[]}],"set_styleSheet":[{"rva":117049760,"argc":1,"ret":"void","params":["TMP_StyleSheet"]}],"get_textStyle":[{"rva":117049844,"argc":0,"ret":"TMP_Style","params":[]}],"set_textStyle":[{"rva":117050184,"argc":1,"ret":"void","params":["TMP_Style"]}],"get_overrideColorTags":[{"rva":117050288,"argc":0,"ret":"bool","params":[]}],"set_overrideColorTags":[{"rva":117050296,"argc":1,"ret":"void","params":["bool"]}],"get_faceColor":[{"rva":117050340,"argc":0,"ret":"Color32","params":[]}],"set_faceColor":[{"rva":117051312,"argc":1,"ret":"void","params":["Color32"]}],"get_outlineColor":[{"rva":117051464,"argc":0,"ret":"Color32","params":[]}],"set_outlineColor":[{"rva":117052436,"argc":1,"ret":"void","params":["Color32"]}],"get_outlineWidth":[{"rva":117052568,"argc":0,"ret":"float","params":[]}],"set_outlineWidth":[{"rva":117052768,"argc":1,"ret":"void","params":["float"]}],"get_fontSize":[{"rva":117052884,"argc":0,"ret":"float","params":[]}],"set_fontSize":[{"rva":117052892,"argc":1,"ret":"void","params":["float"]}],"get_fontWeight":[{"rva":117052996,"argc":0,"ret":"FontWeight","params":[]}],"set_fontWeight":[{"rva":117053004,"argc":1,"ret":"void","params":["FontWeight"]}],"get_pixelsPerUnit":[{"rva":117053092,"argc":0,"ret":"float","params":[]}],"get_enableAutoSizing":[{"rva":117053456,"argc":0,"ret":"bool","params":[]}],"set_enableAutoSizing":[{"rva":117053464,"argc":1,"ret":"void","params":["bool"]}],"get_fontSizeMin":[{"rva":117053544,"argc":0,"ret":"float","params":[]}],"set_fontSizeMin":[{"rva":117053552,"argc":1,"ret":"void","params":["float"]}],"get_fontSizeMax":[{"rva":117053632,"argc":0,"ret":"float","params":[]}],"set_fontSizeMax":[{"rva":117053640,"argc":1,"ret":"void","params":["float"]}],"get_fontStyle":[{"rva":117053720,"argc":0,"ret":"FontStyles","params":[]}],"set_fontStyle":[{"rva":117053728,"argc":1,"ret":"void","params":["FontStyles"]}],"get_isUsingBold":[{"rva":117053816,"argc":0,"ret":"bool","params":[]}],"get_horizontalAlignment":[{"rva":117053824,"argc":0,"ret":"HorizontalAlignmentOptions","params":[]}],"set_horizontalAlignment":[{"rva":117053832,"argc":1,"ret":"void","params":["HorizontalAlignmentOptions"]}],"get_verticalAlignment":[{"rva":117053876,"argc":0,"ret":"VerticalAlignmentOptions","params":[]}],"set_verticalAlignment":[{"rva":117053884,"argc":1,"ret":"void","params":["VerticalAlignmentOptions"]}],"get_alignment":[{"rva":117053928,"argc":0,"ret":"TextAlignmentOptions","params":[]}],"set_alignment":[{"rva":117053944,"argc":1,"ret":"void","params":["TextAlignmentOptions"]}],"get_characterSpacing":[{"rva":117054012,"argc":0,"ret":"float","params":[]}],"set_characterSpacing":[{"rva":117054020,"argc":1,"ret":"void","params":["float"]}],"get_wordSpacing":[{"rva":117054108,"argc":0,"ret":"float","params":[]}],"set_wordSpacing":[{"rva":117054116,"argc":1,"ret":"void","params":["float"]}],"get_lineSpacing":[{"rva":117054204,"argc":0,"ret":"float","params":[]}],"set_lineSpacing":[{"rva":117054212,"argc":1,"ret":"void","params":["float"]}],"get_lineSpacingAdjustment":[{"rva":117054300,"argc":0,"ret":"float","params":[]}],"set_lineSpacingAdjustment":[{"rva":117054308,"argc":1,"ret":"void","params":["float"]}],"get_paragraphSpacing":[{"rva":117054396,"argc":0,"ret":"float","params":[]}],"set_paragraphSpacing":[{"rva":117054404,"argc":1,"ret":"void","params":["float"]}],"get_characterWidthAdjustment":[{"rva":117054492,"argc":0,"ret":"float","params":[]}],"set_characterWidthAdjustment":[{"rva":117054500,"argc":1,"ret":"void","params":["float"]}],"get_enableWordWrapping":[{"rva":117054588,"argc":0,"ret":"bool","params":[]}],"set_enableWordWrapping":[{"rva":117054596,"argc":1,"ret":"void","params":["bool"]}],"get_wordWrappingRatios":[{"rva":117054684,"argc":0,"ret":"float","params":[]}],"set_wordWrappingRatios":[{"rva":117054692,"argc":1,"ret":"void","params":["float"]}],"get_overflowMode":[{"rva":117054780,"argc":0,"ret":"TextOverflowModes","params":[]}],"set_overflowMode":[{"rva":117054788,"argc":1,"ret":"void","params":["TextOverflowModes"]}],"get_isTextOverflowing":[{"rva":117054876,"argc":0,"ret":"bool","params":[]}],"get_firstOverflowCharacterIndex":[{"rva":117054892,"argc":0,"ret":"int","params":[]}],"get_linkedTextComponent":[{"rva":117054900,"argc":0,"ret":"TMP_Text","params":[]}],"set_linkedTextComponent":[{"rva":117054908,"argc":1,"ret":"void","params":["TMP_Text"]}],"get_isTextTruncated":[{"rva":117055720,"argc":0,"ret":"bool","params":[]}],"get_enableKerning":[{"rva":117055728,"argc":0,"ret":"bool","params":[]}],"set_enableKerning":[{"rva":117055736,"argc":1,"ret":"void","params":["bool"]}],"get_extraPadding":[{"rva":117055824,"argc":0,"ret":"bool","params":[]}],"set_extraPadding":[{"rva":117055832,"argc":1,"ret":"void","params":["bool"]}],"get_richText":[{"rva":117055920,"argc":0,"ret":"bool","params":[]}],"set_richText":[{"rva":117055928,"argc":1,"ret":"void","params":["bool"]}],"get_parseCtrlCharacters":[{"rva":117056016,"argc":0,"ret":"bool","params":[]}],"set_parseCtrlCharacters":[{"rva":117056024,"argc":1,"ret":"void","params":["bool"]}],"get_isOverlay":[{"rva":117056112,"argc":0,"ret":"bool","params":[]}],"set_isOverlay":[{"rva":117056120,"argc":1,"ret":"void","params":["bool"]}],"get_isOrthographic":[{"rva":117056208,"argc":0,"ret":"bool","params":[]}],"set_isOrthographic":[{"rva":117056216,"argc":1,"ret":"void","params":["bool"]}],"get_enableCulling":[{"rva":117056260,"argc":0,"ret":"bool","params":[]}],"set_enableCulling":[{"rva":117056268,"argc":1,"ret":"void","params":["bool"]}],"get_ignoreVisibility":[{"rva":117056336,"argc":0,"ret":"bool","params":[]}],"set_ignoreVisibility":[{"rva":117056344,"argc":1,"ret":"void","params":["bool"]}],"get_horizontalMapping":[{"rva":117056372,"argc":0,"ret":"TextureMappingOptions","params":[]}],"set_horizontalMapping":[{"rva":117056380,"argc":1,"ret":"void","params":["TextureMappingOptions"]}],"get_verticalMapping":[{"rva":117056424,"argc":0,"ret":"TextureMappingOptions","params":[]}],"set_verticalMapping":[{"rva":117056432,"argc":1,"ret":"void","params":["TextureMappingOptions"]}],"get_mappingUvLineOffset":[{"rva":117056476,"argc":0,"ret":"float","params":[]}],"set_mappingUvLineOffset":[{"rva":117056484,"argc":1,"ret":"void","params":["float"]}],"get_renderMode":[{"rva":117056528,"argc":0,"ret":"TextRenderFlags","params":[]}],"set_renderMode":[{"rva":117056536,"argc":1,"ret":"void","params":["TextRenderFlags"]}],"get_geometrySortingOrder":[{"rva":117056564,"argc":0,"ret":"VertexSortingOrder","params":[]}],"set_geometrySortingOrder":[{"rva":117056572,"argc":1,"ret":"void","params":["VertexSortingOrder"]}],"get_isTextObjectScaleStatic":[{"rva":117056600,"argc":0,"ret":"bool","params":[]}],"set_isTextObjectScaleStatic":[{"rva":117056608,"argc":1,"ret":"void","params":["bool"]}],"get_vertexBufferAutoSizeReduction":[{"rva":117056752,"argc":0,"ret":"bool","params":[]}],"set_vertexBufferAutoSizeReduction":[{"rva":117056760,"argc":1,"ret":"void","params":["bool"]}],"get_firstVisibleCharacter":[{"rva":117056788,"argc":0,"ret":"int","params":[]}],"set_firstVisibleCharacter":[{"rva":117056796,"argc":1,"ret":"void","params":["int"]}],"get_maxVisibleCharacters":[{"rva":117056840,"argc":0,"ret":"int","params":[]}],"set_maxVisibleCharacters":[{"rva":117056848,"argc":1,"ret":"void","params":["int"]}],"get_maxVisibleWords":[{"rva":117056892,"argc":0,"ret":"int","params":[]}],"set_maxVisibleWords":[{"rva":117056900,"argc":1,"ret":"void","params":["int"]}],"get_maxVisibleLines":[{"rva":117056944,"argc":0,"ret":"int","params":[]}],"set_maxVisibleLines":[{"rva":117056952,"argc":1,"ret":"void","params":["int"]}],"get_useMaxVisibleDescender":[{"rva":117056996,"argc":0,"ret":"bool","params":[]}],"set_useMaxVisibleDescender":[{"rva":117057004,"argc":1,"ret":"void","params":["bool"]}],"get_pageToDisplay":[{"rva":117057048,"argc":0,"ret":"int","params":[]}],"set_pageToDisplay":[{"rva":117057056,"argc":1,"ret":"void","params":["int"]}],"get_margin":[{"rva":117057100,"argc":0,"ret":"Vector4","params":[]}],"set_margin":[{"rva":117057120,"argc":1,"ret":"void","params":["Vector4"]}],"get_textInfo":[{"rva":117057284,"argc":0,"ret":"TMP_TextInfo","params":[]}],"get_havePropertiesChanged":[{"rva":117057292,"argc":0,"ret":"bool","params":[]}],"set_havePropertiesChanged":[{"rva":117057300,"argc":1,"ret":"void","params":["bool"]}],"get_isUsingLegacyAnimationComponent":[{"rva":117057336,"argc":0,"ret":"bool","params":[]}],"set_isUsingLegacyAnimationComponent":[{"rva":117057344,"argc":1,"ret":"void","params":["bool"]}],"get_transform":[{"rva":117057352,"argc":0,"ret":"Transform","params":[]}],"get_rectTransform":[{"rva":117057524,"argc":0,"ret":"RectTransform","params":[]}],"get_autoSizeTextContainer":[{"rva":117057696,"argc":0,"ret":"bool","params":[]}],"set_autoSizeTextContainer":[{"rva":117057704,"argc":1,"ret":"void","params":["bool"]}],"get_mesh":[{"rva":117057712,"argc":0,"ret":"Mesh","params":[]}],"get_isVolumetricText":[{"rva":117057720,"argc":0,"ret":"bool","params":[]}],"set_isVolumetricText":[{"rva":117057728,"argc":1,"ret":"void","params":["bool"]}],"get_bounds":[{"rva":117057840,"argc":0,"ret":"Bounds","params":[]}],"get_textBounds":[{"rva":117058004,"argc":0,"ret":"Bounds","params":[]}],"add_OnFontAssetRequest":[{"rva":117058484,"argc":1,"ret":"void","params":["Func<int, string, TMP_FontAsset>"]}],"remove_OnFontAssetRequest":[{"rva":117058740,"argc":1,"ret":"void","params":["Func<int, string, TMP_FontAsset>"]}],"add_OnSpriteAssetRequest":[{"rva":117058996,"argc":1,"ret":"void","params":["Func<int, string, TMP_SpriteAsset>"]}],"remove_OnSpriteAssetRequest":[{"rva":117059252,"argc":1,"ret":"void","params":["Func<int, string, TMP_SpriteAsset>"]}],"add_OnPreRenderText":[{"rva":117059508,"argc":1,"ret":"void","params":["Action<TMP_TextInfo>"]}],"remove_OnPreRenderText":[{"rva":117059688,"argc":1,"ret":"void","params":["Action<TMP_TextInfo>"]}],"get_spriteAnimator":[{"rva":117059868,"argc":0,"ret":"TMP_SpriteAnimator","params":[]}],"get_flexibleHeight":[{"rva":117060144,"argc":0,"ret":"float","params":[]}],"get_flexibleWidth":[{"rva":117060152,"argc":0,"ret":"float","params":[]}],"get_minWidth":[{"rva":117060160,"argc":0,"ret":"float","params":[]}],"get_minHeight":[{"rva":117060168,"argc":0,"ret":"float","params":[]}],"get_maxWidth":[{"rva":117060176,"argc":0,"ret":"float","params":[]}],"get_maxHeight":[{"rva":117060184,"argc":0,"ret":"float","params":[]}],"get_layoutElement":[{"rva":117060192,"argc":0,"ret":"LayoutElement","params":[]}],"get_preferredWidth":[{"rva":117060364,"argc":0,"ret":"float","params":[]}],"get_preferredHeight":[{"rva":117060724,"argc":0,"ret":"float","params":[]}],"get_renderedWidth":[{"rva":117061148,"argc":0,"ret":"float","params":[]}],"get_renderedHeight":[{"rva":117061268,"argc":0,"ret":"float","params":[]}],"get_layoutPriority":[{"rva":117061396,"argc":0,"ret":"int","params":[]}],"LoadFontAsset":[{"rva":117061404,"argc":0,"ret":"void","params":[]}],"SetSharedMaterial":[{"rva":117061408,"argc":1,"ret":"void","params":["Material"]}],"GetMaterial":[{"rva":117061412,"argc":1,"ret":"Material","params":["Material"]}],"GetSharedMaterials":[{"rva":117061420,"argc":0,"ret":"Material[]","params":[]}],"SetSharedMaterials":[{"rva":117061428,"argc":1,"ret":"void","params":["Material[]"]}],"GetMaterials":[{"rva":117061432,"argc":1,"ret":"Material[]","params":["Material[]"]}],"CreateMaterialInstance":[{"rva":117061440,"argc":1,"ret":"Material","params":["Material"]}],"SetVertexColorGradient":[{"rva":117061644,"argc":1,"ret":"void","params":["TMP_ColorGradient"]}],"SetFaceColor":[{"rva":117061832,"argc":1,"ret":"void","params":["Color32"]}],"SetOutlineColor":[{"rva":117061836,"argc":1,"ret":"void","params":["Color32"]}],"SetOutlineThickness":[{"rva":117061840,"argc":1,"ret":"void","params":["float"]}],"SetShaderDepth":[{"rva":117061844,"argc":0,"ret":"void","params":[]}],"SetCulling":[{"rva":117061848,"argc":0,"ret":"void","params":[]}],"UpdateCulling":[{"rva":117061852,"argc":0,"ret":"void","params":[]}],"GetPaddingForMaterial":[{"rva":117061856,"argc":0,"ret":"float","params":[]},{"rva":117062136,"argc":1,"ret":"float","params":["Material"]}],"GetTextContainerLocalCorners":[{"rva":117062388,"argc":0,"ret":"Vector3[]","params":[]}],"ForceMeshUpdate":[{"rva":117062396,"argc":2,"ret":"void","params":["bool ignoreActiveState =","bool forceTextReparsing ="]}],"UpdateGeometry":[{"rva":117062400,"argc":2,"ret":"void","params":["Mesh","int"]}],"UpdateVertexData":[{"rva":117062404,"argc":1,"ret":"void","params":["TMP_VertexDataUpdateFlags"]},{"rva":117062408,"argc":0,"ret":"void","params":[]}],"UpdateMeshPadding":[{"rva":117062412,"argc":0,"ret":"void","params":[]}],"CrossFadeColor":[{"rva":117062416,"argc":4,"ret":"void","params":["Color","float","bool","bool"]}],"CrossFadeAlpha":[{"rva":117062556,"argc":3,"ret":"void","params":["float","float","bool"]}],"InternalCrossFadeColor":[{"rva":117062640,"argc":4,"ret":"void","params":["Color","float","bool","bool"]}],"InternalCrossFadeAlpha":[{"rva":117062644,"argc":3,"ret":"void","params":["float","float","bool"]}],"ParseInputText":[{"rva":117062648,"argc":0,"ret":"void","params":[]}],"PopulateTextBackingArray":[{"rva":117062916,"argc":1,"ret":"void","params":["string"]},{"rva":117065488,"argc":3,"ret":"void","params":["string","int","int"]},{"rva":117065744,"argc":3,"ret":"void","params":["StringBuilder","int","int"]},{"rva":117066048,"argc":3,"ret":"void","params":["char[]","int","int"]}],"PopulateTextProcessingArray":[{"rva":117062940,"argc":0,"ret":"void","params":[]}],"SetTextInternal":[{"rva":117071116,"argc":1,"ret":"void","params":["string"]}],"SetText":[{"rva":117071196,"argc":2,"ret":"void","params":["string","bool syncTextInputBox ="]},{"rva":117071336,"argc":2,"ret":"void","params":["string","float"]},{"rva":117072216,"argc":3,"ret":"void","params":["string","float","float"]},{"rva":117072244,"argc":4,"ret":"void","params":["string","float","float","float"]},{"rva":117072268,"argc":5,"ret":"void","params":["string","float","float","float","float"]},{"rva":117072288,"argc":6,"ret":"void","params":["string","float","float","float","float","float"]},{"rva":117072304,"argc":7,"ret":"void","params":["string","float","float","float","float","float","float"]},{"rva":117072316,"argc":8,"ret":"void","params":["string","float","float","float","float","float","float","float"]},{"rva":117071368,"argc":9,"ret":"void","params":["string","float","float","float","float","float","float","float","float"]},{"rva":117073064,"argc":1,"ret":"void","params":["StringBuilder"]},{"rva":117073136,"argc":3,"ret":"void","params":["StringBuilder","int","int"]},{"rva":117073232,"argc":1,"ret":"void","params":["char[]"]},{"rva":117073352,"argc":3,"ret":"void","params":["char[]","int","int"]}],"SetCharArray":[{"rva":117073356,"argc":1,"ret":"void","params":["char[]"]},{"rva":117073256,"argc":3,"ret":"void","params":["char[]","int","int"]}],"GetStyle":[{"rva":117049944,"argc":1,"ret":"TMP_Style","params":["int"]}],"ReplaceOpeningStyleTag":[{"rva":117068060,"argc":5,"ret":"bool","params":["TMP_Text.TextBackingContainer","int","int","TMP_Text.UnicodeChar[]","int"]},{"rva":117074420,"argc":5,"ret":"bool","params":["int[]","int","int","TMP_Text.UnicodeChar[]","int"]}],"ReplaceClosingStyleTag":[{"rva":117069124,"argc":4,"ret":"void","params":["TMP_Text.TextBackingContainer","int","TMP_Text.UnicodeChar[]","int"]},{"rva":117075484,"argc":4,"ret":"void","params":["int[]","int","TMP_Text.UnicodeChar[]","int"]}],"InsertOpeningStyleTag":[{"rva":117066328,"argc":4,"ret":"bool","params":["TMP_Style","int","TMP_Text.UnicodeChar[]","int"]}],"InsertClosingStyleTag":[{"rva":117070140,"argc":2,"ret":"void","params":["TMP_Text.UnicodeChar[]","int"]}],"GetMarkupTagHashCode":[{"rva":117074148,"argc":2,"ret":"int","params":["int[]","int"]},{"rva":117067804,"argc":2,"ret":"int","params":["TMP_Text.TextBackingContainer","int"]}],"GetStyleHashCode":[{"rva":117076500,"argc":3,"ret":"int","params":["int[]","int","int"]},{"rva":117073380,"argc":3,"ret":"int","params":["TMP_Text.TextBackingContainer","int","int"]}],"AddFloatToInternalTextBackingArray":[{"rva":117072324,"argc":4,"ret":"void","params":["float","int","int","int"]}],"AddIntegerToInternalTextBackingArray":[{"rva":117076712,"argc":3,"ret":"void","params":["double","int","int"]}],"InternalTextBackingArrayToString":[{"rva":117047788,"argc":0,"ret":"string","params":[]}],"SetArraySizes":[{"rva":117077016,"argc":1,"ret":"int","params":["TMP_Text.UnicodeChar[]"]}],"GetPreferredValues":[{"rva":117077024,"argc":0,"ret":"Vector2","params":[]},{"rva":117077104,"argc":2,"ret":"Vector2","params":["float","float"]},{"rva":117077576,"argc":1,"ret":"Vector2","params":["string"]},{"rva":117077876,"argc":3,"ret":"Vector2","params":["string","float","float"]}],"GetPreferredWidth":[{"rva":117060400,"argc":0,"ret":"float","params":[]},{"rva":117077296,"argc":1,"ret":"float","params":["Vector2"]}],"GetPreferredHeight":[{"rva":117060760,"argc":0,"ret":"float","params":[]},{"rva":117077400,"argc":1,"ret":"float","params":["Vector2"]}],"GetRenderedValues":[{"rva":117078092,"argc":0,"ret":"Vector2","params":[]},{"rva":117078152,"argc":1,"ret":"Vector2","params":["bool"]}],"GetRenderedWidth":[{"rva":117061208,"argc":0,"ret":"float","params":[]},{"rva":117078760,"argc":1,"ret":"float","params":["bool"]}],"GetRenderedHeight":[{"rva":117061332,"argc":0,"ret":"float","params":[]},{"rva":117078820,"argc":1,"ret":"float","params":["bool"]}],"CalculatePreferredValues":[{"rva":117078884,"argc":4,"ret":"Vector2","params":["float","Vector2","bool","bool"]}],"GetCompoundBounds":[{"rva":117112316,"argc":0,"ret":"Bounds","params":[]}],"GetCanvasSpaceClippingRect":[{"rva":117112328,"argc":0,"ret":"Rect","params":[]}],"GetTextBounds":[{"rva":117058028,"argc":0,"ret":"Bounds","params":[]},{"rva":117078212,"argc":1,"ret":"Bounds","params":["bool"]}],"AdjustLineOffset":[{"rva":117112336,"argc":3,"ret":"void","params":["int","int","float"]}],"ResizeLineExtents":[{"rva":117112564,"argc":1,"ret":"void","params":["int"]}],"GetTextInfo":[{"rva":117112972,"argc":1,"ret":"TMP_TextInfo","params":["string"]}],"ComputeMarginSize":[{"rva":117112980,"argc":0,"ret":"void","params":[]}],"InsertNewLine":[{"rva":117112984,"argc":11,"ret":"void","params":["int","float","float","float","float","float","float","float","float","bool","float"]}],"SaveWordWrappingState":[{"rva":117111444,"argc":3,"ret":"void","params":["WordWrapState","int","int"]}],"RestoreWordWrappingState":[{"rva":117110544,"argc":1,"ret":"int","params":["WordWrapState"]}],"SaveGlyphVertexInfo":[{"rva":117114196,"argc":3,"ret":"void","params":["float","float","Color32"]}],"SaveSpriteVertexInfo":[{"rva":117128012,"argc":1,"ret":"void","params":["Color32"]}],"FillCharacterVertexBuffers":[{"rva":117137880,"argc":2,"ret":"void","params":["int","int"]},{"rva":117138876,"argc":3,"ret":"void","params":["int","int","bool"]}],"FillSpriteVertexBuffers":[{"rva":117140356,"argc":2,"ret":"void","params":["int","int"]}],"DrawUnderlineMesh":[{"rva":117141352,"argc":8,"ret":"void","params":["Vector3","Vector3","int","float","float","float","float","Color32"]}],"DrawTextHighlight":[{"rva":117144680,"argc":4,"ret":"void","params":["Vector3","Vector3","int","Color32"]}],"LoadDefaultSettings":[{"rva":117145828,"argc":0,"ret":"void","params":[]}],"GetSpecialCharacters":[{"rva":117146500,"argc":1,"ret":"void","params":["TMP_FontAsset"]}],"GetEllipsisSpecialCharacter":[{"rva":117146544,"argc":1,"ret":"void","params":["TMP_FontAsset"]}],"GetUnderlineSpecialCharacter":[{"rva":117144252,"argc":1,"ret":"void","params":["TMP_FontAsset"]}],"ReplaceTagWithCharacter":[{"rva":117147112,"argc":4,"ret":"void","params":["int[]","int","int","char"]}],"GetFontAssetForWeight":[{"rva":117147220,"argc":1,"ret":"TMP_FontAsset","params":["int"]}],"GetTextElement":[{"rva":117147388,"argc":5,"ret":"TMP_TextElement","params":["uint","TMP_FontAsset","FontStyles","FontWeight","bool"]}],"SetActiveSubMeshes":[{"rva":117148368,"argc":1,"ret":"void","params":["bool"]}],"DestroySubMeshObjects":[{"rva":117148372,"argc":0,"ret":"void","params":[]}],"ClearMesh":[{"rva":117148376,"argc":0,"ret":"void","params":[]},{"rva":117148380,"argc":1,"ret":"void","params":["bool"]}],"GetParsedText":[{"rva":117148384,"argc":0,"ret":"string","params":[]}],"IsSelfOrLinkedAncestor":[{"rva":117055492,"argc":1,"ret":"bool","params":["TMP_Text"]}],"ReleaseLinkedTextComponent":[{"rva":117055184,"argc":1,"ret":"void","params":["TMP_Text"]}],"PackUV":[{"rva":117144592,"argc":3,"ret":"Vector2","params":["float","float","float"]},{"rva":117148632,"argc":2,"ret":"float","params":["float","float"]}],"InternalUpdate":[{"rva":117148728,"argc":0,"ret":"void","params":[]}],"HexToInt":[{"rva":117148732,"argc":1,"ret":"int","params":["char"]}],"GetUTF16":[{"rva":117148772,"argc":2,"ret":"int","params":["string","int"]},{"rva":117073644,"argc":2,"ret":"int","params":["int[]","int"]},{"rva":117148952,"argc":2,"ret":"int","params":["uint[]","int"]},{"rva":117149132,"argc":2,"ret":"int","params":["StringBuilder","int"]},{"rva":117067316,"argc":2,"ret":"int","params":["TMP_Text.TextBackingContainer","int"]}],"GetUTF32":[{"rva":117149312,"argc":2,"ret":"int","params":["string","int"]},{"rva":117073824,"argc":2,"ret":"int","params":["int[]","int"]},{"rva":117149636,"argc":2,"ret":"int","params":["uint[]","int"]},{"rva":117149960,"argc":2,"ret":"int","params":["StringBuilder","int"]},{"rva":117067488,"argc":2,"ret":"int","params":["TMP_Text.TextBackingContainer","int"]}],"HexCharsToColor":[{"rva":117150284,"argc":2,"ret":"Color32","params":["char[]","int"]},{"rva":117151428,"argc":3,"ret":"Color32","params":["char[]","int","int"]}],"GetAttributeParameters":[{"rva":117152000,"argc":4,"ret":"int","params":["char[]","int","int","float[]"]}],"ConvertToFloat":[{"rva":117152556,"argc":3,"ret":"float","params":["char[]","int","int"]},{"rva":117152184,"argc":4,"ret":"float","params":["char[]","int","int","int"]}],"ValidateHtmlTag":[{"rva":117087608,"argc":3,"ret":"bool","params":["TMP_Text.UnicodeChar[]","int","int"]}],".ctor":[{"rva":117152588,"argc":0,"ret":"void","params":[]}],".cctor":[{"rva":117156292,"argc":0,"ret":"void","params":[]}]},"fields":{"m_text":{"off":208,"type":"string"},"m_IsTextBackingStringDirty":{"off":216,"type":"bool"},"m_TextPreprocessor":{"off":224,"type":"ITextPreprocessor"},"m_isRightToLeft":{"off":232,"type":"bool"},"m_fontAsset":{"off":240,"type":"TMP_FontAsset"},"m_currentFontAsset":{"off":248,"type":"TMP_FontAsset"},"m_isSDFShader":{"off":256,"type":"bool"},"m_sharedMaterial":{"off":264,"type":"Material"},"m_currentMaterial":{"off":272,"type":"Material"},"m_materialReferences":{"off":0,"type":"MaterialReference[]"},"m_materialReferenceIndexLookup":{"off":8,"type":"Dictionary<int, int>"},"m_materialReferenceStack":{"off":16,"type":"TMP_TextProcessingStack<MaterialReference>"},"m_currentMaterialIndex":{"off":280,"type":"int"},"m_fontSharedMaterials":{"off":288,"type":"Material[]"},"m_fontMaterial":{"off":296,"type":"Material"},"m_fontMaterials":{"off":304,"type":"Material[]"},"m_isMaterialDirty":{"off":312,"type":"bool"},"m_fontColor32":{"off":316,"type":"Color32"},"m_fontColor":{"off":320,"type":"Color"},"s_colorWhite":{"off":104,"type":"Color32"},"m_underlineColor":{"off":336,"type":"Color32"},"m_strikethroughColor":{"off":340,"type":"Color32"},"m_enableVertexGradient":{"off":344,"type":"bool"},"m_colorMode":{"off":348,"type":"ColorMode"},"m_fontColorGradient":{"off":352,"type":"VertexGradient"},"m_fontColorGradientPreset":{"off":416,"type":"TMP_ColorGradient"},"m_spriteAsset":{"off":424,"type":"TMP_SpriteAsset"},"m_tintAllSprites":{"off":432,"type":"bool"},"m_tintSprite":{"off":433,"type":"bool"},"m_spriteColor":{"off":436,"type":"Color32"},"m_StyleSheet":{"off":440,"type":"TMP_StyleSheet"},"m_TextStyle":{"off":448,"type":"TMP_Style"},"m_TextStyleHashCode":{"off":456,"type":"int"},"m_overrideHtmlColors":{"off":460,"type":"bool"},"m_faceColor":{"off":464,"type":"Color32"},"m_outlineColor":{"off":468,"type":"Color32"},"m_outlineWidth":{"off":472,"type":"float"},"m_fontSize":{"off":476,"type":"float"},"m_currentFontSize":{"off":480,"type":"float"},"m_fontSizeBase":{"off":484,"type":"float"},"m_sizeStack":{"off":488,"type":"TMP_TextProcessingStack<float>"},"m_fontWeight":{"off":520,"type":"FontWeight"},"m_FontWeightInternal":{"off":524,"type":"FontWeight"},"m_FontWeightStack":{"off":528,"type":"TMP_TextProcessingStack<FontWeight>"},"m_enableAutoSizing":{"off":560,"type":"bool"},"m_maxFontSize":{"off":564,"type":"float"},"m_minFontSize":{"off":568,"type":"float"},"m_AutoSizeIterationCount":{"off":572,"type":"int"},"m_AutoSizeMaxIterationCount":{"off":576,"type":"int"},"m_IsAutoSizePointSizeSet":{"off":580,"type":"bool"},"m_fontSizeMin":{"off":584,"type":"float"},"m_fontSizeMax":{"off":588,"type":"float"},"m_fontStyle":{"off":592,"type":"FontStyles"},"m_FontStyleInternal":{"off":596,"type":"FontStyles"},"m_fontStyleStack":{"off":600,"type":"TMP_FontStyleStack"},"m_isUsingBold":{"off":610,"type":"bool"},"m_HorizontalAlignment":{"off":612,"type":"HorizontalAlignmentOptions"},"m_VerticalAlignment":{"off":616,"type":"VerticalAlignmentOptions"},"m_textAlignment":{"off":620,"type":"TextAlignmentOptions"},"m_lineJustification":{"off":624,"type":"HorizontalAlignmentOptions"},"m_lineJustificationStack":{"off":632,"type":"TMP_TextProcessingStack<HorizontalAlignmentOptions>"},"m_textContainerLocalCorners":{"off":664,"type":"Vector3[]"},"m_characterSpacing":{"off":672,"type":"float"},"m_cSpacing":{"off":676,"type":"float"},"m_monoSpacing":{"off":680,"type":"float"},"m_wordSpacing":{"off":684,"type":"float"},"m_lineSpacing":{"off":688,"type":"float"},"m_lineSpacingDelta":{"off":692,"type":"float"},"m_lineHeight":{"off":696,"type":"float"},"m_IsDrivenLineSpacing":{"off":700,"type":"bool"},"m_lineSpacingMax":{"off":704,"type":"float"},"m_paragraphSpacing":{"off":708,"type":"float"},"m_charWidthMaxAdj":{"off":712,"type":"float"},"m_charWidthAdjDelta":{"off":716,"type":"float"},"m_enableWordWrapping":{"off":720,"type":"bool"},"m_isCharacterWrappingEnabled":{"off":721,"type":"bool"},"m_isNonBreakingSpace":{"off":722,"type":"bool"},"m_isIgnoringAlignment":{"off":723,"type":"bool"},"m_wordWrappingRatios":{"off":724,"type":"float"},"m_overflowMode":{"off":728,"type":"TextOverflowModes"},"m_firstOverflowCharacterIndex":{"off":732,"type":"int"},"m_linkedTextComponent":{"off":736,"type":"TMP_Text"},"parentLinkedComponent":{"off":744,"type":"TMP_Text"},"m_isTextTruncated":{"off":752,"type":"bool"},"m_enableKerning":{"off":753,"type":"bool"},"m_GlyphHorizontalAdvanceAdjustment":{"off":756,"type":"float"},"m_enableExtraPadding":{"off":760,"type":"bool"},"checkPaddingRequired":{"off":761,"type":"bool"},"m_isRichText":{"off":762,"type":"bool"},"m_parseCtrlCharacters":{"off":763,"type":"bool"},"m_isOverlay":{"off":764,"type":"bool"},"m_isOrthographic":{"off":765,"type":"bool"},"m_isCullingEnabled":{"off":766,"type":"bool"},"m_isMaskingEnabled":{"off":767,"type":"bool"},"isMaskUpdateRequired":{"off":768,"type":"bool"},"m_ignoreCulling":{"off":769,"type":"bool"},"m_horizontalMapping":{"off":772,"type":"TextureMappingOptions"},"m_verticalMapping":{"off":776,"type":"TextureMappingOptions"},"m_uvLineOffset":{"off":780,"type":"float"},"m_renderMode":{"off":784,"type":"TextRenderFlags"},"m_geometrySortingOrder":{"off":788,"type":"VertexSortingOrder"},"m_IsTextObjectScaleStatic":{"off":792,"type":"bool"},"m_VertexBufferAutoSizeReduction":{"off":793,"type":"bool"},"m_firstVisibleCharacter":{"off":796,"type":"int"},"m_maxVisibleCharacters":{"off":800,"type":"int"},"m_maxVisibleWords":{"off":804,"type":"int"},"m_maxVisibleLines":{"off":808,"type":"int"},"m_useMaxVisibleDescender":{"off":812,"type":"bool"},"m_pageToDisplay":{"off":816,"type":"int"},"m_isNewPage":{"off":820,"type":"bool"},"m_margin":{"off":824,"type":"Vector4"},"m_marginLeft":{"off":840,"type":"float"},"m_marginRight":{"off":844,"type":"float"},"m_marginWidth":{"off":848,"type":"float"},"m_marginHeight":{"off":852,"type":"float"},"m_width":{"off":856,"type":"float"},"m_textInfo":{"off":864,"type":"TMP_TextInfo"},"m_havePropertiesChanged":{"off":872,"type":"bool"},"m_isUsingLegacyAnimationComponent":{"off":873,"type":"bool"},"m_transform":{"off":880,"type":"Transform"},"m_rectTransform":{"off":888,"type":"RectTransform"},"m_PreviousRectTransformSize":{"off":896,"type":"Vector2"},"m_PreviousPivotPosition":{"off":904,"type":"Vector2"},"m_autoSizeTextContainer":{"off":913,"type":"bool"},"m_mesh":{"off":920,"type":"Mesh"},"m_isVolumetricText":{"off":928,"type":"bool"},"OnFontAssetRequest":{"off":112,"type":"Func<int, string, TMP_FontAsset>"},"OnSpriteAssetRequest":{"off":120,"type":"Func<int, string, TMP_SpriteAsset>"},"OnPreRenderText":{"off":936,"type":"Action<TMP_TextInfo>"},"m_spriteAnimator":{"off":944,"type":"TMP_SpriteAnimator"},"m_flexibleHeight":{"off":952,"type":"float"},"m_flexibleWidth":{"off":956,"type":"float"},"m_minWidth":{"off":960,"type":"float"},"m_minHeight":{"off":964,"type":"float"},"m_maxWidth":{"off":968,"type":"float"},"m_maxHeight":{"off":972,"type":"float"},"m_LayoutElement":{"off":976,"type":"LayoutElement"},"m_preferredWidth":{"off":984,"type":"float"},"m_renderedWidth":{"off":988,"type":"float"},"m_isPreferredWidthDirty":{"off":992,"type":"bool"},"m_preferredHeight":{"off":996,"type":"float"},"m_renderedHeight":{"off":1000,"type":"float"},"m_isPreferredHeightDirty":{"off":1004,"type":"bool"},"m_isCalculatingPreferredValues":{"off":1005,"type":"bool"},"m_layoutPriority":{"off":1008,"type":"int"},"m_isLayoutDirty":{"off":1012,"type":"bool"},"m_isAwake":{"off":1013,"type":"bool"},"m_isWaitingOnResourceLoad":{"off":1014,"type":"bool"},"m_inputSource":{"off":1016,"type":"TMP_Text.TextInputSources"},"m_fontScaleMultiplier":{"off":1020,"type":"float"},"m_htmlTag":{"off":128,"type":"char[]"},"m_xmlAttribute":{"off":136,"type":"RichTextTagAttribute[]"},"m_attributeParameterValues":{"off":144,"type":"float[]"},"tag_LineIndent":{"off":1024,"type":"float"},"tag_Indent":{"off":1028,"type":"float"},"m_indentStack":{"off":1032,"type":"TMP_TextProcessingStack<float>"},"tag_NoParsing":{"off":1064,"type":"bool"},"m_isParsingText":{"off":1065,"type":"bool"},"m_FXMatrix":{"off":1068,"type":"Matrix4x4"},"m_isFXMatrixSet":{"off":1132,"type":"bool"},"m_TextProcessingArray":{"off":1136,"type":"TMP_Text.UnicodeChar[]"},"m_InternalTextProcessingArraySize":{"off":1144,"type":"int"},"m_internalCharacterInfo":{"off":1152,"type":"TMP_CharacterInfo[]"},"m_totalCharacterCount":{"off":1160,"type":"int"},"m_SavedWordWrapState":{"off":152,"type":"WordWrapState"},"m_SavedLineState":{"off":1040,"type":"WordWrapState"},"m_SavedEllipsisState":{"off":1928,"type":"WordWrapState"},"m_SavedLastValidState":{"off":2816,"type":"WordWrapState"},"m_SavedSoftLineBreakState":{"off":3704,"type":"WordWrapState"},"m_EllipsisInsertionCandidateStack":{"off":4592,"type":"TMP_TextProcessingStack<WordWrapState>"},"m_characterCount":{"off":1164,"type":"int"},"m_firstCharacterOfLine":{"off":1168,"type":"int"},"m_firstVisibleCharacterOfLine":{"off":1172,"type":"int"},"m_lastCharacterOfLine":{"off":1176,"type":"int"},"m_lastVisibleCharacterOfLine":{"off":1180,"type":"int"},"m_lineNumber":{"off":1184,"type":"int"},"m_lineVisibleCharacterCount":{"off":1188,"type":"int"},"m_pageNumber":{"off":1192,"type":"int"},"m_PageAscender":{"off":1196,"type":"float"},"m_maxTextAscender":{"off":1200,"type":"float"},"m_maxCapHeight":{"off":1204,"type":"float"},"m_ElementAscender":{"off":1208,"type":"float"},"m_ElementDescender":{"off":1212,"type":"float"},"m_maxLineAscender":{"off":1216,"type":"float"},"m_maxLineDescender":{"off":1220,"type":"float"},"m_startOfLineAscender":{"off":1224,"type":"float"},"m_startOfLineDescender":{"off":1228,"type":"float"},"m_lineOffset":{"off":1232,"type":"float"},"m_meshExtents":{"off":1236,"type":"Extents"},"m_htmlColor":{"off":1252,"type":"Color32"},"m_colorStack":{"off":1256,"type":"TMP_TextProcessingStack<Color32>"},"m_underlineColorStack":{"off":1288,"type":"TMP_TextProcessingStack<Color32>"},"m_strikethroughColorStack":{"off":1320,"type":"TMP_TextProcessingStack<Color32>"},"m_HighlightStateStack":{"off":1352,"type":"TMP_TextProcessingStack<HighlightState>"},"m_colorGradientPreset":{"off":1400,"type":"TMP_ColorGradient"},"m_colorGradientStack":{"off":1408,"type":"TMP_TextProcessingStack<TMP_ColorGradient>"},"m_colorGradientPresetIsTinted":{"off":1448,"type":"bool"},"m_tabSpacing":{"off":1452,"type":"float"},"m_spacing":{"off":1456,"type":"float"},"m_TextStyleStacks":{"off":1464,"type":"TMP_TextProcessingStack<int>[]"},"m_TextStyleStackDepth":{"off":1472,"type":"int"},"m_ItalicAngleStack":{"off":1480,"type":"TMP_TextProcessingStack<int>"},"m_ItalicAngle":{"off":1512,"type":"int"},"m_actionStack":{"off":1520,"type":"TMP_TextProcessingStack<int>"},"m_padding":{"off":1552,"type":"float"},"m_baselineOffset":{"off":1556,"type":"float"},"m_baselineOffsetStack":{"off":1560,"type":"TMP_TextProcessingStack<float>"},"m_xAdvance":{"off":1592,"type":"float"},"m_textElementType":{"off":1596,"type":"TMP_TextElementType"},"m_cached_TextElement":{"off":1600,"type":"TMP_TextElement"},"m_Ellipsis":{"off":1608,"type":"TMP_Text.SpecialCharacter"},"m_Underline":{"off":1640,"type":"TMP_Text.SpecialCharacter"},"m_defaultSpriteAsset":{"off":1672,"type":"TMP_SpriteAsset"},"m_currentSpriteAsset":{"off":1680,"type":"TMP_SpriteAsset"},"m_spriteCount":{"off":1688,"type":"int"},"m_spriteIndex":{"off":1692,"type":"int"},"m_spriteAnimationID":{"off":1696,"type":"int"},"k_ParseTextMarker":{"off":5512,"type":"ProfilerMarker"},"k_InsertNewLineMarker":{"off":5520,"type":"ProfilerMarker"},"m_ignoreActiveState":{"off":1700,"type":"bool"},"m_TextBackingArray":{"off":1704,"type":"TMP_Text.TextBackingContainer"},"k_Power":{"off":1720,"type":"Decimal[]"},"k_LargePositiveVector2":{"off":5528,"type":"Vector2"},"k_LargeNegativeVector2":{"off":5536,"type":"Vector2"},"k_LargePositiveFloat":{"off":5544,"type":"float"},"k_LargeNegativeFloat":{"off":5548,"type":"float"},"k_LargePositiveInt":{"off":5552,"type":"int"},"k_LargeNegativeInt":{"off":5556,"type":"int"}}},"TMPro.TextMeshProUGUI":{"idx":32002,"methods":{"get_materialForRendering":[{"rva":116901784,"argc":0,"ret":"Material","params":[]}],"get_autoSizeTextContainer":[{"rva":116901892,"argc":0,"ret":"bool","params":[]}],"set_autoSizeTextContainer":[{"rva":116901900,"argc":1,"ret":"void","params":["bool"]}],"get_mesh":[{"rva":116902060,"argc":0,"ret":"Mesh","params":[]}],"get_canvasRenderer":[{"rva":116902068,"argc":0,"ret":"CanvasRenderer","params":[]}],"CalculateLayoutInputHorizontal":[{"rva":116902240,"argc":0,"ret":"void","params":[]}],"CalculateLayoutInputVertical":[{"rva":116902244,"argc":0,"ret":"void","params":[]}],"SetVerticesDirty":[{"rva":116902248,"argc":0,"ret":"void","params":[]}],"SetLayoutDirty":[{"rva":116902492,"argc":0,"ret":"void","params":[]}],"SetMaterialDirty":[{"rva":116902744,"argc":0,"ret":"void","params":[]}],"SetAllDirty":[{"rva":116902996,"argc":0,"ret":"void","params":[]}],"DelayedGraphicRebuild":[{"rva":116903076,"argc":0,"ret":"IEnumerator","params":[]}],"DelayedMaterialRebuild":[{"rva":116903248,"argc":0,"ret":"IEnumerator","params":[]}],"Rebuild":[{"rva":116903420,"argc":1,"ret":"void","params":["CanvasUpdate"]}],"UpdateSubObjectPivot":[{"rva":116904328,"argc":0,"ret":"void","params":[]}],"GetModifiedMaterial":[{"rva":116904560,"argc":1,"ret":"Material","params":["Material"]}],"UpdateMaterial":[{"rva":116904844,"argc":0,"ret":"void","params":[]}],"get_maskOffset":[{"rva":116905092,"argc":0,"ret":"Vector4","params":[]}],"set_maskOffset":[{"rva":116905112,"argc":1,"ret":"void","params":["Vector4"]}],"RecalculateClipping":[{"rva":116906048,"argc":0,"ret":"void","params":[]}],"Cull":[{"rva":116906056,"argc":2,"ret":"void","params":["Rect","bool"]}],"UpdateCulling":[{"rva":116906608,"argc":0,"ret":"void","params":[]}],"UpdateMeshPadding":[{"rva":116907076,"argc":0,"ret":"void","params":[]}],"InternalCrossFadeColor":[{"rva":116907332,"argc":4,"ret":"void","params":["Color","float","bool","bool"]}],"InternalCrossFadeAlpha":[{"rva":116907556,"argc":3,"ret":"void","params":["float","float","bool"]}],"ForceMeshUpdate":[{"rva":116907724,"argc":2,"ret":"void","params":["bool ignoreActiveState =","bool forceTextReparsing ="]}],"GetTextInfo":[{"rva":116907908,"argc":1,"ret":"TMP_TextInfo","params":["string"]}],"ClearMesh":[{"rva":116908156,"argc":0,"ret":"void","params":[]}],"add_OnPreRenderText":[{"rva":116908416,"argc":1,"ret":"void","params":["Action<TMP_TextInfo>"]}],"remove_OnPreRenderText":[{"rva":116908596,"argc":1,"ret":"void","params":["Action<TMP_TextInfo>"]}],"UpdateGeometry":[{"rva":116908776,"argc":2,"ret":"void","params":["Mesh","int"]}],"UpdateVertexData":[{"rva":116908908,"argc":1,"ret":"void","params":["TMP_VertexDataUpdateFlags"]},{"rva":116909404,"argc":0,"ret":"void","params":[]}],"UpdateFontAsset":[{"rva":116909948,"argc":0,"ret":"void","params":[]}],"Awake":[{"rva":116909964,"argc":0,"ret":"void","params":[]}],"OnEnable":[{"rva":116911028,"argc":0,"ret":"void","params":[]}],"OnDisable":[{"rva":116911724,"argc":0,"ret":"void","params":[]}],"OnDestroy":[{"rva":116912152,"argc":0,"ret":"void","params":[]}],"LoadFontAsset":[{"rva":116912528,"argc":0,"ret":"void","params":[]}],"GetCanvas":[{"rva":116911364,"argc":0,"ret":"Canvas","params":[]}],"UpdateEnvMapMatrix":[{"rva":116914092,"argc":0,"ret":"void","params":[]}],"EnableMasking":[{"rva":116914704,"argc":0,"ret":"void","params":[]}],"DisableMasking":[{"rva":116915160,"argc":0,"ret":"void","params":[]}],"UpdateMask":[{"rva":116905168,"argc":0,"ret":"void","params":[]}],"GetMaterial":[{"rva":116915164,"argc":1,"ret":"Material","params":["Material"]}],"GetMaterials":[{"rva":116915508,"argc":1,"ret":"Material[]","params":["Material[]"]}],"SetSharedMaterial":[{"rva":116915984,"argc":1,"ret":"void","params":["Material"]}],"GetSharedMaterials":[{"rva":116916064,"argc":0,"ret":"Material[]","params":[]}],"SetSharedMaterials":[{"rva":116916496,"argc":1,"ret":"void","params":["Material[]"]}],"SetOutlineThickness":[{"rva":116917600,"argc":1,"ret":"void","params":["float"]}],"SetFaceColor":[{"rva":116918064,"argc":1,"ret":"void","params":["Color32"]}],"SetOutlineColor":[{"rva":116918388,"argc":1,"ret":"void","params":["Color32"]}],"SetShaderDepth":[{"rva":116918712,"argc":0,"ret":"void","params":[]}],"SetCulling":[{"rva":116919040,"argc":0,"ret":"void","params":[]}],"SetPerspectiveCorrection":[{"rva":116919796,"argc":0,"ret":"void","params":[]}],"SetMeshArrays":[{"rva":116919952,"argc":1,"ret":"void","params":["int"]}],"SetArraySizes":[{"rva":116920136,"argc":1,"ret":"int","params":["TMP_Text.UnicodeChar[]"]}],"ComputeMarginSize":[{"rva":116928144,"argc":0,"ret":"void","params":[]}],"OnDidApplyAnimationProperties":[{"rva":116928452,"argc":0,"ret":"void","params":[]}],"OnCanvasHierarchyChanged":[{"rva":116928520,"argc":0,"ret":"void","params":[]}],"OnTransformParentChanged":[{"rva":116928848,"argc":0,"ret":"void","params":[]}],"OnRectTransformDimensionsChange":[{"rva":116928940,"argc":0,"ret":"void","params":[]}],"InternalUpdate":[{"rva":116929456,"argc":0,"ret":"void","params":[]}],"OnPreRenderCanvas":[{"rva":116903664,"argc":0,"ret":"void","params":[]}],"GenerateTextMesh":[{"rva":116835052,"argc":0,"ret":"void","params":[]}],"GetTextContainerLocalCorners":[{"rva":116930136,"argc":0,"ret":"Vector3[]","params":[]}],"SetActiveSubMeshes":[{"rva":116930312,"argc":1,"ret":"void","params":["bool"]}],"DestroySubMeshObjects":[{"rva":116930592,"argc":0,"ret":"void","params":[]}],"GetCompoundBounds":[{"rva":116930824,"argc":0,"ret":"Bounds","params":[]}],"GetCanvasSpaceClippingRect":[{"rva":116931412,"argc":0,"ret":"Rect","params":[]}],"UpdateSDFScale":[{"rva":116929628,"argc":1,"ret":"void","params":["float"]}],".ctor":[{"rva":116931900,"argc":0,"ret":"void","params":[]}],".cctor":[{"rva":116932120,"argc":0,"ret":"void","params":[]}]},"fields":{"m_isRebuildingLayout":{"off":1728,"type":"bool"},"m_DelayedGraphicRebuild":{"off":1736,"type":"Coroutine"},"m_DelayedMaterialRebuild":{"off":1744,"type":"Coroutine"},"m_ClipRect":{"off":1752,"type":"Rect"},"m_ValidRect":{"off":1768,"type":"bool"},"OnPreRenderText":{"off":1776,"type":"Action<TMP_TextInfo>"},"m_hasFontAssetChanged":{"off":1784,"type":"bool"},"m_subTextObjects":{"off":1792,"type":"TMP_SubMeshUI[]"},"m_previousLossyScaleY":{"off":1800,"type":"float"},"m_RectTransformCorners":{"off":1808,"type":"Vector3[]"},"m_canvasRenderer":{"off":1816,"type":"CanvasRenderer"},"m_canvas":{"off":1824,"type":"Canvas"},"m_CanvasScaleFactor":{"off":1832,"type":"float"},"m_isFirstAllocation":{"off":1836,"type":"bool"},"m_max_characters":{"off":1840,"type":"int"},"m_baseMaterial":{"off":1848,"type":"Material"},"m_isScrollRegionSet":{"off":1856,"type":"bool"},"m_maskOffset":{"off":1860,"type":"Vector4"},"m_EnvMapMatrix":{"off":1876,"type":"Matrix4x4"},"m_isRegisteredForEvents":{"off":1940,"type":"bool"},"k_GenerateTextMarker":{"off":0,"type":"ProfilerMarker"},"k_SetArraySizesMarker":{"off":8,"type":"ProfilerMarker"},"k_GenerateTextPhaseIMarker":{"off":16,"type":"ProfilerMarker"},"k_ParseMarkupTextMarker":{"off":24,"type":"ProfilerMarker"},"k_CharacterLookupMarker":{"off":32,"type":"ProfilerMarker"},"k_HandleGPOSFeaturesMarker":{"off":40,"type":"ProfilerMarker"},"k_CalculateVerticesPositionMarker":{"off":48,"type":"ProfilerMarker"},"k_ComputeTextMetricsMarker":{"off":56,"type":"ProfilerMarker"},"k_HandleVisibleCharacterMarker":{"off":64,"type":"ProfilerMarker"},"k_HandleWhiteSpacesMarker":{"off":72,"type":"ProfilerMarker"},"k_HandleHorizontalLineBreakingMarker":{"off":80,"type":"ProfilerMarker"},"k_HandleVerticalLineBreakingMarker":{"off":88,"type":"ProfilerMarker"},"k_SaveGlyphVertexDataMarker":{"off":96,"type":"ProfilerMarker"},"k_ComputeCharacterAdvanceMarker":{"off":104,"type":"ProfilerMarker"},"k_HandleCarriageReturnMarker":{"off":112,"type":"ProfilerMarker"},"k_HandleLineTerminationMarker":{"off":120,"type":"ProfilerMarker"},"k_SavePageInfoMarker":{"off":128,"type":"ProfilerMarker"},"k_SaveProcessingStatesMarker":{"off":136,"type":"ProfilerMarker"},"k_GenerateTextPhaseIIMarker":{"off":144,"type":"ProfilerMarker"},"k_GenerateTextPhaseIIIMarker":{"off":152,"type":"ProfilerMarker"}}},"UnityEngine.Behaviour":{"idx":30012,"methods":{"get_enabled":[{"rva":117836176,"argc":0,"ret":"bool","params":[]}],"set_enabled":[{"rva":117836240,"argc":1,"ret":"void","params":["bool"]}],"get_isActiveAndEnabled":[{"rva":117836320,"argc":0,"ret":"bool","params":[]}],".ctor":[{"rva":117836384,"argc":0,"ret":"void","params":[]}]},"fields":{}},"UnityEngine.Component":{"idx":30015,"methods":{"get_transform":[{"rva":117836496,"argc":0,"ret":"Transform","params":[]}],"get_gameObject":[{"rva":117836560,"argc":0,"ret":"GameObject","params":[]}],"GetComponent":[{"rva":117836624,"argc":1,"ret":"Component","params":["Type"]},{"rva":117837204,"argc":1,"ret":"Component","params":["string"]}],"GetComponentFastPath":[{"rva":117836836,"argc":2,"ret":"void","params":["Type","IntPtr"]}],"TryGetComponent":[{"rva":117836924,"argc":2,"ret":"bool","params":["Type","Component"]}],"GetComponentInChildren":[{"rva":117837284,"argc":2,"ret":"Component","params":["Type","bool"]},{"rva":117837512,"argc":1,"ret":"Component","params":["Type"]}],"GetComponentsInChildren":[{"rva":117837520,"argc":2,"ret":"Component[]","params":["Type","bool"]},{"rva":117837804,"argc":1,"ret":"Component[]","params":["Type"]}],"GetComponentInParent":[{"rva":117837900,"argc":2,"ret":"Component","params":["Type","bool"]},{"rva":117838128,"argc":1,"ret":"Component","params":["Type"]}],"GetComponentsInParent":[{"rva":117838264,"argc":2,"ret":"Component[]","params":["Type","bool"]},{"rva":117838548,"argc":1,"ret":"Component[]","params":["Type"]}],"GetComponents":[{"rva":117838556,"argc":1,"ret":"Component[]","params":["Type"]},{"rva":117838916,"argc":2,"ret":"void","params":["Type","List<Component>"]}],"GetComponentsForListInternal":[{"rva":117838828,"argc":2,"ret":"void","params":["Type","object"]}],"get_tag":[{"rva":117839004,"argc":0,"ret":"string","params":[]}],"set_tag":[{"rva":117839184,"argc":1,"ret":"void","params":["string"]}],"CompareTag":[{"rva":117839396,"argc":1,"ret":"bool","params":["string"]}],"SendMessageUpwards":[{"rva":117839608,"argc":3,"ret":"void","params":["string","object","SendMessageOptions"]},{"rva":117839712,"argc":2,"ret":"void","params":["string","object"]},{"rva":117839804,"argc":1,"ret":"void","params":["string"]},{"rva":117839892,"argc":2,"ret":"void","params":["string","SendMessageOptions"]}],"SendMessage":[{"rva":117839984,"argc":2,"ret":"void","params":["string","object"]},{"rva":117840180,"argc":1,"ret":"void","params":["string"]},{"rva":117840076,"argc":3,"ret":"void","params":["string","object","SendMessageOptions"]},{"rva":117840268,"argc":2,"ret":"void","params":["string","SendMessageOptions"]}],"BroadcastMessage":[{"rva":117840360,"argc":3,"ret":"void","params":["string","object","SendMessageOptions"]},{"rva":117840464,"argc":2,"ret":"void","params":["string","object"]},{"rva":117840556,"argc":1,"ret":"void","params":["string"]},{"rva":117840644,"argc":2,"ret":"void","params":["string","SendMessageOptions"]}],".ctor":[{"rva":117836388,"argc":0,"ret":"void","params":[]}]},"fields":{}},"UnityEngine.GUIUtility":{"idx":35509,"methods":{"get_pixelsPerPoint":[{"rva":118162804,"argc":0,"ret":"float","params":[]}],"get_guiDepth":[{"rva":118183468,"argc":0,"ret":"int","params":[]}],"set_mouseUsed":[{"rva":118139588,"argc":1,"ret":"void","params":["bool"]}],"get_textFieldInput":[{"rva":118123464,"argc":0,"ret":"bool","params":[]}],"get_systemCopyBuffer":[{"rva":118183520,"argc":0,"ret":"string","params":[]}],"set_systemCopyBuffer":[{"rva":118183572,"argc":1,"ret":"void","params":["string"]}],"Internal_GetControlID":[{"rva":118183636,"argc":3,"ret":"int","params":["int","FocusType","Rect"]}],"GetControlID":[{"rva":118130708,"argc":3,"ret":"int","params":["int","FocusType","Rect"]},{"rva":118130064,"argc":2,"ret":"int","params":["int","FocusType"]}],"BeginContainerFromOwner":[{"rva":118183828,"argc":1,"ret":"void","params":["ScriptableObject"]}],"BeginContainer":[{"rva":118183892,"argc":1,"ret":"void","params":["ObjectGUIState"]}],"Internal_EndContainer":[{"rva":118183956,"argc":0,"ret":"void","params":[]}],"CheckForTabEvent":[{"rva":118184008,"argc":1,"ret":"int","params":["Event"]}],"SetKeyboardControlToFirstControlId":[{"rva":118184072,"argc":0,"ret":"void","params":[]}],"SetKeyboardControlToLastControlId":[{"rva":118184124,"argc":0,"ret":"void","params":[]}],"HasFocusableControls":[{"rva":118184176,"argc":0,"ret":"bool","params":[]}],"OwnsId":[{"rva":118184228,"argc":1,"ret":"bool","params":["int"]}],"get_compositionString":[{"rva":118184292,"argc":0,"ret":"string","params":[]}],"set_imeCompositionMode":[{"rva":118184344,"argc":1,"ret":"void","params":["IMECompositionMode"]}],"set_compositionCursorPos":[{"rva":118184408,"argc":1,"ret":"void","params":["Vector2"]}],"Internal_GetHotControl":[{"rva":118184548,"argc":0,"ret":"int","params":[]}],"Internal_GetKeyboardControl":[{"rva":118184600,"argc":0,"ret":"int","params":[]}],"Internal_SetHotControl":[{"rva":118184652,"argc":1,"ret":"void","params":["int"]}],"Internal_SetKeyboardControl":[{"rva":118184716,"argc":1,"ret":"void","params":["int"]}],"Internal_GetDefaultSkin":[{"rva":118184780,"argc":1,"ret":"object","params":["int"]}],"Internal_ExitGUI":[{"rva":118184844,"argc":0,"ret":"void","params":[]}],"MarkGUIChanged":[{"rva":118184896,"argc":0,"ret":"void","params":[]}],"GetStateObject":[{"rva":118143252,"argc":2,"ret":"object","params":["Type","int"]}],"get_guiIsExiting":[{"rva":118185000,"argc":0,"ret":"bool","params":[]}],"set_guiIsExiting":[{"rva":118185076,"argc":1,"ret":"void","params":["bool"]}],"get_hotControl":[{"rva":118132208,"argc":0,"ret":"int","params":[]}],"set_hotControl":[{"rva":118132144,"argc":1,"ret":"void","params":["int"]}],"TakeCapture":[{"rva":118185164,"argc":0,"ret":"void","params":[]}],"RemoveCapture":[{"rva":118185268,"argc":0,"ret":"void","params":[]}],"get_keyboardControl":[{"rva":118133492,"argc":0,"ret":"int","params":[]}],"set_keyboardControl":[{"rva":118185372,"argc":1,"ret":"void","params":["int"]}],"HasKeyFocus":[{"rva":118182248,"argc":1,"ret":"bool","params":["int"]}],"ExitGUI":[{"rva":118185436,"argc":0,"ret":"void","params":[]}],"GetDefaultSkin":[{"rva":118127248,"argc":0,"ret":"GUISkin","params":[]}],"ProcessEvent":[{"rva":118185664,"argc":3,"ret":"void","params":["int","IntPtr","bool"]}],"EndContainer":[{"rva":118185804,"argc":0,"ret":"void","params":[]}],"BeginGUI":[{"rva":118185888,"argc":3,"ret":"void","params":["int","int","int"]}],"DestroyGUI":[{"rva":118186328,"argc":1,"ret":"void","params":["int"]}],"EndGUI":[{"rva":118186428,"argc":1,"ret":"void","params":["int"]}],"EndGUIFromException":[{"rva":118187048,"argc":1,"ret":"bool","params":["Exception"]}],"EndContainerGUIFromException":[{"rva":118187116,"argc":1,"ret":"bool","params":["Exception"]}],"ResetGlobalState":[{"rva":118186060,"argc":0,"ret":"void","params":[]}],"IsExitGUIException":[{"rva":118187244,"argc":1,"ret":"bool","params":["Exception"]}],"ShouldRethrowException":[{"rva":118187112,"argc":1,"ret":"bool","params":["Exception"]}],"CheckOnGUI":[{"rva":118126828,"argc":0,"ret":"void","params":[]}],"RoundToPixelGrid":[{"rva":118187388,"argc":1,"ret":"float","params":["float"]}],"HitTest":[{"rva":118187512,"argc":3,"ret":"bool","params":["Rect","Vector2","int"]},{"rva":118187688,"argc":3,"ret":"bool","params":["Rect","Vector2","bool"]},{"rva":118133368,"argc":2,"ret":"bool","params":["Rect","Event"]}],"Internal_GetControlID_Injected":[{"rva":118183740,"argc":3,"ret":"int","params":["int","FocusType","Rect"]}],"set_compositionCursorPos_Injected":[{"rva":118184484,"argc":1,"ret":"void","params":["Vector2"]}]},"fields":{"s_ControlCount":{"off":0,"type":"int"},"s_SkinMode":{"off":4,"type":"int"},"s_OriginalID":{"off":8,"type":"int"},"takeCapture":{"off":16,"type":"Action"},"releaseCapture":{"off":24,"type":"Action"},"processEvent":{"off":32,"type":"Func<int, IntPtr, bool>"},"cleanupRoots":{"off":40,"type":"Action"},"endContainerGUIFromException":{"off":48,"type":"Func<Exception, bool>"},"guiChanged":{"off":56,"type":"Action"},"s_HasCurrentWindowKeyFocusFunc":{"off":72,"type":"Func<bool>"}}},"UnityEngine.GameObject":{"idx":30021,"methods":{"CreatePrimitive":[{"rva":117841696,"argc":1,"ret":"GameObject","params":["PrimitiveType"]}],"GetComponent":[{"rva":117836756,"argc":1,"ret":"Component","params":["Type"]},{"rva":117841928,"argc":1,"ret":"Component","params":["string"]}],"GetComponentFastPath":[{"rva":117841760,"argc":2,"ret":"void","params":["Type","IntPtr"]}],"GetComponentByName":[{"rva":117841848,"argc":1,"ret":"Component","params":["string"]}],"GetComponentInChildren":[{"rva":117837424,"argc":2,"ret":"Component","params":["Type","bool"]},{"rva":117842008,"argc":1,"ret":"Component","params":["Type"]}],"GetComponentInParent":[{"rva":117838040,"argc":2,"ret":"Component","params":["Type","bool"]},{"rva":117842092,"argc":1,"ret":"Component","params":["Type"]}],"GetComponentsInternal":[{"rva":117842176,"argc":6,"ret":"Array","params":["Type","bool","bool","bool","bool","object"]}],"GetComponents":[{"rva":117838648,"argc":1,"ret":"Component[]","params":["Type"]},{"rva":117842312,"argc":2,"ret":"void","params":["Type","List<Component>"]}],"GetComponentsInChildren":[{"rva":117842416,"argc":1,"ret":"Component[]","params":["Type"]},{"rva":117837620,"argc":2,"ret":"Component[]","params":["Type","bool"]}],"GetComponentsInParent":[{"rva":117842424,"argc":1,"ret":"Component[]","params":["Type"]},{"rva":117838364,"argc":2,"ret":"Component[]","params":["Type","bool"]}],"TryGetComponent":[{"rva":117837024,"argc":2,"ret":"bool","params":["Type","Component"]}],"TryGetComponentInternal":[{"rva":117842432,"argc":1,"ret":"Component","params":["Type"]}],"TryGetComponentFastPath":[{"rva":117842624,"argc":2,"ret":"void","params":["Type","IntPtr"]}],"FindWithTag":[{"rva":117842712,"argc":1,"ret":"GameObject","params":["string"]}],"SendMessageUpwards":[{"rva":117842840,"argc":2,"ret":"void","params":["string","SendMessageOptions"]},{"rva":117842932,"argc":3,"ret":"void","params":["string","object","SendMessageOptions"]},{"rva":117844580,"argc":2,"ret":"void","params":["string","object"]},{"rva":117844672,"argc":1,"ret":"void","params":["string"]}],"SendMessage":[{"rva":117843036,"argc":2,"ret":"void","params":["string","SendMessageOptions"]},{"rva":117843128,"argc":3,"ret":"void","params":["string","object","SendMessageOptions"]},{"rva":117844760,"argc":2,"ret":"void","params":["string","object"]},{"rva":117844852,"argc":1,"ret":"void","params":["string"]}],"BroadcastMessage":[{"rva":117843232,"argc":2,"ret":"void","params":["string","SendMessageOptions"]},{"rva":117843324,"argc":3,"ret":"void","params":["string","object","SendMessageOptions"]},{"rva":117844940,"argc":2,"ret":"void","params":["string","object"]},{"rva":117845032,"argc":1,"ret":"void","params":["string"]}],"AddComponentInternal":[{"rva":117843428,"argc":1,"ret":"Component","params":["string"]}],"Internal_AddComponentWithType":[{"rva":117843508,"argc":1,"ret":"Component","params":["Type"]}],"AddComponent":[{"rva":117843588,"argc":1,"ret":"Component","params":["Type"]}],"get_transform":[{"rva":117843668,"argc":0,"ret":"Transform","params":[]}],"get_layer":[{"rva":117843732,"argc":0,"ret":"int","params":[]}],"set_layer":[{"rva":117843796,"argc":1,"ret":"void","params":["int"]}],"get_active":[{"rva":117843876,"argc":0,"ret":"bool","params":[]}],"set_active":[{"rva":117843940,"argc":1,"ret":"void","params":["bool"]}],"SetActive":[{"rva":117844020,"argc":1,"ret":"void","params":["bool"]}],"get_activeSelf":[{"rva":117844100,"argc":0,"ret":"bool","params":[]}],"get_activeInHierarchy":[{"rva":117844164,"argc":0,"ret":"bool","params":[]}],"SetActiveRecursively":[{"rva":117844228,"argc":1,"ret":"void","params":["bool"]}],"get_isStatic":[{"rva":117844308,"argc":0,"ret":"bool","params":[]}],"set_isStatic":[{"rva":117844372,"argc":1,"ret":"void","params":["bool"]}],"get_isStaticBatchable":[{"rva":117844452,"argc":0,"ret":"bool","params":[]}],"get_tag":[{"rva":117839120,"argc":0,"ret":"string","params":[]}],"set_tag":[{"rva":117839316,"argc":1,"ret":"void","params":["string"]}],"CompareTag":[{"rva":117839528,"argc":1,"ret":"bool","params":["string"]}],"FindGameObjectWithTag":[{"rva":117842776,"argc":1,"ret":"GameObject","params":["string"]}],"FindGameObjectsWithTag":[{"rva":117844516,"argc":1,"ret":"GameObject[]","params":["string"]}],".ctor":[{"rva":117845120,"argc":1,"ret":"void","params":["string"]},{"rva":117845348,"argc":0,"ret":"void","params":[]},{"rva":117845492,"argc":2,"ret":"void","params":["string","Type[]"]}],"Internal_CreateGameObject":[{"rva":117845268,"argc":2,"ret":"void","params":["GameObject","string"]}],"Find":[{"rva":117845760,"argc":1,"ret":"GameObject","params":["string"]}],"get_scene":[{"rva":117845824,"argc":0,"ret":"Scene","params":[]}],"get_sceneCullingMask":[{"rva":117845992,"argc":0,"ret":"ulong","params":[]}],"get_gameObject":[{"rva":117846056,"argc":0,"ret":"GameObject","params":[]}],"get_scene_Injected":[{"rva":117845912,"argc":1,"ret":"void","params":["Scene"]}]},"fields":{}},"UnityEngine.Object":{"idx":30043,"methods":{"GetInstanceID":[{"rva":117858656,"argc":0,"ret":"int","params":[]}],"GetHashCode":[{"rva":117859020,"argc":0,"ret":"int","params":[]}],"Equals":[{"rva":117859028,"argc":1,"ret":"bool","params":["object"]}],"op_Implicit":[{"rva":117859564,"argc":1,"ret":"bool","params":["Object"]}],"CompareBaseObjects":[{"rva":117859388,"argc":2,"ret":"bool","params":["Object","Object"]}],"EnsureRunningOnMainThread":[{"rva":117859768,"argc":0,"ret":"void","params":[]}],"IsNativeObjectAlive":[{"rva":117859672,"argc":1,"ret":"bool","params":["Object"]}],"GetCachedPtr":[{"rva":117860012,"argc":0,"ret":"IntPtr","params":[]}],"get_name":[{"rva":117860020,"argc":0,"ret":"string","params":[]}],"set_name":[{"rva":117860212,"argc":1,"ret":"void","params":["string"]}],"Instantiate":[{"rva":117860428,"argc":3,"ret":"Object","params":["Object","Vector3","Quaternion"]},{"rva":117861132,"argc":4,"ret":"Object","params":["Object","Vector3","Quaternion","Transform"]},{"rva":117861732,"argc":1,"ret":"Object","params":["Object"]},{"rva":117862052,"argc":2,"ret":"Object","params":["Object","Transform"]},{"rva":117862160,"argc":3,"ret":"Object","params":["Object","Transform","bool"]}],"Destroy":[{"rva":117862596,"argc":2,"ret":"void","params":["Object","float"]},{"rva":117862676,"argc":1,"ret":"void","params":["Object"]}],"DestroyImmediate":[{"rva":117862808,"argc":2,"ret":"void","params":["Object","bool"]},{"rva":117862888,"argc":1,"ret":"void","params":["Object"]}],"FindObjectsOfType":[{"rva":117863020,"argc":1,"ret":"Object[]","params":["Type"]},{"rva":117863152,"argc":2,"ret":"Object[]","params":["Type","bool"]}],"FindObjectsByType":[{"rva":117863232,"argc":2,"ret":"Object[]","params":["Type","FindObjectsSortMode"]},{"rva":117863372,"argc":3,"ret":"Object[]","params":["Type","FindObjectsInactive","FindObjectsSortMode"]}],"DontDestroyOnLoad":[{"rva":117863460,"argc":1,"ret":"void","params":["Object"]}],"get_hideFlags":[{"rva":117863524,"argc":0,"ret":"HideFlags","params":[]}],"set_hideFlags":[{"rva":117863588,"argc":1,"ret":"void","params":["HideFlags"]}],"DestroyObject":[{"rva":117863668,"argc":2,"ret":"void","params":["Object","float"]},{"rva":117863812,"argc":1,"ret":"void","params":["Object"]}],"FindSceneObjectsOfType":[{"rva":117863944,"argc":1,"ret":"Object[]","params":["Type"]}],"FindObjectsOfTypeIncludingAssets":[{"rva":117864040,"argc":1,"ret":"Object[]","params":["Type"]}],"FindObjectsOfTypeAll":[{"rva":117864104,"argc":1,"ret":"Object[]","params":["Type"]}],"CheckNullArgument":[{"rva":117860880,"argc":2,"ret":"void","params":["object","string"]}],"FindObjectOfType":[{"rva":117864108,"argc":1,"ret":"Object","params":["Type"]},{"rva":117864624,"argc":2,"ret":"Object","params":["Type","bool"]}],"FindFirstObjectByType":[{"rva":117864272,"argc":1,"ret":"Object","params":["Type"]},{"rva":117864792,"argc":2,"ret":"Object","params":["Type","FindObjectsInactive"]}],"FindAnyObjectByType":[{"rva":117864448,"argc":1,"ret":"Object","params":["Type"]},{"rva":117864972,"argc":2,"ret":"Object","params":["Type","FindObjectsInactive"]}],"ToString":[{"rva":117865152,"argc":0,"ret":"string","params":[]},{"rva":117865280,"argc":1,"ret":"string","params":["Object"]}],"op_Equality":[{"rva":117859284,"argc":2,"ret":"bool","params":["Object","Object"]}],"op_Inequality":[{"rva":117842512,"argc":2,"ret":"bool","params":["Object","Object"]}],"GetOffsetOfInstanceIDInCPlusPlusObject":[{"rva":117858968,"argc":0,"ret":"int","params":[]}],"CurrentThreadIsMainThread":[{"rva":117859960,"argc":0,"ret":"bool","params":[]}],"Internal_CloneSingle":[{"rva":117861988,"argc":1,"ret":"Object","params":["Object"]}],"Internal_CloneSingleWithParent":[{"rva":117862508,"argc":3,"ret":"Object","params":["Object","Transform","bool"]}],"Internal_InstantiateSingle":[{"rva":117860968,"argc":3,"ret":"Object","params":["Object","Vector3","Quaternion"]}],"Internal_InstantiateSingleWithParent":[{"rva":117861560,"argc":4,"ret":"Object","params":["Object","Transform","Vector3","Quaternion"]}],"GetName":[{"rva":117860148,"argc":1,"ret":"string","params":["Object"]}],"IsPersistent":[{"rva":117865536,"argc":1,"ret":"bool","params":["Object"]}],"SetName":[{"rva":117860348,"argc":2,"ret":"void","params":["Object","string"]}],"DoesObjectWithInstanceIDExist":[{"rva":117865600,"argc":1,"ret":"bool","params":["int"]}],"FindObjectFromInstanceID":[{"rva":117865664,"argc":1,"ret":"Object","params":["int"]}],"ForceLoadFromInstanceID":[{"rva":117865728,"argc":1,"ret":"Object","params":["int"]}],".ctor":[{"rva":117840736,"argc":0,"ret":"void","params":[]}],".cctor":[{"rva":117865792,"argc":0,"ret":"void","params":[]}],"Internal_InstantiateSingle_Injected":[{"rva":117865344,"argc":3,"ret":"Object","params":["Object","Vector3","Quaternion"]}],"Internal_InstantiateSingleWithParent_Injected":[{"rva":117865432,"argc":4,"ret":"Object","params":["Object","Transform","Vector3","Quaternion"]}]},"fields":{"m_CachedPtr":{"off":16,"type":"IntPtr"},"OffsetOfInstanceIDInCPlusPlusObject":{"off":0,"type":"int"}}},"UnityEngine.RectTransform":{"idx":30078,"methods":{"add_reapplyDrivenProperties":[{"rva":117889668,"argc":1,"ret":"void","params":["RectTransform.ReapplyDrivenProperties"]}],"remove_reapplyDrivenProperties":[{"rva":117889856,"argc":1,"ret":"void","params":["RectTransform.ReapplyDrivenProperties"]}],"get_rect":[{"rva":117890044,"argc":0,"ret":"Rect","params":[]}],"get_anchorMin":[{"rva":117890216,"argc":0,"ret":"Vector2","params":[]}],"set_anchorMin":[{"rva":117890384,"argc":1,"ret":"void","params":["Vector2"]}],"get_anchorMax":[{"rva":117890548,"argc":0,"ret":"Vector2","params":[]}],"set_anchorMax":[{"rva":117890716,"argc":1,"ret":"void","params":["Vector2"]}],"get_anchoredPosition":[{"rva":117890880,"argc":0,"ret":"Vector2","params":[]}],"set_anchoredPosition":[{"rva":117891048,"argc":1,"ret":"void","params":["Vector2"]}],"get_sizeDelta":[{"rva":117891212,"argc":0,"ret":"Vector2","params":[]}],"set_sizeDelta":[{"rva":117891380,"argc":1,"ret":"void","params":["Vector2"]}],"get_pivot":[{"rva":117891544,"argc":0,"ret":"Vector2","params":[]}],"set_pivot":[{"rva":117891712,"argc":1,"ret":"void","params":["Vector2"]}],"get_anchoredPosition3D":[{"rva":117891876,"argc":0,"ret":"Vector3","params":[]}],"set_anchoredPosition3D":[{"rva":117892036,"argc":1,"ret":"void","params":["Vector3"]}],"get_offsetMin":[{"rva":117892280,"argc":0,"ret":"Vector2","params":[]}],"set_offsetMin":[{"rva":117892376,"argc":1,"ret":"void","params":["Vector2"]}],"get_offsetMax":[{"rva":117892724,"argc":0,"ret":"Vector2","params":[]}],"set_offsetMax":[{"rva":117892896,"argc":1,"ret":"void","params":["Vector2"]}],"get_drivenByObject":[{"rva":117893252,"argc":0,"ret":"Object","params":[]}],"set_drivenByObject":[{"rva":117893316,"argc":1,"ret":"void","params":["Object"]}],"get_drivenProperties":[{"rva":117893396,"argc":0,"ret":"DrivenTransformProperties","params":[]}],"set_drivenProperties":[{"rva":117893460,"argc":1,"ret":"void","params":["DrivenTransformProperties"]}],"ForceUpdateRectTransforms":[{"rva":117893540,"argc":0,"ret":"void","params":[]}],"GetLocalCorners":[{"rva":117893604,"argc":1,"ret":"void","params":["Vector3[]"]}],"GetWorldCorners":[{"rva":117893940,"argc":1,"ret":"void","params":["Vector3[]"]}],"SetInsetAndSizeFromParentEdge":[{"rva":117894440,"argc":3,"ret":"void","params":["RectTransform.Edge","float","float"]}],"SetSizeWithCurrentAnchors":[{"rva":117894880,"argc":2,"ret":"void","params":["RectTransform.Axis","float"]}],"SendReapplyDrivenProperties":[{"rva":117895464,"argc":1,"ret":"void","params":["RectTransform"]}],"GetRectInParentSpace":[{"rva":117895588,"argc":0,"ret":"Rect","params":[]}],"GetParentSize":[{"rva":117895180,"argc":0,"ret":"Vector2","params":[]}],".ctor":[{"rva":117896252,"argc":0,"ret":"void","params":[]}],"get_rect_Injected":[{"rva":117890136,"argc":1,"ret":"void","params":["Rect"]}],"get_anchorMin_Injected":[{"rva":117890304,"argc":1,"ret":"void","params":["Vector2"]}],"set_anchorMin_Injected":[{"rva":117890468,"argc":1,"ret":"void","params":["Vector2"]}],"get_anchorMax_Injected":[{"rva":117890636,"argc":1,"ret":"void","params":["Vector2"]}],"set_anchorMax_Injected":[{"rva":117890800,"argc":1,"ret":"void","params":["Vector2"]}],"get_anchoredPosition_Injected":[{"rva":117890968,"argc":1,"ret":"void","params":["Vector2"]}],"set_anchoredPosition_Injected":[{"rva":117891132,"argc":1,"ret":"void","params":["Vector2"]}],"get_sizeDelta_Injected":[{"rva":117891300,"argc":1,"ret":"void","params":["Vector2"]}],"set_sizeDelta_Injected":[{"rva":117891464,"argc":1,"ret":"void","params":["Vector2"]}],"get_pivot_Injected":[{"rva":117891632,"argc":1,"ret":"void","params":["Vector2"]}],"set_pivot_Injected":[{"rva":117891796,"argc":1,"ret":"void","params":["Vector2"]}]},"fields":{"reapplyDrivenProperties":{"off":0,"type":"RectTransform.ReapplyDrivenProperties"}}},"UnityEngine.Transform":{"idx":30081,"methods":{".ctor":[{"rva":117896256,"argc":0,"ret":"void","params":[]}],"get_position":[{"rva":117896852,"argc":0,"ret":"Vector3","params":[]}],"set_position":[{"rva":117897028,"argc":1,"ret":"void","params":["Vector3"]}],"get_localPosition":[{"rva":117891940,"argc":0,"ret":"Vector3","params":[]}],"set_localPosition":[{"rva":117892192,"argc":1,"ret":"void","params":["Vector3"]}],"GetLocalEulerAngles":[{"rva":117897356,"argc":1,"ret":"Vector3","params":["RotationOrder"]}],"SetLocalEulerAngles":[{"rva":117897556,"argc":2,"ret":"void","params":["Vector3","RotationOrder"]}],"SetLocalEulerHint":[{"rva":117897748,"argc":1,"ret":"void","params":["Vector3"]}],"get_eulerAngles":[{"rva":117897916,"argc":0,"ret":"Vector3","params":[]}],"set_eulerAngles":[{"rva":117898060,"argc":1,"ret":"void","params":["Vector3"]}],"get_localEulerAngles":[{"rva":117898208,"argc":0,"ret":"Vector3","params":[]}],"set_localEulerAngles":[{"rva":117898352,"argc":1,"ret":"void","params":["Vector3"]}],"get_right":[{"rva":117898500,"argc":0,"ret":"Vector3","params":[]}],"set_right":[{"rva":117898636,"argc":1,"ret":"void","params":["Vector3"]}],"get_up":[{"rva":117898780,"argc":0,"ret":"Vector3","params":[]}],"set_up":[{"rva":117898916,"argc":1,"ret":"void","params":["Vector3"]}],"get_forward":[{"rva":117899060,"argc":0,"ret":"Vector3","params":[]}],"set_forward":[{"rva":117899196,"argc":1,"ret":"void","params":["Vector3"]}],"get_rotation":[{"rva":117897968,"argc":0,"ret":"Quaternion","params":[]}],"set_rotation":[{"rva":117898120,"argc":1,"ret":"void","params":["Quaternion"]}],"get_localRotation":[{"rva":117898260,"argc":0,"ret":"Quaternion","params":[]}],"set_localRotation":[{"rva":117898412,"argc":1,"ret":"void","params":["Quaternion"]}],"get_rotationOrder":[{"rva":117899556,"argc":0,"ret":"RotationOrder","params":[]}],"set_rotationOrder":[{"rva":117899684,"argc":1,"ret":"void","params":["RotationOrder"]}],"GetRotationOrderInternal":[{"rva":117899620,"argc":0,"ret":"int","params":[]}],"SetRotationOrderInternal":[{"rva":117899764,"argc":1,"ret":"void","params":["RotationOrder"]}],"get_localScale":[{"rva":117899844,"argc":0,"ret":"Vector3","params":[]}],"set_localScale":[{"rva":117900020,"argc":1,"ret":"void","params":["Vector3"]}],"get_parent":[{"rva":117896188,"argc":0,"ret":"Transform","params":[]}],"set_parent":[{"rva":117900252,"argc":1,"ret":"void","params":["Transform"]}],"get_parentInternal":[{"rva":117900188,"argc":0,"ret":"Transform","params":[]}],"set_parentInternal":[{"rva":117900468,"argc":1,"ret":"void","params":["Transform"]}],"GetParent":[{"rva":117900552,"argc":0,"ret":"Transform","params":[]}],"SetParent":[{"rva":117900616,"argc":1,"ret":"void","params":["Transform"]},{"rva":117900700,"argc":2,"ret":"void","params":["Transform","bool"]}],"get_worldToLocalMatrix":[{"rva":117900788,"argc":0,"ret":"Matrix4x4","params":[]}],"get_localToWorldMatrix":[{"rva":117894320,"argc":0,"ret":"Matrix4x4","params":[]}],"SetPositionAndRotation":[{"rva":117901068,"argc":2,"ret":"void","params":["Vector3","Quaternion"]}],"SetLocalPositionAndRotation":[{"rva":117901256,"argc":2,"ret":"void","params":["Vector3","Quaternion"]}],"GetPositionAndRotation":[{"rva":117901444,"argc":2,"ret":"void","params":["Vector3","Quaternion"]}],"GetLocalPositionAndRotation":[{"rva":117901532,"argc":2,"ret":"void","params":["Vector3","Quaternion"]}],"Translate":[{"rva":117901620,"argc":2,"ret":"void","params":["Vector3","Space"]},{"rva":117901924,"argc":1,"ret":"void","params":["Vector3"]},{"rva":117901932,"argc":4,"ret":"void","params":["float","float","float","Space"]},{"rva":117901936,"argc":3,"ret":"void","params":["float","float","float"]},{"rva":117901944,"argc":2,"ret":"void","params":["Vector3","Transform"]},{"rva":117902228,"argc":4,"ret":"void","params":["float","float","float","Transform"]}],"Rotate":[{"rva":117902232,"argc":2,"ret":"void","params":["Vector3","Space"]},{"rva":117902916,"argc":1,"ret":"void","params":["Vector3"]},{"rva":117902924,"argc":4,"ret":"void","params":["float","float","float","Space"]},{"rva":117902928,"argc":3,"ret":"void","params":["float","float","float"]},{"rva":117903136,"argc":3,"ret":"void","params":["Vector3","float","Space"]},{"rva":117903368,"argc":2,"ret":"void","params":["Vector3","float"]}],"RotateAroundInternal":[{"rva":117902936,"argc":2,"ret":"void","params":["Vector3","float"]}],"RotateAround":[{"rva":117903376,"argc":3,"ret":"void","params":["Vector3","Vector3","float"]},{"rva":117907064,"argc":2,"ret":"void","params":["Vector3","float"]}],"LookAt":[{"rva":117903676,"argc":2,"ret":"void","params":["Transform","Vector3"]},{"rva":117903872,"argc":1,"ret":"void","params":["Transform"]},{"rva":117903868,"argc":2,"ret":"void","params":["Vector3","Vector3"]},{"rva":117904220,"argc":1,"ret":"void","params":["Vector3"]}],"Internal_LookAt":[{"rva":117904120,"argc":2,"ret":"void","params":["Vector3","Vector3"]}],"TransformDirection":[{"rva":117901816,"argc":1,"ret":"Vector3","params":["Vector3"]},{"rva":117904532,"argc":3,"ret":"Vector3","params":["float","float","float"]}],"InverseTransformDirection":[{"rva":117904536,"argc":1,"ret":"Vector3","params":["Vector3"]},{"rva":117904732,"argc":3,"ret":"Vector3","params":["float","float","float"]}],"TransformVector":[{"rva":117904736,"argc":1,"ret":"Vector3","params":["Vector3"]},{"rva":117904932,"argc":3,"ret":"Vector3","params":["float","float","float"]}],"InverseTransformVector":[{"rva":117904936,"argc":1,"ret":"Vector3","params":["Vector3"]},{"rva":117905132,"argc":3,"ret":"Vector3","params":["float","float","float"]}],"TransformPoint":[{"rva":117905136,"argc":1,"ret":"Vector3","params":["Vector3"]},{"rva":117905332,"argc":3,"ret":"Vector3","params":["float","float","float"]}],"InverseTransformPoint":[{"rva":117905336,"argc":1,"ret":"Vector3","params":["Vector3"]},{"rva":117905532,"argc":3,"ret":"Vector3","params":["float","float","float"]}],"get_root":[{"rva":117905536,"argc":0,"ret":"Transform","params":[]}],"GetRoot":[{"rva":117905600,"argc":0,"ret":"Transform","params":[]}],"get_childCount":[{"rva":117905664,"argc":0,"ret":"int","params":[]}],"DetachChildren":[{"rva":117905728,"argc":0,"ret":"void","params":[]}],"SetAsFirstSibling":[{"rva":117905792,"argc":0,"ret":"void","params":[]}],"SetAsLastSibling":[{"rva":117905856,"argc":0,"ret":"void","params":[]}],"SetSiblingIndex":[{"rva":117905920,"argc":1,"ret":"void","params":["int"]}],"MoveAfterSibling":[{"rva":117906000,"argc":2,"ret":"void","params":["Transform","bool"]}],"GetSiblingIndex":[{"rva":117906088,"argc":0,"ret":"int","params":[]}],"FindRelativeTransformWithPath":[{"rva":117906152,"argc":3,"ret":"Transform","params":["Transform","string","bool"]}],"Find":[{"rva":117906240,"argc":1,"ret":"Transform","params":["string"]}],"SendTransformChangedScale":[{"rva":117906404,"argc":0,"ret":"void","params":[]}],"get_lossyScale":[{"rva":117906468,"argc":0,"ret":"Vector3","params":[]}],"IsChildOf":[{"rva":117906644,"argc":1,"ret":"bool","params":["Transform"]}],"get_hasChanged":[{"rva":117906724,"argc":0,"ret":"bool","params":[]}],"set_hasChanged":[{"rva":117906788,"argc":1,"ret":"void","params":["bool"]}],"FindChild":[{"rva":117906868,"argc":1,"ret":"Transform","params":["string"]}],"GetEnumerator":[{"rva":117906872,"argc":0,"ret":"IEnumerator","params":[]}],"RotateAroundLocal":[{"rva":117907264,"argc":2,"ret":"void","params":["Vector3","float"]}],"GetChild":[{"rva":117907464,"argc":1,"ret":"Transform","params":["int"]}],"GetChildCount":[{"rva":117907544,"argc":0,"ret":"int","params":[]}],"get_hierarchyCapacity":[{"rva":117907608,"argc":0,"ret":"int","params":[]}],"set_hierarchyCapacity":[{"rva":117907736,"argc":1,"ret":"void","params":["int"]}],"internal_getHierarchyCapacity":[{"rva":117907672,"argc":0,"ret":"int","params":[]}],"internal_setHierarchyCapacity":[{"rva":117907816,"argc":1,"ret":"void","params":["int"]}],"get_hierarchyCount":[{"rva":117907896,"argc":0,"ret":"int","params":[]}],"internal_getHierarchyCount":[{"rva":117907960,"argc":0,"ret":"int","params":[]}],"IsNonUniformScaleTransform":[{"rva":117908024,"argc":0,"ret":"bool","params":[]}],"get_constrainProportionsScale":[{"rva":117908088,"argc":0,"ret":"bool","params":[]}],"set_constrainProportionsScale":[{"rva":117908216,"argc":1,"ret":"void","params":["bool"]}],"SetConstrainProportionsScale":[{"rva":117908296,"argc":1,"ret":"void","params":["bool"]}],"IsConstrainProportionsScale":[{"rva":117908152,"argc":0,"ret":"bool","params":[]}],"get_position_Injected":[{"rva":117896948,"argc":1,"ret":"void","params":["Vector3"]}],"set_position_Injected":[{"rva":117897116,"argc":1,"ret":"void","params":["Vector3"]}],"get_localPosition_Injected":[{"rva":117897196,"argc":1,"ret":"void","params":["Vector3"]}],"set_localPosition_Injected":[{"rva":117897276,"argc":1,"ret":"void","params":["Vector3"]}],"GetLocalEulerAngles_Injected":[{"rva":117897468,"argc":2,"ret":"void","params":["RotationOrder","Vector3"]}],"SetLocalEulerAngles_Injected":[{"rva":117897660,"argc":2,"ret":"void","params":["Vector3","RotationOrder"]}],"SetLocalEulerHint_Injected":[{"rva":117897836,"argc":1,"ret":"void","params":["Vector3"]}],"get_rotation_Injected":[{"rva":117899236,"argc":1,"ret":"void","params":["Quaternion"]}],"set_rotation_Injected":[{"rva":117899316,"argc":1,"ret":"void","params":["Quaternion"]}],"get_localRotation_Injected":[{"rva":117899396,"argc":1,"ret":"void","params":["Quaternion"]}],"set_localRotation_Injected":[{"rva":117899476,"argc":1,"ret":"void","params":["Quaternion"]}],"get_localScale_Injected":[{"rva":117899940,"argc":1,"ret":"void","params":["Vector3"]}],"set_localScale_Injected":[{"rva":117900108,"argc":1,"ret":"void","params":["Vector3"]}],"get_worldToLocalMatrix_Injected":[{"rva":117900908,"argc":1,"ret":"void","params":["Matrix4x4"]}],"get_localToWorldMatrix_Injected":[{"rva":117900988,"argc":1,"ret":"void","params":["Matrix4x4"]}],"SetPositionAndRotation_Injected":[{"rva":117901168,"argc":2,"ret":"void","params":["Vector3","Quaternion"]}],"SetLocalPositionAndRotation_Injected":[{"rva":117901356,"argc":2,"ret":"void","params":["Vector3","Quaternion"]}],"RotateAroundInternal_Injected":[{"rva":117903040,"argc":2,"ret":"void","params":["Vector3","float"]}],"Internal_LookAt_Injected":[{"rva":117904356,"argc":2,"ret":"void","params":["Vector3","Vector3"]}],"TransformDirection_Injected":[{"rva":117904444,"argc":2,"ret":"void","params":["Vector3","Vector3"]}],"InverseTransformDirection_Injected":[{"rva":117904644,"argc":2,"ret":"void","params":["Vector3","Vector3"]}],"TransformVector_Injected":[{"rva":117904844,"argc":2,"ret":"void","params":["Vector3","Vector3"]}],"InverseTransformVector_Injected":[{"rva":117905044,"argc":2,"ret":"void","params":["Vector3","Vector3"]}],"TransformPoint_Injected":[{"rva":117905244,"argc":2,"ret":"void","params":["Vector3","Vector3"]}],"InverseTransformPoint_Injected":[{"rva":117905444,"argc":2,"ret":"void","params":["Vector3","Vector3"]}],"get_lossyScale_Injected":[{"rva":117906564,"argc":1,"ret":"void","params":["Vector3"]}],"RotateAround_Injected":[{"rva":117907168,"argc":2,"ret":"void","params":["Vector3","float"]}],"RotateAroundLocal_Injected":[{"rva":117907368,"argc":2,"ret":"void","params":["Vector3","float"]}]},"fields":{}},"UnityEngine.UI.CanvasUpdateRegistry":{"idx":32598,"methods":{".ctor":[{"rva":118790200,"argc":0,"ret":"void","params":[]}],"get_instance":[{"rva":118790900,"argc":0,"ret":"CanvasUpdateRegistry","params":[]}],"ObjectValidForUpdate":[{"rva":118791088,"argc":1,"ret":"bool","params":["ICanvasElement"]}],"CleanInvalidItems":[{"rva":118791300,"argc":0,"ret":"void","params":[]}],"PerformUpdate":[{"rva":118792032,"argc":0,"ret":"void","params":[]}],"ParentCount":[{"rva":118793896,"argc":1,"ret":"int","params":["Transform"]}],"SortLayoutList":[{"rva":118794092,"argc":2,"ret":"int","params":["ICanvasElement","ICanvasElement"]}],"RegisterCanvasElementForLayoutRebuild":[{"rva":118794436,"argc":1,"ret":"void","params":["ICanvasElement"]}],"TryRegisterCanvasElementForLayoutRebuild":[{"rva":118794712,"argc":1,"ret":"bool","params":["ICanvasElement"]}],"InternalRegisterCanvasElementForLayoutRebuild":[{"rva":118794544,"argc":1,"ret":"bool","params":["ICanvasElement"]}],"RegisterCanvasElementForGraphicRebuild":[{"rva":118794820,"argc":1,"ret":"void","params":["ICanvasElement"]}],"InternalRegisterCanvasElementForGraphicRebuild":[{"rva":118794928,"argc":1,"ret":"bool","params":["ICanvasElement"]}],"UnRegisterCanvasElementForRebuild":[{"rva":118795152,"argc":1,"ret":"void","params":["ICanvasElement"]}],"DisableCanvasElementForRebuild":[{"rva":118796020,"argc":1,"ret":"void","params":["ICanvasElement"]}],"InternalUnRegisterCanvasElementForLayoutRebuild":[{"rva":118795276,"argc":1,"ret":"void","params":["ICanvasElement"]}],"InternalUnRegisterCanvasElementForGraphicRebuild":[{"rva":118795648,"argc":1,"ret":"void","params":["ICanvasElement"]}],"InternalDisableCanvasElementForLayoutRebuild":[{"rva":118796144,"argc":1,"ret":"void","params":["ICanvasElement"]}],"InternalDisableCanvasElementForGraphicRebuild":[{"rva":118796516,"argc":1,"ret":"void","params":["ICanvasElement"]}],"IsRebuildingLayout":[{"rva":118796888,"argc":0,"ret":"bool","params":[]}],"IsRebuildingGraphics":[{"rva":118796984,"argc":0,"ret":"bool","params":[]}],".cctor":[{"rva":118797080,"argc":0,"ret":"void","params":[]}]},"fields":{"s_Instance":{"off":0,"type":"CanvasUpdateRegistry"},"m_PerformingLayoutUpdate":{"off":16,"type":"bool"},"m_PerformingGraphicUpdate":{"off":17,"type":"bool"},"m_CanvasUpdateProfilerStrings":{"off":24,"type":"string[]"},"m_LayoutRebuildQueue":{"off":32,"type":"IndexedSet<ICanvasElement>"},"m_GraphicRebuildQueue":{"off":40,"type":"IndexedSet<ICanvasElement>"},"s_SortLayoutFunction":{"off":8,"type":"Comparison<ICanvasElement>"}}},"UnityEngine.UI.LayoutElement":{"idx":32654,"methods":{"get_ignoreLayout":[{"rva":120137780,"argc":0,"ret":"bool","params":[]}],"set_ignoreLayout":[{"rva":120137788,"argc":1,"ret":"void","params":["bool"]}],"CalculateLayoutInputHorizontal":[{"rva":120138092,"argc":0,"ret":"void","params":[]}],"CalculateLayoutInputVertical":[{"rva":120138096,"argc":0,"ret":"void","params":[]}],"get_minWidth":[{"rva":120138100,"argc":0,"ret":"float","params":[]}],"set_minWidth":[{"rva":120138108,"argc":1,"ret":"void","params":["float"]}],"get_minHeight":[{"rva":120138240,"argc":0,"ret":"float","params":[]}],"set_minHeight":[{"rva":120138248,"argc":1,"ret":"void","params":["float"]}],"get_preferredWidth":[{"rva":120138380,"argc":0,"ret":"float","params":[]}],"set_preferredWidth":[{"rva":120138388,"argc":1,"ret":"void","params":["float"]}],"get_preferredHeight":[{"rva":120138520,"argc":0,"ret":"float","params":[]}],"set_preferredHeight":[{"rva":120138528,"argc":1,"ret":"void","params":["float"]}],"get_flexibleWidth":[{"rva":120138660,"argc":0,"ret":"float","params":[]}],"set_flexibleWidth":[{"rva":120138668,"argc":1,"ret":"void","params":["float"]}],"get_flexibleHeight":[{"rva":120138800,"argc":0,"ret":"float","params":[]}],"set_flexibleHeight":[{"rva":120138808,"argc":1,"ret":"void","params":["float"]}],"get_layoutPriority":[{"rva":120138940,"argc":0,"ret":"int","params":[]}],"set_layoutPriority":[{"rva":120138948,"argc":1,"ret":"void","params":["int"]}],".ctor":[{"rva":120139068,"argc":0,"ret":"void","params":[]}],"OnEnable":[{"rva":120139100,"argc":0,"ret":"void","params":[]}],"OnTransformParentChanged":[{"rva":120139140,"argc":0,"ret":"void","params":[]}],"OnDisable":[{"rva":120139144,"argc":0,"ret":"void","params":[]}],"OnDidApplyAnimationProperties":[{"rva":120139184,"argc":0,"ret":"void","params":[]}],"OnBeforeTransformParentChanged":[{"rva":120139188,"argc":0,"ret":"void","params":[]}],"SetDirty":[{"rva":120137908,"argc":0,"ret":"void","params":[]}]},"fields":{"m_IgnoreLayout":{"off":24,"type":"bool"},"m_MinWidth":{"off":28,"type":"float"},"m_MinHeight":{"off":32,"type":"float"},"m_PreferredWidth":{"off":36,"type":"float"},"m_PreferredHeight":{"off":40,"type":"float"},"m_FlexibleWidth":{"off":44,"type":"float"},"m_FlexibleHeight":{"off":48,"type":"float"},"m_LayoutPriority":{"off":52,"type":"int"}}},"UnityEngine.UI.LayoutRebuilder":{"idx":32658,"methods":{"Initialize":[{"rva":120140868,"argc":1,"ret":"void","params":["RectTransform"]}],"Clear":[{"rva":120140936,"argc":0,"ret":"void","params":[]}],".cctor":[{"rva":120140984,"argc":0,"ret":"void","params":[]}],"ReapplyDrivenProperties":[{"rva":120141484,"argc":1,"ret":"void","params":["RectTransform"]}],"get_transform":[{"rva":120141580,"argc":0,"ret":"Transform","params":[]}],"IsDestroyed":[{"rva":120141588,"argc":0,"ret":"bool","params":[]}],"StripDisabledBehavioursFromList":[{"rva":120141696,"argc":1,"ret":"void","params":["List<Component>"]}],"ForceRebuildLayoutImmediate":[{"rva":120141960,"argc":1,"ret":"void","params":["RectTransform"]}],"Rebuild":[{"rva":120142172,"argc":1,"ret":"void","params":["CanvasUpdate"]}],"PerformLayoutControl":[{"rva":120143688,"argc":2,"ret":"void","params":["RectTransform","UnityAction<Component>"]}],"PerformLayoutCalculation":[{"rva":120142924,"argc":2,"ret":"void","params":["RectTransform","UnityAction<Component>"]}],"MarkLayoutForRebuild":[{"rva":120121784,"argc":1,"ret":"void","params":["RectTransform"]}],"ValidController":[{"rva":120144660,"argc":2,"ret":"bool","params":["RectTransform","List<Component>"]}],"MarkLayoutRootForRebuild":[{"rva":120145156,"argc":1,"ret":"void","params":["RectTransform"]}],"LayoutComplete":[{"rva":120145496,"argc":0,"ret":"void","params":[]}],"GraphicUpdateComplete":[{"rva":120145636,"argc":0,"ret":"void","params":[]}],"GetHashCode":[{"rva":120145640,"argc":0,"ret":"int","params":[]}],"Equals":[{"rva":120145648,"argc":1,"ret":"bool","params":["object"]}],"ToString":[{"rva":120145732,"argc":0,"ret":"string","params":[]}],".ctor":[{"rva":120145852,"argc":0,"ret":"void","params":[]}]},"fields":{"m_ToRebuild":{"off":16,"type":"RectTransform"},"m_CachedHashFromTransform":{"off":24,"type":"int"},"s_Rebuilders":{"off":0,"type":"ObjectPool<LayoutRebuilder>"}}},"UnityEngine.UI.ScrollRect":{"idx":32681,"methods":{"get_content":[{"rva":120182516,"argc":0,"ret":"RectTransform","params":[]}],"set_content":[{"rva":120182524,"argc":1,"ret":"void","params":["RectTransform"]}],"get_horizontal":[{"rva":120182532,"argc":0,"ret":"bool","params":[]}],"set_horizontal":[{"rva":120182540,"argc":1,"ret":"void","params":["bool"]}],"get_vertical":[{"rva":120182548,"argc":0,"ret":"bool","params":[]}],"set_vertical":[{"rva":120182556,"argc":1,"ret":"void","params":["bool"]}],"get_movementType":[{"rva":120182564,"argc":0,"ret":"ScrollRect.MovementType","params":[]}],"set_movementType":[{"rva":120182572,"argc":1,"ret":"void","params":["ScrollRect.MovementType"]}],"get_elasticity":[{"rva":120182580,"argc":0,"ret":"float","params":[]}],"set_elasticity":[{"rva":120182588,"argc":1,"ret":"void","params":["float"]}],"get_inertia":[{"rva":120182596,"argc":0,"ret":"bool","params":[]}],"set_inertia":[{"rva":120182604,"argc":1,"ret":"void","params":["bool"]}],"get_decelerationRate":[{"rva":120182612,"argc":0,"ret":"float","params":[]}],"set_decelerationRate":[{"rva":120182620,"argc":1,"ret":"void","params":["float"]}],"get_scrollSensitivity":[{"rva":120182628,"argc":0,"ret":"float","params":[]}],"set_scrollSensitivity":[{"rva":120182636,"argc":1,"ret":"void","params":["float"]}],"get_viewport":[{"rva":120182644,"argc":0,"ret":"RectTransform","params":[]}],"set_viewport":[{"rva":120182652,"argc":1,"ret":"void","params":["RectTransform"]}],"get_horizontalScrollbar":[{"rva":120182900,"argc":0,"ret":"Scrollbar","params":[]}],"set_horizontalScrollbar":[{"rva":120182908,"argc":1,"ret":"void","params":["Scrollbar"]}],"get_verticalScrollbar":[{"rva":120183320,"argc":0,"ret":"Scrollbar","params":[]}],"set_verticalScrollbar":[{"rva":120183328,"argc":1,"ret":"void","params":["Scrollbar"]}],"get_horizontalScrollbarVisibility":[{"rva":120183740,"argc":0,"ret":"ScrollRect.ScrollbarVisibility","params":[]}],"set_horizontalScrollbarVisibility":[{"rva":120183748,"argc":1,"ret":"void","params":["ScrollRect.ScrollbarVisibility"]}],"get_verticalScrollbarVisibility":[{"rva":120183756,"argc":0,"ret":"ScrollRect.ScrollbarVisibility","params":[]}],"set_verticalScrollbarVisibility":[{"rva":120183764,"argc":1,"ret":"void","params":["ScrollRect.ScrollbarVisibility"]}],"get_horizontalScrollbarSpacing":[{"rva":120183772,"argc":0,"ret":"float","params":[]}],"set_horizontalScrollbarSpacing":[{"rva":120183780,"argc":1,"ret":"void","params":["float"]}],"get_verticalScrollbarSpacing":[{"rva":120183920,"argc":0,"ret":"float","params":[]}],"set_verticalScrollbarSpacing":[{"rva":120183928,"argc":1,"ret":"void","params":["float"]}],"get_onValueChanged":[{"rva":120183936,"argc":0,"ret":"ScrollRect.ScrollRectEvent","params":[]}],"set_onValueChanged":[{"rva":120183944,"argc":1,"ret":"void","params":["ScrollRect.ScrollRectEvent"]}],"get_viewRect":[{"rva":120183952,"argc":0,"ret":"RectTransform","params":[]}],"get_velocity":[{"rva":120184228,"argc":0,"ret":"Vector2","params":[]}],"set_velocity":[{"rva":120184236,"argc":1,"ret":"void","params":["Vector2"]}],"get_rectTransform":[{"rva":120184244,"argc":0,"ret":"RectTransform","params":[]}],".ctor":[{"rva":120184412,"argc":0,"ret":"void","params":[]}],"Rebuild":[{"rva":120184784,"argc":1,"ret":"void","params":["CanvasUpdate"]}],"LayoutComplete":[{"rva":120187748,"argc":0,"ret":"void","params":[]}],"GraphicUpdateComplete":[{"rva":120187752,"argc":0,"ret":"void","params":[]}],"UpdateCachedData":[{"rva":120184936,"argc":0,"ret":"void","params":[]}],"OnEnable":[{"rva":120187756,"argc":0,"ret":"void","params":[]}],"OnDisable":[{"rva":120188196,"argc":0,"ret":"void","params":[]}],"IsActive":[{"rva":120188760,"argc":0,"ret":"bool","params":[]}],"EnsureLayoutHasRebuilt":[{"rva":120188888,"argc":0,"ret":"void","params":[]}],"StopMovement":[{"rva":120189008,"argc":0,"ret":"void","params":[]}],"OnScroll":[{"rva":120189100,"argc":1,"ret":"void","params":["PointerEventData"]}],"OnInitializePotentialDrag":[{"rva":120189540,"argc":1,"ret":"void","params":["PointerEventData"]}],"OnBeginDrag":[{"rva":120189648,"argc":1,"ret":"void","params":["PointerEventData"]}],"OnEndDrag":[{"rva":120189948,"argc":1,"ret":"void","params":["PointerEventData"]}],"OnDrag":[{"rva":120189984,"argc":1,"ret":"void","params":["PointerEventData"]}],"SetContentAnchoredPosition":[{"rva":120190584,"argc":1,"ret":"void","params":["Vector2"]}],"LateUpdate":[{"rva":120190780,"argc":0,"ret":"void","params":[]}],"UpdatePrevData":[{"rva":120187520,"argc":0,"ret":"void","params":[]}],"UpdateScrollbars":[{"rva":120187044,"argc":1,"ret":"void","params":["Vector2"]}],"get_normalizedPosition":[{"rva":120192192,"argc":0,"ret":"Vector2","params":[]}],"set_normalizedPosition":[{"rva":120193024,"argc":1,"ret":"void","params":["Vector2"]}],"get_horizontalNormalizedPosition":[{"rva":120192320,"argc":0,"ret":"float","params":[]}],"set_horizontalNormalizedPosition":[{"rva":120193108,"argc":1,"ret":"void","params":["float"]}],"get_verticalNormalizedPosition":[{"rva":120192672,"argc":0,"ret":"float","params":[]}],"set_verticalNormalizedPosition":[{"rva":120193128,"argc":1,"ret":"void","params":["float"]}],"SetHorizontalNormalizedPosition":[{"rva":120193148,"argc":1,"ret":"void","params":["float"]}],"SetVerticalNormalizedPosition":[{"rva":120193168,"argc":1,"ret":"void","params":["float"]}],"SetNormalizedPosition":[{"rva":120193188,"argc":2,"ret":"void","params":["float","int"]}],"RubberDelta":[{"rva":120190528,"argc":2,"ret":"float","params":["float","float"]}],"OnRectTransformDimensionsChange":[{"rva":120193832,"argc":0,"ret":"void","params":[]}],"get_hScrollingNeeded":[{"rva":120193836,"argc":0,"ret":"bool","params":[]}],"get_vScrollingNeeded":[{"rva":120193940,"argc":0,"ret":"bool","params":[]}],"CalculateLayoutInputHorizontal":[{"rva":120194044,"argc":0,"ret":"void","params":[]}],"CalculateLayoutInputVertical":[{"rva":120194048,"argc":0,"ret":"void","params":[]}],"get_minWidth":[{"rva":120194052,"argc":0,"ret":"float","params":[]}],"get_preferredWidth":[{"rva":120194060,"argc":0,"ret":"float","params":[]}],"get_flexibleWidth":[{"rva":120194068,"argc":0,"ret":"float","params":[]}],"get_minHeight":[{"rva":120194076,"argc":0,"ret":"float","params":[]}],"get_preferredHeight":[{"rva":120194084,"argc":0,"ret":"float","params":[]}],"get_flexibleHeight":[{"rva":120194092,"argc":0,"ret":"float","params":[]}],"get_layoutPriority":[{"rva":120194100,"argc":0,"ret":"int","params":[]}],"SetLayoutHorizontal":[{"rva":120194108,"argc":0,"ret":"void","params":[]}],"SetLayoutVertical":[{"rva":120195704,"argc":0,"ret":"void","params":[]}],"UpdateScrollbarVisibility":[{"rva":120192252,"argc":0,"ret":"void","params":[]}],"UpdateOneScrollbarVisibility":[{"rva":120196564,"argc":4,"ret":"void","params":["bool","bool","ScrollRect.ScrollbarVisibility","Scrollbar"]}],"UpdateScrollbarLayout":[{"rva":120195932,"argc":0,"ret":"void","params":[]}],"UpdateBounds":[{"rva":120185824,"argc":0,"ret":"void","params":[]}],"AdjustBounds":[{"rva":120196840,"argc":4,"ret":"void","params":["Bounds","Vector2","Vector3","Vector3"]}],"GetBounds":[{"rva":120195484,"argc":0,"ret":"Bounds","params":[]}],"InternalGetBounds":[{"rva":120197020,"argc":2,"ret":"Bounds","params":["Vector3[]","Matrix4x4"]}],"CalculateOffset":[{"rva":120189480,"argc":1,"ret":"Vector2","params":["Vector2"]}],"InternalCalculateOffset":[{"rva":120197376,"argc":6,"ret":"Vector2","params":["Bounds","Bounds","bool","bool","ScrollRect.MovementType","Vector2"]}],"SetDirty":[{"rva":120183788,"argc":0,"ret":"void","params":[]}],"SetDirtyCaching":[{"rva":120182692,"argc":0,"ret":"void","params":[]}],"UnityEngine.UI.ICanvasElement.get_transform":[{"rva":120197772,"argc":0,"ret":"Transform","params":[]}]},"fields":{"m_Content":{"off":24,"type":"RectTransform"},"m_Horizontal":{"off":32,"type":"bool"},"m_Vertical":{"off":33,"type":"bool"},"m_MovementType":{"off":36,"type":"ScrollRect.MovementType"},"m_Elasticity":{"off":40,"type":"float"},"m_Inertia":{"off":44,"type":"bool"},"m_DecelerationRate":{"off":48,"type":"float"},"m_ScrollSensitivity":{"off":52,"type":"float"},"m_Viewport":{"off":56,"type":"RectTransform"},"m_HorizontalScrollbar":{"off":64,"type":"Scrollbar"},"m_VerticalScrollbar":{"off":72,"type":"Scrollbar"},"m_HorizontalScrollbarVisibility":{"off":80,"type":"ScrollRect.ScrollbarVisibility"},"m_VerticalScrollbarVisibility":{"off":84,"type":"ScrollRect.ScrollbarVisibility"},"m_HorizontalScrollbarSpacing":{"off":88,"type":"float"},"m_VerticalScrollbarSpacing":{"off":92,"type":"float"},"m_OnValueChanged":{"off":96,"type":"ScrollRect.ScrollRectEvent"},"m_PointerStartLocalCursor":{"off":104,"type":"Vector2"},"m_ContentStartPosition":{"off":112,"type":"Vector2"},"m_ViewRect":{"off":120,"type":"RectTransform"},"m_ContentBounds":{"off":128,"type":"Bounds"},"m_ViewBounds":{"off":152,"type":"Bounds"},"m_Velocity":{"off":176,"type":"Vector2"},"m_Dragging":{"off":184,"type":"bool"},"m_Scrolling":{"off":185,"type":"bool"},"m_PrevPosition":{"off":188,"type":"Vector2"},"m_PrevContentBounds":{"off":196,"type":"Bounds"},"m_PrevViewBounds":{"off":220,"type":"Bounds"},"m_HasRebuiltLayout":{"off":244,"type":"bool"},"m_HSliderExpand":{"off":245,"type":"bool"},"m_VSliderExpand":{"off":246,"type":"bool"},"m_HSliderHeight":{"off":248,"type":"float"},"m_VSliderWidth":{"off":252,"type":"float"},"m_Rect":{"off":256,"type":"RectTransform"},"m_HorizontalScrollbarRect":{"off":264,"type":"RectTransform"},"m_VerticalScrollbarRect":{"off":272,"type":"RectTransform"},"m_Tracker":{"off":280,"type":"DrivenRectTransformTracker"},"m_Corners":{"off":288,"type":"Vector3[]"}}},"Command.CriBGMAudioSource":{"idx":331,"methods":{"get_CurrentBgmLayer":[{"rva":22073312,"argc":0,"ret":"BGMLayer","params":[]}],"set_CurrentBgmLayer":[{"rva":22073320,"argc":1,"ret":"void","params":["BGMLayer"]}],"get_PlayedInfos":[{"rva":22073328,"argc":0,"ret":"IReadOnlyDictionary<BGMLayer, CriBGMAudioSource.BGMPlayedInfo>","params":[]}],"get_GetTime":[{"rva":22073336,"argc":0,"ret":"long","params":[]}],"Awake":[{"rva":22073364,"argc":0,"ret":"void","params":[]}],"OnDestroy":[{"rva":22073556,"argc":0,"ret":"void","params":[]}],"Setup":[{"rva":22046448,"argc":0,"ret":"void","params":[]}],"Play":[{"rva":22073800,"argc":7,"ret":"void","params":["BGMLayer","string","string","CriBGMAudioSource.BGMSwitchType switchType =","float fadeOutSec =","float fadeInSec =","Action<CriAtomExPlayback>"]},{"rva":22074788,"argc":9,"ret":"void","params":["BGMLayer","string","long","CriBGMAudioSource.BGMSwitchType switchType =","float fadeOutSec =","float fadeInSec =","Action<CriAtomExPlayback>","bool isStreamingAssets =","AudioManager.AudioCategoryType audioCategoryType ="]},{"rva":22075188,"argc":8,"ret":"void","params":["BGMLayer","string","CriBGMAudioSource.BGMSwitchType switchType =","float fadeOutSec =","float fadeInSec =","Action<CriAtomExPlayback>","bool isStreamingAssets =","AudioManager.AudioCategoryType audioCategoryType ="]},{"rva":22075236,"argc":7,"ret":"void","params":["BGMLayer","string","bool","CriBGMAudioSource.BGMSwitchType switchType =","float fadeOutSec =","float fadeInSec =","Action<CriAtomExPlayback>"]},{"rva":22075252,"argc":8,"ret":"void","params":["BGMLayer","string","bool","long startTime =","CriBGMAudioSource.BGMSwitchType switchType =","float fadeOutSec =","float fadeInSec =","Action<CriAtomExPlayback>"]},{"rva":22075428,"argc":3,"ret":"void","params":["BGMLayer","bool isResume =","Action<CriAtomExPlayback>"]}],"PlayPrepared":[{"rva":22075856,"argc":2,"ret":"void","params":["BGMLayer","CriBGMAudioSource.PrepareInfo"]}],"PrepareAsync":[{"rva":22076332,"argc":4,"ret":"IObservable<CriBGMAudioSource.PrepareInfo>","params":["string","CriBGMAudioSource.BGMSwitchType switchType =","float fadeOutSec =","float fadeInSec ="]},{"rva":22076356,"argc":5,"ret":"IObservable<CriBGMAudioSource.PrepareInfo>","params":["string","string","CriBGMAudioSource.BGMSwitchType switchType =","float fadeOutSec =","float fadeInSec ="]}],"PlayAsync":[{"rva":22076376,"argc":5,"ret":"IObservable<CriBGMAudioSource.PrepareInfo>","params":["BGMLayer","string","CriBGMAudioSource.BGMSwitchType switchType =","float fadeOutSec =","float fadeInSec ="]},{"rva":22076740,"argc":6,"ret":"IObservable<CriBGMAudioSource.PrepareInfo>","params":["BGMLayer","string","string","CriBGMAudioSource.BGMSwitchType switchType =","float fadeOutSec =","float fadeInSec ="]}],"Stop":[{"rva":22077108,"argc":1,"ret":"void","params":["float duration ="]}],"PlayOrRestartAsync":[{"rva":22077256,"argc":5,"ret":"UniTask","params":["CancellationToken","BGMLayer","string","string","float duration ="]}],"RestartAsync":[{"rva":22077712,"argc":4,"ret":"UniTask","params":["CancellationToken","BGMLayer","string","float duration ="]}],"Pause":[{"rva":22078148,"argc":0,"ret":"void","params":[]}],"Resume":[{"rva":22078232,"argc":0,"ret":"void","params":[]}],"IsPlaying":[{"rva":22078336,"argc":0,"ret":"bool","params":[]}],"IsPaused":[{"rva":22078380,"argc":0,"ret":"bool","params":[]}],"GetPlayedInfo":[{"rva":22074192,"argc":1,"ret":"CriBGMAudioSource.BGMPlayedInfo","params":["BGMLayer"]}],"SetBusSendLevel":[{"rva":22078416,"argc":2,"ret":"void","params":["string","float"]}],"GetBusSendLevel":[{"rva":22078492,"argc":2,"ret":"bool","params":["string","float"]}],"PrepareInternalAsync":[{"rva":22074412,"argc":8,"ret":"IObservable<CriBGMAudioSource.PrepareInfo>","params":["string","string","long","CriBGMAudioSource.BGMSwitchType","float","float","bool isStreamingAssets =","AudioManager.AudioCategoryType audioCategoryType ="]}],"PlayPreparedInternal":[{"rva":22075860,"argc":2,"ret":"void","params":["BGMLayer","CriBGMAudioSource.PrepareInfo"]}],"ChangeCueSheetOrder":[{"rva":22078540,"argc":1,"ret":"void","params":["string"]}],".ctor":[{"rva":22078928,"argc":0,"ret":"void","params":[]}],"<RestartAsync>b__34_0":[{"rva":22079172,"argc":0,"ret":"bool","params":[]}]},"fields":{"_criAtomSource":{"off":24,"type":"CriAtomSource"},"_loadedCueSheetNames":{"off":32,"type":"List<string>"},"_maxLoadCount":{"off":40,"type":"int"},"_plusVoicePriority":{"off":44,"type":"int"},"_playedInfos":{"off":48,"type":"Dictionary<BGMLayer, CriBGMAudioSource.BGMPlayedInfo>"},"_currentPlayback":{"off":56,"type":"CriAtomExPlayback"}}},"CriWare.CriAtomSource":{"idx":33449,"methods":{"get_cueName":[{"rva":48056272,"argc":0,"ret":"string","params":[]}],"set_cueName":[{"rva":48056280,"argc":1,"ret":"void","params":["string"]}],"get_cueSheet":[{"rva":48056288,"argc":0,"ret":"string","params":[]}],"set_cueSheet":[{"rva":48056296,"argc":1,"ret":"void","params":["string"]}],"Play":[{"rva":48056304,"argc":0,"ret":"CriAtomExPlayback","params":[]}],"GetAcb":[{"rva":48056412,"argc":0,"ret":"CriAtomExAcb","params":[]}],"PlayOnStart":[{"rva":48056476,"argc":0,"ret":"void","params":[]}],"PlayAsync":[{"rva":48056568,"argc":1,"ret":"IEnumerator","params":["string"]}],".ctor":[{"rva":48056760,"argc":0,"ret":"void","params":[]}]},"fields":{"_cueName":{"off":160,"type":"string"},"_cueSheet":{"off":168,"type":"string"}}},"Command.OutGame.DropdownPresenter":{"idx":2551,"methods":{"get_IsOpen":[{"rva":21461000,"argc":0,"ret":"bool","params":[]}],"get_OnSelectObservable":[{"rva":21461036,"argc":0,"ret":"IObservable<DropdownOptionModel>","params":[]}],"get_OnOpenObservable":[{"rva":21461044,"argc":0,"ret":"IObservable<Unit>","params":[]}],"get_OnCloseObservable":[{"rva":21461052,"argc":0,"ret":"IObservable<Unit>","params":[]}],"Setup":[{"rva":21461060,"argc":1,"ret":"void","params":["IReadOnlyList<DropdownOptionModel>"]}],"SetEnable":[{"rva":21462956,"argc":1,"ret":"void","params":["bool"]}],"SetAndReloadData":[{"rva":21462904,"argc":1,"ret":"void","params":["IReadOnlyList<DropdownOptionModel>"]}],"SetAndReloadDataAsync":[{"rva":21463500,"argc":3,"ret":"UniTask","params":["CancellationToken","IReadOnlyList<DropdownOptionModel>","int dataIndex ="]}],"ChangeSelected":[{"rva":21463920,"argc":1,"ret":"void","params":["DropdownOptionModel"]}],"JumpToDataIndexImmediately":[{"rva":21463944,"argc":1,"ret":"void","params":["int"]}],"OpenOption":[{"rva":21464044,"argc":0,"ret":"void","params":[]}],"CloseOption":[{"rva":21464552,"argc":0,"ret":"void","params":[]}],"CloseOptionImmediate":[{"rva":21464780,"argc":0,"ret":"void","params":[]}],"RefreshOption":[{"rva":21464860,"argc":0,"ret":"void","params":[]}],"ShowBadge":[{"rva":21464884,"argc":0,"ret":"void","params":[]}],"HideBadge":[{"rva":21464900,"argc":0,"ret":"void","params":[]}],"GetNumberOfCells":[{"rva":21464916,"argc":0,"ret":"int","params":[]}],"CancelAnimation":[{"rva":21464988,"argc":0,"ret":"void","params":[]}],"OnDestroy":[{"rva":21465016,"argc":0,"ret":"void","params":[]}],"SetupEventInternal":[{"rva":21465212,"argc":0,"ret":"void","params":[]}],"SetupEvent":[{"rva":21461644,"argc":0,"ret":"void","params":[]}],"ChangeArrowRotation":[{"rva":21461276,"argc":2,"ret":"void","params":["DropdownOption.DisplayType","bool"]}],"WatchPickupEvent":[{"rva":21464260,"argc":0,"ret":"void","params":[]}],"SetSelectedLabel":[{"rva":21465216,"argc":1,"ret":"void","params":["string"]}],"SetLabelAndBadge":[{"rva":21462988,"argc":1,"ret":"void","params":["IReadOnlyList<DropdownOptionModel>"]}],".ctor":[{"rva":21465248,"argc":0,"ret":"void","params":[]}],"<SetupEvent>b__44_0":[{"rva":21465700,"argc":1,"ret":"SEUiCommon","params":["SingleTapButton"]}],"<SetupEvent>b__44_1":[{"rva":21465740,"argc":1,"ret":"void","params":["SingleTapButton"]}],"<SetupEvent>b__44_2":[{"rva":21465776,"argc":1,"ret":"void","params":["ModalStatus"]}],"<SetupEvent>b__44_3":[{"rva":21465780,"argc":1,"ret":"void","params":["DropdownOptionModel"]}],"<SetupEvent>b__44_4":[{"rva":21465936,"argc":2,"ret":"UniTask","params":["CancellationToken","DropdownOptionModel"]}],"<WatchPickupEvent>b__46_0":[{"rva":21466336,"argc":1,"ret":"void","params":["Unit"]}]},"fields":{"_dropdownOption":{"off":24,"type":"DropdownOption"},"_selectButton":{"off":32,"type":"TintButton"},"_selectedText":{"off":40,"type":"TextMeshProUGUI"},"_arrow":{"off":48,"type":"Image"},"_upArrowRotation":{"off":56,"type":"float"},"_downArrowRotation":{"off":60,"type":"float"},"_displayType":{"off":64,"type":"DropdownOption.DisplayType"},"_displaySide":{"off":68,"type":"DropdownOption.DisplaySide"},"_isLockButtonText":{"off":72,"type":"bool"},"_isRefreshWithOpen":{"off":73,"type":"bool"},"_badge":{"off":80,"type":"SynchronizeLoopAnimation"},"_arrowAnimationSec":{"off":88,"type":"float"},"_arrowEasyType":{"off":92,"type":"EaseType"},"_eventCancellation":{"off":96,"type":"LiteCancellation"},"_selectedSubject":{"off":104,"type":"Subject<DropdownOptionModel>"},"_openedSubject":{"off":112,"type":"Subject<Unit>"},"_closedSubject":{"off":120,"type":"Subject<Unit>"},"_animationCancellation":{"off":128,"type":"LiteCancellation"},"_pickupCancellation":{"off":136,"type":"LiteCancellation"},"_arrowRectTransform":{"off":144,"type":"RectTransform"}}},"Command.OutGame.DropdownOptionModel":{"idx":2546,"methods":{"get_Label":[{"rva":21460716,"argc":0,"ret":"string","params":[]}],"set_Label":[{"rva":21460724,"argc":1,"ret":"void","params":["string"]}],"get_OptionLabel":[{"rva":21460624,"argc":0,"ret":"string","params":[]}],"set_OptionLabel":[{"rva":21460732,"argc":1,"ret":"void","params":["string"]}],"get_Index":[{"rva":21460740,"argc":0,"ret":"int","params":[]}],"set_Index":[{"rva":21460748,"argc":1,"ret":"void","params":["int"]}],"get_IsSelected":[{"rva":21460756,"argc":0,"ret":"bool","params":[]}],"set_IsSelected":[{"rva":21460764,"argc":1,"ret":"void","params":["bool"]}],"get_IsDisplayBadge":[{"rva":21460772,"argc":0,"ret":"bool","params":[]}],"set_IsDisplayBadge":[{"rva":21460780,"argc":1,"ret":"void","params":["bool"]}],"get_IsLocked":[{"rva":21460788,"argc":0,"ret":"bool","params":[]}],"set_IsLocked":[{"rva":21460796,"argc":1,"ret":"void","params":["bool"]}],"get_LockedText":[{"rva":21460804,"argc":0,"ret":"string","params":[]}],"set_LockedText":[{"rva":21460812,"argc":1,"ret":"void","params":["string"]}],"get_IsDisabled":[{"rva":21460820,"argc":0,"ret":"bool","params":[]}],"set_IsDisabled":[{"rva":21460828,"argc":1,"ret":"void","params":["bool"]}],"get_DisabledText":[{"rva":21460836,"argc":0,"ret":"string","params":[]}],"set_DisabledText":[{"rva":21460844,"argc":1,"ret":"void","params":["string"]}],".ctor":[{"rva":21460852,"argc":0,"ret":"void","params":[]}]},"fields":{"_optionLabel":{"off":56,"type":"string"}}},"Command.OutGame.Home.HomeTopScreenPresenter":{"idx":7761,"methods":{"get_GlobalMenuState":[{"rva":33714300,"argc":0,"ret":"HomeContentState","params":[]}],"get_HeaderTitle":[{"rva":33714392,"argc":0,"ret":"string","params":[]}],"get_CurrentContentState":[{"rva":33714620,"argc":0,"ret":"HomeContentState","params":[]}],"set_CurrentContentState":[{"rva":33714628,"argc":1,"ret":"void","params":["HomeContentState"]}],"ChangeContent":[{"rva":33714636,"argc":1,"ret":"void","params":["HomeContentState"]}],"GetHeaderDisplayType":[{"rva":33715232,"argc":0,"ret":"HeaderDisplayType","params":[]}],"OnSetupAsync":[{"rva":33715468,"argc":2,"ret":"UniTask","params":["CancellationToken","HomeTopScreenSetupParameter"]}],"ScreenWillOpen":[{"rva":33715896,"argc":0,"ret":"void","params":[]}],"OnOpenComplete":[{"rva":33716028,"argc":0,"ret":"void","params":[]}],"ScreenDidOpenAsync":[{"rva":33718956,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"ScreenWillClose":[{"rva":33719360,"argc":0,"ret":"void","params":[]}],"OnCloseAnimationAsync":[{"rva":33720016,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"OnDestroy":[{"rva":33720396,"argc":0,"ret":"void","params":[]}],"GetGlobalMenuBehaviourType":[{"rva":33720644,"argc":0,"ret":"GlobalMenuBehaviourType","params":[]}],"OnAndroidBack":[{"rva":33720652,"argc":0,"ret":"void","params":[]}],"ApplicationQuitAsync":[{"rva":33721020,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"SetupContentAsync":[{"rva":33721372,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"HomeCheckAsync":[{"rva":33721776,"argc":2,"ret":"UniTask","params":["CancellationToken","bool isScreenDidOpen ="]}],"ShowAnnouncementAsync":[{"rva":33722172,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"RefreshShopNotification":[{"rva":33722576,"argc":0,"ret":"void","params":[]}],"UpdateCacheData":[{"rva":33722824,"argc":0,"ret":"void","params":[]}],"UpdateBadge":[{"rva":33723264,"argc":0,"ret":"void","params":[]}],"ExecuteResisterUserNameTutorialAsync":[{"rva":33723536,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"SetEvent":[{"rva":33716032,"argc":0,"ret":"void","params":[]}],"ChangeContentAsync":[{"rva":33714800,"argc":5,"ret":"UniTask","params":["CancellationToken","HomeContentState","HomeContentState","bool isHomeCheck =","bool isHistoryBack ="]}],"CleanupEvent":[{"rva":33720568,"argc":0,"ret":"void","params":[]}],"ShowPersonalMessageModalAsync":[{"rva":33723924,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"ShowConvertWeaponModalAsync":[{"rva":33724328,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"ShowLoginBonusModalAsync":[{"rva":33724736,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"ShowEcPassRewardReceivedConfirmModalAsync":[{"rva":33725152,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"RunInterjectionAsync":[{"rva":33725532,"argc":1,"ret":"UniTask<bool>","params":["CancellationToken"]}],"PauseHomeBackgroundMovie":[{"rva":33725768,"argc":1,"ret":"void","params":["bool"]}],"ReStartHomeBackgroundMovie":[{"rva":33726052,"argc":0,"ret":"void","params":[]}],"ShowReceivedBattleResultModalAsync":[{"rva":33726296,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"ShowEcPassExpiredModalAsync":[{"rva":33726712,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"ShowSelectingAttachmentModalAsync":[{"rva":33727120,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"AddNewMarkToNewlyUnlockedFeatures":[{"rva":33727512,"argc":0,"ret":"void","params":[]}],"CheckAndSaveNewlyUnlockedFeature":[{"rva":33727988,"argc":1,"ret":"bool","params":["FeatureType"]}],"ShowGuideMissionPopup":[{"rva":33728212,"argc":0,"ret":"void","params":[]}],"IsFirstHierarchy":[{"rva":33728400,"argc":1,"ret":"bool","params":["HomeContentState"]}],"IsHomeScreenTransition":[{"rva":33728416,"argc":1,"ret":"bool","params":["TransitionType"]}],"RestoreModal":[{"rva":33728444,"argc":0,"ret":"void","params":[]}],"ExecuteGuidMissionTutorialAsync":[{"rva":33730016,"argc":1,"ret":"UniTask<bool>","params":["CancellationToken"]}],"ForceExecuteTutorialAsync":[{"rva":33730228,"argc":1,"ret":"UniTask<bool>","params":["CancellationToken"]}],"HomeExecuteTutorialAsync":[{"rva":33730444,"argc":2,"ret":"UniTask","params":["CancellationToken","bool"]}],"TutorialStoryExAsync":[{"rva":33730836,"argc":2,"ret":"UniTask","params":["CancellationToken","bool"]}],"TutorialStoryBeyondAsync":[{"rva":33731240,"argc":2,"ret":"UniTask","params":["CancellationToken","bool"]}],"TutorialHomeBackgroundAsync":[{"rva":33731644,"argc":2,"ret":"UniTask<bool>","params":["CancellationToken","bool"]}],"TutorialLegendaryWeaponObtainAsync":[{"rva":33731880,"argc":1,"ret":"UniTask<bool>","params":["CancellationToken"]}],"ResumeTutorialTransition":[{"rva":33732092,"argc":0,"ret":"bool","params":[]}],"ExecuteCharacterStatusStreamTutorialAsync":[{"rva":33732916,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"ExecuteTowerTutorialAsync":[{"rva":33733300,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"GetTutorialTowerTutorialOptions":[{"rva":33733684,"argc":0,"ret":"List<TutorialUtility.TutorialOption>","params":[]}],"ExecuteGuideMissionTutorialAsync":[{"rva":33734284,"argc":1,"ret":"UniTask<bool>","params":["CancellationToken"]}],"GetHomeBackgroundTutorialOptions":[{"rva":33734504,"argc":0,"ret":"List<TutorialUtility.TutorialOption>","params":[]}],"ExecuteHighwindTutorialAsync":[{"rva":33735896,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"ExecuteGuildTutorialAsync":[{"rva":33736248,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],".ctor":[{"rva":33736600,"argc":0,"ret":"void","params":[]}],"<SetEvent>b__44_0":[{"rva":33737040,"argc":1,"ret":"UniTask","params":["CancellationToken"]}],"<SetEvent>b__44_1":[{"rva":33737424,"argc":2,"ret":"UniTask","params":["CancellationToken","ValueTuple<HomeContentState, HomeContentState>"]}],"<SetEvent>b__44_12":[{"rva":33737812,"argc":2,"ret":"UniTask","params":["CancellationToken","HomeContentState"]}],"<SetEvent>b__44_3":[{"rva":33738200,"argc":1,"ret":"void","params":["MissionModalPresenter.MissionModalResult"]}],"<SetEvent>b__44_4":[{"rva":33738664,"argc":1,"ret":"void","params":["ItemIndexResultParameter"]}],"<SetEvent>b__44_5":[{"rva":33739112,"argc":1,"ret":"void","params":["ShopResultParameter"]}],"<SetEvent>b__44_6":[{"rva":33739436,"argc":1,"ret":"void","params":["Unit"]}],"<SetEvent>b__44_7":[{"rva":33739456,"argc":1,"ret":"void","params":["HomeBackgroundSelectModalPresenter.ResultType"]}],"<SetEvent>b__44_8":[{"rva":33739500,"argc":1,"ret":"void","params":["Unit"]}],"<SetEvent>b__44_9":[{"rva":33739520,"argc":1,"ret":"void","params":["Unit"]}],"<ShowLoginBonusModalAsync>g__Smooth|49_0":[{"rva":33739552,"argc":1,"ret":"UniTask","params":["HomeTopScreenPresenter.<>c__DisplayClass49_0"]}]},"fields":{"_homeContents":{"off":192,"type":"SerializableDictionary<HomeContentState, HomeContentBase>"},"_contentChangeDuration":{"off":200,"type":"float"},"_applicationBackgroundPresenter":{"off":208,"type":"ApplicationBackgroundPresenter"},"_homeBackgroundSwitcher":{"off":216,"type":"HomeBackgroundSwitcher"},"_disposables":{"off":224,"type":"CompositeDisposable"},"_eventDisposables":{"off":232,"type":"CompositeDisposable"},"_homeCheckCancellation":{"off":240,"type":"CompositeCancellation"},"_cancellationDisposable":{"off":248,"type":"CancellationDisposable"},"_modalCancellation":{"off":256,"type":"LiteCancellation"},"_prevContentState":{"off":264,"type":"HomeContentState"},"_internalScreenRestoreParameter":{"off":272,"type":"ScreenRestoreParameter"},"_setupScreenRestoreParameter":{"off":280,"type":"IScreenRestoreParameter"},"_outGameSaveParameter":{"off":288,"type":"OutGameSaveParameter"},"_homeBackgroundPauseCount":{"off":296,"type":"int"},"_contentChangeing":{"off":300,"type":"bool"},"_rewardInfos":{"off":304,"type":"IReadOnlyList<RewardInfo>"},"_isResetting":{"off":312,"type":"bool"}}}};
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

/* ffec-bridge lazy loader (11-25). The bridge (ffec-bridge.js) is carried as TEXT and built only when a mod first calls
 * Il2Cpp.perform / mainThread.schedule - on the main thread, after the mods have loaded. At load this defines a 3-key
 * stub and nothing else, so the bundle's load is the same as before the bridge existed. (With the bridge built at load,
 * launches died during the +15 s mod load more often: 11-25 bisect, this morning's bundle 0/6 vs + bridge 1/7 and
 * 3/9 for the session's bundles. The bridge runs no game code at load, so the cause is indirect; this removes it.)
 * A mod that captured the stub (var I = globalThis.Il2Cpp) gets the real API copied onto it when the bridge is built.
 * assemble.sh replaces __FFEC_BRIDGE_SRC__ with ffec-bridge.js as a JSON string.
 * 11-26: the bridge-ported mods (ffec-gcskip-logic, ffec-reunionpc-logic, ~58 KB) are carried as text too (LAZY) and run
 * right after the bridge is built, on the main thread after the load - two of three launches died mid-load again once
 * the bundle had grown (random module, as before the lazy bridge). All their work waited for Il2Cpp.perform anyway.
 * The build is started by the loader itself (first main-thread pump), since no mod left in the load calls perform. */
(function () {
  var SRC = "/* ffec-bridge.js - frida-il2cpp-bridge's API (globalThis.Il2Cpp) for iOS.\n *\n * PC and Android mods are written against frida-il2cpp-bridge: Il2Cpp.perform, domain.assembly(..).image.class(..),\n * .method(..).invoke / .implementation / .inflate / .overload, .field(..).value, Il2Cpp.string/array, value types...\n * The real bridge needs the il2cpp_* C API, which the iOS build strips. This file rebuilds the same API from:\n *   - the runtime's own structs (Il2CppClass / MethodInfo / FieldInfo / Il2CppType; layouts from il2cppdumper's il2cpp.h\n *     for this build), read straight from memory, and\n *   - managed reflection (Type.GetType, RuntimeType.GetMethods/GetFields, MakeGenericType/Method, String.Ctor,\n *     GetUninitializedObject, GCHandle), the same calls ffecR (ffec-reflect.js) already proved on the iPad.\n * So a bridge-style mod ports with its logic unchanged; only paths, the module name and logging differ.\n *\n * Load order: prelude (HOOK) -> adapter -> ffec-reflect.js (ffecR) -> THIS -> mods.\n *\n * Differences from the real bridge (iOS rules, see CLAUDE.md):\n *  - Managed calls (anything that invokes game code, makes strings/arrays/objects, or looks a class up by name the first\n *    time) must run on the main thread or inside a hook. Il2Cpp.perform / Il2Cpp.mainThread.schedule run the block on\n *    the next CanvasUpdateRegistry.PerformUpdate (ffecR.onMain). Reads (fields, .class, names) work anywhere.\n *  - Frida does not fire hooks for game code called from inside a hook or the perform block (same as every iOS mod).\n *  - .implementation patches the method's CODE: identical-code-folded or shared generic code is shared by every method\n *    that uses it (as on Android/PC). Use it on specific, non-generic methods.\n *  - Parameter NAMES are not read (metadata): method.parameters[i].name is \"argN\". Literal (const) field values are\n *    not readable; use the number from dump.cs.\n * Offsets/RVAs: Unity 2021.3.58f1, the iOS build dumped in il2cppdumper/out (a game update moves the RVAs; the struct\n * offsets only change with a Unity upgrade).\n */\n(function ffecBridge() {\n  if (!Process.findModuleByName('UnityFramework') || !globalThis.ffecR) { setTimeout(ffecBridge, 1000); return; }\n  if (globalThis.Il2Cpp && globalThis.Il2Cpp.__ffec && !globalThis.Il2Cpp.__stub) return;   // the lazy stub (ffec-bridge-lazy.js) is replaced\n  var R = globalThis.ffecR, mod = Process.getModuleByName('UnityFramework'), base = mod.base, P = 'pointer';\n  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }\n  function say(s) { try { send('[bridge] ' + s); } catch (e) {} }\n\n  // ---------------------------------------------------------------- runtime layout (il2cpp.h of this build)\n  var K = {                                   // Il2CppClass\n    image: 0x0, name: 0x10, ns: 0x18, byval: 0x20, thisArg: 0x30, element: 0x40, declaring: 0x50, parent: 0x58,\n    genericClass: 0x60, self: 0x78, fields: 0x80, methods: 0x98, nested: 0xA0, ifaces: 0xA8, staticFields: 0xB8,\n    genericContainer: 0xF0, instanceSize: 0xF8, elementSize: 0x100, flags: 0x114, methodCount: 0x11C, fieldCount: 0x120,\n    nestedCount: 0x124, vtableCount: 0x126, ifaceCount: 0x128, rank: 0x12E, vtable: 0x138\n  };\n  var MI = { ptr: 0x0, name: 0x18, klass: 0x20, ret: 0x28, params: 0x30, token: 0x48, flags: 0x4C, slot: 0x50, argc: 0x52, bits: 0x53 };\n  var FI = { name: 0x0, type: 0x8, parent: 0x10, offset: 0x18, size: 0x20 };\n  var OBJ = 0x10;                             // sizeof(Il2CppObject): boxed value / first field\n  var ARR_LEN = 0x18, ARR_DATA = 0x20, STR_LEN = 0x10, STR_CHARS = 0x14;\n  var T = { END: 0, VOID: 1, BOOLEAN: 2, CHAR: 3, I1: 4, U1: 5, I2: 6, U2: 7, I4: 8, U4: 9, I8: 0xA, U8: 0xB, R4: 0xC, R8: 0xD,\n            STRING: 0xE, PTR: 0xF, BYREF: 0x10, VALUETYPE: 0x11, CLASS: 0x12, VAR: 0x13, ARRAY: 0x14, GENERICINST: 0x15,\n            TYPEDBYREF: 0x16, I: 0x18, U: 0x19, FNPTR: 0x1B, OBJECT: 0x1C, SZARRAY: 0x1D, MVAR: 0x1E };\n  var BF = { DeclaredOnly: 2, Instance: 4, Static: 8, Public: 16, NonPublic: 32 };\n  var BF_DECL_ALL = 2 | 4 | 8 | 16 | 32;\n\n  // ---------------------------------------------------------------- managed helpers (iOS RVAs, dump.cs)\n  var F = {\n    getType3: nf(0x755BA98, P, [P, 'bool', 'bool', P]),       // static Type.GetType(string, throwOnError, ignoreCase)\n    fromHandle: nf(0x754E280, P, [P, P]),                     // static Type.GetTypeFromHandle(RuntimeTypeHandle)\n    rtMethods: nf(0x757D2F0, P, [P, 'int', P]),               // RuntimeType.GetMethods(BindingFlags)\n    rtCtors: nf(0x757D380, P, [P, 'int', P]),                 // RuntimeType.GetConstructors(BindingFlags)\n    rtFields: nf(0x757D51C, P, [P, 'int', P]),                // RuntimeType.GetFields(BindingFlags)\n    rtNested: nf(0x757D5A0, P, [P, 'int', P]),                // RuntimeType.GetNestedTypes(BindingFlags)\n    rtFullName: nf(0x7583D1C, P, [P, P]),                     // RuntimeType.get_FullName()\n    rtIsGenDef: nf(0x75803E8, 'bool', [P, P]),                // RuntimeType.get_IsGenericTypeDefinition()\n    rtHasGP: nf(0x7583730, 'bool', [P, P]),                   // RuntimeType.get_ContainsGenericParameters()\n    rtMakeGen: nf(0x757FF34, P, [P, P, P]),                   // RuntimeType.MakeGenericType(Type[])\n    makeArrT: nf(0x755B550, P, [P, P]),                       // Type.MakeArrayType()\n    makeGenM: nf(0x74767B8, P, [P, P, P]),                    // RuntimeMethodInfo.MakeGenericMethod(Type[])\n    mFromHandle: nf(0x74753CC, P, [P, P]),                    // static RuntimeMethodInfo.GetMethodFromHandleNoGenericCheck(handle)\n    fFromHandle: nf(0x7463B7C, P, [P, P]),                    // static FieldInfo.GetFieldFromHandle(handle)\n    fGetValue: nf(0x74744D8, P, [P, P, P]),                   // RuntimeFieldInfo.GetValue(object)\n    arrNew: nf(0x756750C, P, [P, 'int', P]),                  // static Array.CreateInstance(Type, int)\n    uninit: nf(0x742CAF8, P, [P, P]),                         // static FormatterServices.GetUninitializedObject(Type)\n    strCtor: nf(0x73CCBA8, P, [P, 'int', 'int', P]),          // static String.Ctor(char*, int, int)\n    gcAlloc: nf(0x744FFF0, P, [P, 'int', P]),                 // static GCHandle.Alloc(object, GCHandleType)\n    gcFree: nf(0x745005C, 'void', [P, P]),                    // GCHandle.Free() (this = &handle)\n    gcTarget: nf(0x744FDB0, P, [P, P]),                       // GCHandle.get_Target() (this = &handle)\n    curDomain: nf(0x758744C, P, [P]),                         // static AppDomain.get_CurrentDomain()\n    assemblies: nf(0x7587454, P, [P, P]),                     // AppDomain.GetAssemblies()\n    asmFullName: nf(0x7472C80, P, [P, P]),                    // RuntimeAssembly.get_FullName()\n    asmTypes: nf(0x746E774, P, [P, P]),                       // Assembly.GetTypes()\n    asmLoad: nf(0x746EE10, P, [P, P])                         // static Assembly.Load(string)\n  };\n\n  function ok(p) { return !!p && !(p.isNull && p.isNull()); }\n  function H(x) { return (x && x.handle !== undefined) ? x.handle : x; }\n  function raise(m) { var e = new Error(m); e.name = 'Il2CppError'; throw e; }\n  var _cs = {};\n  function cstr(p) {                                          // metadata C string (names) - cached by address\n    if (!ok(p)) return null;\n    var k = p.toString(); if (k in _cs) return _cs[k];\n    var s = null; try { s = p.readCString(); } catch (e) {}\n    return (_cs[k] = s);\n  }\n  function mstr(js) {                                         // JS -> managed System.String\n    if (js === null || js === undefined) return NULL;\n    js = String(js);\n    var buf = Memory.allocUtf16String(js);\n    return F.strCtor(buf, 0, js.length, NULL);\n  }\n  function jstr(p) {                                          // managed System.String -> JS\n    if (!ok(p)) return null;\n    var n = p.add(STR_LEN).readS32(); if (n < 0 || n > (1 << 24)) return null;\n    return n ? p.add(STR_CHARS).readUtf16String(n) : '';\n  }\n  function arrLen(a) { return a.add(ARR_LEN).readU32(); }\n  function arrAt(a, i) { return a.add(ARR_DATA + i * 8).readPointer(); }\n  function typeArray(list) {                                  // [Il2Cpp.Class | Il2Cpp.Type | System.Type*] -> System.Type[]\n    var arr = F.arrNew(sysTypeOf('System.Type'), list.length, NULL);\n    for (var i = 0; i < list.length; i++) arr.add(ARR_DATA + i * 8).writePointer(typeObjOf(list[i]));\n    return arr;\n  }\n  function typeObjOf(x) {\n    if (x instanceof Il2CppClass) return x.type.object;\n    if (x instanceof Il2CppType) return x.object;\n    if (typeof x === 'string') return sysTypeOf(x);\n    return H(x);\n  }\n  var _sys = {};\n  function sysTypeOf(aqn) {                                   // System.Type* by assembly-qualified name (null if none)\n    if (_sys[aqn]) return _sys[aqn];\n    var t = F.getType3(mstr(aqn), 0, 0, NULL);\n    if (ok(t)) _sys[aqn] = t;\n    return t;\n  }\n\n  // Il2CppType* -> Il2CppClass*. A class's own Il2CppType is embedded at klass+0x20 (byval) / +0x30 (this_arg), and an\n  // Il2CppClass points at itself at +0x78: check those first. Else ask reflection for the type's Type object (whose\n  // _impl usually IS that embedded pointer), and as a last resort make an empty T[] and take its element class.\n  var _k = {};\n  function selfK(t, off) { try { var c = t.sub(off); return c.add(K.self).readPointer().equals(c) ? c : null; } catch (e) { return null; } }\n  function klassOfType(t) {\n    if (!ok(t)) return NULL;\n    var key = t.toString(); if (_k[key]) return _k[key];\n    var c = selfK(t, K.byval) || selfK(t, K.thisArg);\n    if (!c) {\n      var to = F.fromHandle(t, NULL);\n      if (ok(to)) {\n        var impl = to.add(0x10).readPointer();               // Type._impl (RuntimeTypeHandle.value)\n        if (ok(impl) && !impl.equals(t)) c = selfK(impl, K.byval) || selfK(impl, K.thisArg);\n        if (!c && !F.rtIsGenDef(to, NULL) && !F.rtHasGP(to, NULL)) {\n          var e = typeEnum(t);\n          if (e !== T.VOID && e !== T.BYREF && e !== T.PTR && e !== T.TYPEDBYREF && !isByRef(t)) {\n            var a = F.arrNew(to, 0, NULL);\n            if (ok(a)) c = a.readPointer().add(K.element).readPointer();\n          }\n        }\n      }\n    }\n    if (c) _k[key] = c;\n    return c || NULL;\n  }\n  function tbits(t) { return t.add(8).readU32(); }\n  function typeEnum(t) { return (tbits(t) >>> 16) & 0xff; }\n  function isByRef(t) { return ((tbits(t) >>> 29) & 1) === 1; }\n  function isVT(t) { return ((tbits(t) >>> 31) & 1) === 1; }\n\n  // ---------------------------------------------------------------- marshalling\n  var _fsig = {};\n  function fridaOf(t) {                                       // Il2CppType* -> NativeFunction type\n    if (isByRef(t)) return P;\n    switch (typeEnum(t)) {\n      case T.VOID: return 'void';\n      case T.BOOLEAN: return 'bool';\n      case T.CHAR: return 'uint16';\n      case T.I1: return 'int8'; case T.U1: return 'uint8';\n      case T.I2: return 'int16'; case T.U2: return 'uint16';\n      case T.I4: return 'int32'; case T.U4: return 'uint32';\n      case T.I8: return 'int64'; case T.U8: return 'uint64';\n      case T.R4: return 'float'; case T.R8: return 'double';\n      case T.VALUETYPE: return structSig(klassOfType(t));\n      case T.GENERICINST: return isVT(t) ? structSig(klassOfType(t)) : P;\n      default: return P;\n    }\n  }\n  function structSig(k) {\n    if (!ok(k)) return P;\n    var key = k.toString(); if (_fsig[key]) return _fsig[key];\n    var c = new Il2CppClass(k);\n    if (c.isEnum) return (_fsig[key] = fridaOf(c.baseType.handle));\n    var fs = c.fields.filter(function (f) { return !f.isStatic; }).sort(function (a, b) { return a.offset - b.offset; });\n    var out = fs.map(function (f) { return fridaOf(f.type.handle); });\n    if (!out.length) out = ['uint8'];\n    return (_fsig[key] = out);\n  }\n  function readAt(addr, t) {                                  // memory -> JS value (bridge style)\n    if (isByRef(t)) return addr.readPointer();\n    switch (typeEnum(t)) {\n      case T.BOOLEAN: return addr.readU8() !== 0;\n      case T.CHAR: return addr.readU16();\n      case T.I1: return addr.readS8(); case T.U1: return addr.readU8();\n      case T.I2: return addr.readS16(); case T.U2: return addr.readU16();\n      case T.I4: return addr.readS32(); case T.U4: return addr.readU32();\n      case T.I8: return addr.readS64(); case T.U8: return addr.readU64();\n      case T.R4: return addr.readFloat(); case T.R8: return addr.readDouble();\n      case T.I: case T.U: case T.PTR: case T.FNPTR: return addr.readPointer();\n      case T.VALUETYPE: case T.GENERICINST:\n        if (typeEnum(t) === T.VALUETYPE || isVT(t)) {\n          var c = new Il2CppClass(klassOfType(t));\n          if (c.isEnum) return readAt(addr, c.baseType.handle);\n          return new Il2CppValueType(addr, new Il2CppType(t));\n        }\n        return wrapObj(addr.readPointer(), t);\n      default: return wrapObj(addr.readPointer(), t);\n    }\n  }\n  function writeAt(addr, t, v) {\n    if (isByRef(t)) { addr.writePointer(H(v) || NULL); return; }\n    switch (typeEnum(t)) {\n      case T.BOOLEAN: addr.writeU8(v ? 1 : 0); return;\n      case T.CHAR: addr.writeU16(typeof v === 'string' ? v.charCodeAt(0) : v); return;\n      case T.I1: addr.writeS8(v); return; case T.U1: addr.writeU8(v); return;\n      case T.I2: addr.writeS16(v); return; case T.U2: addr.writeU16(v); return;\n      case T.I4: addr.writeS32(v); return; case T.U4: addr.writeU32(v); return;\n      case T.I8: addr.writeS64(v); return; case T.U8: addr.writeU64(v); return;\n      case T.R4: addr.writeFloat(v); return; case T.R8: addr.writeDouble(v); return;\n      case T.VALUETYPE: case T.GENERICINST:\n        if (typeEnum(t) === T.VALUETYPE || isVT(t)) {\n          var c = new Il2CppClass(klassOfType(t));\n          if (c.isEnum) { writeAt(addr, c.baseType.handle, (v && v.value__ !== undefined) ? v.value__ : v); return; }\n          if (!(v instanceof Il2CppValueType)) raise('expected an Il2Cpp.ValueType for ' + c.name);\n          Memory.copy(addr, v.handle, c.valueTypeSize); return;\n        }\n        addr.writePointer(toPtr(v, t)); return;\n      case T.STRING: addr.writePointer(toPtr(v, t)); return;\n      default: addr.writePointer(toPtr(v, t));\n    }\n  }\n  function toPtr(v, t) {\n    if (v === null || v === undefined) return NULL;\n    if (typeof v === 'string') return mstr(v);                // convenience: JS string for a string parameter\n    if (v instanceof NativePointer) return v;\n    if (v.handle !== undefined) return v.handle;\n    if (typeof v === 'number') return ptr(v);\n    raise('cannot pass ' + v + ' as a pointer');\n  }\n  function wrapObj(p, t) {\n    var e = t ? typeEnum(t) : T.OBJECT;\n    if (e === T.STRING) return new Il2CppString(p);\n    if (e === T.SZARRAY || e === T.ARRAY) return new Il2CppArray(p);\n    if (!ok(p)) return new Il2CppObject(p);\n    // the runtime class decides (a field typed object may hold a string)\n    var k = p.readPointer(), c = new Il2CppClass(k);\n    if (c.type.typeEnum === T.STRING) return new Il2CppString(p);\n    if (c.rank > 0) return new Il2CppArray(p);\n    return new Il2CppObject(p);\n  }\n  function toNative(v, t) {                                   // JS -> NativeFunction argument\n    var f = fridaOf(t);\n    if (Array.isArray(f)) {                                   // struct by value: flatten its fields\n      if (!(v instanceof Il2CppValueType)) raise('expected an Il2Cpp.ValueType argument');\n      return structToArray(v.handle, klassOfType(t));\n    }\n    if (f === P) return toPtr(v, t);\n    if (f === 'bool') return v ? 1 : 0;\n    if (v && v.value__ !== undefined) return v.value__;       // a boxed enum read from somewhere\n    if (typeof v === 'boolean') return v ? 1 : 0;\n    return v;\n  }\n  function fromNative(r, t) {                                 // NativeFunction result -> JS (bridge style)\n    var f = fridaOf(t);\n    if (f === 'void') return undefined;\n    if (Array.isArray(f)) {\n      var c = new Il2CppClass(klassOfType(t)), mem = Memory.alloc(Math.max(c.valueTypeSize, 8));\n      arrayToStruct(mem, klassOfType(t), r);\n      return new Il2CppValueType(mem, new Il2CppType(t));\n    }\n    if (f === 'bool') return !!r;\n    if (f !== P) return r;\n    var e = typeEnum(t);\n    if (isByRef(t) || e === T.PTR || e === T.I || e === T.U || e === T.FNPTR) return r;\n    return wrapObj(r, t);\n  }\n  function instFields(k) { return new Il2CppClass(k).fields.filter(function (f) { return !f.isStatic; }).sort(function (a, b) { return a.offset - b.offset; }); }\n  function structToArray(addr, k) {                            // unboxed struct memory -> nested JS array (NativeFunction)\n    var c = new Il2CppClass(k);\n    if (c.isEnum) return readAt(addr, c.baseType.handle);\n    var fs = instFields(k); if (!fs.length) return [0];\n    return fs.map(function (f) {\n      var a = addr.add(f.offset - OBJ), ft = f.type.handle, sig = fridaOf(ft);\n      if (Array.isArray(sig)) return structToArray(a, klassOfType(ft));\n      if (sig === P) return a.readPointer();\n      var v = readAt(a, ft);\n      return (typeof v === 'boolean') ? (v ? 1 : 0) : v;\n    });\n  }\n  function arrayToStruct(addr, k, vals) {\n    var c = new Il2CppClass(k);\n    if (c.isEnum) { writeAt(addr, c.baseType.handle, vals); return; }\n    var fs = instFields(k);\n    fs.forEach(function (f, i) {\n      var a = addr.add(f.offset - OBJ), ft = f.type.handle, sig = fridaOf(ft), v = vals[i];\n      if (Array.isArray(sig)) arrayToStruct(a, klassOfType(ft), v);\n      else if (sig === P) a.writePointer(v);\n      else writeAt(a, ft, sig === 'bool' ? !!v : v);\n    });\n  }\n\n  // ---------------------------------------------------------------- Il2Cpp.Type\n  function Il2CppType(handle) { this.handle = handle; }\n  Object.defineProperties(Il2CppType.prototype, {\n    typeEnum: { get: function () { return typeEnum(this.handle); } },\n    isByReference: { get: function () { return isByRef(this.handle); } },\n    isPrimitive: { get: function () { var e = this.typeEnum; return (e >= T.BOOLEAN && e <= T.R8) || e === T.I || e === T.U; } },\n    class: { get: function () { return new Il2CppClass(klassOfType(this.handle)); } },\n    object: { get: function () { return F.fromHandle(this.handle, NULL); } },\n    name: { get: function () {\n      var k = this.handle.toString(); if (_tn[k]) return _tn[k];\n      var n = null;\n      try { var o = this.object; if (ok(o)) n = jstr(F.rtFullName(o, NULL)); } catch (e) {}\n      if (!n) { var c = klassOfType(this.handle); if (ok(c)) n = new Il2CppClass(c).fullName; }\n      return (_tn[k] = n || '?');\n    } }\n  });\n  var _tn = {};\n  Il2CppType.prototype.equals = function (o) { return this.handle.equals(H(o)); };\n  Il2CppType.prototype.toString = function () { return this.name; };\n\n  // ---------------------------------------------------------------- Il2Cpp.Class\n  var _mcache = {}, _fcache = {};\n  function Il2CppClass(handle) { if (!ok(handle)) raise('Il2Cpp.Class: null handle'); this.handle = handle; }\n  function cls(p) { return ok(p) ? new Il2CppClass(p) : null; }\n  Object.defineProperties(Il2CppClass.prototype, {\n    name: { get: function () { return cstr(this.handle.add(K.name).readPointer()); } },\n    namespace: { get: function () { return cstr(this.handle.add(K.ns).readPointer()) || ''; } },\n    fullName: { get: function () {\n      var d = this.declaringClass; if (d) return d.fullName + '.' + this.name;\n      var ns = this.namespace; return ns ? ns + '.' + this.name : this.name;\n    } },\n    type: { get: function () { return new Il2CppType(this.handle.add(K.byval)); } },\n    parent: { get: function () { return cls(this.handle.add(K.parent).readPointer()); } },\n    declaringClass: { get: function () { return cls(this.handle.add(K.declaring).readPointer()); } },\n    elementClass: { get: function () { return cls(this.handle.add(K.element).readPointer()); } },\n    baseType: { get: function () { return this.elementClass.type; } },          // an enum's underlying type\n    image: { get: function () { return new Il2CppImage(cstr(this.handle.add(K.image).readPointer().readPointer()) || '?'); } },\n    assemblyName: { get: function () { return (this.image.name || '').replace(/\\.dll$/, ''); } },\n    instanceSize: { get: function () { return this.handle.add(K.instanceSize).readU32(); } },\n    valueTypeSize: { get: function () { return this.instanceSize - OBJ; } },\n    arrayElementSize: { get: function () { return this.handle.add(K.elementSize).readU32(); } },\n    rank: { get: function () { return this.handle.add(K.rank).readU8(); } },\n    flags: { get: function () { return this.handle.add(K.flags).readU32(); } },\n    isValueType: { get: function () { return isVT(this.handle.add(K.byval)); } },\n    isEnum: { get: function () { return this.isValueType && !this.handle.add(K.element).readPointer().equals(this.handle) && this.rank === 0; } },\n    isStruct: { get: function () { return this.isValueType && !this.isEnum; } },\n    isInterface: { get: function () { return (this.flags & 0x20) !== 0; } },\n    isAbstract: { get: function () { return (this.flags & 0x80) !== 0; } },\n    isGeneric: { get: function () { return ok(this.handle.add(K.genericContainer).readPointer()) && !ok(this.handle.add(K.genericClass).readPointer()); } },\n    isInflated: { get: function () { return ok(this.handle.add(K.genericClass).readPointer()); } },\n    hasStaticConstructor: { get: function () { return !!this.tryMethod('.cctor'); } },\n    arrayClass: { get: function () { return new Il2CppClass(klassOfType(F.makeArrT(this.type.object, NULL).add(0x10).readPointer())); } },\n    methods: { get: function () { return methodsOf(this.handle).map(function (m) { return new Il2CppMethod(m); }); } },\n    fields: { get: function () { var k = this.handle; return fieldsOf(k).map(function (f) { return new Il2CppField(f); }); } },\n    nestedClasses: { get: function () {\n      var k = this.handle, n = k.add(K.nestedCount).readU16();\n      if (n && !ok(k.add(K.nested).readPointer())) F.rtNested(this.type.object, BF_DECL_ALL, NULL);\n      var arr = k.add(K.nested).readPointer(), out = [];\n      for (var i = 0; ok(arr) && i < n; i++) out.push(new Il2CppClass(arr.add(i * 8).readPointer()));\n      return out;\n    } },\n    interfaces: { get: function () {\n      var k = this.handle, n = k.add(K.ifaceCount).readU16(), arr = k.add(K.ifaces).readPointer(), out = [];\n      for (var i = 0; ok(arr) && i < n; i++) out.push(new Il2CppClass(arr.add(i * 8).readPointer()));\n      return out;\n    } },\n    staticFieldsData: { get: function () { return this.handle.add(K.staticFields).readPointer(); } }\n  });\n  function methodsOf(k) {                                     // this class's own MethodInfo*[] (sets them up if needed)\n    var key = k.toString(); if (_mcache[key]) return _mcache[key];\n    var n = k.add(K.methodCount).readU16();\n    if (n && !ok(k.add(K.methods).readPointer())) {\n      var to = new Il2CppClass(k).type.object;\n      F.rtMethods(to, BF_DECL_ALL, NULL); F.rtCtors(to, BF_DECL_ALL, NULL);   // reflection runs SetupMethods\n    }\n    var arr = k.add(K.methods).readPointer(), out = [];\n    for (var i = 0; ok(arr) && i < n; i++) { var m = arr.add(i * 8).readPointer(); if (ok(m)) out.push(m); }\n    if (ok(arr) || !n) _mcache[key] = out;\n    return out;\n  }\n  function fieldsOf(k) {                                      // this class's own FieldInfo* list\n    var key = k.toString(); if (_fcache[key]) return _fcache[key];\n    var n = k.add(K.fieldCount).readU16();\n    if (n && !ok(k.add(K.fields).readPointer())) F.rtFields(new Il2CppClass(k).type.object, BF_DECL_ALL, NULL);\n    var arr = k.add(K.fields).readPointer(), out = [];\n    for (var i = 0; ok(arr) && i < n; i++) out.push(arr.add(i * FI.size));\n    if (ok(arr) || !n) _fcache[key] = out;\n    return out;\n  }\n  Il2CppClass.prototype.tryMethod = function (name, argc) {\n    if (argc === undefined) argc = -1;\n    for (var k = this.handle; ok(k); k = k.add(K.parent).readPointer()) {\n      var ms = methodsOf(k);\n      for (var i = 0; i < ms.length; i++) {\n        if (cstr(ms[i].add(MI.name).readPointer()) !== name) continue;\n        if (argc >= 0 && ms[i].add(MI.argc).readU8() !== argc) continue;\n        return new Il2CppMethod(ms[i]);\n      }\n    }\n    return null;\n  };\n  Il2CppClass.prototype.method = function (name, argc) {\n    var m = this.tryMethod(name, argc);\n    if (!m) raise(\"couldn't find method \" + name + (argc >= 0 ? '(' + argc + ')' : '') + ' in class ' + this.fullName);\n    return m;\n  };\n  Il2CppClass.prototype.tryField = function (name) {\n    for (var k = this.handle; ok(k); k = k.add(K.parent).readPointer()) {\n      var fs = fieldsOf(k);\n      for (var i = 0; i < fs.length; i++) if (cstr(fs[i].add(FI.name).readPointer()) === name) return new Il2CppField(fs[i]);\n    }\n    return null;\n  };\n  Il2CppClass.prototype.field = function (name) {\n    var f = this.tryField(name); if (!f) raise(\"couldn't find field \" + name + ' in class ' + this.fullName); return f;\n  };\n  Il2CppClass.prototype.tryNested = function (name) { var a = this.nestedClasses; for (var i = 0; i < a.length; i++) if (a[i].name === name) return a[i]; return null; };\n  Il2CppClass.prototype.nested = function (name) { var c = this.tryNested(name); if (!c) raise(\"couldn't find nested class \" + name + ' in ' + this.fullName); return c; };\n  Il2CppClass.prototype.inflate = function () {\n    var args = Array.prototype.slice.call(arguments);\n    var t = F.rtMakeGen(this.type.object, typeArray(args), NULL);\n    if (!ok(t)) raise('cannot inflate ' + this.fullName);\n    return new Il2CppClass(klassOfType(t.add(0x10).readPointer()));\n  };\n  Il2CppClass.prototype.alloc = function () {                // object without running a constructor (il2cpp_object_new)\n    var o = F.uninit(this.type.object, NULL);\n    if (!ok(o)) raise('cannot allocate ' + this.fullName);\n    return new Il2CppObject(o);\n  };\n  Il2CppClass.prototype.new = function () { var o = this.alloc(); var c = this.tryMethod('.ctor', 0); if (c) c.bind(o).invoke(); return o; };\n  Il2CppClass.prototype.initialize = function () {           // run the static constructor (reading a static field does it)\n    if (ok(this.staticFieldsData)) return this;\n    var fs = fieldsOf(this.handle);\n    for (var i = 0; i < fs.length; i++) {\n      var t = fs[i].add(FI.type).readPointer(), attrs = tbits(t) & 0xffff;\n      if ((attrs & 0x10) && !(attrs & 0x40)) { var rf = F.fFromHandle(fs[i], NULL); if (ok(rf)) F.fGetValue(rf, NULL, NULL); break; }\n    }\n    return this;\n  };\n  Il2CppClass.prototype.isSubclassOf = function (other, includeInterfaces) {\n    var o = H(other);\n    for (var k = this.handle.add(K.parent).readPointer(); ok(k); k = k.add(K.parent).readPointer()) if (k.equals(o)) return true;\n    if (includeInterfaces) {\n      for (var c = this; c; c = c.parent) { var ifs = c.interfaces; for (var i = 0; i < ifs.length; i++) if (ifs[i].handle.equals(o) || ifs[i].isSubclassOf(other, true)) return true; }\n    }\n    return false;\n  };\n  Il2CppClass.prototype.isAssignableFrom = function (other) { return this.handle.equals(H(other)) || new Il2CppClass(H(other)).isSubclassOf(this, true); };\n  Il2CppClass.prototype.equals = function (o) { return !!o && this.handle.equals(H(o)); };\n  Il2CppClass.prototype.toString = function () { return 'class ' + this.fullName; };\n\n  // ---------------------------------------------------------------- Il2Cpp.Method\n  var _nfn = {}, _keep = [], _replaced = {};\n  function Il2CppMethod(handle, holder) { if (!ok(handle)) raise('Il2Cpp.Method: null handle'); this.handle = handle; this._holder = holder || null; }\n  Object.defineProperties(Il2CppMethod.prototype, {\n    name: { get: function () { return cstr(this.handle.add(MI.name).readPointer()); } },\n    class: { get: function () { return new Il2CppClass(this.handle.add(MI.klass).readPointer()); } },\n    virtualAddress: { get: function () { return this.handle.add(MI.ptr).readPointer(); } },\n    relativeVirtualAddress: { get: function () { var v = this.virtualAddress; return ok(v) ? v.sub(base) : NULL; } },\n    parameterCount: { get: function () { return this.handle.add(MI.argc).readU8(); } },\n    flags: { get: function () { return this.handle.add(MI.flags).readU16(); } },\n    isStatic: { get: function () { return (this.flags & 0x10) !== 0; } },\n    isGeneric: { get: function () { return (this.handle.add(MI.bits).readU8() & 1) !== 0; } },\n    isInflated: { get: function () { return (this.handle.add(MI.bits).readU8() & 2) !== 0; } },\n    returnType: { get: function () { return new Il2CppType(this.handle.add(MI.ret).readPointer()); } },\n    parameters: { get: function () {\n      var n = this.parameterCount, arr = this.handle.add(MI.params).readPointer(), out = [];\n      for (var i = 0; i < n; i++) out.push({ name: 'arg' + i, position: i, type: new Il2CppType(arr.add(i * 8).readPointer()) });\n      return out;\n    } },\n    object: { get: function () { return F.mFromHandle(this.handle, NULL); } },  // System.Reflection.MethodInfo\n    nativeFunction: { get: function () { return nativeFn(this.handle); } },\n    implementation: {\n      get: function () { return null; },\n      set: function (block) { setImpl(this, block); }\n    }\n  });\n  var _sig = {};\n  function sigOf(mh) {                                        // -> { ret, args, types, isStatic }\n    var key = mh.toString(); if (_sig[key]) return _sig[key];\n    var m = new Il2CppMethod(mh), ps = m.parameters.map(function (p) { return p.type.handle; });\n    var args = ps.map(fridaOf);\n    if (!m.isStatic) args.unshift(P);\n    args.push(P);                                             // trailing MethodInfo*\n    return (_sig[key] = { ret: fridaOf(m.returnType.handle), args: args, types: ps, isStatic: m.isStatic, retType: m.returnType.handle });\n  }\n  function nativeFn(mh, fp) {\n    var key = mh.toString() + (fp ? '@' + fp : '');\n    if (_nfn[key]) return _nfn[key];\n    var s = sigOf(mh), at = fp || mh.add(MI.ptr).readPointer();\n    if (!ok(at)) raise('method ' + new Il2CppMethod(mh).name + ' has no code (abstract/interface, or generic: inflate it)');\n    return (_nfn[key] = new NativeFunction(at, s.ret, s.args));\n  }\n  Il2CppMethod.prototype.bind = function (obj) { return new Il2CppMethod(this.handle, obj); };\n  Il2CppMethod.prototype.invoke = function () {\n    var a = Array.prototype.slice.call(arguments), s = sigOf(this.handle), n = s.types.length;\n    if (a.length !== n) raise(this.name + ' takes ' + n + ' argument(s), got ' + a.length);\n    var mh = this.handle, fp = null, self = null;\n    if (!s.isStatic) {\n      var h = this._holder;\n      if (!h) raise('cannot invoke non-static method ' + this.name + ' without an instance (use .bind(obj) or obj.method())');\n      if (h instanceof Il2CppValueType) self = h.handle;\n      else {\n        self = H(h);\n        if (ok(self) && new Il2CppClass(self.readPointer()).isValueType) self = self.add(OBJ);   // boxed struct: this = data\n        if (!ok(this.virtualAddress) && ok(self)) {          // abstract / interface: take the instance's override\n          var impl = new Il2CppObject(H(h)).class.tryMethod(this.name, n);\n          if (impl && ok(impl.virtualAddress)) { mh = impl.handle; }\n        }\n      }\n    }\n    var args = a.map(function (v, i) { return toNative(v, s.types[i]); });\n    if (!s.isStatic) args.unshift(self || NULL);\n    args.push(mh);\n    var r = nativeFn(mh, fp).apply(null, args);\n    return fromNative(r, s.retType);\n  };\n  Il2CppMethod.prototype.tryOverload = function () {\n    var want = Array.prototype.slice.call(arguments), name = this.name, holder = this._holder;\n    var start = this.class.handle;\n    if (holder && !(holder instanceof Il2CppValueType) && ok(H(holder))) start = H(holder).readPointer();\n    for (var k = start; ok(k); k = k.add(K.parent).readPointer()) {\n      var ms = methodsOf(k);\n      for (var i = 0; i < ms.length; i++) {\n        if (cstr(ms[i].add(MI.name).readPointer()) !== name || ms[i].add(MI.argc).readU8() !== want.length) continue;\n        var m = new Il2CppMethod(ms[i], holder), ps = m.parameters, good = true;\n        for (var j = 0; j < want.length && good; j++) good = typeMatches(ps[j].type, want[j]);\n        if (good) return m;\n      }\n    }\n    return null;\n  };\n  function typeMatches(t, want) {\n    if (want instanceof Il2CppClass) want = want.type.name;\n    var n = t.name, w = String(want);\n    if (n === w) return true;\n    var plain = n.replace(/`\\d+\\[.*$/, '').replace(/\\[\\[.*$/, '');   // List`1[[...]] -> List\n    return plain === w.replace(/<.*$/, '').replace(/`\\d+$/, '');\n  }\n  Il2CppMethod.prototype.overload = function () {\n    var m = this.tryOverload.apply(this, arguments);\n    if (!m) raise(\"couldn't find overloaded method \" + this.name + '(' + Array.prototype.slice.call(arguments).join(', ') + ')');\n    return m;\n  };\n  Il2CppMethod.prototype.inflate = function () {\n    var args = Array.prototype.slice.call(arguments);\n    var rmi = F.mFromHandle(this.handle, NULL);\n    if (!ok(rmi)) raise('no reflection object for ' + this.name);\n    var inf = F.makeGenM(rmi, typeArray(args), NULL);\n    if (!ok(inf)) raise('cannot inflate ' + this.name);\n    return new Il2CppMethod(inf.add(0x10).readPointer(), this._holder);   // RuntimeMethodInfo.mhandle\n  };\n  Il2CppMethod.prototype.toString = function () {\n    var ps = this.parameters.map(function (p) { return p.type.name; }).join(', ');\n    return (this.isStatic ? 'static ' : '') + this.returnType.name + ' ' + this.name + '(' + ps + ') 0x' + this.relativeVirtualAddress.toString(16);\n  };\n  Il2CppMethod.prototype.equals = function (o) { return !!o && this.handle.equals(H(o)); };\n  Il2CppMethod.prototype.revert = function () {\n    var at = this.virtualAddress, k = at.toString();\n    if (_replaced[k]) { Interceptor.revert(at); delete _replaced[k]; Interceptor.flush(); }\n  };\n  function setImpl(m, block) {\n    var at = m.virtualAddress, key = at.toString();\n    if (!ok(at)) raise('cannot replace ' + m.name + ': no code (abstract/generic)');\n    if (block === null || block === undefined) { m.revert(); return; }\n    if (_replaced[key]) { Interceptor.revert(at); Interceptor.flush(); }\n    var s = sigOf(m.handle), cls0 = m.class;\n    var cb = new NativeCallback(function () {\n      var raw = Array.prototype.slice.call(arguments), self, args;\n      if (s.isStatic) { self = cls0; args = raw.slice(0, s.types.length); }\n      else {\n        self = cls0.isValueType ? new Il2CppValueType(raw[0], cls0.type) : new Il2CppObject(raw[0]);\n        args = raw.slice(1, 1 + s.types.length);\n      }\n      var wrapped = args.map(function (v, i) { return fromNative(v, s.types[i]); });\n      var r;\n      try { r = block.apply(self, wrapped); }\n      catch (e) { say('! ' + m.class.name + '.' + m.name + ' implementation: ' + (e.stack || e)); r = undefined; }\n      if (s.ret === 'void') return;\n      if (r === undefined || r === null) return Array.isArray(s.ret) ? structToArray(Memory.alloc(64), klassOfType(s.retType)) : (s.ret === P ? NULL : 0);\n      return toNative(r, s.retType);\n    }, s.ret, s.args);\n    _keep.push(cb);\n    (globalThis.HOOK || Interceptor).replace(at, cb);\n    _replaced[key] = true;\n  }\n\n  // ---------------------------------------------------------------- Il2Cpp.Field\n  function Il2CppField(fi, holder) { this.handle = fi; this._holder = holder || null; }\n  Object.defineProperties(Il2CppField.prototype, {\n    name: { get: function () { return cstr(this.handle.add(FI.name).readPointer()); } },\n    type: { get: function () { return new Il2CppType(this.handle.add(FI.type).readPointer()); } },\n    class: { get: function () { return new Il2CppClass(this.handle.add(FI.parent).readPointer()); } },\n    offset: { get: function () { return this.handle.add(FI.offset).readS32(); } },\n    flags: { get: function () { return tbits(this.handle.add(FI.type).readPointer()) & 0xffff; } },\n    isStatic: { get: function () { return (this.flags & 0x10) !== 0; } },\n    isLiteral: { get: function () { return (this.flags & 0x40) !== 0; } },\n    isThreadStatic: { get: function () { return this.offset === -1; } },\n    address: { get: function () {\n      if (this.isLiteral) raise('field ' + this.name + ' is a const: take its value from dump.cs');\n      if (this.isThreadStatic) raise('thread-static field ' + this.name + ' is not supported');\n      if (this.isStatic) {\n        var c = this.class, sf = c.staticFieldsData;\n        if (!ok(sf)) { c.initialize(); sf = c.staticFieldsData; }\n        if (!ok(sf)) raise('static fields of ' + c.fullName + ' not ready');\n        return sf.add(this.offset);\n      }\n      var h = this._holder;\n      if (!h) raise('cannot access instance field ' + this.name + ' without an instance (use obj.field())');\n      if (h instanceof Il2CppValueType) return h.handle.add(this.offset - OBJ);\n      return H(h).add(this.offset);\n    } },\n    value: {\n      get: function () { return readAt(this.address, this.type.handle); },\n      set: function (v) { writeAt(this.address, this.type.handle, v); }\n    }\n  });\n  Il2CppField.prototype.bind = function (obj) { return new Il2CppField(this.handle, obj); };\n  Il2CppField.prototype.toString = function () { return (this.isStatic ? 'static ' : '') + this.type.name + ' ' + this.name + ' // 0x' + this.offset.toString(16); };\n\n  // ---------------------------------------------------------------- Il2Cpp.Object / String / Array / ValueType\n  function Il2CppObject(handle, view) { this.handle = handle || NULL; this._view = view || null; }\n  Object.defineProperties(Il2CppObject.prototype, {\n    class: { get: function () { return this._view || new Il2CppClass(this.handle.readPointer()); } },\n    base: { get: function () { var p = this.class.parent; if (!p) raise('no base class'); return new Il2CppObject(this.handle, p); } },\n    size: { get: function () { return this.class.instanceSize; } }\n  });\n  Il2CppObject.prototype.isNull = function () { return !ok(this.handle); };\n  Il2CppObject.prototype.equals = function (o) { return !!o && this.handle.equals(H(o)); };\n  Il2CppObject.prototype.tryMethod = function (name, argc) { var m = this.class.tryMethod(name, argc); return m ? m.bind(this) : null; };\n  Il2CppObject.prototype.method = function (name, argc) { return this.class.method(name, argc).bind(this); };\n  Il2CppObject.prototype.tryField = function (name) { var f = this.class.tryField(name); return f ? (f.isStatic ? f : f.bind(this)) : null; };\n  Il2CppObject.prototype.field = function (name) { var f = this.class.field(name); return f.isStatic ? f : f.bind(this); };\n  Il2CppObject.prototype.unbox = function () { return new Il2CppValueType(this.handle.add(OBJ), this.class.type); };\n  Il2CppObject.prototype.ref = function (pin) { return new Il2CppGCHandle(this.handle, pin); };\n  Il2CppObject.prototype.toString = function () {\n    if (this.isNull()) return 'null';\n    try { var s = this.class.method('ToString', 0).bind(this).invoke(); return s.content; } catch (e) { return '[' + this.class.fullName + ' ' + this.handle + ']'; }\n  };\n\n  function Il2CppString(handle) { Il2CppObject.call(this, handle); }\n  Il2CppString.prototype = Object.create(Il2CppObject.prototype); Il2CppString.prototype.constructor = Il2CppString;\n  Object.defineProperties(Il2CppString.prototype, {\n    content: {\n      get: function () { return jstr(this.handle); },\n      set: function (v) {                                    // in place, same length only (strings are immutable)\n        if (v.length !== this.length) raise('Il2Cpp.String.content: can only overwrite with the same length');\n        this.handle.add(STR_CHARS).writeUtf16String(v);\n      }\n    },\n    length: { get: function () { return this.isNull() ? 0 : this.handle.add(STR_LEN).readS32(); } },\n    object: { get: function () { return new Il2CppObject(this.handle); } }\n  });\n  Il2CppString.prototype.toString = function () { return this.isNull() ? 'null' : JSON.stringify(this.content); };\n\n  function Il2CppArray(handle) { Il2CppObject.call(this, handle); }\n  Il2CppArray.prototype = Object.create(Il2CppObject.prototype); Il2CppArray.prototype.constructor = Il2CppArray;\n  Object.defineProperties(Il2CppArray.prototype, {\n    length: { get: function () { return this.isNull() ? 0 : arrLen(this.handle); } },\n    elementType: { get: function () { return this.class.elementClass.type; } },\n    elementSize: { get: function () { return this.class.arrayElementSize; } },\n    object: { get: function () { return new Il2CppObject(this.handle); } },\n    elements: { get: function () { var o = []; for (var i = 0, n = this.length; i < n; i++) o.push(this.get(i)); return o; } }\n  });\n  Il2CppArray.prototype._at = function (i) { if (i < 0 || i >= this.length) raise('index ' + i + ' out of bounds (' + this.length + ')'); return this.handle.add(ARR_DATA + i * this.elementSize); };\n  Il2CppArray.prototype.get = function (i) { return readAt(this._at(i), this.elementType.handle); };\n  Il2CppArray.prototype.set = function (i, v) { writeAt(this._at(i), this.elementType.handle, v); };\n  Il2CppArray.prototype.toString = function () { return '[' + this.elements.map(String).join(', ') + ']'; };\n  Il2CppArray.prototype[Symbol.iterator] = function () { var i = 0, me = this; return { next: function () { return i < me.length ? { value: me.get(i++), done: false } : { done: true }; } }; };\n\n  function Il2CppValueType(handle, type) { this.handle = handle; this.type = type; }\n  Object.defineProperties(Il2CppValueType.prototype, { class: { get: function () { return this.type.class; } } });\n  Il2CppValueType.prototype.tryField = function (name) { var f = this.class.tryField(name); return f ? (f.isStatic ? f : f.bind(this)) : null; };\n  Il2CppValueType.prototype.field = function (name) { var f = this.class.field(name); return f.isStatic ? f : f.bind(this); };\n  Il2CppValueType.prototype.tryMethod = function (name, argc) { var m = this.class.tryMethod(name, argc); return m ? m.bind(this) : null; };\n  Il2CppValueType.prototype.method = function (name, argc) { return this.class.method(name, argc).bind(this); };\n  Il2CppValueType.prototype.box = function () {\n    var c = this.class, o = F.uninit(c.type.object, NULL);\n    Memory.copy(o.add(OBJ), this.handle, c.valueTypeSize);\n    return new Il2CppObject(o);\n  };\n  Il2CppValueType.prototype.isNull = function () { return !ok(this.handle); };\n  Il2CppValueType.prototype.toString = function () {\n    var me = this;\n    try { return this.class.fullName + ' {' + instFields(this.class.handle).map(function (f) { return f.name + ': ' + f.bind(me).value; }).join(', ') + '}'; }\n    catch (e) { return '[' + this.class.fullName + ']'; }\n  };\n\n  function Il2CppGCHandle(obj, pin) {\n    this._cell = Memory.alloc(8);\n    this._cell.writePointer(F.gcAlloc(obj, pin ? 3 : 2, NULL));  // GCHandleType Normal=2, Pinned=3\n    this.handle = this._cell.readPointer();\n  }\n  Object.defineProperties(Il2CppGCHandle.prototype, { target: { get: function () { var t = F.gcTarget(this._cell, NULL); return ok(t) ? wrapObj(t) : null; } } });\n  Il2CppGCHandle.prototype.free = function () { if (ok(this._cell.readPointer())) { F.gcFree(this._cell, NULL); this._cell.writePointer(NULL); } };\n\n  // ---------------------------------------------------------------- domain / assemblies / images\n  var _cls = {};\n  function Il2CppImage(name) { this.name = /\\.dll$/.test(name) ? name : name + '.dll'; }\n  Object.defineProperties(Il2CppImage.prototype, {\n    assembly: { get: function () { return new Il2CppAssembly(this.name.replace(/\\.dll$/, '')); } },\n    classes: { get: function () {\n      var a = F.asmLoad(mstr(this.name.replace(/\\.dll$/, '')), NULL); if (!ok(a)) return [];\n      var ts = F.asmTypes(a, NULL), out = [];\n      for (var i = 0, n = ok(ts) ? arrLen(ts) : 0; i < n; i++) {\n        var t = arrAt(ts, i); if (!ok(t)) continue;\n        var k = klassOfType(t.add(0x10).readPointer()); if (ok(k)) out.push(new Il2CppClass(k));\n      }\n      return out;\n    } },\n    classCount: { get: function () { return this.classes.length; } }\n  });\n  Il2CppImage.prototype.tryClass = function (name) {\n    var asm = this.name.replace(/\\.dll$/, ''), key = asm + '|' + name;\n    if (_cls[key]) return new Il2CppClass(_cls[key]);\n    var t = sysTypeOf(name + ', ' + asm);\n    if (!ok(t) && name.indexOf('.') > 0) {                    // \"Ns.Outer.Inner\" -> try nested forms\n      var parts = name.split('.');\n      for (var i = parts.length - 1; i > 0 && !ok(t); i--) t = sysTypeOf(parts.slice(0, i).join('.') + '+' + parts.slice(i).join('+') + ', ' + asm);\n    }\n    if (!ok(t)) return null;\n    var k = klassOfType(t.add(0x10).readPointer());\n    if (!ok(k)) return null;\n    _cls[key] = k;\n    return new Il2CppClass(k);\n  };\n  Il2CppImage.prototype.class = function (name) { var c = this.tryClass(name); if (!c) raise(\"couldn't find class \" + name + ' in assembly ' + this.name); return c; };\n  function Il2CppAssembly(name) { this.name = name; }\n  Object.defineProperties(Il2CppAssembly.prototype, {\n    image: { get: function () { return new Il2CppImage(this.name); } },\n    object: { get: function () { return F.asmLoad(mstr(this.name), NULL); } }\n  });\n  var domain = {\n    tryAssembly: function (name) { var a = F.asmLoad(mstr(name), NULL); return ok(a) ? new Il2CppAssembly(name) : null; },\n    assembly: function (name) { return new Il2CppAssembly(name); },   // lazy: classes are looked up by name on first use\n    get assemblies() {\n      var arr = F.assemblies(F.curDomain(NULL), NULL), out = [];\n      for (var i = 0, n = ok(arr) ? arrLen(arr) : 0; i < n; i++) {\n        var fn = jstr(F.asmFullName(arrAt(arr, i), NULL)); if (fn) out.push(new Il2CppAssembly(fn.split(',')[0]));\n      }\n      return out;\n    }\n  };\n\n  // ---------------------------------------------------------------- Il2Cpp\n  function onMainP(block) {\n    return new Promise(function (resolve, reject) {\n      R.onMain(function () { try { resolve(block()); } catch (e) { say('! perform: ' + (e.stack || e)); reject(e); } });\n    });\n  }\n  var Il2Cpp = {\n    __ffec: true,\n    module: mod,\n    unityVersion: '2021.3.58f1',\n    exports: {},                                              // the C API is stripped on iOS\n    domain: domain,\n    get corlib() { return new Il2CppImage('mscorlib'); },\n    perform: function (block) { return onMainP(block); },\n    mainThread: { schedule: function (block) { return onMainP(block); } },\n    string: function (s) { return new Il2CppString(mstr(s)); },\n    array: function (klass, lengthOrElements) {\n      var els = Array.isArray(lengthOrElements) ? lengthOrElements : null, n = els ? els.length : lengthOrElements;\n      var a = new Il2CppArray(F.arrNew(klass.type.object, n, NULL));\n      if (els) els.forEach(function (v, i) { a.set(i, v); });\n      return a;\n    },\n    delegate: function (klass, block) {                       // a game delegate whose Invoke runs block (wrapped args)\n      var inv = klass.method('Invoke'), s = sigOf(inv.handle);\n      var sig = { ret: s.ret, args: s.args.slice(1, 1 + s.types.length) };\n      return new Il2CppObject(R.delegate(klass.type.object, function () {\n        var a = Array.prototype.slice.call(arguments).map(function (v, i) { return fromNative(v, s.types[i]); });\n        var r = block.apply(null, a);\n        return s.ret === 'void' ? undefined : toNative(r, s.retType);\n      }, sig));\n    },\n    Object: Il2CppObject, String: Il2CppString, Array: Il2CppArray, ValueType: Il2CppValueType,\n    Class: Il2CppClass, Method: Il2CppMethod, Field: Il2CppField, Type: Il2CppType,\n    Image: Il2CppImage, Assembly: Il2CppAssembly, GCHandle: Il2CppGCHandle,\n    _internal: { klassOfType: klassOfType, fridaOf: fridaOf, mstr: mstr, jstr: jstr, K: K, MI: MI, FI: FI }\n  };\n  Il2Cpp.Type.Enum = T;\n  globalThis.Il2Cpp = Il2Cpp;\n  say('ready - frida-il2cpp-bridge API on iOS (globalThis.Il2Cpp)');\n})();\n", LAZY = "/* gcskip - iOS port of Reunion's PC mod ffec-fast-scene-changes.js (Jabro, 09-28 / 10-04), through ffec-bridge.js.\n * Skip the game's extra GC.Collect() when Unity's own Resources.UnloadUnusedAssets ran < 2 s earlier (that unload already\n * does a full collection). PC trace: every scene change does unload -> GC.Collect 0.65-0.9 s later, blocking 94-254 ms;\n * any other GC.Collect still runs. Off with \"gcskip\": false in Documents/ffec/ffec-features.json (or the live switch).\n * Changed from the PC file only where iOS differs: paths/logging, the live switch, HOOK.replace (Interceptor.replaceFast\n * isn't wrapped by the prelude's hook guard); the original GC.Collect is called through a NativeFunction on its address,\n * which Frida routes to the original code from inside the replacement. The bridge logic is the PC file's, unchanged. */\n(function gcskip() {\n  if (!globalThis.Il2Cpp || !globalThis.Il2Cpp.__ffec) { setTimeout(gcskip, 1000); return; }\n  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }\n  var FF = getenv('HOME') + '/Documents/ffec/ffec-features.json';\n  function glog(s) { try { send('[fast-scene-changes] ' + s); } catch (e) {} }\n  var on = true, readAt = 0;\n  function enabled() {\n    var t = Date.now(); if (t - readAt < 1000) return on; readAt = t;\n    try { var j = JSON.parse(File.readAllText(FF).replace(/^\ufeff/, '')); on = j.gcskip !== false; } catch (e) { on = true; }\n    return on;\n  }\n  var prevOnFlag = globalThis.ffecOnFlag;\n  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (k === 'gcskip') { on = v !== false; readAt = Date.now(); } };\n\n  Il2Cpp.perform(function () {\n    try {\n      var core = Il2Cpp.domain.assembly('UnityEngine.CoreModule').image;\n      var unload = core.class('UnityEngine.Resources').method('UnloadUnusedAssets');\n      var lastUnload = 0;\n      HOOK.attach(unload.virtualAddress, { onEnter: function () { lastUnload = Date.now(); } });\n      var collect = Il2Cpp.domain.assembly('mscorlib').image.class('System.GC').methods.find(function (m) { return m.name === 'Collect' && m.parameterCount === 0; });\n      if (!collect || collect.virtualAddress.isNull()) throw new Error('GC.Collect() not found');\n      var orig = new NativeFunction(collect.virtualAddress, 'void', ['pointer']), skipped = 0;\n      var repl = new NativeCallback(function (mi) {\n        var last = Math.max(lastUnload, globalThis.__ffecUnloadAsked || 0), dt = Date.now() - last;\n        if (last && dt < 2000 && enabled()) { skipped++; glog('skipped GC.Collect ' + dt + ' ms after UnloadUnusedAssets (#' + skipped + ')'); return; }\n        orig(mi);\n      }, 'void', ['pointer']);\n      globalThis.__ffecGcskipKeep = repl;\n      HOOK.replace(collect.virtualAddress, repl);\n      glog('ready (on=' + enabled() + ', GC.Collect at UF+0x' + collect.relativeVirtualAddress.toString(16) + ')');\n    } catch (e) { glog('NOT installed: ' + e); }\n  });\n})();\n\n/* iOS ports of Reunion's PC mods (Jabro's reunion-mods/, game 4.0.0 on PC), through ffec-bridge.js (globalThis.Il2Cpp).\n * Each section keeps the PC mod's logic and switch name; only what iOS needs changed: names instead of PC addresses\n * (resolved through the bridge, so a game update doesn't break them), Documents/ffec paths, send() logging, HOOK instead\n * of Interceptor, and no PC-only checks (hosts file, x64 byte checks). Switches: ffec-features.json or the live switch\n * (globalThis.ffecOnFlag), same keys as PC.\n * Not ported: short-stage-cards (owner-only on PC: the launcher strips cardheight).\n * Also not ported: skip-logos - on iOS the mods load ~12 s after launch (after the monitor freeze), usually after the logos.\n *   plain-asset-list - tried 11-25: with the asset list saved plain, an update's new asset never finished loading\n *   (black screen after the title, one crash at start); iOS has no launcher tidying that file as PC's does.\n *   homeloop   - no-wallpaper-flash   one home wallpaper: no fade through black every ~9 s\n *   fastsave   - no-save-freeze       the ~3 s freeze after some server replies (NEW-mark save written once, not per battle)\n *   drawlist   - victory-draws        a tap in the Victory Draw list opens the draw that was tapped (after scrolling)\n *   steadytabs - steady-tabs          event stage cards stay on the tab you picked (off by default)\n *   guildtabs  - fast-guild-records   Guild Records' Guild / Individual switch without the ~340 ms freeze\n *   bonustabs  - event-bonus-tabs     Party screen: no tab per open event; a card fight shows its own event's tab\n *   exchangemax - exchange-9999       the exchange quantity picker goes to 9,999 instead of 999\n *   eventseen  - skip-card-intros     Reunion's cards (9890..9999) open without their first-time intro (off: owner-only on PC)\n *   makoheader - mako-gem-header      Mako Gem Exchange's header shows the open tab's own gems\n *   synthpages - synthesis-pages      Synthesis cards keep their orb; page 2 no longer shows \"--\" cards\n *   tutorialskip - close-tutorials    picture tutorials close by themselves (off by default, as on PC)\n *   exshadow   - text-shadows         soft shadow under text on Exchange tiles, the shop window and the Menu\n *   menuclean  - text-shadows         Menu: the Season Pass button hidden\n *   lbkeep     - keep-ally-limit      an ally skill's Limit gauge gain isn't lost when the receiver is mid-action\n */\n(function reunionPc() {\n  if (!globalThis.Il2Cpp || !globalThis.Il2Cpp.__ffec) { setTimeout(reunionPc, 1000); return; }\n  var I = globalThis.Il2Cpp;\n  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }\n  var FF = getenv('HOME') + '/Documents/ffec/ffec-features.json';\n  var LG = getenv('HOME') + '/Documents/ffec/ffec-reunionpc.log';\n  function flog(s) { try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\\n'); f.close(); } catch (e) {} }\n  function logger(tag) { var n = 0; return function (s) { if (n++ > 200) return; try { send('[' + tag + '] ' + s); } catch (e) {} flog('[' + tag + '] ' + s); }; }\n  var T = function (s) { flog('  . ' + s); };   // 11-25 step trace (written at once, so a hang shows where it stopped)\n  var ON = {}, readAt = 0, DEF = { homeloop: true, fastsave: true, drawlist: true, steadytabs: false, guildtabs: true, bonustabs: true, lbkeep: true, exchangemax: true, eventseen: false, makoheader: true, synthpages: true, tutorialskip: false, exshadow: true, menuclean: true, noticesnew: true, enemy: true, unlockskip: false, drawmovieskip: false, battleautoskip: false, intro: false, stampskip: false, introautotap: false, menuspeed: false };\n  function on(k) {\n    var t = Date.now();\n    if (t - readAt > 1000) {\n      readAt = t;\n      var j = {}; try { j = JSON.parse(File.readAllText(FF).replace(/^\ufeff/, '')); } catch (e) {}\n      for (var key in DEF) ON[key] = (j[key] === undefined) ? DEF[key] : j[key] !== false;\n    }\n    return ON[k];\n  }\n  var prevOnFlag = globalThis.ffecOnFlag;\n  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (k in DEF) { on(k); ON[k] = v !== false; readAt = Date.now(); } };\n\n  flog('=== loaded ' + new Date().toISOString());\n  I.perform(function () {\n    T('perform: bridge built, on main');\n    var ACS = I.domain.assembly('Assembly-CSharp').image, CORE = I.domain.assembly('UnityEngine.CoreModule').image;\n\n    // ============ no-wallpaper-flash (ffec-no-wallpaper-flash.js, 10-05 / #1264 11-11): with ONE home wallpaper,\n    // StartLoopPlay still switches to \"the next\" movie (the same one) every ~9 s through HomeBackgroundSwitcher.SwitchMovie,\n    // which fades through black. Skip a switch to the movie already showing - only when the controller holds exactly one\n    // wallpaper (HomeBackgroundController.Setup: _movieModels.Count == 1); with several, every switch goes through.\n    (function () {\n      var log = logger('no-wallpaper-flash');\n      try {\n        var single = null, slogs = 0;\n        try {\n          var C = ACS.class('Command.OutGame.HomeBackground.HomeBackgroundController');\n          var setup = C.methods.find(function (m) { return m.name === 'Setup' && m.parameterCount === 4; }) || C.method('Setup');\n          HOOK.attach(setup.virtualAddress, {\n            onEnter: function (a) { this.self = a[0]; },\n            onLeave: function () {\n              try {\n                var l = new I.Object(this.self).field('_movieModels').value;\n                single = l.isNull() ? null : l.method('get_Count').invoke() === 1;\n              } catch (e) { single = null; if (slogs++ < 3) log('wallpaper count not read: ' + e); return; }\n              if (slogs++ < 6) log('home wallpapers: ' + (single === null ? 'none' : single ? 'one' : 'several'));\n            }\n          });\n        } catch (e) { log('no wallpaper count (same-movie switches all go through): ' + e); }\n        var K = ACS.class('Command.OutGame.Home.HomeBackgroundSwitcher'), last = null, logs = 0;\n        K.method('SwitchMovie', 3).implementation = function (path, sprite, cb) {\n          var p = path && !path.isNull() ? path.content : null;\n          if (on('homeloop') && single === true && p && p === last) { if (logs++ < 3) log('same movie again (' + p + ') - kept playing, no switch'); return; }\n          last = p;\n          return this.method('SwitchMovie', 3).invoke(path, sprite, cb);\n        };\n        log('ready (on=' + on('homeloop') + ')');\n      } catch (e) { log('NOT installed: ' + e); }\n    })();\n\n    // ============ no-save-freeze (ffec-no-save-freeze.js, 10-03): MultiAreaBattleNewArrivalSaveUpdater.\n    // UpdateIsNewParameter walks every co-op battle and, for each cleared one, calls NewArrivalSaveParameter.RemoveIsNew(\n    // category, id, withSave: TRUE), which re-encrypts and writes the whole NEW-badge save file every time. PC patched that\n    // call site's x64 byte; here the same is done by hook: inside the loop RemoveIsNew gets withSave = false, and after the\n    // loop the file is written once, only if something changed (SaveIfDirty; RemoveIsNew sets _isDirty when it removes).\n    (function () {\n      var log = logger('no-save-freeze');\n      try {\n        var U = ACS.class('Command.Save.MultiAreaBattleNewArrivalSaveUpdater'), NP = ACS.class('Command.Save.NewArrivalSaveParameter');\n        var loop = U.method('UpdateIsNewParameter', 1), getOrCreate = NP.method('GetOrCreate', 0);\n        var remove = NP.methods.find(function (m) { return m.name === 'RemoveIsNew' && m.parameterCount === 3; });\n        var inLoop = {}, saves = 0, runs = 0, held = 0;\n        HOOK.attach(remove.virtualAddress, { onEnter: function (a) {     // x0 this, w1 category, x2 id, w3 withSave\n          if (inLoop[this.threadId] && (a[3].toUInt32() & 0xff)) { a[3] = ptr(0); held++; }\n        } });\n        HOOK.attach(loop.virtualAddress, {\n          onEnter: function () { this.go = on('fastsave'); if (this.go) { inLoop[this.threadId] = true; held = 0; } },\n          onLeave: function () {\n            if (!this.go) return;\n            delete inLoop[this.threadId];\n            try {\n              var p = getOrCreate.invoke(); if (p.isNull()) return;\n              var dirty = p.field('_isDirty').value;\n              if (dirty) { p.method('SaveIfDirty', 0).invoke(); saves++; }\n              if (runs++ < 5) log('loop done: ' + held + ' per-battle save(s) held back, ' + (dirty ? 'changed - saved once' : 'nothing changed - no save') + ' (' + saves + ' saves so far)');\n            } catch (e) { log('save after loop failed: ' + e); }\n          }\n        });\n        log('ready (on=' + on('fastsave') + ')');\n      } catch (e) { log('NOT installed: ' + e); }\n    })();\n\n    // ============ victory-draws (ffec-victory-draws.js, 10-19): the Victory Draw list (BoxGachaModalPresenter, one\n    // InfiniteScroller) builds only the buttons on screen and reuses them while scrolling, but a tap is turned into a\n    // draw number by the button's place in its ToggleButtonGroup - so after a scroll a tap opened the wrong draw. When the\n    // list asks how many draws there are (its IInfiniteScroller.GetNumberOfCells, before it builds buttons), its scroller\n    // gets a 1,000,000 px look-ahead both ways and looping off: one button per draw, in draw order, never reused.\n    // (PC also required its own server via the hosts file; the change is harmless with any number of draws.)\n    (function () {\n      var log = logger('victory-draws');\n      try {\n        var BG = ACS.class('Command.OutGame.Event.BoxGachaModalPresenter');\n        var fn = BG.methods.find(function (m) { return /GetNumberOfCells$/.test(m.name); });\n        if (!fn) throw new Error('GetNumberOfCells not found');\n        var said = 0;\n        HOOK.attach(fn.virtualAddress, { onEnter: function (a) {\n          if (!on('drawlist') || a[1].isNull()) return;\n          try {\n            var sc = new I.Object(a[1]), lb = sc.field('_lookAheadBefore'), la = sc.field('_lookAheadAfter'), lp = sc.tryField('_loop');\n            if (said++ < 3) log('list opened: look-ahead was ' + lb.value + ' / ' + la.value + (lp ? ', loop ' + lp.value : ''));\n            lb.value = 1000000; la.value = 1000000; if (lp) lp.value = false;\n          } catch (e) { log('write failed: ' + e); }\n        } });\n        log('ready (on=' + on('drawlist') + ')');\n      } catch (e) { log('NOT installed: ' + e); }\n    })();\n    // ============ steady-tabs (ffec-steady-tabs.js, 10-27, after Ed's): stage cards on the event screens flip between\n    // \"Rewards\" and \"Battle Effects\" every 5 s until a tab is tapped. The flip is a timer: StartModelUpdateTimerAsync waits\n    // _cellDisplayAutoChangeSec (5.0) then flips, which re-arms it; a tap cancels it. On entry that wait becomes 1e7 s, so\n    // the first wait never ends; leaving the screen cancels it as before. Off by default (as on PC).\n    // iOS: the presenter classes are named (dump.cs: the four EventAreaScreenPresenterBase<> subclasses + the story one)\n    // instead of scanning every class; the shared generic timer code is found through a subclass's parent. ARM64 returns\n    // the UniTask in x0/x1, so `this` is a[0] (PC checked the first two arguments; kept, it costs nothing).\n    (function () {\n      var log = logger('steady-tabs');\n      try {\n        var off = {}, addrs = {}, WAIT = 1e7, stopped = 0;\n        function note(c) { var f = c.tryField('_cellDisplayAutoChangeSec'); if (f) off[c.handle.toString()] = f.offset; }\n        ['EventAreaScreenBossPresenter', 'EventAreaScreenIdlingPresenter', 'EventAreaScreenStoryPresenter', 'EventAreaTrialScreenPresenter'].forEach(function (n) {\n          try {\n            var c = ACS.tryClass('Command.OutGame.Event.' + n) || ACS.tryClass(n); if (!c) { log('no class ' + n); return; }\n            var p = c.parent; note(c); note(p);\n            var m = p.tryMethod('StartModelUpdateTimerAsync', 1);\n            if (m && !m.virtualAddress.isNull()) addrs[m.virtualAddress.toString()] = p.name;\n          } catch (e) { log(n + ': ' + e); }\n        });\n        var story = ACS.class('Command.OutGame.Event.EventAreaStoryToCategoryScreenPresenter'); note(story);\n        var sm = story.method('StartModelUpdateTimerAsync', 1);\n        if (!sm.virtualAddress.isNull()) addrs[sm.virtualAddress.toString()] = story.name;\n        Object.keys(addrs).forEach(function (a) {\n          HOOK.attach(ptr(a), { onEnter: function (args) {\n            if (!on('steadytabs')) return;\n            for (var i = 0; i < 2; i++) {\n              try {\n                var o = args[i]; if (o.isNull()) continue;\n                var k = off[o.readPointer().toString()]; if (k === undefined) continue;\n                o.add(k).writeFloat(WAIT);\n                if (stopped++ < 5) log('card flipping stopped (' + addrs[a] + ')');\n                return;\n              } catch (e) {}\n            }\n          } });\n        });\n        log('ready (on=' + on('steadytabs') + '): ' + Object.keys(addrs).length + ' timer method(s), ' + Object.keys(off).length + ' presenter class(es)');\n      } catch (e) { log('NOT installed: ' + e); }\n    })();\n\n    // ============ fast-guild-records (ffec-fast-guild-records.js, 10-03): Guild Records' Guild / Individual switch\n    // (GuildAchieveSingleContent.<SetEvent>b__5_0) froze ~340 ms: Unity calls LayoutRebuilder.MarkLayoutForRebuild for\n    // every image and text in the page, each walking up the hierarchy. While the switch runs, MarkLayoutForRebuild does\n    // nothing; right after, each page and every layout controller in them is marked once, so the layout still updates.\n    // iOS: PC wrote a `ret` byte into MarkLayoutForRebuild; here a do-nothing replacement is put in for the length of the\n    // switch only (and a safety timer takes it out if the switch never returns).\n    (function () {\n      var log = logger('fast-guild-records');\n      try {\n        var GA = ACS.class('Command.OutGame.Guild.GuildAchieveSingleContent'), sw = GA.method('<SetEvent>b__5_0', 1);\n        var LR = I.domain.assembly('UnityEngine.UI').image.class('UnityEngine.UI.LayoutRebuilder');\n        var MK = LR.method('MarkLayoutForRebuild', 1).virtualAddress, mark = new NativeFunction(MK, 'void', ['pointer', 'pointer']);\n        var ctlType = I.domain.assembly('UnityEngine.UI').image.class('UnityEngine.UI.ILayoutController').type.object;\n        var noop = new NativeCallback(function () {}, 'void', ['pointer', 'pointer']);\n        var gated = false, gatedAt = 0, fails = 0, logs = 0;\n        function gate(g) { if (g === gated) return; if (g) Interceptor.replace(MK, noop); else Interceptor.revert(MK); Interceptor.flush(); gated = g; gatedAt = Date.now(); }\n        setInterval(function () { if (gated && Date.now() - gatedAt > 250) { try { gate(false); log('safety: layout calls restored after a switch that never returned'); } catch (e) {} } }, 100);\n        HOOK.attach(sw.virtualAddress, {\n          onEnter: function (a) {\n            this.self = a[0]; this.go = false;\n            if (!on('guildtabs') || a[0].isNull()) return;\n            try { gate(true); this.go = true; this.t0 = Date.now(); } catch (e) { if (fails++ < 5) log('gate failed: ' + e); }\n          },\n          onLeave: function () {\n            if (!this.go) return;\n            try { gate(false); } catch (e) { log('restore failed: ' + e); }\n            var n = 0;\n            try {\n              var sc = new I.Object(this.self);\n              ['_guildAchieveGuildPage', '_guildAchieveIndividualPage'].forEach(function (f) {\n                var pg = sc.field(f).value; if (pg.isNull()) return;\n                mark(pg.method('get_transform').invoke().handle, NULL); n++;\n                var arr = pg.method('GetComponentsInChildren', 2).overload('System.Type', 'System.Boolean').invoke(ctlType, false);\n                for (var i = 0; i < arr.length; i++) { mark(arr.get(i).method('get_transform').invoke().handle, NULL); n++; }\n              });\n            } catch (e) { if (fails++ < 5) log('re-mark failed: ' + e); }\n            if (logs++ < 5) log('switch ' + (Date.now() - this.t0) + ' ms, ' + n + ' layout parts re-marked');\n          }\n        });\n        log('ready (on=' + on('guildtabs') + ')');\n      } catch (e) { log('NOT installed: ' + e); }\n    })();\n    // ============ event-bonus-tabs (ffec-event-bonus-tabs.js, 10-23 / 10-28): 1) the Home Party button's list of every\n    // open event with bonus gear (EventWork.GetActiveEventsWithBonus) is emptied, so the Party screen stops showing ~37\n    // tabs; only its two Home lambdas' calls (by return address), so the Weapon list keeps its bonus markers. 2) A fight on\n    // one of Reunion's category cards (9902 Seasonal Quests, 9909 Crossovers...) reports the CARD as its event, which has\n    // no bonus gear: in PartySelectScreenPresenterBase`1.ExistsBattleEventBonus the fight's area is looked up in AREA_EVENT\n    // and _battleEventBaseId becomes the real event (the game then adds that one tab itself), back to the card right after\n    // SetEventBaseIds. PC: always on; here switch \"bonustabs\" (on). iOS: lambda ranges = bridge address + size (0x208, dump).\n    (function () {\n      var log = logger('event-bonus-tabs');\n      try {\n        T('bonustabs: EventWork');\n        var mth = I.domain.assembly('Command.Domain').image.class('Command.Work.EventWork').method('GetActiveEventsWithBonus', 1);\n        var ranges = [];\n        try {\n          T('bonustabs: HomeContentParty.<>c'); var hc = ACS.class('Command.OutGame.Home.HomeContentParty').nested('<>c'); T('bonustabs: lambdas');\n          ['<SetEvent>b__11_0', '<SetEvent>b__11_1'].forEach(function (n) { var va = hc.method(n, 1).virtualAddress; if (!va.isNull()) ranges.push([va, va.add(0x208)]); });\n        } catch (e) { log('Home Party lambdas not found (' + e + ')'); }\n        var homeOnly = ranges.length === 2, calls = 0;\n        log(homeOnly ? 'bonus list emptied for the Home Party button only (Weapon list keeps its markers)' : 'Home Party lambdas not found: every caller emptied');\n        T('bonustabs: attach GetActiveEventsWithBonus ' + mth.virtualAddress);\n        HOOK.attach(mth.virtualAddress, { onLeave: function (ret) {\n          if (!on('bonustabs')) return;\n          if (homeOnly) {\n            var ra = this.returnAddress.strip(), hit = false;\n            for (var i = 0; i < ranges.length; i++) if (ra.compare(ranges[i][0]) >= 0 && ra.compare(ranges[i][1]) < 0) hit = true;\n            if (!hit) return;\n          }\n          var n = -1; try { if (!ret.isNull()) n = ret.add(0x18).readS32(); } catch (e) {}\n          ret.replace(ptr(0));\n          if (calls++ < 10) log('event bonus list emptied (game had ' + (n < 0 ? 'none' : n) + ')');\n        } });\n        var AREA_EVENT = {\"9902001\":11004,\"9902002\":3053,\"9902003\":3052,\"9902004\":3050,\"9902005\":3048,\"9902006\":3042,\"9902007\":3041,\"9902008\":3040,\"9902009\":3039,\"9902010\":3038,\"9902011\":3035,\"9902012\":3029,\"9902013\":3028,\"9902014\":3027,\"9902016\":3025,\"9902017\":3020,\"9902018\":3018,\"9902019\":3016,\"9902020\":3015,\"9902021\":3012,\"9902022\":3011,\"9902023\":3004,\"9904010\":3009,\"9904012\":3006,\"9904013\":3004,\"9904014\":3003,\"9909001\":11003,\"9909002\":11002,\"9909003\":11001,\"9909004\":3047,\"9909005\":3037,\"9909006\":3036,\"9909007\":3031,\"9909008\":3030,\"9909009\":3017,\"9909010\":3013,\"9909011\":3003,\"9910007\":3026,\"9910014\":3008};\n        var seen = 0, pending = null;\n        function restore(p, id, why) { try { new I.Object(p).field('_battleEventBaseId').value = int64(id); if (seen < 40) log('event id back to card ' + id + ' (' + why + ')'); } catch (e) { log('restore failed: ' + e); } }\n        function fld(o, names) { for (var i = 0; i < names.length; i++) { var f = o.class.tryField(names[i]); if (f) return o.field(names[i]).value; } return null; }\n        function call(o, names) { for (var i = 0; i < names.length; i++) { var m = o.class.tryMethod(names[i]); if (m) return m.bind(o).invoke(); } throw new Error('no ' + names[0] + ' on ' + o.class.name); }\n        T('bonustabs: ExistsBattleEventBonus');\n        var ebb = ACS.class('Command.OutGame.Party.PartySelectScreenPresenter').parent.method('ExistsBattleEventBonus', 0);\n        T('bonustabs: attach ' + ebb.virtualAddress);\n        HOOK.attach(ebb.virtualAddress, {\n          onEnter: function (a) {\n            this.p = a[0]; this.after = 0;\n            if (a[0].isNull() || !on('bonustabs')) return;\n            try {\n              var o = new I.Object(a[0]), id = Number(o.field('_battleEventBaseId').value);\n              this.before = id;\n              if (id < 9901 || id > 9999) return;\n              var prm = fld(o, ['<ScreenSetupParameter>k__BackingField', '_ScreenSetupParameter_k__BackingField']);\n              if (prm === null || prm.isNull()) { if (seen < 20) log('card ' + id + ': no screen parameter yet'); return; }\n              var info = fld(prm, ['<EventSoloBattleInfo>k__BackingField', '_EventSoloBattleInfo_k__BackingField']);\n              if (info === null || info.isNull()) { if (seen < 20) log('card ' + id + ': ' + prm.class.name + ' has no event fight'); return; }\n              var area = Number(call(info, ['get_EventSoloAreaId', 'Command.Work.IEventSoloBattleInfo.get_EventSoloAreaId']));\n              var ev = AREA_EVENT[String(area)];\n              this.area = area;\n              if (!ev) return;\n              o.field('_battleEventBaseId').value = int64(ev);\n              this.after = ev;\n            } catch (e) { if (seen < 20) log('card lookup failed: ' + e); }\n          },\n          onLeave: function (r) {\n            if (this.after) { if (r.toInt32() & 1) pending = { p: this.p, id: this.before }; else restore(this.p, this.before, 'no bonus'); }\n            if (seen++ >= 20 || this.p.isNull() || this.before === undefined) return;\n            log('party screen: event ' + this.before + (this.area ? ' (card area ' + this.area + ')' : '') + (this.after ? ' -> real event ' + this.after : '') + ' -> own-event bonus ' + (r.toInt32() & 1 ? 'yes' : 'no'));\n          }\n        });\n        T('bonustabs: SetEventBaseIds');\n        HOOK.attach(ACS.class('Command.OutGame.Party.PartySelect').method('SetEventBaseIds', 2).virtualAddress, {\n          onLeave: function () { if (pending) { var q = pending; pending = null; restore(q.p, q.id, 'tab added'); } }\n        });\n        log('ready (on=' + on('bonustabs') + '): ' + Object.keys(AREA_EVENT).length + ' card areas mapped');\n      } catch (e) { log('NOT installed: ' + e); }\n    })();\n\n    // ============ keep-ally-limit (ffec-keep-ally-limit.js, 10-14): an ally skill's \"Limit gauge +N% [All Allies]\"\n    // (SpecialGaugeChangeCommandEntity.OnStart) puts the gain in the receiver's RESERVE (SpecialSkillModel.\n    // AddReserveChargeRate), which the receiver's own action can throw away (ignored action / hit on an already-dead wave):\n    // Tifa mid-swing lost Cloud's +100% while idle Aerith kept it. Fix: that call goes straight into the gauge\n    // (AddChargeRate, same arguments). PC rewrote the x64 call; here AddReserveChargeRate is replaced and, only while an\n    // OnStart runs on this thread, hands the rate to AddChargeRate. (11-25: the float overload - there is also\n    // AddReserveChargeRate(Permil), which .method(name, 1) picked first.) Switch \"lbkeep\" (PC: on with our server).\n    (function () {\n      var log = logger('keep-ally-limit');\n      try {\n        T('lbkeep: SpecialSkillModel');\n        var SSM = ACS.class('Command.Battle.SpecialSkillModel');\n        var RES = SSM.method('AddReserveChargeRate', 1).overload('System.Single').virtualAddress, CHG = SSM.method('AddChargeRate', 1).overload('System.Single').virtualAddress;\n        var onStart = ACS.class('Command.Battle.SpecialGaugeChangeCommandEntity').method('OnStart', 0).virtualAddress;\n        var reserve = new NativeFunction(RES, 'void', ['pointer', 'float', 'pointer']), charge = new NativeFunction(CHG, 'void', ['pointer', 'float', 'pointer']);\n        T('lbkeep: attach OnStart ' + onStart);\n        var inStart = {}, n = 0;\n        HOOK.attach(onStart, { onEnter: function () { inStart[this.threadId] = (inStart[this.threadId] || 0) + 1; },\n                               onLeave: function () { if (--inStart[this.threadId] <= 0) delete inStart[this.threadId]; } });\n        var repl = new NativeCallback(function (self, rate, mi) {\n          if (inStart[Process.getCurrentThreadId()] && on('lbkeep')) {\n            charge(self, rate, NULL);\n            if (n++ < 8) log('ally Limit gain ' + (rate * 100).toFixed(0) + '% straight into the gauge');\n            return;\n          }\n          reserve(self, rate, mi);\n        }, 'void', ['pointer', 'float', 'pointer']);\n        globalThis.__ffecLbkeepKeep = repl;\n        T('lbkeep: replace ' + RES);\n        HOOK.replace(RES, repl);\n        log('ready (on=' + on('lbkeep') + ')');\n      } catch (e) { log('NOT installed: ' + e); }\n    })();\n    // ============ exchange-9999 (ffec-exchange-9999.js, 10-03..10-06): the exchange quantity picker goes to 9,999\n    // instead of 999. PC patched the 999s and digitsCount 3 inside the presenter; on iOS the presenter passes min(stock,\n    // 999) to ShopCheckExchangeModalView.SetupNumericStepper(isActive, setEvent, maxCount, selected, min) (x3 = maxCount),\n    // which calls NumericStepper.Setup with digitsCount 3 on the stack ([sp+4] at entry, disassembly of 0x1b15a14).\n    // A maxCount of exactly 999 becomes 9999 and, during that call only, digitsCount 3 becomes 4. (Differs from PC only\n    // for a limited listing with 999+ left, which shows 9999 - none known.) Switch \"exchangemax\" (PC: on with our server).\n    (function () {\n      var log = logger('exchange-9999');\n      try {\n        T('exchangemax: classes');\n        var view = ACS.class('Command.OutGame.Shop.ShopCheckExchangeModalView').method('SetupNumericStepper', 5).virtualAddress;\n        var step = ACS.class('Command.UI.NumericStepper').method('Setup', 9).virtualAddress;\n        var inView = {}, n = 0;\n        HOOK.attach(view, {\n          onEnter: function (a) {\n            this.on = false;\n            if (!on('exchangemax') || a[3].toInt32() !== 999) return;\n            a[3] = ptr(9999); this.on = true; inView[this.threadId] = true;\n            if (n++ < 10) log('exchange picker max 999 -> 9999');\n          },\n          onLeave: function () { if (this.on) delete inView[this.threadId]; }\n        });\n        T('exchangemax: attach ' + view + ' / ' + step);\n        HOOK.attach(step, { onEnter: function () {\n          if (!inView[this.threadId]) return;\n          var d = this.context.sp.add(4);\n          if (d.readS32() === 3) d.writeS32(4); else if (n < 12) log('digitsCount was ' + d.readS32() + ', left alone');\n        } });\n        log('ready (on=' + on('exchangemax') + ')');\n      } catch (e) { log('NOT installed: ' + e); }\n    })();\n    // ============ skip-card-intros (ffec-skip-card-intros.js, 10-13): Reunion's cards 9890..9999 (Event Stories,\n    // Escalation, ...) are marked as already opened, so their first open plays no intro movie / Event Info sheet. Once per\n    // game start, on OutGameSaveParameter.GetOrCreate's first answer: AddFirstOpenedEventBaseId for each id, then\n    // SaveIfDirty. Switch \"eventseen\" (off by default: on PC it is an owner-only card mod, ff7ec-connect.ps1 Add-CardKeys).\n    (function () {\n      var log = logger('skip-card-intros');\n      try {\n        var osp = ACS.class('Command.Save.OutGameSaveParameter'), done = false;\n        T('eventseen: attach GetOrCreate');\n        HOOK.attach(osp.method('GetOrCreate', 0).virtualAddress, { onLeave: function (r) {\n          if (done || r.isNull()) return;\n          done = true;\n          if (!on('eventseen')) { log('off'); return; }\n          try {\n            var o = new I.Object(r), add = o.method('AddFirstOpenedEventBaseId', 1), n = 0;\n            for (var id = 9890; id <= 9999; id++) if (add.invoke(int64(id))) n++;\n            if (n) o.method('SaveIfDirty', 0).invoke();\n            log(n + ' Reunion cards (9890..9999) newly marked as opened');\n          } catch (e) { log('seed failed: ' + e); }\n        } });\n        log('ready (on=' + on('eventseen') + ')');\n      } catch (e) { log('NOT installed: ' + e); }\n    })();\n\n    // ============ mako-gem-header (ffec-mako-gem-header.js, 10-30): Mako Gem Exchange's header shows the open tab's own\n    // gems. While ShopMultipleContent.RefreshCurrentShop runs on a tab in TABS (_shopId +0x78, same on iOS), its\n    // display-item predicate <>c.<RefreshCurrentShop>b__13_0 answers: the Universal gem and the tab's own gems, nothing\n    // else (Ultimate Weapons / Gem Swap: the Universal only). Switch \"makoheader\" (on).\n    (function () {\n      var log = logger('mako-gem-header');\n      try {\n        var UNIVERSAL = 1000013;\n        var TABS = {\"235001\":[1001047,1001054],\"235002\":[1002036,1002044],\"235003\":[1003040,1003051],\"235004\":[1004036,1004044],\n          \"235005\":[1005041,1005045],\"235006\":[1006032,1006043],\"235007\":[1007032,1007037],\"235008\":[1008025,1008029],\"235009\":[1009025],\n          \"235020\":[1020028,1020041],\"235049\":[1049027,1049042],\"235050\":[1050027],\"235051\":[1051029],\"235052\":[1052032,1052036],\n          \"235056\":[1056025],\"235060\":[1060008],\"235101\":[1000001],\"235103\":[1000003],\"235104\":[1000004],\"235105\":[1000005],\n          \"235106\":[1000006],\"235107\":[1000007],\"235108\":[1000008],\"235110\":[1000009],\"235113\":[1000010],\"235116\":[1000011],\"235121\":[1000012],\n          \"235124\":[],\"235125\":[]};\n        T('makoheader: classes');\n        var smc = ACS.class('Command.OutGame.Shop.ShopMultipleContent');\n        var refresh = smc.method('RefreshCurrentShop', 3).virtualAddress, pred = smc.nested('<>c').method('<RefreshCurrentShop>b__13_0', 1).virtualAddress;\n        var cur = [], fails = 0, n = 0;\n        T('makoheader: attach ' + refresh + ' / ' + pred);\n        HOOK.attach(refresh, { onEnter: function (a) { cur.push(a[0]); }, onLeave: function () { cur.pop(); } });\n        HOOK.attach(pred, {\n          onEnter: function (a) { this.x = a[1]; },\n          onLeave: function (r) {\n            if (!cur.length || !on('makoheader')) return;\n            try {\n              var tab = cur[cur.length - 1].add(0x78).readS64().toString(), own = TABS[tab];\n              if (!own || this.x.isNull()) return;\n              var id = Number(new I.Object(this.x).method('get_ItemId', 0).invoke().toString());\n              var show = id === UNIVERSAL || own.indexOf(id) >= 0;\n              r.replace(ptr(show ? 1 : 0));\n              if (show && n++ < 10) log('tab ' + tab + ': header shows ' + id);\n            } catch (e) { if (fails++ < 5) log('predicate: ' + e); }\n          }\n        });\n        log('ready (on=' + on('makoheader') + ', ' + Object.keys(TABS).length + ' tabs)');\n      } catch (e) { log('NOT installed: ' + e); }\n    })();\n\n    // ============ synthesis-pages (ffec-synthesis-pages.js v6, 10-30 / 11-04): two Synthesis card bugs. 1) After\n    // SynthesisCellPresenter.UpdateData a running / finished card (type 2/3) replays its orb (PlaySynthesisAnimation(true)),\n    // which UpdateData always cancels. 2) Page 2 (slots 6-10, our --craft-max 10) after Claim All + Synthesize All: a card\n    // whose model says Empty while its slot store is running gets Synthesis / Acceptance before it draws (no \"--\" card).\n    // Field reads/writes only before; one game call after. PC: no switch; here \"synthpages\" (on).\n    (function () {\n      var log = logger('synthesis-pages');\n      try {\n        var EMPTY = 1, SYNTHESIS = 2, ACCEPTANCE = 3, replays = 0, fixes = 0;\n        function rpValue(rp) { return rp.handle.add(rp.field('value').offset); }\n        T('synthpages: classes');\n        var cell = ACS.class('Command.OutGame.Synthesis.SynthesisCellPresenter');\n        HOOK.attach(cell.method('UpdateData', 3).virtualAddress, {\n          onEnter: function (a) {\n            this.c = a[0];\n            if (!on('synthpages')) { this.c = NULL; return; }\n            try {\n              if (a[1].isNull()) return;\n              var m = new I.Object(a[1]);\n              var vt = m.field('<SynthesisViewType>k__BackingField').value;\n              if (!vt || vt.isNull()) return;\n              var at = rpValue(vt);\n              if (at.readS32() !== EMPTY) return;\n              var ip = m.field('<SynthesisInfo>k__BackingField').value;\n              if (!ip || ip.isNull()) return;\n              var infoPtr = ip.handle.add(ip.field('value').offset).readPointer();\n              if (infoPtr.isNull()) return;\n              var info = new I.Object(infoPtr);\n              var fe = info.class.tryField('<IsEmpty>k__BackingField'), fc = info.class.tryField('<CraftType>k__BackingField');\n              var fd = info.class.tryField('<CalcCompleteDateTime>k__BackingField'), fr = info.class.tryField('<MateriaRecipeInfo>k__BackingField');\n              if (!fe || !fc || !fd) return;\n              if (info.handle.add(fe.offset).readU8() !== 0) return;\n              var craft = info.handle.add(fc.offset).readS32();\n              if (craft !== 1 && craft !== 2) return;\n              if (!fr || info.handle.add(fr.offset).readPointer().isNull()) return;\n              var done = info.handle.add(fd.offset).readS64().toNumber() < Date.now();\n              at.writeS32(done ? ACCEPTANCE : SYNTHESIS);\n              var ic = m.field('<IsComplete>k__BackingField').value;\n              if (ic && !ic.isNull()) rpValue(ic).writeU8(done ? 1 : 0);\n              if (fixes++ < 30) log('slot ' + m.field('<CraftIndex>k__BackingField').value + ': stale Empty model -> ' + (done ? 'Acceptance' : 'Synthesis') + ' before drawing');\n            } catch (e) { log('! before update: ' + e); }\n          },\n          onLeave: function () {\n            try {\n              if (this.c.isNull()) return;\n              var c = new I.Object(this.c), m = c.field('_cellModel').value;\n              if (!m || m.isNull()) return;\n              var t = rpValue(m.field('<SynthesisViewType>k__BackingField').value).readS32();\n              if (t !== SYNTHESIS && t !== ACCEPTANCE) return;\n              c.method('PlaySynthesisAnimation', 1).invoke(true);\n              if (replays++ < 20) log('slot ' + m.field('<CraftIndex>k__BackingField').value + ' type ' + t + ': animation replayed after update');\n            } catch (e) { log('! after update: ' + e); }\n          }\n        });\n        log('ready (on=' + on('synthpages') + ')');\n      } catch (e) { log('NOT installed: ' + e); }\n    })();\n    // ============ close-tutorials (ffec-close-tutorials.js, 10-04): the game's picture tutorials (ImageTutorialModalPresenter,\n    // e.g. \"Force Gauge: Eclipse\") close by themselves; Help opened with a \"?\" button (_isHelp) is left alone. PC pressed\n    // OK/Next through the Steam Enter-key path, which iOS doesn't have. Here: the window's own OK handler\n    // <SetEvent>b__27_0 (disassembly: _enterSubject.OnNext(1), what OK does on any page) is called on the main thread\n    // 400 ms after ModalWillOpen, then every 250 ms until IsClosed (30 tries). Switch \"tutorialskip\" (PC default: off).\n    (function () {\n      var log = logger('close-tutorials');\n      try {\n        var P = ACS.class('Command.OutGame.ImageTutorialModalPresenter');\n        var okFn = new NativeFunction(P.method('<SetEvent>b__27_0', 1).virtualAddress, 'void', ['pointer', 'pointer', 'pointer']);\n        var isClosed = P.method('get_IsClosed', 0), helpOff = P.field('_isHelp').offset, closed = 0, fails = 0;\n        function step(h, n, presses) {\n          setTimeout(function () {\n            I.perform(function () {\n              try {\n                var o = new I.Object(h);\n                if (isClosed.bind(o).invoke()) { if (closed++ < 5) log('tutorial closed by itself (' + presses + ' OK press' + (presses === 1 ? '' : 'es') + ')'); return; }\n                if (n >= 30) { log('still open after 30 tries - left to the player'); return; }\n                okFn(h, NULL, NULL);\n                step(h, n + 1, presses + 1);\n              } catch (e) { if (fails++ < 8) log('press failed: ' + e); }\n            });\n          }, n === 0 ? 400 : 250);\n        }\n        T('tutorialskip: attach ModalWillOpen');\n        HOOK.attach(P.method('ModalWillOpen', 0).virtualAddress, {\n          onEnter: function (a) { this.self = a[0]; },\n          onLeave: function () {\n            if (this.self.isNull() || !on('tutorialskip')) return;\n            try {\n              if (this.self.readPointer().equals(P.handle) === false) return;\n              if (this.self.add(helpOff).readU8()) return;\n              step(this.self, 0, 0);\n            } catch (e) { if (fails++ < 8) log('open hook failed: ' + e); }\n          }\n        });\n        log('ready (on=' + on('tutorialskip') + ')');\n      } catch (e) { log('NOT installed: ' + e); }\n    })();\n    // ============ text-shadows (ffec-text-shadows.js, 10-03): a soft black drop shadow (TextMeshPro underlay on each\n    // text's own fontMaterial) under text on busy art - Exchange tiles (ShopGroupClusterPanel.CreateAndSetShopGroupButtonAsync,\n    // ARM64 badgeButton = a[2]), the shop window (ShopModalPresenter ModalDidOpen / ChangeContent / SetEvent /\n    // SetupSingleContentOnce, lighter shadow; Square's outlined / glowing text tightened instead) and product cards\n    // (ShopProductCellBase.ApplyModel) - and the Menu window (GlobalMenuModalPresenter.ModalWillOpen: every label, a UGUI\n    // Shadow on the icons). Menu clean-up: the Season Pass button (GlobalMenuButtonType 18) and Refund (by label; not on\n    // iOS) are hidden. Not ported: PC's TextMeshProTextStyle.ApplyTextStyle hook (fires for every styled text in the\n    // game; it only re-tightens shop product titles). Unity methods are picked by parameter types (.overload): their names\n    // are overloaded (GetComponent(Type) / (string), SetFloat(string,..) / (int,..)...). Switches \"exshadow\" (shadows) and\n    // \"menuclean\" (Season Pass hidden), both on (PC: one switch, on, no menu entry).\n    (function () {\n      var log = logger('text-shadows');\n      try {\n        var SH = { _UnderlayOffsetX: 1.0, _UnderlayOffsetY: -1.0, _UnderlayDilate: 0.55, _UnderlaySoftness: 0.35 }, SHADOW_ALPHA = 1.0;\n        var SH_LIGHT = { _UnderlayOffsetX: 0.6, _UnderlayOffsetY: -0.6, _UnderlayDilate: 0.3, _UnderlaySoftness: 0.4 }, LIGHT_ALPHA = 0.85;\n        var CRISP = { _UnderlaySoftness: 0.12, _UnderlayDilate: 0.25, _GlowOuter: 0.35, _GlowPower: 0.5 }, CRISP_OFF = 0.5, CRISP_ALPHA = 0.55, CRISP_SHARP = 0.3;\n        var HIDE_MENU = { 18: 'Season Pass' }, HIDE_LABELS = ['Season Pass', 'Refund'];\n        T('exshadow: types');\n        var tmpType = I.domain.assembly('Unity.TextMeshPro').image.class('TMPro.TextMeshProUGUI').type.object;\n        var Color = CORE.class('UnityEngine.Color'), Vector2 = CORE.class('UnityEngine.Vector2');\n        var imgType = null, shadowType = null, tintType = null;\n        function uiTypes() { if (imgType) return; var ui = I.domain.assembly('UnityEngine.UI').image; imgType = ui.class('UnityEngine.UI.Image').type.object; shadowType = ui.class('UnityEngine.UI.Shadow').type.object; }\n        var MC = {}, sCache = {}, cCache = {}, mine = {}, nMine = 0, fails = 0, logged = {}, shopLogs = 0, skipped = 0, crisped = 0;\n        function once(k, s) { if (!logged[k]) { logged[k] = 1; log(s); } }\n        // method by name + parameter types (\"System.String,UnityEngine.Color\") or argc, cached per class\n        function look(o, name, sig) {\n          var k = o.class.handle + '|' + name + '|' + sig, m = MC[k];\n          if (m === undefined) {\n            if (typeof sig === 'number') m = o.class.method(name, sig);\n            else { var ts = sig.split(','); m = o.class.method(name, ts.length); m = m.overload.apply(m, ts); }\n            MC[k] = m;\n          }\n          return m;\n        }\n        function inv(o, name, sig) { var m = look(o, name, sig).bind(o); return m.invoke.apply(m, Array.prototype.slice.call(arguments, 3)); }\n        function str(x) { try { return x === null || x.isNull() ? '' : String(x.content || ''); } catch (e) { return ''; } }\n        function kwOn(mt, k) { try { return !!inv(mt, 'IsKeywordEnabled', 'System.String', I.string(k)); } catch (e) { return false; } }\n        function fget(mt, k) { try { return inv(mt, 'GetFloat', 'System.String', I.string(k)); } catch (e) { return null; } }\n        function fset(mt, k, x) { inv(mt, 'SetFloat', 'System.String,System.Single', I.string(k), x); }\n        function cset(mt, k, c) { inv(mt, 'SetColor', 'System.String,UnityEngine.Color', I.string(k), c); }\n        function remember(txt, mat) { if (++nMine > 20000) { mine = {}; nMine = 0; } mine[txt.handle] = mat.handle.toString(); }\n        function styled(sm, light) {\n          var key = sm.handle + '|' + light, r = sCache[key];\n          if (r !== undefined) return r;\n          r = false;\n          try {\n            var kw = ['OUTLINE_ON'].concat(light ? ['UNDERLAY_ON', 'UNDERLAY_INNER', 'GLOW_ON'] : []);\n            for (var i = 0; i < kw.length && !r; i++) if (kwOn(sm, kw[i])) r = true;\n            if (!r) { var ow = fget(sm, '_OutlineWidth'); r = ow !== null && ow > 0.05; }\n          } catch (e) { r = false; }\n          return sCache[key] = r;\n        }\n        function crispPlan(sm) {\n          var key = sm.handle.toString(), p = cCache[key];\n          if (p !== undefined) return p;\n          var u = kwOn(sm, 'UNDERLAY_ON') || kwOn(sm, 'UNDERLAY_INNER'), g = kwOn(sm, 'GLOW_ON');\n          var v = { us: fget(sm, '_UnderlaySoftness'), ud: fget(sm, '_UnderlayDilate'), go: fget(sm, '_GlowOuter'), gp: fget(sm, '_GlowPower') };\n          p = null;\n          if (u || g) {\n            p = { f: [], c: null };\n            if (u) {\n              if (v.us !== null) p.f.push(['_UnderlaySoftness', Math.min(v.us, CRISP._UnderlaySoftness)]);\n              if (v.ud !== null) p.f.push(['_UnderlayDilate', Math.min(v.ud, CRISP._UnderlayDilate)]);\n              var ox = fget(sm, '_UnderlayOffsetX'), oy = fget(sm, '_UnderlayOffsetY');\n              if (ox !== null) p.f.push(['_UnderlayOffsetX', ox * CRISP_OFF]); if (oy !== null) p.f.push(['_UnderlayOffsetY', oy * CRISP_OFF]);\n              try { var c = inv(sm, 'GetColor', 'System.String', I.string('_UnderlayColor')); c.field('a').value = Math.min(c.field('a').value, CRISP_ALPHA); p.c = c; }\n              catch (e) { if (fails++ < 8) log('crispen color: ' + e); }\n              var sp = fget(sm, '_Sharpness'); if (sp !== null) p.f.push(['_Sharpness', Math.max(sp, CRISP_SHARP)]);\n            }\n            if (g) { if (v.go !== null) p.f.push(['_GlowOuter', v.go * CRISP._GlowOuter]); if (v.gp !== null) p.f.push(['_GlowPower', v.gp * CRISP._GlowPower]); }\n          }\n          return cCache[key] = p;\n        }\n        function crispen(txt, sm) {\n          if (mine[txt.handle] === sm.handle.toString()) return;\n          var p = crispPlan(sm); if (!p) return;\n          var mat = inv(txt, 'get_fontMaterial', 0);\n          for (var i = 0; i < p.f.length; i++) fset(mat, p.f[i][0], p.f[i][1]);\n          if (p.c) { try { cset(mat, '_UnderlayColor', p.c); } catch (e) { if (fails++ < 8) log('crispen color: ' + e); } }\n          remember(txt, mat); crisped++;\n        }\n        var black = {};\n        function blackA(A) { if (!black[A]) { var c = Color.method('get_black', 0).invoke(); c.field('a').value = A; black[A] = c; } return black[A]; }\n        function shadeText(txt, light) {\n          var sm = inv(txt, 'get_fontSharedMaterial', 0);\n          if (sm === null || sm.isNull()) return;\n          if (mine[txt.handle] === sm.handle.toString()) return;\n          if (styled(sm, light)) { skipped++; if (light) { try { crispen(txt, sm); } catch (e) { if (fails++ < 8) log('crispen: ' + e); } } return; }\n          var P = light ? SH_LIGHT : SH, A = light ? LIGHT_ALPHA : SHADOW_ALPHA;\n          var mat = inv(txt, 'get_fontMaterial', 0);\n          inv(mat, 'EnableKeyword', 'System.String', I.string('UNDERLAY_ON'));\n          cset(mat, '_UnderlayColor', blackA(A));\n          Object.keys(P).forEach(function (k) { fset(mat, k, P[k]); });\n          remember(txt, mat);\n        }\n        function texts(comp) { return inv(comp, 'GetComponentsInChildren', 'System.Type,System.Boolean', tmpType, true); }\n        function shadeUnder(comp, what, light) {\n          var arr = texts(comp), n = 0;\n          for (var i = 0; i < arr.length; i++) { try { shadeText(arr.get(i), light); n++; } catch (e) { if (fails++ < 8) log(what + ' text: ' + e); } }\n          return n;\n        }\n        function label(comp) { try { return str(inv(inv(comp, 'GetComponentInChildren', 'System.Type,System.Boolean', tmpType, true), 'get_text', 0)); } catch (e) { return ''; } }\n        function iconShadows(btn) {\n          uiTypes();\n          var imgs = inv(btn, 'GetComponentsInChildren', 'System.Type,System.Boolean', imgType, true), names = [];\n          for (var i = 0; i < imgs.length; i++) {\n            var go = inv(imgs.get(i), 'get_gameObject', 0), nm = str(inv(go, 'get_name', 0));\n            names.push(nm);\n            if (!/icon/i.test(nm)) continue;\n            if (!inv(go, 'GetComponent', 'System.Type', shadowType).isNull()) continue;\n            var sh = inv(go, 'AddComponent', 'System.Type', shadowType);\n            inv(sh, 'set_effectColor', 1, blackA(1.0));\n            var v = Vector2.method('get_one', 0).invoke(); v.field('x').value = 5; v.field('y').value = -5;\n            inv(sh, 'set_effectDistance', 1, v);\n          }\n          return names;\n        }\n        function hide(comp) { inv(inv(comp, 'get_gameObject', 0), 'SetActive', 1, false); }\n        T('exshadow: hooks');\n        HOOK.attach(ACS.class('Command.UI.ShopGroupClusterPanel').method('CreateAndSetShopGroupButtonAsync', 3).virtualAddress, {\n          onEnter: function (a) { this.btn = a[2]; },\n          onLeave: function () {\n            if (!on('exshadow') || this.btn.isNull()) return;\n            try {\n              var btn = new I.Object(this.btn);\n              if (btn.class.name !== 'ShopTopButton') { if (fails++ < 5) log('arg is ' + btn.class.name + ', not ShopTopButton'); return; }\n              var n = shadeUnder(btn, 'tile', false); once('tile', 'exchange tiles shadowed (' + n + ' texts on the first)');\n            } catch (e) { if (fails++ < 8) log('tile failed: ' + e); }\n          }\n        });\n        HOOK.attach(ACS.class('Command.OutGame.Shop.ShopProductCellBase').method('ApplyModel', 1).virtualAddress, {\n          onEnter: function (a) { this.self = a[0]; },\n          onLeave: function () {\n            if (!on('exshadow') || this.self.isNull()) return;\n            try { var n = shadeUnder(new I.Object(this.self), 'product cell', true); once('cell', 'product cells: ' + n + ' texts on the first, ' + crisped + ' tightened so far'); }\n            catch (e) { if (fails++ < 8) log('product cell failed: ' + e); }\n          }\n        });\n        var SMP = ACS.class('Command.OutGame.Shop.ShopModalPresenter');\n        function shopHook(what) { return {\n          onEnter: function (a) { this.self = a[0]; },\n          onLeave: function () {\n            if (!on('exshadow')) return;\n            try { var n = shadeUnder(new I.Object(this.self), what, true); if (shopLogs++ < 12) log(what + ': ' + n + ' texts seen, ' + skipped + ' already-outlined skipped (' + crisped + ' tightened) so far'); }\n            catch (e) { if (fails++ < 8) log(what + ' failed: ' + e); }\n          } }; }\n        HOOK.attach(SMP.method('ModalDidOpen', 0).virtualAddress, shopHook('shop window'));\n        HOOK.attach(SMP.method('ChangeContent', 1).virtualAddress, shopHook('shop tab change'));\n        HOOK.attach(SMP.method('SetEvent', 0).virtualAddress, shopHook('shop SetEvent'));\n        HOOK.attach(SMP.method('SetupSingleContentOnce', 2).virtualAddress, shopHook('shop content setup'));\n        HOOK.attach(ACS.class('Command.OutGame.GlobalMenuModalPresenter').method('ModalWillOpen', 0).virtualAddress, {\n          onEnter: function (a) { this.self = a[0]; },\n          onLeave: function () {\n            var sh = on('exshadow'), clean = on('menuclean');\n            if (!sh && !clean) return;\n            try {\n              var view = new I.Object(this.self).field('_view').value;\n              var infos = view.field('_buttonInfos').value, hidden = [], seen = [];\n              for (var i = 0; i < infos.length; i++) {\n                var info = infos.get(i); if (!info || info.isNull()) continue;\n                var btn = info.field('button').value; if (!btn || btn.isNull()) continue;\n                if (!tintType) tintType = btn.class.type.object;\n                var ty = Number(info.field('globalMenuButtonType').value), lb = label(btn);\n                seen.push(ty + ':' + lb);\n                if (clean && (HIDE_MENU[ty] || HIDE_LABELS.indexOf(lb.trim()) >= 0)) { hide(btn); hidden.push(lb || ty); continue; }\n                if (sh) try { var names = iconShadows(btn); once('icons', 'first menu button images: ' + names.join(', ')); } catch (e) { if (fails++ < 8) log('icons: ' + e); }\n              }\n              if (clean && hidden.length < HIDE_LABELS.length && tintType) {\n                var arr = texts(view);\n                for (var j = 0; j < arr.length; j++) {\n                  var t = arr.get(j), s = str(inv(t, 'get_text', 0)).trim();\n                  if (HIDE_LABELS.indexOf(s) < 0 || hidden.indexOf(s) >= 0) continue;\n                  var b = inv(t, 'GetComponentInParent', 'System.Type', tintType);\n                  if (!b.isNull()) { hide(b); hidden.push(s + ' (by text)'); }\n                }\n              }\n              var n = sh ? shadeUnder(view, 'menu', false) : 0;\n              once('menu', 'menu: ' + n + ' texts shadowed, hidden ' + JSON.stringify(hidden) + ', buttons ' + seen.join(' | '));\n            } catch (e) { if (fails++ < 8) log('menu failed: ' + e); }\n          }\n        });\n        log('ready (shadows on=' + on('exshadow') + ', menu clean-up on=' + on('menuclean') + ')');\n      } catch (e) { log('NOT installed: ' + e); }\n    })();\n    // ============ notices, the PC way (ffec-core.js eventskip, 11-25): the game's own option \"show notices on Home\"\n    // (OutGameSaveParameter.ShowAnnouncementInHomeTop) is turned off, as PC does, so Home opens the notices window only\n    // when something new is posted. Before, iOS let Home open it every time and closed it unseen when all was read\n    // (ffec-misc-logic.js; still there as the fallback) - the brief dark screen. Switch \"noticesnew\" (on).\n    (function () {\n      var log = logger('notices-home');\n      try {\n        var done = false;\n        HOOK.attach(ACS.class('Command.Save.OutGameSaveParameter').method('GetOrCreate', 0).virtualAddress, { onLeave: function (r) {\n          if (done || r.isNull() || !on('noticesnew')) return;\n          done = true;\n          try {\n            var o = new I.Object(r), was = o.method('get_ShowAnnouncementInHomeTop', 0).invoke();\n            if (was) { o.method('set_ShowAnnouncementInHomeTop', 1).invoke(false); o.method('SaveIfDirty', 0).invoke(); }\n            log('Home notices window: only for new notices (game option was ' + (was ? 'on, now off' : 'already off') + ')');\n          } catch (e) { log('set failed: ' + e); }\n        } });\n        log('ready (on=' + on('noticesnew') + ')');\n      } catch (e) { log('NOT installed: ' + e); }\n    })();\n    // ============ movie skip buttons (ffec-core.js movieskip, PC 10-xx): MoviePlayer.PlayAsync / PlayPreparedMovieAsync\n    // called with skippable = false get skippable = true, skip delay 0 and SkipButtonType Display (1):\n    //   - in battle (a CutsceneSkipperPresenter is alive), solo fights only: boss skill / battle movies (\"enemy\", on);\n    //   - outside battle, by caller: a newly unlocked limit break (Status Stream's <OnReleaseSkillBranchesAsync> MoveNext,\n    //     \"unlockskip\"), a new outfit (CostumeUtility.<PlayCosutumeAcquisitionAnimationAsync>, \"drawmovieskip\") and a new\n    //     weapon in a draw (PlayableMovieBehaviour.PlayMovie while the draw scene runs, \"drawmovieskip\"); both off as on PC.\n    // While the game blocks input (InputBlocker), the movie canvas goes above the blocker so the button can be tapped.\n    // iOS argument places (disassembly of 0x1edff30 / 0x1ee0140): PlayAsync skippable [sp+0] (byte), skipButtonType\n    // [sp+4], skipDelay s0, overrideSortOrder x5; PlayPreparedMovieAsync skippable x6, skipButtonType [sp+0], skipDelay\n    // s0, overrideSortOrder x3. Caller ranges from the iOS dump (method start .. next method).\n    (function () {\n      var log = logger('movie-skip');\n      try {\n        var BASE = Process.getModuleByName('UnityFramework').base;\n        var CALLERS = [[0x3dde040, 0x3de00b8, 'new limit break', 'unlockskip'], [0x1633fd8, 0x1635f10, 'new outfit', 'drawmovieskip']];\n        var DRAW_WEAPON = [0x71cd18, 0x71d010, 'draw weapon', 'drawmovieskip'];\n        var drawScene = false, skipper = false, n = 0;\n        var gsb = ACS.class('Command.OutGame.Gacha.GachaSceneBehaviour');\n        HOOK.attach(gsb.method('OnBeginExecute', 1).virtualAddress, { onEnter: function () { drawScene = true; } });\n        HOOK.attach(gsb.method('OnBeginCleanup', 1).virtualAddress, { onEnter: function () { drawScene = false; } });\n        var skc = ACS.class('Command.Battle.CutsceneSkipperPresenter');\n        HOOK.attach(skc.method('Awake', 0).virtualAddress, { onEnter: function () { skipper = true; } });\n        HOOK.attach(skc.method('OnDestroy', 0).virtualAddress, { onEnter: function () { skipper = false; } });\n        var IB = ACS.class('Command.InputBlocker');\n        function realSolo() { try { return typeof globalThis.ffecRealSolo === 'function' && globalThis.ffecRealSolo(); } catch (e) { return false; } }\n        function above(ctx, self, orderReg) {           // the movie canvas above an input blocker, if one is up\n          try {\n            if (!IB.method('get_Blocking', 0).invoke()) return 'input not blocked';\n            var bo = IB.parent.method('get_Instance', 0).invoke().method('get_SortingOrder', 0).invoke();\n            var asked = ctx[orderReg].toInt32(), now = asked >= 0 ? asked : new I.Object(self).field('_defaultSortOrder').value;\n            if (now <= bo) { ctx[orderReg] = ptr(bo + 1); return 'input blocked at order ' + bo + ': movie canvas ' + now + ' -> ' + (bo + 1); }\n            return 'input blocked at order ' + bo + ', movie canvas already ' + now;\n          } catch (e) { return '! input-block check: ' + e; }\n        }\n        function flip(name, argc, skipAt, btnAt, orderReg) {\n          var at = ACS.class('Command.MoviePlayer').method(name, argc).virtualAddress;\n          HOOK.attach(at, { onEnter: function (a) {\n            try {\n              var c = this.context, sp = c.sp;\n              var skip = skipAt === 'x6' ? (c.x6.toUInt32() & 255) : sp.add(skipAt).readU8();\n              // 11-26: a battle movie that already has the game's skip button (summons) - \"Press skip by itself\" presses it\n              if (skip) { if (skipper && typeof globalThis.ffecAutoMovieSkip === 'function') { if (n++ < 30) log('battle movie (' + name + ') already skippable'); globalThis.ffecAutoMovieSkip(a[0]); } return; }\n              var why = null, key = null;\n              if (skipper) { if (!realSolo()) return; why = 'battle movie'; key = 'enemy'; }\n              else {\n                var ra = this.returnAddress.strip().sub(BASE).toUInt32(), who = null;\n                for (var i = 0; i < CALLERS.length && !who; i++) if (ra >= CALLERS[i][0] && ra < CALLERS[i][1]) who = CALLERS[i];\n                if (!who && drawScene && ra >= DRAW_WEAPON[0] && ra < DRAW_WEAPON[1]) who = DRAW_WEAPON;\n                if (!who) return;\n                why = who[2]; key = who[3];\n              }\n              if (!on(key)) return;\n              if (skipAt === 'x6') c.x6 = ptr(1); else sp.add(skipAt).writeU8(1);\n              sp.add(btnAt).writeS32(1);\n              try { c.s0 = 0; } catch (e) {}\n              var note = skipper ? '' : ' (' + above(c, a[0], orderReg) + ')';\n              if (n++ < 30) log(why + ' movie (' + name + ') - skip button added' + note);\n              if (skipper && typeof globalThis.ffecAutoMovieSkip === 'function') globalThis.ffecAutoMovieSkip(a[0]);\n            } catch (e) { log('! ' + name + ': ' + e); }\n          } });\n        }\n        flip('PlayAsync', 16, 0, 4, 'x5');\n        flip('PlayPreparedMovieAsync', 13, 'x6', 0, 'x3');\n        log('ready (battle movies ' + on('enemy') + ', new limit break ' + on('unlockskip') + ', weapon/outfit ' + on('drawmovieskip') + ')');\n      } catch (e) { log('NOT installed: ' + e); }\n    })();\n    // ============ battle auto-skips, intro skip, stamp movie skip, draw standoff auto-tap, faster menus (ffec-core.js,\n    // PC \"battleautoskip\" / \"intro\" / \"stampskip\" / \"introautotap\" / \"menuspeed\", all off by default as on PC).\n    //  - battleautoskip: 300 ms after a limit break (SpecialSkillCommandEntity.OnStartForLimitBreak), a boss skill\n    //    (BossSkillCommandEntity.OnStart) or the game's own cutscene skip button (CutsceneSkipperPresenter.Begin /\n    //    <Awake>b__14_0) starts, BattleSystem.SkipCutscene is called - ffec-lbskip already turns that call into its\n    //    race-to-the-end skip for limit breaks / boss skills, else it is the game's own skip. Solo fights only.\n    //  - intro: a battle cutscene whose name holds \"enter\" (BattleSystem.PlayCutsceneAsyncInternal, iOS x2 = name) is\n    //    skipped 500 ms after its director starts (Cutscene.OnPlayableDirectorPlayed). Solo fights only.\n    //  - stampskip: the chocobo stamp movie's skip button (GachaStampAcquisitionMovieModalPresenter.<SetEvent>b__21_0)\n    //    seeks the movie to 98.5% instead of the game's skip.\n    //  - introautotap: in a draw, the standoff's slow-motion section (PlayableSpeedBehaviour.ProcessFrame) is ended when\n    //    its curve slows (_necessarySpeedReset +0x30 = 1, as the standoff's \"Tap\" does).\n    //  - menuspeed: TweenAnimator.Play / Resume (not looping) run at 2x (<TimeScale>k__BackingField +0x18), not in battle.\n    (function () {\n      var log = logger('skips');\n      try {\n        function realSolo() { try { return typeof globalThis.ffecRealSolo === 'function' && globalThis.ffecRealSolo(); } catch (e) { return false; } }\n        var BS = ACS.class('Command.Battle.BattleSystem'), curBs = null, inBattle = false, n = 0;\n        HOOK.attach(BS.method('Setup').virtualAddress, { onEnter: function (a) { curBs = a[0]; } });\n        var skipCs = BS.method('SkipCutscene', 0);\n        function skipLater(why, ms) {\n          var bs = curBs;\n          setTimeout(function () { I.perform(function () {\n            try { if (!bs || bs.isNull() || !inBattle) return; skipCs.bind(new I.Object(bs)).invoke(); if (n++ < 40) log(why + ' - skip pressed'); }\n            catch (e) { log('! ' + why + ': ' + e); }\n          }); }, ms);\n        }\n        var skc = ACS.class('Command.Battle.CutsceneSkipperPresenter');\n        HOOK.attach(skc.method('Awake', 0).virtualAddress, { onEnter: function () { inBattle = true; } });\n        HOOK.attach(skc.method('OnDestroy', 0).virtualAddress, { onEnter: function () { inBattle = false; } });\n        function auto(why) { if (on('battleautoskip') && realSolo()) skipLater('battleautoskip: ' + why, 300); }\n        // 11-26: limit breaks / enemy skills go to ffec-lbskip's own skip (globalThis.ffecLbSkip): a SkipCutscene call from\n        // here runs the game's original (hooks don't fire from inside the main-thread pump), which ignores them\n        function autoLb(why) {\n          if (!on('battleautoskip') || !realSolo()) return;\n          setTimeout(function () { I.perform(function () {\n            try { var r = typeof globalThis.ffecLbSkip === 'function' ? globalThis.ffecLbSkip() : 'no ffecLbSkip'; if (n++ < 40) log('battleautoskip: ' + why + ' - ' + (r === true ? 'skip pressed (racing to the end)' : 'not skipped (' + r + ': limit break skip off or not solo)')); }\n            catch (e) { log('! battleautoskip ' + why + ': ' + e); }\n          }); }, 300);\n        }\n        HOOK.attach(ACS.class('Command.Battle.SpecialSkillCommandEntity').method('OnStartForLimitBreak', 0).virtualAddress, { onEnter: function () { autoLb('limit break'); } });\n        HOOK.attach(ACS.class('Command.Battle.BossSkillCommandEntity').method('OnStart', 0).virtualAddress, { onEnter: function () { autoLb('enemy skill'); } });\n        HOOK.attach(ACS.class('Command.Battle.SpecialSkillCommandEntity').method('OnStartForSummonSkillOrAbilityEnemy', 0).virtualAddress, { onEnter: function () { if (on('battleautoskip') && n++ < 40) log('battleautoskip: summon started (its movie is pressed when it plays)'); } });\n        // battle movies (skip button from movie-skip): MoviePlayer.ExecuteSkipAsync(token, endingDuration) 300 ms after\n        // they start - what their skip button runs. ARM: this x0, CancellationToken x1, float s0; UniTask back in x0/x1.\n        var MP = ACS.class('Command.MoviePlayer'), execSkip = new NativeFunction(MP.method('ExecuteSkipAsync', 2).virtualAddress, ['pointer', 'pointer'], ['pointer', 'pointer', 'float', 'pointer']);\n        globalThis.ffecAutoMovieSkip = function (mp) {\n          if (!on('battleautoskip') || !realSolo()) return;\n          setTimeout(function () { I.perform(function () {\n            try { execSkip(mp, NULL, 0, NULL); if (n++ < 40) log('battleautoskip: battle movie - skip pressed'); }\n            catch (e) { log('! battleautoskip movie: ' + e); }\n          }); }, 300);\n        };\n        HOOK.attach(skc.method('Begin', 0).virtualAddress, { onEnter: function () { auto('game skip button'); } });\n        HOOK.attach(skc.method('<Awake>b__14_0', 1).virtualAddress, { onEnter: function () { auto('game skip button shown'); } });\n        // intro\n        var introPending = false, csName = '';\n        HOOK.attach(BS.method('PlayCutsceneAsyncInternal', 9).virtualAddress, { onEnter: function (a) {\n          try { curBs = a[0]; csName = a[2].isNull() ? '' : String(new I.String(a[2]).content || ''); introPending = on('intro') && realSolo() && csName.indexOf('enter') >= 0; }\n          catch (e) { log('! intro name: ' + e); }\n        } });\n        var csCls = I.domain.assembly('Assembly-CSharp').image.class('Command.Cutscene.Cutscene');\n        HOOK.attach(csCls.method('OnPlayableDirectorPlayed', 1).virtualAddress, { onEnter: function (a) {\n          if (!introPending) return;\n          try { var k = new I.Object(a[0]).class; if (!k.handle.equals(csCls.handle) && !k.isSubclassOf(csCls, false)) return; } catch (e) { return; }\n          introPending = false;\n          skipLater('intro \"' + csName + '\"', 500);\n        } });\n        // stamp movie\n        var smp = ACS.class('Command.OutGame.Gacha.GachaStampAcquisitionMovieModalPresenter');\n        var skAt = smp.method('<SetEvent>b__21_0', 1).virtualAddress, skOrig = new NativeFunction(skAt, 'void', ['pointer', 'pointer', 'pointer']);\n        var skRepl = new NativeCallback(function (self, btn, mi) {\n          if (!on('stampskip')) { skOrig(self, btn, mi); return; }\n          try {\n            var p = new I.Object(self), ms = p.field('_movieScreen').value;\n            ms.method('SetSeekPosition', 1).overload('System.Single').bind(ms).invoke(0.985);\n            var b = p.field('_skipButton').value, sd = b.class.tryMethod('SetDead', 2);\n            if (sd) sd.bind(b).invoke(true, false); else b.method('SetDead', 1).invoke(true);\n            log('stamp sheet movie - skipped to the end');\n          } catch (e) { log('! stamp skip: ' + e + ' - game skip used'); skOrig(self, btn, mi); }\n        }, 'void', ['pointer', 'pointer', 'pointer']);\n        globalThis.__ffecStampSkipKeep = skRepl;\n        HOOK.replace(skAt, skRepl);\n        // draw standoff\n        var drawScene = false, gsb = ACS.class('Command.OutGame.Gacha.GachaSceneBehaviour');\n        HOOK.attach(gsb.method('OnBeginExecute', 1).virtualAddress, { onEnter: function () { drawScene = true; } });\n        HOOK.attach(gsb.method('OnBeginCleanup', 1).virtualAddress, { onEnter: function () { drawScene = false; } });\n        var spb = I.domain.assembly('Assembly-CSharp').image.class('Command.PlayableSpeedBehaviour'), seenSp = {};\n        HOOK.attach(spb.method('ProcessFrame', 3).virtualAddress, { onEnter: function (a) {\n          if (!drawScene || !on('introautotap')) return;\n          var k = a[0].toString(), st = seenSp[k];\n          try {\n            if (st && (st.done || st.slowAt < 0)) return;\n            var beh = new I.Object(a[0]), dir = beh.field('_director').value;\n            if (!dir || dir.isNull()) return;\n            var now = Number(dir.method('get_time', 0).invoke());\n            if (!st) {\n              var slowAt = -1, keys = beh.field('_speed').value.method('get_keys', 0).invoke();\n              for (var i = 0; i < keys.length; i++) { var kf = keys.get(i), t = Number(kf.field('m_Time').value), v = Number(kf.field('m_Value').value); if (slowAt < 0 && v < 0.5) slowAt = t; }\n              st = seenSp[k] = { start: now, slowAt: slowAt, done: false };\n              log('introautotap: slow-motion section at ' + now.toFixed(2) + ', slows at +' + slowAt.toFixed(2));\n            }\n            if (st.slowAt >= 0 && now - st.start >= st.slowAt) { a[0].add(0x30).writeU8(1); st.done = true; log('introautotap: standoff \"Tap\" at ' + now.toFixed(2)); }\n          } catch (e) { log('! introautotap: ' + e); seenSp[k] = { done: true }; }\n        } });\n        HOOK.attach(spb.method('OnPlayableCreate', 1).virtualAddress, { onEnter: function (a) { delete seenSp[a[0].toString()]; } });\n        // faster menus\n        var MENU_X = 2, sped = 0, menuLogs = 0;\n        function onPlay(p, loopArg) {\n          try {\n            var cur = p.add(0x18).readFloat(), loop = (loopArg !== null && (loopArg.toUInt32() & 255) !== 0) || p.add(0x4A).readU8() !== 0;\n            if (!on('menuspeed') || inBattle || loop) { if (cur === MENU_X) p.add(0x18).writeFloat(1); return; }\n            if (cur !== 1 && cur !== MENU_X) return;\n            p.add(0x18).writeFloat(MENU_X);\n            if (sped++ < 3 || (sped % 200 === 0 && menuLogs++ < 10)) log('menuspeed: ' + sped + ' menu animations at ' + MENU_X + 'x');\n          } catch (e) { log('! menuspeed: ' + e); }\n        }\n        ACS.class('Command.Tween.TweenAnimator').methods.filter(function (m) { return m.name === 'Play' || m.name === 'Resume'; }).forEach(function (m) {\n          var li = (m.name === 'Play' && m.parameterCount === 3) || (m.name === 'Resume' && m.parameterCount === 2) ? 2 : -1;\n          HOOK.attach(m.virtualAddress, { onEnter: function (a) { onPlay(a[0], li > 0 ? a[li] : null); } });\n        });\n        log('ready (battleautoskip ' + on('battleautoskip') + ', intro ' + on('intro') + ', stampskip ' + on('stampskip') + ', introautotap ' + on('introautotap') + ', menuspeed ' + on('menuspeed') + ')');\n      } catch (e) { log('NOT installed: ' + e); }\n    })();\n  });\n})();\n", real = null;
  function ensure() {
    if (real) return real;
    new Function('send', 'console', SRC)(send, console);
    var r = globalThis.Il2Cpp;
    if (!r || r === stub || !r.domain) throw new Error('ffec-bridge did not build');
    Object.getOwnPropertyNames(r).forEach(function (k) {
      if (k === 'perform' || k === 'mainThread' || k === '__stub') return;
      Object.defineProperty(stub, k, Object.getOwnPropertyDescriptor(r, k));
    });
    real = r;
    if (LAZY) { var src = LAZY; LAZY = ''; try { new Function('send', 'console', src)(send, console); } catch (e) { try { send('[bridge] ! lazy mods: ' + (e.stack || e)); } catch (_) {} } }
    return real;
  }
  function onMainP(block) {
    return new Promise(function (resolve, reject) {
      (function go() {
        if (!globalThis.ffecR) { setTimeout(go, 500); return; }
        globalThis.ffecR.onMain(function () {
          try { ensure(); resolve(block()); }
          catch (e) { try { send('[bridge] ! perform: ' + (e.stack || e)); } catch (_) {} reject(e); }
        });
      })();
    });
  }
  var stub = { __ffec: true, __stub: true, perform: onMainP, mainThread: { schedule: onMainP } };
  globalThis.Il2Cpp = stub;
  // 11-26: built 10 s after the load, not on the first pump. Launch deaths cluster in the seconds around the mod load
  // while hooks go in (mid-load x2, and once 0.3 s after the load as the LAZY mods hooked ~30 methods); everything here
  // acts on Home or later, and a mod calling perform earlier still builds it at once.
  setTimeout(function () { onMainP(function () {}).catch(function () {}); }, 10000);
})();

/* panel-aware buff-icon layout (frame-lift iteration) — assumes makeIl2 + __MAP defined above.
 * Classifies each CharacterStatusEffectIconPresenter by its pfb_ui_battle_* panel ancestor, then grids its icons
 * with PER-PANEL-TYPE params (main / friend1 / friend2 / boss / mini) so each can be positioned independently.
 * Keeps the show-all byte patches. Perf-safe (null-checks, count gate). Tune LPT below; I re-drop live. */
(function () {
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME ? HOME + '/Documents/ffec' : '/tmp', LOG = GD + '/ffec-mods.log', FF = GD + '/ffec-features.json';
  try { var mk = new NativeFunction(Module.findGlobalExportByName('mkdir'), 'int', ['pointer', 'int']); mk(Memory.allocUtf8String(HOME + '/Documents'), 0x1ff); mk(Memory.allocUtf8String(GD), 0x1ff); } catch (e) {}
  function log(s) { try { var f = new File(LOG, 'a'); f.write(s + '\n'); f.close(); } catch (e) {} }
  function clog(s) { log(s); try { console.log('[ffec]' + s); } catch (e) {} }
  clog('\n=== ffec iOS mods — Buff/Debuff Icons (Show all icons + rows + frames) @' + Date.now() + ' ===');
  function flag(k, d) { try { var j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); return j[k] !== undefined ? j[k] !== false : d; } catch (e) { return d; } }
  function ok(p) { return !!p && !p.isNull(); }
  function writeFlag(key, val) { try { var j = {}; try { j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); } catch (e) {} if (j[key] === val) return; j[key] = val; var f = new File(FF, 'w'); f.write(JSON.stringify(j, null, 2)); f.close(); log('  menu: wrote ' + key + '=' + val + ' (next launch)'); } catch (e) { log('  menu: flag write err ' + e); } }
  // range-scan guards used ONLY by the cold menu code (not the hot layout path, which uses ok())
  var ranges = null;
  function readable(p) { if (!p || p.isNull()) return false; if (!ranges) { try { ranges = Process.enumerateRanges('r--'); } catch (e) { return false; } } for (var i = 0; i < ranges.length; i++) { var r = ranges[i]; if (p.compare(r.base) >= 0 && p.compare(r.base.add(r.size)) < 0) return true; } return false; }
  function writableAt(p) { try { var wr = Process.enumerateRanges('rw-'); for (var i = 0; i < wr.length; i++) { var r = wr[i]; if (p.compare(r.base) >= 0 && p.compare(r.base.add(r.size)) < 0) return true; } } catch (e) {} return false; }

  // (Modules 1 + 3 — the Privacy-tab relabel and its switch bind — are gone: the real "Mods" tab is ffec-modstab below.)
  // Live switch: the Mods tab's "Show all icons" calls globalThis.ffecOnFlag(key, value) on a flip.
  var ICON_ON = flag('iconrows', true), ICON_BASE = null;
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) {
    if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {}
    if (k !== 'iconrows' || v === ICON_ON) return;
    ICON_ON = v; clog('iconrows -> ' + v + ' (live)');
    if (ICON_BASE) patchIcons(ICON_BASE, v);
  };

  // PER-PANEL-TYPE grid params — dial these; rowdir -1=down/+1=up, on=false hides that type's rows.
  var LPT = {
    // up = lift (canvas units). baseX/baseY = the panel frame's SETTLED anchoredPosition (from the hierarchy probe);
    // we set the frame to the ABSOLUTE target [baseX, baseY+up] — idempotent, ignores slide-in + prior lifts.
    main:    { gridx: 5, gridy: 0, perRow: 7, rowdir: -1, scale: 1, up: 0, compact: true, dx: -11.3, baseCIX: 0, baseCIY: -8, upMain: 3.5, targetDX: -30.5, targetBaseX: 0, targetBaseY: 20, on: true },  // target label LOCKED (left ~60px)
    friend1: { gridx: 0, gridy: 0, perRow: 7, rowdir: -1, scale: 1, up: 65.8, baseX: -14, baseY: 478, on: true },  // top +94px (65.8cu)
    friend2: { gridx: 0, gridy: 0, perRow: 7, rowdir: -1, scale: 1, up: 42, baseX: -14, baseY: 268, on: true },  // middle +60px (42cu)
    boss:    { gridx: 0, gridy: 0, perRow: 7, rowdir: -1, scale: 1, up: 0,   baseX: 0,   baseY: 0,   on: true },
    mini_main: { gridx: 0, gridy: 0, perRow: 7, rowdir: -1, scale: 1, up: 21.8, baseX: -122, baseY: 58,  on: true },  // bottom +45px (0.485 ratio)
    mini2:     { gridx: 0, gridy: 0, perRow: 7, rowdir: -1, scale: 1, up: 46.8, baseX: -122, baseY: 268, on: true },  // middle +95px
    mini1:     { gridx: 0, gridy: 0, perRow: 7, rowdir: -1, scale: 1, up: 72.2, baseX: -122, baseY: 478, on: true },  // top +150px
    mini:    { gridx: 0, gridy: 0, perRow: 7, rowdir: -1, scale: 1, up: 0,   baseX: 0,   baseY: 0,   on: true },
    other:   { gridx: 0, gridy: 0, perRow: 7, rowdir: -1, scale: 1, up: 0,   baseX: 0,   baseY: 0,   on: true }
  };

  // ---- show-all byte patches (iOS 4.x) ----
  var ICON_PATCHES = [
    [0xfb75f0, [0xF4, 0x4F, 0xBE, 0xA9], [0xC0, 0x03, 0x5F, 0xD6]],
    [0xfb34f0, [0x39, 0x79, 0x1F, 0x53], [0xF9, 0x03, 0x1F, 0x2A]],
    [0xfb34f4, [0x3A, 0x17, 0x00, 0x11], [0xFA, 0x7B, 0x00, 0x32]]
  ];
  function bytesEq(b, a) { for (var k = 0; k < a.length; k++) if (b[k] !== a[k]) return false; return true; }
  function patchIcons(base, on) {
    if (on === undefined) on = true;
    var sites = ICON_PATCHES.map(function (p) { return { at: base.add(p[0]), o: p[1], n: p[2], r: p[0] }; });
    for (var i = 0; i < sites.length; i++) { var c = new Uint8Array(sites[i].at.readByteArray(4)); if (!bytesEq(c, sites[i].o) && !bytesEq(c, sites[i].n)) { clog('icons: unexpected bytes @0x' + sites[i].r.toString(16) + ' — not patching'); return; } }
    try { sites.forEach(function (s) { Memory.patchCode(s.at, 4, function (cd) { cd.writeByteArray(on ? s.n : s.o); }); }); clog(on ? 'icons: show-all patched' : 'icons: show-all reverted (game default)'); } catch (e) { clog('icons: patch err ' + e); }
  }

  function go() {
    var m = Process.findModuleByName('UnityFramework'); if (!m) { clog('no UF; retry'); return false; }
    var base = m.base; clog('UF base=' + base);
    ICON_BASE = base;
    if (ICON_ON) patchIcons(base, true); else clog('iconrows off (switch on the Mods tab turns it on)');
    var il2; try { il2 = makeIl2(base, __MAP); } catch (e) { clog('makeIl2 err ' + e); return true; }
    try {
      var P = il2.cls('Command.Battle.CharacterStatusEffectIconPresenter');
      var F = {
        uia: P.method('UpdateIconsActive'),
        getTransform: il2.cls('UnityEngine.Component').method('get_transform'),
        getParent: il2.cls('UnityEngine.Transform').method('get_parent'),
        getName: il2.cls('UnityEngine.Object').method('get_name'),
        GCH: il2.cls('UnityEngine.Transform').method('GetChild', 1),
        GCC: il2.cls('UnityEngine.Transform').method('get_childCount'),
        GAP: il2.cls('UnityEngine.RectTransform').method('get_anchoredPosition'),
        SAP: il2.cls('UnityEngine.RectTransform').method('set_anchoredPosition', 1),
        SCL: il2.cls('UnityEngine.Transform').method('set_localScale', 1),
        SEN: il2.cls('UnityEngine.Behaviour').method('set_enabled', 1),
        SD: il2.cls('UnityEngine.RectTransform').method('get_sizeDelta'),
        SSD: il2.cls('UnityEngine.RectTransform').method('set_sizeDelta', 1),
        PIV: il2.cls('UnityEngine.RectTransform').method('get_pivot'),
        AMIN: il2.cls('UnityEngine.RectTransform').method('get_anchorMin'),
        AMAX: il2.cls('UnityEngine.RectTransform').method('get_anchorMax'),
        GLP: il2.cls('UnityEngine.Transform').method('get_localPosition')
      };
      // compactMain: Android port — shrink CharacterInfoRoot by K and reflow its children (relative, so portable).
      var COMPACT_K = 36, PORTRAIT_DOWN = 12;   // Android defaults; tune per-drop
      var ORIG_H = 136;   // CharacterInfoRoot original height (probe); dev-only idempotency guard (ship loads once)
      function compactMain(ci, s) {
        if (s.compacted) return;
        var sd = F.SD.call(ci), h0 = sd[1], n = F.GCC.call(ci), kids = [];
        if (h0 < ORIG_H - 8) { s.compacted = true; clog('  compactMain: frame already compacted (h=' + Math.round(h0) + '), skip'); return; }
        for (var i = 0; i < n; i++) {
          var c = F.GCH.call(ci, i); if (!ok(c)) continue;
          var amin = F.AMIN.call(c), amax = F.AMAX.call(c);
          if (Math.abs(amin[1] - amax[1]) > 0.001) continue;   // stretched with the frame -> follows by itself
          kids.push({ t: c, name: il2.readStr(F.getName.call(c)) || '', ly0: F.GLP.call(c)[1], h0: F.SD.call(c)[1], py: F.PIV.call(c)[1] });
        }
        F.SSD.call(ci, [sd[0], h0 - COMPACT_K]);
        kids.forEach(function (k) {
          var t = k.t, h = k.h0, want;
          if (k.name.indexOf('CharacterThumbnail') >= 0) { h = Math.max(4, k.h0 - COMPACT_K); want = k.ly0 + (1 - k.py) * k.h0 - (1 - k.py) * h; }   // top stays
          else if (k.name.indexOf('player_name') >= 0) want = k.ly0;                                                                                  // with top
          else if (k.name.indexOf('select_button') >= 0) { h = k.h0 - COMPACT_K; want = k.ly0 + (0.5 - k.py) * k.h0 + COMPACT_K / 2 - (0.5 - k.py) * h; }  // fills frame
          else want = k.ly0 + COMPACT_K;                                                                                                              // with bottom
          if (h !== k.h0) { var s2 = F.SD.call(t); F.SSD.call(t, [s2[0], h]); }
          var ap = F.GAP.call(t); F.SAP.call(t, [ap[0], ap[1] + want - F.GLP.call(t)[1]]);
          if (k.name.indexOf('CharacterThumbnail') >= 0 && PORTRAIT_DOWN) {
            for (var j = 0, nj = F.GCC.call(t); j < nj; j++) { var im = F.GCH.call(t, j); if (!ok(im)) continue; var ia = F.GAP.call(im); F.SAP.call(im, [ia[0], ia[1] - PORTRAIT_DOWN]); }
          }
        });
        s.compacted = true;
        clog('  compactMain: frame h ' + Math.round(h0) + ' -> ' + Math.round(h0 - COMPACT_K) + ', ' + kids.length + ' kids, portraitDown ' + PORTRAIT_DOWN);
      }
      var ACTIVE_OFF = P.fieldOff('_activeIconInfos'), INST_OFF = P.fieldOff('_instantiateTransform'), LG_OFF = P.fieldOff('_horizontalLayoutGroup');
      var st = {}, clsLog = 0;

      function classify(presenter) {
        var t = F.getTransform.call(presenter), charInfo = NULL;
        for (var i = 0; i < 10 && ok(t); i++) {
          var nm = il2.readStr(F.getName.call(t)) || '', type = null;
          if (nm.indexOf('CharacterInfoRoot') >= 0) charInfo = t;   // main's portrait/HP/icons sub-panel (NOT the action bar)
          if (nm.indexOf('boss_status') >= 0) type = 'boss';
          else if (nm.indexOf('player_status_mini') >= 0) type = 'mini_main';
          else if (nm.indexOf('friend_status_mini_1') >= 0) type = 'mini1';
          else if (nm.indexOf('friend_status_mini_2') >= 0) type = 'mini2';
          else if (nm.indexOf('player_status') >= 0) type = 'main';
          else if (nm.indexOf('friend_status_1') >= 0) type = 'friend1';
          else if (nm.indexOf('friend_status_2') >= 0) type = 'friend2';
          if (type) {
            // MAIN: lift CharacterInfoRoot, not the whole player_status frame (which includes the action/ability bar)
            var liftT = (type === 'main' && ok(charInfo)) ? charInfo : t;
            return [type, nm, liftT, t];   // t = the matched panel node (main = player_status; used to find the target label)
          }
          t = F.getParent.call(t);
        }
        return ['other', '?', NULL, NULL];
      }
      function dumpTree(t, depth, pre) {
        if (depth > 3 || !ok(t)) return;
        var nm = il2.readStr(F.getName.call(t)) || '?', ap = '';
        try { var a = F.GAP.call(t); ap = ' [' + Math.round(a[0]) + ',' + Math.round(a[1]) + ']'; } catch (e) {}
        clog(pre + nm + ap);
        if (/[Bb]utton|[Ss]kill|[Cc]ommand/.test(nm)) return;   // don't flood into the action bar
        for (var i = 0, n = F.GCC.call(t); i < n && i < 12; i++) { var c = F.GCH.call(t, i); if (ok(c)) dumpTree(c, depth + 1, pre + ' '); }
      }
      function findDesc(t, name, depth) {
        if (depth > 4 || !ok(t)) return NULL;
        if ((il2.readStr(F.getName.call(t)) || '').indexOf(name) >= 0) return t;
        for (var i = 0, n = F.GCC.call(t); i < n; i++) { var c = F.GCH.call(t, i); if (ok(c)) { var r = findDesc(c, name, depth + 1); if (ok(r)) return r; } }
        return NULL;
      }

      function layout(presenter) {
        var key = presenter.toString(), s = st[key];
        if (!s) { var c = classify(presenter); s = st[key] = { type: c[0], panelT: c[2], psNode: c[3], panelX0: 0, panelY0: null, lastN: -1 }; if (clsLog++ < 10) clog('presenter @' + presenter + ' = ' + c[0] + ' (panel ' + c[1] + ')'); }
        var lp = LPT[s.type] || LPT.other;
        if (false && s.type === 'main' && !s.treeDumped && ok(s.psNode)) { s.treeDumped = true; clog('--- main panel subtree ---'); try { dumpTree(s.psNode, 0, ''); } catch (e) { clog('tree err ' + e); } }
        // compact the main frame (Android compactMain port), once
        if (s.type === 'main' && lp.compact && ok(s.panelT)) { try { compactMain(s.panelT, s); } catch (e) { clog('compact err ' + (e && e.stack || e)); } }
        // main frame position (idempotent absolute: X = baseCIX+dx, Y = baseCIY+upMain) — one set so X and Y don't fight
        if (s.type === 'main' && ok(s.panelT) && (lp.dx || lp.upMain)) { try { F.SAP.call(s.panelT, [(lp.baseCIX || 0) + (lp.dx || 0), (lp.baseCIY || 0) + (lp.upMain || 0)]); } catch (e) {} }
        // target label (pfb_ui_battle_phase_target): move left, no vertical (idempotent absolute)
        if (s.type === 'main' && lp.targetDX && ok(s.psNode)) {
          if (s.targetT === undefined) s.targetT = findDesc(s.psNode, 'pfb_ui_battle_phase_target', 0);
          if (ok(s.targetT)) { try { F.SAP.call(s.targetT, [(lp.targetBaseX || 0) + lp.targetDX, (lp.targetBaseY !== undefined ? lp.targetBaseY : 20)]); } catch (e) {} }
        }
        // panel lift (drift-safe): cache the frame's original anchoredPosition, always set to orig + up
        if (lp.up && ok(s.panelT)) {
          var tx = lp.baseX, ty = lp.baseY + lp.up;   // ABSOLUTE target (no reading -> no compounding / slide-in capture)
          if (s.liftLogs === undefined) s.liftLogs = 0;
          if (s.liftLogs++ < 4) { var pp = F.GAP.call(s.panelT); clog('  lift ' + s.type + ': cur=[' + Math.round(pp[0]) + ',' + Math.round(pp[1]) + '] -> abs [' + tx + ',' + ty + ']'); }
          try { F.SAP.call(s.panelT, [tx, ty]); } catch (e) {}
        }
        var list = presenter.add(ACTIVE_OFF).readPointer(); if (!ok(list)) return;
        var n = list.add(0x18).readS32(); if (n === s.lastN) return; s.lastN = n;
        if (!lp.on) return;
        var parent = presenter.add(INST_OFF).readPointer(); if (!ok(parent)) return;
        var lg = presenter.add(LG_OFF).readPointer(); if (ok(lg)) { try { F.SEN.call(lg, 0); } catch (e) {} }  // disable layout group so our grid holds
        var cnt = F.GCC.call(parent); if (cnt < 1 || cnt > 128) return;
        // FIXED base relative to the icon container's origin — do NOT read a child's (already-moved) position (that drifts).
        var sc = lp.scale || 1, per = lp.perRow || 7, step = (lp.step || 34) * sc;
        if (!s.posLogged) { s.posLogged = true; clog(s.type + ': gridx=' + lp.gridx + ' gridy=' + lp.gridy + ' step=' + Math.round(step) + ' cnt=' + cnt + ' (fixed base)'); }
        for (var i = 0; i < cnt; i++) {
          var ci = F.GCH.call(parent, i); if (!ok(ci)) continue;
          var col = i % per, row = (i / per) | 0;
          try { F.SAP.call(ci, [lp.gridx + col * step, lp.gridy + lp.rowdir * row * step]); } catch (e) {}
          if (sc !== 1) { try { F.SCL.call(ci, [sc, sc, sc]); } catch (e) {} }
        }
      }

      F.uia.hook({ onEnter: function (a) { this.p = a[0]; }, onLeave: function () { if (!ICON_ON) return; try { if (ok(this.p)) layout(this.p); } catch (e) { if (clsLog < 12) { clsLog = 12; clog('layout err ' + (e && e.stack || e)); } } } });
      clog('panel-aware layout hooked — fight; I will log each presenter\'s classified type');
    } catch (e) { clog('resolve err ' + (e && e.stack || e)); }
    return true;
  }
  var t = 0; (function poll() { try { if (go()) return; } catch (e) { clog('go threw ' + e); } if (++t < 40) setTimeout(poll, 2000); else clog('gave up'); })();
})();

/* iOS "Mods" tab — port of the Android ffec-mods-tab (ffec-mods.js ~7266-7847).
 * Tab: Privacy (13) dropped from the Settings window's tab list, a NEW tab MODS (100) appended at the end (below
 * Chat Settings). Page: MODS is shown as the Game page (presenter told GAME); the Game page's own sections are hidden
 * and one copy per mod of its "Auto-convert" section (pfb_out_game_option_section_weapon) is shown instead. Any other
 * tab puts the Game page back. Switch flips (SwitchButton.<Start>b__22_0) write Documents/ffec/ffec-features.json.
 * Assumes makeIl2 + __MAP (ffec-namemap-modstab.json) defined above. All Unity work runs on the main thread (hooks,
 * or the CanvasUpdateRegistry.PerformUpdate per-frame pump). */
(function modstab() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(modstab, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, il2 = makeIl2(base, __MAP);
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-modstab.log';
  try { var mk = new NativeFunction(Module.findGlobalExportByName('mkdir'), 'int', ['pointer', 'int']); mk(Memory.allocUtf8String(HOME + '/Documents'), 0x1ff); mk(Memory.allocUtf8String(GD), 0x1ff); } catch (e) {}
  var nlog = 0;
  function mlog(s) { if (nlog++ > 400) return; try { send(s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }

  var MODS = 100, GAME = 0, PRIVACY = 13;
  // stepper rows (Command.UI.NumericStepper copied from the Sound tab): integer units min..max by step; fmt = the shown
  // text, save = the value written to ffec-features.json, load = the units for the saved value
  var TURBO = { min: 100, max: 300, step: 25, fmt: function (c) { return 'x' + (c / 100).toFixed(2); }, save: function (c) { return Math.round(c / 25) / 4; },
                load: function (j) { return Math.round(Math.min(3, Math.max(1, Number(j.turbo) || 1)) * 4) * 25; } };
  var LBSPEED = { min: 150, max: 600, step: 50, fmt: function (c) { return 'x' + (c / 100).toFixed(1); }, save: function (c) { return c / 100; },
                  load: function (j) { var v = Number(j.speed); if (!(v >= 1.5 && v <= 6)) v = 6; return Math.round(v * 2) * 50; } };
  var RETRY_V = ['ask', 'retry', 'quit'], RETRY_T = ['Ask', 'Retry', 'Quit'];
  var RETRY = { min: 0, max: 2, step: 1, fmt: function (c) { return RETRY_T[c] || 'Ask'; }, save: function (c) { return RETRY_V[c] || 'ask'; },
                load: function (j) { var i = RETRY_V.indexOf(j.storyretry); return i < 0 ? 0 : i; } };
  var ITEMS = [
    { key: 'iconrows', title: 'Buff/Debuff Icons', label: 'Show all icons',
      desc: 'Every buff and debuff at once, 7 to a row, up to 3 rows, instead of 6 at a time. From the next fight.' },
    { key: 'bufftimers', title: 'Buff/Debuff Icons', sub: true, label: 'Countdown on icons (timers)',
      desc: 'A seconds countdown on each buff, debuff and status icon for its last 9 seconds.' },
    { key: 'atbeven', title: 'ATB Segments', label: 'Even ATB segments',
      desc: 'Extra ATB (from memoria etc.) gets segments as wide as the normal ones; shows up to 10. From the next fight.' },
    { key: 'lbskip', title: 'Animation Skips', label: 'Limit Break skip button',
      desc: 'Solo fights: a skip button on your limit breaks. Races to the final hit, shows it and its damage, then ends.' },
    { key: 'bossskip', title: 'Animation Skips', sub: true, label: 'Enemy Skill skip button',
      desc: 'Solo fights: a skip button on boss skills. Races to the last hit, shows it and its damage, then ends.' },
    { key: 'enemy', title: 'Animation Skips', sub: true, label: 'Boss movie skip button',
      desc: 'A skip button on boss skill movies in battle. Solo fights.' },
    { key: 'battleautoskip', title: 'Animation Skips', sub: true, def: false, label: 'Press skip by itself',
      desc: 'Limit breaks, enemy skills and battle movies skip on their own. Solo fights.' },
    { key: 'intro', title: 'Battle', def: false, label: 'Auto-skip battle intros',
      desc: 'Solo fights: the boss entrance plays briefly, then skips.' },
    { key: 'speed', kind: 'stepper', st: LBSPEED, title: 'Battle Speed', label: 'Limit break speed',
      desc: 'How fast a skipped limit break or enemy skill races to its end, from x1.5 to x6.0 (x6.0 = as before).' },
    { key: 'turbo', kind: 'stepper', st: TURBO, title: 'Battle Speed', sub: true, label: 'Battle speed',
      desc: 'Solo fights run faster on top of the game\'s own speed button, from x1 (normal speed) to x3. From the next fight.' },
    { key: 'drawmovieskip', title: 'Draws', def: false, label: 'Skip button on weapon/outfit movies',
      desc: 'New weapon and outfit movies get a skip button.' },
    { key: 'introautotap', title: 'Draws', sub: true, def: false, label: 'Auto-tap when Cloud faces the enemy',
      desc: "The draw intro's standoff goes on by itself." },
    { key: 'drawoutfit', title: 'Draw Intro Outfit', label: 'Matching outfit + sword', excl: 'drawoutfitmix',
      desc: 'Draw intros show the swordsman in a random outfit holding that outfit\'s own sword.' },
    { key: 'drawoutfitmix', title: 'Draw Intro Outfit', sub: true, label: 'Random outfit + sword', def: false, excl: 'drawoutfit',
      desc: 'A random outfit and a random sword, picked separately. Only one of these two can be on.' },
    { key: 'drawch_cloud', title: 'Draw Intro Swordsman', label: 'Cloud',
      desc: 'Who fights in the draw intro: one of the characters switched on here, picked at random each time (all off: Cloud), in one of his outfits with the sword set above.' },
    { key: 'drawch_zack', title: 'Draw Intro Swordsman', sub: true, label: 'Zack', def: false, desc: 'Zack in one of his outfits.' },
    { key: 'drawch_ysephiroth', title: 'Draw Intro Swordsman', sub: true, label: 'Young Sephiroth', def: false, desc: 'Sephiroth (Shinra\'s Hero) in one of his outfits.' },
    { key: 'drawch_sephiroth', title: 'Draw Intro Swordsman', sub: true, label: 'Sephiroth', def: false, desc: 'Sephiroth (Original) in one of his outfits.' },
    { key: 'drawch_angeal', title: 'Draw Intro Swordsman', sub: true, label: 'Angeal', def: false, desc: 'Angeal in one of his outfits.' },
    { key: 'drawch_glenn', title: 'Draw Intro Swordsman', sub: true, label: 'Glenn', def: false, desc: 'Glenn in one of his outfits, with his axe.' },
    { key: 'drawch_matt', title: 'Draw Intro Swordsman', sub: true, label: 'Matt', def: false, desc: 'Matt in one of his outfits.' },
    { key: 'stampskip', title: 'Stamp Sheet', def: false, label: 'Skip the chocobo stamp movie',
      desc: "The stamp sheet movie's skip button skips all of it." },
    { key: 'stampsheetskip', title: 'Stamp Sheet', sub: true, label: 'Skip to the final stamp',
      desc: 'Tap the screen while the stamp sheet after a draw is stamping: it races to the last stamp.' },
    { key: 'menuspeed', title: 'Menu Behaviour', def: false, label: 'Faster menu animations',
      desc: 'Menu pop-ups and panel slides play twice as fast.' },
    { key: 'unlockskip', title: 'Skips', def: false, label: 'Skip button on new limit break movies',
      desc: 'The movie for a newly unlocked limit break gets a skip button.' },
    { key: 'tutorialskip', title: 'Skips', sub: true, def: false, label: 'Close tutorials automatically',
      desc: 'Picture tutorials (like "Force Gauge: Eclipse") close by themselves. Help opened with a ? button stays.' },
    { key: 'noticesnew', title: 'Notices', label: 'Open only for new notices',
      desc: 'The notices window opens by itself after login only when there\'s a notice you haven\'t read. The notices button still opens it.' },
    { key: 'fastdl', title: 'Downloads', label: 'Fast downloads',
      desc: 'Up to 32 downloads at once instead of 8 while the game starts up. From the next time the game starts.' },
    { key: 'partyshare', title: 'Party Copy / Paste', label: 'Team codes',
      desc: 'Copy also gets the team\'s Reunion code (on the clipboard). Paste opens Paste/Import: Paste puts this device\'s copied team in the slot, Import brings in a team by its code.' },
    { key: 'homemusic', title: 'Home Music', label: 'Music box on Home',
      desc: 'A drop-up box in the bottom-right corner of Home: pick the song for Home and the menus that share it (or silence).' },
    { key: 'gcskip', title: 'Speed-ups', label: 'Faster screen changes',
      desc: 'Skips the extra memory clean-up the game runs right after the one Unity already did on a screen change (a 0.1-0.25 s hitch).' },
    { key: 'fastsave', title: 'Speed-ups', sub: true, label: 'No freeze after login',
      desc: 'The NEW badges of co-op battles are saved once instead of once per battle (a ~3 s freeze after some server replies).' },
    { key: 'exchangemax', title: 'Speed-ups', sub: true, label: 'Exchange up to 9,999',
      desc: "The exchange shop's quantity picker goes up to 9,999 instead of 999." },
    { key: 'guildtabs', title: 'Speed-ups', sub: true, label: 'Fast Guild Records tabs',
      desc: "Guild Records' Guild / Individual switch without the short freeze." },
    { key: 'homeloop', title: 'Fixes', label: 'No black flash on one wallpaper',
      desc: 'With a single Home wallpaper, the movie keeps playing instead of fading through black every few seconds.' },
    { key: 'drawlist', title: 'Fixes', sub: true, label: 'Victory Draw list taps',
      desc: 'A tap in the Victory Draw list opens the draw you tapped, also after scrolling.' },
    { key: 'steadytabs', title: 'Fixes', sub: true, label: 'Stage cards stay on your tab', def: false,
      desc: "Event stage cards stop flipping between Rewards and Battle Effects every 5 seconds." },
    { key: 'eventseen', title: 'Fixes', sub: true, def: false, label: 'Skip Reunion card intros',
      desc: "Reunion's event cards open straight away, without the first-time intro movie and Event Info sheet." },
    { key: 'makoheader', title: 'Fixes', sub: true, label: 'Mako Gem tab header',
      desc: "Mako Gem Exchange's header shows the open tab's own gems instead of every gem." },
    { key: 'synthpages', title: 'Fixes', sub: true, label: 'Synthesis card fixes',
      desc: 'Synthesis cards keep their orb animation, and page 2 no longer shows blank "--" cards after Claim All.' },
    { key: 'exshadow', title: 'Fixes', sub: true, label: 'Text shadows',
      desc: 'A soft shadow under text on Exchange tiles, in the shop window and in the Menu, so it reads on busy art.' },
    { key: 'menuclean', title: 'Fixes', sub: true, label: 'Hide Season Pass in the Menu',
      desc: 'The Menu window no longer shows the Season Pass button.' },
    { key: 'bonustabs', title: 'Fixes', sub: true, label: 'Party screen event tabs',
      desc: "The Party screen no longer shows a tab for every open event; a fight from one of Reunion's cards shows its own event's bonus tab." },
    { key: 'lbkeep', title: 'Battle Fixes', label: 'Keep ally Limit gauge boosts',
      desc: "An ally skill's Limit gauge boost isn't lost when the receiving character is in the middle of an action." },
    { key: 'maxdamage', title: 'Max Damage Challenge', label: 'Fight on the phone',
      desc: 'Max Damage Challenge fights run on the phone instead of a battle server (our servers have none).' },
    { key: 'text', title: 'Scenes', label: 'Faster story text', def: false,
      desc: 'Story text types three times as fast.' },
    { key: 'storyskip', title: 'Scenes', sub: true, label: 'Auto-skip story scenes', def: false,
      desc: 'Story scenes and battle dialogue skip on their own where the game offers SKIP.' },
    { key: 'storychoice', title: 'Scenes', sub: true, label: 'Random story choices', def: false,
      desc: 'A story choice window gets one of its choices picked at random.' },
    { key: 'storyretry', kind: 'pips', st: RETRY, title: 'Story Battles', label: 'When you lose a story battle',
      desc: 'Takes effect right away.' },
    { key: 'dungeonspeed', title: 'Story Battles', sub: true, label: 'Dungeon speed in story dungeons', def: false,
      desc: "The game's Dungeon Movement Speed setting works in story dungeons too, while you have the controls." },
    { key: 'chapternames', title: 'Story Screen', label: 'Show chapter names', def: false,
      desc: 'Chapter names in the Story chapter list.' },
    { key: 'storyheading', title: 'Story Screen', sub: true, label: 'Title name as the Story heading', def: false,
      desc: "The Story screen's heading shows the title's name (from the next time the screen opens)." }
  ];
  function readFeat() { try { return JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); } catch (e) { return {}; } }
  function writeFeat(k, v) { var j = readFeat(); if (j[k] === v) return; j[k] = v; try { var f = new File(FF, 'w'); f.write(JSON.stringify(j, null, 2)); f.close(); mlog(k + ' -> ' + v); } catch (e) { mlog('write: ' + e); }
    if (globalThis.ffecOnFlag) try { globalThis.ffecOnFlag(k, v); } catch (e) { mlog('onFlag ' + k + ': ' + e); } }
  // a switch's saved state; a key=value row is on while the key holds that value
  function isOn(j, it) { var kv = it.key.split('='); if (kv.length === 2) return j[kv[0]] === kv[1]; return it.def === false ? j[it.key] === true : j[it.key] !== false; }
  // a switch flipped: a key=value row writes its value when on, and "ask" when off (only if it still held its value)
  function saveItem(k, v) {
    var kv = k.split('='); if (kv.length !== 2) return writeFeat(k, v);
    if (v) return writeFeat(kv[0], kv[1]);
    if (readFeat()[kv[0]] === kv[1]) writeFeat(kv[0], 'ask');
  }
  // the Menu window's "Reunion Mods" buttons (as Android 1.9); each opens Settings with only the rows whose title is listed
  var GROUPS = [
    { name: 'Battle', icon: 'img_ui_common_icon_battle_skip', titles: ['Animation Skips', 'Battle', 'Battle Speed', 'Buff/Debuff Icons', 'ATB Segments', 'Max Damage Challenge', 'Battle Fixes'] },
    { name: 'Story', icon: 'img_ui_common_icon_news', titles: ['Scenes', 'Story Battles', 'Story Screen'] },
    { name: 'Draws', icon: 'img_ui_common_icon_gift', titles: ['Draws', 'Draw Intro Outfit', 'Draw Intro Swordsman', 'Stamp Sheet'] },
    { name: 'Menus', icon: 'img_ui_common_icon_home_bg', titles: ['Menu Behaviour', 'Skips', 'Notices', 'Downloads', 'Party Copy / Paste', 'Home Music', 'Speed-ups', 'Fixes'] }
  ];
  var YELLOW = 'img_ui_common_btn_positive_yellow';
  function inGroup(it, g) { return GROUPS.some(function (x) { return x.name === g && x.titles.indexOf(it.title) >= 0; }); }
  // win: the group the open Settings window shows (null: the whole Mods tab); pend: a group button just tapped
  var win = null, pend = null, pendAt = 0, titled = false, titleAt = 0, keepArr = [];

  // ---- native calls (instance: this, ...args, MI; statics this-less) ----
  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
  var V2 = ['float', 'float'], V3 = ['float', 'float', 'float'], R4 = ['float', 'float', 'float', 'float'], P = 'pointer';
  var F = {
    toStr: il2.cls('System.Char').method('ToString', 0).fn(),
    concat: new NativeFunction(il2.cls('System.String').method('Concat', 2).addr, P, [P, P, P]),
    inst: nf(0x7066ea4, P, [P, P, P]),                 // Object.Instantiate(Object, Transform)  static
    alive: nf(0x70664ec, 'bool', [P, P]),              // Object.op_Implicit                     static
    getName: nf(0x70666b4, P, [P, P]), setName: nf(0x7066774, 'void', [P, P, P]),
    child: nf(0x7072008, P, [P, 'int', P]), nChild: nf(0x7071900, 'int', [P, P]), parent: nf(0x706f3fc, P, [P, P]),
    go: nf(0x7060b10, P, [P, P]),                      // Component.get_gameObject
    tr: nf(0x7060ad0, P, [P, P]),                      // Component.get_transform
    active: nf(0x7062834, 'void', [P, 'bool', P]), activeSelf: nf(0x7062884, 'bool', [P, P]), activeH: nf(0x70628c4, 'bool', [P, P]),
    goComp: nf(0x7062008, P, [P, P, P]),               // GameObject.GetComponent(string)
    enabled: nf(0x70609d0, 'void', [P, 'bool', P]),    // Behaviour.set_enabled
    setText: nf(0x6fa02c0, 'void', [P, P, P]), prefH: nf(0x6fa3474, 'float', [P, P]),
    swState: nf(0x8f6050, 'void', [P, 'bool', 'bool', P]),
    rect: nf(0x706dbfc, R4, [P, P]),
    getSD: nf(0x706e08c, V2, [P, P]), setSD: nf(0x706e134, 'void', [P, V2, P]),
    getAP: nf(0x706df40, V2, [P, P]), setAP: nf(0x706dfe8, 'void', [P, V2, P]),
    getLP: nf(0x706e364, V3, [P, P]), setLP: nf(0x706e460, 'void', [P, V3, P]),
    pos: nf(0x706f694, V3, [P, P]), lossy: nf(0x7071c24, V3, [P, P]), pivot: nf(0x706e1d8, V2, [P, P]),
    lePref: nf(0x7292b20, 'void', [P, 'float', P]), leMinH: nf(0x7292a00, 'float', [P, P]), leSetMin: nf(0x7292a08, 'void', [P, 'float', P]),
    rebuild: nf(0x7293888, 'void', [P, P]),            // LayoutRebuilder.ForceRebuildLayoutImmediate  static
    srContent: nf(0x729d6f4, P, [P, P]),
    gcic: nf(0x7060f34, P, [P, P, 'bool', P]),         // GameObject.GetComponentsInChildren(Type, bool)
    setSib: nf(0x7071a00, 'void', [P, 'int', P]),      // Transform.SetSiblingIndex
    destroy: nf(0x7067114, 'void', [P, P]),            // Object.Destroy  static
    getSprite: nf(0x7155980, P, [P, P]), setSprite: nf(0x714c96c, 'void', [P, P, P]),   // Image.sprite
    findAll: nf(0x705f370, P, [P, P]),                 // Resources.FindObjectsOfTypeAll(Type)  static
    getText: nf(0x6fa01d4, P, [P, P]),                 // TMP_Text.get_text
    lgPrefH: nf(0x7292eb0, 'float', [P, P]),           // LayoutGroup.get_preferredHeight
    badge: nf(0x1fab164, 'void', [P, 'bool', 'bool', P])   // BadgeTintButton.SetBadgeEnabled
  };
  function ok(p) { return !!p && !p.isNull(); }
  function sstr(j) { var o = null; for (var i = 0; i < j.length; i++) { var c = Memory.alloc(2); c.writeU16(j.charCodeAt(i)); var one = F.toStr(c, NULL); o = o ? F.concat(o, one, NULL) : one; } return o; }
  function alive(o) { return ok(o) && !!F.alive(o, NULL); }
  function nm(t) { return il2.readStr(F.getName(t, NULL)) || ''; }
  function goOf(t) { return F.go(t, NULL); }
  function comp(t, type) { var c = F.goComp(goOf(t), sstr(type), NULL); return ok(c) ? c : null; }
  function kids(t) { var o = [], n = F.nChild(t, NULL); for (var i = 0; i < n; i++) o.push(F.child(t, i, NULL)); return o; }
  function child(t, path) {
    var parts = path.split('/');
    for (var i = 0; i < parts.length && t; i++) { var hit = null, ks = kids(t); for (var c = 0; c < ks.length && !hit; c++) if (nm(ks[c]) === parts[i]) hit = ks[c]; t = hit; }
    return t;
  }
  function setText(t, s) {
    if (!t) return;
    var ad = comp(t, 'TextMeshProLocalizeTextAdapter'); if (ad) F.enabled(ad, 0, NULL);   // keep localisation off our text
    var tm = comp(t, 'TextMeshProUGUI'); if (tm) F.setText(tm, sstr(s), NULL);
  }
  function rectH(t) { try { return F.rect(t, NULL)[3]; } catch (e) { return -1; } }
  function setH(le, h) { if (!le) return; F.lePref(le, h, NULL); try { if (F.leMinH(le, NULL) > h) F.leSetMin(le, h, NULL); } catch (e) {} }

  // ================= tab: Privacy out, Mods appended (in place, same length) =================
  function rewrite(h) {
    var n = h.add(0x18).readU32(), d = h.add(0x20), v = [], hasGame = false;
    for (var i = 0; i < n; i++) { var x = d.add(i * 4).readS32(); if (x === MODS) return; if (x === GAME) hasGame = true; v.push(x); }
    var p = v.indexOf(PRIVACY); if (!hasGame || p < 0) return;
    v.splice(p, 1); v.push(MODS);
    for (i = 0; i < n; i++) d.add(i * 4).writeS32(v[i]);
    mlog('tabs -> ' + JSON.stringify(v));
  }
  var pres = null, page = null, want = false, ours = {}, switches = {}, syncing = false, modsOn = false, leaveAt = 0, fitAt = 0, fixes = 0;
  // opened from a Menu group button: the window's tab list is just MODS (a new array; the game's own one is left alone)
  function onlyMods(h) {
    var n = h.add(0x18).readU32(), d = h.add(0x20), hasGame = false;
    for (var i = 0; i < n; i++) { var x = d.add(i * 4).readS32(); if (x === MODS && n === 1) return null; if (x === GAME) hasGame = true; }
    if (!hasGame) return null;
    var R = globalThis.ffecR; if (!R) return null;
    var arr = R.array(R.type('Command.OutGame.Option.OptionContentType'), 1); if (!ok(arr)) return null;
    arr.add(0x20).writeS32(MODS);
    keepArr.push(arr); if (keepArr.length > 8) keepArr.shift();
    return arr;
  }
  function noPrivacy(h) {
    var n = h.add(0x18).readU32(), d = h.add(0x20), v = [];
    for (var i = 0; i < n; i++) { var x = d.add(i * 4).readS32(); if (x !== PRIVACY) v.push(x); }
    if (v.length === n || !v.length) return null;
    var R = globalThis.ffecR; if (!R) return null;
    var arr = R.array(R.type('Command.OutGame.Option.OptionContentType'), v.length); if (!ok(arr)) return null;
    v.forEach(function (x, j) { arr.add(0x20 + j * 4).writeS32(x); });
    keepArr.push(arr); if (keepArr.length > 8) keepArr.shift();
    return arr;
  }
  [0x1705434, 0x170612c].forEach(function (r, i) { HOOK.attach(base.add(r), { onEnter: function (a) {
    if (i === 0) { want = false; modsOn = false; page = null; volTpl = null; }
    // a group button tapped just now: whichever of Setup / Refresh the window runs first (a window opened again
    // runs only Refresh) takes the group; Setup with no tap is the plain Settings window
    if (pend && Date.now() - pendAt < 5000) { win = pend; pend = null; titled = false; mlog('Settings opened for group ' + win + ' (' + (i ? 'Refresh' : 'Setup') + ')'); }
    else if (i === 0) win = null;
    if (win) { try { var b = onlyMods(a[1]); if (b) { a[1] = b; if (i === 0) mlog('tabs -> [MODS] (' + win + ')'); return; } } catch (e) { mlog('group tabs: ' + (e.stack || e)); } }
    // 11-26 (owner): the plain Settings window has no Mods tab (the mods open from the Menu's group buttons) and no
    // Privacy tab (it is about ads, and Reunion has none): a new tab list without Privacy
    try { var c = noPrivacy(a[1]); if (c) { a[1] = c; if (i === 0) mlog('tabs: Privacy hidden'); } } catch (e) { mlog('privacy tab: ' + (e.stack || e)); }
  } }); });
  var stAddr = base.add(0x170140c), stOrig = new NativeFunction(stAddr, 'void', [P, 'int', P]);
  HOOK.replace(stAddr, new NativeCallback(function (self, type, mi) {
    if (type !== MODS) { stOrig(self, type, mi); return; }
    try { F.setText(self.add(0x20).readPointer(), sstr(win || 'Mods'), NULL); } catch (e) { mlog('label err ' + e); }
  }, 'void', [P, 'int', P]));
  HOOK.attach(base.add(0x1705dec), { onEnter: function (a) { if (a[3].toInt32() === MODS) a[3] = ptr(GAME); } });
  HOOK.attach(base.add(0x170c26c), { onEnter: function (a) {
    var to = a[1].and(0xffffffff).toInt32(), from = a[1].shr(32).toInt32();
    if (from === MODS) a[1] = ptr(GAME).shl(32).or(to);
  } });
  HOOK.attach(base.add(0x1701d10), { onEnter: function (a) { if (want && a[1].toInt32() === GAME) a[1] = ptr(MODS); } });

  // the page on screen: the active Game page under the window's current layout
  function livePage() {
    if (!alive(pres)) return null;
    var view = pres.add(0x88).readPointer(); if (!alive(view)) return null;            // _view
    var lay = view.add(0x40).readPointer(); if (!alive(lay)) return null;              // CurrentLayoutContent
    var par = lay.add(0x20).readPointer(); if (!alive(par)) return null;               // _mainContentParent
    var ks = kids(par);
    for (var i = 0; i < ks.length; i++) if (F.activeH(goOf(ks[i]), NULL) && comp(ks[i], 'OptionMainContentGame')) return ks[i];
    return null;
  }
  function scroller() { try { var lay = pres.add(0x88).readPointer().add(0x40).readPointer(); var sr = lay.add(0x38).readPointer(); return alive(sr) ? sr : null; } catch (e) { return null; } }

  // ================= rows =================
  var DESC = 'pfb_out_game_option_parts_section_content/Content/SectionDescription', BAR = 'pfb_out_game_option_parts_section_title/BackGround',
      NAME = 'pfb_out_game_option_parts_section_content/Content/pfb_out_game_title_label_b/TitleText',
      TITLE = 'pfb_out_game_option_parts_section_title/BackGround/TitleText';
  // a sub row: no title bar, shorter by the bar's room; text block moved to the top, switch kept beside it
  var subLogs = 0;
  function subRow(t) {
    var title = child(t, 'pfb_out_game_option_parts_section_title'), cont = child(t, 'pfb_out_game_option_parts_section_content'), swT = child(t, 'pfb_out_game_toggle_switch_button');
    if (!title || !cont || !swT) { mlog('sub row: parts missing'); return; }
    var cut = -F.getAP(cont, NULL)[1];
    var swOff = F.getLP(swT, NULL)[1] - F.getLP(cont, NULL)[1];
    var h0 = rectH(t), h1 = h0 - cut;
    setH(comp(t, 'LayoutElement'), h1);
    var sd = F.getSD(t, NULL); F.setSD(t, [sd[0], sd[1] - cut], NULL);
    F.active(goOf(title), 0, NULL);
    var ap = F.getAP(cont, NULL); F.setAP(cont, [ap[0], ap[1] + cut], NULL);
    var lp = F.getLP(swT, NULL); F.setLP(swT, [lp[0], F.getLP(cont, NULL)[1] + swOff, lp[2]], NULL);
    if (subLogs++ < 2) mlog('sub row: h ' + Math.round(h0) + ' -> ' + Math.round(rectH(t)) + ' (cut ' + cut + ')');
  }
  // spacing: the game's own description-to-next gap (Game page: weapon section's description to the next bar)
  var refGap = null, gapLogs = 0;
  function wTop(t) { var p = F.pos(t, NULL), pv = F.pivot(t, NULL), sy = F.lossy(t, NULL)[1]; return p[1] + (1 - pv[1]) * rectH(t) * sy; }
  function descBottom(t) { var sy = F.lossy(t, NULL)[1], tm = comp(t, 'TextMeshProUGUI'); var th = tm ? F.prefH(tm, NULL) : rectH(t); return wTop(t) - th * sy; }
  function setSecH(t, h) {
    var top0 = (1 - F.pivot(t, NULL)[1]) * rectH(t), ks = kids(t).map(function (k) { return { k: k, off: F.getLP(k, NULL)[1] - top0 }; });
    setH(comp(t, 'LayoutElement'), h);
    var sd = F.getSD(t, NULL); F.setSD(t, [sd[0], sd[1] + (h - rectH(t))], NULL);
    var top1 = (1 - F.pivot(t, NULL)[1]) * rectH(t);
    ks.forEach(function (x) { var lp = F.getLP(x.k, NULL); F.setLP(x.k, [lp[0], top1 + x.off, lp[2]], NULL); });
  }
  function measureRef(pg) {
    if (refGap !== null) return;
    var a = child(pg, 'pfb_out_game_option_section_weapon'), b = child(pg, 'pfb_out_game_option_section_dialog_display');
    if (!a || !b || !child(a, DESC) || !child(b, BAR)) { mlog('gaps: game sections not found'); return; }
    var sy = F.lossy(a, NULL)[1], g = (descBottom(child(a, DESC)) - wTop(child(b, BAR))) / sy;
    refGap = g >= 10 && g <= 80 ? g : 33;
    mlog('gaps: game gap ' + Math.round(g) + (refGap !== g ? ' (not laid out, 33 used)' : ''));
  }
  function evenGaps(o) {
    if (refGap === null || o.gapsDone) return;
    o.gapsDone = true;
    function gaps() {
      var ch = [];
      for (var i = 0; i + 1 < o.list.length; i++) {
        var t = o.list[i].t, nx = o.list[i + 1].t;
        var d = o.list[i].bottom || child(t, DESC), nt = child(nx, o.list[i + 1].it.sub ? NAME : BAR); if (!d || !nt) continue;   // pips: below the toggles
        var gap = (descBottom(d) - wTop(nt)) / F.lossy(t, NULL)[1];
        ch.push({ t: t, h: rectH(t) + (refGap - gap), gap: gap, k: o.list[i].it.key });
      }
      return ch;
    }
    var ch = gaps();
    if (ch.some(function (x) { return Math.abs(x.gap) > 400; })) { o.gapsDone = false; if (gapLogs++ < 4) mlog('gaps: not laid out yet'); return; }
    var moved = false;
    o.list.forEach(function (x) { if (x.bottom && !x.placed) { x.placed = true; moved = true; try { placePips(x); } catch (e) { mlog('pips place: ' + e); } } });
    if (moved) ch = gaps();
    ch.forEach(function (x) { setSecH(x.t, x.h); });
    if (gapLogs++ < 2) mlog('gaps: ' + ch.map(function (x) { return x.k + ' ' + Math.round(x.gap) + '->' + Math.round(refGap); }).join(', '));
  }
  function build(pg) {
    var key = pg.toString(); if (ours[key]) return ours[key];
    var tpl = child(pg, 'pfb_out_game_option_section_weapon'); if (!tpl) { mlog('no section to copy'); return null; }
    try { measureRef(pg); } catch (e) { mlog('gaps ref: ' + e); }
    var list = [];
    ITEMS.filter(function (it) { return !win || inGroup(it, win); }).forEach(function (it) {
      if (it.kind === 'pips') {
        try { var mp = makePips(pg, it); if (mp) list.push({ t: mp.t, go: goOf(mp.t), sw: null, it: it, bottom: mp.bottom }); }
        catch (e) { mlog('pips ' + it.key + ': ' + (e.stack || e)); }
        return;
      }
      if (it.kind === 'stepper') {
        try { var ms = makeStepper(pg, it); if (ms) { setText(child(ms.t, TITLE), it.title); setText(child(ms.t, NAME), it.label); setText(child(ms.t, DESC), it.desc); list.push({ t: ms.t, go: goOf(ms.t), sw: null, it: it, al: ms.al }); } }
        catch (e) { mlog('stepper ' + it.key + ': ' + (e.stack || e)); }
        return;
      }
      try {
        var t = F.inst(tpl, pg, NULL);                        // Transform in -> Transform clone, under the page
        F.setName(goOf(t), sstr('ffec-mod-' + it.key), NULL);
        setText(child(t, TITLE), it.title);
        if (it.sub) try { subRow(t); } catch (e) { mlog('sub row ' + it.key + ': ' + e); }
        setText(child(t, NAME), it.label);
        setText(child(t, DESC), it.desc);
        var swT = child(t, 'pfb_out_game_toggle_switch_button'), sw = swT ? comp(swT, 'SwitchButton') : null;
        if (sw) switches[sw.toString()] = it.key; else mlog('row ' + it.key + ': no switch');
        list.push({ t: t, go: goOf(t), sw: sw, it: it });
      } catch (e) { mlog('row ' + it.key + ': ' + (e.stack || e)); }
    });
    mlog('built ' + list.length + ' rows');
    return (ours[key] = { list: list, hidden: [] });
  }
  // ================= Battle Turbo: the Sound tab's volume row (title, name, description, - / + and a slider) =================
  // Command.UI.NumericStepper, percent 100..300 in steps of 25, shown as "x1.00".."x3.00"; saved as "turbo" (1..3)
  var NS = { setup: nf(0x7b31e4, 'void', [P, 'bool', 'int64', 'int64', 'int64', 'int64', 'int64', 'int64', 'bool', 'int', 'bool', P]),
    setSel: nf(0x7b3f70, 'void', [P, 'int64', P]), refresh: nf(0x7b3b84, 'void', [P, P]), enable: nf(0x7b3db0, 'void', [P, 'bool', P]),
    setupEvent: nf(0x7b3444, 'void', [P, P]) };
  var NSK = il2.cls('Command.UI.NumericStepper'), NS_MI = NSK.method('Setup', 9).methodInfo(NSK.klass());
  var NSO = { selText: 0x28, maxText: 0x30, minText: 0x38, step: 0xa8, selMax: 0xb8, iSelMax: 0xe8, iSel: 0xf8, sel: 0x100, events: 0x108 };
  var steppers = {}, volTpl = null, lateSt = null, lateAt = 0;
  function rpVal(rp) { return ok(rp) ? rp.add(0x10).readS64().toNumber() : 0; }   // ReactiveProperty<long>.value
  function fmtX(c) { return 'x' + (c / 100).toFixed(2); }
  function stepperShow(st, late) {
    try {
      var S = st.it.st, c = late ? rpVal(st.h.add(NSO.sel).readPointer()) : rpVal(st.h.add(NSO.iSel).readPointer()) * st.h.add(NSO.step).readS64().toNumber();
      if (!(c >= S.min && c <= S.max)) return;
      [[NSO.selText, S.fmt(c)], [NSO.maxText, S.fmt(S.max)], [NSO.minText, S.fmt(S.min)]].forEach(function (x) { var tm = st.h.add(x[0]).readPointer(); if (alive(tm)) F.setText(tm, sstr(x[1]), NULL); });
      if (!syncing) { var v = S.save(c); if (readFeat()[st.it.key] !== v) writeFeat(st.it.key, v); }
    } catch (e) { mlog('stepper show: ' + e); }
  }
  function volumeTemplate() {
    volTpl = null;                                       // looked up fresh for every build: a row kept from an earlier
                                                         // Settings window is freed memory (Instantiate faulted -> soft lock)
    var find = function (root) { var hit = null; (function walk(t, d) { if (hit || d > 4) return; var ks = kids(t); for (var i = 0; i < ks.length && !hit; i++) { if (nm(ks[i]) === 'pfb_out_game_option_section_volume') hit = ks[i]; else walk(ks[i], d + 1); } })(root, 0); return hit; };
    try {
      var view = pres.add(0x88).readPointer();
      [0x18, 0x20].forEach(function (off) { if (volTpl) return; var l = view.add(off).readPointer(); if (!alive(l)) return; var par = l.add(0x20).readPointer(); if (alive(par)) { var h = find(par); if (h) volTpl = h; } });
    } catch (e) { mlog('stepper: page search ' + e); }
    if (volTpl) { mlog('stepper: volume row from the Sound page'); return volTpl; }
    // no Sound page made yet: the window's own Sound page PREFAB. presenter._optionContentDictionary (+0x80) is a
    // Command.SerializableDictionary<OptionContentType, OptionContentSet>: _keyValuePairs (+0x10) = List<struct {int Key;
    // OptionContentSet Value}> (16-byte entries); OptionContentSet.mainContentPrefab (+0x10) = the page prefab component.
    try {
      var dict = pres.add(0x80).readPointer(), list = ok(dict) ? dict.add(0x10).readPointer() : NULL;
      var items = ok(list) ? list.add(0x10).readPointer() : NULL, n = ok(list) ? list.add(0x18).readS32() : 0;
      for (var i = 0; i < n && i < 32 && !volTpl; i++) {
        var at = items.add(0x20 + i * 16); if (at.readS32() !== 1) continue;          // OptionContentType.Sound
        var set = at.add(8).readPointer(), pf = ok(set) ? set.add(0x10).readPointer() : NULL;
        if (alive(pf)) { var h = find(F.tr(pf, NULL)); if (h) volTpl = h; }
      }
    } catch (e) { mlog('stepper: prefab search ' + e); }
    mlog(volTpl ? 'stepper: volume row from the Sound page prefab' : 'stepper: no volume row found (Sound page or prefab)');
    return volTpl;
  }
  function makeStepper(pg, it) {
    var tpl = volumeTemplate(); if (!tpl) return null;
    var t = F.inst(tpl, pg, NULL), g = goOf(t);
    F.setName(g, sstr('ffec-mod-' + it.key), NULL); F.active(g, 1, NULL);
    var mute = child(t, 'pfb_out_game_toggle_icon_button'); if (mute) F.active(goOf(mute), 0, NULL);
    // the volume block holds two rows (BGM, then Sound Effects/Voices: _1 parts) - only the first is kept
    var seen = {};
    kids(t).forEach(function (k) { var kn = nm(k); if (seen[kn] || /_1$/.test(kn)) F.active(goOf(k), 0, NULL); seen[kn] = true; });
    var stT = child(t, 'pfb_out_game_parts_numeric_stepper'), st = stT ? comp(stT, 'NumericStepper') : null;
    if (!st) { mlog('stepper: no NumericStepper in the volume row'); F.active(g, 0, NULL); return null; }
    steppers[st.toString()] = it;
    var S = it.st, cur = S.load(readFeat());
    syncing = true;
    try { NS.setup(st, 1, S.max, cur, S.min, S.step, 0, 0, 0, 999, 0, NS_MI); } finally { syncing = false; }
    if (st.add(NSO.selMax).readS64().toNumber() < S.max) {         // pickable up to the max, as on the Sound tab
      st.add(NSO.selMax).writeS64(S.max); st.add(NSO.iSelMax).writeS64(S.max / S.step);
      syncing = true; try { NS.setSel(st, cur, NULL); NS.refresh(st, NULL); } finally { syncing = false; }
    }
    NS.enable(st, 1, NULL);
    var ed = st.add(NSO.events).readPointer(), n0 = ok(ed) ? ed.add(0x28).readS32() : 0;
    if (!n0) { NS.setupEvent(st, NULL); mlog('stepper: events wired'); }
    stepperShow({ h: st, it: it });
    mlog('stepper: ' + it.key + ' row made, ' + S.fmt(cur) + ' (events ' + n0 + ')');
    var dn = st.add(0x20).readPointer();                         // _downButton (the minus)
    var cont = child(t, 'pfb_out_game_option_parts_section_content');
    var al = { mute: mute, minus: alive(dn) ? F.tr(dn, NULL) : null, cont: cont, inner: cont ? child(cont, 'Content') : null,
               lab: child(t, 'pfb_out_game_option_parts_section_content/Content/pfb_out_game_title_label_b'), desc: child(t, DESC) };
    return { t: t, st: st, al: al };
  }
  // the label's underline and the description end as far before the minus button as the Sound tab's end before its
  // mute button (measured on the copied row itself, world units -> canvas units for the log)
  function lEdge(t) { var p = F.pos(t, NULL), pv = F.pivot(t, NULL); return p[0] - pv[0] * F.rect(t, NULL)[2] * F.lossy(t, NULL)[0]; }
  function rEdge(t) { var p = F.pos(t, NULL), pv = F.pivot(t, NULL); return p[0] + (1 - pv[0]) * F.rect(t, NULL)[2] * F.lossy(t, NULL)[0]; }
  function widenRight(e, dW) { var sx = F.lossy(e, NULL)[0], d = dW / sx, sd = F.getSD(e, NULL), pv = F.pivot(e, NULL), ap = F.getAP(e, NULL); F.setSD(e, [sd[0] + d, sd[1]], NULL); F.setAP(e, [ap[0] + d * pv[0], ap[1]], NULL); }
  function alignTo(pg, node, chain, target) {
    for (var i = 0; i < chain.length; i++) {
      var rem = target - rEdge(node); if (Math.abs(rem) < 0.5 * F.lossy(node, NULL)[0]) break;
      if (chain[i]) { widenRight(chain[i], rem); F.rebuild(pg, NULL); }
    }
    return target - rEdge(node);
  }
  function alignStepper(pg, o) {
    o.list.forEach(function (x) {
      var a = x.al; if (!a || a.done) return; a.done = true;
      try {
        if (!a.mute || !a.minus || !a.lab || !a.desc) { mlog('align: parts missing'); return; }
        var cu = F.lossy(pg, NULL)[0];                               // world units per page unit
        var muteL = lEdge(a.mute), minusL = lEdge(a.minus);
        var dLab = muteL - rEdge(a.lab), dDesc = muteL - rEdge(a.desc);
        var r1 = alignTo(pg, a.lab, [a.cont, a.inner, a.lab], minusL - dLab);
        var r2 = alignTo(pg, a.desc, [a.desc], minusL - dDesc);
        mlog('align: Sound gaps label->mute ' + (dLab / cu).toFixed(1) + 'cu (' + Math.round(dLab / cu / 0.5) + 'px), desc box->mute ' + (dDesc / cu).toFixed(1) +
             'cu; now label->minus ' + ((lEdge(a.minus) - rEdge(a.lab)) / cu).toFixed(1) + 'cu, desc->minus ' + ((lEdge(a.minus) - rEdge(a.desc)) / cu).toFixed(1) +
             'cu (left over ' + (r1 / cu).toFixed(1) + '/' + (r2 / cu).toFixed(1) + ')');
      } catch (e) { mlog('align: ' + (e.stack || e)); }
    });
  }
  HOOK.attach(NS.refresh, { onEnter: function (a) { var it = steppers[a[0].toString()]; this.st = it ? { h: a[0], it: it } : null; },
    onLeave: function () { if (!this.st) return; stepperShow(this.st); lateSt = this.st; lateAt = Date.now() + 60; } });

  // ================= pips: a copy of the Game tab's quality-level section (a Command.UI.ToggleButtonGroup of toggles) ===
  // The toggles get the item's labels (st.fmt(0..max)), extra toggles are hidden; ToggleButtonGroup.Select(ToggleButton,
  // immediate, fire) is watched for our groups and the picked index saved through st.save.
  var TBG = 'Command.UI.ToggleButtonGroup, Assembly-CSharp', TB = 'Command.UI.ToggleButton, Assembly-CSharp';
  var TG = { selIdx: nf(0x8EEEDC, 'void', [P, 'int', 'bool', 'bool', P]), cur: nf(0x8EE750, 'int', [P, P]) };
  var pipGroups = {}, treeLogged = false;
  function logTree(t, d, pre) { if (d > 5) return; kids(t).forEach(function (k) { var tm = comp(k, 'TextMeshProUGUI'); mlog('pips tree: ' + pre + nm(k) + (tm ? ' "' + tmText(tm).slice(0, 30) + '"' : '') + (F.activeSelf(goOf(k), NULL) ? '' : ' (off)')); logTree(k, d + 1, pre + '  '); }); }
  function makePips(pg, it) {
    var tpl = null;
    kids(pg).forEach(function (k) { if (tpl || /^ffec-mod-/.test(nm(k))) return; if (inKids(k, TBG).length) tpl = k; });
    if (!tpl) { mlog('pips: no section with a ToggleButtonGroup on the page'); return null; }
    var t = F.inst(tpl, pg, NULL), g = goOf(t);
    F.setName(g, sstr('ffec-mod-' + it.key), NULL); F.active(g, 1, NULL);
    if (!treeLogged) { treeLogged = true; mlog('pips: template ' + nm(tpl)); try { logTree(t, 0, ''); } catch (e) { mlog('pips tree: ' + e); } }
    var grp = inKids(t, TBG)[0], tgl = inKids(t, TB), S = it.st, n = S.max - S.min + 1;
    if (tgl.length < n) { mlog('pips: only ' + tgl.length + ' toggles, need ' + n); F.active(g, 0, NULL); return null; }
    // the quality row's extras: each toggle's "Recommended" label (recommend_text_locator*) and the section's own note
    // under the toggles ("*Changing this setting will return you to the title screen.", a top-level SectionDescription)
    tgl.forEach(function (b, i) {
      var bt = F.tr(b, NULL);
      kids(bt).forEach(function (k) { if (/^recommend_text_locator/.test(nm(k))) F.active(goOf(k), 0, NULL); });
      if (i >= n) { F.active(goOf(b), 0, NULL); return; }
      var lay = child(bt, 'Layout') || bt;
      inKids(lay, TMPT).forEach(function (tm) { setText(F.tr(tm, NULL), S.fmt(S.min + i)); });
    });
    kids(t).forEach(function (k) { if (nm(k) === 'SectionDescription') F.active(goOf(k), 0, NULL); });
    setText(child(t, TITLE), it.title); setText(child(t, NAME), it.label); setText(child(t, DESC), it.desc);
    pipGroups[grp.toString()] = it;
    var cur = S.load(readFeat()) - S.min;
    syncing = true; try { TG.selIdx(grp, cur, 1, 0, NULL); } finally { syncing = false; }
    mlog('pips: ' + it.key + ' row made (' + n + ' of ' + tgl.length + ' toggles), ' + S.fmt(S.min + cur));
    return { t: t, bottom: F.tr(grp, NULL) };
  }
  // PC layout: the toggles on the description's line, starting a third of the way along the row (the short description
  // to their left). Section children are placed by hand (setSecH keeps their offsets), so a moved group stays put.
  function placePips(x) {
    var d = child(x.t, DESC), line = child(x.t, NAME), g = x.bottom; if (!d || !line) return;
    var sy = F.lossy(d, NULL)[1], tm = comp(d, 'TextMeshProUGUI'), lh = tm ? F.prefH(tm, NULL) * sy : rectH(d) * sy;
    var dy = (wTop(d) - lh / 2) - (wTop(g) - rectH(g) * F.lossy(g, NULL)[1] / 2);
    // 11-26 (owner: the toggles overlapped the subtitle's underline): their top stays a little below the label block
    var lab = child(x.t, 'pfb_out_game_option_parts_section_content/Content/pfb_out_game_title_label_b');
    if (lab) { var limit = wTop(lab) - (rectH(lab) + 6) * F.lossy(lab, NULL)[1], top = wTop(g) + dy; if (top > limit) dy -= top - limit; }
    if (lab) dy += 15 * F.lossy(lab, NULL)[1];                        // 11-26 (owner): 30 px (15 cu) back up - it sat on the next label
    var dx = (lEdge(d) + (rEdge(line) - lEdge(d)) * 0.3) - lEdge(g);
    var ps = F.lossy(x.t, NULL), lp = F.getLP(g, NULL);
    F.setLP(g, [lp[0] + dx / ps[0], lp[1] + dy / ps[1], lp[2]], NULL);
    x.bottom = d;
    mlog('pips: moved beside the description (' + Math.round(dx / ps[0]) + ', ' + Math.round(dy / ps[1]) + ')');
  }
  HOOK.attach(base.add(0x8EDBD0), {                                 // ToggleButtonGroup.Select(ToggleButton, bool, bool)
    onEnter: function (a) { this.it = (!syncing && modsOn) ? pipGroups[a[0].toString()] : null; this.g = a[0]; },
    onLeave: function () {
      if (!this.it) return;
      try { var S = this.it.st, v = S.save(S.min + TG.cur(this.g, NULL)); if (readFeat()[this.it.key] !== v) writeFeat(this.it.key, v); } catch (e) { mlog('pips save: ' + e); }
    }
  });

  function syncSwitches(o) { var j = readFeat(); o.list.forEach(function (x) { if (x.sw) try { F.swState(x.sw, isOn(j, x.it) ? 1 : 0, 0, NULL); } catch (e) { mlog('state: ' + e); } }); }

  // scroll: the scroller's content keeps the height Game's sections gave it -> grown to fit ours, given back on leave
  var grown = null, fitLogs = 0;
  function fitContent() {
    if (!alive(page)) return;
    try { var oo = ours[page.toString()]; if (oo) evenGaps(oo); } catch (e) { mlog('gaps: ' + e); }
    var sr = scroller(); if (!sr) { if (fitLogs++ < 2) mlog('fit: no scroller'); return; }
    var content = F.srContent(sr, NULL); if (!alive(content)) return;
    for (var t = page, n = 0; ok(t) && n < 8; t = F.parent(t, NULL), n++) { try { F.rebuild(t, NULL); } catch (e) {} if (t.equals(content)) break; }
    var need = 0; kids(page).forEach(function (k) { if (F.activeSelf(goOf(k), NULL)) need += rectH(k); });
    var have = rectH(content);
    // a group window: the content keeps the hidden Game page's height -> cut to our rows (never shorter than the view)
    if (win && need > 0) {
      var vp = 0; try { vp = rectH(F.parent(content, NULL)); } catch (e) {}
      // the rows' own heights miss the gaps between them: measured from the content's top to the last row's bottom
      try {
        var low = null; kids(page).forEach(function (k) { if (!F.activeSelf(goOf(k), NULL)) return; var b = wTop(k) - rectH(k) * F.lossy(k, NULL)[1]; if (low === null || b < low) low = b; });
        if (low !== null) { var span = (wTop(content) - low) / F.lossy(content, NULL)[1]; if (span > need) need = span; }
      } catch (e) { mlog('fit span: ' + e); }
      var want2 = Math.max(need + 40, vp);
      if (have > want2 + 1) {
        var sd0 = F.getSD(content, NULL); if (!grown) grown = { content: content, y: sd0[1] };
        F.setSD(content, [sd0[0], sd0[1] - (have - want2)], NULL);
        try { var ap0 = F.getAP(content, NULL); F.setAP(content, [ap0[0], 0], NULL); } catch (e) {}
        mlog('fit: content ' + Math.round(have) + ' -> ' + Math.round(rectH(content)) + ' (rows ' + Math.round(need) + ', view ' + Math.round(vp) + ')');
        return;
      }
    }
    need = Math.max(need, rectH(page));
    if (need > 0 && have < need + 40) {
      var sd = F.getSD(content, NULL); if (!grown) grown = { content: content, y: sd[1] };
      F.setSD(content, [sd[0], sd[1] + (need - have) + 40], NULL);
      if (fitLogs++ < 4) mlog('fit: content ' + Math.round(have) + ' -> ' + Math.round(rectH(content)) + ' (sections ' + Math.round(need) + ')');
    } else if (fitLogs++ < 4) mlog('fit: content ' + Math.round(have) + ', sections ' + Math.round(need) + ' - fits');
  }

  function show(mods, quiet) {
    if (!mods) {
      Object.keys(ours).forEach(function (k) {
        var o = ours[k]; if (!o.on) return; o.on = false;
        o.list.forEach(function (x) { if (alive(x.go)) F.active(x.go, 0, NULL); });
        o.hidden.forEach(function (g) { if (alive(g)) F.active(g, 1, NULL); });
        o.hidden = [];
      });
      if (grown) { try { if (alive(grown.content)) { var sd = F.getSD(grown.content, NULL); F.setSD(grown.content, [sd[0], grown.y], NULL); } } catch (e) {} grown = null; }
      modsOn = false; return;
    }
    var lp = livePage(); if (lp) page = lp;
    if (!alive(page)) return;
    var o = build(page); if (!o) return;
    var mine = {}; o.list.forEach(function (x) { mine[x.go.toString()] = true; });
    var n2 = 0;
    kids(page).forEach(function (k) {
      var g = goOf(k); if (mine[g.toString()]) return;
      if (F.activeSelf(g, NULL)) { if (!o.hidden.some(function (h) { return h.equals(g); })) o.hidden.push(g); F.active(g, 0, NULL); n2++; }
    });
    o.list.forEach(function (x) { if (!F.activeSelf(x.go, NULL)) { F.active(x.go, 1, NULL); n2++; } });
    if (!o.gapsDone) try { F.rebuild(page, NULL); alignStepper(page, o); F.rebuild(page, NULL); evenGaps(o); F.rebuild(page, NULL); } catch (e) { mlog('gaps now: ' + e); }
    if (!o.on) { syncing = true; try { syncSwitches(o); } finally { syncing = false; } o.resyncAt = Date.now() + 200; }
    if (n2 && (!quiet || fixes++ < 10)) mlog((quiet ? 're-applied (' : 'mods page on (') + n2 + ' changes)');
    if (n2) fitAt = Date.now() + 120;
    o.on = true; modsOn = true;
  }

  HOOK.attach(base.add(0x1705c44), { onEnter: function (a) {          // ActivateContentAsync(ct, type, ...)
    var type = a[2].toInt32(), mods = type === MODS || (!!win && type === GAME);
    pres = a[0];
    if (win && !titled) titleAt = Date.now() + 60;
    if (mods) a[2] = ptr(GAME);
    want = mods;
    if (mods || type === GAME) { leaveAt = 0; try { show(mods); } catch (e) { mlog('show: ' + (e.stack || e)); } }
    else leaveAt = Date.now() + 400;                                         // other tab: put Game back once it's off screen
  } });
  [0x1704e1c, 0x1704c14].forEach(function (r) {                              // ModalWillCloseAsync / OnDestroyInternal
    HOOK.attach(base.add(r), { onEnter: function () {
      // the window may be opened again later (Refresh only): put the Game page back and take our rows away first
      try { show(false); Object.keys(ours).forEach(function (k) { ours[k].list.forEach(function (x) { if (alive(x.go)) F.destroy(x.go, NULL); }); }); } catch (e) { mlog('close: ' + e); }
      want = false; modsOn = false; win = null; titled = false; titleAt = 0; pres = null; page = null; ours = {}; switches = {}; steppers = {}; pipGroups = {}; volTpl = null; grown = null; leaveAt = 0; fitAt = 0; lateAt = 0; lateSt = null; } });
  });

  // main-thread pump (every frame; cheap when idle)
  var lastKeep = 0;
  HOOK.attach(base.add(0x7149f60), { onEnter: function () {
    if (!pres) return;
    var now = Date.now();
    try {
      if (leaveAt && now >= leaveAt) { leaveAt = 0; if (!want) show(false); }
      if (fitAt && now >= fitAt) { fitAt = 0; fitContent(); }
      if (lateAt && now >= lateAt) { lateAt = 0; if (lateSt) stepperShow(lateSt, true); }
      if (titleAt && now >= titleAt) { titleAt = 0; try { retitle(); } catch (e) { mlog('title: ' + e); } }
      if (want) {
        Object.keys(ours).forEach(function (k) { var o = ours[k]; if (o.resyncAt && now >= o.resyncAt) { o.resyncAt = 0; syncing = true; try { syncSwitches(o); } finally { syncing = false; } } });
        if (now - lastKeep > 250) { lastKeep = now; show(true, true); }
      }
    } catch (e) { if (fixes++ < 10) mlog('pump: ' + (e.stack || e)); }
  } });

  // switch flips -> flag store
  HOOK.attach(base.add(0x8f63e4), { onEnter: function (a) {
    var k = switches[a[0].toString()]; if (!k || !modsOn || syncing) return;
    var it = ITEMS.filter(function (x) { return x.key === k; })[0], v = (a[1].toInt32() & 1) === 1;
    if (v && it.excl) {
      var others = [it.excl];
      others.forEach(function (x) { if (x.split('=').length !== 2) writeFeat(x, false); });   // a key=value partner shares the key: saveItem below overwrites it
      Object.keys(ours).forEach(function (pk) { ours[pk].list.forEach(function (x) {
        if (others.indexOf(x.it.key) < 0 || !x.sw) return;
        syncing = true; try { F.swState(x.sw, 0, 0, NULL); } catch (e) { mlog('excl: ' + e); } finally { syncing = false; }
      }); });
      mlog(k + ' on - ' + others.join(', ') + ' turned off');
    }
    saveItem(k, v);
  } });
  // ================= Menu window: a "Reunion Mods" section, one button per group (Android 1.9's menu_mods) =================
  var TY = {};
  function ty(n) { if (!TY[n]) TY[n] = globalThis.ffecR.type(n); return TY[n]; }
  function arrList(a) { var o = []; if (!ok(a)) return o; var n = a.add(0x18).readU32(); for (var i = 0; i < n; i++) o.push(a.add(0x20 + i * 8).readPointer()); return o; }
  function inKids(t, typeName) { return arrList(F.gcic(goOf(t), ty(typeName), 1, NULL)); }
  var TMPT = 'TMPro.TMP_Text, Unity.TextMeshPro', ADAPT = 'Command.UI.TextMeshProLocalizeTextAdapter';
  function tmText(tm) { try { return il2.readStr(F.getText(tm, NULL)) || ''; } catch (e) { return ''; } }
  function tmSet(tm, s) { var ad = comp(tm, 'TextMeshProLocalizeTextAdapter'); if (ad) F.enabled(ad, 0, NULL); F.setText(tm, sstr(s), NULL); }
  // the Settings window's "Settings" title says the group instead
  function retitle() {
    if (titled || !win || !alive(pres)) return;
    var tms = inKids(pres, TMPT);
    for (var i = 0; i < tms.length; i++) {
      var s = tmText(tms[i]); if (s !== 'Settings' && s !== '設定') continue;
      tmSet(tms[i], 'Reunion Mods: ' + win); titled = true; mlog('title -> Reunion Mods: ' + win); return;
    }
    mlog('title: no "Settings" text (' + tms.length + ' texts)');
  }

  var CONTENT = 'pfb_out_game_design_modal/pfb_out_game_layout_base_modal/Layout/ContentArea/pfb_out_game_parts_scroll_view/ScrollView/Viewport/Content';
  var menuV = null, menuGroup = null, menuBtns = {}, menuTap = null, menuTapAt = 0, menuTry = 0, menuLogs = 0, yellow = null;
  function menuOk(gt) {
    try {
      var h = inKids(F.child(gt, 0, NULL), TMPT); if (!h.length || tmText(h[0]) !== 'Reunion Mods') return false;
      var t2 = inKids(F.child(gt, 1, NULL), TMPT);
      for (var i = 0; i < t2.length; i++) if (tmText(t2[i]) === GROUPS[0].name) return true;
      return false;
    } catch (e) { return true; }
  }
  function gridPrefH(grid) { F.rebuild(grid, NULL); var g = comp(grid, 'GridLayoutGroup'); return g ? F.lgPrefH(g, NULL) : -1; }
  function addMenu(v) {
    if (!alive(v)) return false;
    var content = child(F.tr(v, NULL), CONTENT);
    if (!content) { mlog('menu: no Content'); return true; }
    var old = child(content, 'ffec-mods-group');
    if (old) {
      if (menuGroup && old.equals(menuGroup) && menuOk(old)) return true;
      var og = goOf(old); F.active(og, 0, NULL); F.setName(og, sstr('ffec-mods-group-old'), NULL); F.destroy(og, NULL);
      mlog('menu: replaced a section the Menu had rewritten');
    }
    var tpl = child(content, 'pfb_out_game_modal_global_menu_group_mission') || F.child(content, 0, NULL);
    var h0 = rectH(tpl), p0 = -1; try { p0 = gridPrefH(F.child(tpl, 1, NULL)); } catch (e) {}
    var gt = F.inst(tpl, content, NULL), g = goOf(gt);
    F.setName(g, sstr('ffec-mods-group'), NULL); menuGroup = gt;
    // last, not first (as Reunion PC since 11-17: at the top it pushed the starter-quest guide's Wallpaper button below the locked scroll)
    F.setSib(gt, F.nChild(content, NULL) - 1, NULL);
    inKids(gt, ADAPT).forEach(function (x) { F.enabled(x, 0, NULL); });
    var hd = inKids(F.child(gt, 0, NULL), TMPT); if (hd.length) F.setText(hd[0], sstr('Reunion Mods'), NULL);
    var grid = F.child(gt, 1, NULL), tb = null, ks = kids(grid);
    ks.forEach(function (k) { if (!tb && F.activeSelf(goOf(k), NULL)) tb = k; });
    if (!tb) { mlog('menu: no button to copy'); return true; }
    ks.forEach(function (k) { if (k.equals(tb)) return; var go = goOf(k); F.active(go, 0, NULL); F.destroy(go, NULL); });
    menuBtns = {};
    // icons borrowed from the Menu's own buttons; the yellow button background looked up among the loaded sprites
    var icons = {};
    try {
      inKids(content, 'UnityEngine.UI.Image, UnityEngine.UI').forEach(function (im) {
        var sp = F.getSprite(im, NULL); if (!ok(sp)) return; var n = nm(sp); if (n.indexOf('img_ui_common_icon_') === 0) icons[n] = sp;
      });
      if (!alive(yellow)) {
        yellow = null; var t0 = Date.now(), all = arrList(F.findAll(ty('UnityEngine.Sprite, UnityEngine.CoreModule'), NULL));
        for (var q = 0; q < all.length && !yellow; q++) if (nm(all[q]) === YELLOW) yellow = all[q];
        mlog('menu: yellow button ' + (yellow ? 'found' : 'NOT loaded') + ' in ' + (Date.now() - t0) + ' ms (' + all.length + ' sprites); icons ' + Object.keys(icons).join(', '));
      }
    } catch (e) { mlog('menu: icons: ' + (e.stack || e)); }
    GROUPS.forEach(function (gr, i) {
      var bt = i === 0 ? tb : F.inst(tb, grid, NULL), bgo = goOf(bt);
      F.setName(bgo, sstr('ffec-mods-' + gr.name), NULL);
      try {
        var got = false;
        inKids(bt, 'UnityEngine.UI.Image, UnityEngine.UI').forEach(function (im) {
          var sp = F.getSprite(im, NULL); if (!ok(sp)) return; var on = nm(goOf(im));
          if (on === 'Bg') { if (yellow) F.setSprite(im, yellow, NULL); }
          else if (on === 'Icon' && nm(sp) !== 'img_ui_common_icon_caution' && icons[gr.icon]) { F.setSprite(im, icons[gr.icon], NULL); got = true; }
        });
        if (!got) mlog('menu: no icon for ' + gr.name + ' (' + gr.icon + ')');
      } catch (e) { mlog('menu: style ' + gr.name + ': ' + e); }
      try { inKids(bt, 'Command.OutGame.Home.BadgeTintButton').forEach(function (b) { F.badge(b, 0, 0, NULL); }); } catch (e) {}
      var bs = inKids(bt, 'Command.UI.SingleTapButton');
      bs.forEach(function (b) { menuBtns[b.toString()] = gr.name; var tx = b.add(0x130).readPointer(); if (alive(tx)) tmSet(tx, gr.name); });
      if (!bs.length) { var t2 = inKids(bt, TMPT); if (t2.length) tmSet(t2[0], gr.name); }
    });
    // the copy was as tall as the Missions buttons: made as tall as ours
    var p1 = -1; try { p1 = gridPrefH(grid); } catch (e) {}
    if (p0 > 0 && p1 > 0) {
      var h1 = h0 - (p0 - p1); setH(comp(gt, 'LayoutElement'), h1);
      var sd = F.getSD(gt, NULL); F.setSD(gt, [sd[0], sd[1] - (p0 - p1)], NULL);
    }
    try { F.rebuild(content, NULL); } catch (e) {}
    mlog('menu: Mods section added (' + GROUPS.length + ' buttons; height ' + Math.round(h0) + ', grid ' + Math.round(p0) + ' -> ' + Math.round(p1) + ')');
    return true;
  }
  // a group button: remember the group, then raise the Menu's own "button clicked" event with the Settings button's
  // type, exactly as Android's and Reunion PC's menu_mods do. It is raised from a REPLACEMENT of OnPointerClick (the
  // game's own call), never from a hook callback or the PerformUpdate pump: Frida fires no hooks for code run inside a
  // callback, so once the Settings window was cached (set up synchronously inside our call) its SetupOptionView hook
  // never saw it - "only the first group opens" (11-18; see CLAUDE.md).
  var menuP = null, onNext = null, lastTap = 0;
  function openGroup(gname) {
    if (Date.now() - lastTap < 700) return; lastTap = Date.now();
    if (!alive(menuV)) { mlog('menu: view gone'); return; }
    var infos = arrList(menuV.add(0x18).readPointer()), val = null;
    infos.forEach(function (inf) { if (!ok(inf)) return; var bt = inf.add(0x18).readPointer(); if (alive(bt) && nm(goOf(bt)) === 'SettingButton') val = inf.add(0x20).readS32(); });
    if (val === null) { val = 3; mlog('menu: no SettingButton by name - Settings type 3'); }
    var subj = menuV.add(0xa0).readPointer(); if (!ok(subj)) { mlog('menu: no button event'); return; }
    var R = globalThis.ffecR;
    if (!onNext) onNext = R.method(R.typeOf(subj), 'OnNext', R.BF.InstAll, { ret: 'void', args: ['int'] });
    pend = gname; pendAt = Date.now();
    onNext.call(subj, val);
    mlog('menu: ' + gname + ' opened (Settings type ' + val + ')');
  }
  var clickAddr = base.add(0x8f27fc), clickOrig = new NativeFunction(clickAddr, 'void', [P, P, P]);   // SingleTapButton.OnPointerClick
  HOOK.replace(clickAddr, new NativeCallback(function (self, ped, mi) {
    clickOrig(self, ped, mi);
    var g = menuBtns[self.toString()];
    if (g) try { openGroup(g); } catch (e) { mlog('menu open: ' + (e.stack || e)); }
  }, 'void', [P, P, P]));
  HOOK.attach(base.add(0x1588c08), { onEnter: function (a) { this.v = a[0]; }, onLeave: function () {   // GlobalMenuModalView.Setup
    menuV = this.v; try { if (addMenu(menuV) && menuLogs++ < 3) mlog('menu: section ready at Setup'); } catch (e) { if (menuLogs++ < 5) mlog('menu at Setup: ' + (e.stack || e)); }
  } });
  HOOK.attach(base.add(0x1588e40), { onEnter: function (a) { this.p = a[0]; }, onLeave: function () {   // GlobalMenuModalPresenter.ModalWillOpen
    menuP = this.p;
    try { var v = this.p.add(0x78).readPointer(); if (alive(v)) { menuV = v; if (addMenu(v) && menuLogs++ < 3) mlog('menu: section ready at ModalWillOpen'); } } catch (e) { if (menuLogs++ < 5) mlog('menu at WillOpen: ' + (e.stack || e)); }
  } });
  HOOK.attach(base.add(0x1589980), { onEnter: function (a) { try { var v = a[0].add(0x78).readPointer(); if (alive(v)) menuV = v; } catch (e) {} menuTry = 20; } });   // ModalDidOpen
  HOOK.attach(base.add(0x158a1b0), { onEnter: function () { menuP = null; menuV = null; menuGroup = null; menuBtns = {}; menuTry = 0; } });   // presenter OnDestroy
  var menuNext = 0;
  HOOK.attach(base.add(0x7149f60), { onEnter: function () {                 // main-thread pump
    if (!menuTry) return;
    try {
      var now = Date.now();
      if (menuTry && now >= menuNext) { menuNext = now + 100; menuTry--; if (addMenu(menuV)) menuTry = 0; }
    } catch (e) { menuTry = 0; if (menuLogs++ < 8) mlog('menu pump: ' + (e.stack || e)); }
  } });

  mlog('mods-tab ready (' + ITEMS.length + ' items incl. turbo slider) - close & reopen Settings, tap Mods');
})();

/* ffec-buff-timers (iOS port of the Android/Reawakened mod, ffec-mods.js ~4620-4945): a countdown on each
 * buff/debuff/status icon for its last 9 seconds. Command.Battle.StatusEffectIcon._restTime (float s, 9999 = no end)
 * is what the game counts down. Each icon gets a copy of a TextMeshPro text the battle UI already has ("ffec-timer"),
 * in a column on the icon's left edge, in its own CanvasGroup that ignores the icon's blink; its alpha follows the
 * CanvasGroups above the row (so digits vanish with the battle UI). Digits: floor(_restTime), 9..0; nothing at >= 10.
 * Rows are collected where the game lays them out (CharacterStatusEffectIconPresenter.UpdateIconsActive / Setup ->
 * _activeIconInfos), marked and read once at the next tick. Every kept object is held by a managed GCHandle (the
 * Android crash lesson: pooled icons freed after a fight). Ticks run on the main thread from the
 * CanvasUpdateRegistry.PerformUpdate per-frame pump: digits every 200 ms, their fade (row visibility) every frame. Switch: "bufftimers" (on unless false), live.
 * Assumes makeIl2 + __MAP defined above (only for String/Char helpers). */
(function bufftimers() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(bufftimers, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, il2 = makeIl2(base, __MAP);
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-bufftimers.log';
  var nlog = 0;
  function ilog(s) { if (nlog++ > 200) return; try { send('[timers] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }
  function flag(k, d) { try { var j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); return j[k] !== undefined ? j[k] !== false : d; } catch (e) { return d; } }
  var ON = flag('bufftimers', true);
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (k === 'bufftimers' && v !== ON) { ON = v; ilog('bufftimers -> ' + v + ' (live)'); } };

  var SHOW_BELOW = 10, TICK_MS = 200, NAME = 'ffec-timer';
  var RGB = [1, 1, 0.55, 1], BUFF_STROKE = [10, 45, 125], DEBUFF_STROKE = [125, 15, 25], STROKE_WIDTH = 0.15, FACE_DILATE = 0.25;
  var DIGIT_FONT = 20, DIGIT_BOX = 12, DIGIT_X = 3, DIGIT_Y = -2;
  var REST_OFF = 0xac, LIST_OFF = 0x108, L_ITEMS = 0x10, L_SIZE = 0x18, AI_ICON = 0x18, AI_POS = 0x20;

  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
  var P = 'pointer', V2 = ['float', 'float'], V3 = ['float', 'float', 'float'], C4 = ['float', 'float', 'float', 'float'];
  var F = {
    toStr: il2.cls('System.Char').method('ToString', 0).fn(),
    concat: new NativeFunction(il2.cls('System.String').method('Concat', 2).addr, P, [P, P, P]),
    alive: nf(0x70664ec, 'bool', [P, P]), getName: nf(0x70666b4, P, [P, P]), setName: nf(0x7066774, 'void', [P, P, P]),
    inst2: nf(0x7066ea4, P, [P, P, P]), inst1: nf(0x7066d64, P, [P, P]),
    tr: nf(0x7060ad0, P, [P, P]), go: nf(0x7060b10, P, [P, P]), goTr: nf(0x70626d4, P, [P, P]),
    child: nf(0x7072008, P, [P, 'int', P]), nChild: nf(0x7071900, 'int', [P, P]), parent: nf(0x706f3fc, P, [P, P]),
    active: nf(0x7062834, 'void', [P, 'bool', P]), activeH: nf(0x70628c4, 'bool', [P, P]), pos: nf(0x706f694, ['float', 'float', 'float'], [P, P]), goComp: nf(0x7062008, P, [P, P, P]), addComp: nf(0x7062684, P, [P, P, P]),
    getType: nf(0x75851bc, P, [P, P]), enabled: nf(0x70609d0, 'void', [P, 'bool', P]),
    aMin: nf(0x706dd50, 'void', [P, V2, P]), aMax: nf(0x706de9c, 'void', [P, V2, P]), pivot: nf(0x706e280, 'void', [P, V2, P]),
    setSD: nf(0x706e134, 'void', [P, V2, P]), setAP: nf(0x706dfe8, 'void', [P, V2, P]), scale: nf(0x70702f4, 'void', [P, V3, P]),
    setText: nf(0x6fa02c0, 'void', [P, P, P]), autoSize: nf(0x6fa1818, 'void', [P, 'bool', P]), fontSize: nf(0x6fa15dc, 'void', [P, 'float', P]),
    wrap: nf(0x6fa1c84, 'void', [P, 'bool', P]), align: nf(0x6fa19f8, 'void', [P, 'int', P]),
    getFSM: nf(0x6fa04c8, P, [P, P]), setFSM: nf(0x6fa04d0, 'void', [P, P, P]), setColor: nf(0x6fa07a4, 'void', [P, C4, P]),
    raycast: nf(0x71500a4, 'void', [P, 'bool', P]), maskable: nf(0x7296d34, 'void', [P, 'bool', P]),
    cgIgnore: nf(0x728971c, 'void', [P, 'bool', P]), cgIgnoreGet: nf(0x72896dc, 'bool', [P, P]), cgAlpha: nf(0x728956c, 'void', [P, 'float', P]),
    cgAlphaGet: nf(0x728952c, 'float', [P, P]), cgBlocks: nf(0x728968c, 'void', [P, 'bool', P]), cgInter: nf(0x72895fc, 'void', [P, 'bool', P]),
    matGetColor: nf(0x7034468, C4, [P, P, P]), matSetColor: nf(0x703459c, 'void', [P, P, C4, P]), matSetFloat: nf(0x70384fc, 'void', [P, P, 'float', P]),
    gcAlloc: nf(0x744ff90, P, [P, P]), gcFree: nf(0x745005c, 'void', [P, P])
  };
  function ok(p) { return !!p && !p.isNull(); }
  function sstr(j) { var o = null; for (var i = 0; i < j.length; i++) { var c = Memory.alloc(2); c.writeU16(j.charCodeAt(i)); var one = F.toStr(c, NULL); o = o ? F.concat(o, one, NULL) : one; } return o; }
  function alive(o) { return ok(o) && !!F.alive(o, NULL); }
  function nm(t) { return il2.readStr(F.getName(t, NULL)) || ''; }
  function comp(goOrNull, type) { if (!ok(goOrNull)) return null; var c = F.goComp(goOrNull, sstr(type), NULL); return ok(c) ? c : null; }
  // managed GCHandle: keeps the managed wrapper from being collected/reused while we hold its pointer
  function hold(o) { return ok(o) ? F.gcAlloc(o, NULL) : null; }
  function drop(h) { if (!h || h.isNull()) return; try { var cell = Memory.alloc(8); cell.writePointer(h); F.gcFree(cell, NULL); } catch (e) {} }

  var icons = {}, source = null, sourceH = null, CGTYPE = null, logs = 0, fails = 0;
  function dropEntry(e) { drop(e.hIcon); drop(e.hText); drop(e.hGroup); drop(e.hRow); e.hIcon = e.hText = e.hGroup = e.hRow = null; e.row = null; }

  // a TextMeshPro text from the battle UI to copy: the first under the presenter's panel (names, HP...)
  function findTMP(root) {
    var q = [root], seen = 0;
    while (q.length && seen < 400) {
      var t = q.shift(); seen++;
      if (nm(t) !== NAME) { var c = comp(F.go(t, NULL), 'TextMeshProUGUI'); if (c) return { c: c, t: t }; }
      for (var i = 0, n = F.nChild(t, NULL); i < n; i++) q.push(F.child(t, i, NULL));
    }
    return null;
  }
  function findSource(p) {
    if (alive(source)) return source;
    for (var t = F.tr(p, NULL), d = 0; d < 6 && ok(t); d++, t = F.parent(t, NULL)) {
      var f = findTMP(t);
      if (f) { drop(sourceH); source = f.c; sourceH = hold(source); ilog('text to copy: ' + nm(f.t) + ' (under ' + nm(t) + ')'); return source; }
    }
    return null;
  }
  function cgType(icon) {                                // harvest System.Type of CanvasGroup from a live one (3.10 Route A)
    if (CGTYPE) return CGTYPE;
    for (var x = F.tr(icon, NULL), d = 0; d < 24 && ok(x); d++, x = F.parent(x, NULL)) { var g = comp(F.go(x, NULL), 'CanvasGroup'); if (g) { CGTYPE = F.getType(g, NULL); ilog('CanvasGroup type harvested'); return CGTYPE; } }
    return null;
  }
  function makeText(icon) {
    var it = F.tr(icon, NULL), go = F.inst2(F.go(source, NULL), it, NULL);
    F.setName(go, sstr(NAME), NULL);
    var tr = F.goTr(go, NULL), text = comp(go, 'TextMeshProUGUI');
    var ad = comp(go, 'TextMeshProLocalizeTextAdapter'); if (ad) F.enabled(ad, 0, NULL);
    F.aMin(tr, [0, 0], NULL); F.aMax(tr, [0, 1], NULL); F.pivot(tr, [0.5, 0.5], NULL);
    F.setSD(tr, [DIGIT_BOX, 0], NULL); F.setAP(tr, [DIGIT_X, DIGIT_Y], NULL); F.scale(tr, [1, 1, 1], NULL);
    try { F.autoSize(text, 0, NULL); F.fontSize(text, DIGIT_FONT, NULL); F.wrap(text, 0, NULL); F.align(text, 514, NULL); F.raycast(text, 0, NULL); F.maskable(text, 0, NULL); } catch (e) { if (fails++ < 4) ilog('text setup: ' + e); }
    var g = null, T = cgType(icon);
    if (T) try {
      g = comp(go, 'CanvasGroup'); if (!g) g = F.addComp(go, T, NULL);
      if (ok(g)) { F.cgIgnore(g, 1, NULL); F.cgAlpha(g, 1, NULL); F.cgBlocks(g, 0, NULL); F.cgInter(g, 0, NULL); } else g = null;
    } catch (e) { g = null; if (fails++ < 4) ilog('canvas group: ' + e); }
    F.setText(text, sstr(' '), NULL);
    F.active(go, 1, NULL);
    return { text: text, group: g };
  }
  // two stroke materials (buff / debuff) shared by every digit, made once from the copied text's material
  var MATS = {}, MATH = {};
  function sharedMat(positive) {
    var k = positive ? 'b' : 'd';
    if (MATS[k] && alive(MATS[k])) return MATS[k];
    var m = F.inst1(F.getFSM(source, NULL), NULL), st = positive ? BUFF_STROKE : DEBUFF_STROKE;
    F.matSetColor(m, sstr('_OutlineColor'), [st[0] / 255, st[1] / 255, st[2] / 255, 1], NULL);
    F.matSetFloat(m, sstr('_OutlineWidth'), STROKE_WIDTH, NULL); F.matSetFloat(m, sstr('_FaceDilate'), FACE_DILATE, NULL);
    drop(MATH[k]); MATH[k] = hold(m); MATS[k] = m;
    ilog('shared ' + (positive ? 'buff' : 'debuff') + ' digit material made');
    return m;
  }
  function setColour(text, positive) { F.setColor(text, RGB, NULL); try { F.setFSM(text, sharedMat(positive), NULL); } catch (e) { if (fails++ < 4) ilog('material: ' + e); } }

  // visibility of a row: the CanvasGroups above it, alphas multiplied up to the first that ignores its parents
  var rowGroups = {}, visVal = {};
  function groupsAbove(t) {
    var k = t.toString(), have = rowGroups[k];
    if (have && have.every(function (g) { return alive(g); })) return have;
    var out = [];
    for (var d = 0, x = t; d < 24 && ok(x); d++, x = F.parent(x, NULL)) { var g = comp(F.go(x, NULL), 'CanvasGroup'); if (g) { out.push(g); if (F.cgIgnoreGet(g, NULL)) break; } }
    if (have) have.hs.forEach(drop);
    out.hs = out.map(hold); rowGroups[k] = out;
    return out;
  }
  globalThis.__ffecTimersHide = function () {
    Object.keys(icons).forEach(function (k) { var e = icons[k]; try { if (e.group && e.alpha !== 0 && alive(e.group)) { F.cgAlpha(e.group, 0, NULL); e.alpha = 0; } } catch (x) {} });
    rowFrame = {};
  };

  // rows: an icon shows a digit only while it is in a live presenter's CURRENT _activeIconInfos (re-read from memory
  // every tick - the game reshuffles its pooled icons between panels on a character hop without always re-running
  // UpdateIconsActive/Setup, so a list remembered from the last layout went stale: Cloud's countdown on Aerith's icon)
  // and is active on screen.
  var pres = {}, live = {}, moveLogs = 0;
  function entry(ip, pos, pk) {
    var k = ip.toString(), e = icons[k];
    if (!e) e = icons[k] = { icon: ip, hIcon: hold(ip), text: null, group: null, row: null, hRow: null, shown: -2, alpha: -1, colour: null };
    if (e.pk && e.pk !== pk && e.shown >= 0 && moveLogs++ < 20) ilog('icon ' + k.slice(-5) + ' moved panel ' + e.pk.slice(-5) + ' -> ' + pk.slice(-5) + ' while showing ' + e.shown);
    if (e.row && e.pk !== pk) { drop(e.hRow); e.hRow = null; e.row = null; }       // new row: its fade groups re-found
    e.positive = pos; e.pk = pk;
  }
  function readLists() {
    live = {};
    Object.keys(pres).forEach(function (pk) {
      var r = pres[pk];
      if (!alive(r.o)) { drop(r.h); delete pres[pk]; return; }
      var lp = r.o.add(LIST_OFF).readPointer(); if (lp.isNull()) return;
      var arr = lp.add(L_ITEMS).readPointer(), n = lp.add(L_SIZE).readS32(); if (arr.isNull() || n < 0 || n > 64) return;
      for (var i = 0; i < n; i++) {
        var info = arr.add(0x20 + i * 8).readPointer(); if (info.isNull()) continue;
        var ip = info.add(AI_ICON).readPointer(); if (ip.isNull()) continue;
        var pos = info.add(AI_POS).readU8() !== 0;
        live[ip.toString()] = true; entry(ip, pos, pk);
      }
    });
  }
  // a shown digit's alpha = the fade of the groups above its row; run EVERY frame (character hops fade the row out
  // between 200 ms ticks - the digit lingered a frame or two). Per-row result cached within the same frame.
  var frame = 0, rowFrame = {};
  function applyVis(e) {
    if (!e.group || !alive(e.group)) return;
    var a;
    if (globalThis.__ffecLB) a = 0;
    else {
      if (!e.row) { var r = F.parent(F.tr(e.icon, NULL), NULL); if (!ok(r)) return; e.row = r; e.hRow = hold(r); }
      if (!alive(e.row)) return;
      var k = e.row.toString();
      if (rowFrame[k] !== frame) { rowFrame[k] = frame; visVal[k] = groupsAbove(e.row).reduce(function (x, g) { return x * F.cgAlphaGet(g, NULL); }, 1); }
      a = visVal[k];
    }
    if (Math.abs(a - e.alpha) > 0.01) { F.cgAlpha(e.group, a, NULL); e.alpha = a; }
  }
  function visPass() {
    frame++;
    for (var k in icons) { var e = icons[k]; if (e.text && e.act && e.shown >= 0) try { applyVis(e); } catch (x) {} }
  }
  function tick() {
    if (!ON) {                                             // off: hide what was shown
      Object.keys(icons).forEach(function (k) { var e = icons[k]; if (e.text && e.shown !== -1 && alive(e.text)) { if (e.act !== false) { F.active(F.go(e.text, NULL), 0, NULL); e.act = false; } e.shown = -1; } });
      return;
    }
    readLists();
    Object.keys(icons).forEach(function (k) {
      var e = icons[k];
      try {
        if (!alive(e.icon)) { dropEntry(e); delete icons[k]; return; }
        var listed = !!live[k] && !!F.activeH(F.go(e.icon, NULL), NULL);
        if (!listed && !e.text) return;
        var rest = e.icon.add(REST_OFF).readFloat();
        var digit = (listed && rest > 0 && rest < SHOW_BELOW) ? Math.floor(rest) : -1;
        if (digit >= 0 && (!e.text || !alive(e.text))) {
          if (!alive(source)) return;
          var made = makeText(e.icon);
          drop(e.hText); drop(e.hGroup);
          e.text = made.text; e.group = made.group; e.hText = hold(e.text); e.hGroup = hold(e.group); e.shown = -2; e.alpha = -1; e.colour = null; e.act = true;
          if (logs++ < 3) ilog('timer added to an icon (' + rest.toFixed(1) + ' s left)');
        }
        if (!e.text) return;
        if (digit >= 0 && e.colour !== e.positive) { setColour(e.text, e.positive); e.colour = e.positive; }
        if (digit !== e.shown) {
          if (!alive(e.text)) { drop(e.hText); e.text = null; return; }
          var want = digit >= 0;
          if (want) F.setText(e.text, sstr(String(digit)), NULL);
          if (e.act !== want) { F.active(F.go(e.text, NULL), want ? 1 : 0, NULL); e.act = want; }
          e.shown = digit;
        }
        if (digit >= 0) applyVis(e);
      } catch (err) { if (fails++ < 8) ilog('tick: ' + err); dropEntry(e); delete icons[k]; }
    });
  }
  var pendingRows = {};
  function readPending() {
    var ks = Object.keys(pendingRows); if (!ks.length) return;
    var rows = pendingRows; pendingRows = {};
    ks.forEach(function (k) {
      var r = rows[k];
      try { if (alive(r.o)) { findSource(r.o); if (!pres[k]) { pres[k] = r; return; } } } catch (e) { if (fails++ < 8) ilog('track: ' + e); }
      drop(r.h);
    });
  }
  [0xfb3404, 0xfaefdc].forEach(function (rva) {          // UpdateIconsActive / Setup(ICharacter)
    HOOK.attach(base.add(rva), { onEnter: function (a) { this.p = a[0]; }, onLeave: function () {
      if (!ON) return;
      var k = this.p.toString(); if (!pendingRows[k]) try { pendingRows[k] = { o: this.p, h: hold(this.p) }; } catch (e) { if (fails++ < 8) ilog('mark: ' + e); }
    } });
  });
  var lastTick = 0, offShown = true;
  HOOK.attach(base.add(0x7149f60), { onEnter: function () {      // main-thread pump (CanvasUpdateRegistry.PerformUpdate)
    if (ON) try { visPass(); } catch (e) {}
    var now = Date.now(); if (now - lastTick < TICK_MS) return; lastTick = now;
    var any = false; for (var k in pres) { any = true; break; } if (!any) for (var k2 in pendingRows) { any = true; break; }
    if (!any || (!ON && offShown)) return; offShown = !ON;
    try { readPending(); } catch (e) { if (fails++ < 8) ilog('rows: ' + e); }
    try { tick(); } catch (e) { if (fails++ < 8) ilog('tick: ' + e); }
  } });
  ilog('ready (on=' + ON + ')');
})();

/* ffec-atbeven (iOS port of the Android/Reunion mod, ffec-mods.js ~4938-5170): extra max ATB (memoria etc.) gets
 * segments as wide as the normal ones. The game draws the base 7 in AtbGaugePresenter and bolts the extras on as a
 * separate AddAtbGaugePresenter squeezed to about half width. After the game's own AdjustSizeAndPosition / Setup this
 * splits the same total width evenly: gauge root + add-on gauge resized, segment lines and max-ATB glows moved. Fills
 * are the game's (sliders stretch with their rects). No segment-filled flash; all extras shown (no cap: sub-weapons give
 * up to 14). Watches only (attach onLeave) - never replaces a game method (Android crash lesson). Bars are marked and
 * laid out once per frame from the CanvasUpdateRegistry.PerformUpdate pump (before drawing). Switch "atbeven" (on unless
 * false); applied when a bar is built, so a change takes effect from the next fight. Offsets from ffec-namemap.json. */
(function atbeven() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(atbeven, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base;
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-atbeven.log';
  var nlog = 0;
  function alog(s) { if (nlog++ > 200) return; try { send('[atb] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }
  function flag(k, d) { try { var j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); return j[k] !== undefined ? j[k] !== false : d; } catch (e) { return d; } }
  var ON = flag('atbeven', true);
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (k === 'atbeven' && v !== ON) { ON = v; alog('atbeven -> ' + v + ' (from the next fight)'); } };

  // AtbGaugePresenter (M) / AddAtbGaugePresenter (A) field offsets (iOS map)
  var M = { self: 0x18, slider: 0x58, unitW: 0x60, unitPosX: 0x68, frames: 0x88, root: 0x90, add: 0xa0, loopFx: 0xa8, maxFx: 0xb0, cupY: 0xbc };
  var A = { self: 0x18, skillFx: 0x40, slider: 0x60, unitPosX: 0x68, unitFxPosX: 0x70, unitW: 0x78, frames: 0x90, cupY: 0xac };
  var M_KLASS = null;
  try { M_KLASS = base.add(0xc2924e8).readPointer().add(15490 * 8).readPointer(); } catch (e) {}
  // CAP: Android capped extras at 3 (10 total, the game's max then); sub-weapons now give up to 14 -> no cap
  var BARS = { 'pfb_ui_battle_gauge_atb': 1, 'pfb_ui_battle_gauge_atb_friend': 1 }, CAP = Infinity;

  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
  var P = 'pointer', V2 = ['float', 'float'], V3 = ['float', 'float', 'float'], R4 = ['float', 'float', 'float', 'float'];
  var F = {
    alive: nf(0x70664ec, 'bool', [P, P]), getName: nf(0x70666b4, P, [P, P]), go: nf(0x7060b10, P, [P, P]),
    activeSelf: nf(0x7062884, 'bool', [P, P]), parent: nf(0x706f3fc, P, [P, P]),
    getSD: nf(0x706e08c, V2, [P, P]), setSD: nf(0x706e134, 'void', [P, V2, P]),
    getAP: nf(0x706df40, V2, [P, P]), setAP: nf(0x706dfe8, 'void', [P, V2, P]),
    pivot: nf(0x706e1d8, V2, [P, P]), rect: nf(0x706dbfc, R4, [P, P]), pos: nf(0x706f694, V3, [P, P]), lossy: nf(0x7071c24, V3, [P, P]),
    slGet: nf(0x72a3914, 'float', [P, P]), slSet: nf(0x72a39c4, 'void', [P, 'float', P]), slFill: nf(0x72a2fa0, P, [P, P])
  };
  function ok(p) { return !!p && !p.isNull(); }
  function alive(o) { return ok(o) && !!F.alive(o, NULL); }
  function nm(t) { var s = F.getName(t, NULL); if (!ok(s)) return ''; var n = s.add(0x10).readS32(); return n > 0 && n < 256 ? s.add(0x14).readUtf16String(n) : ''; }
  function act(t) { return !!F.activeSelf(F.go(t, NULL), NULL); }
  function rp(o, off) { return o.add(off).readPointer(); }
  function arr(a) { if (!ok(a)) return []; var n = a.add(0x18).readU32(), o = []; for (var i = 0; i < n && i < 64; i++) o.push(a.add(0x20 + i * 8).readPointer()); return o; }
  function farr(a) { if (!ok(a)) return []; var n = a.add(0x18).readU32(), o = []; for (var i = 0; i < n && i < 64; i++) o.push(a.add(0x20 + i * 4).readFloat()); return o; }
  function fset(a, i, v) { a.add(0x20 + i * 4).writeFloat(v); }
  function getx(t, g) { return g(t, NULL)[0]; }
  function setx(t, g, s, x) { var v = g(t, NULL); s(t, [x, v[1]], NULL); }

  var mine = {}, origArr = {}, fails = 0, logs = 0;
  function baseline(t, g, tag) { var k = t.toString() + tag, cur = getx(t, g), m = mine[k]; return (m && Math.abs(cur - m.wrote) < 0.01) ? m.orig : cur; }
  function put(t, g, s, tag, orig, x) { setx(t, g, s, x); mine[t.toString() + tag] = { orig: orig, wrote: x }; }
  function parentIs(t, p) { try { return F.parent(t, NULL).equals(p); } catch (e) { return false; } }
  function orig(owner, off, isArr) {                    // the game's array / float before we rewrote it, per presenter
    var key = owner.toString() + ':' + off;
    if (!origArr[key]) origArr[key] = isArr ? { a: farr(rp(owner, off)) } : { n: owner.add(off).readFloat() };
    return origArr[key];
  }
  function wx(t) { var rc = F.rect(t, NULL), p = F.pos(t, NULL)[0], sc = F.lossy(t, NULL)[0], l = p + rc[0] * sc; return { l: l, r: l + rc[2] * sc, s: sc }; }

  function fix(m) {
    var self = rp(m, M.self); if (!alive(self) || !BARS[nm(self)]) return;
    // no segment-filled flash: its width is (cost - before) * _gaugeOneUnitWidth; its y parked off screen
    m.add(M.unitW).writeFloat(0); m.add(M.cupY).writeFloat(-10000);
    var add = rp(m, M.add); if (!alive(add)) return;
    add.add(A.unitW).writeFloat(0); add.add(A.cupY).writeFloat(-10000);
    var aself = rp(add, A.self);
    if (!act(aself)) {                                   // no extra ATB now: give back the game's tables if we changed them
      var kp = origArr[m.toString() + ':' + M.unitPosX];
      if (kp) { var pa = rp(m, M.unitPosX); for (var q = 0; q < kp.a.length; q++) fset(pa, q, kp.a[q]); }
      return;
    }
    var root = rp(m, M.root), fr = arr(rp(m, M.frames)), afr = arr(rp(add, A.frames));
    var nb = 1, extra = 1, i;
    for (i = 0; i < fr.length; i++) if (act(fr[i])) nb++;
    for (i = 0; i < afr.length; i++) if (act(afr[i])) extra++;
    var rootW = baseline(root, F.getSD, 'w'), addW = baseline(aself, F.getSD, 'w'), rootX = getx(root, F.getAP);
    if (!(rootW > 0 && addW > 0)) return;
    // add-on gauge: lead-in L under the base gauge's end cap + tail T after the last segment keep their size
    var upx = orig(add, A.unitPosX, true).a, unitSum = 0;
    for (i = 1; i <= extra && i < upx.length; i++) unitSum += upx[i];
    var f0 = afr[0], f0w = getx(f0, F.getSD), f0p = getx(f0, F.pivot);
    var L = extra > 1 && upx.length > 1 ? baseline(f0, F.getAP, 'x') + f0w * (0.5 - f0p) - upx[1] : 0;
    var T = addW - L - unitSum;
    if (!(L >= 0 && L < addW / 2 && T >= -2 && T < addW / 4)) { L = 0; T = 0; }
    var mfa = wx(F.parent(F.slFill(rp(m, M.slider), NULL), NULL));
    var afaT = F.parent(F.slFill(rp(add, A.slider), NULL), NULL), afa = wx(afaT), aw = wx(aself), sc = mfa.s;
    if (!(sc > 0)) return;
    var u = (afa.r - mfa.l) / sc / (nb + extra);
    var rootCur = getx(root, F.getSD), addCur = getx(aself, F.getSD);
    var newRoot = rootCur + (nb * u - (mfa.r - mfa.l) / sc);
    var a1 = mfa.l + nb * u * sc, newAdd = addCur + (afa.l - a1) / sc, Fo = (afa.l - aw.l) / sc;
    if (Fo < 0 && Fo > -1) Fo = 0;
    if (!(u > 0 && newRoot > 0 && newAdd > Fo && Fo >= 0 && Fo < newAdd / 2)) { if (fails++ < 8) alog('layout out of range: u ' + u + ' root ' + newRoot + ' add ' + newAdd + ' F ' + Fo); return; }
    var k = newRoot / rootW;
    put(root, F.getSD, F.setSD, 'w', rootW, newRoot);
    put(aself, F.getSD, F.setSD, 'w', addW, newAdd);
    try { var sep = rp(add, A.skillFx); if (alive(sep)) { var sv = F.getAP(sep, NULL); if (sv[1] > -9000) F.setAP(sep, [sv[0], -10000], NULL); } } catch (e) { if (fails++ < 8) alog('skill layer hide: ' + e); }
    function move(list, kk, wide) {
      list.forEach(function (t) {
        var x = baseline(t, F.getAP, 'x'), o = parentIs(t, root) ? 0 : rootX;
        put(t, F.getAP, F.setAP, 'x', x, o + (x - o) * kk);
        if (wide) { var w0 = baseline(t, F.getSD, 'w'); put(t, F.getSD, F.setSD, 'w', w0, w0 * kk); }
      });
    }
    move(fr, k, false); move(arr(rp(m, M.loopFx)), k, true); move(arr(rp(m, M.maxFx)), k, true);
    function scaleArr(owner, off, kk, from) { var o = orig(owner, off, true).a, a = rp(owner, off); for (var q = 0; q < o.length; q++) fset(a, q, q < from ? o[q] : o[q] * kk); }
    var r = u / ((addW - L - T) / extra);
    scaleArr(m, M.unitPosX, k, 0); m.add(M.unitW).writeFloat(0);
    scaleArr(add, A.unitFxPosX, r, 1); add.add(A.unitW).writeFloat(0);
    afr.forEach(function (t, j) { var w = getx(t, F.getSD), pv = getx(t, F.pivot); put(t, F.getAP, F.setAP, 'x', baseline(t, F.getAP, 'x'), Fo + (j + 1) * u - w * (0.5 - pv)); });
    if (logs < 12) { var a2 = wx(afaT), m2 = wx(F.parent(F.slFill(rp(m, M.slider), NULL), NULL)); alog('  fill areas: base ends ' + m2.r.toFixed(2) + ', extra starts ' + a2.l.toFixed(2) + ' (was ' + mfa.r.toFixed(2) + ' / ' + afa.l.toFixed(2) + '), unit ' + u.toFixed(1) + ', F ' + Fo.toFixed(1)); }
    if (logs++ < 12) alog(nm(self) + ': base ' + nb + ' + extra ' + extra + ' (of ' + afr.length + ' add-on lines; lead ' + L.toFixed(1) + ', tail ' + T.toFixed(1) + '), segments ' + (rootW / nb).toFixed(1) + ' / ' + ((addW - L - T) / extra).toFixed(1) + ' -> ' + u.toFixed(1));
  }

  // 10 is the cap: the add-on gauge never shows more than 3 on top of the base 7
  var realMax = {}, capLogs = 0;
  HOOK.attach(base.add(0xf9e358), { onEnter: function (a) {                 // AddAtbGaugePresenter.Refresh(int)
    if (!ON) return; var n = a[1].toInt32(); realMax[a[0].toString()] = n;
    if (n > CAP) { a[1] = ptr(CAP); if (capLogs++ < 6) alog('cap: add-on gauge ' + n + ' -> ' + CAP); }
  } });
  HOOK.attach(base.add(0xf9e5ec), { onEnter: function (a) {                 // PlayChargeCost(int,int,int,float,bool,float)
    if (!ON || a[3].toInt32() <= CAP) return; for (var q = 1; q <= 3; q++) if (a[q].toInt32() > CAP) a[q] = ptr(CAP);
  } });
  function rescale(addP) {                               // add-on slider = cost / real max -> rescaled to the 3 shown
    if (!ok(addP)) return; var rm = realMax[addP.toString()]; if (!(rm > CAP)) return;
    var sl = rp(addP, A.slider); if (!ok(sl)) return;
    F.slSet(sl, Math.min(1, F.slGet(sl, NULL) * rm / CAP), NULL);
  }
  HOOK.attach(base.add(0xf9e5c4), { onEnter: function (a) { this.p = a[0]; },  // UpdateSlider(float,float)
    onLeave: function () { if (ON) try { rescale(this.p); } catch (e) { if (fails++ < 8) alog('slider rescale: ' + e); } } });
  var O_THIS = 0x18, thisOk = 0;                         // <>c__DisplayClass0_0.<>4__this (between atbChargeModel@0x10 and isActiveAddGauge@0x20)
  HOOK.attach(base.add(0xf9fb34), { onEnter: function (a) { this.d = a[0]; },  // AtbGaugePresenter.<>c__DisplayClass0_0.<Setup>b__0
    onLeave: function () {
      if (!ON) return;
      try {
        var pr = this.d.add(O_THIS).readPointer(); if (!ok(pr)) return;
        if (M_KLASS && !pr.readPointer().equals(M_KLASS)) { if (thisOk++ === 0) alog('b__0: <>4__this at 0x18 is not an AtbGaugePresenter - lambda not used'); return; }
        rescale(rp(pr, M.add));
      } catch (e) { if (fails++ < 8) alog('slider rescale (b__0): ' + e); }
    } });

  // bars sized/set up several times in a frame are marked, laid out once before drawing (PerformUpdate pump)
  var dirty = {};
  [0xf9f598, 0xf9ec08].forEach(function (rva, i) {                                 // AdjustSizeAndPosition(float,int,int) / Setup(ICharacter)
    HOOK.attach(base.add(rva), {
      onEnter: function (a) { this.p = a[0]; if (i === 0 && ON && a[2].toInt32() > CAP) a[2] = ptr(CAP); },
      onLeave: function () { if (ON) dirty[this.p.toString()] = this.p; }
    });
  });
  HOOK.attach(base.add(0x7149f60), { onEnter: function () {
    var ks = Object.keys(dirty); if (!ks.length) return;
    var d = dirty; dirty = {};
    ks.forEach(function (k) { try { if (alive(d[k])) fix(d[k]); } catch (e) { if (fails++ < 8) alog('fix: ' + (e.stack || e)); } });
  } });
  alog('ready (on=' + ON + ')');
})();

/* ffec-max-damage (iOS port of the Android/Reunion mod, ffec-mods.js ~6047-6200, steps 1-5): the Max Damage Challenge
 * (and other solo fights the game sends to a battle server) fought on the device. Our servers have no battle server:
 * the game asks for a solo room, the server refuses, the game shows "Under maintenance". So:
 *  1. SoloPartySelectScreenParameter.Create(IDamageChallengeBattleInfo): <UsesBattleServer> (+0x9c) -> false
 *  2. SoloPartySelectScreenPresenter.ConnectBattleServerAsync(ct, battleType, partyId, stamina, targetId): not run - a
 *     finished UniTask (null source) handed back
 *  3. BattleSceneBehaviour.OnBeginExecute: NextSetupParameter (static) isMulti (+0x40) / usesBattleServer (+0x42) -> false
 *  4. BattleSystem.Setup: withLogic 1, isMulti 0, usesBattleServer 0 (the fight's logic runs here)
 *  5. the fight's total damage (TotalDamageScoreModel) goes to the server in the end request's battle id:
 *     id + (score << 20), which the private servers decode.
 * The battle-server certificate / co-op parts of the Android file (6-10) are not ported. Switch "maxdamage" (on unless
 * false), live. Assembled BEFORE ffec-turbo-logic.js so its Setup hook (step 4) runs before turbo's solo check. */
(function maxdamage() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(maxdamage, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base;
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-maxdamage.log';
  var nlog = 0;
  function dlog(s) { if (nlog++ > 200) return; try { send('[max-damage] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }
  function flag(k, d) { try { var j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); return j[k] !== undefined ? j[k] !== false : d; } catch (e) { return d; } }
  var ON = flag('maxdamage', true);
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (k === 'maxdamage' && v !== ON) { ON = v; dlog('maxdamage -> ' + v); } };
  var A = globalThis.HOOK || Interceptor;
  var SHIFT = 20, DC_TYPE = 15;
  var O = { partyUbs: 0x9c, multi: 0x40, ubs: 0x42, dcId: 0x110, reqId: 0x18, staticFields: 0xb8 };
  var BSB_IDX = 16105;
  var dcLocal = false, dcFight = false, srvSolo = false, total = 0;

  // NextSetupParameter: BattleSceneBehaviour's static field 0 (klass->static_fields @0xb8)
  function param() {
    try {
      var k = base.add(0xc2924e8).readPointer().add(BSB_IDX * 8).readPointer(); if (k.isNull()) return null;
      var sf = k.add(O.staticFields).readPointer(); if (sf.isNull()) return null;
      var p = sf.readPointer(); return p.isNull() ? null : p;
    } catch (e) { return null; }
  }
  function dcId(p) { if (!p) return 0; try { var v = p.add(O.dcId).readS64().toNumber(); return v >= 1 && v <= 1e5 ? v : 0; } catch (e) { return 0; } }

  // 1. the party screen's parameter for a Max Damage fight
  A.attach(base.add(0x1dd2bd8), { onLeave: function (r) {
    if (r.isNull() || !ON) return;
    try { r.add(O.partyUbs).writeU8(0); dlog('Max Damage party screen: UsesBattleServer -> false'); } catch (e) { dlog('! party: ' + e); }
  } });

  // 2. the battle server connection: not made, a finished task returned (UniTask {source, token}: x0/x1)
  var cbAddr = base.add(0x1db783c), RET = ['pointer', 'pointer'], ARGS = ['pointer', 'pointer', 'int', 'int64', 'int', 'int64', 'pointer'];
  var cbOrig = new NativeFunction(cbAddr, RET, ARGS);
  A.replace(cbAddr, new NativeCallback(function (self, ct, type, party, stamina, target, mi) {
    if (ON) {
      dcLocal = true; srvSolo = type !== DC_TYPE;
      dlog('battle server skipped (type ' + type + ', target ' + target + '): fought on the device');
      return [NULL, NULL];
    }
    return cbOrig(self, ct, type, party, stamina, target, mi);
  }, RET, ARGS));

  // 3. the battle scene's setup parameter
  A.attach(base.add(0x10d9410), { onEnter: function () {                                                   // BattleSceneBehaviour.OnBeginExecute
    try {
      var p = param(); if (!p || !ON) return;
      var was = 'isMulti=' + p.add(O.multi).readU8() + ' usesBattleServer=' + p.add(O.ubs).readU8(), id = dcId(p);
      if (!id) {
        if (srvSolo) { p.add(O.multi).writeU8(0); p.add(O.ubs).writeU8(0); srvSolo = false; dlog('scene for a battle-server solo fight (' + was + ') -> both off'); }
        return;
      }
      p.add(O.multi).writeU8(0); p.add(O.ubs).writeU8(0);
      dcLocal = true; dcFight = true; total = 0;
      dlog('scene for Max Damage battle ' + id + ' (' + was + ') -> both off');
    } catch (e) { dlog('! scene: ' + e); }
  } });

  // 4. the fight's logic on the device: BattleSystem.Setup(withLogic, isMulti, usesBattleServer, ...)
  A.attach(base.add(0xf0a58c), { onEnter: function (a) {
    globalThis.ffecLocalFight = null;
    if (!ON) return;
    if (!dcLocal) {
      var id = dcId(param()); if (!id) return;
      dcFight = true; total = 0; dlog('Setup for Max Damage battle ' + id + ' without a fresh start (Retry)');
    }
    dcLocal = false;
    a[1] = ptr(1); a[2] = ptr(0); a[3] = ptr(0);
    globalThis.ffecLocalFight = a[0];                 // this fight runs on the device: the skips count it as solo
    dlog('BattleSystem.Setup -> withLogic=1 isMulti=0 usesBattleServer=0');
  } });

  // 5. the score: highest total seen in the fight, sent in the end request's id
  var readT = new NativeFunction(base.add(0xe70004), 'int', ['pointer', 'pointer']), firstAdd = true;
  A.attach(base.add(0xe70604), { onEnter: function (a) { this.s = a[0]; }, onLeave: function () {         // TotalDamageScoreModel.AddTotalDamage
    if (!dcFight) return;
    try { var v = readT(this.s, NULL); if (v > total) total = v; } catch (e) {}
    if (firstAdd) { firstAdd = false; dlog('AddTotalDamage in a Max Damage fight: total ' + total); }
  } });
  [['CalculateSize', 0x2bf16f0], ['WriteTo', 0x2bf1668]].forEach(function (x) {                             // PostPvtDamageChallengeBattleEndRequest
    A.attach(base.add(x[1]), { onEnter: function (a) {
      if (!dcFight) return;
      var f = a[0].add(O.reqId), id = f.readS64();
      dcFight = false;
      if (id.compare(int64(0)) <= 0 || id.compare(int64(1 << SHIFT)) >= 0) { dlog('end request id ' + id + ' out of range: score not attached'); return; }
      if (total <= 0) { dlog('end request for battle ' + id + ': no total damage seen, sent as is'); return; }
      var sent = id.add(int64(total).shl(SHIFT));
      f.writeS64(sent);
      dlog('damage challenge end: battle ' + id + ' score ' + total + ' -> id ' + sent + ' (' + x[0] + ')');
    } });
  });
  dlog('ready (on=' + ON + ')');
})();

/* ffec-score-dungeon: dungeon-ranking (AnotherDungeon "score dungeon") fights run on the device, not a battle server.
 * On iOS the per-encounter dungeon fight posts POST /api/pvt/room/solo/create (a battle-server room); our private servers
 * have no battle server and refuse it (HTTP 400) -> "Under maintenance" (same wall co-op / Max Damage Challenge hit).
 * This is the iOS equivalent of Reunion's PC "scoreboss" branch flip (ffec-core.js): make the score-dungeon fight take
 * the LOCAL path instead of the battle-server room path.
 *
 * ENTRY. In DungeonSceneBehaviour.SetupBattleAsync (<SetupBattleAsync>d__1.MoveNext @0xC35B88) the game dispatches on
 * DungeonType; for ScoreDungeon(3) it writes usesBattleServer (the battle-server room) via the sole strb#0x42 in the
 * method (@MoveNext+0x9d0), guarded by:
 *     +0x9c0  cmp  w9, #3           ; DungeonType == 3 (ScoreDungeon)?
 *     +0x9c4  b.ne #0xC36560        ; != 3 -> generic / LOCAL path
 *     +0x9d0  strb w9, [x8, #0x42]  ; == 3 -> usesBattleServer -> battle-server room (room/solo/create -> 400)
 * We scan MoveNext for `cmp w?,#3` followed within 6 insns by `strb w?,[x?,#0x42]` (mirrors the Android fix), hook that
 * cmp, and for a ScoreDungeon fight (reg==3) force the register != 3 so b.ne is taken -> the local path; the game's own
 * on-device battle setup then runs. Only ScoreDungeon fights are affected (other types already take b.ne). Score
 * submission is handled by the END redirect below. (An earlier version hooked a hardcoded 0xC366E0 `cmp w8,#1` - the
 * wrong branch; it never fired, so fights stayed "Under maintenance". Re-derived 11-24 by disassembling MoveNext on-device.)
 *
 * END (carry-over + real scores): ScoreDungeon's BattleEndAsync ends every fight as if the battle server ran it - it
 * reads the party's HP/Limit/ATB/gauge back from battle_info (server-only -> party RESETS each fight) and copies the
 * reply's battle_input over the fight's own numbers (-> 0 scores). Crisis dungeons end in the client: keep the party
 * (carry-over between fights) and send the fight's own battle_input (real scores). Both behaviours derive from
 * DungeonTypeAnotherBehaviourBase with the same BattleEndAsync signature + vtable slot 42, and Crisis uses only base
 * fields, so we redirect DungeonTypeScoreDungeonBehaviour.BattleEndAsync (0xAC7738) -> DungeonTypeCrisisBehaviour's
 * (0xAB9A98). Crisis tags the outgoing PvtAnotherBattleEnd request dungeonType = Crisis(2); for a redirected
 * ScoreDungeon fight force it to ScoreDungeon(3) (PostPvtAnotherBattleEndRequest @0x58) so the server files it under
 * Dungeon Ranking. We detect a ScoreDungeon fight by the behaviour class at Crisis's entry. Mirrors Android's
 * score_dungeon.js part 2 and PC's ffec-dungeon-keep-party / scoreend. Not recoverable locally (battle-server only,
 * same as PC): the dungeon-clear bonuses and the final "super" boss's boosted value.
 *
 * Switch "scoredungeon" (on unless false), live for ENTRY. RVAs are for the current build (Unity 2021.3.58f1); a game
 * update invalidates them. Mid-function attach: if a future build moves the branch, re-derive 0xC366E0 from the dump + disasm. */
(function scoredungeon() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(scoredungeon, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, A = globalThis.HOOK || Interceptor, P = 'pointer';
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), P, [P]); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-scoredungeon.log', nlog = 0;
  function dlog(s) { if (nlog++ > 200) return; try { send('[score-dungeon] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }
  function flag(k, d) { try { var j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); return j[k] !== undefined ? j[k] !== false : d; } catch (e) { return d; } }
  var ON = flag('scoredungeon', true);
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (k === 'scoredungeon' && v !== ON) { ON = v; dlog('scoredungeon -> ' + v); } };

  // SetupBattleAsync's DungeonType dispatch. In <SetupBattleAsync>d__1.MoveNext (@0xC35B88) the game compares the
  // DungeonType to 3 (ScoreDungeon) and, when ==3, writes usesBattleServer via `strb w?,[x?,#0x42]` -> the battle-server
  // room (room/solo/create -> 400 -> "Under maintenance"). Mirror Android: scan for `cmp w?,#3` followed within 6 insns
  // by `strb w?,[x?,#0x42]` (the sole strb#0x42 in the method, @MoveNext+0x9d0), hook the cmp, and for a ScoreDungeon
  // fight (reg==3) force the register != 3 so b.ne is taken -> the generic local path. (The old hardcoded 0xC366E0
  // `cmp w8,#1` was the wrong branch and never fired; re-derived 11-24 by disassembling MoveNext on-device.)
  var MN = 0xC35B88, nForced = 0, found = null;
  try {
    var p = base.add(MN), off = 0, cap = 0xc00;
    while (off < cap && !found) {
      var insn; try { insn = Instruction.parse(p); } catch (e) { break; }
      if (insn.mnemonic === 'cmp' && /\bw\d+, #(0x)?3\b/.test(insn.opStr || '')) {
        var reg = (insn.opStr.match(/^(w\d+)/) || [])[1];
        var q = p.add(insn.size), ok = false;   // p = base + MN + off (next insn after the cmp)
        for (var i = 0; i < 6; i++) { var n2; try { n2 = Instruction.parse(q); } catch (e) { break; }
          if (n2.mnemonic === 'strb' && /#(0x)?42\]/.test(n2.opStr || '')) { ok = true; break; } q = q.add(n2.size); }
        if (ok && reg) found = { off: off, reg: reg, xreg: 'x' + reg.slice(1) };
      }
      off += insn.size; p = p.add(insn.size);
    }
    if (!found) { dlog('! entry branch (cmp w?,#3 -> strb [,#0x42]) not found in MoveNext'); }
    else {
      dlog('entry branch @ MoveNext+0x' + found.off.toString(16) + ' (DungeonType in ' + found.reg + ')');
      A.attach(base.add(MN + found.off), { onEnter: function () {
        if (!ON) return;
        try { if (this.context[found.xreg].toUInt32() === 3) { this.context[found.xreg] = ptr(0); if (nForced++ < 8) dlog('ScoreDungeon fight -> local (DungeonType ' + found.reg + ' forced != 3)'); } }
        catch (e) { if (nForced++ < 3) dlog('! force ' + found.reg + ': ' + e); }
      } });
      dlog('ready (on=' + ON + '): entry forced to the local path @ MoveNext+0x' + found.off.toString(16));
    }
  } catch (e) { dlog('! entry setup: ' + (e.stack || e)); }

  // ---- END. Redirect SD.BattleEndAsync -> CR.BattleEndAsync so the party carries over and the fight's own battle_input
  // (real scores) is sent, then force the outgoing request's dungeonType to 3 (ScoreDungeon) for Dungeon Ranking.
  // Installed once when scoredungeon is on at load (the redirect is a permanent swap, like Android's Interceptor.replace).
  if (ON) {
    var SD_END = 0xAC7738, CR_END = 0xAB9A98, PAE_REQ = 0x9397E8;   // dump.cs stubs (Unity 2021.3.58f1)
    var isSD = false, nFlag = 0, nFix = 0;
    try {
      // flag: at Crisis's BattleEndAsync entry, is `this` actually a ScoreDungeon behaviour (redirected)?
      A.attach(base.add(CR_END), { onEnter: function (a) {
        try { var nm = a[0].readPointer().add(0x10).readPointer().readUtf8String();   // Il2CppObject.klass@0x0 -> Il2CppClass.name@0x10
              isSD = (nm === 'DungeonTypeScoreDungeonBehaviour');
              if (nFlag++ < 4) dlog('BattleEndAsync this=' + nm + ' -> ScoreDungeon=' + isSD); }
        catch (e) { isSD = false; }
      } });
      // force dungeonType=3 on the outgoing another/battle/end request for ScoreDungeon fights
      A.attach(base.add(PAE_REQ), { onEnter: function (a) {
        try {
          if (!isSD) return;
          var req = a[0].add(0x80).readPointer();        // PvtAnotherBattleEnd.RequestParameter@0x80 (PostPvtAnotherBattleEndRequest)
          if (req.isNull()) return;
          var was = req.add(0x58).readS32();             // dungeonType_@0x58
          req.add(0x58).writeS32(3);                     // ScoreDungeon -> files under Dungeon Ranking
          if (nFix++ < 6) dlog('outgoing another/battle/end dungeonType ' + was + ' -> 3 (ScoreDungeon)');
        } catch (e) { if (nFix++ < 3) dlog('! dungeonType fix: ' + e); }
      } });
      // redirect SD.BattleEndAsync -> CR.BattleEndAsync (mirrors PC's jmp / Android's Interceptor.replace)
      A.replace(base.add(SD_END), base.add(CR_END));
      dlog('ready (on): SD.BattleEndAsync @0x' + SD_END.toString(16) + ' -> CR @0x' + CR_END.toString(16) + ' (carry-over + real battle_input + dungeonType 3)');
    } catch (e) { dlog('! END setup: ' + (e.stack || e)); }
  }
})();

/* ffec-battle-turbo (iOS port of the Android/Reunion mod, ffec-mods.js ~5563): battle speed x1-x3 on top of the game's
 * own speed setting, from the Mods tab's slider ("turbo" in ffec-features.json; 1 = off, 0.25 steps).
 * Command.Battle.BattleSystem.ApplyBattleSpeedIndex: each time the game applies its speed setting, the speed table
 * SettingData.timeScaleSetting.timeScales above index 0 (x1, kept) is multiplied - the game's own speed button still
 * works and turbo stacks on it. Only in a fight the device simulates itself (globalThis.ffecRealSolo, defined here and
 * shared with the skip mods): co-op and server-run fights stay as the game sets them. Applies from the next fight (or
 * the next press of the game's speed button). Both SettingData.Instance and the fight's OverrideSetting are scaled. */
(function turbo() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(turbo, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base;
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-turbo.log';
  var nlog = 0;
  function tlog(s) { if (nlog++ > 200) return; try { send('[turbo] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }
  var MAX = 3;
  function norm(t) { t = Number(t); if (!(t >= 1)) return 1; return Math.min(MAX, Math.round(t * 4) / 4); }
  var MULT = 1; try { MULT = norm(JSON.parse(File.readAllText(FF).replace(/^﻿/, '')).turbo); } catch (e) {}
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (k === 'turbo') { var m = norm(v); if (m !== MULT) { MULT = m; tlog('turbo -> x' + m + ' (from the next fight / speed press)'); } } };

  // ---- real solo (shared): BattleSystem.Setup(13 args) a[2] = multiplayer flag; mode @0x110 (0 = solo), battle id @0x140
  var O_MODE = 0x110, O_RES = 0x140, O_OVERRIDE = 0x118;
  var curBs = null, curMulti = false, lastKey = -1;
  var CONVERTED = {}; [11, 12, 13, 14, 15, 16, 17].forEach(function (x) { CONVERTED[x] = 1; });   // Reunion's converted battles
  function realSolo() {
    if (curMulti || !curBs) return false;
    var m = 0, r = 0; try { m = curBs.add(O_MODE).readU32(); r = curBs.add(O_RES).readS64().toNumber(); } catch (e) {}
    // a fight Fight on the phone moved onto the device (Max Damage etc.) counts as solo too: its logic runs here
    if (globalThis.ffecLocalFight && curBs.equals(globalThis.ffecLocalFight)) { if (lastKey !== -2) { lastKey = -2; tlog('battle mode ' + m + ', battle ' + r + ' - on the device (Fight on the phone) -> real solo'); } return true; }
    var conv = !!CONVERTED[r], key = m * 2 + (conv ? 1 : 0);
    if (key !== lastKey) { lastKey = key; tlog('battle mode ' + m + ', battle ' + r + (conv ? ' (converted)' : '') + ' -> ' + (m === 0 && !conv ? 'real solo' : 'not solo')); }
    return m === 0 && !conv;
  }
  if (typeof globalThis.ffecRealSolo !== 'function') globalThis.ffecRealSolo = realSolo;
  HOOK.attach(base.add(0xf0a58c), { onEnter: function (a) {                    // BattleSystem.Setup(bool, bool, bool, ...)
    try { curBs = a[0]; curMulti = (a[2].toUInt32() & 255) !== 0; } catch (e) { tlog('! Setup: ' + e); }
  } });

  // ---- the speed table
  var getInstance = new NativeFunction(base.add(0xdb2eb8), 'pointer', ['pointer']);   // SettingData.get_Instance (static)
  var orig = {}, last = {};
  function scale(sd, tag, m) {
    if (!sd || sd.isNull()) return;
    var ts = sd.add(0xa8).readPointer(); if (ts.isNull()) return;                      // timeScaleSetting
    var arr = ts.add(0x10).readPointer(); if (arr.isNull()) return;                    // float[] timeScales
    var n = arr.add(0x18).readU32(); if (n < 1 || n > 16) return;
    var k = arr.toString();
    if (!orig[k]) { orig[k] = []; for (var i = 0; i < n; i++) orig[k].push(arr.add(0x20 + i * 4).readFloat()); tlog(tag + ' battle speeds [' + orig[k].map(function (v) { return v.toFixed(2); }).join(', ') + ']'); }
    var o = orig[k];
    for (var j = 1; j < o.length; j++) arr.add(0x20 + j * 4).writeFloat(o[j] * m);
    if (last[k] !== m) { last[k] = m; tlog(tag + ' x' + m + ' -> [' + o.map(function (v, q) { return (q ? v * m : v).toFixed(2); }).join(', ') + ']'); }
  }
  HOOK.attach(base.add(0xf139f8), { onEnter: function (a) {                    // BattleSystem.ApplyBattleSpeedIndex()
    try {
      var bs = a[0]; if (!curBs || !bs.equals(curBs)) { curBs = bs; }
      var m = realSolo() ? MULT : 1;
      scale(getInstance(NULL), 'Instance', m);
      try { scale(bs.add(O_OVERRIDE).readPointer(), 'Override', m); } catch (e) {}
    } catch (e) { tlog('! ' + e); }
  } });
  tlog('ready (turbo x' + MULT + ')');
})();

/* ffec-lbskip (iOS port of the Android mod, ffec-mods.js ~5171-5560): Limit Break / Enemy Skill skip. Solo fights only
 * (globalThis.ffecRealSolo, from ffec-turbo-logic.js).
 *  - While a limit break or a boss skill plays, the game's own cutscene skip button (CutsceneSkipperPresenter) is shown.
 *  - Tapping it races the animation at FAST x (Time.timeScale) to its end - every frame of the fight's logic still runs,
 *    damage is applied exactly as the game does (these are real-time animations, not movies; the game's own "ignore"
 *    skip never ended one in the Android tests).
 *  - The last burst of damage numbers seen while racing (final hit + running total / each party member a boss hit) is
 *    drawn again at normal speed afterwards - display only (DamageLabelManager.PlayDamageLabel, replayed). A limit
 *    break's numbers are pinned where the game last drew a number on the boss.
 *  - A skipped limit break's sound sources (CriSEAudioSource) are faded out when it ends (CRI runs on its own clock).
 * Switches "lbskip" / "bossskip" (on unless false), live. iOS specifics: everything managed that is kept past a call is
 * held by a GCHandle; delayed work runs on the main thread from the CanvasUpdateRegistry.PerformUpdate pump; Apple arm64
 * packs stack arguments (PlayDamageLabel: chainType @sp+0, isAdditionalFixDamage @sp+4). */
(function lbskip() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(lbskip, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base;
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-lbskip.log';
  var nlog = 0;
  function wlog(s) { if (nlog++ > 300) return; try { send('[lbskip] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }
  function flag(k, d) { try { var j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); return j[k] !== undefined ? j[k] !== false : d; } catch (e) { return d; } }
  var LBON = flag('lbskip', true), BOSSON = flag('bossskip', true);
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) {
    if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {}
    if (k === 'lbskip' && v !== LBON) { LBON = v; wlog('lbskip -> ' + v); }
    if (k === 'bossskip' && v !== BOSSON) { BOSSON = v; wlog('bossskip -> ' + v); }
    if (k === 'speed') { var f = speedOf(v); if (f !== FAST) { FAST = f; wlog('speed -> ' + f + 'x'); } }
  };
  // "speed" (Mods > Battle > Limit break speed, x1.5..x6.0; default 6 = the speed this skip always used)
  function speedOf(v) { v = Number(v); return v >= 1.5 && v <= 6 ? v : 6; }
  var FAST = (function () { try { return speedOf(JSON.parse(File.readAllText(FF).replace(/^\uFEFF/, '')).speed); } catch (e) { return 6; } })(), TOTAL_DY = 90, BURST_MS = 40, REPLAY_DELAY_MS = 300, SND_FADE_S = 0.15;

  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
  var P = 'pointer', V2 = ['float', 'float'], V3 = ['float', 'float', 'float'];
  var F = {
    getTS: nf(0x706cf78, 'float', [P]), setTS: nf(0x706cfac, 'void', ['float', P]),
    skBegin: nf(0xfbb4e8, 'void', [P, P]), skEnd: nf(0xfbb4f8, 'void', [P, P]), skShow: nf(0xfbb86c, 'void', [P, P, P]),
    pdl: nf(0xf52244, 'void', [P, P, P, 'int', P, 'bool', 'int', 'int', 'int', V3, V3, 'bool', P]),
    tracerEnable: nf(0x1830300, 'void', [P, 'bool', P]), sndStop: nf(0x150ca90, 'void', [P, 'float', P]),
    tr: nf(0x7060ad0, P, [P, P]), go: nf(0x7060b10, P, [P, P]), getName: nf(0x70666b4, P, [P, P]), alive: nf(0x70664ec, 'bool', [P, P]),
    getAP: nf(0x706df40, V2, [P, P]), setAP: nf(0x706dfe8, 'void', [P, V2, P]),
    gcAlloc: nf(0x744ff90, P, [P, P]), gcFree: nf(0x745005c, 'void', [P, P])
  };
  function ok(p) { return !!p && !p.isNull(); }
  function alive(o) { return ok(o) && !!F.alive(o, NULL); }
  function hold(o) { return ok(o) ? F.gcAlloc(o, NULL) : null; }
  function drop(h) { if (!h || h.isNull()) return; try { var c = Memory.alloc(8); c.writePointer(h); F.gcFree(c, NULL); } catch (e) {} }
  function rs(p) { try { if (!ok(p)) return ''; var n = p.add(0x10).readS32(); return n > 0 && n < 256 ? p.add(0x14).readUtf16String(n) : ''; } catch (e) { return ''; } }
  function getTS() { return F.getTS(NULL); }
  function setTS(v) { F.setTS(v, NULL); }

  // ---- main-thread work queue (run from the per-frame pump)
  var q = [];
  function later(ms, fn) { q.push({ at: Date.now() + ms, fn: fn }); }
  HOOK.attach(base.add(0x7149f60), { onEnter: function () {
    if (!q.length) return;
    var now = Date.now(), due = q.filter(function (x) { return x.at <= now; }); if (!due.length) return;
    q = q.filter(function (x) { return x.at > now; });
    due.forEach(function (x) { try { x.fn(); } catch (e) { wlog('! later: ' + e); } });
  } });

  function realSolo() { try { return typeof globalThis.ffecRealSolo === 'function' && globalThis.ffecRealSolo(); } catch (e) { return false; } }
  function lbMode() { return realSolo() && LBON ? 'skip' : null; }
  function bossMode() { return realSolo() && BOSSON ? 'skip' : null; }

  // ---- the game's skip button
  var skipper = null, shown = false;
  HOOK.attach(base.add(0xfbb548), { onEnter: function (a) { skipper = a[0]; } });                 // CutsceneSkipperPresenter.Awake
  HOOK.attach(base.add(0xfbb6bc), { onEnter: function (a) { if (skipper && a[0].equals(skipper)) { skipper = null; shown = false; } } });
  function showBtn(on) {
    if (!skipper || shown === on) return;
    try {
      (on ? F.skBegin : F.skEnd)(skipper, NULL); shown = on;
      if (on) { skipper.add(0x30).writeFloat(600); F.skShow(skipper, NULL, NULL); }   // _skipButtonDisplaySec; <Awake>b__14_0(CancellationToken.None)
    } catch (e) { wlog('! skipper ' + (on ? 'Begin' : 'End') + ': ' + e); }
  }

  var live = {}, nLive = 0, boss = {}, nBoss = 0, baseTS = 1, pressed = null;
  function activeMode() { return nLive > 0 ? lbMode() : nBoss > 0 ? bossMode() : null; }
  function apply(why) {
    var want = baseTS;
    if ((nLive > 0 || nBoss > 0) && pressed) want = baseTS * FAST;
    if (Math.abs(getTS() - want) > 0.001) { setTS(want); wlog('speed ' + want + ' (' + why + ')'); }
  }
  function reset() { pressed = null; }
  function idle() { if (nLive === 0 && nBoss === 0) { reset(); showBtn(false); } }
  function startOne(why) {
    clearRecs();
    if (nLive + nBoss === 1) { baseTS = getTS(); if (baseTS > 1.01 && !pressed) baseTS = 1; }
    reset(); apply(why);
  }

  // ---- damage numbers seen while racing -> the last burst drawn again afterwards
  var recs = [], replaying = false, replayGen = 0;
  function clearRecs() { recs.forEach(function (r) { r.h.forEach(drop); }); recs = []; }
  function fr(c, n) { try { var v = c['s' + n]; if (typeof v === 'number') return v; } catch (e) {} try { return new Float32Array(c['q' + n])[0]; } catch (e) {} return 0; }
  var stackLog = 0;
  HOOK.attach(base.add(0xf52244), { onEnter: function (a) {                                         // DamageLabelManager.PlayDamageLabel
    if (replaying || !pressed || (nLive === 0 && nBoss === 0)) return;
    try {
      var c = this.context, sp = c.sp, now = Date.now();
      if (recs.length && now - recs[recs.length - 1].t > BURST_MS) clearRecs();
      var r = { t: now, x: [a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7]], ct: sp.readS32(), j: [fr(c, 0), fr(c, 1), fr(c, 2)], o: [fr(c, 3), fr(c, 4), fr(c, 5)], fx: sp.add(4).readU8() };
      r.h = [hold(a[1]), hold(a[2]), hold(a[4])];                                                         // dst, src, hitChain kept alive for the replay
      recs.push(r);
      if (stackLog++ < 2) wlog('damage number noted: value ' + a[6].toInt32() + ', chainType ' + r.ct + ', fix ' + r.fx + ' (sp+8 byte ' + sp.add(8).readU8() + ')');
    } catch (e) { wlog('! note damage number: ' + e); }
  } });
  // the boss spot: where the game last drew an opponent number in the normal view; replayed numbers pinned there
  var pinY = null, pinned = {}, bossSpot = null, labelKind = {}, spotLogs = 0, pinLogs = 0;
  HOOK.attach(base.add(0xf50b08), {                                                                 // DamageLabel.Play
    onEnter: function (a) {
      this.l = a[0]; this.pin = replaying ? pinY : null; this.spot = !replaying && nLive === 0 && nBoss === 0;
      var k = a[0].toString();
      if (this.pin === null && pinned[k]) { delete pinned[k]; try { var tr0 = a[0].add(0x70).readPointer(); if (ok(tr0)) F.tracerEnable(tr0, 1, NULL); } catch (e) {} }
    },
    onLeave: function () {
      var l = this.l;
      if (this.spot) {
        try {
          var k2 = l.toString(), kind = labelKind[k2];
          if (kind === undefined) kind = labelKind[k2] = /opponent/.test(rs(F.getName(F.go(l, NULL), NULL)));
          if (kind) { var h = hold(l); later(100, function () { try { if (alive(l)) { var ap = F.getAP(F.tr(l, NULL), NULL); if (Math.abs(ap[0]) < 50000 && Math.abs(ap[1]) < 50000 && !(Math.abs(ap[0]) < 1 && Math.abs(ap[1]) < 1)) { bossSpot = ap; if (spotLogs++ < 3) wlog('boss spot (' + ap[0].toFixed(0) + ', ' + ap[1].toFixed(0) + ')'); } } } catch (e) {} drop(h); }); }
        } catch (e) {}
      }
      if (this.pin === null) return;
      try {
        if (!bossSpot) { if (pinLogs++ < 4) wlog('no boss spot seen yet: number left where the game put it'); return; }
        var tr = l.add(0x70).readPointer(); if (ok(tr)) F.tracerEnable(tr, 0, NULL);
        pinned[l.toString()] = 1;
        F.setAP(F.tr(l, NULL), [bossSpot[0], bossSpot[1] + this.pin], NULL);
        if (pinLogs++ < 4) wlog('replayed number pinned on the boss');
      } catch (e) { if (pinLogs++ < 6) wlog('! pin: ' + e); }
    }
  });
  function replay(why) {
    var rr = recs; recs = [];
    if (!rr.length) return;
    var seen = {}, last = [], extra = [];
    for (var i = rr.length - 1; i >= 0; i--) { var k = rr[i].x[1] + '|' + (rr[i].x[5].toInt32() & 1); if (seen[k]) { extra.push(rr[i]); continue; } seen[k] = 1; last.unshift(rr[i]); }
    extra.forEach(function (r) { r.h.forEach(drop); });
    var gen = replayGen;
    later(REPLAY_DELAY_MS, function () {
      if (gen !== replayGen) { last.forEach(function (r) { r.h.forEach(drop); }); return; }
      replaying = true;
      try {
        var multi = last.length > 1 && why === 'limit break';
        last.forEach(function (r) {
          pinY = why !== 'limit break' ? null : (!multi ? 0 : ((r.x[5].toInt32() & 1) ? 0 : TOTAL_DY));
          try { if (alive(r.x[1])) F.pdl(r.x[0], r.x[1], r.x[2], r.x[3].toInt32(), r.x[4], r.x[5].toInt32() & 1, r.x[6].toInt32(), r.x[7].toInt32(), r.ct, r.j, r.o, r.fx & 1, NULL); }
          finally { pinY = null; }
        });
        wlog('showed the ' + why + "'s last " + last.length + ' damage number(s) again (' + last.map(function (r) { return r.x[6].toInt32(); }).join(', ') + ')');
      } catch (e) { wlog('! replay: ' + e); }
      replaying = false;
      last.forEach(function (r) { r.h.forEach(drop); });
    });
  }

  // ---- a skipped limit break's sounds
  var lbSnd = {}, lbAt = {}, lbSkipped = {}, curLB = null, sndLogs = 0;
  [0x1510440, 0x1510750].forEach(function (rva) {                                                          // CriSEAudioSource.PlayInternal x2
    HOOK.attach(base.add(rva), { onEnter: function (a) {
      if (!curLB || !live[curLB]) return;
      var k = a[0].toString(), bag = lbSnd[curLB] || (lbSnd[curLB] = {});
      if (!bag[k]) bag[k] = { o: a[0], h: hold(a[0]), t: Date.now() }; else bag[k].t = Date.now();
    } });
  });
  function hush(s) {
    var bag = lbSnd[s]; delete lbSnd[s];
    var was = lbSkipped[s]; delete lbSkipped[s];
    var started = lbAt[s]; delete lbAt[s];
    if (!bag) return;
    var laterLB = Infinity; for (var o2 in lbAt) if (lbAt[o2] > started) laterLB = Math.min(laterLB, lbAt[o2]);
    var n = 0, kept = 0;
    Object.keys(bag).forEach(function (k) {
      var b = bag[k];
      if (was && b.t < laterLB) { try { if (alive(b.o)) { F.sndStop(b.o, SND_FADE_S, NULL); n++; } } catch (e) { if (sndLogs++ < 6) wlog('! stop sound: ' + e); } }
      else if (was) kept++;
      drop(b.h);
    });
    if (was && sndLogs++ < 12) wlog("skipped limit break's sounds faded out (" + n + ' source(s)' + (kept ? ', ' + kept + ' left to the next limit break' : '') + ')');
  }

  // ---- limit breaks (SpecialSkillCommandEntity) and boss skills (BossSkillCommandEntity)
  HOOK.attach(base.add(0xd65318), { onEnter: function (a) {                                         // OnStartForLimitBreak
    try {
      var s = a[0].toString();
      if (!live[s]) { live[s] = 1; nLive++; }
      curLB = s; lbAt[s] = Date.now();
      globalThis.__ffecLB = true;
      try { if (globalThis.__ffecTimersHide) globalThis.__ffecTimersHide(); } catch (e) {}
      startOne('LB start');
      if (!lbMode()) return;
      if (shown) showBtn(false);
      showBtn(true);
    } catch (e) { wlog('! LB start: ' + e); }
  } });
  function lbDone(s) {
    if (!live[s]) return;
    try { hush(s); } catch (e) { wlog('! hush: ' + e); }
    if (curLB === s) curLB = null;
    delete live[s]; nLive--;
    if (nLive === 0) { globalThis.__ffecLB = false; replay('limit break'); }
    idle(); apply('LB end');
  }
  [0xd64eb4, 0xd65e24].forEach(function (rva) { HOOK.attach(base.add(rva), { onEnter: function (a) { try { lbDone(a[0].toString()); } catch (e) { wlog('! LB end: ' + e); } } }); });
  HOOK.attach(base.add(0xd340b0), { onEnter: function (a) {                                         // BossSkillCommandEntity.OnStart
    try {
      var s = a[0].toString();
      if (!boss[s]) { boss[s] = 1; nBoss++; }
      startOne('boss skill start');
      if (!bossMode()) return;
      later(250, function () { if (boss[s] && bossMode()) { if (shown) showBtn(false); showBtn(true); } });
    } catch (e) { wlog('! boss start: ' + e); }
  } });
  function bossDone(s, why) { if (!boss[s]) return; delete boss[s]; nBoss--; if (nBoss === 0) replay('enemy skill'); idle(); apply(why); }
  [[0xd37aac, 'boss skill end'], [0xd37dcc, 'boss skill disposed']].forEach(function (x) { HOOK.attach(base.add(x[0]), { onEnter: function (a) { try { bossDone(a[0].toString(), x[1]); } catch (e) { wlog('! ' + x[1] + ': ' + e); } } }); });
  HOOK.attach(base.add(0xde5c5c), { onEnter: function () {                                          // LimitBreakManager.OnDestroyInternal: the fight is over
    live = {}; nLive = 0; boss = {}; nBoss = 0; reset(); clearRecs(); replayGen++;
    Object.keys(lbSnd).forEach(function (s) { var bag = lbSnd[s]; Object.keys(bag).forEach(function (k) { drop(bag[k].h); }); });
    lbSnd = {}; lbAt = {}; lbSkipped = {}; curLB = null; globalThis.__ffecLB = false; shown = false; baseTS = 1; skipper = null;
    try { if (Math.abs(getTS() - 1) > 0.001) setTS(1); } catch (e) {}
  } });

  // ---- the tap
  function doSkip() {
    var mode = activeMode(); if (!mode || pressed) return false;
    pressed = { mode: 'skip' };
    if (curLB && nLive > 0) lbSkipped[curLB] = true;
    showBtn(false);
    apply('SKIP - racing to the end');
    return true;
  }
  HOOK.attach(base.add(0xfbb9ec), { onEnter: function () { doSkip(); } });
  // 11-26: "Press skip by itself" (ffec-reunionpc-logic skips) calls this directly - its BattleSystem.SkipCutscene call
  // ran from the main-thread pump hook, where the SkipCutscene replacement below does not fire (the original did nothing)
  globalThis.ffecLbSkip = function () { return activeMode() ? doSkip() : false; };                          // CutsceneSkipperPresenter.<Awake>b__14_1 (button tap)
  var scAddr = base.add(0xf137c8), scOrig = new NativeFunction(scAddr, 'void', [P, P]);                    // BattleSystem.SkipCutscene
  HOOK.replace(scAddr, new NativeCallback(function (self, mi) {
    if (activeMode()) { doSkip(); return; }
    scOrig(self, mi);
  }, 'void', [P, P]));
  wlog('ready (lbskip ' + LBON + ', bossskip ' + BOSSON + '; skip races at ' + FAST + 'x, last damage numbers shown again)');
})();

/* Small mods (iOS ports of the Android ones, ffec-mods.js): stamp sheet skip, notices only when new, fast downloads.
 * Main-thread work runs from the CanvasUpdateRegistry.PerformUpdate pump. Switches live via globalThis.ffecOnFlag. */
(function misc() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(misc, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base;
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-misc.log';
  var nlog = 0;
  function wlog(tag, s) { if (nlog++ > 300) return; try { send('[' + tag + '] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' [' + tag + '] ' + s + '\n'); f.close(); } catch (e) {} }
  function flag(k, d) { try { var j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); return j[k] !== undefined ? j[k] !== false : d; } catch (e) { return d; } }
  var ON = { stampsheetskip: flag('stampsheetskip', true), noticesnew: flag('noticesnew', true), fastdl: flag('fastdl', true) };
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (k in ON && ON[k] !== v) { ON[k] = v; wlog('misc', k + ' -> ' + v); } };

  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
  var P = 'pointer', V3 = ['float', 'float', 'float'];
  var F = {
    getTS: nf(0x706cf78, 'float', [P]), setTS: nf(0x706cfac, 'void', ['float', P]),
    mouseDown: nf(0x70c0204, 'bool', ['int', P]),
    alive: nf(0x70664ec, 'bool', [P, P]), go: nf(0x7060b10, P, [P, P]), tr: nf(0x7060ad0, P, [P, P]), parent: nf(0x706f3fc, P, [P, P]),
    goComp: nf(0x7062008, P, [P, P, P]), addComp: nf(0x7062684, P, [P, P, P]), getType: nf(0x75851bc, P, [P, P]),
    cgAlpha: nf(0x728956c, 'void', [P, 'float', P]),
    getScale: nf(0x7070244, V3, [P, P]), setScale: nf(0x70702f4, 'void', [P, V3, P]),
    getName: nf(0x70666b4, P, [P, P]), child: nf(0x7072008, P, [P, 'int', P]), nChild: nf(0x7071900, 'int', [P, P]),
    readAll: nf(0x4d48dc, 'bool', [P, P]), modalBg: nf(0x48640ec, P, [P, P]), cancel: nf(0x4864e70, 'void', [P, P]),
    toStr: null
  };
  function ok(p) { return !!p && !p.isNull(); }
  function alive(o) { return ok(o) && !!F.alive(o, NULL); }

  // main-thread queue + per-frame hooks
  var q = [], frameFns = [];
  function later(ms, fn) { q.push({ at: Date.now() + ms, fn: fn }); }
  HOOK.attach(base.add(0x7149f60), { onEnter: function () {
    for (var i = 0; i < frameFns.length; i++) try { frameFns[i](); } catch (e) {}
    if (!q.length) return;
    var now = Date.now(), due = q.filter(function (x) { return x.at <= now; }); if (!due.length) return;
    q = q.filter(function (x) { return x.at > now; });
    due.forEach(function (x) { try { x.fn(); } catch (e) { wlog('misc', '! later: ' + e); } });
  } });

  // ================= stamp sheet: a tap while the stamps play races to the final stamp =================
  // GachaStampSheetModalPresenter.PlayAnimations arms it; a screen tap (Input.GetMouseButtonDown(0), touches count) runs
  // the game at SHEET_X until the sheet takes taps again (SetTapDead(false)) or closes (OnDestroy).
  (function () {
    var SHEET_X = 100, fast = false, armed = false, was = 1, at = 0;
    function back(why) {
      if (armed) { armed = false; wlog('stamp-sheet', 'played out untapped (' + why + ')'); }
      if (!fast) return;
      fast = false; F.setTS(was, NULL);
      wlog('stamp-sheet', 'done (' + why + ') after ' + (Date.now() - at) + ' ms - speed back to ' + was + 'x');
    }
    HOOK.attach(base.add(0x2292b4), { onEnter: function () { if (!ON.stampsheetskip || fast) return; armed = true; at = Date.now(); } });
    frameFns.push(function () {
      if (!armed || !F.mouseDown(0, NULL)) return;
      armed = false;
      was = F.getTS(NULL); if (!(was > 0) || was > 4) was = 1;
      fast = true; at = Date.now(); F.setTS(SHEET_X, NULL);
      wlog('stamp-sheet', 'tapped - ' + SHEET_X + 'x to the final stamp');
    });
    HOOK.attach(base.add(0x228fd0), { onEnter: function (a) { if ((a[1].toUInt32() & 255) === 0) back('taps on'); } });
    HOOK.attach(base.add(0x22924c), { onEnter: function () { back('sheet closed'); } });
    wlog('stamp-sheet', 'ready (on=' + ON.stampsheetskip + ')');
  })();

  // ================= notices: the window Home opens by itself is shown only if a notice is unread =================
  // HomeTopScreenPresenter.ShowAnnouncementAsync -> AnnouncementModal.Setup: kept invisible (CanvasGroup alpha 0, or
  // scale 0 when it has none) while it loads; at its first SaveReadAnnouncement the game's IsReadAllAnnouncement decides:
  // all read -> closed unseen (ModalBase<int>.Cancel), else shown. The notices button is untouched. 6 s without an
  // answer -> shown.
  (function () {
    var autoAt = 0, cur = null, saved = {};
    // ModalBase<int>.Cancel / get_ModalBackground are generic-shared code: they need their real MethodInfo (NULL faulted
    // at 0x20). Found once by walking the modal's class and its parents (Il2CppClass.parent @0x58, methods @0x98) for
    // the MethodInfo whose methodPointer is the RVA.
    var MI = {};
    function miFor(obj, rva) {
      if (MI[rva]) return MI[rva];
      var want = base.add(rva);
      try {
        for (var k = obj.readPointer(), d = 0; d < 6 && ok(k); d++, k = k.add(0x58).readPointer()) {
          var arr = k.add(0x98).readPointer(); if (!ok(arr)) continue;
          for (var i = 0; i < 400; i++) {
            var mi; try { mi = arr.add(i * 8).readPointer(); } catch (e) { break; }
            if (!ok(mi)) break;
            try { if (mi.readPointer().equals(want)) { var nm = ''; try { nm = k.add(0x10).readPointer().readUtf8String(); } catch (e) {} wlog('notices', 'MethodInfo for 0x' + rva.toString(16) + ' found in ' + nm + ' (depth ' + d + ')'); return (MI[rva] = mi); } } catch (e) { break; }
          }
        }
      } catch (e) { wlog('notices', '! MethodInfo walk: ' + e); }
      wlog('notices', '! no MethodInfo for 0x' + rva.toString(16));
      return null;
    }
    function vis(comp, on) {
      if (!alive(comp)) return;
      var go = F.go(comp, NULL), cg = F.goComp(go, sstr('CanvasGroup'), NULL);
      if (ok(cg)) { F.cgAlpha(cg, on ? 1 : 0, NULL); return; }
      var t = F.tr(comp, NULL), k = t.toString();
      if (!on) { if (!saved[k]) saved[k] = F.getScale(t, NULL); F.setScale(t, [0, 0, 0], NULL); }
      else if (saved[k]) { F.setScale(t, saved[k], NULL); delete saved[k]; }
    }
    function hide(m, on) { vis(m, on); try { var mi = miFor(m, 0x48640ec); if (mi) { var bg = F.modalBg(m, mi); if (alive(bg)) vis(bg, on); } } catch (e) { wlog('notices', '! background: ' + e); } }
    // 11-26: the dark flash was the modal manager's SHARED dimmer (pfb_out_game_modal_manager/pfb_out_game_modal_background,
    // Canvas order 21, CanvasGroup), not the window's own background (probe: ffec-reunionpc notices-probe). Its alpha is
    // held at 0 every frame while the window is hidden and for 1 s after it is closed unseen (the manager's fade-out).
    function oname(o) { var s = F.getName(o, NULL); return ok(s) ? s.add(0x14).readUtf16String(s.add(0x10).readS32()) : ''; }
    var dimCG = null, dimUntil = 0;
    function dimmer(m) {
      var t = F.tr(m, NULL);
      for (var i = 0; i < 8 && ok(t); i++) {
        t = F.parent(t, NULL); if (!ok(t)) break;
        if (oname(t) !== 'pfb_out_game_modal_manager') continue;
        for (var j = 0, n = F.nChild(t, NULL); j < n; j++) { var c = F.child(t, j, NULL); if (oname(c) === 'pfb_out_game_modal_background') { var cg = F.goComp(F.go(c, NULL), sstr('CanvasGroup'), NULL); return ok(cg) ? cg : null; } }
      }
      return null;
    }
    frameFns.push(function () { if (dimCG && (cur || Date.now() < dimUntil)) { if (alive(dimCG)) F.cgAlpha(dimCG, 0, NULL); else dimCG = null; } else if (dimCG && !cur) dimCG = null; });
    function show(why) { var m = cur; cur = null;
      if (dimCG) { try { if (alive(dimCG)) F.cgAlpha(dimCG, 1, NULL); } catch (e) {} dimCG = null; dimUntil = 0; } if (!m) return; try { if (alive(m)) hide(m, true); } catch (e) { wlog('notices', '! show: ' + e); } wlog('notices', 'window shown (' + why + ')'); }
    HOOK.attach(base.add(0x2028f3c), { onEnter: function () { if (ON.noticesnew) autoAt = Date.now(); } });
    HOOK.attach(base.add(0x4d2eec), {                                                                // AnnouncementModal.Setup(bool,bool,long)
      onEnter: function (a) { this.m = null; if (!autoAt || Date.now() - autoAt > 5000) { autoAt = 0; return; } autoAt = 0; this.m = a[0]; },
      onLeave: function () {
        if (!this.m) return;
        cur = this.m;
        try { hide(cur, false); } catch (e) { wlog('notices', '! hide: ' + e); cur = null; return; }
        try { dimCG = dimmer(cur); if (dimCG) F.cgAlpha(dimCG, 0, NULL); wlog('notices', dimCG ? 'shared modal dimmer held clear' : '! shared modal dimmer not found'); } catch (e) { wlog('notices', '! dimmer: ' + e); }
        wlog('notices', 'Home opened the notices window by itself - hidden while it checks for unread notices');
        var mine = cur; later(6000, function () { if (cur && mine.equals(cur)) show('no answer in 6 s'); });
      }
    });
    HOOK.attach(base.add(0x4d3b3c), { onEnter: function (a) { if (cur && a[0].equals(cur)) try { hide(cur, false); } catch (e) {} } });   // ModalDidOpenAsync
    HOOK.attach(base.add(0x4d42ac), { onEnter: function (a) {                                         // SaveReadAnnouncement
      if (!cur || !a[0].equals(cur)) return;
      var m = cur, all;
      try { all = !!F.readAll(m, NULL); } catch (e) { wlog('notices', '! read check: ' + e); show('check failed'); return; }
      if (!all) { show("there's an unread notice"); return; }
      cur = null; dimUntil = Date.now() + 1000;
      wlog('notices', 'no new notices - window closed unseen');
      later(50, function () { try { var mi = miFor(m, 0x4864e70); if (!mi) throw new Error('no MethodInfo'); if (alive(m)) F.cancel(m, mi); } catch (e) { wlog('notices', '! close: ' + e); try { hide(m, true); } catch (e2) {} } });
    } });
    wlog('notices', 'ready (on=' + ON.noticesnew + ')');
  })();

  // ================= fast downloads: the downloader built with 32 parallel downloads instead of 8 =================
  // AssetManager+AssetBundleAssetProvider(version, maxDownloadThread, maxLoadThread, enableAssetDatabase): built during
  // start-up, so this only takes effect when the mods load with the game (not when attached later from the PC).
  (function () {
    var WANT = 32, T0 = Date.now(), WINDOW = 90000;
    HOOK.attach(base.add(0x11048c8), { onEnter: function (a) {
      var dl = a[2].toInt32();
      if (dl < WANT && ON.fastdl && Date.now() - T0 < WINDOW) { a[2] = ptr(WANT); wlog('fastdl', 'downloader built: max downloads ' + dl + ' -> ' + WANT + ' (max loads ' + a[3].toInt32() + ')'); }
      else wlog('fastdl', 'downloader built: max downloads ' + dl + ' (left as is)');
    } });
    wlog('fastdl', 'ready (on=' + ON.fastdl + '; takes effect only when loaded at game start)');
  })();

  function sstr(j) {
    if (!F.toStr) { var il2 = makeIl2(base, __MAP); F.toStr = il2.cls('System.Char').method('ToString', 0).fn(); F.concat = new NativeFunction(il2.cls('System.String').method('Concat', 2).addr, P, [P, P, P]); }
    var o = null; for (var i = 0; i < j.length; i++) { var c = Memory.alloc(2); c.writeU16(j.charCodeAt(i)); var one = F.toStr(c, NULL); o = o ? F.concat(o, one, NULL) : one; } return o;
  }
})();

/* Story mods: iOS port of Android's story_scenes.js + story_extras.js (Reunion's Story > Scenes, Story Battles and
 * Story Screen switches). All off unless switched on in the Mods tab (ffec-features.json; live via ffecOnFlag).
 *  text          Command.Novel.TextTyper: type speed, default speed and new-line wait divided by 3 (by 30 while battle
 *                dialogue is being advanced by storyskip), applied at each Play/PlayAsync/SetText. (Android also hooks the
 *                three setters; on iOS they are 8-byte functions, too small to hook safely.)
 *  storyskip     DungeonSystem.Update in a story dungeon (types 1/-2/-3) with the game's skip allowed: once the scene has
 *                started and its SKIP button can be pressed, presses it the game's way (SetStorySkip(true) +
 *                DungeonLuaPlayer.Skip(); a movie is stopped). Battle dialogue is advanced line by line in solo fights.
 *  storychoice   0.5 s after a story choice window opens, one of its usable choices is tapped at random.
 *  storyretry    "retry" | "quit" | else ask: after losing a story battle the "Retry?" box answers by itself.
 *  dungeonspeed  DungeonSystem.EnableChangeMoveSpeed answers true in a story dungeon while the player has the controls;
 *                the pause menu's Options there gets the Dungeon tab.
 *  chapternames  the Story screen's chapter dropdown shows "N  ◆  <chapter name>".
 *  storyheading  the Story screen's heading shows the selected title's name instead of "Story".
 * RVAs/offsets from il2cppdumper/out/dump.cs (+ il2cpp.h); generic singletons (SharedMonoBehaviour<T>.Instance) and
 * LuaPlayer<T> members through ffecR reflection (the runtime supplies their MethodInfo). Logs [story] to
 * Documents/ffec/ffec-story.log. Assumes makeIl2 + __MAP + ffecR above. */
(function story() {
  if (!Process.findModuleByName('UnityFramework') || !globalThis.ffecR) { setTimeout(story, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, R = globalThis.ffecR, P = 'pointer';
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), P, [P]); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-story.log';
  var nlog = 0;
  function tlog(s) { if (nlog++ > 600) return; try { send('[story] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }

  // ---- switches (all off unless set; storyretry is a string) ----
  var KEYS = ['text', 'storyskip', 'storychoice', 'storyretry', 'dungeonspeed', 'chapternames', 'storyheading'], ON = {};
  (function () { var j = {}; try { j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); } catch (e) {} KEYS.forEach(function (k) { ON[k] = j[k]; }); })();
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (KEYS.indexOf(k) >= 0 && ON[k] !== v) { ON[k] = v; tlog(k + ' -> ' + v); } };
  function on(k) { return ON[k] === true; }
  function retryChoice() { var v = ON.storyretry; return v === 'retry' || v === 'quit' ? v : ''; }
  function isStory(t) { return t === 1 || t === -2 || t === -3; }

  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
  function ok(p) { return !!p && !p.isNull(); }
  var TABLE = base.add(0xc2924e8).readPointer();
  function klassOf(idx) { return TABLE.add(idx * 8).readPointer(); }
  var F = {
    alive: nf(0x70664ec, 'bool', [P, P]),                    // UnityEngine.Object.op_Implicit        static
    actEn: nf(0x7060a20, 'bool', [P, P]),                    // Behaviour.get_isActiveAndEnabled
    btnEnabled: nf(0x8f0080, 'bool', [P, P]),                // SingleTapButton.get_IsEnabled
    btnLocked: nf(0x8f0098, 'bool', [P, P]),                 // SingleTapButton.get_IsLocked
    down: nf(0x8f264c, 'void', [P, P, P]), up: nf(0x8f2738, 'void', [P, P, P]),   // SingleTapButton.OnPointerDown / OnPointerUp
    click: nf(0x8f27fc, 'void', [P, P, P]),                  // SingleTapButton.OnPointerClick(PointerEventData)
    goOf: nf(0x7060b10, P, [P, P]), setPress: nf(0x72b1cdc, 'void', [P, P, P]),   // Component.get_gameObject, PointerEventData.set_pointerPress
    esCurrent: nf(0x72b238c, P, [P]),                        // EventSystem.get_current               static
    pedCtor: nf(0x72b1b6c, 'void', [P, P, P]),               // PointerEventData..ctor(EventSystem)
    uninit: nf(0x742caf8, P, [P, P]),                        // FormatterServices.GetUninitializedObject static
    setStorySkip: nf(0xb4f050, 'void', [P, 'bool', P]),      // DungeonSystem.SetStorySkip(bool)
    movieExec: nf(0x1edfeac, 'bool', [P, P]), movieStop: nf(0x1ee0460, 'void', [P, P]),
    skipBtn: nf(0xbc270c, P, [P, P]),                        // MenuButtonView.get_StorySkipButton
    stbActive: nf(0xbecfd4, 'bool', [P, P]), stbTarget: nf(0xbecfbc, P, [P, P]),   // SelectionTalkButton
    btalkTap: nf(0xf3c978, 'void', [P, P, P]),               // BattleScreenTalkPrinterManager.<AwakeInternal>b__7_0
    ddLabel: nf(0x14776ec, P, [P, P]), ddGetOL: nf(0x1477690, P, [P, P]), ddSetOL: nf(0x14776fc, 'void', [P, P, P]),
    ddRefresh: nf(0x147871c, 'void', [P, P])                 // DropdownPresenter.RefreshOption
  };
  function alive(o) { return ok(o) && !!F.alive(o, NULL); }
  function rstr(p) { if (!ok(p)) return null; try { var n = p.add(0x10).readS32(); if (n < 0 || n > 4096) return null; return p.add(0x14).readUtf16String(n); } catch (e) { return null; } }
  var toStr = null, concat = null;
  function sstr(j) {
    if (!toStr) { var il2 = makeIl2(base, __MAP); toStr = il2.cls('System.Char').method('ToString', 0).fn(); concat = new NativeFunction(il2.cls('System.String').method('Concat', 2).addr, P, [P, P, P]); }
    var o = null; for (var i = 0; i < j.length; i++) { var c = Memory.alloc(2); c.writeU16(j.charCodeAt(i)); var one = toStr(c, NULL); o = o ? concat(o, one, NULL) : one; } return o;
  }
  function kname(o) { try { return o.readPointer().add(0x10).readPointer().readUtf8String(); } catch (e) { return '?'; } }
  function list(l) { var out = []; if (!ok(l)) return out; var items = l.add(0x10).readPointer(), n = l.add(0x18).readS32(); for (var i = 0; i < n && i < 512; i++) out.push(items.add(0x20 + i * 8).readPointer()); return out; }

  // ---- generic singletons: SharedMonoBehaviour<T>.get_Instance, found on T itself (static | flatten hierarchy) ----
  function singleton(tn) {
    var fn = null;
    return function () {
      if (!fn) { var m = R.method(tn, 'get_Instance', R.BF.StatAll | 64); var call = new NativeFunction(m.fp, P, [P]); fn = function () { return call(m.mi); }; }
      var o = fn(); return alive(o) ? o : null;
    };
  }
  // an interface/inherited getter on an object, through its runtime type (cached per class)
  var vc = {};
  function vcall(obj, name, ret) {
    var k = obj.readPointer().toString() + ':' + name, c = vc[k];
    if (!c) c = vc[k] = R.method(R.typeOf(obj), name, R.BF.InstAll, { ret: ret || P, args: [] });
    return c.call(obj);
  }

  // ---- main-thread delays (the CanvasUpdateRegistry.PerformUpdate pump) ----
  var q = [];
  function later(ms, fn) { q.push({ at: Date.now() + ms, fn: fn }); }
  HOOK.attach(base.add(0x7149f60), { onEnter: function () {
    if (!q.length) return;
    var now = Date.now(), due = q.filter(function (x) { return x.at <= now; }); if (!due.length) return;
    q = q.filter(function (x) { return x.at > now; });
    due.forEach(function (x) { try { x.fn(); } catch (e) { tlog('! later: ' + e); } });
  } });

  // ---- a button's tap, the game's way: a finger's whole sequence (down, up, click) with one PointerEventData.
// Click alone is ignored: the button only counts a click for a pointer it saw go down (IsTapValid(pointerId)).
  var pedType = null;
  globalThis.ffecTap = function (b) {
    if (!pedType) pedType = R.type('UnityEngine.EventSystems.PointerEventData, UnityEngine.UI');
    var ped = F.uninit(pedType, NULL); if (!ok(ped)) throw new Error('no PointerEventData');
    F.pedCtor(ped, F.esCurrent(NULL), NULL);
    ped.add(0xfc).writeS32(0); ped.add(0x144).writeS32(0); ped.add(0xf8).writeU8(1);   // pointerId 0 (first touch), left button, eligibleForClick
    F.setPress(ped, F.goOf(b, NULL), NULL);
    F.down(b, ped, NULL); F.up(b, ped, NULL); F.click(b, ped, NULL);
  };

  // ================= text =================
  var TEXT_X = 3, btalkUntil = 0, ttLast = 0;
  function tdiv() { return btalkUntil > Date.now() ? 30 : on('text') ? TEXT_X : 1; }
  try {
    var TTF = [0x30, 0x2c, 0x34], trec = {};                // _typeSpeed, _defaultTypeSpeed, _newLineWaitSec
    var ensure = function (o) {
      var k = o.toString(), r = trec[k] || (trec[k] = {}), d = tdiv();
      TTF.forEach(function (off) {
        var v = o.add(off).readFloat(), e = r[off];
        if (!e || Math.abs(v - e[0] / e[1]) > 1e-6) e = r[off] = [v, 1];      // set by the game since: its new value
        if (e[1] !== d) { o.add(off).writeFloat(e[0] / d); e[1] = d; }
      });
    };
    [0xf7fedc, 0xf7fdb0, 0xf7ff7c].forEach(function (rva) {                    // Play, PlayAsync, SetText
      HOOK.attach(base.add(rva), { onEnter: function (a) { if (!ttLast) tlog('text: first TextTyper line (text ' + on('text') + ')'); ttLast = Date.now(); try { if (ok(a[0])) ensure(a[0]); } catch (e) { tlog('! text: ' + e); } } });
    });
    tlog('text: TextTyper hooks installed');
  } catch (e) { tlog('! text hooks: ' + e); }

  // ================= storyskip (dungeon scenes) =================
  var O_TYPE = 0xd4;                                         // DungeonSystem.<DungeonType>k__BackingField
  var getDsys = singleton('Command.Dungeon.DungeonSystem');
  try {
    var getHud = singleton('Command.Dungeon.HUD'), getMovie = singleton('Command.MoviePlayer'), getPlayer = singleton('Command.Lua.Dungeon.DungeonLuaPlayer');
    var LP = null;
    var lp = function () {
      if (!LP) { var T = 'Command.Lua.Dungeon.DungeonLuaPlayer'; LP = { exec: R.method(T, 'get_IsExecuting', R.BF.InstAll, { ret: 'bool', args: [] }),
        name: R.method(T, 'get_CurrentAssetName', R.BF.InstAll, { ret: P, args: [] }), idx: R.method(T, 'get_CurrentExecuteIndex', R.BF.InstAll, { ret: 'int', args: [] }),
        skip: R.method(T, 'Skip', R.BF.InstAll, { ret: 'bool', args: [] }) }; }
      return LP;
    };
    var SS_DELAY_MS = 400, SS_RETRY_MS = 250, SS_STEP_MS = 1700;
    var ssSince = 0, ssLast = 0, ssDone = '', ssWhy = '', ssErrs = 0, ssKey = '', ssKeyAt = 0;
    var note = function (s) { if (s !== ssWhy) { ssWhy = s; tlog('storyskip: ' + s); } };
    var attempt = function (s) {
      var hud = getHud();
      if (!hud) return note('waiting: no dungeon HUD');
      if (hud.add(0xb0).readU8()) return note('waiting: a menu is open');                      // _isOpenModal
      var pres = hud.add(0x38).readPointer();                                                   // _menuButtonPresenter
      if (!alive(pres)) return note('waiting: no menu buttons');
      var view = pres.add(0x18).readPointer();                                                  // _view
      if (!alive(view)) return note('waiting: no menu buttons view');
      if (!view.add(0x91).readU8()) return note('not offered: the story buttons are hidden');   // IsDisplayStoryButtons
      var mv = getMovie();
      if (mv && F.movieExec(mv, NULL)) {
        F.setStorySkip(s, 1, NULL); F.movieStop(mv, NULL);
        ssWhy = ''; tlog('storyskip: movie stopped');
        return;
      }
      var p = getPlayer();
      if (!p) return note('waiting: no scene player');
      var L = lp(), key = (rstr(L.name.call(p)) || '?') + ' #' + L.idx.call(p);
      if (key === ssDone) return;
      if (!L.exec.call(p)) return note('waiting: ' + key + ' is not running');
      var now = Date.now();
      if (key !== ssKey) { ssKey = key; ssKeyAt = now; }
      var btn = F.skipBtn(view, NULL);
      if (!alive(btn) || !F.actEn(btn, NULL) || !F.btnEnabled(btn, NULL)) return note('waiting: ' + key + ' - the SKIP button cannot be pressed yet');
      if (ttLast < ssKeyAt && now - ssKeyAt < SS_STEP_MS) return note('waiting: ' + key + ' has not started (no text yet)');
      F.setStorySkip(s, 1, NULL);
      if (!L.skip.call(p)) return note(key + ': the game refused the skip');
      ssWhy = ''; ssDone = key;
      tlog('storyskip: ' + key + ' skipped (' + (now - ssKeyAt) + ' ms into the step, text ' + (ttLast >= ssKeyAt ? 'seen' : 'never') + ')');
    };
    HOOK.attach(base.add(0xb4fee0), { onEnter: function (a) {                                   // DungeonSystem.Update
      if (!on('storyskip')) { ssSince = 0; return; }
      try {
        var s = a[0], t = s.add(O_TYPE).readS32();
        if (!isStory(t)) { ssSince = 0; return; }
        var rp = s.add(0xc0).readPointer();                                                     // _enableSkip
        if (!ok(rp)) { ssSince = 0; return; }
        if (rp.add(0x10).readU8() === 0) { ssSince = 0; ssDone = ''; ssWhy = ''; return; }      // ReactiveProperty<bool>.value
        var now = Date.now();
        if (!ssSince) ssSince = now;
        if (now - ssSince < SS_DELAY_MS || now - ssLast < SS_RETRY_MS) return;
        ssLast = now;
        attempt(s);
      } catch (e) { if (ssErrs++ < 5) tlog('! storyskip: ' + (e.stack || e)); }
    } });
    tlog('storyskip: hooks installed');
  } catch (e) { tlog('! storyskip hooks: ' + e); }

  // ================= storychoice =================
  try {
    var SEL_DELAY_MS = 500, selWin = '', selAt = 0, STB = null;
    HOOK.attach(base.add(0xbf04c8), { onEnter: function (a) { selWin = a[0].toString(); selAt = Date.now(); } });   // <SelectionObservable>b__17_0
    HOOK.attach(base.add(0xbf0474), { onEnter: function (a) {                                    // SelectionTalkWindow.Update
      if (!selWin || a[0].toString() !== selWin || Date.now() - selAt < SEL_DELAY_MS) return;
      selWin = '';
      if (!on('storychoice')) return;
      try {
        var d = getDsys();
        if (!d || !isStory(d.add(O_TYPE).readS32())) return;
        var arr = a[0].add(0x60).readPointer();                                                 // _buttonInstances
        if (!ok(arr)) return;
        if (!STB) STB = klassOf(13383);                                                         // SelectionTalkButton
        var n = arr.add(0x18).readU32(), good = [];
        for (var i = 0; i < n; i++) {
          var b = arr.add(0x20 + i * 8).readPointer();
          if (!alive(b) || !F.stbActive(b, NULL)) continue;
          if (!b.readPointer().equals(STB)) { tlog('storychoice: choice window has another kind of button - left to the player'); return; }
          var tb = F.stbTarget(b, NULL);
          if (!alive(tb) || F.btnLocked(tb, NULL) || !F.btnEnabled(tb, NULL)) continue;
          good.push(tb);
        }
        if (!good.length) { tlog('storychoice: choice window with no usable choice - left to the player'); return; }
        var k = Math.floor(Math.random() * good.length);
        globalThis.ffecTap(good[k]);
        tlog('storychoice: choice ' + (k + 1) + ' of ' + good.length + ' picked at random');
      } catch (e) { tlog('! storychoice: ' + (e.stack || e)); }
    } });
    tlog('storychoice: hooks installed');
  } catch (e) { tlog('! storychoice hooks: ' + e); }

  // ================= storyskip: battle dialogue, solo fights only =================
  try {
    var BTALK_FIRST_MS = 60, BTALK_RETRY_MS = 120, BTALK_TRIES = 25, BTALK_ARM_TRIES = 6, BTALK_FAST_MS = 8000;
    var skipper = false;
    HOOK.attach(base.add(0xfbb548), { onEnter: function () { skipper = true; } });              // CutsceneSkipperPresenter.Awake
    HOOK.attach(base.add(0xfbb6bc), { onEnter: function () { skipper = false; } });             // .OnDestroy
    var solo = function () { try { return typeof globalThis.ffecRealSolo !== 'function' || globalThis.ffecRealSolo(); } catch (e) { return false; } };
    var bOn = function () { return on('storyskip') && solo(); };
    var bmgr = null, bgen = 0, bline = 0, noSkip = 0;
    var waiting = function () { var rp = bmgr.add(0x68).readPointer(); return ok(rp) && rp.add(0x10).readU8() !== 0; };   // _waitInput.value
    var step = function (gen, n, tapped) {
      later(n === 0 ? BTALK_FIRST_MS : BTALK_RETRY_MS, function () {
        if (gen !== bgen || !bmgr) return;
        try {
          if (!skipper || !bOn() || !alive(bmgr)) return;
          if (!waiting()) {
            if (!tapped && n < BTALK_ARM_TRIES) return step(gen, n + 1, false);
            if (!tapped) tlog('storyskip: battle dialogue line ' + bline + ' never waited - nothing sent');
            return;
          }
          if (n >= BTALK_TRIES) return tlog('storyskip: battle dialogue line ' + bline + ' still waiting after ' + BTALK_TRIES + ' tries - left to the player');
          btalkUntil = Date.now() + BTALK_FAST_MS;
          F.btalkTap(bmgr, NULL, NULL);
          if (!tapped && bline <= 3) tlog('storyskip: battle dialogue line ' + bline + ' waiting - tapped (check ' + n + ')');
          step(gen, n + 1, true);
        } catch (e) { tlog('! battle dialogue tap: ' + e); }
      });
    };
    [[0xf3bf48, 'mid-battle'], [0xf2d724, 'wave start/end']].forEach(function (mw) {          // PlayTalkAsync, PlayTimingTalkAsync
      HOOK.attach(base.add(mw[0]), { onEnter: function (a) {
        if (!bOn()) return;
        bmgr = a[0]; bline = 0; btalkUntil = Date.now() + BTALK_FAST_MS; tlog('storyskip: battle dialogue (' + mw[1] + ') - advancing by itself');
      } });
    });
    HOOK.attach(base.add(0xf3da98), { onEnter: function (a) {                                   // <>c__DisplayClass4_0.<TalkAsync>b__1
      if (!bOn()) return;
      if (!skipper) { if (noSkip++ < 3) tlog('storyskip: battle dialogue line - no cutscene skipper in this fight, left to the player'); return; }
      try {
        if (!bmgr) bmgr = a[0].add(0x10).readPointer();                                         // <>4__this
        bline++; bgen++; btalkUntil = Date.now() + BTALK_FAST_MS;
        step(bgen, 0, false);
      } catch (e) { tlog('! battle dialogue line: ' + e); }
    } });
    tlog('storyskip: battle dialogue hooks installed');
  } catch (e) { tlog('! storyskip battle dialogue hooks: ' + e); }

  // ================= storyretry =================
  try {
    var ARM_MS = 30000, FIRST_MS = 500, STEP_MS = 250, TRIES = 20, armedAt = 0, armedBy = '', fails = 0, isClosed = null;
    var closed = function (p) {
      if (!isClosed) isClosed = R.method(R.typeFromClass(klassOf(10456)), 'get_IsClosed', R.BF.InstAll, { ret: 'bool', args: [] });
      return !!isClosed.call(p);
    };
    var rstep = function (p, what, n) {
      later(n === 0 ? FIRST_MS : STEP_MS, function () {
        try {
          if (!alive(p) || closed(p)) { tlog('storyretry: defeated in a story battle - ' + what + ' pressed'); return; }
          if (n >= TRIES) { tlog('storyretry: box still open after ' + TRIES + ' tries - left to the player'); return; }
          var v = p.add(0x78).readPointer();                                                    // _simpleModalView
          if (alive(v)) { var b = v.add(what === 'Retry' ? 0x28 : 0x20).readPointer(); if (alive(b)) globalThis.ffecTap(b); }   // _positiveButton / _negativeButton
          rstep(p, what, n + 1);
        } catch (e) { if (fails++ < 8) tlog('storyretry: press failed: ' + (e.stack || e)); }
      });
    };
    [[0xad4018, 'DungeonTypeStoryBehaviour'], [0xac3fac, 'DungeonTypeEventStoryBehaviour'], [0xab5e14, 'DungeonTypeCharacterStoryBehaviour']].forEach(function (g) {
      HOOK.attach(base.add(g[0]), { onEnter: function () { tlog('storyretry: ' + g[1] + '.GameOverAsync (setting ' + (retryChoice() || 'ask') + ')'); if (retryChoice()) { armedAt = Date.now(); armedBy = g[1]; tlog('storyretry: ' + g[1] + ' game over - armed'); } } });
    });
    [0x7a16c8, 0x7a179c, 0x7a1864, 0x7a193c, 0x7a19d8].forEach(function (rva) {                 // SimpleModalPresenter.Setup* (title, description, ...)
      HOOK.attach(base.add(rva), { onEnter: function (a) {
        if (!armedAt || Date.now() - armedAt > ARM_MS) return;
        var c = retryChoice(); if (!c) return;
        armedAt = 0;
        try {
          var d = (rstr(a[2]) || '').replace(/\s+/g, ' ').substr(0, 60);
          tlog('storyretry: ' + armedBy + ' battle lost (box: ' + d + ') -> ' + c);
          rstep(a[0], c === 'retry' ? 'Retry' : 'Quit', 0);
        } catch (e) { if (fails++ < 8) tlog('storyretry: box hook failed: ' + e); }
      } });
    });
    tlog('storyretry: hooks installed');
  } catch (e) { tlog('! storyretry hooks: ' + e); }

  // ================= dungeonspeed =================
  var lastStoryAt = 0;
  try {
    var ctl = false, ctlAt = 0;
    HOOK.attach(base.add(0xbb7dc4), { onLeave: function (r) { ctl = (r.toInt32() & 0xff) !== 0; ctlAt = Date.now(); } });   // InputController.get_CharacterControlEnable
    var NAMES = { '1': 'story', '-2': 'event story', '-3': 'character story' }, lastType = null, lastAt = 0, lastWhy = '', whyLogs = 0;
    var why = function (w) { if (w === lastWhy) return; lastWhy = w; if (whyLogs++ < 200) tlog('dungeonspeed: ' + w); };
    HOOK.attach(base.add(0xb4a900), {                                                           // DungeonSystem.EnableChangeMoveSpeed
      onEnter: function (a) { this.s = a[0]; },
      onLeave: function (r) {
        var t; try { t = this.s.add(O_TYPE).readS32(); } catch (e) { return; }
        if (!isStory(t)) return;
        lastStoryAt = Date.now();
        if ((r.toInt32() & 0xff) !== 0 || !on('dungeonspeed')) return;
        try {
          var ig = this.s.add(0x88).readPointer();                                              // _ignoreChangeMoveSpeed
          if (!ok(ig)) return;
          if (ig.add(0x10).readU8() !== 0) return why('x1: the game\'s ignore flag is set (map change)');
          if (!ctl) return why('x1: controls off (scripted scene)');
          if (Date.now() - ctlAt > 1000) return why('x1: controls answer stale');
          why('applied');
          r.replace(ptr(1));
          var now = Date.now();
          if (t !== lastType || now - lastAt > 600000) { lastType = t; lastAt = now; tlog('dungeonspeed: ' + NAMES[String(t)] + ' dungeon: using the Dungeon Movement Speed setting'); }
        } catch (e) { tlog('dungeonspeed: check failed: ' + e); }
      }
    });
    tlog('dungeonspeed: hooks installed');
  } catch (e) { tlog('! dungeonspeed hooks: ' + e); }
  // the pause menu's Options in a story dungeon (OptionType StoryDungeon 20 / Drama 23) has no Dungeon tab (16): add it
  try {
    var TAB_DUNGEON = 16, ctType = null;
    HOOK.attach(base.add(0x1704f9c), { onEnter: function (a) {                                  // OptionModalPresenter.SetupOption(set, type, param)
      var ot = a[2].toInt32();
      if ((ot !== 20 && ot !== 23) || Date.now() - lastStoryAt > 5000 || !on('dungeonspeed')) return;
      try {
        var set = a[1]; if (!ok(set)) return;
        var old = set.add(0x28).readPointer(); if (!ok(old)) return;                            // optionContentTypes
        var n = old.add(0x18).readU32(), types = [];
        for (var i = 0; i < n; i++) types.push(old.add(0x20 + 4 * i).readS32());
        if (types.indexOf(TAB_DUNGEON) >= 0) return;
        var at = types.indexOf(2); if (at < 0) at = types.indexOf(1); at = at < 0 ? types.length : at + 1;
        types.splice(at, 0, TAB_DUNGEON);
        if (!ctType) ctType = R.type('Command.OutGame.Option.OptionContentType');
        var arr = R.array(ctType, types.length); if (!ok(arr)) return;
        for (var j = 0; j < types.length; j++) arr.add(0x20 + 4 * j).writeS32(types[j]);
        set.add(0x28).writePointer(arr);
        tlog('dungeonspeed: options (type ' + ot + '): tabs ' + JSON.stringify(types) + ' - Dungeon tab added');
      } catch (e) { tlog('dungeonspeed: options tab failed: ' + (e.stack || e)); }
    } });
    tlog('dungeonspeed: options tab hook installed');
  } catch (e) { tlog('! dungeonspeed options tab: ' + e); }

  // ================= chapternames =================
  var SSP = 4817, lastSSP = null, lastSSPAt = 0;                                            // StorySelectScreenPresenter
  function isSSP(p) { try { return ok(p) && p.readPointer().equals(klassOf(SSP)); } catch (e) { return false; } }
  try {
    var SEP = '   <size=60%>◆</size>   ', cfails = 0, clogs = 0, busy = false;
    var rename = function (p) {
      if (busy || !isSSP(p) || !on('chapternames')) return;
      busy = true;
      try {
        var sel = p.add(0x180).readPointer(); if (!ok(sel)) return;                             // _selectChapterInfo
        var tid = vcall(sel, 'get_StoryTitleId', 'int64').toString(), byOrder = {};
        list(p.add(0x170).readPointer()).forEach(function (c) {                                // _chapterInfos
          if (!ok(c) || vcall(c, 'get_StoryTitleId', 'int64').toString() !== tid) return;
          var o = vcall(c, 'get_OrderNo', 'int'), nm = rstr(vcall(c, 'get_StoryChapterName'));
          if (nm) byOrder[o] = o + SEP + nm;
        });
        var n = 0;
        list(p.add(0x240).readPointer()).forEach(function (md) {                               // _dropdownModels
          if (!ok(md)) return;
          var s = rstr(F.ddLabel(md, NULL)) || '', k = /(\d+)\s*$/.exec(s);
          if (!k || byOrder[Number(k[1])] === undefined) return;
          var want = byOrder[Number(k[1])];
          if (rstr(F.ddGetOL(md, NULL)) === want) return;
          F.ddSetOL(md, sstr(want), NULL); n++;
        });
        if (n) { var dp = p.add(0xc8).readPointer(); if (alive(dp)) F.ddRefresh(dp, NULL); }  // _dropdownPresenter
        if (n && clogs++ < 5) tlog('chapternames: title ' + tid + ': ' + n + ' labels renamed');
      } catch (e) { if (cfails++ < 8) tlog('chapternames: rename failed: ' + (e.stack || e)); } finally { busy = false; }
    };
    [0x18fe538, 0x18fda78, 0x19017c0].forEach(function (rva) {                                  // OnEnable, OnOpenComplete, <ChangeChapterAsync>b__8_0
      HOOK.attach(base.add(rva), { onEnter: function (a) { this.p = a[0]; if (isSSP(a[0])) { lastSSP = a[0]; lastSSPAt = Date.now(); } }, onLeave: function () { rename(this.p); } });
    });
    HOOK.attach(base.add(0x18fe5f8), { onEnter: function (a) { if (lastSSP && lastSSP.equals(a[0])) lastSSP = null; } });   // OnDisable
    [0x1477844, 0x14783ec, 0x147871c].forEach(function (rva) {                                  // DropdownPresenter.Setup, OpenOption, RefreshOption
      HOOK.attach(base.add(rva), { onEnter: function () { if (lastSSP) rename(lastSSP); } });
    });
    tlog('chapternames: hooks installed');
  } catch (e) { tlog('! chapternames hook: ' + e); }

  // ================= storyheading =================
  try {
    var hlogs = 0, hfails = 0, others = 0;
    HOOK.attach(base.add(0x18fd5e4), {                                                          // StorySelectScreenPresenter.get_HeaderTitle
      onEnter: function (a) { this.p = a[0]; },
      onLeave: function (ret) {
        if (!on('storyheading')) return;
        var pp = this.p;
        if (!isSSP(pp)) {
          var fresh = lastSSP && Date.now() - lastSSPAt < 15000 && isSSP(lastSSP);
          if (others++ < 6) tlog('storyheading: getter ran with ' + kname(pp) + ' (heading "' + (rstr(ret) || '') + '")' + (fresh ? ' - the open Story screen used' : ' - no Story screen open, left as is'));
          if (!fresh) return;
          pp = lastSSP;
        }
        try {
          var t = pp.add(0x178).readPointer(), nm = null;                                   // _selectStoryTitleInfo
          if (ok(t)) { var s = vcall(t, 'get_StoryTitleName'); nm = rstr(s); if (nm) ret.replace(s); }
          if (hlogs++ < 8) tlog('storyheading: selected title ' + (ok(t) ? 'set' : 'NOT SET yet') + (nm ? ', name "' + nm + '"' : ''));
        } catch (e) { if (hfails++ < 8) tlog('storyheading: failed: ' + (e.stack || e)); }
      }
    });
    tlog('storyheading: hook installed');
  } catch (e) { tlog('! storyheading hook: ' + e); }

  tlog('ready (text ' + on('text') + ', storyskip ' + on('storyskip') + ', storychoice ' + on('storychoice') + ', storyretry ' + (retryChoice() || 'ask') +
       ', dungeonspeed ' + on('dungeonspeed') + ', chapternames ' + on('chapternames') + ', storyheading ' + on('storyheading') + ')');
})();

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

/* Home music box: iOS port of Android's home_music.js (tested there 11-18). A drop-up box in Home's bottom-right corner
 * picks the song for Home and every menu screen that shares it (cue "bgm_ff7_087"); Game default, Silence, or any of
 * 286 tracks in 11 sets (dc_079 left out: a 4-second sound) (list: Ed's Reawakened tools/home_music.py). Approach of Ed's ffec-home-music, written anew.
 *  Audio  every play request of Command.CriBGMAudioSource for bgm_ff7_087 (as cue sheet or cue name) gets the pick. The
 *         Play overloads call each other: the inner call already carries the pick and still counts as the home song.
 *         Silence: CriWare.CriAtomSource volume (0x2dd5288; _volume @0x7C) held at 0 while the home song plays. A pick
 *         made while it plays switches at once (Play(layer, sheet, cue, CrossFade, 0.5, 0.5, null) from the pump).
 *         Not hooked (too small, forwarders): Play(layer, cue, bool) 0x150d764 and both PrepareAsync - their targets are.
 *  Box    the Story screen's chapter dropdown: its prefab is loaded at Home from Addressables (key
 *         "Screen/Story/pfb_out_game_screen_story_select") by calling the shared LoadAssetAsync<object> (0x372bf3c) with
 *         a LoadAssetAsync<GameObject> MethodInfo built through ffecR; the prefab is read from the returned operation
 *         (Result @0x10 once m_Status @0x1C is 1). Its dropdown is copied into
 *         a hidden DontDestroyOnLoad holder (its leftover list cells destroyed), and the box made from that copy under
 *         Home's ScreenCanvas, bottom right, DisplayType.Up. Shown only while Home is on its Top page
 *         (HomeContentState @0x13C == 1), checked 4 times a second from the PerformUpdate pump (a return from a deeper
 *         screen may skip Home's open calls). Kept objects are stamped with their class: a destroyed object's memory
 *         is reused (Android 11-18).
 * Option model fields written directly (its auto-property setters are ICF-folded on iOS): Label @0x10, Index @0x18,
 * IsSelected @0x1C, IsDisabled @0x28. ON unless "homemusic": false; the pick is "homemusictrack". Logs [homemusic] to
 * Documents/ffec/ffec-homemusic.log. Assumes makeIl2 + __MAP + ffecR above. */
(function homemusic() {
  if (!Process.findModuleByName('UnityFramework') || !globalThis.ffecR) { setTimeout(homemusic, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, R = globalThis.ffecR, P = 'pointer', il2 = makeIl2(base, __MAP);
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), P, [P]); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME_DIR = getenv('HOME'), GD = HOME_DIR + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-homemusic.log';
  var nlog = 0;
  function wlog(s) { if (nlog++ > 400) return; try { send('[homemusic] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }

  var HOME = 'bgm_ff7_087', STORY_KEY = 'Screen/Story/pfb_out_game_screen_story_select';
  var SETS = [["ff7","Final Fantasy VII",["001","002","003","004","005","006","007","008","009","010","011","012","013","014","015","016","017","018","019","020","021","022","023","024","025","026","027","028","029","032","034","035","036","037","039","040","041","042","043","044","045","046","047","048","049","050","051","053","054","057","058","060","061","062","063","064","065","066","067","068","069","070","072","073","074","075","076","078","082","083","086","087"]],["cc","Crisis Core",["004","005","006","007","008","009","010","011","012","013","014","015","016","017","018","019","020","021","022","023","025","026","027","028","029","030","032","033","034","035","036","037","038","040","041","042","043","044","045","046","047","050","052","053"]],["bc","Before Crisis",["001","002","003","004","005","006","007","008","009"]],["dc","Dirge of Cerberus",["001","008","010","012","014","016","018","019","020","021","022","023","024","025","026","027","033","034","036","037","038","040","041","042","043","052","053","060","062","064","066","067","068","070","071","072","073","075"]],["fs","The First Soldier",["002","003","004","005","006","007","008","009","010","011","012","013","014","016","017","019","020","021","022","023","024","026","027","028","029","030","031","032"]],["fs2","The First Soldier (2)",["001","002","003","004","005","006","007","008","009","010","011","012","013","014"]],["ev","Ever Crisis events",["001","002","003","004","006","007","009","010","012","014","015","017","018","020","021","023","024","025","026","027","028","029","030","031","032","034","035","036","037","038","039","040","041","044","045","046","047","048","050","051","052","053","054","055","056","057","058","059","063","064","065","066","067","071","072","074","078","079","080","081","082","083","084","086"]],["r01","Remake (r01)",["006","050","051","052","056","059","084","096","108","122","146","147"]],["r01i","Remake Intermission (r01i)",["03"]],["r01p","Remake (r01p)",["074"]],["r02","Rebirth (r02)",["021","074","151"]]];
  // track titles (Nyx's list ff7ec-bgm-ids.xlsx, Ed's audio-matched titles, battle-data matches, bgm-work audio matches); a track missing here shows "SET NNN"
  var TITLES = {"bc_001":"Theme of Turks (BC-FFVII-Version)","bc_002":"Mission","bc_003":"Survive","bc_004":"Secret Action","bc_005":"Theme of Elfe","bc_006":"Black Beat","bc_007":"Desperate Crisis","bc_008":"Last Labyrinth","bc_009":"Rebirth","cc_004":"First Mission (from FFVII 'Opening - Bombing Mission')","cc_005":"Mako City","cc_006":"Vigilant Night","cc_007":"Encounter","cc_008":"CRISIS CORE Theme - Dreams and Honor","cc_009":"Last Order-Crisis Mix (from LAST ORDER FFVII)","cc_010":"The Terrible Truth","cc_011":"Roaming in the Afternoon Sun","cc_012":"Conflict","cc_013":"The Iron Beast","cc_014":"CRISIS CORE Theme - Under the Apple Tree","cc_015":"The Summoned (from FFVII 'Fight on!')","cc_016":"Burden to Bear","cc_017":"Timely Ambush (from FFVII 'Let the Battles Begin!')","cc_018":"Dark Suits (from FFVII 'Turks' Theme')","cc_019":"Pipes and Steel (from LAST ORDER FFVII)","cc_020":"Combat","cc_021":"CRISIS CORE Theme - The Scars That Remain","cc_022":"A Flower Blooming in the Slums (from FFVII 'Aerith's Theme')","cc_023":"Eyes the Color of the Sky","cc_025":"Anguish","cc_026":"March Through Harsh Terrain (from LAST ORDER FFVII)","cc_027":"A Moment of Camaraderie","cc_028":"Black Wing Unfurled","cc_029":"CRISIS CORE Theme - True Motives","cc_030":"No Honor Remains","cc_032":"Where Light Does Not Reach","cc_033":"New Developments","cc_034":"Mako Monopoly (from FFVII 'Shinra Company')","cc_035":"CRISIS CORE Theme - New Assignment","cc_036":"The Shrouded Village (from FFVII 'Heart of Anxiety')","cc_037":"Parting of Ways","cc_038":"The Ominous Mansion","cc_040":"Prelude to Destruction","cc_041":"Vengeance on the World (from FFVII 'One-Winged Angel')","cc_042":"Night of Seclusion","cc_043":"Duty and Friendship","cc_044":"CRISIS CORE Theme - Blazing Through the Battlefield","cc_045":"Escape into the Wasteland","cc_046":"Resolution","cc_047":"Wandering under the Moonlight","cc_050":"The Planet Has Become My Guardian","cc_052":"The Price of Freedom","cc_053":"Living Legacy","dc_001":"Flicker","dc_008":"Azul the Cerulean","dc_010":"Abhorrence Whirls","dc_012":"Undulation","dc_014":"Ten Year Reunion","dc_016":"Fight Tune \"Killing One Another\"","dc_018":"Memories with Lucrecia","dc_019":"Sneaky Cait Sith","dc_020":"Darkness","dc_021":"Lifestream","dc_022":"Rosso the Crimson","dc_023":"Mysterious Ninja","dc_024":"Ninja Girl of Wutai","dc_025":"Sudden Parting","dc_026":"Discovery in Sadness","dc_027":"A Proposal","dc_033":"Fight Tune \"Crimson Impact\"","dc_034":"Under a Full Moon","dc_036":"Transformation into Chaos","dc_037":"Splinter of Sadness","dc_038":"Deep Darkness of Shinra","dc_040":"Forgotten Tears","dc_041":"Fight Tune \"Messenger of the Dark\"","dc_042":"Awakening","dc_043":"Fight Tune \"The Immaculate\"","dc_052":"First Encounters","dc_053":"Dark Feelings","dc_060":"Bad Feeling","dc_062":"Immaculate Frenzy","dc_064":"Meeting in the Rain","dc_066":"Lucrecia's Research","dc_067":"Flying High","dc_068":"Pure Stream","dc_070":"Central Complex","dc_071":"Uncontrollable Darkness","dc_072":"True Beast","dc_073":"Crumbling Mind","dc_075":"Redeem the World","ff7_001":"The Prelude","ff7_002":"Opening - Bombing Mission","ff7_003":"Mako Reactor","ff7_004":"Anxiety","ff7_005":"Tifa's Theme","ff7_006":"Barret's Theme","ff7_007":"Hurry!","ff7_008":"Lurking in the Darkness","ff7_009":"Shinra, Inc","ff7_010":"Let the Battles Begin!","ff7_011":"Fanfare","ff7_012":"Flowers Blooming in the Church","ff7_013":"Turks' Theme","ff7_014":"Under the Rotting Pizza","ff7_015":"The Oppressed","ff7_016":"Honeybee Inn","ff7_017":"Who...Are You?","ff7_018":"Don of the Slums","ff7_019":"Infiltrating Shinra","ff7_020":"Fight On!","ff7_021":"Red XIII's Theme","ff7_022":"The Chase","ff7_023":"Dear to the Heart","ff7_024":"Main Theme of Final Fantasy VII","ff7_025":"On Our Way","ff7_026":"Good Night, Until Tomorrow","ff7_027":"On That Day, Five Years Ago","ff7_028":"Farm Boy","ff7_029":"Waltz de Chocobo","ff7_032":"In Search of the Man in Black","ff7_034":"Rufus' Welcoming Ceremony","ff7_035":"It's Hard to Stand on Both Feet!","ff7_036":"Trail of Blood","ff7_037":"J-E-N-O-V-A","ff7_039":"Costa del Sol","ff7_040":"Mark of a Traitor","ff7_041":"Mining Town","ff7_042":"Gold Saucer","ff7_043":"Cait Sith's Theme","ff7_044":"Desert Wasteland","ff7_045":"Cosmo Canyon","ff7_046":"Lifestream","ff7_047":"The Great Warrior","ff7_048":"Descendant of Shinobi","ff7_049":"Those Chosen by the Planet","ff7_050":"The Nightmare Begins","ff7_051":"Cid's Theme","ff7_053":"Wutai","ff7_054":"Stolen Materia","ff7_057":"Jackpot!","ff7_058":"Tango of Tears","ff7_060":"Words Drowned by Fireworks","ff7_061":"Forested Temple","ff7_062":"Listen to the Cries of the Planet","ff7_063":"Aerith's Theme","ff7_064":"Buried in Snow","ff7_065":"The North Cave","ff7_066":"Reunion","ff7_067":"Who... Am I?","ff7_068":"Shinra's Full-Scale Assault","ff7_069":"Attack of the Weapon","ff7_070":"The Highwind Takes to the Skies","ff7_072":"Provincial Town","ff7_073":"From the Edge of Despair","ff7_074":"Other Side of the Mountain","ff7_075":"Hurry Up!","ff7_076":"Launching a Dream into Space","ff7_078":"Open Your Heart","ff7_082":"Birth of a God","ff7_083":"One-Winged Angel","ff7_087":"FF7 Ever Crisis Title Theme","fs_002":"Battle Theme","fs_003":"Boss Battle Theme 1","fs_004":"Team Glenn","fs2_005":"The First Soldier Episode II Battle Theme","fs2_006":"The First Soldier Episode II Boss Battle Theme","fs2_007":"Blademaster Masamune","fs2_009":"Demon Masamune","fs2_011":"Spirit Demon Masamune","fs2_014":"Revenant Mother Alissa - JENOVA","fs_014":"Boss Battle Theme 2","fs_029":"Boss Battle Theme 3","ev_002":"A Resonant Waltz Battle","ev_009":"A Holiday Battle","ev_059":"The All Knowing Slime and the Thespian Soldier","ev_067":"Lightning Battle","ev_072":"2B & Pod 042 Battle","ev_086":"Ultimate Weapon Majeure Battle","ev_041":"Kefka EX Battle","r01_052":"Odin Battle","ff7_086":"Those Chosen by the Planet - Bell Only","fs_007":"The Rhadore Archipelago","fs_013":"The Professor","fs_011":"Observable Conclusions","fs_010":"Just Run!","fs_009":"The Orchard","fs_008":"A Total Lie","fs_006":"Rosen's Theme","fs_005":"Alone","fs_016":"Flow of Mana","fs_012":"Padapili Sea Cave","fs_019":"Rhadore - Main Island","fs_017":"Logues Ruins","fs_020":"Rhadoran Pursuit","fs_023":"One-Winged","fs_022":"Sunsin Cave","fs_026":"Cawpine Caverns","fs_021":"Battle Theme 2","fs_024":"Cries of the Planet","fs_027":"Grastia Path","fs_030":"Hanaja Hill","fs_032":"Buno D'rhad","fs_031":"Becoming a Hero","ev_001":"Pumpkin Fest","ev_014":"Happy New Year","ev_015":"Chocobo Theme Celebration","ev_029":"Knights of Judgment - Project Zero Remnant","ev_044":"Beach Festival","ev_045":"The Cetra's Story - Birth of the Destroyer","fs2_001":"The Forbidden Land","fs2_003":"Return","fs2_004":"The Looming Trials","fs2_008":"To Robio","fs2_010":"Memories of the Land","fs2_012":"The Abandoned Palace Gardens","fs2_013":"Scarlet Pavilion of Igara","fs_028":"Flames of Shinra Opposition","r02_074":"Sealed Memory","r01_006":"Mako Reactor 1 - Battle Edit","r01_050":"Tightrope","r01_051":"Maze of Scrap Metal","r01_056":"The Airbuster","r01_059":"The Turks: Reno","r01_084":"Hell House","r01_096":"Abzu","r01_108":"Eligor","r01_122":"Infinity's End","r01_146":"Rufus Shinra","r01_147":"The Arsenal","r01i_03":"Descendant of Shinobi - Battle Edit","ev_003":"A Place to Call Home","ev_004":"Fanfare (FFIX)","ev_006":"Beyond the Twilight","ev_007":"Black Waltz","ev_036":"Battle (FFVI)","ev_037":"Kefka","ev_038":"Terra's Theme","ev_039":"Searching for Friends","ev_046":"The Decisive Battle","ev_065":"The Promise","ev_066":"The Sunleth Waterscape","ev_081":"Separate Paths","ev_082":"Prelude to Final Fantasy XIII","ev_083":"Lightning's Theme","ev_084":"Sustained by Hate","ev_074":"For the Reunion","ev_079":"Divinity II","ev_080":"Advent - One-Winged Angel","ev_010":"Midnight Rendezvous","ev_023":"High Five","ev_024":"An Unforgettable Night","ev_057":"Let the Battles Begin! -Remake-","ev_021":"Materia Guardian","ev_058":"Battle Square - Musclehead Colosseum"};
  // 11-19: 'Random' = a different track each time the home song starts (and again on picking Random). Same as PC/Android.
  var ENTRIES = [{ label: 'Game default', cue: '' }, { label: 'Silence', cue: 'mute' }, { label: 'Random', cue: 'random' }];
  SETS.forEach(function (s) {
    ENTRIES.push({ label: '— ' + s[1] + ' —', cue: null });
    s[2].forEach(function (n) { ENTRIES.push({ label: (TITLES[s[0] + '_' + n] || s[0].toUpperCase() + ' ' + n) + (s[0] + '_' + n === 'ff7_087' ? ' (home)' : ''), cue: 'bgm_' + s[0] + '_' + n }); });
  });

  // ---- switch + pick (features file; the Mods tab's ffecOnFlag keeps the switch live)
  var on = true, pick = '', readAt = 0;
  function read() {
    var t = Date.now(); if (t - readAt < 1000) return; readAt = t;
    try { var j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); on = j.homemusic !== false; var v = typeof j.homemusictrack === 'string' ? j.homemusictrack : ''; pick = v === 'mute' || v === 'random' || /^bgm_[a-z0-9_]+$/.test(v) ? v : ''; } catch (e) {}
  }
  function choice() { read(); return on ? pick : ''; }
  // Random: the rolled track (a different one from the last roll)
  var randCue = '';
  function roll() {
    var all = ENTRIES.filter(function (e) { return e.cue && e.cue.indexOf('bgm_') === 0 && e.cue !== randCue; });
    randCue = all[Math.floor(Math.random() * all.length)].cue;
    return randCue;
  }
  function save(v) {
    var j = null;
    for (var i = 0; i < 3 && j === null; i++) { try { j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); } catch (e) {} }
    if (j === null) { wlog('NOT saved (features file unreadable)'); return; }
    j.homemusictrack = v;
    try { var f = new File(FF, 'w'); f.write(JSON.stringify(j, null, 2)); f.close(); pick = v; readAt = Date.now(); wlog('pick -> ' + (v || 'game default')); } catch (e) { wlog('! save: ' + e); }
  }
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (k === 'homemusic') { on = v !== false; readAt = 0; wlog('homemusic -> ' + on); } };

  try {
    function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
    var V2 = ['float', 'float'], V3 = ['float', 'float', 'float'];
    var F = {
      // proven by the other iOS modules
      inst: nf(0x7066ea4, P, [P, P, P]), alive: nf(0x70664ec, 'bool', [P, P]), getName: nf(0x70666b4, P, [P, P]), setName: nf(0x7066774, 'void', [P, P, P]),
      // tr: Component.get_transform (components only); goTr: GameObject.get_transform (0x70626d4, checked 11-18)
      go: nf(0x7060b10, P, [P, P]), tr: nf(0x7060ad0, P, [P, P]), goTr: nf(0x70626d4, P, [P, P]), goComp: nf(0x7062008, P, [P, P, P]),
      active: nf(0x7062834, 'void', [P, 'bool', P]), activeSelf: nf(0x7062884, 'bool', [P, P]), activeH: nf(0x70628c4, 'bool', [P, P]),
      child: nf(0x7072008, P, [P, 'int', P]), nChild: nf(0x7071900, 'int', [P, P]), parent: nf(0x706f3fc, P, [P, P]), enabled: nf(0x70609d0, 'void', [P, 'bool', P]),
      setText: nf(0x6fa02c0, 'void', [P, P, P]),
      // TMP_Text (11-24): get_text, get_fontSize, set_fontSizeMin/Max, set_enableAutoSizing, set_enableWordWrapping
      getText: nf(0x6fa01d4, P, [P, P]), fontSize: nf(0x6fa15d4, 'float', [P, P]), fsMin: nf(0x6fa1870, 'void', [P, 'float', P]), fsMax: nf(0x6fa18c8, 'void', [P, 'float', P]),
      autoSize: nf(0x6fa1818, 'void', [P, 'bool', P]), wrap: nf(0x6fa1c84, 'void', [P, 'bool', P]), setAP: nf(0x706dfe8, 'void', [P, V2, P]), setLS: nf(0x70702f4, 'void', [P, V3, P]),
      // new here (prologues checked 11-18)
      play7: nf(0x150d1c8, 'void', [P, 'int', P, P, 'int', 'float', 'float', P, P]),   // CriBGMAudioSource.Play(layer, sheet, cue, switch, out, in, onReady)
      setVol: nf(0x2dd5288, 'void', [P, 'float', P]),                                  // CriAtomSource.set_volume
      ddSetup: nf(0x1477844, 'void', [P, P, P]), ddSelect: nf(0x1478370, 'void', [P, P, P]), ddClose: nf(0x14786cc, 'void', [P, P]),
      dontDestroy: nf(0x7067424, 'void', [P, P]), destroyImm: nf(0x70671e8, 'void', [P, P]),
      gcic: nf(0x7060f34, P, [P, P, 'bool', P]),                                        // GameObject.GetComponentsInChildren(Type, bool)
      setParent: nf(0x707059c, 'void', [P, P, 'bool', P]), lastSib: nf(0x70719c0, 'void', [P, P]),
      anchorMin: nf(0x706dd50, 'void', [P, V2, P]), anchorMax: nf(0x706de9c, 'void', [P, V2, P]), pivot: nf(0x706e280, 'void', [P, V2, P]),
      overrideSort: nf(0x728cdcc, 'void', [P, 'bool', P]), sortOrder: nf(0x728ce5c, 'void', [P, 'int', P]), cgAlpha: nf(0x728956c, 'void', [P, 'float', P]),
      addrLoad: nf(0x372bf3c, [P, 'int', P, 'bool'], [P, P])                             // Addressables.LoadAssetAsync<object>(object key)  static, shared
    };
    // class pointers read from the type table when needed, not at start-up (a class not yet initialised there reads as
    // nothing / garbage - 11-18: FindObjectsOfTypeAll with it faulted)
    var TABLE = base.add(0xc2924e8).readPointer(), KC = {};
    function klass(name) { if (KC[name]) return KC[name]; var k = TABLE.add(il2.cls(name).idx * 8).readPointer(); if (ok(k) && ok(k.add(0x10).readPointer())) KC[name] = k; return KC[name] || NULL; }
    var O = { atom: 0x18, layer: 0x3c, vol: 0x7c, display: 0x40, mLabel: 0x10, mIndex: 0x18, mSel: 0x1c, mDis: 0x28, homeState: 0x13c, btnText: 0x130 };

    function ok(p) { return !!p && !p.isNull(); }
    function rstr(p) { return il2.readStr(p); }
    function sstr(j) { return R.sstr(j); }
    function nameOf(o) { return rstr(F.getName(o, NULL)) || ''; }
    function compGO(g, type) { var c = F.goComp(g, sstr(type), NULL); return ok(c) ? c : null; }     // on a GameObject
    function comp(o, type) { return compGO(F.go(o, NULL), type); }                                   // on a Component
    function arr(a) { var out = []; if (!ok(a)) return out; var n = a.add(0x18).readU32(); for (var i = 0; i < n; i++) out.push(a.add(0x20 + i * 8).readPointer()); return out; }
    var TY = {};
    function ty(n) { return TY[n] || (TY[n] = R.type(n)); }
    function kids(g, typeName) { return arr(F.gcic(g, ty(typeName), 1, NULL)); }                     // g: a GameObject
    // a kept object: the pointer plus its class; a different class at that address means it was destroyed and reused
    function keepObj(p) { return ok(p) ? { p: p, k: p.readPointer() } : null; }
    function alive(x) { try { return !!x && ok(x.p) && x.p.readPointer().equals(x.k) && !!F.alive(x.p, NULL); } catch (e) { return false; } }

    // ---- main-thread work: the PerformUpdate pump (a later() call runs inside a hook callback: see CLAUDE.md gotcha)
    var q = [];
    function later(ms, fn, what) { q.push({ at: Date.now() + ms, fn: fn, what: what }); }
    HOOK.attach(base.add(0x7149f60), { onEnter: function () {
      if (!q.length) return;
      var now = Date.now(), due = q.filter(function (x) { return x.at <= now; }); if (!due.length) return;
      q = q.filter(function (x) { return x.at > now; });
      due.forEach(function (x) { try { x.fn(); } catch (e) { wlog('! ' + (x.what || 'later') + ': ' + (e.stack || e)); } });
    } });

    // ================= audio =================
    var src = null, homeNow = false, playing = '', heldVol = null, live = null, subAt = 0, seen = 0;
    // [rva, label, number of argument registers to scan]
    [[0x150d1c8, 'Play/7', 4], [0x150d5a4, 'Play/9', 3], [0x150d734, 'Play/8', 3], [0x150d774, 'Play/8b', 3], [0x150dbd8, 'PlayAsync/5', 4],
     [0x150dd44, 'PlayAsync/6', 5], [0x150df48, 'PlayOrRestartAsync', 6], [0x150e110, 'RestartAsync', 6], [0x150d42c, 'PrepareInternalAsync', 5]].forEach(function (h) {
      HOOK.attach(base.add(h[0]), { onEnter: function (a) {
        try {
          var cues = [], pickNow = choice(), want = pickNow === 'random' ? randCue : pickNow;
          for (var i = 0; i < h[2]; i++) {
            var p = a[i]; if (!ok(p) || p.compare(ptr(0x10000)) < 0) continue;
            var k; try { k = p.readPointer(); } catch (e) { continue; }
            if (k.equals(klass('Command.CriBGMAudioSource'))) { if (!src || !src.p.equals(p)) src = keepObj(p); continue; }
            if (!k.equals(klass('System.String'))) continue;
            var s = rstr(p) || ''; if (s.indexOf('bgm_') !== 0) continue;
            cues.push(s);
            // Random: a new roll only when the rolled track isn't already playing - the game asks for the home song again on
            // screens that share it (11-19 tester: Events staging switched tracks; a fixed pick just carries on there)
            if (s === HOME && pickNow === 'random' && (!randCue || playing !== randCue)) { want = roll(); wlog('random -> ' + want); }
            if (s === HOME && want && want !== 'mute') { a[i] = sstr(want); subAt = Date.now(); }
          }
          if (!cues.length) return;
          var last = cues[cues.length - 1];
          homeNow = last === HOME || (!!want && want !== 'mute' && last === want && Date.now() - subAt < 3000);
          playing = homeNow && want && want !== 'mute' ? want : last;
          if (seen++ < 40) wlog(h[1] + ' ' + cues.join(' / ') + (homeNow && want ? ' -> ' + want : ''));
        } catch (e) { wlog('! ' + h[1] + ': ' + e); }
      } });
    });
    function tick() {
      if (!src || !alive(src)) return;
      var pickNow = choice(), atom = src.p.add(O.atom).readPointer();
      // Random picked while the home song plays (or picked again): a new roll now
      if (pickNow === 'random' && (live !== 'random' || !randCue) && homeNow) { roll(); wlog('random -> ' + randCue); try { showSet('random'); } catch (e) {} }
      var want = pickNow === 'random' ? randCue : pickNow;
      if (ok(atom)) {
        if (homeNow && want === 'mute') {
          var v = atom.add(O.vol).readFloat();
          if (heldVol === null) { heldVol = v > 0 ? v : 1; wlog('silence (volume ' + v + ' -> 0)'); }
          if (v !== 0) F.setVol(atom, 0, NULL);
        } else if (heldVol !== null) { F.setVol(atom, heldVol, NULL); wlog('volume back to ' + heldVol); heldVol = null; }
      }
      if (!homeNow || want === 'mute') { live = pickNow; return; }
      var target = want || HOME;
      if (live === pickNow || playing === target) { live = pickNow; return; }
      live = pickNow;
      wlog('pick changed while the home song plays: ' + playing + ' -> ' + target);
      var t = sstr(target);
      F.play7(src.p, src.p.add(O.layer).readS32(), t, t, 2, 0.5, 0.5, NULL, NULL);   // 2 = CrossFade; our own call: no hook sees it
      playing = target; homeNow = true;
    }

    // ================= the box =================
    var tpl = null, holder = null, box = null, models = [], setLabel = null, selLabel = null, loadAsked = 0;
    // Addressables.LoadAssetAsync<GameObject>(object key), built here (not borrowed from the game's own loads: they are
    // typed per asset - 11-18, a modal's MethodInfo loaded the Story prefab as the wrong type and the game froze). The
    // definition is found among Addressables' declared static methods by name, one parameter of type object (Il2CppType
    // type 0x1C), inflated for GameObject, and accepted only if its code is the shared LoadAssetAsync (0x372bf3c).
    var goMI = null, miTried = false;
    function buildGoMI() {
      if (goMI || miTried) return; miTried = true;
      var gm = R.method(R.type('System.RuntimeType'), 'GetMethods', R.BF.InstAll | 2, { ret: P, args: ['int'] });
      var list = arr(gm.call(R.type('UnityEngine.AddressableAssets.Addressables, Unity.Addressables'), R.BF.StatAll | 2)), def = null;
      list.forEach(function (rmi) {
        if (def) return;
        var mi = rmi.add(0x10).readPointer(); if (!ok(mi)) return;
        if (mi.add(0x18).readPointer().readCString() !== 'LoadAssetAsync' || mi.add(0x52).readU8() !== 1) return;
        var t0 = mi.add(0x30).readPointer().readPointer(); if (ok(t0) && t0.add(0xa).readU8() === 0x1c) def = rmi;
      });
      if (!def) { wlog('! LoadAssetAsync(object) not found among ' + list.length + ' methods'); return; }
      var g = R.inflate(def, [R.type('UnityEngine.GameObject, UnityEngine.CoreModule')]);
      if (!g.fp.equals(base.add(0x372bf3c))) { wlog('! LoadAssetAsync<GameObject> code UF+0x' + g.fp.sub(base).toString(16) + ' is not the shared 0x372bf3c - not used'); return; }
      goMI = g.mi; wlog('LoadAssetAsync<GameObject> built (shared code confirmed)');
    }
    function park(srcDP) {
      if (alive(tpl)) return;
      if (!alive(holder)) {
        var h = R.create('UnityEngine.GameObject, UnityEngine.CoreModule');
        F.setName(h, sstr('ffec-music-box-template'), NULL); F.dontDestroy(h, NULL); F.active(h, 0, NULL);
        holder = keepObj(h);
      }
      var copy = F.inst(F.go(srcDP, NULL), F.goTr(holder.p, NULL), NULL), dead = 0;   // holder: a GameObject
      kids(copy, 'UnityEngine.Transform, UnityEngine.CoreModule').forEach(function (t) { if (/^pfb_out_game_dropdown_option_cell/.test(nameOf(t))) { F.destroyImm(F.go(t, NULL), NULL); dead++; } });
      tpl = keepObj(compGO(copy, 'DropdownPresenter'));
      wlog('template kept: a copy of ' + nameOf(F.go(srcDP, NULL)) + ' (' + dead + ' list cells removed)');
    }
    // the load: LoadAssetAsync returns AsyncOperationHandle<T> (32 bytes); its m_InternalOp is an AsyncOperationBase<T>:
    // <Result> @0x10, m_Status @0x1C (1 Succeeded, 2 Failed). The prefab is read from there, never searched for (11-18:
    // FindObjectsOfTypeAll gave an object every call on faulted). Every object is checked by class before any call on it.
    var op = null;
    function isA(p, name) { try { return ok(p) && p.readPointer().equals(klass(name)); } catch (e) { return false; } }
    function loadTemplate() {
      if (alive(tpl)) return;
      if (!op) {
        step = 'build loader'; buildGoMI(); if (!goMI) return;
        if (Date.now() - loadAsked < 15000) return;
        step = 'addrLoad'; var r = F.addrLoad(sstr(STORY_KEY), goMI); op = ok(r[0]) ? r[0] : null; loadAsked = Date.now();
        wlog('Addressables: asked for ' + STORY_KEY + (op ? '' : ' - no operation returned'));
        return;
      }
      step = 'load status'; var st = op.add(0x1c).readS32();
      if (st === 2) { wlog('Addressables: ' + STORY_KEY + ' failed'); op = null; return; }
      if (st !== 1) return;
      var go = op.add(0x10).readPointer(); op = null;
      if (!isA(go, 'UnityEngine.GameObject')) { wlog('Addressables: the result is not a GameObject - not used'); return; }
      step = 'prefab dropdowns'; var ds = kids(go, 'Command.OutGame.DropdownPresenter, Assembly-CSharp').filter(function (d) { return isA(d, 'Command.OutGame.DropdownPresenter'); });
      wlog('Addressables: ' + nameOf(go) + ' loaded, ' + ds.length + ' dropdown(s)');
      if (ds.length) { step = 'park'; park(ds[0]); }
    }
    function setOf(cue) { var m = /^bgm_([a-z0-9]+)_/.exec(cue || ''); if (!m) return ''; var s = SETS.filter(function (x) { return x[0] === m[1]; })[0]; return s ? s[1] : ''; }
    // the closed box (11-24, tester's layout, as on PC): the small label shows the track's code ("FF7 001", or Game default /
    // Silence / Random), the big one (Story's chapter name) its title, or its set when it has none; the open list keeps the titles
    function codeOf(cue) { var m = /^bgm_([a-z0-9]+)_(\w+)$/.exec(cue || ''); if (m) return m[1].toUpperCase() + ' ' + m[2]; var e = ENTRIES.filter(function (x) { return x.cue === cue; })[0]; return e ? e.label : ''; }
    function titleOf(cue) { return TITLES[(cue || '').replace(/^bgm_/, '')] || setOf(cue); }
    function showSet(cue) {
      var t = cue === 'random' ? randCue : cue;
      if (alive(setLabel)) try { var ad = comp(setLabel.p, 'TextMeshProLocalizeTextAdapter'); if (ad) F.enabled(ad, 0, NULL); F.setText(setLabel.p, sstr(titleOf(t)), NULL); } catch (e) {}
      if (alive(selLabel)) try { F.setText(selLabel.p, sstr(codeOf(cue)), NULL); } catch (e) {}
    }
    // the small label: the box's own text showing the picked entry (found by its text after the first select)
    function findSel(want) {
      if (alive(selLabel)) return;
      try { kids(F.go(box.p, NULL), 'TMPro.TextMeshProUGUI, Unity.TextMeshPro').forEach(function (t) {
        if (alive(selLabel) || (setLabel && t.equals(setLabel.p))) return;
        if ((rstr(F.getText(t, NULL)) || '') === want) { selLabel = keepObj(t); wlog('code label: ' + nameOf(F.go(t, NULL))); }
      }); } catch (e) { wlog('! code label: ' + e); }
      if (!alive(selLabel)) wlog('! code label: no text "' + want + '" in the box');
    }
    // long titles: the big label shrinks to fit on one line
    function fitBig() {
      if (!alive(setLabel)) return;
      try { var f = F.fontSize(setLabel.p, NULL); F.fsMax(setLabel.p, f, NULL); F.fsMin(setLabel.p, f * 0.45, NULL); F.autoSize(setLabel.p, 1, NULL); F.wrap(setLabel.p, 0, NULL); } catch (e) { wlog('! fit: ' + e); }
    }
    function fill() {
      var list = R.create('System.Collections.Generic.List`1[[Command.OutGame.DropdownOptionModel, Assembly-CSharp]], mscorlib');
      var add = R.method(R.typeOf(list), 'Add', R.BF.InstAll, { ret: 'void', args: [P] });
      var cur = choice(), sel = 0; models = [];
      ENTRIES.forEach(function (e, i) {
        var m = R.create('Command.OutGame.DropdownOptionModel');
        m.add(O.mLabel).writePointer(sstr(e.label)); m.add(O.mIndex).writeS32(i);
        if (e.cue === null) m.add(O.mDis).writeU8(1);
        if (e.cue === cur) sel = i;
        add.call(list, m); models.push(m);
      });
      models[sel].add(O.mSel).writeU8(1);
      F.ddSetup(box.p, list, NULL);
      try { F.ddSelect(box.p, models[sel], NULL); } catch (e) { wlog('! select: ' + e); }
      findSel(ENTRIES[sel].label); showSet(ENTRIES[sel].cue);
    }
    function showBox(show) {
      if (!alive(box)) return;
      if (!show) try { F.ddClose(box.p, NULL); } catch (e) {}
      F.active(F.go(box.p, NULL), show && on ? 1 : 0, NULL);
    }
    function addBox(home) {
      if (alive(box)) return;
      box = null; setLabel = null; selLabel = null;
      if (!on) return;
      loadTemplate();
      if (!alive(tpl)) return;
      var ht = F.tr(home.p, NULL), parent = ht;
      for (var c = 0, n = F.nChild(ht, NULL); c < n; c++) { var k = F.child(ht, c, NULL); if (nameOf(k) === 'ScreenCanvas') parent = k; }
      var go = F.inst(F.go(tpl.p, NULL), parent, NULL);
      F.setName(go, sstr('ffec-music-box'), NULL); F.active(go, 1, NULL);
      box = keepObj(compGO(go, 'DropdownPresenter'));
      box.p.add(O.display).writeS32(1);   // DropdownOption.DisplayType.Up
      var rt = F.goTr(go, NULL);                                                       // go: a GameObject
      // the bottom-right corner (11-19, tester's pick; the new-account guide-mission bar is raised above it instead, below)
      F.anchorMin(rt, [1, 0], NULL); F.anchorMax(rt, [1, 0], NULL); F.pivot(rt, [1, 0], NULL); F.setAP(rt, [-26, 23.5], NULL);
      F.setLS(rt, [1, 1, 1], NULL); F.lastSib(rt, NULL);
      try { kids(go, 'UnityEngine.CanvasGroup, UnityEngine.UIModule').forEach(function (g) { F.cgAlpha(g, 1, NULL); }); } catch (e) { wlog('! fade groups: ' + e); }
      try { kids(go, 'UnityEngine.Canvas, UnityEngine.UIModule').forEach(function (cv, i) { F.overrideSort(cv, 1, NULL); F.sortOrder(cv, 50 + i, NULL); }); } catch (e) { wlog('! canvases: ' + e); }
      try { kids(go, 'TMPro.TextMeshProUGUI, Unity.TextMeshPro').forEach(function (t) { if (!setLabel && nameOf(F.go(t, NULL)) === 'ChapterNameLabel') setLabel = keepObj(t); }); } catch (e) {}
      fitBig();
      fill();
      wlog('box on Home (bottom right, opens upward; ' + ENTRIES.length + ' entries)');
    }
    var homeP = null, lastTry = 0, lastSeen = '', visErrs = 0;
    [0x20276b8, 0x202773c].forEach(function (rva) { HOOK.attach(base.add(rva), { onEnter: function (a) { homeP = keepObj(a[0]); } }); });   // ScreenWillOpen, OnOpenComplete
    // 11-19 (tester: the box in the corner covered the new-account guide-mission bar's claim button; the box should stay
    // in the corner): the bar (Command.OutGame.GuideMission.GuideMissionPopupManager) is raised by "homemusicbarlift"
    // (default 85) when it's set up (Setup 0x1757aec), while the box is on. Once per bar: its GameObject's name is marked.
    // Same as PC 2.4 / Android.
    var getAP = nf(0x706df40, V2, [P, P]);                                                   // RectTransform.get_anchoredPosition
    HOOK.attach(base.add(0x1757aec), { onEnter: function (a) { this.me = a[0]; }, onLeave: function () {
      try {
        read(); if (!on || !ok(this.me)) return;
        var go = F.go(this.me, NULL), nm0 = nameOf(go);
        if (/ \[ffec\]$/.test(nm0)) return;
        var lift = 85; try { var jl = JSON.parse(File.readAllText(FF).replace(/^\uFEFF/, '')).homemusicbarlift; if (typeof jl === 'number' && jl >= 0 && jl < 400) lift = jl; } catch (e) {}
        var rt = F.tr(this.me, NULL), ap = getAP(rt, NULL);
        F.setAP(rt, [ap[0], ap[1] + lift], NULL);
        F.setName(go, sstr(nm0 + ' [ffec]'), NULL);
        wlog('guide-mission bar raised ' + lift + ' above the box (y ' + ap[1].toFixed(1) + ' -> ' + (ap[1] + lift).toFixed(1) + ')');
      } catch (e) { wlog('! guide-mission bar: ' + e); }
    } });
    function onTop() {
      var why, top = false;
      if (!on) why = 'off'; else if (!homeP) why = 'no Home seen'; else if (!alive(homeP)) why = 'Home gone';
      else { var st = homeP.p.add(O.homeState).readS32(), act = !!F.activeH(F.go(homeP.p, NULL), NULL); top = st === 1 && act; why = 'Home page ' + st + (st === 1 ? ' (Top)' : '') + (act ? '' : ', not on screen'); }
      if (why !== lastSeen) { lastSeen = why; wlog('visibility: ' + why); }
      return top;
    }
    var nextVis = 0, step = '', broken = false;
    HOOK.attach(base.add(0x7149f60), { onEnter: function () {
      var now = Date.now(); if (now < nextVis) return; nextVis = now + 250;
      if (broken) { try { tick(); } catch (e) {} return; }
      try {
        step = 'tick'; tick();
        step = 'onTop'; var top = onTop();
        if (top && !alive(box)) { if (now - lastTry > 1000) { lastTry = now; step = 'addBox'; addBox(homeP); } return; }
        step = 'show'; if (alive(box) && !!F.activeSelf(F.go(box.p, NULL), NULL) !== top) showBox(top);
      } catch (e) {
        wlog('! visibility [' + step + ']: ' + (e.stack || e));
        if (++visErrs >= 3) { broken = true; wlog('music box off for this session after 3 errors (the music swap stays on)'); }
      }
    } });
    // a pick in our box (the game's own tap: hooks fire here)
    HOOK.attach(base.add(0x1478ab4), { onEnter: function (a) {
      if (!alive(box) || !a[0].equals(box.p)) return;
      try {
        var i = a[1].add(O.mIndex).readS32(), e = ENTRIES[i];
        if (!e || e.cue === null) return;
        save(e.cue); live = null; showSet(e.cue);
        later(0, function () { showSet(e.cue); }, 'labels');   // after the box writes the picked title into its label
        wlog('picked ' + e.label);
      } catch (err) { wlog('! pick: ' + err); }
    } });
    read();
    wlog('ready (on=' + on + ', ' + (ENTRIES.length - 3 - SETS.length) + ' tracks)');
  } catch (e) { wlog('NOT installed: ' + (e.stack || e)); }
})();

/* ffec-hb: bump the native wrapper's stall-watchdog heartbeat once per frame. Only active with the WATCHDOG build
 * (libffecmods-watchdog.dylib exports ffec_hb / ffec_wd_dump); a no-op on any other build. The exports are in
 * LC_SYMTAB, not the exports trie, so resolve with enumerateSymbols (handoff Part 1). globalThis.ffecWdDump() forces a
 * dump on demand. The watchdog is what makes Draw Intro debuggable: if a hook blocks the main thread, the heartbeat
 * stops and the native watchdog (which keeps running) dumps every thread's state to Documents/ffwrap.log. */
(function hb() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(hb, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base;
  function sym(name) {
    var m = Process.findModuleByName('libffecmods.dylib'); if (!m) return null;
    try { var s = m.enumerateSymbols(); for (var i = 0; i < s.length; i++) if (s[i].name === name || s[i].name === '_' + name) return s[i].address; } catch (e) {}
    return null;
  }
  var hbA = sym('ffec_hb'), dumpA = sym('ffec_wd_dump');
  if (!hbA) { try { send('[hb] no ffec_hb export - not the watchdog build; heartbeat off'); } catch (e) {} return; }
  var hbFn = new NativeFunction(hbA, 'void', []);
  globalThis.ffecWdDump = dumpA ? new NativeFunction(dumpA, 'void', []) : function () {};
  (globalThis.HOOK || Interceptor).attach(base.add(0x7149f60), { onEnter: function () { try { hbFn(); } catch (e) {} } });   // CanvasUpdateRegistry.PerformUpdate
  try { send('[hb] heartbeat on (watchdog build) - stalls dump to Documents/ffwrap.log'); } catch (e) {}
})();

/* ffec-drawoutfit (iOS port of the Android mod, ffec-mods.js ~5611-5905): the draw intro's swordsman.
 *  - Who: Cloud, Zack, young Sephiroth, Sephiroth, Angeal, Glenn or Matt - one of those switched on in the Mods tab,
 *    picked at random per intro (none on: Cloud). They play Cloud's own intro moves.
 *  - Outfit: a random outfit of that character; sword: the outfit's own ("drawoutfit", on unless false) or any of that
 *    character's swords ("drawoutfitmix", off unless true).
 * How (iOS): AssetManager.LoadAssetWithHandleAsync<T> is generic-shared code (0x3191f84); its MethodInfo for
 * CharacterAssetData / WeaponAssetData is HARVESTED from the game's own calls (x4, keyed by the path's folder). At
 * GachaSceneBehaviour.OnBeginLoad the chosen outfit + sword are requested (CancellationToken.None, path, false, true);
 * the returned UniTask<IAssetHandle<T>> (24 bytes, x8) carries the handle at once if cached - otherwise the load runs and
 * the call is repeated at GachaCutsceneMainBase.Setup, by then cached. AssetHandle<T>.Asset @+0x10; *AssetData.prefab
 * @+0x18. In Setup the game's own "wear the costume?" check (blr ; cmp w0,#1 ; b.ne) is forced with the chosen model as
 * _characterWearObject (@0x50); after Setup the sword is put on the model's hand bone (as Cloud's) and Cloud's hidden;
 * for anyone but Cloud the face bones are offset each frame by (own rest - Cloud's rest). Murasame draws are left alone
 * only when Cloud is picked. */
(function drawoutfit() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(drawoutfit, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, il2 = makeIl2(base, __MAP);
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-drawoutfit.log';
  var nlog = 0;
  function wlog(s) { if (nlog++ > (globalThis.FFEC_DRAW_DIAG ? 1500 : 300)) return; try { send('[draw-outfit] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }
  var DATA = {"1":{"pairs":[[1001,1001],[1003,1008],[1004,1020],[1005,1021],[1006,1022],[1007,1025],[1008,1028],[1009,1029],[1010,1031],[1011,1033],[1012,1036],[1013,1038],[1014,1039],[1016,1043],[1017,1007],[1018,1044],[1019,1048],[1020,1049],[1021,1050],[1022,1051],[1023,1055],[1024,1001]],"swords":[1001,1002,1003,1004,1006,1007,1008,1009,1012,1013,1015,1020,1021,1022,1024,1025,1028,1029,1030,1031,1032,1033,1034,1035,1036,1037,1038,1039,1040,1042,1043,1044,1045,1046,1047,1048,1049,1050,1051,1052,1053,1054,1055]},"20":{"pairs":[[20001,20001],[20002,20001],[20004,20009],[20005,20011],[20006,20003],[20007,20012],[20008,20014],[20009,20018],[20010,20019],[20011,20020],[20012,20023],[20013,20031],[20014,20032],[20015,20034],[20016,20038],[20018,20042],[20019,20001]],"swords":[20001,20002,20003,20004,20005,20006,20007,20008,20009,20010,20011,20012,20013,20014,20015,20016,20018,20019,20020,20023,20024,20025,20026,20027,20028,20029,20031,20032,20034,20035,20036,20037,20038,20039,20041,20042]},"49":{"pairs":[[49001,49001],[49002,49002],[49003,49010],[49004,49011],[49005,49005],[49006,49015],[49007,49017],[49008,49016],[49009,49018],[49010,49024],[49011,49028],[49012,49030],[49013,49032],[49014,49033],[49015,49035],[49017,49037],[49018,49039],[49019,49040],[49020,49041],[49021,49043],[49022,49001]],"swords":[49001,49002,49003,49004,49005,49006,49007,49008,49009,49010,49011,49012,49013,49015,49016,49017,49018,49019,49020,49022,49023,49024,49026,49027,49028,49029,49030,49031,49032,49033,49034,49035,49037,49039,49040,49041,49042,49043]},"60":{"pairs":[[60001,60001],[60002,60007],[60003,60005],[60004,60010],[60005,60012],[60007,60014],[60008,60001],[60009,60001],[60010,60001]],"swords":[60001,60002,60003,60004,60005,60006,60007,60008,60009,60010,60012,60014]},"56":{"pairs":[[56001,56001],[56002,56003],[56003,56010],[56004,56013],[56005,56019],[56006,56022],[56008,56026],[56009,56030],[56010,56001],[56012,56001]],"swords":[56001,56002,56003,56004,56005,56006,56007,56008,56009,56010,56011,56012,56013,56014,56015,56016,56017,56019,56020,56021,56022,56023,56025,56026,56027,56028,56029,56030,56032]},"50":{"pairs":[[50001,50001],[50002,50008],[50003,50011],[50004,50012],[50005,50013],[50006,50016],[50007,50020],[50008,50030],[50009,50031],[50010,50032],[50011,50034]],"swords":[50001,50002,50003,50004,50005,50006,50007,50008,50010,50011,50012,50013,50014,50015,50016,50018,50019,50020,50021,50022,50023,50024,50026,50027,50029,50030,50031,50032,50033,50034]},"51":{"pairs":[[51001,51001],[51002,51001],[51003,51009],[51004,51012],[51005,51015],[51006,51023],[51007,51026],[51008,51030],[51009,51032]],"swords":[51001,51002,51003,51004,51005,51006,51007,51008,51009,51010,51012,51013,51015,51016,51017,51018,51020,51021,51022,51023,51024,51025,51026,51027,51029,51030,51031,51032]}};
  var WHO = [['drawch_cloud', 1, 'Cloud', true], ['drawch_zack', 20, 'Zack', false], ['drawch_ysephiroth', 49, 'young Sephiroth', false], ['drawch_sephiroth', 60, 'Sephiroth', false], ['drawch_angeal', 56, 'Angeal', false], ['drawch_glenn', 50, 'Glenn', false], ['drawch_matt', 51, 'Matt', false]];
  function conf() {
    var j = {}; try { j = JSON.parse(File.readAllText(FF).replace(/^﻿/, '')); } catch (e) {}
    var who = WHO.filter(function (w) { return w[3] ? j[w[0]] !== false : j[w[0]] === true; }).map(function (w) { return w[1]; });
    return { mode: j.drawoutfitmix === true ? 'mix' : j.drawoutfit !== false ? 'pair' : null, who: who.length ? who : [1] };
  }
  function nameOfChar(id) { var w = WHO.filter(function (x) { return x[1] === id; })[0]; return w ? w[2] : 'ch' + id; }
  function p3(n) { return ('00' + n).slice(-3); }

  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
  var P = 'pointer', V3 = ['float', 'float', 'float'], Q4 = ['float', 'float', 'float', 'float'];
  var F = {
    toStr: il2.cls('System.Char').method('ToString', 0).fn(),
    concat: new NativeFunction(il2.cls('System.String').method('Concat', 2).addr, P, [P, P, P]),
    load: nf(0x3191f84, [P, P, 'int16'], [P, P, 'bool', 'bool', P]),     // AssetManager.LoadAssetWithHandleAsync<T> (shared)
    charPath: nf(0x6fb01c, P, ['int64', 'int64', P]), weapPath: nf(0x6fbde0, P, ['int64', 'int64', P]),
    inst3: nf(0x7066f10, P, [P, P, 'bool', P]),                          // Object.Instantiate(Object, Transform, bool)
    alive: nf(0x70664ec, 'bool', [P, P]), getName: nf(0x70666b4, P, [P, P]), go: nf(0x7060b10, P, [P, P]), tr: nf(0x7060ad0, P, [P, P]),
    goTr: nf(0x70626d4, P, [P, P]), active: nf(0x7062834, 'void', [P, 'bool', P]), goComp: nf(0x7062008, P, [P, P, P]),
    child: nf(0x7072008, P, [P, 'int', P]), nChild: nf(0x7071900, 'int', [P, P]), parent: nf(0x706f3fc, P, [P, P]),
    getLP: nf(0x706e364, V3, [P, P]), setLP: nf(0x706e460, 'void', [P, V3, P]),
    getLR: nf(0x706fc14, Q4, [P, P]), setLR: nf(0x706fcac, 'void', [P, Q4, P]),
    getLS: nf(0x7070244, V3, [P, P]), setLS: nf(0x70702f4, 'void', [P, V3, P]),
    culling: nf(0x7004024, 'void', [P, 'int', P]), offscreen: nf(0x703ba10, 'void', [P, 'bool', P]),
    gcAlloc: nf(0x744ff90, P, [P, P]), gcFree: nf(0x745005c, 'void', [P, P])
  };
  function ok(p) { return !!p && !p.isNull(); }
  function alive(o) { return ok(o) && !!F.alive(o, NULL); }
  function sstr(j) { var o = null; for (var i = 0; i < j.length; i++) { var c = Memory.alloc(2); c.writeU16(j.charCodeAt(i)); var one = F.toStr(c, NULL); o = o ? F.concat(o, one, NULL) : one; } return o; }
  function rs(p) { try { if (!ok(p)) return ''; var n = p.add(0x10).readS32(); return n > 0 && n < 600 ? p.add(0x14).readUtf16String(n) : ''; } catch (e) { return ''; } }
  function nm(t) { return rs(F.getName(t, NULL)); }
  function kids(t) { var o = [], n = F.nChild(t, NULL); for (var i = 0; i < n; i++) o.push(F.child(t, i, NULL)); return o; }
  function findDeep(t, pred) { var ks = kids(t); for (var i = 0; i < ks.length; i++) { if (pred(nm(ks[i]))) return ks[i]; var d = findDeep(ks[i], pred); if (d) return d; } return null; }
  function findAll(t, pred, out) { kids(t).forEach(function (c) { if (pred(nm(c))) out.push(c); findAll(c, pred, out); }); return out; }
  function eachNode(t, fn) { fn(t); kids(t).forEach(function (c) { eachNode(c, fn); }); }
  function kname(o) { try { return o.readPointer().add(0x10).readPointer().readUtf8String(); } catch (e) { return '?'; } }
  function comp(t, type) { var c = F.goComp(F.go(t, NULL), sstr(type), NULL); return ok(c) ? c : null; }

  // ---- the loader's MethodInfo per asset type. First from the game's metadata-usage slots for this loader (found by a
  // static scan: characters UF+0xBE10D28, weapons UF+0xBE10DD0), accepted only when the slot holds a MethodInfo whose
  // methodPointer is the shared loader; else harvested from the game's own calls (x4, keyed by the path's folder).
  var SHARED = base.add(0x3191f84), MI = { character: null, weapon: null }, SLOT = { character: 0xbe10d28, weapon: 0xbe10dd0 };
  function slotMI(kind) {
    // RANGE-GUARDED (11-15 freeze): an unresolved slot holds an encoded token, not a pointer - reading through it hung
    // the game. Only a pointer-aligned value inside a mapped readable range is followed.
    try { var mi = base.add(SLOT[kind]).readPointer(); if (!ok(mi) || !mi.and(7).isNull()) return false;
      var rg = Process.findRangeByAddress(mi); if (!rg || rg.protection.indexOf('r') < 0) return false;
      var mp = mi.readPointer(); if (!Process.findRangeByAddress(mp)) return false;
      if (mp.equals(SHARED)) { MI[kind] = mi; wlog('loader MethodInfo for ' + kind + ' assets from its slot: ' + mi); return true; } } catch (e) {}
    return false;
  }
  // MI comes ONLY from the game's own loader calls (the SHARED hook below) - no slot reads. The slots are file-backed
  // metadata; reading them is a freeze risk, and the game harvests MI as soon as it loads any character/weapon 3D
  // (party select, a fight). slotMI() is kept but unused.
  function haveMI() { return !!(MI.character && MI.weapon); }
  HOOK.attach(SHARED, { onEnter: function (a) {
    try {
      var p = rs(a[1]), k = p.indexOf('data/character/3d/') === 0 ? 'character' : p.indexOf('data/weapon/3d/') === 0 ? 'weapon' : null;
      if (!k || MI[k]) return;
      MI[k] = a[4]; wlog('loader MethodInfo for ' + k + ' assets from the game\'s own call: ' + a[4] + ' (' + p + ')');
    } catch (e) {}
  } });
  // ---- NEW (ffecR): build the loader MethodInfo for each asset type AT STARTUP, removing the party-menu
  // warm-up. Previously MI came ONLY from the game's own 3D loads (the SHARED hook above) — so a draw before
  // any character/weapon had loaded failed. ffecR.generic inflates LoadAssetWithHandleAsync<T> on demand; we
  // accept the result only when its code pointer IS the shared loader (0x3191f84), so a wrong name/overload
  // can't poison MI. On ANY failure MI stays null and the game-harvest hook above still fills it => original
  // behaviour. Runs on the pump thread (managed calls); retried a few frames in case types resolve late.
  var miBuilt = false, miTries = 0;
  function buildMI() {
    if (miBuilt) return;
    var R = globalThis.ffecR; if (!R) return;
    // LoadAssetWithHandleAsync is STATIC (confirmed: called with self=NULL; StatAll resolves it, InstAll doesn't).
    // Type arg comes from the Il2CppClass* we already have by typeDefIndex (klassOf) -> ffecR.typeFromClass, so no
    // assembly-qualified-name guessing (CharacterAssetData isn't in Assembly-CSharp under that name).
    function one(kind) {
      if (MI[kind]) return;
      var klass = klassOf(kind); if (!klass) return;            // typeDefIndex 9959 char / 10148 weap
      try {
        var ty = R.typeFromClass(klass);
        var g = R.generic('Command.AssetManager', 'LoadAssetWithHandleAsync', [ty], R.BF.StatAll);
        if (ok(g.fp) && g.fp.equals(SHARED)) { MI[kind] = g.mi; wlog('loader MethodInfo for ' + kind + ' BUILT at startup via ffecR (no warm-up): ' + g.mi); }
        else if (ok(g.fp)) wlog('ffecR ' + kind + ' loader fp UF+0x' + g.fp.sub(base).toString(16) + ' != shared 0x3191f84 — keeping harvest');
      } catch (e) { /* leave MI null -> game-harvest fallback */ }
    }
    try { one('character'); one('weapon'); } catch (e) { wlog('! buildMI: ' + e); }
    miBuilt = haveMI();
    if (!miBuilt && miTries === 0) wlog('startup MI build incomplete (' + (MI.character ? 'char ok' : 'no char') + ', ' + (MI.weapon ? 'weap ok' : 'no weap') + ') — game-harvest fallback active');
  }
  function schedMI() {
    if (miBuilt) return;
    if (globalThis.ffecR) globalThis.ffecR.onMain(buildMI);
    if (!miBuilt && miTries++ < 8) setTimeout(schedMI, 1500);   // retry: ffecR/types may not be ready at first
  }

  var reqLogs = 0, syncLogs = 0;
  // kick off the game's own async load for a path; the result is caught at get_asset / the handle ctor (below),
  // never by scanning (scanning the async task froze the game - watchdog finding 2026-11-15). F.load returns a
  // UniTask immediately and does not block.
  // 11-18: the Android way, now that ffecR has delegates - AssetManager.LoadAssetAsync<T>(path, false) (an
  // IObservable<T>) subscribed with an Action<T> (UniRx ObservableExtensions.Subscribe<T>(source, onNext)). The game
  // calls back with the asset whether it was loaded now or was already loaded (the cached case the hooks below
  // can't see). Built once per kind; the hooks stay as the fallback.
  var SUB = { tried: false, load: {}, sub: {}, act: {} }, subLogs = 0, retryN = {};
  function subFor(kind) {
    if (SUB.load[kind]) return true;
    var R = globalThis.ffecR; if (!R || !R.delegate) return false;
    try {
      var ty = R.typeFromClass(klassOf(kind));
      var ld = R.methods('Command.AssetManager', 'LoadAssetAsync', R.BF.StatAll, 2)[0];
      var sb = R.methods('UniRx.ObservableExtensions, UniRx', 'Subscribe', R.BF.StatAll, 2)[0];
      if (!ld || !sb) { if (subLogs++ < 4) wlog('Subscribe way: ' + (ld ? '' : 'no LoadAssetAsync(path, bool) ') + (sb ? '' : 'no Subscribe(source, onNext)')); return false; }
      // both STATIC: ffecR's call(self, ...) puts "self" first, so the first parameter goes there and sig lists the rest
      SUB.load[kind] = R.inflate(ld, [ty], { ret: P, args: ['bool'] });
      SUB.sub[kind] = R.inflate(sb, [ty], { ret: P, args: [P] });
      SUB.act[kind] = R.genericType('System.Action`1, mscorlib', [ty]);
      if (subLogs++ < 4) wlog('Subscribe way built for ' + kind + ' (LoadAssetAsync UF+0x' + SUB.load[kind].rva().toString(16) + ', Subscribe UF+0x' + SUB.sub[kind].rva().toString(16) + ')');
      return true;
    } catch (e) { SUB.load[kind] = null; if (subLogs++ < 4) wlog('! Subscribe way for ' + kind + ': ' + e); return false; }
  }
  function requestSub(path, kind) {
    if (!subFor(kind)) return false;
    var R = globalThis.ffecR, my = gen, t0 = Date.now(), retries = retryN[my] || (retryN = {}, retryN[my] = {});
    var cb = R.delegate(SUB.act[kind], function (asset) {
      if (my !== gen || !ok(asset)) return;
      var pf = prefabOf(asset); if (!pf) { wlog(kind + ' delivered without a prefab'); return; }
      keep.push(F.gcAlloc(pf, NULL));
      if (kind === 'character') prefab = pf; else wprefab = pf;
      if (caughtLogs++ < 8) wlog((kind === 'character' ? 'outfit ' + outfit : 'sword ' + weapon) + ' delivered by Subscribe (' + rs(F.getName(asset, NULL)) + ') ' + (Date.now() - t0) + ' ms, alive ' + alive(pf));
      // 11-18 (tester: forced Zack 20016, every draw after the first was Cloud): asked again for the outfit the last
      // draw used, the game hands back the copy it still holds - and ~300 ms later, switching into the draw scene, it
      // clears the last draw's assets and that copy is destroyed. So it's watched (every 250 ms, on the main thread,
      // until the intro); if it goes, it's asked for again - now a fresh load (~0.5 s), in time for the intro (~2 s).
      (function watch(n) { setTimeout(function () {
        if (my !== gen || !globalThis.ffecR) return;
        globalThis.ffecR.onMain(function () {
          if (my !== gen || (kind === 'character' ? prefab : wprefab) !== pf) return;
          if (alive(pf)) { if (n < 40) watch(n + 1); return; }
          if (kind === 'character') prefab = null; else wprefab = null;
          if ((retries[kind] = (retries[kind] || 0) + 1) > 2) { wlog(kind + ' destroyed again - giving up this intro'); return; }
          wlog(kind + ' copy destroyed at ' + (Date.now() - t0) + ' ms (the last draw\'s assets cleared) - asking again');
          request(path, kind);
        });
      }, 250); })(1);
    });
    var obs = SUB.load[kind].call(sstr(path), 0);
    if (!ok(obs)) { wlog('LoadAssetAsync gave nothing for ' + path.split('/').pop()); return false; }
    var d = SUB.sub[kind].call(obs, cb);
    if (ok(d)) keep.push(F.gcAlloc(d, NULL));
    if (reqLogs++ < 8) wlog('requested ' + path.split('/').pop() + ' (Subscribe)');
    return true;
  }
  function request(path, kind) {
    try { if (requestSub(path, kind)) return; } catch (e) { wlog('! Subscribe way: ' + (e.stack || e) + ' - falling back'); }
    try {
      var r = F.load(NULL, sstr(path), 0, 1, MI[kind]);
      if (reqLogs++ < 8) wlog('requested ' + path.split('/').pop() + ' -> source ' + r[0] + ', result ' + r[1]);
      // cached asset (fallback path only; the Subscribe way above is used when ffecR is up): the load finishes inside
      // this call (r0 null, r1 = an AssetHandle<T>). An earlier swap from it white-screened the intro (11-18, Zack
      // 20006): the cached copy is destroyed ~390 ms later in the scene switch, so the swap below checks it's alive.
      // 11-18 retry (tester: forced Zack 20016 every draw; every draw after the first was Cloud): the asset is taken from
      // the handle only through consider() - the class pointer, the costume id in its name and a live prefab are all
      // checked - and the handle itself is pinned so the game can't let the asset go before the swap.
      if (r[0].isNull() && ok(r[1])) {
        var had = kind === 'character' ? prefab : wprefab, inner = null;
        // boxed AssetBundleAssetProvider.AssetHandle<T> (dump.cs): +0x10 the AssetBundleOperator, +0x18 the Asset
        try { inner = r[1].add(0x18).readPointer(); } catch (e) {}
        if (ok(inner)) { try { consider(inner); } catch (e) {} }
        var got = kind === 'character' ? prefab : wprefab;
        if (got && got !== had) {
          keep.push(F.gcAlloc(r[1], NULL));
          var info = '';
          if (syncLogs++ < 12) wlog('  cached ' + kind + ': caught through its handle' + info);
        }
        else if (syncLogs++ < 6) wlog('  cached ' + kind + ': result is a ' + kname(r[1]) + ', inner ' + (ok(inner) ? kname(inner) : 'null') + ' - not caught');
      }
    } catch (e) { wlog('! request ' + kind + ': ' + e); }
  }
  function prefabOf(asset) { var b = asset.add(0x18).readPointer(); return alive(b) ? F.go(b, NULL) : null; }   // *AssetData.prefab @+0x18

  // the loaded CharacterAssetData / WeaponAssetData, caught where the GAME delivers it (naturally sequenced on its own
  // thread): AssetBundleRequest.get_asset 0x70129fc and AssetHandle<T>..ctor 0x556711c (shared). Identified by CLASS
  // POINTER (one read of a freshly-returned managed object - no scan, no metadata deref) and the costume id in its name.
  var KL = { character: null, weapon: null };
  function klassOf(kind) {
    if (KL[kind]) return KL[kind];
    try { var k = base.add(0xc2924e8).readPointer().add((kind === 'character' ? 9959 : 10148) * 8).readPointer(); if (ok(k)) KL[kind] = k; } catch (e) {}
    return KL[kind];
  }
  function idOf(path) { var m = /(?:character_|we)(\d{5,6})/.exec(path); return m ? m[1] : null; }   // 020015 / 020034
  var caughtLogs = 0;
  function consider(asset) {
    if (!mode || (prefab && wprefab) || !ok(asset)) return;
    var kc = klassOf('character'), kw = klassOf('weapon'); if (!kc || !kw) return;
    var kp; try { kp = asset.readPointer(); } catch (e) { return; }
    var kind = kp.equals(kc) ? 'character' : kp.equals(kw) ? 'weapon' : null; if (!kind) return;
    if (kind === 'character' && prefab) return;
    if (kind === 'weapon' && wprefab) return;
    var nm2; try { nm2 = rs(F.getName(asset, NULL)); } catch (e) { return; }
    var want = kind === 'character' ? idOf(cpath) : idOf(wpath); if (!want || nm2.indexOf(want) < 0) return;
    var pf = prefabOf(asset); if (!pf) return;
    if (kind === 'character') { prefab = pf; keep.push(F.gcAlloc(pf, NULL)); if (caughtLogs++ < 8) wlog('outfit ' + outfit + ' caught (' + nm2 + ') ' + (Date.now() - reqAt) + ' ms'); }
    else { wprefab = pf; keep.push(F.gcAlloc(pf, NULL)); if (caughtLogs++ < 8) wlog('sword ' + weapon + ' caught (' + nm2 + ') ' + (Date.now() - reqAt) + ' ms'); }
  }
  HOOK.attach(base.add(0x70120f0), { onLeave: function (r) { try { consider(r); } catch (e) {} } });   // AssetBundle.LoadAsset -> the *AssetData (PROVEN delivery point)
  HOOK.attach(base.add(0x7012200), { onLeave: function (r) { try { consider(r); } catch (e) {} } });   // AssetBundle.LoadAsset_Internal (same, belt + braces)
  HOOK.attach(base.add(0x70129fc), { onLeave: function (r) { try { consider(r); } catch (e) {} } });   // AssetBundleRequest.get_asset (async path, if used)

  // ---- the plan: pick the next intro's swordsman / outfit / sword and kick off their loads. Called at a draw start
  // (OnBeginLoad) and pre-emptively after each intro (Setup.onLeave), so the next draw's models are already loading.
  // Nothing here runs per frame.
  var gen = 0, who = 1, outfit = 0, weapon = 0, mode = null, cpath = '', wpath = '', prefab = null, wprefab = null, keep = [];
  var planKey = '', reqAt = 0;
  function weaponPathFor(ch, wid) {
    var tag = 'we' + p3(ch) + p3(wid % 1000);
    var a = rs(F.weapPath(ch, wid, NULL)); if (a.indexOf(tag) >= 0) return a;
    var b = rs(F.weapPath(ch, wid % 1000, NULL)); if (b.indexOf(tag) >= 0) return b;
    wlog('no path with ' + tag + ' (got ' + a + ' / ' + b + ')'); return '';
  }
  function confKey(c) { return c.mode + '|' + c.who.join(','); }
  function plan(why) {
    var c = conf(); mode = c.mode; planKey = confKey(c); prefab = null; wprefab = null; cpath = ''; wpath = '';
    if (!mode) return;
    if (!haveMI()) { wlog('plan (' + why + '): loader not known yet (characters ' + !!MI.character + ', weapons ' + !!MI.weapon + ') - this intro left as is'); return; }
    who = c.who[Math.floor(Math.random() * c.who.length)];
    var d = DATA[who], pr = d.pairs[Math.floor(Math.random() * d.pairs.length)];
    outfit = pr[0]; weapon = mode === 'mix' ? d.swords[Math.floor(Math.random() * d.swords.length)] : pr[1];
    // test builds only: globalThis.FFEC_DRAW_FORCE = { who, outfit, weapon } pins one outfit + sword (set by a test drop)
    var fo = globalThis.FFEC_DRAW_FORCE; if (fo && DATA[fo.who]) { who = fo.who; outfit = fo.outfit; weapon = fo.weapon; }
    cpath = rs(F.charPath(who, outfit, NULL)); wpath = weaponPathFor(who, weapon);
    reqAt = Date.now();
    wlog('next intro (' + why + '): ' + nameOfChar(who) + ' outfit ' + outfit + ', sword ' + weapon);
    request(cpath, 'character'); if (wpath) request(wpath, 'weapon');
  }
  HOOK.attach(base.add(0x2d5744), { onEnter: function () {                                         // GachaSceneBehaviour.OnBeginLoad
    gen++; globalThis.__ffecDrawActive = true;
    try { freeKeep(); } catch (e) {}                                                              // release the previous draw's pins (we re-load fresh below)
    try {
      var c = conf();
      if (!c.mode) { mode = null; return; }
      plan('draw start');                                                                        // ALWAYS load a fresh prefab this draw (never reuse a freed one)
    } catch (e) { wlog('! begin: ' + (e.stack || e)); }
  } });

  // ---- the "wear the costume?" check in Setup: blr ; cmp w0,#1 ; b.ne (first one)
  var SETUP = base.add(0x265e64), chk = null;
  try {
    for (var a = SETUP, prev = null, i = 0; i < 400 && !chk; i++) {
      var ins = Instruction.parse(a);
      if (prev && prev.mnemonic === 'blr' && ins.mnemonic === 'cmp' && /^w0, #1$/.test(ins.opStr) && Instruction.parse(ins.next).mnemonic === 'b.ne') chk = a;
      if (ins.mnemonic === 'ret') break;
      prev = ins; a = ins.next;
    }
  } catch (e) { wlog('! scan: ' + e); }
  if (!chk) { wlog('NOT installed: costume check not found in Setup'); return; }
  wlog('costume check at Setup+0x' + chk.sub(SETUP).toString(16));
  var pend = null;
  HOOK.attach(chk, function () {
    var p = pend; pend = null; if (!p) return;
    var murasame = (this.context.x0.toInt32() & 0xff) === 1;
    if (murasame && who === 1) { wlog('Murasame draw - Cloud picked, left alone'); return; }
    if (murasame) wlog('Murasame draw - ' + nameOfChar(who) + ' in place of it');
    if (!alive(prefab) || !alive(wprefab)) { wlog((alive(prefab) ? 'sword' : alive(wprefab) ? 'outfit' : 'outfit and sword') + ' gone before the swap - this intro left as is'); return; }
    try { p.me.add(0x50).writePointer(prefab); this.context.x0 = ptr(1); p.go = true; } catch (e) { wlog('! swap: ' + e); }
  });

  // ---- face bones (anyone but Cloud): the intro's animation is Cloud's; each frame a bone the animation moved gets
  // (its own rest - Cloud's rest) added
  var eyes = [], eyeGen = -1, FACEFIX = true;    // re-enabled; scoped to the current draw's scene (eyeGen===gen) + per-bone alive() guard
  function setupEyes(model, origT) {
    if (!FACEFIX) return;
    eyes = []; eyeGen = gen;
    var head = findDeep(model, function (n) { return /^(c_)?head$/i.test(n) || /^head/i.test(n) || /_head$/i.test(n); });
    if (!head) { wlog('face fix: no head bone'); return; }
    // whole body, not just the face (11-18, Android-tested): Cloud's animation puts Cloud's POSITIONS on every bone it
    // drives - legs, feet, toes, spine, arms, hands - so Zack's longer bare feet were squashed ("shoes too small")
    var cmap = {}; eachNode(origT, function (t) { var n = nm(t); if (!cmap[n]) cmap[n] = t; });   // Cloud's bones by name, one pass
    findAll(model, function (n) { return !/^phy_|\(Clone\)|^pfb_/i.test(n); }, []).forEach(function (b) {
      var bn = nm(b), cb = cmap[bn]; if (!cb) return;
      var own = F.getLP(b, NULL), cl = F.getLP(cb, NULL), d = [own[0] - cl[0], own[1] - cl[1], own[2] - cl[2]];
      if (Math.abs(d[0]) + Math.abs(d[1]) + Math.abs(d[2]) < 1e-6) return;
      eyes.push({ t: b, d: d, own: own, last: null });
    });
    wlog('position fix: ' + eyes.length + ' bones differ from Cloud\'s');
  }
  // test builds only (globalThis.FFEC_DRAW_DIAG): the swapped model's leg / foot bones against Cloud's rig. The intro
  // animation is Cloud's: a bone Cloud's rig lacks is never animated; a bone with a different rest pose is posed as Cloud's.
  function boneDiag(model, origT) {
    var LEG = /foot|toe|leg|knee|ankle|heel|thigh|calf|shin|hip|pelvis/i, f3 = function (v) { return v.map(function (x) { return x.toFixed(3); }).join(','); };
    var bones = findAll(model, function (n) { return !/\(Clone\)$|^pfb_|^mesh|^mdl_/i.test(n); }, []), missing = [], legs = [];
    bones.forEach(function (b) {
      var bn = nm(b), cb = findDeep(origT, function (n) { return n === bn; });
      if (!cb) { missing.push(bn); return; }
      if (!LEG.test(bn)) return;
      var op = F.getLP(b, NULL), cp = F.getLP(cb, NULL), orr = F.getLR(b, NULL), cr = F.getLR(cb, NULL), os = F.getLS(b, NULL), cs = F.getLS(cb, NULL);
      var dp = Math.abs(op[0] - cp[0]) + Math.abs(op[1] - cp[1]) + Math.abs(op[2] - cp[2]);
      var dr = Math.abs(orr[0] - cr[0]) + Math.abs(orr[1] - cr[1]) + Math.abs(orr[2] - cr[2]) + Math.abs(orr[3] - cr[3]);
      var ds = Math.abs(os[0] - cs[0]) + Math.abs(os[1] - cs[1]) + Math.abs(os[2] - cs[2]);
      legs.push(bn + (dp + dr + ds < 1e-4 ? ' same' : ' pos ' + f3(op) + ' vs ' + f3(cp) + ' rot ' + f3(orr) + ' vs ' + f3(cr) + (ds > 1e-4 ? ' scale ' + f3(os) + ' vs ' + f3(cs) : '')));
    });
    wlog('bone check ' + nameOfChar(who) + ' ' + outfit + ': ' + bones.length + ' bones, ' + missing.length + ' not in Cloud\'s rig');
    for (var i = 0; i < missing.length; i += 12) wlog('  not in Cloud\'s rig: ' + missing.slice(i, i + 12).join(', '));
    legs.forEach(function (l) { wlog('  leg ' + l); });
  }
  // ---- leg bones (anyone but Cloud): Cloud's animation writes Cloud's absolute local rotations, which drops the other
  // rig's own rest tilt. 11-18, Zack "Tropical Beach" (bare feet): rest foot rotation ~12 deg vs Cloud's identity, toe
  // and thigh differ too -> twisted foot, curled toes. Each frame a leg bone the animation rotated gets
  // q_anim * (inverse(Cloud's rest) * own rest): at Cloud's rest pose the bone sits at its own rest pose.
  var legs = [], LEGFIX = false,   // tried 11-18, did not fix the feet (positions did, above): off
      LEGB = /^(left|right)_(upleg|leg|foot|toe)$/;
  function qmul(a, b) { return [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
                                a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]]; }
  function qinv(a) { return [-a[0], -a[1], -a[2], a[3]]; }
  function qdiff(a, b) { return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) + Math.abs(a[3] - b[3]); }
  function setupLegs(model, origT) {
    legs = []; eyeGen = gen;
    if (!LEGFIX) return;
    findAll(model, function (n) { return LEGB.test(n); }, []).forEach(function (b) {
      var bn = nm(b), cb = findDeep(origT, function (n) { return n === bn; }); if (!cb) return;
      var own = F.getLR(b, NULL), cl = F.getLR(cb, NULL), fix = qmul(qinv(cl), own);
      if (qdiff(fix, [0, 0, 0, 1]) < 1e-4) return;
      legs.push({ t: b, fix: fix, last: null });
    });
    wlog('leg fix: ' + legs.length + ' leg bones rest differently from Cloud\'s');
  }
  HOOK.attach(base.add(0x7149f60), { onEnter: function () {                                         // leg-rotation fix (our own tracked bones)
    if (!legs.length) return;
    if (eyeGen !== gen) { legs = []; return; }
    try {
      for (var i = 0; i < legs.length; i++) {
        var L = legs[i]; if (!alive(L.t)) { legs = []; return; }
        var c = F.getLR(L.t, NULL);
        if (L.last && qdiff(c, L.last) < 1e-7) continue;          // not animated since our last write
        var n = qmul(c, L.fix); F.setLR(L.t, n, NULL); L.last = n;
      }
    } catch (err) { legs = []; wlog('! leg fix: ' + err); }
  } });
  HOOK.attach(base.add(0x7149f60), { onEnter: function () {                                         // face-bone fix only (reads/writes our own tracked bones)
    if (!eyes.length) return;
    if (eyeGen !== gen) { eyes = []; return; }
    try {
      for (var i = 0; i < eyes.length; i++) {
        var e = eyes[i]; if (!alive(e.t)) { eyes = []; return; }
        var c = F.getLP(e.t, NULL), ref = e.last || e.own;
        if (Math.abs(c[0] - ref[0]) + Math.abs(c[1] - ref[1]) + Math.abs(c[2] - ref[2]) < 1e-7) continue;
        var n = [c[0] + e.d[0], c[1] + e.d[1], c[2] + e.d[2]]; F.setLP(e.t, n, NULL); e.last = n;
      }
    } catch (err) { eyes = []; wlog('! face fix: ' + err); }
  } });

  // ---- hair springs (anyone but Cloud), 11-18 (tester: Zack 20016 "Festive Jacket", bangs swept to the side; PC log:
  // bangs 140 deg off their rest, the same every frame): each SpringBone.Spring keeps the rotation its bone had when it
  // started (_defaultLocalRotation @0x68, dump.cs) as the rest it springs back to; in the intro it can start after
  // Cloud's animation has put Cloud's angles on the bones of his names. The outfit's own hair rotations are read at
  // setup and put back as the springs' rest each frame they differ. Same as PC 2.2 / Android.
  var hairR = [], hairRFrames = 0, hairRFixed = [], hairRLogs = 0;
  function qAngH(x, y) { var d = x[0] * y[0] + x[1] * y[1] + x[2] * y[2] + x[3] * y[3]; return 2 * Math.acos(Math.min(1, Math.abs(d))); }
  // 11-19 (tester log, PC 2.2, Zack 20016: "phy_hair01_01 142 deg (no Spring), phy_hair01_02 127 deg (no Spring)"): the
  // bang roots are plain bones - Cloud's animation sets them to Cloud's bang angle every frame. Hair bones without a
  // Spring that share a name with Cloud's are held at the outfit's own rest: right before the springs run
  // (SpringManager.ManualUpdate 0x1e03d4, dump.cs; LateUpdate 0x1e069c is an 8-byte stub - mov w1,#1 ; b ManualUpdate -
  // too short to hook) and again before drawing. Same as PC 2.3 / Android.
  var hairH = [], hairHMax = 0, holdHooked = false;
  function holdH() {
    for (var i = 0; i < hairH.length; i++) {
      var h = hairH[i]; if (!alive(h.t)) { hairH = []; return; }
      var ang = qAngH(F.getLR(h.t, NULL), h.rest);
      if (ang < 0.5 * Math.PI / 180) continue;
      if (ang > hairHMax) hairHMax = ang;
      F.setLR(h.t, h.rest, NULL);
    }
  }
  function setupHairRest(model, origT) {
    hairR = []; hairRFrames = 0; hairRFixed = []; hairH = []; hairHMax = 0; eyeGen = gen;
    var cn = {}; eachNode(origT, function (t) { cn[nm(t)] = 1; });
    findAll(model, function (n) { return /^phy_hair/i.test(n); }, []).forEach(function (t) {
      var c = comp(t, 'Spring'), bn = nm(t);
      if (c && kname(c) === 'Spring') hairR.push({ c: c, p: c.add(0x68), rest: F.getLR(t, NULL), nm: bn });
      else if (cn[bn]) hairH.push({ t: t, rest: F.getLR(t, NULL), nm: bn });
    });
    if (hairH.length && !holdHooked) {
      holdHooked = true;
      HOOK.attach(base.add(0x1e03d4), { onEnter: function () { if (hairH.length && eyeGen === gen) try { holdH(); } catch (e) { hairH = []; } } });   // SpringManager.ManualUpdate
    }
    if (hairRLogs++ < 8) wlog('hair rest fix: ' + hairR.length + ' hair springs; ' + hairH.length + ' hair bone(s) without a Spring held at the outfit\'s own rest' + (hairH.length ? ' (' + hairH.map(function (h) { return h.nm; }).slice(0, 10).join(', ') + ')' : ''));
  }
  HOOK.attach(base.add(0x7149f60), { onEnter: function () {                                         // hair-spring rest fix (our own tracked springs)
    if (!hairR.length && !hairH.length) return;
    if (eyeGen !== gen) { hairR = []; hairH = []; return; }
    try {
      hairRFrames++;
      if (hairH.length) { holdH(); if (hairRFrames === 90 && hairRLogs++ < 8) wlog('hair hold: 1.5 s in, the held bone(s) had been turned up to ' + (hairHMax * 180 / Math.PI).toFixed(0) + ' deg off their own rest (0 = the animation left them alone)'); }
      for (var i = 0; i < hairR.length; i++) {
        var h = hairR[i]; if (!alive(h.c)) { hairR = []; return; }
        var p = h.p, d = [p.readFloat(), p.add(4).readFloat(), p.add(8).readFloat(), p.add(12).readFloat()];
        if (qAngH(d, h.rest) < 0.5 * Math.PI / 180) continue;
        if (!h.fixed) h.fixed = hairRFixed.push(h.nm + ' ' + (qAngH(d, h.rest) * 180 / Math.PI).toFixed(0));
        p.writeFloat(h.rest[0]); p.add(4).writeFloat(h.rest[1]); p.add(8).writeFloat(h.rest[2]); p.add(12).writeFloat(h.rest[3]);
      }
      if ((hairRFrames === 30 || hairRFrames === 300) && hairRLogs++ < 8) wlog('hair rest fix: ' + hairRFrames + ' frames in, rest put back on ' + hairRFixed.length + (hairRFixed.length ? ' (' + hairRFixed.slice(0, 12).join(' deg, ') + ' deg)' : ''));
    } catch (err) { hairR = []; wlog('! hair rest fix: ' + err); }
  } });

  HOOK.attach(SETUP, {
    onEnter: function (a) {
      globalThis.__ffecDrawActive = false;
      this.go = false; pend = null;
      if (!mode) return;
      if (!prefab || !wprefab) { wlog('outfit/sword not loaded in time (' + (prefab ? 'outfit ok' : 'no outfit') + ', ' + (wprefab ? 'sword ok' : 'no sword') + ', ' + (reqAt ? Date.now() - reqAt : '-') + ' ms after asking) - this intro left as is'); return; }
      this.me = a[0]; this.orig = a[0].add(0x48).readPointer(); pend = this;
    },
    onLeave: function () {
      var didIntro = !!(this.me || this.go), me = this.me, orig = this.orig, go = this.go;
      pend = null;
      function doSwap() {
        if (!go) return;
        try {
          var origT = F.goTr(orig, NULL);
          var sword = findDeep(origT, function (n) { return n.indexOf('pfb_we') === 0; });
          var tag = 'pfb_ch' + p3(who), off = me.add(0x58).readPointer();
          var model = findDeep(off, function (n) { return /\(Clone\)$/.test(n) && n.indexOf(tag) === 0; });
          if (!model) { wlog(nameOfChar(who) + ' outfit ' + outfit + ' on, model not found'); return; }
          eachNode(model, function (t) {                                      // keep animating / drawing when off screen
            var an = comp(t, 'Animator'); if (an) try { F.culling(an, 0, NULL); } catch (e) {}
            var sm = comp(t, 'SkinnedMeshRenderer'); if (sm) try { F.offscreen(sm, 1, NULL); } catch (e) {}
          });
          if (who !== 1) try { setupEyes(model, origT); } catch (e) { wlog('! face fix setup: ' + e); }
          if (who !== 1) try { setupLegs(model, origT); } catch (e) { wlog('! leg fix setup: ' + e); }
          if (who !== 1) try { setupHairRest(model, origT); } catch (e) { wlog('! hair rest fix setup: ' + e); }
          if (globalThis.FFEC_DRAW_DIAG) try { boneDiag(model, origT); } catch (e) { wlog('! bone check: ' + e); }
          if (!sword) { wlog(nameOfChar(who) + ' outfit ' + outfit + ' on, no sword on the scene\'s Cloud'); return; }
          var parentName = nm(F.parent(sword, NULL)), bone = findDeep(model, function (n) { return n === parentName; });
          if (!bone) { wlog(nameOfChar(who) + ' outfit ' + outfit + ' on, no ' + parentName + ' bone for the sword'); return; }
          var nt = F.goTr(F.inst3(wprefab, bone, 0, NULL), NULL);
          F.setLP(nt, F.getLP(sword, NULL), NULL); F.setLR(nt, F.getLR(sword, NULL), NULL); F.setLS(nt, F.getLS(sword, NULL), NULL);
          F.active(F.go(sword, NULL), 0, NULL);
          wlog(nameOfChar(who) + ' in outfit ' + outfit + ' with sword ' + weapon + (mode === 'mix' ? ' (mixed)' : ' (its own)'));
        } catch (e) { wlog('! ' + (e.stack || e)); }
      }
      doSwap();   // (no pre-load here: loader calls during scene teardown interfered with the next scene; load at draw start instead)
    }
  });
  schedMI();   // build loader MethodInfos at startup via ffecR (no party warm-up); harmless no-op if ffecR absent
  wlog('ready (' + WHO.map(function (w) { return w[2] + ' ' + DATA[w[1]].pairs.length; }).join(', ') + ' outfits)' + (globalThis.ffecR ? ' [ffecR MI-build armed]' : ' [no ffecR — game-harvest only]'));
})();

/* ffec-coop (iOS port of the Android co-op support, Android handoff section 6; ffec-mods.js max_damage.js parts 6/9/10).
 * Part 1 - battle-server certificates: the game's battle-server connections go through YetAnotherHttpHandler's Rust TLS
 * library (statically linked into UnityFramework on iOS) and trust only the game's own built-in root. Reunion's battle
 * servers (*.example.invalid) use a private "FF7EC Reunion Coop CA" the client doesn't have, so - as Reunion's PC co-op
 * mod and the Android build do - the certificate check is switched off for those hosts only:
 *   - the host is noted at BattleServerProxy.JoinRoomAsync(ct, host, port, ...)
 *   - native yaha_client_config_skip_certificate_verification(ctx, val) (UF+0x86daedc): val forced to true
 *   - native yaha_build_client(ctx) (UF+0x86db310): skip(ctx, true) made first if the game never asked
 * Always on for *.example.invalid (no switch), as on Android. */
(function coop() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(coop, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, A = globalThis.HOOK || Interceptor;
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', LG = GD + '/ffec-coop.log';
  var nlog = 0;
  function clog(s) { if (nlog++ > 300) return; try { send('[co-op] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' ' + s + '\n'); f.close(); } catch (e) {} }
  function rs(p) { try { if (p.isNull()) return ''; var n = p.add(0x10).readS32(); return n > 0 && n < 600 ? p.add(0x14).readUtf16String(n) : ''; } catch (e) { return ''; } }
  function reunionHost() { return /(^|[.])example[.]com$/i.test(globalThis.__ffecBattleHost || ''); }

  A.attach(base.add(0xe7871c), { onEnter: function (a) {                                                   // BattleServerProxy.JoinRoomAsync
    globalThis.__ffecBattleHost = rs(a[2]);
    clog('battle server: joining ' + globalThis.__ffecBattleHost + ':' + a[3].toInt32() + (reunionHost() ? ' (Reunion: certificate check off)' : ''));
  } });
  var skipF = new NativeFunction(base.add(0x86daedc), 'void', ['pointer', 'bool']), skipped = {}, said = 0;
  A.attach(base.add(0x86daedc), { onEnter: function (a) {                                                  // yaha_client_config_skip_certificate_verification
    if (!reunionHost()) return;
    a[1] = ptr(1); skipped[a[0].toString()] = true;
    if (said++ < 4) clog('certificate check off (game call) for ' + globalThis.__ffecBattleHost);
  } });
  A.attach(base.add(0x86db310), { onEnter: function (a) {                                                  // yaha_build_client
    if (!reunionHost()) return;
    var k = a[0].toString(); if (skipped[k]) return;
    try { skipF(a[0], 1); skipped[k] = true; if (said++ < 4) clog('certificate check off (at client build) for ' + globalThis.__ffecBattleHost); } catch (e) { clog('! skip at build: ' + e); }
  } });
  clog('ready (battle-server certificate rule for *.example.invalid)');
})();

/* ffec-coophost (iOS port of Android handoff section 6.3 / max_damage.js parts 8 + 10, and Reunion's PC ffec-co-op.js).
 * STEP 1 - room card + fighter. Right after the game tells the hub its party (BattleHubClient.UpdateParty), send:
 *   - the room card: the party's first PartyCharacterInfo as OverwriteRoomCharacter (method id 230109460)
 *   - the fighter: a PartyEquipSettingInfo {battleUserId, BattleCharacterInfo[] from BattleWork.CreateBattleCharacterInfo}
 *     as UpdateDebugInfo (method id -1267541849)
 * Reunion's hub needs both: without the host's card a guest's ConnectSession fails with an Internal error.
 * The iOS hub client has neither method, so both go through MagicOnion's generic
 * StreamingHubClientBase.WriteMessageWithResponseAsync<TRequest, Nil>, made at runtime with .NET reflection
 * (Type.GetMethod + RuntimeMethodInfo.MakeGenericMethod; RuntimeMethodInfo.mhandle @0x10 = the Il2CppMethodInfo*).
 * Shared AOT code <object,object,object,Nil> exists for it. Work runs on the main thread (PerformUpdate pump). */
(function coophost() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(coophost, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, A = globalThis.HOOK || Interceptor, P = 'pointer';
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), P, [P]); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var LG = getenv('HOME') + '/Documents/ffec/ffec-coop.log', nlog = 0;
  function clog(s) { if (nlog++ > 400) return; try { send('[co-op host] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' [host] ' + s + '\n'); f.close(); } catch (e) {} }
  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
  var TABLE = base.add(0xc2924e8).readPointer();
  function klassOf(idx) { return TABLE.add(idx * 8).readPointer(); }

  // --- game + runtime calls (RVAs from il2cppdumper dump.cs) ---
  var F = {
    charToStr: nf(0x74B9BA0, P, [P, P]),                 // System.Char.ToString (this = char*)
    concat: nf(0x73BF718, P, [P, P, P]),                 // String.Concat(string, string)
    typeGetType: nf(0x755BBBC, P, [P, P]),               // static Type.GetType(string)
    getType: nf(0x75851BC, P, [P, P]),                   // Object.GetType()
    getMethod: nf(0x755AB34, P, [P, P, 'int', P]),       // Type.GetMethod(string, BindingFlags)
    makeGeneric: nf(0x74767B8, P, [P, P, P]),            // RuntimeMethodInfo.MakeGenericMethod(Type[])
    arrNew: nf(0x756750C, P, [P, 'int', P]),             // static Array.CreateInstance(Type, int)
    newObj: nf(0x756B1A8, P, [P, P]),                    // static Activator.CreateInstance(Type)
    wmParty: nf(0x88C59C, P, [P]),                       // static WorkManager.get_Party
    wmBattle: nf(0x88CA5C, P, [P]),                      // static WorkManager.get_Battle
    getPartyInfo: nf(0x2172568, P, [P, 'int64', P]),     // PartyWork.GetPartyInfo(long)
    storeToInfo: nf(0x217F660, P, [P, P]),               // PartyWork.PartyStore.IPartyInfo.ToInfo()
    infoToInfo: nf(0x21814C0, P, [P, P]),                // PartyInfo.ToInfo()
    createBci: nf(0x237DFCC, P, [P, P, P]),              // BattleWork.CreateBattleCharacterInfo(IPartyCharacterInfo)
    proxyInst: nf(0xE77030, P, [P]),                     // static BattleServerProxy.get_Instance
    proxyUid: nf(0xE78044, 'int64', [P, P])              // BattleServerProxy.get_BattleUserId
  };
  var K_PARTYSTORE = 18209, K_PARTYINFO = 18219;
  var ID_UPDATE_DEBUG_INFO = -1267541849, ID_OVERWRITE_ROOM_CHARACTER = 230109460;

  function sstr(j) { var o = null; for (var i = 0; i < j.length; i++) { var c = Memory.alloc(2); c.writeU16(j.charCodeAt(i)); var one = F.charToStr(c, NULL); o = o ? F.concat(o, one, NULL) : one; } return o; }
  function arrLen(a) { return a.add(0x18).readU32(); }
  function arrAt(a, i) { return a.add(0x20 + i * 8).readPointer(); }
  function typeByName(n) { var t = F.typeGetType(sstr(n), NULL); if (t.isNull()) throw new Error('Type.GetType("' + n + '") = null'); return t; }

  // --- types (resolved once; System.Type objects live forever in the runtime's type cache) ---
  var T = null;
  function types() {
    if (T) return T;
    T = { type: typeByName('System.Type'), nil: typeByName('MessagePack.Nil, MessagePack'), pesi: typeByName('Command.Battle.PartyEquipSettingInfo, Assembly-CSharp') };
    clog('types ok: System.Type, MessagePack.Nil, PartyEquipSettingInfo');
    return T;
  }

  // --- the hub's generic writer, made for a request type (cached by the request Type pointer) ---
  var writers = {}, genDef = null;
  function writer(hub, reqType) {
    var key = reqType.toString(); if (writers[key]) return writers[key];
    var t = types();
    if (!genDef) {
      genDef = F.getMethod(F.getType(hub, NULL), sstr('WriteMessageWithResponseAsync'), 4 | 32, NULL);   // Instance | NonPublic
      if (genDef.isNull()) throw new Error('GetMethod(WriteMessageWithResponseAsync) = null');
    }
    var targs = F.arrNew(t.type, 2, NULL);
    targs.add(0x20).writePointer(reqType); targs.add(0x28).writePointer(t.nil);
    var rmi = F.makeGeneric(genDef, targs, NULL);
    if (rmi.isNull()) throw new Error('MakeGenericMethod = null');
    var mi = rmi.add(0x10).readPointer(), fp = mi.isNull() ? NULL : mi.readPointer();
    if (mi.isNull() || fp.isNull()) throw new Error('inflated writer has no code (mi ' + mi + ', fp ' + fp + ')');
    clog('writer made for request type ' + reqType + ': MethodInfo ' + mi + ', code UF+0x' + fp.sub(base).toString(16));
    return (writers[key] = { mi: mi, fn: new NativeFunction(fp, P, [P, 'int', P, P]) });
  }
  function hubSend(hub, id, reqType, value, label) {
    var w = writer(hub, reqType);
    var task = w.fn(hub, id, value, w.mi);
    clog(label + ' sent (method id ' + id + ', task ' + task + ')');
    if (globalThis.__ffecTaskWatch && !task.isNull()) globalThis.__ffecTaskWatch(task, label);
  }
  globalThis.__ffecHubSend = hubSend;

  // --- this player's party ---
  function partyCards(pid) {
    var store = F.getPartyInfo(F.wmParty(NULL), int64(pid), NULL);
    if (store.isNull()) throw new Error('party ' + pid + ' not found');
    var k = store.readPointer(), info;
    if (k.equals(klassOf(K_PARTYSTORE))) info = F.storeToInfo(store, NULL);
    else if (k.equals(klassOf(K_PARTYINFO))) info = F.infoToInfo(store, NULL);
    else throw new Error('party ' + pid + ': unexpected IPartyInfo class ' + k);
    var arr = info.add(0x48).readPointer(), out = [];                       // PartyInfo.partyCharacterInfos
    if (arr.isNull()) return out;
    for (var i = 0, n = arrLen(arr); i < n; i++) { var c = arrAt(arr, i); if (!c.isNull()) out.push(c); }
    return out;
  }
  function myUid() { var px = F.proxyInst(NULL); if (px.isNull()) throw new Error('no BattleServerProxy'); return F.proxyUid(px, NULL); }
  function fighter(uid, cards) {
    var bw = F.wmBattle(NULL), bcis = cards.map(function (c) { var b = F.createBci(bw, c, NULL); if (b.isNull()) throw new Error('CreateBattleCharacterInfo = null'); return b; });
    var arr = F.arrNew(F.getType(bcis[0], NULL), bcis.length, NULL);
    bcis.forEach(function (b, i) { arr.add(0x20 + i * 8).writePointer(b); });
    var info = F.newObj(types().pesi, NULL);
    info.add(0x10).writeS64(uid); info.add(0x18).writePointer(arr);           // battleUserId, battleCharacterInfoList
    return info;
  }

  // --- main-thread queue ---
  var Q = [];
  A.attach(base.add(0x7149f60), { onEnter: function () {                    // CanvasUpdateRegistry.PerformUpdate
    while (Q.length) { var job = Q.shift(); try { job(); } catch (e) { clog('! job: ' + e); } }
  } });

  A.attach(base.add(0xE9929C), {                                            // BattleHubClient.UpdateParty(long partyId)
    onEnter: function (a) { this.hub = a[0]; this.pid = a[1].toString(); },
    onLeave: function () {
      var hub = this.hub, pid = this.pid;
      Q.push(function () {
        var step = 'party';
        try {
          var cs = partyCards(pid);
          if (!cs.length) { clog('! party ' + pid + ' has no characters'); return; }
          step = 'room card'; hubSend(hub, ID_OVERWRITE_ROOM_CHARACTER, F.getType(cs[0], NULL), cs[0], 'room card (party ' + pid + ')');
          step = 'battle user id'; var uid = myUid();
          step = 'fighter'; var info = fighter(uid, cs);
          step = 'fighter send'; hubSend(hub, ID_UPDATE_DEBUG_INFO, types().pesi, info, 'fighter (battle user ' + uid.toString() + ', ' + cs.length + ' character(s))');
        } catch (e) { clog('! UpdateParty follow-up failed at [' + step + ']: ' + e); }
      });
    }
  });
  clog('ready (step 1: room card + fighter after UpdateParty)');
})();

/* ffec-coopfight (iOS port of Android max_damage.js section 10 "co-op host", MILESTONE A — get past "Connecting").
 * The lobby works (ffec-coophost sends room card + fighter). But the FIGHT never starts: both devices sit at
 * "connecting to the fight" because the HOST never takes over running the fight — the scene keeps waiting for a
 * battle server that, in phone-hosted co-op, doesn't exist. The host (room opener) must run the fight on its own
 * engine. Three flips, exactly as Android does them:
 *   1. scene: BattleSceneBehaviour.OnBeginExecute reads the static NextSetupParameter; if we're host and
 *      usesBattleServer=1, set it 0  <-- THIS is the flag that, left on, hangs the scene at "Connecting".
 *   2. BattleSystem.Setup(withLogic[a1], isMulti[a2], usesBattleServer[a3], ...): host -> withLogic=1, usesBattleServer=0
 *   3. BattleSystem.SetupLogic(isMulti[a1], usesBattleServer[a2], ...): host -> usesBattleServer=0
 * Role: host = first entry in BattleServerProxy room members matched to my battleUserId (guest must NOT flip, or it
 * would run its own fight and desync). Command relay (guests seeing the host's fight) is Milestone B, separate.
 * Switch "coophost" in ffec-features.json (default on); "coophostsolo":true forces isMulti=0 (Reunion's original way).
 * Verified offsets (Unity 2021.3.58f1 dump): Setup 0xf0a58c, SetupLogic 0xf0ad74, OnBeginExecute 0x10d9410,
 * BattleSceneBehaviour typeDefIndex 16105, Il2CppClass.static_fields @0xb8, NextSetupParameter static @0x0,
 * SetupParameter.isMulti @0x40 / usesBattleServer @0x42 / damageChallengeBattleId @0x110, proxy get_Instance 0xE77030,
 * get_BattleUserId 0xE78044, get_RoomMembers 0xe78074, RoomMember.battleUserId @0x10. */
(function coopfight() {
  if (!Process.findModuleByName('UnityFramework')) { setTimeout(coopfight, 2000); return; }
  var base = Process.getModuleByName('UnityFramework').base, A = globalThis.HOOK || Interceptor, P = 'pointer';
  function nf(rva, ret, args) { return new NativeFunction(base.add(rva), ret, args); }
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), P, [P]); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var HOME = getenv('HOME'), GD = HOME + '/Documents/ffec', FF = GD + '/ffec-features.json', LG = GD + '/ffec-coop.log', nlog = 0;
  function clog(s) { if (nlog++ > 400) return; try { send('[coop-fight] ' + s); } catch (e) {} try { var f = new File(LG, 'a'); f.write(new Date().toISOString().substr(11, 12) + ' [fight] ' + s + '\n'); f.close(); } catch (e) {} }
  function feat(k, defOn) { try { var v = JSON.parse(File.readAllText(FF).replace(/^﻿/, ''))[k]; return defOn ? v !== false : v === true; } catch (e) { return defOn; } }

  var TABLE = base.add(0xc2924e8).readPointer();
  function klassOf(idx) { return TABLE.add(idx * 8).readPointer(); }
  var BSB_IDX = 16105, STATIC_FIELDS = 0xb8, NSP_FIELD = 0x0;   // BattleSceneBehaviour static NextSetupParameter
  var O_MULTI = 0x40, O_UBS = 0x42, O_DCID = 0x110;             // SetupParameter object field offsets
  var proxyInst = nf(0xE77030, P, [P]);                         // static BattleServerProxy.get_Instance
  var proxyUid = nf(0xE78044, 'int64', [P, P]);                 // BattleServerProxy.get_BattleUserId
  var getRoomMembers = nf(0xe78074, P, [P, P]);                 // BattleServerProxy.get_RoomMembers -> RoomMember[]

  function proxyNow() { try { var p = proxyInst(NULL); return (p && !p.isNull()) ? p : null; } catch (e) { return null; } }
  function nspObj() {                                           // the live NextSetupParameter object (static)
    try { var sf = klassOf(BSB_IDX).add(STATIC_FIELDS).readPointer(); if (!sf || sf.isNull()) return null; var o = sf.add(NSP_FIELD).readPointer(); return (o && !o.isNull()) ? o : null; } catch (e) { return null; }
  }
  function myUid() { var p = proxyNow(); if (!p) return null; try { return proxyUid(p, NULL); } catch (e) { return null; } }
  // get_RoomMembers() returns IReadOnlyReactiveProperty<RoomMember[]> (a WRAPPER), not the array — unwrap with
  // get_Value via ffecR (runs on the main thread inside OnBeginExecute, so no onMain needed). RoomMember.battleUserId @0x10.
  var _gvCache = {};                                            // cache get_Value per reactive-property class (RoomMembers vs PartySettingInfo differ)
  function rpValue(rp) {
    var R = globalThis.ffecR; if (!R || !rp || rp.isNull()) return null;
    try { var k = rp.readPointer().toString(); var gv = _gvCache[k]; if (!gv) { gv = R.method(R.typeOf(rp), 'get_Value', R.BF.InstAll); _gvCache[k] = gv; } var v = gv.call(rp); return (v && !v.isNull()) ? v : null; }
    catch (e) { clog('! rpValue: ' + e); return null; }
  }
  function roomUids() {                                         // battleUserId of each room member, in order
    var p = proxyNow(); if (!p) return null;
    try {
      var rp = getRoomMembers(p, NULL);                         // the reactive property
      var arr = rpValue(rp);                                    // RoomMember[]
      if (!arr || arr.isNull()) return null;
      var n = arr.add(0x18).readU32(), out = [];
      if (n > 64) { clog('roomUids: implausible count ' + n + ' (arr ' + arr + ') — ignoring'); return null; }
      for (var i = 0; i < n; i++) { var m = arr.add(0x20 + i * 8).readPointer(); out.push(m.isNull() ? null : m.add(0x10).readS64()); }
      return out;
    } catch (e) { clog('! roomUids: ' + e); return null; }
  }
  var roleLogged = 0;
  function role() {                                             // 'host' | 'guest' | 'unknown'
    var mine = myUid(); if (mine === null) { if (roleLogged++ < 4) clog('role UNKNOWN: no proxy/uid yet — NOT hosting (safe)'); return 'unknown'; }
    var ids = roomUids();
    if (!ids || !ids.length) { if (roleLogged++ < 4) clog('role UNKNOWN: room members unreadable (me ' + mine + ') — NOT hosting (safe; check rpValue)'); return 'unknown'; }
    var host = ids[0] !== null && ids[0].equals(mine);
    if (roleLogged++ < 8) clog('room members [' + ids.join(', ') + '], me ' + mine + ' -> ' + (host ? 'HOST' : 'GUEST'));
    return host ? 'host' : 'guest';
  }

  var hostFight = false, bsObj = null, aloneFight = false;      // bsObj = the BattleSystem instance (for B5 results); aloneFight = host is the only room member
  // 1. the scene — flip usesBattleServer off for the host so it stops waiting for a battle server ("Connecting")
  A.attach(base.add(0x10d9410), { onEnter: function () {                         // BattleSceneBehaviour.OnBeginExecute
    try {
      if (!feat('coophost', true)) { hostFight = false; return; }
      var o = nspObj(); if (!o) { clog('scene: no NextSetupParameter object (static_fields@0x' + STATIC_FIELDS.toString(16) + ' read failed?)'); return; }
      var multi = o.add(O_MULTI).readU8(), ubs = o.add(O_UBS).readU8(), dc = o.add(O_DCID).readS64();
      clog('scene start: isMulti=' + multi + ' usesBattleServer=' + ubs + ' dcId=' + dc + ' nsp=' + o);
      if (multi !== 1) { hostFight = false; return; }                            // only co-op (multi) fights
      var r = role();
      if (r === 'host' && ubs === 1) {
        o.add(O_UBS).writeU8(0);
        hostFight = true;
        if (globalThis.__ffecBuildOwners) globalThis.__ffecBuildOwners();        // build character-owner map for B4 before CreatePlayer runs
        if (globalThis.__ffecResetResults) globalThis.__ffecResetResults();      // allow B5 results to send once this fight
        if (globalThis.__ffecResetRetry) globalThis.__ffecResetRetry();          // re-arm B6 retry fix for this fight
        if (globalThis.__ffecResetReady) globalThis.__ffecResetReady();          // re-arm B8 intro-sync for this fight
        var _ids0 = roomUids(); aloneFight = !!(_ids0 && _ids0.length <= 1);      // solo lobby (timed-out matchmaking): no guests to relay to
        clog('HOST: scene usesBattleServer 1 -> 0 (fight will run on this device; no more "Connecting")' + (aloneFight ? ' [solo lobby: command relay suppressed]' : ''));
      } else {
        hostFight = false; aloneFight = false;                                    // guest OR unknown -> never flip (avoid desync)
        clog(r === 'host' ? 'HOST: scene usesBattleServer already ' + ubs + ' (no change)'
          : r === 'guest' ? 'GUEST: leaving scene flags alone (host runs the fight)'
          : 'role UNKNOWN: leaving scene flags alone (safe default)');
      }
    } catch (e) { clog('! scene: ' + (e.stack || e)); }
  } });

  // 2. BattleSystem.Setup(withLogic, isMulti, usesBattleServer, ...): host runs the logic locally
  A.attach(base.add(0xf0a58c), { onEnter: function (a) {
    bsObj = a[0];                                               // capture the BattleSystem instance for B5 results
    if (!hostFight) return;
    var solo = feat('coophostsolo', false);
    var was = 'withLogic=' + (a[1].toInt32() & 1) + ' isMulti=' + (a[2].toInt32() & 1) + ' usesBattleServer=' + (a[3].toInt32() & 1);
    a[1] = ptr(1); a[3] = ptr(0); if (solo) a[2] = ptr(0);
    clog('HOST: BattleSystem.Setup ' + was + ' -> withLogic=1 isMulti=' + (solo ? 0 : (a[2].toInt32() & 1)) + ' usesBattleServer=0 (fight runs here)');
  } });
  // 3. BattleSystem.SetupLogic(isMulti, usesBattleServer, ...)
  A.attach(base.add(0xf0ad74), { onEnter: function (a) {
    if (!hostFight) return;
    a[2] = ptr(0); if (feat('coophostsolo', false)) a[1] = ptr(0);
    clog('HOST: SetupLogic -> isMulti=' + (a[1].toInt32() & 1) + ' usesBattleServer=0');
  } });

  // ================= MILESTONE B1 — command relay (host -> guests) =================
  // When we host, every command our engine runs must go to the hub so the guest's game plays the same fight.
  // CommandEntity.Invoke (0xd3f1c0, single base method) fires for every command; a[0] = the entity. We build an
  // AddCommandRequest { commandEntityType, serializedParameter } and send it as AddDebugCommand (FNV id 1457042912)
  // through the generic writer coophost already proved (globalThis.__ffecHubSend). CreateSerializedParameter and
  // get_CommandEntityType are per-subclass overrides, so we resolve them on the entity's real class (walk klass.methods,
  // parent @0x58, name @0x18, methodPointer @0x0) and cache per class. Runs on the game/main thread (Invoke), so the
  // ffecR managed calls (type/create) are safe here. BattleEnd rides the same relay (it's just another command).
  var ADD_DEBUG_COMMAND_ID = 1457042912;
  var CET = { Resume:0,Disconnect:1,VoteStart:2,VoteReady:3,VoteFinish:4,BattleBegin:5,BattleEnd:6,WaveBeginVoteFinish:7,
    WaveEndVoteFinish:8,KnockoutVoteFinish:9,TimedUp:10,AttackSkill:11,NormalSkill:12,GimmickSkill:13,RestoreSkill:14,
    SpecialSkill:15,Phase:16,PhaseSync:17,FinishPhaseAction:18,LimitCombo:19,LimitComboReady:20,LimitComboStart:21,
    SlipDamage:22,Restore:23,Revive:24,ApplyActiveSkillEffect:25,ApplyEffectSkill:26,ApplyStatusCondition:27,ApplyDamage:28,
    ApplySlipDamage:29,Break:30,Tactics:31,TacticsLevel:32,SelectTarget:33,SelectTargetCommandEntity:33,BreakFinish:34,
    Pyramid:35,PyramidFinish:36,Atb:37,Pause:38,Destroy:39,ChangeBrain:40,ChangeGear:41,BossSkill:42,Reinforcement:43,
    DuringPhaseAction:44,Escape:45,AtbChange:46,ChangeControlCharacter:47,ForceGaugeStart:48,ForceGaugeAddValue:49,
    ForceGaugeFinish:50,PhaseFinish:51,RelocationReady:52,CharacterControlType:53,RequsetSuccess:54,NotesCountSyncTime:55,
    RequsetNext:56,TacticsSetWaitingTime:57,Reactive:58,SelfAttack:59,
    // COMPLETE enum (0-80) for this build (4.0.10). The table used to stop at 59, so LB/cutscene types (SpecialGaugeChange,
    // Pre/LegendarySkill, BattleTalk, …) fell to the get_CommandEntityType fallback and could be dropped on relay — that's
    // why the host's limit break never reached the guest. Hardcoding the full enum makes the relay never miss a type.
    PreNormalSkill:60,BattleTalkStart:61,BattleTalkEnd:62,SpecialGaugeChange:63,Duel:64,DuelFinish:65,FinalAttackSkill:66,
    ForceDeath:67,CountDownSyncTime:68,Bleeding:69,PreLegendarySkill:70,LegendarySkill:71,LegendarySkillSync:72,
    SelfAttackForLegendarySkill:73,PhaseTimerCancel:74,SpecialGaugeSync:75,HpGain:76,ApplyBoost:77,OverAccel:78,
    ChainGaugeChange:79,NormalSkillSync:80 };
  var hub = null;
  A.attach(base.add(0xE990FC), { onEnter: function (a) { hub = a[0]; } });   // BattleHubClient.ConnectSession -> hub instance

  function findMethod(klass, name) {                                          // resolve an override on the entity's real class
    for (var k = klass; k && !k.isNull(); ) {
      try {
        var methods = k.add(0x98).readPointer();
        if (methods && !methods.isNull()) for (var i = 0; i < 400; i++) {
          var mi = methods.add(i * 8).readPointer(); if (mi.isNull()) break;
          var np = mi.add(0x18).readPointer(); if (np.isNull()) continue;
          if (np.readUtf8String() === name) return mi;
        }
      } catch (e) {}
      try { k = k.add(0x58).readPointer(); } catch (e) { break; }             // parent @0x58
    }
    return null;
  }
  var perClass = {};
  function classInfo(e) {
    var klass = e.readPointer(), key = klass.toString(), ci = perClass[key]; if (ci) return ci;
    var nm = ''; try { nm = klass.add(0x10).readPointer().readUtf8String() || ''; } catch (x) {}
    var type = CET[nm.replace(/CommandEntity$/, '')]; if (type === undefined) type = CET[nm];
    var serMi = findMethod(klass, 'CreateSerializedParameter');
    var serFn = serMi ? new NativeFunction(serMi.readPointer(), P, [P, P]) : null;
    if (type === undefined) {                                                 // fallback: call get_CommandEntityType
      var tMi = findMethod(klass, 'get_CommandEntityType');
      if (tMi) try { type = new NativeFunction(tMi.readPointer(), 'int', [P, P])(e, tMi); } catch (x) {}
    }
    ci = { name: nm, type: type, serMi: serMi, serFn: serFn };
    perClass[key] = ci;
    return ci;
  }

  var reqType = null, nSent = 0, nSkip = 0, sendErr = '', nAlone = 0;
  var NO_RELAY = { 75: 1 }, nNoRel = 0;                                       // CommandEntityType -> skip (SpecialGaugeSync)
  function sendToHub(e) {
    try {
      if (!hub || !globalThis.__ffecHubSend) return;
      // Solo lobby: with no guests, the hub echoes the host's OWN sends back (OnAddCommands), the engine re-runs them and
      // relays again -> an endless feedback loop (the hit spark/camera shake re-fires every pass; the fight can hang).
      // Nothing to mirror when alone, so don't relay at all — breaks the loop at the source (matches Android's drop-echo-when-alone).
      if (aloneFight) { if (nAlone++ < 4) clog('solo lobby: not relaying commands (no guests; avoids echo feedback loop)'); return; }
      var ci = classInfo(e);
      if (ci.type === undefined || !ci.serFn) { if (nSkip++ < 20) clog('relay skip ' + ci.name + ' (type=' + ci.type + ' ser=' + !!ci.serFn + ')'); return; }
      // 11-18 test: SpecialGaugeSync (75) reaches a guest right before a limit combo's SpecialSkill; the host has already
      // spent the gauges, so the guest's gauges read empty and it drops the LB animation (damage still shows). Not relayed.
      if (NO_RELAY[ci.type]) { if (nNoRel++ < 20) clog('not relayed: ' + ci.name + ' (type ' + ci.type + ')'); return; }
      var prm = ci.serFn(e, ci.serMi); if (!prm || prm.isNull()) return;
      if (!reqType) { reqType = globalThis.ffecR.type('Command.Battle.AddCommandRequest'); if (!reqType || reqType.isNull()) { if (nSkip++ < 3) clog('! relay: no AddCommandRequest type'); reqType = null; return; } }
      var req = globalThis.ffecR.create(reqType);
      req.add(0x10).writeS32(ci.type);                                        // commandEntityType @0x10
      req.add(0x18).writePointer(prm);                                        // serializedParameter @0x18
      globalThis.__ffecHubSend(hub, ADD_DEBUG_COMMAND_ID, reqType, req, 'cmd ' + ci.name);
      if (++nSent % 25 === 1) clog('relayed ' + nSent + ' commands (latest ' + ci.name + ' type ' + ci.type + ')');
      // always surface the death-relevant commands so we can see if the HOST computes the boss's death for a guest hit
      if (ci.type === 28 || ci.type === 39 || ci.type === 30 || ci.type === 6 || ci.type === 24 || ci.type === 29)
        clog('HOST relayed ' + ci.name + ' (type ' + ci.type + ')');
    } catch (e2) { var m = String(e2); if (m !== sendErr) { sendErr = m; clog('! sendToHub: ' + m); } }
  }

  A.attach(base.add(0xd3f1c0), { onEnter: function (a) {                      // CommandEntity.Invoke — every command the engine runs
    if (!hostFight) return;                                                   // only when WE are the host running the fight
    sendToHub(a[0]);
  } });

  // ----- OnAddCommands: what the hub delivers to us (Android piece that was skipped; also the freeze diagnostic) -----
  // On the host this carries guests' input into our engine. Android drops the host's OWN echo only when alone(); if the
  // hub echoes even in a 2-player room, the host double-processes -> likely the "guest kill not registered" freeze.
  // We log every delivered command's class + type so the next test shows whether the host is getting echoes of its own
  // sends vs real guest input. Reads: il2cpp array length@0x18, elems@0x20; element klass@0x0, name@0x10;
  // AddCommandRequest.commandEntityType@0x10.
  var oacN = 0, oacLog = 0;
  var CETN = {}; for (var _k in CET) if (CETN[CET[_k]] === undefined) CETN[CET[_k]] = _k;   // value -> name
  function arrTypes(arr) {                                                     // elements are AddCommandRequest; type @0x10
    var out = [];
    try { var n = arr.add(0x18).readU32(); for (var i = 0; i < n && i < 24; i++) { var e = arr.add(0x20 + i * 8).readPointer(); if (e.isNull()) continue; var t = e.add(0x10).readS32(); out.push(CETN[t] || ('type' + t)); } } catch (x) {}
    return out;
  }
  A.attach(base.add(0xe9a2b8), { onEnter: function (a) {                      // BattleHubReceiver.OnAddCommands(a[1]=command array)
    try {
      var arr = a[1]; if (!arr || arr.isNull()) return;
      var types = arrTypes(arr), who = hostFight ? 'HOST' : 'guest';
      if (oacLog++ < 250) clog('OnAddCommands(' + who + ') got [' + arr.add(0x18).readU32() + '] ' + types.join(','));
      if (hostFight && types.indexOf('VoteReady') >= 0 && globalThis.__ffecGuestReady) globalThis.__ffecGuestReady();   // guest loaded -> release held intro skip (B8)
      // Android echo-drop ONLY when we host AND are alone in the room (hub echoes our own sends back to us then)
      if (hostFight) {
        var ids = roomUids();
        if (ids && ids.length <= 1) { if (oacN++ < 8) clog('HOST alone: dropping ' + arr.add(0x18).readU32() + ' echoed command(s)'); /* leave native handling; just note */ }
      }
    } catch (e) { if (oacLog < 3) clog('! OnAddCommands diag: ' + e); }
  } });

  // ================= MILESTONE B3 — give the guest a user (so target-picking works) =================
  // The host's fight runs the SOLO path (usesBattleServer=0), which makes a UserModel only for the host — so a guest's
  // target switches have no user and fail (abilities still work). Fix (Android's safe fallback): after the normal
  // SetupUserModels runs, manually add a user for each OTHER room member via the game's own GetOrCreateUserModel. We
  // DON'T use Android's "flip usesBattleServer=1" multi path — on iOS we have no il2cpp_runtime_invoke to catch the
  // managed exception it throws (it reaches for a battle server that isn't there). Flag "coopusers" (default on).
  function members2() {                                          // [{uid: Int64, name: String*}] of the room
    var p = proxyNow(); if (!p) return null;
    try {
      var arr = rpValue(getRoomMembers(p, NULL)); if (!arr || arr.isNull()) return null;
      var n = arr.add(0x18).readU32(); if (n > 64) return null;
      var out = [];
      for (var i = 0; i < n; i++) { var m = arr.add(0x20 + i * 8).readPointer(); if (!m.isNull()) out.push({ uid: m.add(0x10).readS64(), name: m.add(0x18).readPointer() }); }
      return out;
    } catch (e) { return null; }
  }
  // B3 v2 (MULTI path, Android's primary): the manual GetOrCreateUserModel gave a user that could TARGET but not ACT
  // (the host never ran the guest's PreNormalSkill -> no damage -> freeze). Instead, flip BattleSystem.usesBattleServer=1
  // (field @0x252) for the duration of SetupUserModels so the game's OWN "multi" path builds full user+character control
  // for every room member; lend the BattleServerProxy (field @0x318) if null so it doesn't NPE (iOS has no
  // il2cpp_runtime_invoke to catch a throw, so the proxy-lend is the safety). Restore both on the way out. Flag "coopusers".
  try {
    A.attach(base.add(0xf166d0), {                               // BattleSystem.SetupUserModels(tac, cm, chm)
      onEnter: function (a) {
        this.flipped = false;
        if (!hostFight || !feat('coopusers', true)) return;
        var self = a[0];
        this.ubsP = self.add(0x252); this.ubsWas = this.ubsP.readU8();
        this.pxP = self.add(0x318); this.pxWas = this.pxP.readPointer(); this.pxLent = false;
        if (this.pxWas.isNull()) { var px = proxyNow(); if (px && !px.isNull()) { this.pxP.writePointer(px); this.pxLent = true; } }
        this.ubsP.writeU8(1);                                    // multi path: full users for ALL members
        this.flipped = true;
      },
      onLeave: function () {
        if (!this.flipped) return;
        try { this.ubsP.writeU8(this.ubsWas); if (this.pxLent) this.pxP.writePointer(this.pxWas); } catch (e) {}
        clog('B3 multi: SetupUserModels ran usesBattleServer=1' + (this.pxLent ? ' (proxy lent)' : '') + ' -> full users for all members');
      }
    });
    clog('B3 armed (MULTI path: full user models so guests can act)');
  } catch (e) { clog('B3: ! SetupUserModels hook failed: ' + e); }

  // ================= B4 — character OWNERSHIP remap (the guest-kill freeze fix) =================
  // Android's finding: on the host, CharacterManager.CreatePlayer registers the GUEST's character under the HOST's id,
  // so the guest can target (needs a user) but its attacks never run (the host thinks it owns the character). Fix: at
  // CreatePlayer, replace battleUserId (a[1]) with the character's REAL owner, from the room's party-setting list.
  // Chain: BattleServerProxy._partySettingInfo @0xA0 (reactive) -> get_Value -> PartyEquipSettingParameter
  //   .partyEquipSettingInfoList @0x10 -> PartyEquipSettingInfo{battleUserId @0x10, battleCharacterInfoList @0x18}
  //   -> BattleCharacterInfo.characterId @0x88. CreatePlayer 0xDD1844: a[1]=battleUserId, a[5]=parameterInfo(BCI),
  //   uniqueId at sp+8 (iOS packs the int stack args: index sp+0, sameEnemyOrder sp+4, uniqueId sp+8).
  var ownerSeq = [];                                            // [{uid:Int64, cid:Int64, used:bool}] in party order
  function buildOwners() {
    ownerSeq = [];
    try {
      var p = proxyNow(); if (!p) return;
      var param = rpValue(p.add(0xA0).readPointer()); if (!param || param.isNull()) { clog('B4: no partySettingInfo'); return; }
      var list = param.add(0x10).readPointer(); if (!list || list.isNull()) return;
      var n = list.add(0x18).readU32(); if (n > 32) return;
      for (var i = 0; i < n; i++) {
        var pesi = list.add(0x20 + i * 8).readPointer(); if (pesi.isNull()) continue;
        var uid = pesi.add(0x10).readS64(), bcis = pesi.add(0x18).readPointer(); if (bcis.isNull()) continue;
        var m = bcis.add(0x18).readU32(); if (m > 32) continue;
        for (var j = 0; j < m; j++) { var bci = bcis.add(0x20 + j * 8).readPointer(); if (bci.isNull()) continue; ownerSeq.push({ uid: uid, cid: bci.add(0x88).readS64(), used: false }); }
      }
      clog('B4 owners: ' + ownerSeq.map(function (o) { return o.cid + '->' + o.uid; }).join(', '));
    } catch (e) { clog('B4: ! buildOwners: ' + e); }
  }
  globalThis.__ffecBuildOwners = buildOwners;                   // the scene hook calls this when it confirms we are host
  try {
    A.attach(base.add(0xDD1844), { onEnter: function (a) {       // CharacterManager.CreatePlayer(battleUserId, …, parameterInfo, …)
      if (!hostFight) return;
      try {
        if (!ownerSeq.length) buildOwners();                     // lazy, in case CreatePlayer runs before the scene built it
        var cid = a[5].add(0x88).readS64();                      // parameterInfo.characterId
        var uniqueId = this.context.sp.add(8).readS32();         // iOS-packed stack arg
        var owner = null;
        if (uniqueId >= 1 && uniqueId <= ownerSeq.length && ownerSeq[uniqueId - 1].cid.equals(cid)) owner = ownerSeq[uniqueId - 1];
        if (!owner) for (var i = 0; i < ownerSeq.length; i++) if (!ownerSeq[i].used && ownerSeq[i].cid.equals(cid)) { owner = ownerSeq[i]; break; }
        if (owner) {
          owner.used = true; owner.uniq = uniqueId;             // record uniqueId for B5 per-player score grouping
          if (!a[1].equals(ptr(owner.uid))) { clog('B4: CreatePlayer cid ' + cid + ' uniq ' + uniqueId + ': owner ' + owner.uid + ' (was ' + a[1] + ') -> remapped'); a[1] = ptr(owner.uid); }
          else clog('B4: CreatePlayer cid ' + cid + ' uniq ' + uniqueId + ': already owner ' + owner.uid);
        } else clog('B4: CreatePlayer cid ' + cid + ' uniq ' + uniqueId + ': no owner match (a[1]=' + a[1] + ')');
      } catch (e) { clog('B4: ! CreatePlayer: ' + e); }
    } });
    clog('B4 armed (CreatePlayer owner remap)');
  } catch (e) { clog('B4: ! CreatePlayer hook failed: ' + e); }

  // ================= B5 — results numbers (so the Battle Results screen isn't all zeros) =================
  // Ported from the shipping Android mod (FF7EC-Reunion.apk assets/mods/ffec-mods.js sendResults). At BattleEnd the host
  // posts a per-player numbers report as UpdateDebugInfo(-1267541849) JSON; Reunion's server reads it to fill in Total
  // Damage + the contribution titles/rewards (same server path Android already uses). The game's own ToBattleInput can't
  // run (stripped protobuf), so we read the BattleScore fields by offset. BattleScoreModel = BattleSystem @0x298.
  // CreateTotalBattleScore() 0xe09788 (party), CreateTotalBattleScore(int[]) 0xe09a28 (per player's uniqueIds). Grouping
  // reuses B4's ownerSeq (each entry's uniq recorded at CreatePlayer).
  var createTotal0 = nf(0xe09788, P, [P, P]);                   // BattleScoreModel.CreateTotalBattleScore() -> BattleScore
  var createTotalArr = nf(0xe09a28, P, [P, P, P]);              // CreateTotalBattleScore(int[] uniqueIdList)
  // BattleScore field offsets -> BattleInput JSON names (aliases already resolved to the real field)
  var SF = [['totalDamage', 0x58], ['totalHpHeal', 0x60], ['totalStatusConditionHealCount', 0x68], ['weakElementHitCount', 0x18],
    ['notesBreakCount', 0x20], ['maxBlowDamage', 0x28], ['limitBreakCount', 0x70], ['limitComboCount', 0x78], ['totalAtbCost', 0x30],
    ['totalTakenDamage', 0x40], ['deathCount', 0x48], ['tacticsSwitchingCount', 0x88], ['tacticsLevelMaxCount', 0x90],
    ['buffSuccessCount', 0x98], ['buffOffsetCount', 0xA0], ['debuffSuccessCount', 0xA8], ['debuffOffsetCount', 0xB0],
    ['statusConditionSuccessCount', 0xB8], ['phaseBreakCount', 0xE8], ['criticalHitCount', 0xF0]];
  function scoreJson(s) {
    if (!s || s.isNull()) return '{}';
    var o = [];
    for (var i = 0; i < SF.length; i++) { try { var v = Number(s.add(SF[i][1]).readS64()); if (v) o.push(JSON.stringify(SF[i][0]) + ':' + v); } catch (e) {} }
    try { var ms = Math.round(s.add(0x38).readFloat() * 1000); if (ms > 0) o.push('"totalBattleMsec":' + ms); } catch (e) {}
    return '{' + o.join(',') + '}';
  }
  var _strType = null;
  function sendResults(resultStr) {
    try {
      var R = globalThis.ffecR;
      if (!hub || !bsObj || bsObj.isNull() || !R) { clog('B5: no hub/battle/ffecR'); return; }
      var sm = bsObj.add(0x298).readPointer(); if (!sm || sm.isNull()) { clog('B5: no score model'); return; }
      var party = scoreJson(createTotal0(sm, NULL));
      var byUser = {};                                          // owner uid -> [uniqueIds]
      for (var i = 0; i < ownerSeq.length; i++) { var o = ownerSeq[i]; if (o.uniq == null) continue; var k = o.uid.toString(); if (!byUser[k]) byUser[k] = { uid: o.uid, u: [] }; byUser[k].u.push(o.uniq); }
      var parts = [];
      Object.keys(byUser).forEach(function (k) {
        var us = byUser[k].u, arr = R.array('System.Int32', us.length);
        for (var j = 0; j < us.length; j++) arr.add(0x20 + j * 4).writeS32(us[j]);   // il2cpp int[] elems @0x20, 4 bytes
        parts.push(JSON.stringify(k) + ':' + scoreJson(createTotalArr(sm, arr, NULL)));
      });
      var payload = '{"coopResult":' + JSON.stringify(resultStr) + ',"party":' + party + ',"players":{' + parts.join(',') + '}}';
      if (!_strType) _strType = R.type('System.String');
      globalThis.__ffecHubSend(hub, -1267541849, _strType, R.sstr(payload), 'results');  // UpdateDebugInfo id (FNV)
      clog('B5 results sent (' + Object.keys(byUser).length + ' players, ' + payload.length + ' chars): ' + payload.slice(0, 500));
    } catch (e) { clog('B5: ! sendResults: ' + e); }
  }
  var resultsSent = false;
  globalThis.__ffecResetResults = function () { resultsSent = false; };
  try {
    A.attach(base.add(0xd256e4), { onEnter: function (a) {       // CommandManager.Add(entity, …) — catch BattleEnd
      if (!hostFight || resultsSent) return;
      try {
        var e = a[1]; if (!e || e.isNull()) return;
        var nm = ''; try { nm = e.readPointer().add(0x10).readPointer().readUtf8String() || ''; } catch (x) {}
        if (nm !== 'BattleEndCommandEntity') return;
        resultsSent = true;
        sendResults('Win');                                     // result type defaults to Win (server uses the numbers for titles)
      } catch (e2) { clog('B5: ! BattleEnd catch: ' + e2); }
    } });
    clog('B5 armed (results numbers at BattleEnd)');
  } catch (e) { clog('B5: ! CommandManager.Add hook failed: ' + e); }

  // ================= B6 — enable RETRY on the host's results screen =================
  // Android note: the results screen greys out Retry because the host's fight ended with usesBattleServer off and the
  // proxy link cleared. When the room reaches End, restore BattleSystem.<UsesBattleServer>k__BackingField @0x252 = 1 and
  // relink <BattleServerProxy>k__BackingField @0x318 if null. Trigger: BattleServerProxy.ReceivedPropertiesChange 0xe7bdf4
  // (onLeave, after _roomStatus @0x70 updated); read status via ffecR get_Value (MultiRoomStatus enum, End=4).
  var _gvInt = null, retryFixed = false;
  globalThis.__ffecResetRetry = function () { retryFixed = false; };
  try {
    var _b6log = 0;
    A.attach(base.add(0xe7bdf4), { onLeave: function () {
      if (!hostFight || retryFixed || !feat('coopretry', true)) return;
      try {
        var p = proxyNow(); if (!p) return;
        var rp = p.add(0x70).readPointer(); if (!rp || rp.isNull()) return;      // _roomStatus SemiReactiveProperty<MultiRoomStatus>
        var status = rp.add(0x10).readS32();                                     // ReactiveProperty<T>.value (first instance field); MultiRoomStatus End=4
        if (_b6log++ < 10) clog('B6: room status = ' + status);                  // verify the offset reads sane values (Battle=3, End=4, …)
        if (status !== 4) return;
        retryFixed = true;
        if (bsObj && !bsObj.isNull()) {
          bsObj.add(0x252).writeU8(1);                                           // UsesBattleServer -> 1
          if (bsObj.add(0x318).readPointer().isNull()) bsObj.add(0x318).writePointer(p);   // relink proxy
          clog('B6: room End -> UsesBattleServer=1 + proxy relinked (Retry enabled)');
        } else clog('B6: room End but no bsObj to restore');
      } catch (e) { clog('B6: ! ' + e); }
    } });
    clog('B6 armed (host Retry fix at room End)');
  } catch (e) { clog('B6: ! ReceivedPropertiesChange hook failed: ' + e); }

  // ================= B7 — keep the host's Retry BUTTON tappable =================
  // B6 restores the battle-server flag (needed for the retry vote / next fight), but the results screen's countdown
  // actively DISABLES the button via SetEnabledPlayAgainButton(false). Force it back to true while we host a co-op room,
  // right after the button is shown. View methods: SetActivePlayAgainButton 0x103F878, SetEnabledPlayAgainButton 0x103F81C.
  var _playAgainShownAt = 0, _b7log = 0;
  try {
    A.attach(base.add(0x103F878), { onEnter: function (a) {      // SetActivePlayAgainButton(bool) — button shown
      try { if (a[1].toInt32() & 1) _playAgainShownAt = Date.now(); } catch (e) {}
    } });
    A.attach(base.add(0x103F81C), { onEnter: function (a) {      // SetEnabledPlayAgainButton(bool) — countdown disables it
      try {
        var val = a[1].toInt32() & 1;
        if (_b7log++ < 12) clog('B7: SetEnabledPlayAgainButton ' + val);
        if (!hostFight || val || !feat('coopretry', true)) return;             // only force when hosting and something is disabling
        if (Date.now() - _playAgainShownAt > 3000) return;                     // only right after the button appears
        var ids = roomUids(); if (!ids || ids.length <= 1) return;             // only a real co-op room
        a[1] = ptr(1);
        clog('B7: forced Retry button enabled (was being disabled)');
      } catch (e) { clog('B7: ! ' + e); }
    } });
    clog('B7 armed (keep host Retry button tappable)');
  } catch (e) { clog('B7: ! PlayAgainButton hooks failed: ' + e); }

  // (B8 intro-skip sync: parked — 0xf137c8 is the LB/summon cutscene skip, NOT the battle intro. The real intro-skip
  //  method + its relayed signal still need to be found. globalThis.__ffecGuestReady/__ffecResetReady kept as no-ops.)
  globalThis.__ffecResetReady = function () {};
  globalThis.__ffecGuestReady = function () {};

  // ================= B9 — no speed button on the host =================
  // 11-18 (same fix on Android and PC): a server-run co-op fight has no speed button; the host's fight, with its battle
  // server off, got one, on top of the co-op chat button. HUD.<SetupAsync>d__83 is a struct state machine: MoveNext
  // (0xF59EC8) gets its unboxed data; <>1__state @0x0, canChangeBattleSpeed @0x38. Cleared before the first step.
  // "coophostspeed": true keeps the button.
  try {
    A.attach(base.add(0xF59EC8), { onEnter: function (a) {
      try {
        if (!hostFight || feat('coophostspeed', false)) return;
        if (a[0].readS32() !== -1 || a[0].add(0x38).readU8() === 0) return;
        a[0].add(0x38).writeU8(0);
        clog('B9: speed button hidden (hosting)');
      } catch (e) { clog('B9: ! ' + e); }
    } });
    clog('B9 armed (no speed button on the host)');
  } catch (e) { clog('B9: ! HUD.SetupAsync hook failed: ' + e); }

  // ================= B10 — guests can change stance =================
  // 11-18 (same fix on Android and PC): TacticsCommandEntity.CheckCancel (0xD690F4) drops a stance change unless its
  // character is the *current* control character (ICharacter slot 14, Character 0xC666B0 / PlainCharacter 0xC8FE18 =
  // BattleSystem.IsControlCharacter(this, GetCurrentUserModel())), and "current" is this device's own player: on the
  // host a guest's character never is, so every guest stance change was dropped. While the host checks a guest's
  // stance command (CommandEntity.BattleUserId @0x28 not mine), that question is answered for the guest (its game only
  // sends it for the character it controls); the other checks (gauge: TacticsModel.CanChangeTactics 0xE6CBEC, alive)
  // stay the game's. "coopstance": false turns this off.
  try {
    var b10 = null, b10n = 0, b10me = null;
    A.attach(base.add(0xD690F4), {
      onEnter: function (a) {
        b10 = null;
        if (!hostFight || !feat('coopstance', true)) return;
        if (b10me === null) b10me = myUid();
        var bu = a[0].add(0x28).readS64();
        if (b10me === null || bu.equals(b10me) || bu.equals(int64(0)) || bu.equals(int64(-1))) return;
        b10 = { bu: bu.toString(), ctl: null, can: null };
      },
      onLeave: function (r) {
        var c = b10; b10 = null;
        if (!c || b10n >= 30) return;
        b10n++;
        clog('B10: guest stance change from ' + c.bu + ': ' + ((r.toInt32() & 1) ? 'still refused' : 'allowed') +
          ' (control check ' + (c.ctl === null ? 'not asked' : c.ctl ? 'answered yes for the guest' : 'yes') + ', gauge ready ' + (c.can === null ? '?' : c.can) + ')');
      }
    });
    [0xC666B0, 0xC8FE18].forEach(function (rva) {
      A.attach(base.add(rva), { onLeave: function (r) {
        if (!b10) return;
        if (r.toInt32() & 1) { if (b10.ctl === null) b10.ctl = false; return; }
        r.replace(ptr(1)); b10.ctl = true;
      } });
    });
    A.attach(base.add(0xE6CBEC), { onLeave: function (r) { if (b10) b10.can = !!(r.toInt32() & 1); } });
    A.attach(base.add(0x10d9410), { onEnter: function () { b10n = 0; b10me = null; } });
    clog('B10 armed (guest stance changes reach the host fight)');
  } catch (e) { clog('B10: ! stance hooks failed: ' + e); }

  // ================= B11 — a guest that loads late still skips the intro =================
  // 11-18 (same fix on Android and PC): the intro-skip vote (VoteType.WaveEnterCutsceneSkip = 4) closes on the first
  // player's skip and VoteModel.OnVoteFinish (0xE75D40) then deletes it. A guest whose intro starts after that waits for
  // a vote that no longer exists: it plays the whole intro and its own skip does nothing. The finished vote is
  // remembered; when this device's intro starts (CutsceneSkipperPresenter.Begin 0xFBB4E8) or its skip is tapped
  // (<Awake>b__14_1 0xFBB9EC) after it, the vote is made (OnVoteStart 0xE75AB4) and finished again locally on the main
  // thread, so the intro skips. "coopskiplate": false turns this off.
  try {
    var vStart = nf(0xE75AB4, 'void', [P, 'int', 'int64', 'int', P]), vFinish = nf(0xE75D40, 'void', [P, 'int', 'int64', 'int64', P]);
    var b11 = null, b11busy = false, b11open = false;   // b11open: this device's intro skip button is up (Begin, not yet End 0xFBB4F8)
    // the vote alone didn't end the intro (11-18 test): Command.Cutscene.CutsceneManager.Stop (0x7075B8) also stops the
    // intro cutscene, as the skip does; the instance comes from its PlayAsync (0x707184) / PlayHoldAsync (0x7072EC).
    var cmStop = nf(0x7075B8, 'void', [P, P]), cmInst = null;
    [0x707184, 0x7072EC].forEach(function (rva) { A.attach(base.add(rva), { onEnter: function (a) { cmInst = a[0]; } }); });
    A.attach(base.add(0x10d9410), { onEnter: function () { b11 = null; b11open = false; } });
    A.attach(base.add(0xFBB4F8), { onEnter: function () { b11open = false; } });   // CutsceneSkipperPresenter.End
    A.attach(base.add(0xE75D40), { onEnter: function (a) {
      if (b11busy || a[1].toInt32() !== 4) return;
      b11 = { vm: a[0], key: int64(a[2].toString()), result: int64(a[3].toString()), at: Date.now(), used: false, tapped: false };
      // the vote closed while this device's intro was already up (the host's skip came in during it): if the game hasn't
      // ended the intro itself 700 ms later, skip it here (before, this case needed a tap)
      if (b11open) { var d0 = b11; setTimeout(function () { if (b11open && b11 === d0) b11go("vote closed during this device's intro"); }, 700); }
    } });
    var b11go = function (why) {
      var R = globalThis.ffecR;
      if (!b11 || b11.used || Date.now() - b11.at > 60000 || !R || !feat('coopskiplate', true)) return;
      b11.used = true;
      var d = b11;
      R.onMain(function () {
        var ids = roomUids(); if (!ids || ids.length < 2) return;
        b11busy = true;
        try { vStart(d.vm, 4, d.key, 0, NULL); vFinish(d.vm, 4, d.key, d.result, NULL); if (cmInst) cmStop(cmInst, NULL); clog('B11: intro skipped here too (' + why + ': the skip vote had closed ' + (Date.now() - d.at) + ' ms earlier' + (cmInst ? ', intro cutscene stopped)' : ', ! no cutscene to stop)')); }
        catch (e) { clog('B11: ! ' + e); }
        b11busy = false;
      });
    };
    A.attach(base.add(0xFBB4E8), { onEnter: function () { b11open = true; if (b11 && !b11.used) setTimeout(function () { b11go('intro began late'); }, 700); } });
    A.attach(base.add(0xFBB9EC), { onLeave: function () { if (b11 && b11.used && !b11.tapped) { b11.tapped = true; b11.used = false; } b11go('skip tapped late'); } });
    clog('B11 armed (late guest still skips the intro)');
  } catch (e) { clog('B11: ! late-skip hooks failed: ' + e); }

  // ================= B12 — co-op timing trace =================
  // 11-18: a guest's attack animation came ~2 s after its target had died (iPad host, phone guest). In a co-op fight,
  // host or guest, every command this device runs (CommandEntity.Invoke 0xd3f1c0) is logged with its number
  // (ExecuteNumber @0x48), type, owner (OwnerId @0x20, character unique id) and player (BattleUserId @0x28), and every
  // player input as it is queued (RequestIndex @0x44 >= 0; CommandManager.Add 0xD256E4, AddSendingCommandEntityLocal
  // 0xD25914, AddReserveEntitiesLocal 0xD25A10). Same lines as Android's trace, so the two timelines line up by number.
  // Sent as '[trace] ...' (not through clog's 400-line cap); at most 1500 a fight. Off unless "cooptrace": true.
  try {
    var trN = 0, trOn = false, trT0 = 0, trNames = {};
    var trName = function (e) { var k = e.readPointer(), ks = k.toString(); if (!trNames[ks]) { try { trNames[ks] = (k.add(0x10).readPointer().readUtf8String() || '?').replace(/CommandEntity$/, ''); } catch (x) { trNames[ks] = '?'; } } return trNames[ks]; };
    var trLine = function (what, e) {
      if (!trOn || trN >= 1500) return;
      trN++;
      try { send('[trace] ' + new Date().toISOString().substr(11, 12) + ' +' + (Date.now() - trT0) + ' ' + what + ' #' + e.add(0x48).readS32() + ' ' + trName(e) + ' owner ' + e.add(0x20).readS32() +
        ' user ' + e.add(0x28).readS64().toString().slice(-4) + ' req ' + e.add(0x44).readS32() + (trN === 1500 ? ' (no more this fight)' : '')); } catch (x) {}
    };
    A.attach(base.add(0x10d9410), { onEnter: function () {
      var o = nspObj(); trOn = !!o && o.add(O_MULTI).readU8() === 1 && feat('cooptrace', false); trN = 0; trT0 = Date.now();
      if (trOn) try { send('[trace] ' + new Date().toISOString().substr(11, 12) + ' fight start (' + (hostFight ? 'iPad hosts' : 'guest') + '); +ms from here, user = last 4 digits'); } catch (x) {}
    } });
    A.attach(base.add(0xd3f1c0), { onEnter: function (a) {
      if (!trOn) return;
      trLine('run', a[0]);
      if (trName(a[0]) === 'BattleEnd') setTimeout(function () { trOn = false; }, 3000);
    } });
    [[0xD256E4, 'Add'], [0xD25914, 'AddSendingCommandEntityLocal'], [0xD25A10, 'AddReserveEntitiesLocal']].forEach(function (x) {
      A.attach(base.add(x[0]), { onEnter: function (a) { if (trOn && !a[1].isNull() && a[1].add(0x44).readS32() >= 0) trLine('input ' + x[1], a[1]); } });
    });
    clog('B12 armed (co-op timing trace)');
  } catch (e) { clog('B12: ! trace hooks failed: ' + e); }

  // ================= B14 — the host's co-op fight runs at 1x =================
  // 11-18 trace: the host's ATB filled twice as fast as the guest's; the host's characters got 2.0 s of game time per real
  // second (AtbChargeModel.Update deltaTime). The host's fight is a local one, so it applies the player's saved battle
  // speed (x2) to the Event time layer (BattleSystem.ApplyBattleSpeedIndex 0xF139F8 -> TimeLayer.set_LocalTimeScale);
  // a server-run co-op fight has no speed and the guest runs at 1x. In a hosted co-op fight that speed is set back to 1x
  // with the game's own BattleSystem.ResetEventTime 0xF13A90. The saved speed setting itself is not changed.
  // "coophostspeed": true keeps the host's speed (and its button, B9).
  try {
    var resetEv = new NativeFunction(base.add(0xF13A90), 'void', [P, P]), nB14 = 0;
    A.attach(base.add(0xF139F8), {
      onEnter: function (a) { this.bs = a[0]; },
      onLeave: function () {
        try {
          if (!hostFight || feat('coophostspeed', false)) return;
          resetEv(this.bs, NULL);
          if (nB14++ < 6) clog('B14: battle speed kept at 1x (hosting a co-op fight)');
        } catch (e) { clog('B14: ! ' + e); }
      }
    });
    clog('B14 armed (host co-op fight at 1x)');
  } catch (e) { clog('B14: ! speed hook failed: ' + e); }

  clog('ready (A + B1 + B3 + B4 + B5 + B6 + B7 + B9 + B10 + B11 + B12 + B14: full co-op fight, results, host retry, no host speed button, guest stance, late intro skip, trace (off by default), host at 1x)');
})();

