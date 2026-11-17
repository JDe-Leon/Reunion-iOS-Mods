#!/usr/bin/env bash
LOG="/mnt/c/Ever Crisis/ff7ec-ios-build/diag/toolchain_setup.log"
exec > >(tee "$LOG") 2>&1
set -uo pipefail
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a

echo "[*] install clang / lld / llvm (distro-native cross compiler)"
apt-get install -y clang lld llvm
echo "[*] clang version:"; clang --version | head -2
echo "[*] aarch64 target present:"; clang -print-targets | grep -i aarch64 || echo "NO_AARCH64"

SDKDIR=/root/ios-sdk
echo "[*] fetching ONE iOS SDK sysroot (sparse, blobless) into $SDKDIR"
rm -rf "$SDKDIR"
git clone --filter=blob:none --no-checkout --depth 1 https://github.com/theos/sdks.git "$SDKDIR"
cd "$SDKDIR"
echo "[*] iOS SDKs available in repo:"
git ls-tree -d --name-only HEAD | grep -i '^iPhoneOS' | sort
PICK=$(git ls-tree -d --name-only HEAD | grep -iE '^iPhoneOS1[6-9].*\.sdk$' | sort -V | tail -1)
if [ -z "$PICK" ]; then PICK=$(git ls-tree -d --name-only HEAD | grep -i '^iPhoneOS' | sort -V | tail -1); fi
echo "[*] picked SDK: $PICK"
git sparse-checkout init --cone
git sparse-checkout set "$PICK"
git checkout
echo "[*] SDK top-level:"; ls "$SDKDIR/$PICK" 2>/dev/null | head
echo "[*] libSystem stub present:"; ls "$SDKDIR/$PICK"/usr/lib/libSystem*.tbd 2>/dev/null || echo "NO_LIBSYSTEM_TBD"
printf 'IOS_SDK=%s\n' "$SDKDIR/$PICK" > /root/ios-sdk.env
cat /root/ios-sdk.env
echo "TOOLCHAIN_SETUP_DONE"
