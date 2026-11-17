# Compiled self-exit catcher — build & run

Goal: name the exact function that makes FF7EC voluntarily exit ~2s after launch,
deterministically (no Frida, no attach race), by compiling `ffec_diag.c` into the
`libffecmods.dylib` the app already loads.

## 0. One-time: WSL + theos (gives the arm64 iOS toolchain)
Windows (admin terminal), then reboot:
```
wsl --install
```
In Ubuntu:
```
sudo apt update && sudo apt install -y git perl build-essential curl rsync
bash -c "$(curl -fsSL https://raw.githubusercontent.com/theos/theos/master/bin/install-theos)"
# re-open the shell so $THEOS is set (installs toolchain + iPhoneOS SDK)
```

## 1. Compile the dylib (in WSL)
```
cd /mnt/c/Ever\ Crisis/ff7ec-ios-build/diag
SDK=$(ls -d $THEOS/sdks/iPhoneOS*.sdk | tail -1)
$THEOS/toolchain/linux/iphone/bin/clang \
  -arch arm64 -arch arm64e -isysroot "$SDK" \
  -dynamiclib -O2 -framework Foundation -lobjc \
  -install_name @executable_path/Frameworks/libffecmods.dylib \
  -o libffecmods.dylib ffec_diag.c
$THEOS/toolchain/linux/iphone/bin/lipo -info libffecmods.dylib   # expect: arm64 arm64e
```

## 2. Assemble the IPA (Windows, Claude will script this)
Take the existing modded IPA layout and:
- replace `Payload/FF7EC.app/Frameworks/libffecmods.dylib` with the compiled one,
- keep `Payload/FF7EC.app/FF7EC` = `FF7EC.patched` (has the LC_LOAD_DYLIB),
- DELETE the loose `Frameworks/libffecmods.config` and `Frameworks/ffec-mods.js` (not used here),
- confirm Info.plist has `UIFileSharingEnabled` + `LSSupportsOpeningDocumentsInPlace` (already set in prior builds),
- drop any stale `_CodeSignature`,
- zip as `FF7EC-cdiag-unsigned.ipa`.

## 3. Sign + install + run
- Sideloadly: sign `FF7EC-cdiag-unsigned.ipa` (free Apple ID, same App ID as before), install.
- Launch; let it grey-screen and quit (~2s).

## 4. Retrieve the result
- 3uTools (or Finder) → the app's Documents → pull `ffdiag.log`.
- The block under `>>> exit` / `abort` / `__cxa_throw` / `objc_exception_throw` is the
  backtrace of the self-quit. The `[img]` lines give module bases to convert addresses
  to module+offset. Send `ffdiag.log` contents back for patching.

If `ffdiag.log` shows ONLY the `=== ffec_diag loaded ===` heartbeat and no `>>>` block,
the quit happens before our constructor (a +load/static-init earlier in load order) — then
we move the hook earlier or patch the metadata route instead.
