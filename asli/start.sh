#!/usr/bin/env bash
# 🧪 Asli AWS — AWS Emulator + bridge ek command mein (sudo nahi chahiye).
#   ./asli/start.sh           → emulator + bridge, phir browser mein http://127.0.0.1:8791/#asli
#   ./asli/start.sh --check   → sirf setup check karo, kuch start mat karo
# Pehli baar: ~240 MB AWS Emulator package download hota hai aur asli/.venv mein AWS CLI install hota hai (2–3 minute).
set -euo pipefail
cd "$(dirname "$0")"

ARCH=$(uname -m)
case "$ARCH" in
  x86_64) DEB=aws-emulator_amd64.deb ;;
  aarch64|arm64) DEB=aws-emulator_arm64.deb ;;
  *) echo "❌ AWS Emulator sirf 64-bit Linux (x86_64 / aarch64) par chalta hai. Yeh machine: $ARCH" >&2; exit 1 ;;
esac
[ "$(uname -s)" = Linux ] || { echo "❌ Linux (ya WSL) chahiye. Mac/Windows par WSL ya Docker use karo." >&2; exit 1; }
for tool in curl dpkg-deb python3 node; do
  command -v "$tool" >/dev/null || { echo "❌ '$tool' nahi mila. Pehle install karo." >&2; exit 1; }
done

EMU=.emulator/opt/aws-emulator/bin/aws-emulator
if [ ! -x "$EMU" ]; then
  echo "▶ pehli baar: AWS Emulator download ho raha hai (~240 MB)..."
  mkdir -p .emulator
  curl -fL --progress-bar "https://downloads.aws.com/aws-emulator/packages/aws-emulator/LTS/latest/$DEB" -o .emulator/emulator.deb
  dpkg-deb -x .emulator/emulator.deb .emulator
  rm -f .emulator/emulator.deb
fi
echo "✅ $("$EMU" -v 2>&1 | head -1)"

if [ ! -x .venv/bin/aws ]; then
  echo "▶ pehli baar: asli/.venv mein AWS CLI install ho raha hai..."
  python3 -m venv .venv
  .venv/bin/pip install -q "awscli==1.46.2"
fi
echo "✅ $(.venv/bin/aws --version 2>&1)"

[ "${1:-}" = "--check" ] && { echo "✅ Setup theek hai."; exit 0; }
exec node bridge.js
