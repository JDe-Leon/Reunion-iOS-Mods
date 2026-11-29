/* ffec-homemusic (11-28): Jabro's iOS build of the Home music box (server script 1.6.166, his tools/ios-home-music.py
 * from the PC source, on the iOS bridge - so it runs in assemble.sh's LAZY list). Same module as Android's
 * mod-sources/home_music.js with its 11-28 fixes (BGM vol -/+ without OptionSettingSound.Clone - iOS has none either -
 * and the closed box's scrolling title strip). Replaces the 11-18 iOS-native music box (git history).
 * iOS changes on top of his: the dropdown copy is fetched with GetComponent(Type) - the generic GetComponent<T> inflate
 * aborts on the iOS bridge (11-26, shop-cols) - and it logs through send only (Reunion-log.txt). */
// ---- ffec-home-music (iOS, 11-28; built from the PC source by tools/ios-home-music.py, on Nyx's iOS bridge): a music box on the Home screen. The menus outside battle play the cue
// "bgm_ff7_087" (Command.Constant.CriCueNameDefaultOutGameBgm; Highwind and the Guild screen have their own), so the
// pick plays on Home and on every screen that shares that song.
//  - Audio (the approach of Ed's Reawakened ffec-home-music, written anew here): every play request of the BGM player
//    Command.CriBGMAudioSource (Play, PlayAsync, PrepareAsync, PlayOrRestartAsync, RestartAsync, PrepareInternalAsync)
//    for bgm_ff7_087 - as cue sheet or cue name (a track's sheet and cue share its name) - gets the picked track.
//    Silence: the player's CriAtomSource volume held at 0 while the home song plays. A pick made while it plays
//    switches at once (Play with a cross-fade).
//  - The box: the game's own dropdown (Command.OutGame.DropdownPresenter), copied from the Story screen's chapter list
//    (its prefab loaded from Addressables; see "the box" below), put in Home's ScreenCanvas, bottom-right, opened UPWARD
//    (DropdownOption.DisplayType.Up = 1). Entries: Game default, Silence, then 11 sets (a greyed heading each) with
//    their 286 tracks (dc_079, a 4-second sound, left out 11-24); the small label shows the code, the big one the title. Track list: Ed's tools/home_music.py (the game's asset list,
//    revision 368). Tested 11-18 on a OnePlus 8 Pro: list, scrolling, picks switch the music at once.
//  - Controls (11-28): a row above the box - prev, play/pause (CriAtomSource.Pause), next, shuffle (on: next and loop
//    all pick a random track, prev goes back through the ones played), loop (one = the track repeats; all = the next
//    track after "homemusicplaysecs", default 180 - BGM cues loop forever and the sound bank gives no length),
//    and the game's own BGM volume -/+ (OptionSaveController Sound + AudioManager.SetUserVolumeSettings, as the
//    Options screen does). Icons: white 64px PNGs drawn by scratch gen.py (embedded below as base64), loaded into
//    Texture2D (ImageConversion.LoadImage) on RawImages and tinted - play/pause and loop one/all swap, shuffle lights up.
//    The closed box's label: code, then the title in its own column, rect stretched (11-28).
// ON unless "homemusic": false in ffec-features.json; the pick is "homemusictrack" ("" game's own, "mute", a cue).
// Logged as [home-music].
(function () {
  // loaded once: from Reunion's mod list, or by the patched Mods menu file if the list was written without it
  if (globalThis.__ffecHomeMusic) return;
  globalThis.__ffecHomeMusic = true;
  function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', ['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } catch (e) { return null; } }
  var GD = getenv('HOME') + '/Documents/ffec';
  var FF = GD + "/ffec-features.json", LG = GD + "/ffec-homemusic.log";
  var nlog = 0;
  function wlog(s) { if (nlog++ > 400) return; try { send("[home-music] " + s); } catch (e) {} }
  var HOME = "bgm_ff7_087";
  var SETS = [["ff7","Final Fantasy VII",["001","002","003","004","005","006","007","008","009","010","011","012","013","014","015","016","017","018","019","020","021","022","023","024","025","026","027","028","029","032","034","035","036","037","039","040","041","042","043","044","045","046","047","048","049","050","051","053","054","057","058","060","061","062","063","064","065","066","067","068","069","070","072","073","074","075","076","078","082","083","086","087"]],["cc","Crisis Core",["004","005","006","007","008","009","010","011","012","013","014","015","016","017","018","019","020","021","022","023","025","026","027","028","029","030","032","033","034","035","036","037","038","040","041","042","043","044","045","046","047","050","052","053"]],["bc","Before Crisis",["001","002","003","004","005","006","007","008","009"]],["dc","Dirge of Cerberus",["001","008","010","012","014","016","018","019","020","021","022","023","024","025","026","027","033","034","036","037","038","040","041","042","043","052","053","060","062","064","066","067","068","070","071","072","073","075"]],["fs","The First Soldier",["002","003","004","005","006","007","008","009","010","011","012","013","014","016","017","019","020","021","022","023","024","026","027","028","029","030","031","032"]],["fs2","The First Soldier (2)",["001","002","003","004","005","006","007","008","009","010","011","012","013","014"]],["ev","Ever Crisis events",["001","002","003","004","006","007","009","010","012","014","015","017","018","020","021","023","024","025","026","027","028","029","030","031","032","034","035","036","037","038","039","040","041","044","045","046","047","048","050","051","052","053","054","055","056","057","058","059","063","064","065","066","067","071","072","074","078","079","080","081","082","083","084","086"]],["r01","Remake (r01)",["006","050","051","052","056","059","084","096","108","122","146","147"]],["r01i","Remake Intermission (r01i)",["03"]],["r01p","Remake (r01p)",["074"]],["r02","Rebirth (r02)",["021","074","151"]]];
  // track titles (Nyx's list ff7ec-bgm-ids.xlsx, Ed's audio-matched titles, battle-data matches, bgm-work audio matches); a track missing here shows "SET NNN"
  var TITLES = {"bc_001":"Theme of Turks (BC-FFVII-Version)","bc_002":"Mission","bc_003":"Survive","bc_004":"Secret Action","bc_005":"Theme of Elfe","bc_006":"Black Beat","bc_007":"Desperate Crisis","bc_008":"Last Labyrinth","bc_009":"Rebirth","cc_004":"First Mission (from FFVII 'Opening - Bombing Mission')","cc_005":"Mako City","cc_006":"Vigilant Night","cc_007":"Encounter","cc_008":"CRISIS CORE Theme - Dreams and Honor","cc_009":"Last Order-Crisis Mix (from LAST ORDER FFVII)","cc_010":"The Terrible Truth","cc_011":"Roaming in the Afternoon Sun","cc_012":"Conflict","cc_013":"The Iron Beast","cc_014":"CRISIS CORE Theme - Under the Apple Tree","cc_015":"The Summoned (from FFVII 'Fight on!')","cc_016":"Burden to Bear","cc_017":"Timely Ambush (from FFVII 'Let the Battles Begin!')","cc_018":"Dark Suits (from FFVII 'Turks' Theme')","cc_019":"Pipes and Steel (from LAST ORDER FFVII)","cc_020":"Combat","cc_021":"CRISIS CORE Theme - The Scars That Remain","cc_022":"A Flower Blooming in the Slums (from FFVII 'Aerith's Theme')","cc_023":"Eyes the Color of the Sky","cc_025":"Anguish","cc_026":"March Through Harsh Terrain (from LAST ORDER FFVII)","cc_027":"A Moment of Camaraderie","cc_028":"Black Wing Unfurled","cc_029":"CRISIS CORE Theme - True Motives","cc_030":"No Honor Remains","cc_032":"Where Light Does Not Reach","cc_033":"New Developments","cc_034":"Mako Monopoly (from FFVII 'Shinra Company')","cc_035":"CRISIS CORE Theme - New Assignment","cc_036":"The Shrouded Village (from FFVII 'Heart of Anxiety')","cc_037":"Parting of Ways","cc_038":"The Ominous Mansion","cc_040":"Prelude to Destruction","cc_041":"Vengeance on the World (from FFVII 'One-Winged Angel')","cc_042":"Night of Seclusion","cc_043":"Duty and Friendship","cc_044":"CRISIS CORE Theme - Blazing Through the Battlefield","cc_045":"Escape into the Wasteland","cc_046":"Resolution","cc_047":"Wandering under the Moonlight","cc_050":"The Planet Has Become My Guardian","cc_052":"The Price of Freedom","cc_053":"Living Legacy","dc_001":"Flicker","dc_008":"Azul the Cerulean","dc_010":"Abhorrence Whirls","dc_012":"Undulation","dc_014":"Ten Year Reunion","dc_016":"Fight Tune \"Killing One Another\"","dc_018":"Memories with Lucrecia","dc_019":"Sneaky Cait Sith","dc_020":"Darkness","dc_021":"Lifestream","dc_022":"Rosso the Crimson","dc_023":"Mysterious Ninja","dc_024":"Ninja Girl of Wutai","dc_025":"Sudden Parting","dc_026":"Discovery in Sadness","dc_027":"A Proposal","dc_033":"Fight Tune \"Crimson Impact\"","dc_034":"Under a Full Moon","dc_036":"Transformation into Chaos","dc_037":"Splinter of Sadness","dc_038":"Deep Darkness of Shinra","dc_040":"Forgotten Tears","dc_041":"Fight Tune \"Messenger of the Dark\"","dc_042":"Awakening","dc_043":"Fight Tune \"The Immaculate\"","dc_052":"First Encounters","dc_053":"Dark Feelings","dc_060":"Bad Feeling","dc_062":"Immaculate Frenzy","dc_064":"Meeting in the Rain","dc_066":"Lucrecia's Research","dc_067":"Flying High","dc_068":"Pure Stream","dc_070":"Central Complex","dc_071":"Uncontrollable Darkness","dc_072":"True Beast","dc_073":"Crumbling Mind","dc_075":"Redeem the World","ff7_001":"The Prelude","ff7_002":"Opening - Bombing Mission","ff7_003":"Mako Reactor","ff7_004":"Anxiety","ff7_005":"Tifa's Theme","ff7_006":"Barret's Theme","ff7_007":"Hurry!","ff7_008":"Lurking in the Darkness","ff7_009":"Shinra, Inc","ff7_010":"Let the Battles Begin!","ff7_011":"Fanfare","ff7_012":"Flowers Blooming in the Church","ff7_013":"Turks' Theme","ff7_014":"Under the Rotting Pizza","ff7_015":"The Oppressed","ff7_016":"Honeybee Inn","ff7_017":"Who...Are You?","ff7_018":"Don of the Slums","ff7_019":"Infiltrating Shinra","ff7_020":"Fight On!","ff7_021":"Red XIII's Theme","ff7_022":"The Chase","ff7_023":"Dear to the Heart","ff7_024":"Main Theme of Final Fantasy VII","ff7_025":"On Our Way","ff7_026":"Good Night, Until Tomorrow","ff7_027":"On That Day, Five Years Ago","ff7_028":"Farm Boy","ff7_029":"Waltz de Chocobo","ff7_032":"In Search of the Man in Black","ff7_034":"Rufus' Welcoming Ceremony","ff7_035":"It's Hard to Stand on Both Feet!","ff7_036":"Trail of Blood","ff7_037":"J-E-N-O-V-A","ff7_039":"Costa del Sol","ff7_040":"Mark of a Traitor","ff7_041":"Mining Town","ff7_042":"Gold Saucer","ff7_043":"Cait Sith's Theme","ff7_044":"Desert Wasteland","ff7_045":"Cosmo Canyon","ff7_046":"Lifestream","ff7_047":"The Great Warrior","ff7_048":"Descendant of Shinobi","ff7_049":"Those Chosen by the Planet","ff7_050":"The Nightmare Begins","ff7_051":"Cid's Theme","ff7_053":"Wutai","ff7_054":"Stolen Materia","ff7_057":"Jackpot!","ff7_058":"Tango of Tears","ff7_060":"Words Drowned by Fireworks","ff7_061":"Forested Temple","ff7_062":"Listen to the Cries of the Planet","ff7_063":"Aerith's Theme","ff7_064":"Buried in Snow","ff7_065":"The North Cave","ff7_066":"Reunion","ff7_067":"Who... Am I?","ff7_068":"Shinra's Full-Scale Assault","ff7_069":"Attack of the Weapon","ff7_070":"The Highwind Takes to the Skies","ff7_072":"Provincial Town","ff7_073":"From the Edge of Despair","ff7_074":"Other Side of the Mountain","ff7_075":"Hurry Up!","ff7_076":"Launching a Dream into Space","ff7_078":"Open Your Heart","ff7_082":"Birth of a God","ff7_083":"One-Winged Angel","ff7_087":"FF7 Ever Crisis Title Theme","fs_002":"Battle Theme","fs_003":"Boss Battle Theme 1","fs_004":"Team Glenn","fs2_005":"The First Soldier Episode II Battle Theme","fs2_006":"The First Soldier Episode II Boss Battle Theme","fs2_007":"Blademaster Masamune","fs2_009":"Demon Masamune","fs2_011":"Spirit Demon Masamune","fs2_014":"Revenant Mother Alissa - JENOVA","fs_014":"Boss Battle Theme 2","fs_029":"Boss Battle Theme 3","ev_002":"A Resonant Waltz Battle","ev_009":"A Holiday Battle","ev_059":"The All Knowing Slime and the Thespian Soldier","ev_067":"Lightning Battle","ev_072":"2B & Pod 042 Battle","ev_086":"Ultimate Weapon Majeure Battle","ev_041":"Kefka EX Battle","r01_052":"Odin Battle","ff7_086":"Those Chosen by the Planet - Bell Only","fs_007":"The Rhadore Archipelago","fs_013":"The Professor","fs_011":"Observable Conclusions","fs_010":"Just Run!","fs_009":"The Orchard","fs_008":"A Total Lie","fs_006":"Rosen's Theme","fs_005":"Alone","fs_016":"Flow of Mana","fs_012":"Padapili Sea Cave","fs_019":"Rhadore - Main Island","fs_017":"Logues Ruins","fs_020":"Rhadoran Pursuit","fs_023":"One-Winged","fs_022":"Sunsin Cave","fs_026":"Cawpine Caverns","fs_021":"Battle Theme 2","fs_024":"Cries of the Planet","fs_027":"Grastia Path","fs_030":"Hanaja Hill","fs_032":"Buno D'rhad","fs_031":"Becoming a Hero","ev_001":"Pumpkin Fest","ev_014":"Happy New Year","ev_015":"Chocobo Theme Celebration","ev_029":"Knights of Judgment - Project Zero Remnant","ev_044":"Beach Festival","ev_045":"The Cetra's Story - Birth of the Destroyer","fs2_001":"The Forbidden Land","fs2_003":"Return","fs2_004":"The Looming Trials","fs2_008":"To Robio","fs2_010":"Memories of the Land","fs2_012":"The Abandoned Palace Gardens","fs2_013":"Scarlet Pavilion of Igara","fs_028":"Flames of Shinra Opposition","r02_074":"Sealed Memory","r01_006":"Mako Reactor 1 - Battle Edit","r01_050":"Tightrope","r01_051":"Maze of Scrap Metal","r01_056":"The Airbuster","r01_059":"The Turks: Reno","r01_084":"Hell House","r01_096":"Abzu","r01_108":"Eligor","r01_122":"Infinity's End","r01_146":"Rufus Shinra","r01_147":"The Arsenal","r01i_03":"Descendant of Shinobi - Battle Edit","ev_003":"A Place to Call Home","ev_004":"Fanfare (FFIX)","ev_006":"Beyond the Twilight","ev_007":"Black Waltz","ev_036":"Battle (FFVI)","ev_037":"Kefka","ev_038":"Terra's Theme","ev_039":"Searching for Friends","ev_046":"The Decisive Battle","ev_065":"The Promise","ev_066":"The Sunleth Waterscape","ev_081":"Separate Paths","ev_082":"Prelude to Final Fantasy XIII","ev_083":"Lightning's Theme","ev_084":"Sustained by Hate","ev_074":"For the Reunion","ev_079":"Divinity II","ev_080":"Advent - One-Winged Angel","ev_010":"Midnight Rendezvous","ev_023":"High Five","ev_024":"An Unforgettable Night","ev_057":"Let the Battles Begin! -Remake-","ev_021":"Materia Guardian","ev_058":"Battle Square - Musclehead Colosseum"};
  // the dropdown's entries: { label, cue ("" game's own, "mute", a cue; null = a set heading) }
  // 11-19: "Random" = a different track each time the home song starts (and again on picking Random)
  // 11-28 (owner): Silence and Random left the list - the controls row has pause and shuffle (a saved "mute" / "random" plays the game's song)
  var ENTRIES = [{ label: "Game default", cue: "" }, { label: "Hide Music Menu", cue: "hide" }];
  SETS.forEach(function (s) {
    ENTRIES.push({ label: "— " + s[1] + " —", cue: null });
    // the list shows a track's title (its code when it has none); the closed box shows the code and the title apart, below.
    // (11-24: a code left-aligned beside the centred title in the list row didn't work - the row's text ignores line breaks.)
    s[2].forEach(function (n) {
      var k = s[0] + "_" + n, code = s[0].toUpperCase() + " " + n, t = TITLES[k], home = k === "ff7_087" ? " (home)" : "";
      ENTRIES.push({ label: (t || code) + home, name: (t ? code + " " + t : code) + home, cue: "bgm_" + k });
    });
  });

  // ---- switch + pick (ffec-features.json, read at most once a second; saved without touching the other keys)
  var on = true, pick = "", readAt = 0;
  function read() {
    var t = Date.now(); if (t - readAt < 1000) return; readAt = t;
    try {
      var j = JSON.parse(File.readAllText(FF).replace(/^﻿/, ""));
      on = j.homemusic !== false;
      var v = typeof j.homemusictrack === "string" ? j.homemusictrack : "";
      if (v === "mute" || v === "random") v = "";   // 11-28: no longer in the list
      pick = v === "mute" || v === "random" || /^bgm_[a-z0-9_]+$/.test(v) ? v : "";
      loopAll = j.homemusicloop === "all";
      shuffleOn = j.homemusicshuffle === true;
      if (typeof j.homemusicplaysecs === "number" && j.homemusicplaysecs >= 30 && j.homemusicplaysecs <= 1800) playSecs = j.homemusicplaysecs;
    } catch (e) {}
  }
  // 11-28 track controls: "homemusicloop" "one" (default: the track repeats, as the game does) or "all" (the next track
  // when this one has played through: the cue's own length when the sound bank gives one, else "homemusicplaysecs",
  // default 180 - the game's BGM cues loop forever, so most have no length)
  var loopAll = false, playSecs = 180, shuffleOn = false;   // "homemusicshuffle": true = shuffle on
  // the controls' icons (white on transparent, 64x64 PNG)
  var ICONS = {"play":"iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAA60lEQVR42u3aQQ3CQBAF0EqohEpAAhIqAQlIqAMkIAEJSEACEiqhLIdJeuDYLtvMm2QMvGTav7PbLcvSZe4OAAAAAAAAAAAAAAAAADbqR+khM8C35tJTZoCod+lzZoCoe+k+M0CMxTUzQNSz9CkzQNSthbH4J0CMxZgZYD0WQ2aAqCk7QPXs0CJAVJVI3TJAlezQOkDUa6+xOArAbtnhaAAxFpfMAJtG6iMDrLNDnxkgssMIwAj4CPoNCkKisMOQ47CFiJWYpai1uIsRV2MuR12PeyDhiYxHUp7JAQAAAAAAAAAAAAAAAMCv/gBkXx3l1mmYbgAAAABJRU5ErkJggg==","pause":"iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAiElEQVR42u3aMQoAIQwEwDz1/t/4hJyFhY1yHEgKJ7BdWMLUicyMmxMAAAAAAAAAAAAAAAAAAOB/np6W62ljp6rvOMDu2Pnoqr7jAF+nqg8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA4EHCi4wnKQAAAAAAAAAAAAAAAAC4KS8lj5on7VQ8ZAAAAABJRU5ErkJggg==","next":"iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAA80lEQVR42u3aUQ3CMBDG8UqYBCQgAQlIQUIdIGUSkIAEJCChuz1csodlDEq69L7/Jfe+/LJ1X69NpZSk3AkAAAAAAAAAAAAAAAAAAACA/T1aDwc8cC7rlVsDzPW2vjUG2KrmAF4P65MygL8NWRnA62l9VgZYLkqDMsBcL+uLMoDX/Y9vQ5cAvkhelQG8agNU9wC1ASoEQE2ACgXwS4AKB/BtgAoLsDdAhQf4FKAkALYClBTAWoACgE+ARZDfIEGIKMxmiO0wAxFGYgxFGYtzMMLRGIejHI8fCiB9QUL+igy3xAAAAAAAAAAAAAAAAAAAAHruCQ3BwgMrK7cVAAAAAElFTkSuQmCC","prev":"iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAA/klEQVR42u3aXRHCMAzA8UqYhElAAhImZRLqAClIQAISkICEkD3sjocx1tLbSPLPXZ57/fWWpR9JRFLkTAAAAAAAAAAAAAAAAAAAAACUZZblyAdMpNO87g2wFntOftR81o5rGaDXvP06rlWA/LbqoQBOmveW41oB6FaKrnuAs+ZDtoUrgGnVL1IWbgCGD0XOPcDc0NSGaYCxctXNAyw1NGEAcoNVNwnwraFxC7C1oXEJUNLQuAKoaWjcAAyNixwAfAIUQX6DNEK0wmyG2A5zIMKRGIeiHItzMcLVWECA8JejXI/LHz2QCP9EhldiAAAAAAAAAAAAAAAAAAAAVvMFUtjCA6WS+swAAAAASUVORK5CYII=","shuffle":"iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAABRUlEQVR42u2ayxHDIAxEXUJKcAkpKSVQgjtxKZSQUiiB4IOvICQlsbyrGZ3iGZNnVujDUmtdkH0hAAIgAAIgAAIgAAIgAAII4XvzBzKAw97Nn8gADivNX8gATjNLIjoAsyTuAMAkidEDa/NN4atiMZJ3jWxaEqMFlaqzMgnB8i6TJHo/bsaF5AkAufqaWBLfBHBYEiwiVX9zAeCxLUdS8Nz67hKYDYK7Qgq5E8z+HgQ1niekkBTAfn4Mao6yIpCC9LmQiZDky2Zl0AyTCvf+YDIcm2GKod4W12z9kOVwcs4XQjZEJBlerjduiY0SndmaIWRPMDlsfQKgBIICgA6C0McgfCIEnQpDF0Pw5fDtGiLQLTH4pih8Wxx+MAI/GoMfjnI8zgsSvCLDS1K8JncxDzcX4FVZAiAAAiAAAiAAAiAAAriofwAQsnvvwajjnwAAAABJRU5ErkJggg==","repeat":"iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAABOUlEQVR42u3aYQ2EMAwF4ElAAhKQgJRJmZNJOAlIQMJJOAk9loyEEI5cuKN7W1+T/l++ZKMtdSLiLKcjAAEIQAACEIAABCAAAeAzWgdIMS/ZWQZI8VxysAyQ4rWktwywRrAOkOLxy7tw9TB91tfMs5jzmVQA+nwH0SKdadQACIIdngBGAYpegcnSIxju+B7X9BlEAihSCCEArKXwth4xcwXWZmhfj7yuINQGsG2H/3KOmgDiHeeoCcARgAAEIAABKgGIVgG6XKxIywCfStAhl6nSOoA7aEL8wZywaYBvJkTNA3R5GCEWAfrNYycnw4o7cyoFMIL+F1AB8OAjcQJYvgJqIzGUR3CfakNRlM8gzIZIsA7gCpXCcDtC2s0Q5JKUZjsMvSUWrQNwVZYABCAAAQhAAAIQgADg+QYDeVfhz2nkigAAAABJRU5ErkJggg==","repeat1":"iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAABbklEQVR42u3a0Q2EIAwGYEZwBEZwBEdxFDZhBEdwBEe4ERyBkwSTC1FPUEulf5O+XsgXaQuHcs4pyakAAAAAAAAAAAAAAAAAAPZppQP4mJZsJAP4+CzZSgbwMS/ZSwZYw0gH8DFcqQu5i9FBnzKPYgprIgHQYQ9yC7+mjgLAON7RA0AoQNEtMGYWNhvyVUXQ3NCPdWhfa9g3tcGrAGani2j3kkEoF6ALc/zRZ5w6Cv/OI6y3gD1ZyFIOQ/E8MucgUADohEqechy+oxYVA5gzAOwDxbjIFhgOvgrqbkRaBHW0R8UBnGlrAAAAAOoAsFIBmjCsuJoB9kbQNpr1qwVQG4eQfmO6+/cbU+JhiBXAmRuip6/JiwM00aWGKAC98QlvLebJHEsBdEz/FyAB6JlfiQNA8hYguxLjUgTjJLsU5dIG2bwQMdIBVOYoXN0zudTDUJXvBFOOw1U/lLTSAfBUFgAAAAAAAAAAAAAAAMzzC81uu8p3VDU/AAAAAElFTkSuQmCC","voldown":"iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAA2UlEQVR42u3aQQ3CQBAF0EpAAhKQgAQkIAEJdYAEJCABCZWABCQM23CAAIdCYJPuvJ/MtYeXTpud2S4iuszVAQAAAAAAAAAAAAAAAACAunXICrAsNcQt6QDWpS5xTyqAXbwmBcCi1DHep3mA1UO/pwPYPPV7KoB9TEtzAGO/n2J6mgIY+/0cn6UZgG18l9kADPGfzAYgAAAAUBOg/8Gz+zkDVHvDAAAA4CPoNwgAgMOQ47CBiJGYoaixuMWI1ZjlqPW4CxKuyLgkBQAAAAAAAAAAAAAAAADN1xXchQhZGi1u8wAAAABJRU5ErkJggg==","volup":"iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAA50lEQVR42u3aXQ3CMBQG0ElAAhKQgAQkIAEJdYAEJCABCZOABCRctvAAgT2sZCysPV9y35Y2Odnd0p8mIpqaqwEAAAAAAAAAAAAAAAAAAPPWqVaAdVdtPFIdwLarWzxTFcAhPlMFwKqrcwyneIDNS79XB7B76/eqAI4xLsUB9P1+ifEpCqDv92vkJXeONDBG+geAfXyX3Hkmf5PGPtjGb7IYgAAAAMCcAGmCsdOSAWZ7wwAAAOAj6DcIAIDFkOWwDRFbYjZFbYs7GHE05nDU8bgLEq7IuCQFAAAAAAAAAAAAAAAAAMXXHeyqThUYp9jBAAAAAElFTkSuQmCC"};
  var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  function unb64(t) {
    var out = [], buf = 0, n = 0;
    for (var i = 0; i < t.length; i++) { var c = B64.indexOf(t.charAt(i)); if (c < 0) continue; buf = (buf << 6) | c; n += 6; if (n >= 8) { n -= 8; out.push((buf >> n) & 255); } }
    return out;
  }
  function saveKey(k, v) {
    var j = null;
    for (var i = 0; i < 3 && j === null; i++) { try { j = JSON.parse(File.readAllText(FF).replace(/^﻿/, "")); } catch (e) {} }
    if (j === null) { wlog("NOT saved " + k + " (features file unreadable)"); return false; }
    j[k] = v;
    try { var f = new File(FF, "w"); f.write(JSON.stringify(j, null, 2)); f.close(); readAt = 0; read(); return true; } catch (e) { wlog("! save " + k + ": " + e); return false; }
  }
  // Random: the rolled track (a different one from the last roll)
  var randCue = "";
  function roll() {
    var all = ENTRIES.filter(function (e) { return e.cue && e.cue.indexOf("bgm_") === 0 && e.cue !== randCue; });
    randCue = all[Math.floor(Math.random() * all.length)].cue;
    return randCue;
  }
  // write homemusic on/off: hides/shows the box only; the chosen song keeps playing either way
  function setOn(v) {
    var j = null;
    for (var i = 0; i < 3 && j === null; i++) { try { j = JSON.parse(File.readAllText(FF).replace(/^\uFEFF/, "")); } catch (e) {} }
    if (j === null) { wlog("NOT saved (features file unreadable)"); return; }
    j.homemusic = v;
    try { var f = new File(FF, "w"); f.write(JSON.stringify(j, null, 2)); f.close(); on = v; readAt = Date.now(); wlog("box " + (v ? "shown" : "hidden") + " (homemusic=" + v + ")"); } catch (e) { wlog("! setOn: " + e); }
  }
  // the chosen song follows the pick, shown box or not: "Hide Music Menu" hides the box but keeps the song playing
  function choice() { read(); return pick; }
  function save(v) {
    var j = null;
    for (var i = 0; i < 3 && j === null; i++) { try { j = JSON.parse(File.readAllText(FF).replace(/^﻿/, "")); } catch (e) {} }
    if (j === null) { wlog("NOT saved (features file unreadable)"); return; }
    j.homemusictrack = v;
    try { var f = new File(FF, "w"); f.write(JSON.stringify(j, null, 2)); f.close(); pick = v; readAt = Date.now(); wlog("pick -> " + (v || "game default")); } catch (e) { wlog("! save: " + e); }
  }

  function install() {
    var I = globalThis.Il2Cpp;
    if (!I) { wlog("NOT installed: no Il2Cpp bridge"); return; }
    I.perform(function () {
      try {
        var img = I.domain.assembly("Assembly-CSharp").image, core = I.domain.assembly("UnityEngine.CoreModule").image;
        var CRI = img.class("Command.CriBGMAudioSource"), DP = img.class("Command.OutGame.DropdownPresenter"), DOM = img.class("Command.OutGame.DropdownOptionModel");
        var HOMEP = img.class("Command.OutGame.Home.HomeTopScreenPresenter");
        var UOBJ = core.class("UnityEngine.Object");
        var OPI = new NativeFunction(UOBJ.method("op_Implicit", 1).virtualAddress, "bool", ["pointer", "pointer"]);
        // alive: Unity says it exists AND it is still the object we kept. A destroyed object's memory is reused (11-18: the
        // box, gone with Home's scene after Story > Event, came back as an AssetBundle and still passed op_Implicit), so
        // each kept object is stamped with its class when first checked and a different class means gone.
        var alive = function (o) {
          try {
            if (!o || o.handle.isNull()) return false;
            var k = o.handle.readPointer();
            if (!o.__k) o.__k = k; else if (!k.equals(o.__k)) return false;
            return !!OPI(o.handle, NULL);
          } catch (e) { return false; }
        };
        var STR = I.corlib.class("System.String").handle, CRIH = CRI.handle;
        var later = function (ms, fn, what) { setTimeout(function () { I.perform(function () { try { fn(); } catch (e) { wlog("! " + what + ": " + (e.stack || e)); } }, "main"); }, ms); };
        var pinned = {};
        var mstr = function (s) { if (!pinned[s]) { var v = I.string(s); try { v.object.ref(true); } catch (e) {} pinned[s] = v; } return pinned[s]; };
        var classOf = function (p) { try { if (p.isNull() || p.compare(ptr(0x10000)) < 0) return null; return p.readPointer(); } catch (e) { return null; } };

        // ================= audio =================
        var subAt = 0, src = null, homeNow = false, playing = "", heldVol = null, live = null, ours = false, seen = 0;
        var NAMES = { Play: 1, PlayAsync: 1, PrepareAsync: 1, PlayOrRestartAsync: 1, RestartAsync: 1, PrepareInternalAsync: 1 };
        var hooked = 0;
        // iOS 11-28 (on-device: a pop as Home's song started; the PrepareInternalAsync hook took 70 ms): the old iOS box's lean
        // hooks - [rva, name, argument registers to scan], the song names read straight from memory, no bridge objects made
        var UFB = Process.getModuleByName('UnityFramework').base;
        var rstr = function (p) { try { var n = p.add(0x10).readS32(); return n > 0 && n < 256 ? p.add(0x14).readUtf16String(n) : ""; } catch (e) { return ""; } };
        var P0x10000 = ptr(0x10000);
        [[0x150d1c8, 'Play', 4], [0x150d5a4, 'Play', 3], [0x150d734, 'Play', 3], [0x150d774, 'Play', 3], [0x150dbd8, 'PlayAsync', 4],
         [0x150dd44, 'PlayAsync', 5], [0x150df48, 'PlayOrRestartAsync', 6], [0x150e110, 'RestartAsync', 6], [0x150d42c, 'PrepareInternalAsync', 5]].forEach(function (h) {
          try {
            HOOK.attach(UFB.add(h[0]), { onEnter: function (a) {
              try {
                var cues = [], pickNow = choice(), want = pickNow === "random" ? randCue : pickNow;
                for (var i = 0; i < h[2]; i++) {
                  var p = a[i]; if (p.isNull() || p.compare(P0x10000) < 0) continue;
                  var k; try { k = p.readPointer(); } catch (e) { continue; }
                  if (k.equals(CRIH)) { if (!src || !src.handle.equals(p)) src = new I.Object(p); continue; }
                  if (!k.equals(STR)) continue;
                  var s = rstr(p); if (s.indexOf("bgm_") !== 0) continue;
                  cues.push(s);
                  if (s === HOME && pickNow === "random" && (!randCue || playing !== randCue)) { want = roll(); wlog("random -> " + want); }
                  if (s === HOME && want && want !== "mute") { a[i] = mstr(want).handle; subAt = Date.now(); }
                }
                if (!cues.length) return;
                var last = cues[cues.length - 1];
                if (ours) { homeNow = true; playing = last; return; }
                homeNow = last === HOME || (!!want && want !== "mute" && last === want && Date.now() - subAt < 3000);
                playing = homeNow && want && want !== "mute" ? want : last;
                if (seen++ < 40) wlog(h[1] + " " + cues.join(" / ") + (homeNow && want ? " -> " + want : ""));
              } catch (e) { wlog("! " + h[1] + ": " + e); }
            } });
            hooked++;
          } catch (e) { wlog("! hook " + h[1] + ": " + e); }
        });
        var PLAY7 = CRI.methods.filter(function (m) { return m.name === "Play" && m.parameters.length === 7 && m.parameters[1].type.name === "System.String"; })[0];
        // ================= track controls (11-28) =================
        var paused = false, pauseAt = 0, pausedMs = 0, startedAt = Date.now(), lastPlaying = "", trackLen = -1;
        var atomOf = function () { try { var a = src && src.field("_criAtomSource").value; return a && !a.isNull() ? a : null; } catch (e) { return null; } };
        var setPause = function (v, why) {
          if (v === paused) return;
          var a = atomOf(); if (!a) return;
          a.method("Pause", 1).invoke(!!v);
          paused = !!v;
          if (v) pauseAt = Date.now(); else pausedMs += Date.now() - pauseAt;
          wlog((v ? "paused" : "resumed") + (why ? " (" + why + ")" : ""));
        };
        // a cue's length (ms) from its sound bank, -1 when it has none (looping BGM) or it can't be read
        // iOS 11-28: CriAtomExAcb.GetAcb / GetCueInfo(string) are not in this build - the sheet's bank comes from the static
        // CriWare.CriAtom.GetAcb(cueSheetName) and the cue by number (GetCueInfo(int, out CueInfo)): a track's sheet is named
        // after its one cue, so the first numbers are tried until the cue's name matches
        var GETACB = null, CUEINFO = null, WAVEINFO = null, LENS = {};
        try {
          var CA = null; I.domain.assemblies.forEach(function (a) { if (!CA) try { CA = a.image.tryClass("CriWare.CriAtom"); } catch (e) {} });
          var CX = null; I.domain.assemblies.forEach(function (a) { if (!CX) try { CX = a.image.tryClass("CriWare.CriAtomExAcb"); } catch (e) {} });
          if (CA) GETACB = CA.method("GetAcb", 1);
          var gci = CX && CX.methods.filter(function (m) { return m.name === "GetCueInfo" && m.parameterCount === 2 && m.parameters[0].type.name === "System.Int32"; })[0];
          if (gci) CUEINFO = new NativeFunction(gci.virtualAddress, "uint8", ["pointer", "int", "pointer", "pointer"]);
          // 11-28 on-device: every BGM cue's length is -1 (they loop forever); the wave's own length - samples / rate, one full
          // play-through of the file - is used instead (GetWaveFormInfo(cueName, out WaveformInfo))
          var gwi = CX && CX.methods.filter(function (m) { return m.name === "GetWaveFormInfo" && m.parameterCount === 2; })[0];
          if (gwi) WAVEINFO = new NativeFunction(gwi.virtualAddress, "uint8", ["pointer", "pointer", "pointer", "pointer"]);
          if (!GETACB || !CUEINFO) wlog("! cue lengths: " + (GETACB ? "" : "no CriAtom.GetAcb ") + (CUEINFO ? "" : "no GetCueInfo(int)"));
        } catch (e) { wlog("! cue lengths: " + e); }
        var cueInfoBuf = Memory.alloc(0x100);
        var lenOf = function (cue) {
          if (!GETACB || !CUEINFO || !/^bgm_/.test(cue || "")) return -1;
          if (cue in LENS) return LENS[cue];
          var out = -1, how = "no cue named so in ids 0-7";
          try {
            var acb = GETACB.invoke(mstr(cue));
            if (!acb || acb.isNull()) how = "no bank loaded";
            else for (var id = 0; id < 8; id++) {
              for (var z = 0; z < 0x100; z += 8) cueInfoBuf.add(z).writeU64(0);
              if (!CUEINFO(acb.handle, id, cueInfoBuf, NULL)) continue;
              var nmP = cueInfoBuf.add(0x8).readPointer(), nm = nmP.isNull() ? "" : rstr(nmP);
              if (nm !== cue && nm !== cue.replace(/^bgm_/, "")) { if (id === 0) how = "id 0 is '" + nm + "'"; continue; }
              var n = cueInfoBuf.add(0x18).readS64().toNumber();   // CriAtomEx.CueInfo.length (ms; -1 = endless)
              how = "id " + id + ", " + n + " ms"; out = n > 1000 ? n : -1;
              if (out < 0 && WAVEINFO) {
                for (var z2 = 0; z2 < 0x40; z2 += 8) cueInfoBuf.add(z2).writeU64(0);
                if (WAVEINFO(acb.handle, mstr(nm).handle, cueInfoBuf, NULL)) {
                  var rate = cueInfoBuf.add(0x8).readS32(), ns = cueInfoBuf.add(0x10).readS64().toNumber();
                  if (rate > 0 && ns > 0) { out = Math.round(ns * 1000 / rate); how += ", wave " + ns + " samples at " + rate + " Hz = " + (out / 1000).toFixed(1) + " s"; if (out < 10000) out = -1; }
                } else how += ", no wave info";
              }
              break;
            }
          } catch (e) { how = "! " + e; }
          LENS[cue] = out;
          wlog("length " + cue + ": " + how + (out > 0 ? "" : " - loop all uses " + playSecs + " s"));
          return out;
        };
        var TRACKS = function () { return ENTRIES.map(function (e, i) { return i; }).filter(function (i) { return /^bgm_/.test(ENTRIES[i].cue || ""); }); };
        // the box's list follows a pick made by a button
        var selectIn = function (cue) {
          if (!box || !alive(box)) return;
          for (var i = 0; i < ENTRIES.length; i++) if (ENTRIES[i].cue === cue && models[i]) { try { box.method("ChangeSelected").invoke(models[i]); } catch (e) {} break; }
        };
        var pickCue = function (cue, why) {
          setPause(false, "new pick");
          save(cue); live = null; startedAt = Date.now(); pausedMs = 0;
          selectIn(cue); showSet(cue);
          later(0, function () { showSet(cue); }, "labels");
          wlog(why + " -> " + cue);
        };
        // shuffle on: next is a random track (not the one playing), prev goes back through the ones played
        var hist = [];
        var step = function (dir) {
          var t = TRACKS(), cur = choice(); if (cur === "random") cur = randCue;
          if (shuffleOn && dir < 0 && hist.length) { pickCue(hist.pop(), "previous (shuffle)"); return; }
          if (shuffleOn && dir > 0) {
            var c = cur; for (var k = 0; k < 20 && c === cur; k++) c = ENTRIES[t[Math.floor(Math.random() * t.length)]].cue;
            if (/^bgm_/.test(cur || "")) { hist.push(cur); if (hist.length > 100) hist.shift(); }
            pickCue(c, "next (shuffle)"); return;
          }
          var at = -1; for (var i = 0; i < t.length; i++) if (ENTRIES[t[i]].cue === cur) at = i;
          var n = at < 0 ? (dir > 0 ? 0 : t.length - 1) : (at + dir + t.length) % t.length;
          pickCue(ENTRIES[t[n]].cue, dir > 0 ? "next" : "previous");
        };
        // Loop all: the next track in the list, or a new roll when the pick is Random
        var advance = function () {
          if (choice() === "random") { setPause(false); randCue = ""; live = null; wlog("loop all: new random roll"); return; }
          step(1);
        };
        var shuffle = function () { saveKey("homemusicshuffle", !shuffleOn); wlog("shuffle -> " + (shuffleOn ? "on" : "off")); };
        // the game's own BGM volume (Options > Sound, 0-100): saved the way the Options screen saves it, then applied as
        // its ApplyAudioManager does - AudioManager.SetUserVolumeSettings(bgmMute, bgm / 100, seVoiceMute, seVoice / 100)
        var instOf = function (k) { for (var c = k; c; c = c.parent) { var m = c.tryMethod("get_Instance", 0); if (m) return m.invoke(); } return null; };
        var OSC = img.tryClass("Command.OutGame.Option.OptionSaveController"), AM = img.tryClass("Command.AudioManager");
        var soundNow = function () { try { var o = instOf(OSC); return o ? o.method("get_Sound").invoke() : null; } catch (e) { return null; } };
        var bgmVol = function () { var s = soundNow(); if (!s) return null; try { return { vol: Number(s.method("get_BGMVolume").invoke()), mute: !!s.method("get_BGMMute").invoke() }; } catch (e) { return null; } };
        // 11-28 (phones: vol -/+ reported dead on Android, no log): each step on its own, logged when it fails; the
        // SetBgmVolume argument follows the method's own parameter type (Int64 on PC; an Int32 build would reject int64)
        var volArg = function (m, v) { var t = ""; try { t = m.parameters[0].type.name; } catch (e) {} return /Int64|UInt64/.test(t) ? int64(v) : v; };
        var volCopyLogged = false;
        var setVol = function (d) {
          var o = null, s = null;
          try { o = instOf(OSC); s = o && o.method("get_Sound").invoke(); } catch (e) { wlog("! volume: settings: " + e); }
          if (!s) { wlog("! volume: no option settings (OptionSaveController " + (OSC ? (o ? "has no Sound" : "has no instance") : "class not found") + ")"); return; }
          var was = Number(s.method("get_BGMVolume").invoke());
          var v = Math.max(0, Math.min(100, Math.round((was + d) / 10) * 10)), c = null, saved = false;
          try {
            // 11-28 (Android: OptionSettingSound.Clone is stripped - "couldn't find non-static method Clone"): a copy from
            // Clone where the build has it, else a fresh default one with the current values copied in (CopyFrom), else the
            // current settings object itself
            var cl = s.tryMethod("Clone", 0);
            if (cl) c = cl.invoke();
            else {
              var dflt = s.class.tryMethod("CreateDefaultOptionSettingSound", 0), cf = null;
              if (dflt) { c = dflt.invoke(); cf = c.tryMethod("CopyFrom", 1); }
              if (c && cf) cf.invoke(s);
              else { c = s; }
              if (!volCopyLogged) { volCopyLogged = true; wlog("volume: no Clone in this build - " + (c === s ? "changing the current settings" : "default settings + CopyFrom")); }
            }
            var sb = c.method("SetBgmVolume"); sb.invoke(volArg(sb, v));
            if (v > 0) c.method("SetBgmMute").invoke(false);
          } catch (e) { wlog("! volume: set " + was + " -> " + v + ": " + e); return; }
          try { o.method("Save", 2).invoke(c, true); saved = true; } catch (e) { wlog("! volume: save: " + e); }
          var am = null, applied = false;
          try {
            am = instOf(AM);
            if (am) { am.method("SetUserVolumeSettings").invoke(!!c.method("get_BGMMute").invoke(), v / 100, !!c.method("get_SEVoiceMute").invoke(), Number(c.method("get_SEVoiceVolume").invoke()) / 100); applied = true; }
          } catch (e) { wlog("! volume: apply (AudioManager): " + e); }
          var now = null; try { var s2 = soundNow(); now = s2 ? Number(s2.method("get_BGMVolume").invoke()) : null; } catch (e) {}
          wlog("BGM volume " + was + " -> " + v + (saved ? "" : " (not saved)") + (applied ? "" : am ? " (not applied)" : " (saved; applied on the next restart: no AudioManager)") + (now === v ? "" : " (reads back " + now + ")"));
        };
        var tick = function () {
          if (!src) return;
          var pickNow = choice(), atom = null;
          // Random picked while the home song plays (or picked again): a new roll now
          if (pickNow === "random" && (live !== "random" || !randCue) && homeNow) { roll(); wlog("random -> " + randCue); try { showSet("random"); } catch (e) {} }
          var want = pickNow === "random" ? randCue : pickNow;
          try { atom = src.field("_criAtomSource").value; } catch (e) {}
          // 11-28 controls: a pause holds only on Home's song (another screen's music is never left paused), and the
          // play-through timer (Loop all) counts from the moment a track starts, less the time it was paused
          if (paused && (!homeNow || want === "mute")) setPause(false, "left the home song");
          if (playing !== lastPlaying) { lastPlaying = playing; startedAt = Date.now(); pausedMs = 0; trackLen = homeNow ? lenOf(playing) : -1; }
          if (loopAll && homeNow && want && want !== "mute" && !paused && live === pickNow) {
            var dur = trackLen > 0 ? trackLen : playSecs * 1000;
            if (Date.now() - startedAt - pausedMs >= dur) { wlog("loop all: " + playing + " done after " + Math.round(dur / 1000) + "s"); startedAt = Date.now(); advance(); return; }
          }
          if (atom && !atom.isNull()) {
            if (homeNow && want === "mute") {
              var v = Number(atom.method("get_volume").invoke());
              if (heldVol === null) { heldVol = v > 0 ? v : 1; wlog("silence (volume " + v + " -> 0)"); }
              if (v !== 0) atom.method("set_volume").invoke(0);
            } else if (heldVol !== null) { atom.method("set_volume").invoke(heldVol); wlog("volume back to " + heldVol); heldVol = null; }
          }
          if (!homeNow || want === "mute") { live = pickNow; return; }
          var target = want || HOME;
          if (live === pickNow || playing === target) { live = pickNow; return; }
          live = pickNow;
          if (!PLAY7) { wlog("no Play(layer, cueSheetName, cueName, ...): the new pick plays next time"); return; }
          var layer = 0; try { layer = src.method("get_CurrentBgmLayer").invoke(); } catch (e) {}
          wlog("pick changed while the home song plays: " + playing + " -> " + target);
          ours = true;
          try { PLAY7.bind(src).invoke(layer, mstr(target), mstr(target), 2, 0.5, 0.5, NULL); } finally { ours = false; }   // 2 = cross-fade
          // iOS (11-28 on-device: after the first switch every pick was compared with the track that was playing at Home's
          // start, so picking that track again did nothing): Frida fires no hooks for our own call, so the player hooks never
          // saw the switch - the track playing now is set here
          homeNow = true; playing = target;
        };
        setInterval(function () { if (src) I.perform(function () { try { tick(); } catch (e) { wlog("! tick: " + e); } }, "main"); }, 250);

        // ================= the box =================
        // Home has no dropdown of its own. The screens' prefabs are built into the app and loaded from Addressables by
        // "Screen/{1}/pfb_out_game_screen_{0}" (windows "Modal/OutGame/pfb_out_game_modal_{0}"), so at Home the Story
        // screen's prefab is loaded (WaitForCompletion) and its chapter dropdown copied into a hidden holder that
        // survives screen changes (DontDestroyOnLoad). Backup: the first dropdown the game sets up is copied the same way.
        // The copy's list cells are removed (built for that screen, not owned by the copy's scroller: they showed
        // Story's "Chapter 8-13" over our list - 11-18). The box is made from the copy on every Home opening.
        var GOK = core.class("UnityEngine.GameObject"), TRK = core.class("UnityEngine.Transform");
        var CVK = I.domain.assembly("UnityEngine.UIModule").image.class("UnityEngine.Canvas");
        var CGK = I.domain.assembly("UnityEngine.UIModule").image.class("UnityEngine.CanvasGroup");
        var TMPK = I.domain.assembly("Unity.TextMeshPro").image.class("TMPro.TextMeshProUGUI");
        var UIK = I.domain.assembly("UnityEngine.UI").image, RTK = core.class("UnityEngine.RectTransform");
        var INST = UOBJ.methods.filter(function (m) { return m.name === "Instantiate" && !m.isGeneric && m.parameterCount === 2 && m.parameters[1].type.name === "UnityEngine.Transform"; })[0];
        var DI = UOBJ.methods.filter(function (m) { return m.name === "DestroyImmediate" && m.parameterCount === 1; })[0];
        var kidsOf = function (go, k) { return go.method("GetComponentsInChildren").overload("System.Type", "System.Boolean").invoke(k.type.object, true); };
        var nameOf = function (o) { return o.method("get_name").invoke().content || ""; };
        var boxShown = false;   // 11-29: the title scroll and the controls' relabel run only while the box is on screen
        var tpl = null, holder = null, parking = false, box = null, models = [], setLabel = null, selLabel = null;
        var park = function (src) {
          if (tpl && alive(tpl)) return;
          if (!holder || !alive(holder)) {
            holder = GOK.alloc(); holder.method(".ctor", 1).invoke(I.string("ffec-music-box-template"));
            UOBJ.method("DontDestroyOnLoad").invoke(holder); holder.method("SetActive").invoke(false); alive(holder);
          }
          parking = true;
          try {
            var go = INST.invoke(src.method("get_gameObject").invoke(), holder.method("get_transform").invoke());
            var trs = kidsOf(go, TRK), dead = [];
            for (var i = 0; i < trs.length; i++) { var t = trs.get(i); if (/^pfb_out_game_dropdown_option_cell/.test(nameOf(t))) dead.push(t.method("get_gameObject").invoke()); }
            dead.forEach(function (g) { DI.invoke(g); });
            tpl = go.method("GetComponent", 1).overload("System.Type").invoke(DP.type.object); alive(tpl);
            wlog("template kept: a copy of " + nameOf(src.method("get_gameObject").invoke()) + " (" + dead.length + " list cells removed)");
          } finally { parking = false; }
        };
        HOOK.attach(DP.method("Setup", 1).virtualAddress, { onEnter: function (a) {
          if (parking || (tpl && alive(tpl)) || (box && a[0].equals(box.handle))) return;
          var src = new I.Object(a[0]);
          later(0, function () { if (alive(src)) park(src); }, "template");
        } });
        var v2set = function (rt, getter, setter, x, y) { var v = rt.method(getter).invoke(); v.field("x").value = x; v.field("y").value = y; rt.method(setter).invoke(v); };
        var setOf = function (cue) { var m = /^bgm_([a-z0-9]+)_/.exec(cue || ""); if (!m) return ""; var s = SETS.filter(function (x) { return x[0] === m[1]; })[0]; return s ? s[1] : ""; };
        // the closed box (11-24, tester's layout): the small label shows the track's code ("FF7 001", or Game default / Silence /
        // Random), the big one (Story's chapter name) its title, or its set when it has none; the open list keeps the titles
        var codeOf = function (cue) { var m = /^bgm_([a-z0-9]+)_(\w+)$/.exec(cue || ""); if (m) return m[1].toUpperCase() + " " + m[2]; var e = ENTRIES.filter(function (x) { return x.cue === cue; })[0]; return e ? e.label : ""; };
        var titleOf = function (cue) { return TITLES[(cue || "").replace(/^bgm_/, "")] || setOf(cue); };
        var showSet = function (cue) {
          var t = cue === "random" ? randCue : cue;
          var title = titleOf(t), code = codeOf(t);   // a track: code + title ("FF7 012" + name); Game default / Silence: label only
          // 11-28 (Nyx's layout): the code on the left, the title in its own column (TMP <pos>), no "Music:" prefix
          var txt = title ? code + "<pos=30%>" + title : code;
          // 11-28 (Nyx: long titles ran off the box): the title is its own label in a clipped strip right after the code;
          // too long for it, it scrolls sideways (see "the title strip" below). The old one-label layout if the strip fails.
          var strip = false; try { strip = mqBuild(); } catch (e) { mq.failed = true; wlog("! title strip: " + (e.stack || e)); }
          if (setLabel && alive(setLabel)) try { setLabel.method("set_text").invoke(I.string(strip ? code : txt)); } catch (e) {}
          if (strip) try { mqSet(title || ""); } catch (e) { wlog("! title strip text: " + e); }
          hideSel();
        };
        // 11-28: the box's own small label is switched off, not just blanked - the box rewrites it on every select (Nyx:
        // "Hide Music Menu", then re-shown, left that text drawn over the code)
        var hideSel = function () {
          if (!selLabel || !alive(selLabel)) return;
          try { selLabel.method("set_text").invoke(I.string("")); if (selLabel.method("get_enabled").invoke()) selLabel.method("set_enabled").invoke(false); } catch (e) {}
        };
        // the small label: the box's own text that shows the picked entry (found by its text after the first select)
        var findSel = function (want) {
          if (selLabel && alive(selLabel)) return;
          try { var ts = kidsOf(box.method("get_gameObject").invoke(), TMPK); for (var t = 0; t < ts.length; t++) { var x = ts.get(t);
            if (setLabel && x.handle.equals(setLabel.handle)) continue;
            if ((x.method("get_text").invoke().content || "") === want) { selLabel = x; wlog("code label: " + nameOf(x.method("get_gameObject").invoke())); return; } }
          } catch (e) { wlog("! code label: " + e); }
          // fallback: the box's own TMP named "Label" (11-28: by text alone it was missed once and stayed drawn over the code)
          try { var ts2 = kidsOf(box.method("get_gameObject").invoke(), TMPK); for (var t2 = 0; t2 < ts2.length; t2++) { var y = ts2.get(t2);
            if (setLabel && y.handle.equals(setLabel.handle)) continue;
            if (nameOf(y.method("get_gameObject").invoke()) === "Label") { selLabel = y; wlog("code label (by name): Label"); return; } }
          } catch (e) {}
          wlog("! code label: no text \"" + want + "\" in the box");
        };
        // long titles: the big label shrinks to fit on one line
        var fitBig = function () {
          if (!setLabel || !alive(setLabel)) return;
          try { var f = setLabel.method("get_fontSize").invoke(); setLabel.method("set_fontSizeMax").invoke(f); setLabel.method("set_fontSizeMin").invoke(f * 0.45); setLabel.method("set_enableAutoSizing").invoke(true); } catch (e) { wlog("! fit: " + e); }
          try { setLabel.method("set_enableWordWrapping").invoke(false); } catch (e) {}
          // left-align the label: the prefab (Story chapter name) is right-aligned, which pushed the "Music:" line to the
          // right edge once the code label was cleared. 513 = TMP TextAlignmentOptions.MidlineLeft (middle row, left).
          try { setLabel.method("set_alignment").invoke(513); } catch (e) { wlog("! align: " + e); }
          // 11-28: left alignment alone did nothing for Nyx - the label's own rect hugs its text and is pinned to the
          // right. So the rect is stretched across the box (left edge to just before the arrow) and any fitter that
          // resizes it to the text is switched off; the text then starts at the box's left edge.
          try {
            var lgo = setLabel.method("get_gameObject").invoke();
            var cs = lgo.method("GetComponents", 1).overload("System.Type").invoke(UIK.class("UnityEngine.UI.ContentSizeFitter").type.object);
            for (var c = 0; c < cs.length; c++) cs.get(c).method("set_enabled").invoke(false);
            var lrt = setLabel.method("get_transform").invoke(), bw = Number(box.method("get_transform").invoke().method("get_sizeDelta").invoke().field("x").value) || 600;
            var amin = lrt.method("get_anchorMin").invoke(), amax = lrt.method("get_anchorMax").invoke();
            v2set(lrt, "get_anchorMin", "set_anchorMin", 0, amin.field("y").value);
            v2set(lrt, "get_anchorMax", "set_anchorMax", 1, amax.field("y").value);
            v2set(lrt, "get_pivot", "set_pivot", 0, lrt.method("get_pivot").invoke().field("y").value);
            var omin = lrt.method("get_offsetMin").invoke(), omax = lrt.method("get_offsetMax").invoke();
            v2set(lrt, "get_offsetMin", "set_offsetMin", bw * 0.04, omin.field("y").value);
            v2set(lrt, "get_offsetMax", "set_offsetMax", -bw * 0.12, omax.field("y").value);
            wlog("label stretched across the box (box width " + bw.toFixed(0) + ", " + cs.length + " fitter(s) off)");
          } catch (e) { wlog("! label stretch: " + e); }
        };
        // ---- the title strip (11-28, Nyx): the closed box's code stays in the big label, the title gets its own label in a
        // strip that starts just past the widest code ("FF7 000"); the strip clips (RectMask2D). A title wider than the strip
        // scrolls left in a loop (title, gap, title again: seamless), holding 1.5 s at the start of each round.
        var mq = { t: null, trt: null, crt: null, loop: 0, started: 0, failed: false };
        var MQ_SPEED = 45, MQ_HOLD = 1500, MQ_GAP = "\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0";
        var mqPos = null;
        var mqBuild = function () {
          if (mq.t && alive(mq.t) && alive(mq.crt)) return true;
          if (mq.failed || !setLabel || !alive(setLabel)) return false;
          var lgo = setLabel.method("get_gameObject").invoke(), layer = lgo.method("get_layer").invoke(), lrt = setLabel.method("get_transform").invoke();
          var fs = Number(setLabel.method("get_fontSize").invoke());
          try { var fmax = Number(setLabel.method("get_fontSizeMax").invoke()); if (fmax > fs) fs = fmax; setLabel.method("set_enableAutoSizing").invoke(false); setLabel.method("set_fontSize").invoke(fs); } catch (e) {}
          var pref = function (t, s) { return Number(t.method("GetPreferredValues", 1).invoke(I.string(s)).field("x").value); };
          var cw = 0; SETS.forEach(function (s) { try { cw = Math.max(cw, pref(setLabel, s[0].toUpperCase() + " 000")); } catch (e) {} });
          if (!(cw > 0)) cw = fs * 4;
          var clip = mkGo("ffec-title-clip", lrt, layer), crt = clip.method("get_transform").invoke();
          clip.method("AddComponent").overload("System.Type").invoke(UIK.class("UnityEngine.UI.RectMask2D").type.object);
          place(crt, 0, 0, 1, 1, 0); v2set(crt, "get_offsetMin", "set_offsetMin", cw + fs * 0.8, 0);
          var tg = mkGo("ffec-title", crt, layer), trt = tg.method("get_transform").invoke();
          v2set(trt, "get_anchorMin", "set_anchorMin", 0, 0); v2set(trt, "get_anchorMax", "set_anchorMax", 0, 1); v2set(trt, "get_pivot", "set_pivot", 0, 0.5);
          v2set(trt, "get_offsetMin", "set_offsetMin", 0, 0); v2set(trt, "get_offsetMax", "set_offsetMax", 10, 0);
          var t = tg.method("AddComponent").overload("System.Type").invoke(TMPK.type.object);
          try { t.method("set_font").invoke(setLabel.method("get_font").invoke()); } catch (e) {}
          try { t.method("set_fontSharedMaterial").invoke(setLabel.method("get_fontSharedMaterial").invoke()); } catch (e) {}
          t.method("set_fontSize").invoke(fs); t.method("set_alignment").invoke(513); t.method("set_raycastTarget").invoke(false);   // 513 = MidlineLeft
          try { t.method("set_enableWordWrapping").invoke(false); } catch (e) {}
          try { t.method("set_color").invoke(setLabel.method("get_color").invoke()); } catch (e) {}
          if (!mqPos) mqPos = new NativeFunction(RTK.method("set_anchoredPosition", 1).virtualAddress, "void", ["pointer", ["float", "float"], "pointer"]);
          alive(t); alive(trt); alive(crt);   // stamped with their class now (alive() compares it later: reused memory reads dead)
          mq.t = t; mq.trt = trt; mq.crt = crt; mq.pref = function (s) { return pref(t, s); };
          wlog("title strip: starts " + (cw + fs * 0.8).toFixed(0) + " px in (codes up to " + cw.toFixed(0) + " px, font " + fs.toFixed(1) + ")");
          return true;
        };
        var mqSet = function (title) {
          var t = mq.t, w = title ? mq.pref(title) : 0, room = Number(mq.crt.method("get_rect").invoke().field("m_Width").value);
          var shown = title, tw = w; mq.loop = 0;
          if (w > room - 2) { shown = title + MQ_GAP + title; tw = mq.pref(shown); mq.loop = tw - w; }
          t.method("set_text").invoke(I.string(shown));
          v2set(mq.trt, "get_sizeDelta", "set_sizeDelta", tw + 4, mq.trt.method("get_sizeDelta").invoke().field("y").value);
          mqPos(mq.trt.handle, [0, 0], NULL); mq.started = Date.now();
          if (mq.loop) wlog("title scrolls: " + w.toFixed(0) + " px in a " + room.toFixed(0) + " px strip");
        };
        setInterval(function () {
          if (!mq.loop || !mq.t || !boxShown) return;
          I.perform(function () {
            try {
              if (!alive(mq.t)) { mq.t = null; mq.loop = 0; return; }
              var cyc = MQ_HOLD + mq.loop / MQ_SPEED * 1000, p = (Date.now() - mq.started) % cyc;
              mqPos(mq.trt.handle, [p < MQ_HOLD ? 0 : -(p - MQ_HOLD) / 1000 * MQ_SPEED, 0], NULL);
            } catch (e) {}
          }, "main");
        }, 40);
        // 11-28 (owner): titles too long for the open list's rows shrink to fit (TMP auto-size, down to 50%: CC 022 / 026 / 041 the longest) - only our box's
        // rows (a row's parents include "ffec-music-box"; checked once per row object), the closed box is left as it is
        var ROWS = {}, rowLogs = 0;
        try {
          var CELLK = img.class("Command.OutGame.DropdownOptionCell"), LBLOFF = CELLK.field("_labelText").offset;
          var ours1 = function (cp) {
            var k = cp.toString(), cls = cp.readPointer().toString(), r = ROWS[k];
            if (r && r.cls === cls) return r.ours;
            var t = new I.Object(cp).method("get_transform").invoke(), hit = false;
            for (var d = 0; d < 10 && t && !t.isNull(); d++) { if (nameOf(t) === "ffec-music-box") { hit = true; break; } t = t.method("get_parent").invoke(); }
            ROWS[k] = { cls: cls, ours: hit, fit: false };
            return hit;
          };
          HOOK.attach(CELLK.method("RefreshView").virtualAddress, {
            onEnter: function (a) { this.c = a[0]; },
            onLeave: function () {
              try {
                var cp = this.c; if (!cp || cp.isNull() || !ours1(cp)) return;
                var r = ROWS[cp.toString()]; if (r.fit) return;
                var lp = cp.add(LBLOFF).readPointer(); if (lp.isNull()) return;
                var t = new I.Object(lp), fs = Number(t.method("get_fontSize").invoke());
                try { var fmax = Number(t.method("get_fontSizeMax").invoke()); if (t.method("get_enableAutoSizing").invoke() && fmax > fs) fs = fmax; } catch (e) {}
                t.method("set_enableWordWrapping").invoke(false);
                t.method("set_fontSizeMax").invoke(fs); t.method("set_fontSizeMin").invoke(fs * 0.5);
                t.method("set_enableAutoSizing").invoke(true);
                r.fit = true;
                if (rowLogs++ < 2) wlog("list rows: long titles shrink to fit (font " + fs.toFixed(1) + " down to " + (fs * 0.5).toFixed(1) + ")");
              } catch (e) { if (rowLogs++ < 4) wlog("! list row: " + e); }
            }
          });
        } catch (e) { wlog("! list rows: " + e); }
        var fill = function () {
          var LIST = I.corlib.class("System.Collections.Generic.List`1").inflate(DOM);
          var list = LIST.alloc(); list.method(".ctor", 0).invoke();
          var cur = choice(), sel = 0; models = [];
          ENTRIES.forEach(function (e, i) {
            var m = DOM.alloc(); m.method(".ctor", 0).invoke();
            m.method("set_Label").invoke(I.string(e.label)); m.method("set_Index").invoke(i);
            if (e.cue === null) m.field("<IsDisabled>k__BackingField").value = true;
            if (e.cue === cur) sel = i;
            list.method("Add").invoke(m); models.push(m);
          });
          models[sel].method("set_IsSelected").invoke(true);
          box.method("Setup").invoke(list);
          try { box.method("ChangeSelected").invoke(models[sel]); } catch (e) { wlog("! select: " + e); }
          findSel(ENTRIES[sel].label); showSet(ENTRIES[sel].cue);
        };
        // the template from the Story screen's prefab, loaded from Addressables at Home (11-18: no Story visit needed)
        // iOS 11-28 (on-device: a crackle in Home's song when the box was made): the old iOS box's way - the load is started
        // once and read on a later tick when it is done, instead of WaitForCompletion (a ~0.5 s main-thread stall)
        var pendingLoad = null, pendingAt = 0;
        var loadTemplate = function () {
          if (tpl && alive(tpl)) return true;
          var key = ADDR_KEYS[0];
          try {
            if (!pendingLoad) { pendingLoad = addrLoad.invoke(I.string(key)); pendingAt = Date.now(); return false; }
            if (!pendingLoad.method("get_IsDone").invoke()) { if (Date.now() - pendingAt > 20000) { wlog("Addressables: " + key + " - still loading after 20 s, again"); pendingLoad = null; } return false; }
            var go = pendingLoad.method("get_Result").invoke(); pendingLoad = null;
            if (!go || go.isNull()) { wlog("Addressables: " + key + " - nothing"); return false; }
            var ds = kidsOf(go, DP); wlog("Addressables: " + key + " - " + nameOf(go) + ", " + ds.length + " dropdown(s), " + (Date.now() - pendingAt) + " ms");
            if (ds.length) park(ds.get(0));
          } catch (e) { pendingLoad = null; wlog("Addressables: " + key + " - " + String(e).slice(0, 200)); }
          return !!(tpl && alive(tpl));
        };
        var showBox = function (show) {
          if (!box || !alive(box)) return;
          if (!show) try { box.method("CloseOptionImmediate").invoke(); } catch (e) {}
          box.method("get_gameObject").invoke().method("SetActive").invoke(!!show && on);
          boxShown = !!show && on;
        };
        var addBox = function (home) {
          if (box && alive(box)) return;
          box = null; setLabel = null; selLabel = null;
          mq.t = null; mq.loop = 0;   // 11-28 (on-device): the strip belongs to the old box - after a scene change its memory held other objects
          if (!on) return;
          if (!loadTemplate()) { lastTry = 0; return; }        // still loading: the next tick looks again
          // icons first, one per tick (each LoadImage is a main-thread stall; 9 at once was ~0.5 s)
          var need = Object.keys(ICONS).filter(function (n) { return !TEX[n]; });
          if (need.length) { texOf(need[0]); lastTry = 0; return; }
          // Home's visible UI is drawn by its ScreenCanvas; a child of the screen object itself isn't drawn (11-18)
          var ht = home.method("get_transform").invoke(), parent = ht;
          for (var c = 0, n = ht.method("get_childCount").invoke(); c < n; c++) { var k = ht.method("GetChild", 1).invoke(c); if (nameOf(k) === "ScreenCanvas") parent = k; }
          var go = INST.invoke(tpl.method("get_gameObject").invoke(), parent);
          go.method("set_name").invoke(I.string("ffec-music-box"));
          go.method("SetActive").invoke(true);
          box = go.method("GetComponent", 1).overload("System.Type").invoke(DP.type.object); alive(box);
          box.handle.add(DP.field("_displayType").offset).writeS32(1);   // DropdownOption.DisplayType.Up
          var rt = go.method("get_transform").invoke();
          v2set(rt, "get_anchorMin", "set_anchorMin", 1, 0); v2set(rt, "get_anchorMax", "set_anchorMax", 1, 0); v2set(rt, "get_pivot", "set_pivot", 1, 0);
          // the bottom-right corner (11-19, tester's pick; the new-account guide-mission bar is raised above it instead, below)
          v2set(rt, "get_anchoredPosition", "set_anchoredPosition", -26, 8);   // 11-28: was 23.5 (tester: lower)
          try { var ls = rt.method("get_localScale").invoke(); ls.field("x").value = 1; ls.field("y").value = 1; ls.field("z").value = 1; rt.method("set_localScale").invoke(ls); } catch (e) {}
          rt.method("SetAsLastSibling").invoke();
          // as tested 11-18: the copied fade groups fully visible, the list's own canvas drawn over Home
          try { var cgs = kidsOf(go, CGK); for (var g = 0; g < cgs.length; g++) cgs.get(g).method("set_alpha").invoke(1); } catch (e) { wlog("! fade groups: " + e); }
          try { var cvs = kidsOf(go, CVK); for (var v = 0; v < cvs.length; v++) { cvs.get(v).method("set_overrideSorting").invoke(true); cvs.get(v).method("set_sortingOrder").invoke(50 + v); } } catch (e) { wlog("! canvases: " + e); }
          // the second label (Story's chapter name) shows the set of the track playing
          try { var ts = kidsOf(go, TMPK); for (var t = 0; t < ts.length; t++) if (nameOf(ts.get(t).method("get_gameObject").invoke()) === "ChapterNameLabel") { setLabel = ts.get(t); break; } } catch (e) {}
          fitBig();
          fill();
          boxShown = true;
          wlog("box on Home (bottom right, opens upward; " + ENTRIES.length + " entries)");
          // the controls row on a later frame (11-28 iOS: box + list + row in one frame was ~110 ms, a pop in the song)
          later(100, function () { if (!box || !alive(box)) return; try { addControls(go); } catch (e) { wlog("! controls: " + (e.stack || e)); } }, "controls");
        };
        // ---- the controls row (11-28; above the box, Nyx's pick): prev  play/pause  next  shuffle  loop  vol-  BGM nn  vol+
        // Plain uGUI built here (Image + Button + a TextMeshPro label, the box's own font), a child of the box so it
        // shows, hides and goes with it. The box's list opens upward over it (its canvases sort above).
        var ctl = null, ctlKeep = [], ctlLast = "";
        var UAK = core.class("UnityEngine.Events.UnityAction");
        var mkGo = function (name, parent, layer) {
          var g = GOK.alloc(); g.method(".ctor", 1).invoke(I.string(name));
          g.method("AddComponent").overload("System.Type").invoke(RTK.type.object);
          g.method("set_layer").invoke(layer);
          g.method("get_transform").invoke().method("SetParent").overload("UnityEngine.Transform", "System.Boolean").invoke(parent, false);
          return g;
        };
        var place = function (rt, x0, y0, x1, y1, inset) {
          v2set(rt, "get_anchorMin", "set_anchorMin", x0, y0); v2set(rt, "get_anchorMax", "set_anchorMax", x1, y1);
          v2set(rt, "get_offsetMin", "set_offsetMin", inset, inset); v2set(rt, "get_offsetMax", "set_offsetMax", -inset, -inset);
        };
        var colorOf = function (g, r, gg, b, a) { var c = g.method("get_color").invoke(); c.field("r").value = r; c.field("g").value = gg; c.field("b").value = b; c.field("a").value = a; g.method("set_color").invoke(c); };
        // icon textures, made once (hideFlags 32 = DontUnloadUnusedAsset: kept across Home's scene loads)
        var TEX = {}, T2D = core.class("UnityEngine.Texture2D"), LOADIMG = null;
        var texOf = function (n) {
          if (TEX[n] && alive(TEX[n])) return TEX[n];
          if (!ICONS[n]) return null;
          try {
            if (!LOADIMG) LOADIMG = I.domain.assembly("UnityEngine.ImageConversionModule").image.class("UnityEngine.ImageConversion").method("LoadImage", 2);
            var tex = T2D.alloc(); tex.method(".ctor", 2).invoke(2, 2);
            var arr = I.array(I.corlib.class("System.Byte"), unb64(ICONS[n]));
            if (!LOADIMG.invoke(tex, arr)) { wlog("! icon " + n + ": LoadImage failed"); return null; }
            try { tex.method("set_hideFlags").invoke(32); } catch (e) {}
            try { tex.method("set_wrapMode").invoke(1); } catch (e) {}   // 1 = Clamp
            try { tex.ref(true); } catch (e) {}
            TEX[n] = tex; alive(tex);
            return tex;
          } catch (e) { wlog("! icon " + n + ": " + e); return null; }
        };
        var addControls = function (boxGo) {
          var IMG = UIK.class("UnityEngine.UI.Image"), BTN = UIK.class("UnityEngine.UI.Button"), RAW = UIK.class("UnityEngine.UI.RawImage");
          var layer = boxGo.method("get_layer").invoke(), brt = boxGo.method("get_transform").invoke();
          var bh = Number(brt.method("get_sizeDelta").invoke().field("y").value) || 80, h = Math.max(28, bh * 0.5);   // 11-28: was 0.8 - too big, ran into Notices
          var font = null; try { font = setLabel && setLabel.method("get_font").invoke(); } catch (e) {}
          var row = mkGo("ffec-music-controls", brt, layer), rrt = row.method("get_transform").invoke();
          v2set(rrt, "get_anchorMin", "set_anchorMin", 0, 1); v2set(rrt, "get_anchorMax", "set_anchorMax", 1, 1); v2set(rrt, "get_pivot", "set_pivot", 0.5, 0);
          v2set(rrt, "get_sizeDelta", "set_sizeDelta", 0, h); v2set(rrt, "get_anchoredPosition", "set_anchoredPosition", 0, 4);
          // 11-28 (tester): one plain background for the whole row (no edge); the buttons are clear
          var rim = row.method("AddComponent").overload("System.Type").invoke(IMG.type.object); colorOf(rim, 0.04, 0.07, 0.12, 0.88);
          // [key, width share, action] - "vol" is a readout, not a button
          var KEYS = [["prev", 1, function () { step(-1); }], ["play", 1, function () { setPause(!paused, "button"); }], ["next", 1, function () { step(1); }],
                      ["shuf", 1, shuffle], ["loop", 1.3, function () { saveKey("homemusicloop", loopAll ? "one" : "all"); startedAt = Date.now(); pausedMs = 0; wlog("loop -> " + (loopAll ? "all" : "one")); }],
                      ["vdn", 0.8, function () { setVol(-10); }], ["vol", 1.6, null], ["vup", 0.8, function () { setVol(10); }]];
          var total = KEYS.reduce(function (s, k) { return s + k[1]; }, 0), x = 0, texts = {}, raws = {};
          ctlKeep = [];
          KEYS.forEach(function (k) {
            var b = mkGo("ffec-music-" + k[0], rrt, layer), brt2 = b.method("get_transform").invoke();
            place(brt2, x / total, 0, (x + k[1]) / total, 1, 0); x += k[1];
            if (k[2]) {
              var im = b.method("AddComponent").overload("System.Type").invoke(IMG.type.object); colorOf(im, 1, 1, 1, 0);   // clear, still clickable
              var bt = b.method("AddComponent").overload("System.Type").invoke(BTN.type.object); bt.method("set_targetGraphic").invoke(im);
              var fn = k[2], key = k[0];
              // the relabel runs on the next frame (the pump), not inside the game's tap call (iOS, 11-28)
              var d = I.delegate(UAK, function () { try { fn(); } catch (e) { wlog("! button " + key + ": " + e); } later(0, function () { refresh(true); }, "relabel"); });
              ctlKeep.push(d);
              bt.method("get_onClick").invoke().method("AddListener").invoke(d);
            }
            var tg = mkGo("label", brt2, layer); place(tg.method("get_transform").invoke(), 0, 0, 1, 1, 0);
            var t = tg.method("AddComponent").overload("System.Type").invoke(TMPK.type.object);
            if (font && !font.isNull()) t.method("set_font").invoke(font);
            t.method("set_fontSize").invoke(h * 0.55); t.method("set_alignment").invoke(514);   // 514 = TMP Center
            t.method("set_raycastTarget").invoke(false);
            try { t.method("set_enableWordWrapping").invoke(false); } catch (e) {}
            texts[k[0]] = t;
            // the icon: a square RawImage in the middle of the button (the text above stays as the fallback)
            if (k[2]) try {
              var ig = mkGo("icon", brt2, layer), irt = ig.method("get_transform").invoke();
              v2set(irt, "get_anchorMin", "set_anchorMin", 0.5, 0.5); v2set(irt, "get_anchorMax", "set_anchorMax", 0.5, 0.5);
              v2set(irt, "get_sizeDelta", "set_sizeDelta", h * 1.05, h * 1.05);   // 11-28: was 0.62, too small (the PNGs carry their own margin)
              v2set(irt, "get_anchoredPosition", "set_anchoredPosition", 0, 0);
              var ri = ig.method("AddComponent").overload("System.Type").invoke(RAW.type.object);
              ri.method("set_raycastTarget").invoke(false);
              raws[k[0]] = ri;
            } catch (e) { wlog("! icon slot " + k[0] + ": " + e); }
          });
          // iOS (11-28 on-device): an icon texture made for the first time inside a button's tap (the play / "1" icons)
          // stopped the whole relabel there without an error - the volume readout after it froze too. All are made here.
          var made = Object.keys(ICONS).filter(function (n) { return !!texOf(n); });
          if (made.length < Object.keys(ICONS).length) wlog("! icons made " + made.length + " of " + Object.keys(ICONS).length);
          ctl = { row: row, t: texts, r: raws, tex: {} }; alive(row); ctlLast = "";
          refresh(true);
          wlog("controls row above the box (" + KEYS.length + " parts, height " + h.toFixed(0) + ")");
        };
        // the buttons' labels follow the state (pause, loop mode, volume); ASCII-safe glyphs - the game font is CJK
        var refresh = function (force) {
          if (!ctl || !alive(ctl.row)) return;
          hideSel();
          var v = bgmVol();
          var s = { prev: "|<", play: paused ? ">" : "||", next: ">|", shuf: "RND", loop: loopAll ? "ALL" : "1",
                    vdn: "-", vol: v ? (v.mute ? "BGM off" : "BGM " + v.vol) : "BGM ?", vup: "+" };
          // [icon, tint]: white; shuffle lit (blue) when on, dim when off; loop always lit, its icon one / all
          var ON = [0.45, 0.8, 1, 1], W = [1, 1, 1, 0.95], DIM = [1, 1, 1, 0.4];
          var ic = { prev: ["prev", W], play: [paused ? "play" : "pause", W], next: ["next", W], shuf: ["shuffle", shuffleOn ? ON : DIM],
                     loop: [loopAll ? "repeat" : "repeat1", ON], vdn: ["voldown", W], vup: ["volup", W] };
          var sig = JSON.stringify([s, ic]); if (!force && sig === ctlLast) return; ctlLast = sig;
          Object.keys(s).forEach(function (k) {
            var r = ctl.r[k], txt = s[k];
            if (r && ic[k]) try {
              var tex = texOf(ic[k][0]);
              if (tex) {
                if (ctl.tex[k] !== ic[k][0]) { r.method("set_texture").invoke(tex); ctl.tex[k] = ic[k][0]; }
                var c = ic[k][1]; colorOf(r, c[0], c[1], c[2], c[3]); txt = "";
              }
            } catch (e) { wlog("! icon " + k + ": " + e); }
            try { ctl.t[k].method("set_text").invoke(I.string(txt)); } catch (e) {}
          });
        };
        setInterval(function () { if (ctl && boxShown) I.perform(function () { try { refresh(false); } catch (e) {} }, "main"); }, 500);
        // Shown only while Home is on its own Top page. Story, the battle menus, Growth etc. are pages of the same Home
        // screen (HomeContentState: Top = 1), not other screens, so Home's open / close calls don't follow them; and a
        // return from a deeper screen (Growth > Characters) may skip OnOpenComplete (11-18). So: checked 4 times a second
        // - Home alive, on screen and on Top -> the box shown (made if missing); otherwise hidden, its list closed.
        var homeP = null, lastTry = 0, visErrs = 0, preAt = 0;
        // the login's NEW-badge pass (MultiAreaBattleNewArrivalSaveUpdater.UpdateIsNewParameter, the same call
        // no-save-freeze watches) runs after the title was tapped, at the start of the loading stretch before Home.
        // (11-28 on-device: SystemOperator.LoginUserAsync was too early - it runs while the title screen is still up.)
        var loginAt = 0;
        try { HOOK.attach(img.class("Command.Save.MultiAreaBattleNewArrivalSaveUpdater").method("UpdateIsNewParameter", 1).virtualAddress, { onLeave: function () { if (!loginAt) { loginAt = Date.now(); wlog("login: the box is prepared from now"); } } }); }
        catch (e) { wlog("! login hook: " + e + " - the box is prepared at Home"); }
        var keepHome = function (a) { homeP = new I.Object(a[0]); alive(homeP); };
        HOOK.attach(HOMEP.method("ScreenWillOpen").virtualAddress, { onEnter: keepHome });
        HOOK.attach(HOMEP.method("SetEvent").virtualAddress, { onEnter: keepHome });   // iOS 11-28: OnOpenComplete is one instruction (b SetEvent) - too short to hook; the function it jumps to instead
        // 11-19 (tester: the box in the corner covered the new-account guide-mission bar's claim button; the box should
        // stay in the corner): the bar (GuideMissionPopupManager) is raised by "homemusicbarlift" (default 85) when it's
        // set up, while the box is on. Once per bar: its GameObject's name is marked.
        try {
          var GMM = img.tryClass("Command.OutGame.GuideMission.GuideMissionPopupManager");
          if (GMM) HOOK.attach(GMM.method("Setup", 0).virtualAddress, { onEnter: function (a) { this.me = a[0]; }, onLeave: function () {
            try {
              read(); if (!on) return;
              var o = new I.Object(this.me), go = o.method("get_gameObject").invoke(), nm = go.method("get_name").invoke().content || "";
              if (/ \[ffec\]$/.test(nm)) return;
              var lift = 85; try { var jl = JSON.parse(File.readAllText(FF).replace(/^\uFEFF/, "")).homemusicbarlift; if (typeof jl === "number" && jl >= 0 && jl < 400) lift = jl; } catch (e) {}
              var rt = o.method("get_transform").invoke(), ap = rt.method("get_anchoredPosition").invoke(), y0 = ap.field("y").value;
              ap.field("y").value = y0 + lift; rt.method("set_anchoredPosition").invoke(ap);
              go.method("set_name").invoke(I.string(nm + " [ffec]"));
              wlog("guide-mission bar raised " + lift + " above the box (y " + y0.toFixed(1) + " -> " + (y0 + lift).toFixed(1) + ")");
            } catch (e) { wlog("! guide-mission bar: " + e); }
          } });
          else wlog("no GuideMissionPopupManager - guide-mission bar left as is");
        } catch (e) { wlog("! guide-mission bar hook: " + e); }
        var lastSeen = "";
        var onTop = function () {
          var st = null, act = null, why = "";
          if (!on) why = "off"; else if (!homeP) why = "no Home seen"; else if (!alive(homeP)) why = "Home gone";
          else try {
            // the bridge returns the enum boxed (an object): its number is the enum's value__ field
            var sv = homeP.method("get_CurrentContentState").invoke();
            st = typeof sv === "object" && sv !== null ? Number(sv.field("value__").value) : Number(sv);
            act = !!homeP.method("get_gameObject").invoke().method("get_activeInHierarchy").invoke();
            why = "Home page " + st + (st === 1 ? " (Top)" : "") + (act ? "" : ", not on screen");
          } catch (e) { why = "! " + e; }
          if (why !== lastSeen) { lastSeen = why; wlog("visibility: " + why); }
          return st !== null && Number(st) === 1 && !!act;
        };
        setInterval(function () { I.perform(function () {
          try {
            var top = onTop();
            boxShown = !!(top && on && box && alive(box));
            // iOS 11-28 (owner: the box came ~5 s after Home): the template's load (in the background) and the icons (one per
            // tick, ~15 ms each) are made ahead, from the title on - at Home the box is only copied and filled
            // 11-28 (owner: a new pop on the title screen with the preload running there): it starts 1.5 s after the login
            // instead - the loading stretch before Home (~20 s), with no title music to disturb
            if (on && !top && !(box && alive(box)) && loginAt && Date.now() - loginAt > 1500) {
              if (!(tpl && alive(tpl))) { if (Date.now() - preAt > 2000 || pendingLoad) { preAt = Date.now(); loadTemplate(); } }
              else if (Date.now() - preAt > 750) { preAt = Date.now(); var need0 = Object.keys(ICONS).filter(function (n) { return !TEX[n]; }); if (need0.length) texOf(need0[0]); }   // slowly: one icon every 0.75 s
            }
            if (top && (!box || !alive(box))) { if (Date.now() - lastTry > 5000) { lastTry = Date.now(); addBox(homeP); } return; }
            if (box && alive(box) && !!box.method("get_gameObject").invoke().method("get_activeSelf").invoke() !== top) showBox(top);
          } catch (e) { if (visErrs++ < 5) wlog("! visibility: " + e); }
        }, "main"); }, 250);
        // a pick in our box
        HOOK.attach(DP.method("<SetupEvent>b__44_3").virtualAddress, { onEnter: function (a) {
          if (!box || !a[0].equals(box.handle)) return;
          try {
            var i = new I.Object(a[1]).method("get_Index").invoke(), e = ENTRIES[i];
            if (!e || e.cue === null) return;
            if (e.cue === "hide") { setOn(false); try { showBox(false); } catch (hx) {} wlog("box hidden via menu, song keeps playing (re-show in Reunion Mods > Menu Behaviour > Music Box on Home)");
              later(0, function () { var c = choice(); selectIn(c); showSet(c); }, "unselect hide"); return; }   // the box keeps the song, not "Hide"
            setPause(false, "new pick"); save(e.cue); live = null; startedAt = Date.now(); pausedMs = 0; showSet(e.cue);
            later(0, function () { showSet(e.cue); }, "labels");   // after the box writes the picked title into its label
            wlog("picked " + (e.name || e.label));
          } catch (err) { wlog("! pick: " + err); }
        } });
        // Addressables: the screens' prefabs are built into the app (not in the download catalog, not in Resources)
        var ADDR_KEYS = ["Screen/Story/pfb_out_game_screen_story_select"], addrLoad = null;
        try {
          var ADDR = I.domain.assembly("Unity.Addressables").image.class("UnityEngine.AddressableAssets.Addressables");
          var la = ADDR.methods.filter(function (m) { return m.name === "LoadAssetAsync" && m.isGeneric && m.parameterCount === 1 && m.parameters[0].type.name === "System.Object"; })[0];
          addrLoad = la.inflate(core.class("UnityEngine.GameObject"));
        } catch (e) { wlog("! Addressables: " + e); }
        wlog("ready (on=" + on + ", " + hooked + " BGM player methods, " + (ENTRIES.length - 2 - SETS.length) + " tracks)");
      } catch (e) { wlog("NOT installed: " + (e.stack || e)); }
    });
  }
  // iOS: the Mods tab's switch, live (as every iOS mod)
  var prevOnFlag = globalThis.ffecOnFlag;
  globalThis.ffecOnFlag = function (k, v) { if (prevOnFlag) try { prevOnFlag(k, v); } catch (e) {} if (k === "homemusic") { readAt = 0; wlog("homemusic -> " + v); } };
  read();
  install();
})();
