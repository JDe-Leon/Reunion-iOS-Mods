// 12-01: taken as-is from the iOS server update (816cf1ce8b04, Jabro's tools/phone-port.py build on our bridge) so our
// bundle carries it too. Turn it off for a test with "modsoff": ["ffec-storysynopsis-logic"] in ffec-features.json.
// ---- ffec-story-synopsis (iOS, built from mods/story-synopsis.js by tools/phone-port.py, on Nyx's iOS bridge)
// ffec-story-synopsis: a chapter-synopsis panel in the empty bottom-left of the Story / Crossover / Event Stories
// screen. The game leaves that corner blank; this draws the selected chapter's number + name and a short synopsis
// we wrote (ffec-story-synopsis.json, keyed by m_story_chapter id — there is no official per-chapter synopsis in the
// data, the episode "synopsis" fields are placeholders, and the actual story is in ADV scene bundles). Built on
// StorySelectScreenPresenter's own ScreenCanvas with a TextMeshPro block in the game font, drawn above the map but
// behind the screen menus; follows the selected chapter via _selectChapterInfo. ON unless "storysynopsis": false in
// ffec-features.json. Logged as [story-syn]. Also slows the animated map background (calmBg + timeline hook, "storybgspeed") and speeds up the screen's black
// fades (timeline hook, "storyfadespeed").
(function () {
  if (globalThis.__ffecStorySyn) return;
  globalThis.__ffecStorySyn = true;
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var GD = getenv('HOME') + '/Documents/ffec';
  var RD = globalThis.__ffecRd || (globalThis.__ffecRd = (function () { var c = {}; function ld(p) { var o = c[p] || (c[p] = {}); try { o.t = File.readAllText(p); o.e = null; } catch (e) { o.t = null; o.e = e; } return o; } setInterval(function () { for (var p in c) ld(p); }, 2000); var rd = function (p) { var o = c[p] || ld(p); if (o.e) throw o.e; return o.t; }; rd.forget = function (p) { delete c[p]; }; return rd; })());   // 11-30: one shared, cached read of ffec-features.json / hosts for every mod (refreshed every 2 s on the JS thread), so no game-thread hook reads a file
  var DIR = GD + "/ffec-mods", FF = GD + "/ffec-features.json", LG = GD.replace(/\/ffec$/, "") + "/Reunion-log.txt";
  var nlog = 0;
  function clog(s) { if (nlog++ > 400) return; try { var f = new File(LG, "a"); f.write(new Date().toISOString().substr(11, 12) + " [story-syn] " + s + "\n"); f.close(); } catch (e) {} }
  // 11-30 (lag): read the features file at most once every 2 s, not on every 200 ms tick on the game thread
  var onSyn = true, synAt = 0;
  function enabled() { var t = Date.now(); if (t - synAt < 2000) return onSyn; synAt = t; try { onSyn = JSON.parse(RD(FF).replace(/^\uFEFF/, "")).storysynopsis !== false; } catch (e) { onSyn = true; } return onSyn; }

  // the synopses (m_story_chapter id -> text), written for Reunion (not official Square text). Inlined so the mod is a
  // single self-contained .js (the release pipeline serves only *.js). Titles 1-7 are the main stories; 800+/900+ are
  // Event/Crossover chapters (id = base + k). There is no official per-chapter synopsis in the data.
  var SYN = {
    "101": "Cloud, a mercenary and former SOLDIER, joins the eco-terrorist group AVALANCHE to bomb a Shinra mako reactor draining the planet's life. In the slums below he meets Aerith, a flower girl pursued by the Turks, and the raid on Reactor 5 draws Shinra's full attention.",
    "102": "Searching for Aerith through Wall Market, Cloud tangles with the crime lord Don Corneo to reach Tifa and uncovers Shinra's plan to drop the Sector 7 plate on the slums. AVALANCHE fights to hold the pillar, but the plate falls and their home is destroyed.",
    "103": "Grieving Sector 7, the group infiltrates Shinra HQ to rescue Aerith and learn the truth about the Ancients and the specimen Jenova. President Shinra is murdered by a returned Sephiroth, and the survivors flee Midgar as Rufus takes power.",
    "104": "On the road at last, Cloud recounts the Nibelheim of his memory: arriving home beside the hero Sephiroth to investigate a failing reactor. The discovery of the Jenova Project and Shinra's experiments sets Sephiroth on the path to madness.",
    "105": "The party crosses into the wider world chasing Sephiroth's trail, picking up the ninja Yuffie along the way. The hunt leads to the fortress city of Junon, where they slip through Rufus's grand welcoming ceremony.",
    "106": "A tense voyage brings the group to Costa del Sol and the mining town of Corel, Barret's ruined hometown. At the Gold Saucer a framed murder lands them in the desert prison, where Barret confronts his old friend Dyne and his own past.",
    "107": "The trail passes through Gongaga and up to Cosmo Canyon, Red XIII's home and the heart of Planet study. Around the sages' bonfire the party learns the Planet's plight, and at Shinra Manor they find Sephiroth's lair and the word 'Reunion.'",
    "108": "In Rocket Town the dreamer Cid joins the chase as the group borrows the Tiny Bronco. Settling scores in Wutai with Yuffie and winning the Keystone at the Gold Saucer arena opens the way to the Temple of the Ancients.",
    "109": "Inside the Temple of the Ancients the party learns the secret of the Black Materia and the Ancients' final will. Sephiroth's reach grows, and in the Forgotten Capital the group suffers a painful, irreversible loss that hardens Cloud's resolve.",
    "110": "Through Icicle Inn and the Great Glacier the party reaches the Northern Crater, where Sephiroth lays bare the lie in Cloud's memories. As WEAPON awakens and AVALANCHE falls, the world tips toward catastrophe.",
    "111": "With Cloud lost, Tifa holds the group together and leads the fight back against Shinra. Racing for the Huge Materia at Corel and Fort Condor, the party pieces together the real truth of Cloud's past and the Planet's roar warns of the end.",
    "112": "The battle for the planet turns on the Huge Materia and the ultimate White Magic, Holy. As Diamond WEAPON marches on Midgar and Shinra collapses into chaos, the group stakes everything on stopping the doomsday weapons.",
    "113": "Resolved for the final showdown, each member settles their own unfinished business before descending into the depths of the Planet. There, at the Lifestream's heart, they face Sephiroth reborn for the fate of the world.",
    "201": "As the Wutai War winds down, Zack chases his dream of becoming a First Class SOLDIER while a mass desertion rocks Shinra's ranks. Operation Tamblin tests the young SOLDIER and hints at the mystery of the Genesis copies.",
    "202": "Dispatched to Genesis's home of Banora, Zack follows his mentor Angeal into a town turning strange. Sephiroth's quiet intent and a factory full of monsters deepen the rift inside SOLDIER.",
    "203": "Promoted against his wishes, Zack works through a First Class SOLDIER's duties as Genesis copies attack the Shinra Building. Chasing the truth behind Project G, he closes in on the secret of the angels' wings.",
    "204": "Between missions Zack meets Aerith at the fallen church and finds a life in the Sector 5 slums. A simple romance blooms even as the Buster Sword's duty keeps pulling him back into danger.",
    "205": "Communications go dark in the snowy mountains as the department's future hangs on Lazard's choices. A mysterious email and a snowbound battle lead Zack to Genesis's hidden base and the monster's fate.",
    "206": "Shinra falls into chaos as Hollander is hunted across Junon and the flower girl's wagon offers a brief peace. The trail returns to the Nibel reactor, where Jenova and a burning Sephiroth reveal the root of it all.",
    "207": "On the run and marked by the experiments, Zack awakens to what he has become. A quiet homecoming to Gongaga, the final verse of LOVELESS, and a promise among comrades carry the story toward its close.",
    "208": "In the War of the Beasts, Zack and Cloud make their long escape toward Midgar. A gift of the goddess and dreams of Banora's dumbapples light the road to Zack's legend.",
    "301": "Team Glenn, an experimental P0-class SOLDIER unit, is sent to survey the remote Rhadore Archipelago for Shinra. A mysterious orchard and a boy on the island hint that the mission is more than a simple expedition.",
    "302": "Rosen's sense of duty drives the squad along the Rhadoran coast, where prized chimneys and white-smoke signals mark a proud island culture. Quiet moments with the boy sit against a growing anomaly at the orchard.",
    "303": "Crossing to an unfamiliar, hostile island, Team Glenn is blindsided and forced to establish a forward camp. Securing the candidate site turns the survey into a fight for a foothold.",
    "304": "The Rhadoran strike back amid ruins of certain death as four of Shinra's SOLDIERs are hunted by relentless pursuers. A desperate escape depends on help from above.",
    "305": "A new leader rises as the hidden origins of the 'hero' come to light. A deceptive ploy and an unprecedented weapon tear at the world Team Glenn thought they knew.",
    "306": "With an uneasy peace secured, the squad searches for their lost leader through the Planet's memories. What the land bears and a trembling heart draw them toward an inseparable bond.",
    "307": "A mana torrent sets the island raging as the boy and the hero meet at last. The leader's resolve and the lone Rhadoran's deadly blade decide the island's fate.",
    "308": "Years later, on the side of justice, the passing of time catches up with discarded Shinra troops. A true hero's spirit shows what Sephiroth once was.",
    "401": "In Wutai's forbidden land, two SOLDIERs investigate the disappearances tied to a legendary blade. An unknown presence and a shinobi's shadow turn a routine creed into a tragic portent.",
    "402": "Robio's hidden truths surface as the mission presses deeper toward the cave. Preparations, forbidden paths, and the sound of a distant bell reveal an unknown power stirring beneath Wutai.",
    "403": "The arduous path to the blade winds through scorched memories of Igara and the trials of the Five Warriors. Clashing thoughts and a final seal stand between the SOLDIERs and the Great Da-chao.",
    "404": "Masamune's ultimate trial pits the squad against hidden battles and a young leader's grief. In the abandoned palace gardens, a cruel reality forces a hard choice.",
    "405": "The supreme trial unfolds in the crimson corridors of Igara Sei Palace, where Angeal's and Sephiroth's views diverge. Free from easy answers, each must choose for the sake of the hero.",
    "406": "The Masamune, a sword that should not exist, comes to light at the Scarlet Pavilion of Igara. The hero's choice and triumph close the trial, with shadows of the past waiting in the extras.",
    "501": "Two years after Meteor, a geostigma plague spreads and three silver-haired visitors seek their 'mother.' Cloud is drawn back into battle across Edge and the church as a new crisis — and an old enemy — resurface.",
    "601": "A crisis arises as Deepground emerges from the shadows of a ruined Midgar. Vincent Valentine is pulled back into conflict by memories of Lucrecia, the Protomateria, and the sins of the past.",
    "602": "Breaking the chains of Deepground, the fight moves to the sky and the assault on Midgar's central complex. As chaos stirs within Vincent, Nero the Sable blocks the path to the light.",
    "603": "Chaos collides as Weiss awakens and Omega manifests over the dying Planet. A wish across time pits Vincent's inner darkness against the end of the world.",
    "701": "The Turks move in the shadows as Shinra's secret war begins. A nameless trooper dreams of more amid clashes over secrets and light cloaked in darkness on the snowfields.",
    "702": "A Turks offensive sweeps from a turbulent Junon to a snowbound village calamity. Lingering conscience and crossing fates pull the agents toward an underground boundary where chaos bares its fangs.",
    "703": "The Turks tighten their encirclement as life-stealing materia and the ultimate balance force a reckoning. Facing the end, each fights their own battle to deliver the Planet's salvation at daybreak.",
    "801": "A summer side story at Costa del Sol. Zack's beach day is interrupted when a tonberry-possessed watermelon panics the shore; he beats it, but it escapes through a Portal materia. Aerith realizes it is harmless — it only wants to throw a watermelon-bashing festival.",
    "802": "A First Soldier-era Halloween tale. After Glenn's team clears Rhadoran troops at the Logues Ruins, a portal pulls Glenn into a dark, time-warped Nibelheim mid-harvest festival; Sephiroth follows, and a boy transforms into the leader of the Dark Army.",
    "803": "A FINAL FANTASY IX crossover. The lifestream bridges worlds, pulling Cloud, Tifa, Aerith, Lucia, and Sephiroth into a fog-shrouded realm; a voice warns they cannot return until they set things right. Cast as the FFIX party, they battle the Black Waltzes aboard a ship.",
    "804": "A Christmas side story in a festive alternate Sector 7 slums. AVALANCHE gathers presents for the residents — Barret short one for Marlene — until a Gingerbread Cactuar ambushes them and makes off with the gifts, which they must recover to save the holiday.",
    "805": "A New Year tale in a festive alternate Wutai. Cloud's party is drawn in after leaving Kalm, where Yuffie plays ambassador and emcee — while trying to rob everyone of their materia. She headlines the event as its boss.",
    "806": "A Valentine's side story in a festive alternate Seventh Heaven. Tifa, Aerith, Red XIII and Yuffie set out to bake treats for Cloud; the warm beat comes when Tifa admits she started a rumor just to see him smile.",
    "807": "A half-anniversary story. The Turks investigate knights on ghostly chariots after the Mythril Mines incident; Sephiroth, Glenn, Zack and Cloud are flung across three eras to fight the spectral Knights of Judgment — holograms conjured by a mechanical ghost inside the Project Zero VR System.",
    "808": "A springtime Easter side story — a festive tea party built around decorated eggs, leading into an egg-hunt showdown with the bunny-tonberry Bunberry.",
    "809": "A Spring Break side story in an alternate Corel Desert. After a Gold Saucer visit, a portal drops the party into an endless desert where they rescue a collapsed Dio; he enlists them to find a site for a new botanical garden, so they gather hardy seeds — only for a stray cat to scatter them.",
    "810": "A summer side story at an alternate Costa del Sol. Arriving for the beach festival's fireworks competition, the party backs rival apprentice pyrotechnicians — siblings Hana and Tamaya — splitting into two teams to hunt monsters for the flashiest fireworks ingredients.",
    "811": "The sequel to the summer fireworks event. The sibling fireworks-makers feud again — now over whose show got doused — and celebratory cactuars demand a display of their own. It ends with Cloud choosing who to watch the fireworks with, Tifa's path recalling Nibelheim.",
    "812": "The 1st-anniversary story. A white Bahamut turns its wrath on Cloud's party until an Ancient saves them, sending them into the distant past. There they meet the Cetra Chakiya of the Dragonmaster's Band and learn how Bahamut's rage split off a rampaging incarnation, Alba.",
    "813": "A New Year tale in a festive alternate Wutai. Aerith, Tifa and Vincent slip through a portal into a Wutai overrun by mochi-stealing scorpion mechs; as Shinra's Palmer trades weapons for mochi and Corneo turns the machines on him, Yuffie leads the effort to recover it and save the celebration.",
    "814": "The 1.5-year anniversary story, Odin: Vanquisher of Souls. Young Sephiroth, Angeal and Vincent search Nibelheim for a missing Tifa and square off against Odin, the summon that guards the gate to the Land of the Dead.",
    "815": "A high-school AU that began as an April Fools' gag. As a student teacher at Midgar Seventh High under the stern Mr. B, you navigate teen drama: delinquent Cloud wants to be Brawler: First Class, Zack holds that title, Aerith leads Team Cetra, and the school feuds with rival Shinra Private Academy.",
    "816": "A summer side story from a tale Bugenhagen told Red XIII. Boarding the legendary Pirate King's ship to break three seals, the party is offered the combined power of Leviathan and Bahamut and a golden crown — but turns down the title and returns to Costa del Sol, leaving the treasure for a future quest.",
    "817": "A First Soldier side story set early in Crisis Core's timeline. After leaving the military, Glenn, Lucia and Matt turn against Shinra; Glenn rallies anti-Shinra forces to defend Wutai, leading to a clash with Rufus Shinra and their former comrade Sephiroth.",
    "818": "A New Year tale. An over-eager Yuffie drags Cloud and Barret into the hunt for the fabled Stallion of Good Fortune, which she has never managed to catch; at the ceremonial grounds they chase the 'grand power' promised to the winner, with Yuffie fetching fortune wine to lure it out.",
    "819": "A half-anniversary story set in an unwritten future. To seize godhood over the Planet, Sephiroth unleashes his own creation, Ultima Weapon Majeure, to erase every reality in existence; Aerith sets out to find a story that can stop him.",
    "820": "A harder rerun of the Beach Festival summer side story — Zack, the runaway tonberry-watermelon, and the seaside festival return with tougher foes.",
    "901": "A FINAL FANTASY VII REBIRTH crossover. A retelling of the Nibelheim tragedy from Cloud's account five years past: he and Sephiroth climb Mount Nibel to the reactor, where Sephiroth learns the truth of his origins and sets the town ablaze.",
    "902": "A Monster Hunter crossover. In the simudeck, Zack meets talking Palico cats pulled through a portal; when the wyvern Rathalos attacks out of the skies over Midgar, he brings one down in a themed hunt.",
    "903": "A harder rerun of the FINAL FANTASY IX 'A Resonant Waltz' crossover — the fog-bound world and the Black Waltz battle return with tougher foes.",
    "904": "A FINAL FANTASY VI crossover. The party stumbles into FFVI's world and is drawn into battle with the mad mage Kefka, splitting up to cut off Imperial Magitek troops racing to a frozen esper — which repels Kefka with a blinding light.",
    "905": "A FINAL FANTASY VII REBIRTH crossover, LOVELESS - Behind the Scenes, themed on the play LOVELESS for another taste of Rebirth.",
    "906": "A harder, condensed rerun of the FINAL FANTASY VI Kefka crossover.",
    "907": "A DRAGON QUEST crossover. Cloud and Aerith are pulled into DQ's world to rescue a kidnapped princess — Cloud as the hero Erdrick, Aerith as the princess — battling King Slime and his kin.",
    "908": "A FINAL FANTASY XIII crossover. A mysterious swordswoman, Lightning, attacks Cloud, Aerith, and Tifa and speaks of fal'Cie; Aerith feels she has met her before, in a wholly original scenario.",
    "909": "A harder rerun of the FINAL FANTASY XIII 'Flash of Destiny' crossover."
  };
  clog("loaded " + Object.keys(SYN).length + " synopses (inlined)");

  var I = globalThis.Il2Cpp;
  if (!I) { clog("NOT installed: no Il2Cpp bridge"); return; }

  // method by name, resolving explicit interface getters (short name, then the fully-qualified name)
  function call(o, names) {
    for (var i = 0; i < names.length; i++) { var m = o.class.tryMethod(names[i]); if (m) return m.bind(o).invoke(); }
    throw new Error("no " + names[0] + " on " + o.class.name);
  }

  I.perform(function () {
    try {
      var core = I.domain.assembly("UnityEngine.CoreModule").image;
      var GOK = core.class("UnityEngine.GameObject"), RTK = core.class("UnityEngine.RectTransform"), UOBJ = core.class("UnityEngine.Object");
      var CVK = I.domain.assembly("UnityEngine.UIModule").image.class("UnityEngine.Canvas");
      var UIK = I.domain.assembly("UnityEngine.UI").image, IMG = UIK.class("UnityEngine.UI.Image");
      var TMPK = I.domain.assembly("Unity.TextMeshPro").image.class("TMPro.TextMeshProUGUI");
      var img = I.domain.assembly("Assembly-CSharp").image;
      var SP = img.class("Command.OutGame.Story.StorySelectScreenPresenter");
      var OPI = new NativeFunction(UOBJ.method("op_Implicit", 1).virtualAddress, "bool", ["pointer", "pointer"]);
      var INST = UOBJ.methods.filter(function (m) { return m.name === "Instantiate" && !m.isGeneric && m.parameterCount === 2 && m.parameters[1].type.name === "UnityEngine.Transform"; })[0];

      var MATK = core.class("UnityEngine.Material"), thinMats = {}, NULL = ptr(0);
      var alive = function (o) {
        try {
          if (!o || o.handle.isNull()) return false;
          var k = o.handle.readPointer();
          if (!o.__k) o.__k = k; else if (!k.equals(o.__k)) return false;
          return !!OPI(o.handle, NULL);
        } catch (e) { return false; }
      };
      var nameOf = function (o) { try { return o.method("get_name").invoke().content || ""; } catch (e) { return ""; } };
      var kidsOf = function (go, k) { return go.method("GetComponentsInChildren").overload("System.Type", "System.Boolean").invoke(k.type.object, true); };
      var v2 = function (rt, getter, setter, x, y) { var v = rt.method(getter).invoke(); v.field("x").value = x; v.field("y").value = y; rt.method(setter).invoke(v); };
      var mkGo = function (name, parent) {
        var g = GOK.alloc(); g.method(".ctor", 1).invoke(I.string(name));
        g.method("AddComponent").overload("System.Type").invoke(RTK.type.object);
        try { g.method("set_layer").invoke(parent.method("get_gameObject").invoke().method("get_layer").invoke()); } catch (e) {}
        g.method("get_transform").invoke().method("SetParent").overload("UnityEngine.Transform", "System.Boolean").invoke(parent, false);
        return g;
      };
      var colorOf = function (g, r, gg, b, a) { var c = g.method("get_color").invoke(); c.field("r").value = r; c.field("g").value = gg; c.field("b").value = b; c.field("a").value = a; g.method("set_color").invoke(c); };

      // ---- the panel: a dark strip bottom-left of the screen canvas, with a TMP text block
      var sp = null, panel = null, label = null, lastCid = "", builtErrs = 0;

      // the canvas to parent under: the presenter's own ScreenCanvas child, else the first Canvas in its children
      var canvasOf = function (p) {
        try {
          var go = p.method("get_gameObject").invoke(), tr = go.method("get_transform").invoke();
          for (var c = 0, n = tr.method("get_childCount").invoke(); c < n; c++) {
            var k = tr.method("GetChild", 1).invoke(c); if (nameOf(k) === "ScreenCanvas") return k;
          }
          var cvs = kidsOf(go, CVK); if (cvs.length) return cvs.get(0).method("get_transform").invoke();
        } catch (e) { clog("! canvas: " + e); }
        return null;
      };
      // a game-font TMP to copy font + material from
      var fontFrom = function (p) {
        try { var ts = kidsOf(p.method("get_gameObject").invoke(), TMPK); if (ts.length) return ts.get(0); } catch (e) {}
        return null;
      };

      var build = function (p) {
        var parent = canvasOf(p); if (!parent) return;
        var src = fontFrom(p);
        // size everything off the canvas so it scales with resolution; clear the left nav rail
        var cw = 1920, ch = 1080;
        try { var rc = parent.method("get_rect").invoke(); cw = Number(rc.field("m_Width").value) || cw; ch = Number(rc.field("m_Height").value) || ch; } catch (e) {}
        var left = cw * 0.105, bottom = ch * 0.07, pw = cw * 0.40, ph = ch * 0.255;   // left edge past the nav rail
        panel = mkGo("ffec-story-synopsis", parent);
        var prt = panel.method("get_transform").invoke();
        v2(prt, "get_anchorMin", "set_anchorMin", 0, 0); v2(prt, "get_anchorMax", "set_anchorMax", 0, 0); v2(prt, "get_pivot", "set_pivot", 0, 0);
        v2(prt, "get_sizeDelta", "set_sizeDelta", pw, ph);
        v2(prt, "get_anchoredPosition", "set_anchoredPosition", left, bottom);
        try { var ls = prt.method("get_localScale").invoke(); ls.field("x").value = 1; ls.field("y").value = 1; ls.field("z").value = 1; prt.method("set_localScale").invoke(ls); } catch (e) {}
        // a solid dark backdrop so the text reads over the map art
        try { var bg = panel.method("AddComponent").overload("System.Type").invoke(IMG.type.object); colorOf(bg, 0.02, 0.04, 0.08, 0.86); bg.method("set_raycastTarget").invoke(false); } catch (e) { clog("! backdrop: " + e); }
        // a thin accent bar down the left edge (the game's blue), to frame it as a panel
        try {
          var acc = mkGo("accent", prt), art = acc.method("get_transform").invoke();
          v2(art, "get_anchorMin", "set_anchorMin", 0, 0); v2(art, "get_anchorMax", "set_anchorMax", 0, 1); v2(art, "get_pivot", "set_pivot", 0, 0.5);
          v2(art, "get_sizeDelta", "set_sizeDelta", Math.max(4, cw * 0.003), 0); v2(art, "get_anchoredPosition", "set_anchoredPosition", 0, 0);
          var ai = acc.method("AddComponent").overload("System.Type").invoke(IMG.type.object); colorOf(ai, 0.30, 0.66, 1.0, 0.95); ai.method("set_raycastTarget").invoke(false);
        } catch (e) { clog("! accent: " + e); }
        // the text, inset from the panel edges
        var pad = cw * 0.016;
        var tg = mkGo("text", prt), trt = tg.method("get_transform").invoke();
        v2(trt, "get_anchorMin", "set_anchorMin", 0, 0); v2(trt, "get_anchorMax", "set_anchorMax", 1, 1);
        v2(trt, "get_offsetMin", "set_offsetMin", pad, pad * 0.8); v2(trt, "get_offsetMax", "set_offsetMax", -pad, -pad * 0.8);
        label = tg.method("AddComponent").overload("System.Type").invoke(TMPK.type.object);
        try { if (src) { label.method("set_font").invoke(src.method("get_font").invoke()); label.method("set_fontSharedMaterial").invoke(src.method("get_fontSharedMaterial").invoke()); } } catch (e) {}
        try { label.method("set_fontSize").invoke(cw * 0.0115); label.method("set_fontSizeMin").invoke(cw * 0.0075); label.method("set_fontSizeMax").invoke(cw * 0.0115); label.method("set_enableAutoSizing").invoke(true); } catch (e) {}
        try { label.method("set_enableWordWrapping").invoke(true); } catch (e) {}
        try { label.method("set_alignment").invoke(257); } catch (e) {}   // 257 = TMP TextAlignmentOptions.TopLeft
        try { label.method("set_raycastTarget").invoke(false); } catch (e) {}
        try { label.method("set_lineSpacing").invoke(2); } catch (e) {}
        try { colorOf(label, 1, 1, 1, 1); } catch (e) {}
        // render crisp like the rest of the UI: normal weight, full white, no FaceDilate (negative dilate erodes the
        // SDF edge and makes the text look soft/broken; positive would fatten it). The game font IS heavy, but matching
        // the menu's own weight reads far better than a thinned, washed-out panel.
        try { label.method("set_fontStyle").invoke(0); } catch (e) {}   // 0 = FontStyles.Normal (no bold/italic)
        // 11-30 leak fix: get_fontMaterial made a new material copy on every Story-screen visit (never freed). One shared
        // copy per font material, held by a GC handle, made once.
        try {
          var sm0 = label.method("get_fontSharedMaterial").invoke(), mk = sm0.handle.toString(), me = thinMats[mk];
          if (!me || !OPI(me.m.handle, NULL)) {
            if (me) { try { me.h.free(); } catch (x) {} }
            var tm = MATK.alloc(), th = tm.ref(true);
            tm.method(".ctor").overload("UnityEngine.Material").invoke(sm0);
            tm.method("SetFloat").overload("System.String", "System.Single").invoke(I.string("_FaceDilate"), 0.0);
            me = thinMats[mk] = { m: tm, h: th, s: sm0.ref(true) };
          }
          label.method("set_fontSharedMaterial").invoke(me.m);
        } catch (e) { clog("! thin: " + e); }
        alive(panel);
        // draw behind the screen's UI (chapter dropdown, section panel) but ABOVE the map background: insert the panel
        // just before the UI container ("ScreenRoot"), after the background ("BgFullScreenRoot")
        try {
          var kids = [], tgt = -1;
          for (var i = 0, n = parent.method("get_childCount").invoke(); i < n; i++) {
            var nm = nameOf(parent.method("GetChild", 1).invoke(i)); kids.push(nm);
            if (tgt < 0 && (nm === "ScreenRoot" || nm === "ScreenCanvas")) tgt = i;
          }
          clog("canvas children: " + kids.join(", "));
          if (tgt >= 0) { prt.method("SetSiblingIndex").invoke(tgt); clog("panel placed before UI at index " + tgt); }
          else clog("UI container not found; panel left on top");
        } catch (e) { clog("! z-order: " + e); }
        clog("panel built on " + nameOf(parent) + " canvas " + cw.toFixed(0) + "x" + ch.toFixed(0) + (src ? ", font copied" : ", no font"));
      };

      var textFor = function (chap) {
        try {
          var cid = String(Number(call(chap, ["get_StoryChapterId", "Command.Work.IStoryChapterInfo.get_StoryChapterId"])));
          var body = SYN[cid]; if (!body) return { cid: cid, txt: "" };
          var ordv = call(chap, ["get_OrderNo", "Command.Work.IStoryChapterInfo.get_OrderNo"]);
          var nmv = call(chap, ["get_StoryChapterName", "Command.Work.IStoryChapterInfo.get_StoryChapterName"]);
          var ord = Number(ordv), nm = (nmv && !nmv.isNull()) ? (nmv.content || "") : "";
          var head = "Chapter " + ord + (nm ? "   " + nm : "");
          return { cid: cid, txt: head + "\n<size=90%>" + body + "</size>" };
        } catch (e) { if (builtErrs++ < 5) clog("! textFor: " + e); return { cid: "", txt: "" }; }
      };

      // ---- calm map background (11-29, owner: the moving map behind Story / Event Stories is too flashy). Slows every
      // Animator under the canvas's "BgFullScreenRoot" to "storybgspeed" (ffec-features.json; default 0.25, 0 = still,
      // 1 = as the game ships). Re-checked every 2 s so animators the screen turns on later are slowed too. Lists the
      // background's component types once per screen in the log, so a shader/particle-driven effect is visible if any.
      var ANK = null; try { ANK = I.domain.assembly("UnityEngine.AnimationModule").image.class("UnityEngine.Animator"); } catch (e) { clog("! no Animator class: " + e); }
      var CMPK = core.class("UnityEngine.Component");
      var bgAt = 0, bgListed = null;
      var bgSpeed = function () {
        try { var v = JSON.parse(RD(FF).replace(/^﻿/, "")).storybgspeed; if (typeof v === "number" && v >= 0) return v; } catch (e) {}
        return 0.25;
      };
      var calmBg = function (p) {
        if (!ANK || Date.now() - bgAt < 2000) return; bgAt = Date.now();
        var cv = canvasOf(p); if (!cv) return;
        var bg = null;
        for (var i = 0, n = cv.method("get_childCount").invoke(); i < n; i++) { var k = cv.method("GetChild", 1).invoke(i); if (nameOf(k) === "BgFullScreenRoot") { bg = k; break; } }
        if (!bg) return;
        var go = bg.method("get_gameObject").invoke(), want = bgSpeed(), changed = 0;
        var ans = kidsOf(go, ANK);
        for (var j = 0; j < ans.length; j++) {
          var a = ans.get(j);
          try { if (Math.abs(a.method("get_speed").invoke() - want) > 0.001) { a.method("set_speed").invoke(want); changed++; } } catch (e) {}
        }
        if (bgListed !== p.handle.toString()) {
          bgListed = p.handle.toString();
          try {
            var seen = {}, cs = kidsOf(go, CMPK);
            for (var c = 0; c < cs.length; c++) { var nm = cs.get(c).class.name; seen[nm] = (seen[nm] || 0) + 1; }
            clog("bg components: " + Object.keys(seen).map(function (x) { return x + "x" + seen[x]; }).join(", "));
          } catch (e) { clog("! bg list: " + e); }
          clog("bg animators: " + ans.length + ", speed " + want);
        } else if (changed) clog("bg animators slowed: " + changed);
      };

      // ---- Timeline speeds (11-29). The map (pfb_out_game_story_map_*) and the screen's black fades (FadeObject /
      // PartyFade / Fade) are Unity Timelines (PlayableDirector), which menuspeed and Animator.speed don't reach. After
      // the game starts one, set its graph's root playable speed: the map to "storybgspeed" (default 0.25), the fades to
      // "storyfadespeed" (default 3; 1 = as the game ships) - only while the Story / Event Stories screen is up.
      // The black screen that stays after the fade is the game loading the episode; this doesn't change that.
      var fadeSpeed = function () {
        try { var v = JSON.parse(RD(FF).replace(/^﻿/, "")).storyfadespeed; if (typeof v === "number" && v >= 1) return v; } catch (e) {}
        return 3;
      };
      var tlLogs = 0;
      var setTlSpeed = function (dir, x) {
        var g = dir.method("get_playableGraph").invoke();
        var n = g.method("GetRootPlayableCount").invoke(), done = 0;
        for (var i = 0; i < n; i++) { g.method("GetRootPlayable", 1).invoke(i).method("GetHandle").invoke().method("SetSpeed", 1).invoke(x); done++; }
        return done;
      };
      try {
        var PDK = I.domain.assembly("UnityEngine.DirectorModule").image.class("UnityEngine.Playables.PlayableDirector");
        HOOK.attach(PDK.method("Play", 0).virtualAddress, {
          onEnter: function (a) { this.self = a[0]; },
          onLeave: function () {
            try {
              if (!enabled()) return;
              var d = new I.Object(this.self), nm = nameOf(d.method("get_gameObject").invoke()), x = null;
              if (nm.indexOf("pfb_out_game_story_map_") === 0) x = bgSpeed();
              else if ((nm === "FadeObject" || nm === "PartyFade" || nm === "Fade") && sp && alive(sp)) x = fadeSpeed();
              if (x === null || x === 1) return;
              var k = setTlSpeed(d, x);
              if (tlLogs++ < 20) clog("timeline " + nm + " at " + x + "x (" + k + " root playable" + (k === 1 ? "" : "s") + ")");
            } catch (e) { if (tlLogs++ < 20) clog("! timeline speed: " + e); }
          }
        });
        clog("timeline speed hook installed");
      } catch (e) { clog("! no timeline speed hook: " + e); }

      var draw = function (p) {
        try { calmBg(p); } catch (e) { if (builtErrs++ < 5) clog("! calmBg: " + e); }
        if (!panel || !alive(panel)) { lastCid = ""; try { build(p); } catch (e) { if (builtErrs++ < 5) clog("! build: " + (e.stack || e)); return; } }
        var chap; try { chap = p.field("_selectChapterInfo").value; } catch (e) { return; }
        if (!chap || chap.isNull()) { if (lastCid !== "-") { lastCid = "-"; try { label.method("set_text").invoke(I.string("")); } catch (e2) {} } return; }
        var r = textFor(chap);
        if (r.cid === lastCid) return;
        lastCid = r.cid;
        try { label.method("set_text").invoke(I.string(r.txt)); } catch (e) { if (builtErrs++ < 5) clog("! set_text: " + e); }
        panel.method("SetActive").invoke(r.txt !== "");
      };

      // keep the current Story presenter
      try { HOOK.attach(SP.method("OnEnable").virtualAddress, { onEnter: function (a) {
        try { var p = new I.Object(a[0]); if (p.class.name === "StorySelectScreenPresenter") { sp = p; alive(sp); panel = null; lastCid = ""; } } catch (e) {}
      } }); } catch (e) { clog("! OnEnable hook: " + e); }
      try { HOOK.attach(SP.method("OnDestroy").virtualAddress, { onEnter: function (a) {
        try { if (sp && a[0].equals(sp.handle)) { sp = null; panel = null; } } catch (e) {}
      } }); } catch (e) {}

      // if a Story screen is already open (e.g. right after a hot-reload), adopt the live presenter so the panel
      // appears without leaving and returning. Throttled; gc.choose is only run while we have no presenter.
      var scanAt = 0;
      var adopt = function () {
        if (Date.now() - scanAt < 2000) return; scanAt = Date.now();
        try {
          (I.gc ? I.gc.choose(SP) : []).forEach(function (o) {
            if (sp && alive(sp)) return;
            try { if (o.class.name === "StorySelectScreenPresenter" && !!o.method("get_gameObject").invoke().method("get_activeInHierarchy").invoke()) { sp = o; alive(sp); panel = null; lastCid = ""; clog("adopted live presenter"); } } catch (e) {}
          });
        } catch (e) { if (builtErrs++ < 5) clog("! adopt: " + e); }
      };

      // draw / follow the selected chapter 5x a second while the screen is up
      setInterval(function () { if (!sp && !panel) return; I.perform(function () {   // 11-30 (lag): no game-thread hop off the Story screen
        try {
          if (!enabled()) { if (panel && alive(panel)) panel.method("SetActive").invoke(false); return; }
          if (!sp || !alive(sp)) return;   // 11-29: presenter comes from the OnEnable hook; no gc.choose (stop-world deadlock)
          if (!sp.method("get_gameObject").invoke().method("get_activeInHierarchy").invoke()) { if (panel && alive(panel)) panel.method("SetActive").invoke(false); return; }
          draw(sp);
        } catch (e) { if (builtErrs++ < 5) clog("! tick: " + e); }
      }, "main"); }, 200);

      clog("ready");
    } catch (e) { clog("NOT installed: " + (e.stack || e)); }
  });
})();
;
