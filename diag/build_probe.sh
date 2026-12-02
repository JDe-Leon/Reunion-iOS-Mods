#!/usr/bin/env bash
# Build a source -> out/<outname> with the WSL distro clang + iOS SDK sysroot.
# Usage: build_probe.sh <src.c> [out_dylib_name]   (install_name stays libffecmods.dylib either way)
set -uo pipefail
SDK=/root/ios-sdk/iPhoneOS16.5.sdk
SRCNAME="${1:-ffec_probe.c}"
OUTNAME="${2:-libffecmods.dylib}"
SRC="/mnt/c/Ever Crisis/ff7ec-ios-build/diag/$SRCNAME"
OUT="/mnt/c/Ever Crisis/ff7ec-ios-build/diag/out"
mkdir -p "$OUT"
echo "[*] SDK=$SDK  SRC=$SRCNAME  OUT=$OUTNAME"
[ -d "$SDK" ] || { echo "SDK_MISSING"; exit 1; }
clang -target arm64-apple-ios13.0 -isysroot "$SDK" -dynamiclib -O2 -fuse-ld=lld \
  -fblocks -framework Foundation -lobjc \
  -Wl,-install_name,@executable_path/Frameworks/libffecmods.dylib \
  -Wl,-undefined,dynamic_lookup -miphoneos-version-min=13.0 \
  -o "$OUT/$OUTNAME" "$SRC"
rc=$?
echo "CLANG_EXIT=$rc"
[ $rc -eq 0 ] || exit $rc
ls -la "$OUT/$OUTNAME"
file "$OUT/$OUTNAME"
echo "BUILD_OK"
