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
  // Character swap speed (11-26, as Android): x1.00..x5.00 in 0.25 steps (counts x100); saved as the swap time
  // ffec-swapspeed-logic reads, "swaptime" = 0.7 / speed (x1 = 0.7 s = the game's own)
  var SWAPT = { min: 100, max: 500, step: 25, fmt: function (c) { return 'x' + (c / 100).toFixed(2); },
                save: function (c) { return Math.round(70000 / c) / 1000; },
                load: function (j) { var v = Number(j.swaptime); if (!(v >= 0.1 && v <= 0.7)) return 100; return Math.min(500, Math.max(100, Math.round(70 / v / 25) * 25)); } };
  var RETRY_V = ['ask', 'retry', 'quit'], RETRY_T = ['Ask', 'Retry', 'Quit'];
  var RETRY = { min: 0, max: 2, step: 1, fmt: function (c) { return RETRY_T[c] || 'Ask'; }, save: function (c) { return RETRY_V[c] || 'ask'; },
                load: function (j) { var i = RETRY_V.indexOf(j.storyretry); return i < 0 ? 0 : i; } };
  var FPS_V = [30, 60, 120];
  var FPS = { min: 0, max: 2, step: 1, fmt: function (c) { return String(FPS_V[c] || 30); }, save: function (c) { return FPS_V[c] || 30; },
              load: function (j) { var i = FPS_V.indexOf(Number(j.fps)); return i < 0 ? 0 : i; } };
  var SHOP_V = [3, 4, 5];
  var SHOPCOLS = { min: 0, max: 2, step: 1, fmt: function (c) { return String(SHOP_V[c] || 3); }, save: function (c) { return SHOP_V[c] || 3; },
                   load: function (j) { var i = SHOP_V.indexOf(Number(j.shopcols)); return i < 0 ? 0 : i; } };
  var OUT_V = ['pair', 'mix', 'off'], OUT_T = ['Matched', 'Random', 'Default'];
  // one pips row for the two drawoutfit flags (the drawoutfit mod reads drawoutfit / drawoutfitmix)
  var OUTFIT = { min: 0, max: 2, step: 1, fmt: function (c) { return OUT_T[c] || 'Matched'; }, save: function (c) { return OUT_V[c] || 'pair'; },
                 load: function (j) { return j.drawoutfitmix === true ? 1 : j.drawoutfit !== false ? 0 : 2; },
                 apply: function (c) { writeFeat('drawoutfitmix', c === 1); writeFeat('drawoutfit', c !== 2); } };
  // 11-26 (owner): the menu laid out as PC Reunion's. grp = the Menu button it sits under; a new title starts a section.
  var ITEMS = [
    { grp: 'Battle', key: 'lbskip', title: 'Skips', label: 'Limit Break skip button',
      desc: 'Solo fights: a skip button on your limit breaks. Races to the final hit, shows it and its damage, then ends.' },
    { grp: 'Battle', key: 'bossskip', title: 'Skips', sub: true, label: 'Enemy Skill skip button',
      desc: 'Solo fights: a skip button on boss skills. Races to the last hit, shows it and its damage, then ends.' },
    { grp: 'Battle', key: 'enemy', title: 'Skips', sub: true, label: 'Boss movie skip button',
      desc: 'A skip button on boss skill movies in battle.' },
    { grp: 'Battle', key: 'battleautoskip', title: 'Skips', sub: true, def: false, label: 'Press skip by itself',
      desc: 'Limit breaks, enemy skills and battle movies skip on their own.' },
    { grp: 'Battle', key: 'intro', title: 'Skips', sub: true, def: false, label: 'Auto-skip battle intros',
      desc: 'Solo fights: the boss entrance plays briefly, then skips.' },
    { grp: 'Battle', key: 'speed', kind: 'stepper', st: LBSPEED, title: 'Battle Speed', label: 'Limit Break speed',
      desc: 'How fast a skipped Limit Break plays.' },
    { grp: 'Battle', key: 'turbo', kind: 'stepper', st: TURBO, title: 'Battle Speed', sub: true, label: 'Battle turbo',
      desc: 'Speeds up solo fights, from the next fight.' },
    { grp: 'Battle', key: 'swaptime', kind: 'stepper', st: SWAPT, title: 'Battle Speed', sub: true, label: 'Character swap speed',
      desc: 'Solo fights: x1 is the game\'s own swap. Higher, the next character can act and swap sooner.' },
    { grp: 'Battle', key: 'atbeven', title: 'Battle HUD', label: 'Improve ATB bar spacing',
      desc: 'Extra ATB segments are as wide as the normal ones.' },
    { grp: 'Battle', key: 'iconrows', title: 'Battle HUD', sub: true, label: 'Improve buff/debuff icon layout',
      desc: 'Every buff, debuff and status icon at once, 7 to a row, up to 3 rows.' },
    { grp: 'Battle', key: 'bufftimers', title: 'Battle HUD', sub: true, label: 'Buff/debuff countdown timers',
      desc: 'Countdown timers on buffs, debuffs and status icons for their last 9 seconds.' },
    { grp: 'Battle', key: 'hudmirror', title: 'Battle HUD', sub: true, def: false, label: 'Mirrored battle HUD',
      desc: 'Party panels on the right, menu and speed buttons on the left. Next fight.' },
    { grp: 'Battle', key: 'hudstationary', title: 'Battle HUD', sub: true, def: false, label: 'Stationary HUD',
      desc: 'The main character\'s Tuning and Limit buttons stay put. Next fight; off while the HUD is mirrored.' },

    { grp: 'Story', key: 'text', title: 'Scenes', label: 'Faster story text', def: false,
      desc: 'Story text types three times as fast.' },
    { grp: 'Story', key: 'storyskip', title: 'Scenes', sub: true, label: 'Auto-skip story scenes', def: false,
      desc: 'Story scenes and battle dialogue skip on their own where the game offers SKIP.' },
    { grp: 'Story', key: 'storychoice', title: 'Scenes', sub: true, label: 'Random story choices', def: false,
      desc: 'A story choice window gets one of its choices picked at random.' },
    { grp: 'Story', key: 'storyretry', kind: 'pips', st: RETRY, title: 'Story Battles', label: 'When you lose a story battle',
      desc: 'Takes effect right away.' },
    { grp: 'Story', key: 'dungeonspeed', title: 'Story Battles', sub: true, label: 'Dungeon Speed in story dungeons', def: false,
      desc: "The game's Dungeon Movement Speed setting works in story dungeons too." },
    { grp: 'Story', key: 'chapternames', title: 'Story Screen', label: 'Show chapter names', def: false,
      desc: 'Chapter names in the Story chapter list.' },
    { grp: 'Story', key: 'storyheading', title: 'Story Screen', sub: true, label: 'Title name as the Story heading', def: false,
      desc: "The Story screen's heading shows the title's name." },
    { grp: 'Story', key: 'storysynopsis', title: 'Story Screen', sub: true, label: 'Chapter synopsis panel',
      desc: 'A synopsis of the selected chapter in the bottom-left of the Story screens.' },

    { grp: 'Draws', key: 'introautotap', title: 'Draws', def: false, label: 'Auto-tap at standoff',
      desc: "The draw intro's standoff goes on by itself." },
    { grp: 'Draws', key: 'drawautotap', title: 'Draws', sub: true, def: false, label: 'Auto-tap the orbs and weapons',
      desc: 'Skips what you can, taps the rest.' },
    { grp: 'Draws', key: 'drawskipall', title: 'Draws', sub: true, def: false, label: 'Skip button skips new weapons too',
      desc: "One press of the draw's skip button skips every card, new weapons included." },
    { grp: 'Draws', key: 'drawmovieskip', title: 'Draws', sub: true, def: false, label: 'Skip button on weapon/outfit movies',
      desc: 'New weapon and outfit movies get a skip button.' },
    { grp: 'Draws', key: 'drawoutfitsel', kind: 'pips', st: OUTFIT, title: 'Draw Intro Outfit', label: 'Outfit + Sword',
      desc: 'Outfit and sword combo' },
    { grp: 'Draws', key: 'drawch_cloud', title: 'Draw Intro Swordsman', label: 'Cloud',
      desc: 'Include Cloud. All off: the normal intro; only one on: just that character.' },
    { grp: 'Draws', key: 'drawch_zack', title: 'Draw Intro Swordsman', sub: true, label: 'Zack', def: false, desc: 'Include Zack.' },
    { grp: 'Draws', key: 'drawch_ysephiroth', title: 'Draw Intro Swordsman', sub: true, label: 'Young Sephiroth', def: false, desc: 'Include Young Sephiroth.' },
    { grp: 'Draws', key: 'drawch_sephiroth', title: 'Draw Intro Swordsman', sub: true, label: 'Sephiroth', def: false, desc: 'Include Sephiroth.' },
    { grp: 'Draws', key: 'drawch_angeal', title: 'Draw Intro Swordsman', sub: true, label: 'Angeal', def: false, desc: 'Include Angeal.' },
    { grp: 'Draws', key: 'drawch_glenn', title: 'Draw Intro Swordsman', sub: true, label: 'Glenn', def: false, desc: 'Include Glenn.' },
    { grp: 'Draws', key: 'drawch_matt', title: 'Draw Intro Swordsman', sub: true, label: 'Matt', def: false, desc: 'Include Matt.' },
    { grp: 'Draws', key: 'stampskip', title: 'Stamp Sheet', def: false, label: 'Skip the chocobo stamp movie',
      desc: "The stamp sheet movie's skip button skips all of it." },
    { grp: 'Draws', key: 'stampsheetskip', title: 'Stamp Sheet', sub: true, label: 'Skip to the final stamp',
      desc: 'The stamp sheet animation after a draw races to the last stamp when tapped.' },
    { grp: 'Draws', key: 'stampautotap', title: 'Stamp Sheet', sub: true, def: false, label: 'Auto-tap the stamp sheet',
      desc: 'The stamp sheet after a draw closes by itself.' },

    { grp: 'Menus', key: 'unlockskip', title: 'Skips', def: false, label: 'Skip button on new limit break movies',
      desc: 'The movie for a newly unlocked limit break gets a skip button.' },
    { grp: 'Menus', key: 'tutorialskip', title: 'Skips', sub: true, def: false, label: 'Close tutorial pop-ups',
      desc: 'Tutorial pop-ups close by themselves.' },
    { grp: 'Menus', key: 'eventseen', title: 'Skips', sub: true, def: false, label: 'Skip Reunion card intros',
      desc: 'Event cards open instantly, no first-time intro movie and Event info sheet.' },
    { grp: 'Menus', key: 'menuspeed', title: 'Menu Behaviour', def: false, label: 'Faster menu animations',
      desc: 'Menu pop-ups and panel slides play twice as fast.' },
    { grp: 'Menus', key: 'exchangemax', title: 'Menu Behaviour', sub: true, label: 'Exchange picker goes up to 9,999',
      desc: 'The exchange quantity picker goes up to 9,999 instead of 999.' },
    { grp: 'Menus', key: 'steadytabs', title: 'Menu Behaviour', sub: true, label: 'Stage cards stay on your tab', def: false,
      desc: 'Stage cards stop flipping between Rewards and Battle Effects.' },
    { grp: 'Menus', key: 'shopcols', kind: 'pips', st: SHOPCOLS, title: 'Menu Behaviour', sub: true, label: 'Shop items per row',
      desc: 'Reopen the shop to see it.' },
    { grp: 'Menus', key: 'partyshare', title: 'Menu Behaviour', sub: true, label: 'Party Copy/Paste Team Codes',
      desc: 'Copy also gets the team\'s Reunion code (on the clipboard). Paste opens Paste/Import: Paste puts this device\'s copied team in the slot, Import brings in a team by its code.' },
    { grp: 'Menus', key: 'homemusic', title: 'Menu Behaviour', sub: true, label: 'Music Box on Home',
      desc: 'A drop-up box in the bottom-right corner of Home: pick the song for Home and the menus that share it (or silence it).' },
    { grp: 'Menus', key: 'reuniontitle', title: 'Menu Behaviour', sub: true, label: 'Reunion signature on the title',
      desc: 'The red Reunion signature on the title screen.' },
    { grp: 'Menus', key: 'chocoboostall', title: 'Menu Behaviour', sub: true, label: 'Chocobo boosters on all chocobos',
      desc: 'Chocoboosters go on every chocobo at once.' },
    { grp: 'Menus', key: 'chococollectall', title: 'Menu Behaviour', sub: true, label: 'Chocobo items on one page',
      desc: 'The chocobo farm\'s collect window shows every item on one page.' },
    { grp: 'Menus', key: 'chocofarmbuttons', title: 'Menu Behaviour', sub: true, label: 'Chocobo farm Collect All / Expedite All',
      desc: 'Collect All and Expedite All buttons on the chocobo farm.' },
    { grp: 'Menus', key: 'fps', kind: 'pips', st: FPS, title: 'Display', label: 'Frame Rate',
      desc: 'Frames per second' }
  ];
  // 11-26 (owner): fixes with no menu row, always on (a saved "off" from the old menu is put back on at load)
  var FORCED = ['fastsave', 'guildtabs', 'homeloop', 'drawlist', 'makoheader', 'synthpages', 'exshadow', 'menuclean', 'bonustabs', 'lbkeep', 'maxdamage', 'gcskip', 'noticesnew', 'fastdl', 'noads'];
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
    { name: 'Battle', icon: 'img_ui_common_icon_battle_skip' },
    { name: 'Story', icon: 'img_ui_common_icon_news' },
    { name: 'Draws', icon: 'img_ui_common_icon_gift' },
    { name: 'Menus', icon: 'img_ui_common_icon_home_bg' }
  ];
  (function () { var j = readFeat(), on = FORCED.filter(function (k) { return j[k] === false; }); on.forEach(function (k) { writeFeat(k, true); }); if (on.length) mlog('fixes put back on: ' + on.join(', ')); })();
  var YELLOW = 'img_ui_common_btn_positive_yellow';
  function inGroup(it, g) { return it.grp === g; }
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
  var pres = null, page = null, want = false, ours = {}, switches = {}, swInner = {}, syncing = false, modsOn = false, leaveAt = 0, fitAt = 0, fixes = 0;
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
  // a row under the previous one's header: its own header hidden and everything below moved up by the header's height.
  // movers: parts placed by hand beside the content (a switch, or a stepper's widget) that move up with it.
  function subRow(t, movers) {
    var title = child(t, 'pfb_out_game_option_parts_section_title'), cont = child(t, 'pfb_out_game_option_parts_section_content');
    movers = (movers || [child(t, 'pfb_out_game_toggle_switch_button')]).filter(function (m) { return m; });
    if (!title || !cont || !movers.length) { mlog('sub row: parts missing'); return; }
    var cut = -F.getAP(cont, NULL)[1];
    var y0 = F.getLP(cont, NULL)[1];
    var h0 = rectH(t), h1 = h0 - cut;
    setH(comp(t, 'LayoutElement'), h1);
    var sd = F.getSD(t, NULL); F.setSD(t, [sd[0], sd[1] - cut], NULL);
    F.active(goOf(title), 0, NULL);
    var ap = F.getAP(cont, NULL); F.setAP(cont, [ap[0], ap[1] + cut], NULL);
    var dy = F.getLP(cont, NULL)[1] - y0;
    movers.forEach(function (m) { var lp = F.getLP(m, NULL); F.setLP(m, [lp[0], lp[1] + dy, lp[2]], NULL); });
    if (subLogs++ < 3) mlog('sub row: h ' + Math.round(h0) + ' -> ' + Math.round(rectH(t)) + ' (cut ' + cut + ', ' + movers.length + ' moved)');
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
  // 11-26 (owner): a sub row's switch sat ~15 px higher than a header row's (moved up by the header's height, which
  // overshot). Every switch is put at the first header row's offset from its own label's underline, as the game's rows.
  var LABB = 'pfb_out_game_option_parts_section_content/Content/pfb_out_game_title_label_b', swLogs = 0;
  function swParts(x) {
    var lab = child(x.t, LABB), sw = child(x.t, 'pfb_out_game_toggle_switch_button'); if (!x.sw || !lab || !sw) return null;
    var under = wTop(lab) - rectH(lab) * F.lossy(lab, NULL)[1], mid = wTop(sw) - rectH(sw) * F.lossy(sw, NULL)[1] / 2;
    return { sw: sw, under: under, mid: mid };
  }
  function alignSwitches(o) {
    var ref = null, out = [];
    o.list.forEach(function (x) { if (ref === null && !x.it.sub) { var q = swParts(x); if (q) ref = q.mid - q.under; } });
    if (ref === null) { if (swLogs++ < 3) mlog('switch align: no header row with a switch here'); return; }
    o.list.forEach(function (x) {
      if (!x.it.sub) return; var q = swParts(x); if (!q) return;
      var dy = (q.under + ref) - q.mid; if (Math.abs(dy) < 0.01) return;
      var sy = F.lossy(x.t, NULL)[1], lp = F.getLP(q.sw, NULL); F.setLP(q.sw, [lp[0], lp[1] + dy / sy, lp[2]], NULL);
      out.push(x.it.key + ' ' + (dy / sy).toFixed(1));
    });
    if (swLogs++ < 6) mlog('switch align: ref ' + (ref / F.lossy(o.list[0].t, NULL)[1]).toFixed(1) + 'cu; moved ' + out.join(', '));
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
    try { alignSwitches(o); } catch (e) { mlog('switch align: ' + e); }
    // 11-26 (owner: a big empty space under Frame Rate): the LAST row has no next row to even against - a pips row (the
    // tall quality section, its toggles moved up beside the description) keeps its full height. It gets the bottom
    // margin an ordinary row has under its description.
    try {
      var lastX = o.list[o.list.length - 1];
      if (lastX && lastX.bottom) {
        var plain = null; o.list.forEach(function (x) { if (!plain && !x.bottom && x.it.kind !== 'stepper' && child(x.t, DESC)) plain = x; });
        var rowBot = function (t) { return wTop(t) - rectH(t) * F.lossy(t, NULL)[1]; };
        var sy0 = F.lossy(lastX.t, NULL)[1];
        var margin = plain ? (descBottom(child(plain.t, DESC)) - rowBot(plain.t)) / F.lossy(plain.t, NULL)[1] : refGap;
        var extra = (descBottom(lastX.bottom) - rowBot(lastX.t)) / sy0 - margin;
        if (extra > 1) { ch.push({ t: lastX.t, h: rectH(lastX.t) - extra, gap: extra, k: lastX.it.key + ' (last, bottom)' }); }
      }
    } catch (e) { mlog('last row: ' + e); }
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
        try { var mp = makePips(pg, it); if (mp) { if (it.sub) try { subRow(mp.t, [mp.bottom]); } catch (e) { mlog('sub pips ' + it.key + ': ' + e); }   // 11-26: Shop items per row, under Menu Behaviour
          list.push({ t: mp.t, go: goOf(mp.t), sw: null, it: it, bottom: mp.bottom }); } }
        catch (e) { mlog('pips ' + it.key + ': ' + (e.stack || e)); }
        return;
      }
      if (it.kind === 'stepper') {
        try { var ms = makeStepper(pg, it); if (ms) { setText(child(ms.t, TITLE), it.title); if (it.sub) try { subRow(ms.t, [child(ms.t, 'pfb_out_game_parts_numeric_stepper'), ms.al.mute]); } catch (e) { mlog('sub stepper ' + it.key + ': ' + e); } setText(child(ms.t, NAME), it.label); setText(child(ms.t, DESC), it.desc); list.push({ t: ms.t, go: goOf(ms.t), sw: null, it: it, al: ms.al }); } }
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
        if (sw) { switches[sw.toString()] = it.key;
          // the flip-save hook is on the inner ToggleButton.SetState (a[0]=inner), so key by sw+0x18 too
          try { var inner = sw.add(0x18).readPointer(); if (!inner.isNull()) swInner[inner.toString()] = it.key; } catch (e) {} }
        else mlog('row ' + it.key + ': no switch');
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
      try { var S = this.it.st, c = S.min + TG.cur(this.g, NULL); if (S.apply) { S.apply(c); mlog('pips: ' + this.it.key + ' -> ' + S.fmt(c)); return; } var v = S.save(c); if (readFeat()[this.it.key] !== v) writeFeat(this.it.key, v); } catch (e) { mlog('pips save: ' + e); }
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
      want = false; modsOn = false; win = null; titled = false; titleAt = 0; pres = null; page = null; ours = {}; switches = {}; swInner = {}; steppers = {}; pipGroups = {}; volTpl = null; grown = null; leaveAt = 0; fitAt = 0; lateAt = 0; lateSt = null; } });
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

  // switch flips -> flag store.
  // The onValueChanged lambda SwitchButton.<Start>b__22_0 (0x8f63e4) is an 8-byte thunk (ungraftable under
  // TXM: its 12-byte stub would clobber the adjacent TintButton.get_NormalColor), and SwitchButton.SetState
  // (0x8f6050) is a reloc-unsafe forwarder. Both are dead ends. We hook the INNER ToggleButton.SetState
  // (0x8edecc) instead - SwitchButton wraps a ToggleButton at field_0x18, and SwitchButton.SetState tail-calls
  // ToggleButton.SetState(inner, state, animate, _) - which has a clean prologue (grafts cleanly) and fires
  // ONLY when the value is actually set: a user tap, or our own syncing-wrapped swState. It does NOT fire on
  // the entrance/visual animation (that's PlayAnimation), so it can't clobber saved state the way a
  // PlayAnimation hook did. a[0] is the inner ToggleButton (-> swInner map, keyed by sw+0x18), a[1] = new bool.
  HOOK.attach(base.add(0x8edecc), { onEnter: function (a) {
    var k = swInner[a[0].toString()]; if (!k || !modsOn || syncing) return;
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
  var menuV = null, menuGroup = null, menuBtns = {}, menuTap = null, menuTapAt = 0, menuTry = 0, menuLogs = 0, yLogs = 0, yellow = null;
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
    // first again (11-26, owner: Reunion PC moved its Mods buttons back to the top). 11-17 to 11-26 it was last: at the
    // top it had pushed the starter-quest guide's Wallpaper button below the locked scroll.
    F.setSib(gt, 0, NULL);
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
      // looked up fresh every time (~3 ms): a sprite kept from an earlier Menu can be freed by a scene change (after a
      // draw) without our pointer knowing - 11-26 the buttons came back blue with an access violation in setSprite
      {
        yellow = null; var t0 = Date.now(), all = arrList(F.findAll(ty('UnityEngine.Sprite, UnityEngine.CoreModule'), NULL));
        for (var q = 0; q < all.length && !yellow; q++) if (nm(all[q]) === YELLOW) yellow = all[q];
        if (!yellow || yLogs++ < 2) mlog('menu: yellow button ' + (yellow ? 'found' : 'NOT loaded') + ' in ' + (Date.now() - t0) + ' ms (' + all.length + ' sprites); icons ' + Object.keys(icons).join(', '));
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
