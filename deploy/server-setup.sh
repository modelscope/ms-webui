#!/bin/bash
# Copyright (c) ModelScope Contributors. All rights reserved.

# One-time host provisioning for the managed TrainBench deployment.
# Target: a GPU-less Linux host (training drives a remote twinkle-server, so CPU torch suffices).
# Layout produced:
#   /opt/trainbench/          TrainBench source tree (rsync'd by CI; see deploy.sh)
#   /opt/swift-venv/         python 3.12 venv with the swift v5 stack (editable installs)
#   /opt/src/ms-swift[/twinkle]   source checkouts the venv installs point at
#   systemd unit trainbench.service (see trainbench.service in this directory)
#
# Re-run safety: steps are idempotent (installs guarded, venv/clone reuse existing paths).
set -euxo pipefail
export DEBIAN_FRONTEND=noninteractive

apt-get update -qq
apt-get install -y -qq nodejs npm git rsync curl build-essential
node -v

# Python 3.12 via uv (recent distro pythons can be newer than the swift stack supports)
curl -LsSf https://astral.sh/uv/install.sh | sh
export PATH="/root/.local/bin:$PATH"
uv python install 3.12
[ -d /opt/swift-venv ] || uv venv --seed /opt/swift-venv --python 3.12
export VIRTUAL_ENV=/opt/swift-venv
export PATH="/opt/swift-venv/bin:$PATH"

# Sources: default to main; fall back to dev-swift-v5 while main is pre-5.0
# (twinkle nested in ms-swift, same layout as the dev machine).
mkdir -p /opt/src
if [ ! -d /opt/src/ms-swift ]; then
  git clone --depth 1 https://github.com/modelscope/ms-swift.git /opt/src/ms-swift
  if ! grep -q "^__version__ = '5" /opt/src/ms-swift/swift/version.py; then
    git -C /opt/src/ms-swift fetch --depth 1 origin dev-swift-v5
    git -C /opt/src/ms-swift checkout FETCH_HEAD
  fi
fi
if [ ! -d /opt/src/ms-swift/twinkle ]; then
  git clone --depth 1 https://github.com/modelscope/twinkle.git /opt/src/ms-swift/twinkle
  if [ ! -f /opt/src/ms-swift/twinkle/VERSION ] || ! grep -q '^1' /opt/src/ms-swift/twinkle/VERSION; then
    git -C /opt/src/ms-swift/twinkle fetch --depth 1 origin dev-swift-v5
    git -C /opt/src/ms-swift/twinkle checkout FETCH_HEAD
  fi
fi

# CPU torch first so the editable installs do not pull the CUDA build
pip install --no-cache-dir torch --index-url https://download.pytorch.org/whl/cpu
pip install --no-cache-dir -e /opt/src/ms-swift/twinkle
pip install --no-cache-dir -e /opt/src/ms-swift
pip install --no-cache-dir tinker==0.16.1

python -c "import swift, twinkle, torch; print('stack ok')"

# Service (installs the unit shipped next to this script)
mkdir -p /opt/trainbench
cp "$(dirname "$0")/trainbench.service" /etc/systemd/system/trainbench.service
systemctl daemon-reload
systemctl enable TrainBench
echo SETUP_DONE
