/* ffec-bundled-blank.js — VANILLA / FROZEN HANDOFF BUILD (mods disabled)
 *
 * This is the baked bundle for the tester's clean build. It ships NO mods: the loader runs this no-op so the game
 * boots exactly like the stock game, and the companion Frameworks/ffec-frozen marker makes the loader never run or
 * fetch a server update (not even one already cached), so the server can't push mods that crash the game.
 *
 * To turn mods ON later (no reinstall):
 *   - our mods:   drop a real bundle at  <app>/Documents/ffec/ffec-mods.js   (Files app). It wins over everything.
 *   - the server: drop an empty file at  <app>/Documents/ffec/allow-update   to let the server serve again.
 */
try { send('[loader] vanilla build: mods disabled (frozen; server updates off)'); } catch (e) {}
