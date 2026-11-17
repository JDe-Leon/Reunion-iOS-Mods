#!/usr/bin/env bash
# Compile ffec_diag.c -> libffecmods.dylib using the distro clang + lld + iOS SDK sysroot.
LOG="/mnt/c/Ever Crisis/ff7ec-ios-build/diag/compile.log"
exec > >(tee "$LOG") 2>&1
set -uo pipefail

if [ ! -f /root/ios-sdk.env ]; then echo "NO_SDK_ENV (run setup_toolchain.sh first)"; exit 1; fi
source /root/ios-sdk.env            # sets IOS_SDK
echo "[*] IOS_SDK=$IOS_SDK"
[ -d "$IOS_SDK" ] || { echo "SDK dir missing"; exit 1; }

SRC="/mnt/c/Ever Crisis/ff7ec-ios-build/diag/ffec_diag.c"
OUTDIR="/mnt/c/Ever Crisis/ff7ec-ios-build/diag/out"
mkdir -p "$OUTDIR"

COMMON=( -isysroot "$IOS_SDK" -dynamiclib -O2 -fuse-ld=lld
         -Wl,-install_name,@executable_path/Frameworks/libffecmods.dylib
         -Wl,-undefined,dynamic_lookup -miphoneos-version-min=13.0 )

echo "[*] compile arm64"
if clang -target arm64-apple-ios13.0 "${COMMON[@]}" -o "$OUTDIR/libffecmods.arm64.dylib" "$SRC"; then
  echo "ARM64_OK"
else
  echo "ARM64_FAIL"; exit 1
fi

echo "[*] compile arm64e (optional)"
if clang -target arm64e-apple-ios13.0 "${COMMON[@]}" -o "$OUTDIR/libffecmods.arm64e.dylib" "$SRC" 2>/dev/null; then
  echo "ARM64E_OK; creating fat dylib"
  llvm-lipo -create "$OUTDIR/libffecmods.arm64.dylib" "$OUTDIR/libffecmods.arm64e.dylib" -output "$OUTDIR/libffecmods.dylib" 2>/dev/null \
    || cp "$OUTDIR/libffecmods.arm64.dylib" "$OUTDIR/libffecmods.dylib"
else
  echo "ARM64E_FAIL; using arm64-only (loads fine in an arm64e process)"
  cp "$OUTDIR/libffecmods.arm64.dylib" "$OUTDIR/libffecmods.dylib"
fi

echo "[*] result file:"
( file "$OUTDIR/libffecmods.dylib" 2>/dev/null ) || true
( llvm-lipo -info "$OUTDIR/libffecmods.dylib" 2>/dev/null ) || true
echo "[*] install_name / Mach-O sanity:"
( llvm-otool -l "$OUTDIR/libffecmods.dylib" 2>/dev/null | grep -A2 -i 'LC_ID_DYLIB\|__interpose' | head -20 ) || true
ls -la "$OUTDIR/libffecmods.dylib"
echo "COMPILE_DONE"
