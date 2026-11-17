#!/usr/bin/env bash
LOG="/mnt/c/Ever Crisis/ff7ec-ios-build/diag/theos_install.log"
exec > >(tee "$LOG") 2>&1
set -uo pipefail
export THEOS=/root/theos
echo "[*] theos install starting $(date)"
bash -c "$(curl -fsSL https://raw.githubusercontent.com/theos/theos/master/bin/install-theos)"
echo "[*] install-theos returned $?"
if [ ! -d "$THEOS/.git" ]; then
  echo "[*] fallback: manual clone"
  git clone --recursive https://github.com/theos/theos.git "$THEOS"
fi
echo "[*] ---- verify ----"
ls -d "$THEOS"/toolchain/*/iphone/bin 2>/dev/null || echo "NO_TOOLCHAIN_BIN"
ls "$THEOS"/toolchain/*/iphone/bin/clang 2>/dev/null && echo "CLANG_FOUND" || echo "NO_CLANG"
ls -d "$THEOS"/sdks/*.sdk 2>/dev/null || echo "NO_SDKS"
echo "THEOS_SETUP_DONE $(date)"
