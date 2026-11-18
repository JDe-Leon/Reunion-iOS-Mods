/* PC test for the loader's updater (Frameworks/ffec-loader.js) on a LISTEN build, appended after the mods bundle:
 *   cat drop/ffec-mods.js diag/loader-test.js Frameworks/ffec-loader.js diag/loader-test-run.js > drop/ffec-mods-loadertest.js
 * Runs only the updater, into Library/ffec-upd-test, against the live server (no script is picked or run). */
globalThis.__ffecLoaderTest = true;
