#!/bin/bash
# Copyright (c) ModelScope Contributors. All rights reserved.

# On-host update step of the push-to-deploy pipeline. CI rsyncs the TrainBench source tree to
# /opt/trainbench/webui, then runs this script over ssh: install node deps, bundle skills,
# restart the service. Python env (server-setup.sh) is NOT touched here — it moves slower
# than the TrainBench and is updated by re-running server-setup.sh.
set -euxo pipefail
cd /opt/trainbench/webui

npm ci --no-audit --no-fund

# Skills: single source of truth is the swift repo's skills/; fetch-skills defaults to
# main and falls back to dev-swift-v5 while main is pre-5.0.
node scripts/fetch-skills.mjs

systemctl restart TrainBench
systemctl --no-pager --lines=0 status TrainBench >/dev/null
echo DEPLOY_DONE
