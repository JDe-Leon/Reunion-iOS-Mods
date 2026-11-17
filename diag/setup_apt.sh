#!/usr/bin/env bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
export NEEDRESTART_MODE=a
echo "[*] apt-get update"
apt-get update -y
echo "[*] apt-get install build deps"
apt-get install -y git perl build-essential curl rsync fakeroot zip unzip xz-utils ca-certificates
echo "APT_DONE_OK"
