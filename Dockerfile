# Copyright (c) ModelScope Contributors. All rights reserved.

# TrainBench container image: clone, install, bundle skills, serve. For hosts that build a
# Dockerfile kept in a repository (ModelScope Studio docker SDK, any container platform).
# There is no separate build step or backend process: the whole backend (train/eval/deploy
# executors, model config, OpenAI proxy) is middleware inside the vite dev server, so
# "compile" is `npm ci` plus the skills bundle and "start" is vite itself.
#
# Build time (docker build --build-arg; the Studio build takes no arguments, defaults apply):
#   TRAINBENCH_REPO          TrainBench git repository (default github modelscope/trainbench)
#   TRAINBENCH_REF           branch or tag to clone (default main)
#   NPM_REGISTRY             npm registry (default npmmirror; use https://registry.npmjs.org elsewhere)
#   SWIFT_SKILLS_REPO / MODELSCOPE_SKILLS_REPO / HF_SKILLS_REPO
#                            mirrors of the three skills sources (default github)
#   FETCH_SKILLS=0           skip the skills bundle when the build host cannot reach those repos;
#                            skills must then be mounted or copied into webui/public/skills
#   INSTALL_SWIFT=0          skip the python stack (a small image for remote-only use)
#   SWIFT_REPO / TWINKLE_REPO git repositories of the python stack (default github modelscope)
#   SWIFT_V5_BRANCH          branch used while swift main is pre-5.0 (default dev-swift-v5)
#   PIP_INDEX_URL            PyPI index (default the Aliyun mirror)
#   TORCH_INDEX_URL          torch wheel index (default CPU; a GPU build needs a CUDA index)
#
# Python stack (INSTALL_SWIFT=1): swift main is cloned and its version.py decides - major >= 5 installs
# main, otherwise SWIFT_V5_BRANCH; twinkle is taken from the branch swift landed on. The v5 branch
# ships twinkle-client as a separate package (twinkle_cs/client), main has it merged into twinkle-kit,
# so the client is installed only when that directory exists. venv at /opt/swift-venv, sources at /opt/src.
#
# Runtime (docker run -e; the Studio: environment_variables in ms_deploy.json):
#   PORT                     listen port; the Studio requires 7860 (default 7860)
#   TRAINBENCH_MODE=expo     exhibition mode: settings stay in the visitor's browser, training is remote-only
#   MS_TOKEN / HF_TOKEN      platform tokens (normal mode only: they fill empty settings fields and are
#                            never written back or echoed; expo keeps tokens per browser session)
#   TRAINBENCH_HUB=ms|hf     hub for model/dataset downloads (default modelscope)
#   TRAINBENCH_HOME          data root; keep it on a persistent volume (/mnt/workspace on the Studio)
#   TRAINBENCH_ALLOWED_HOSTS extra Host names of the proxy in front (comma-separated; 'true' = any)
#   SWIFT_PYTHON             python for task subprocesses (default /opt/swift-venv/bin/python when installed)
#
# Local training (mode=local/code/ray on this host) additionally needs the training stack itself
# (CUDA torch, GPU drivers) in the runtime environment; remote and expo modes need none of it.

FROM node:22-bookworm-slim

ARG NPM_REGISTRY=https://registry.npmmirror.com
ARG TRAINBENCH_REPO=https://github.com/modelscope/trainbench.git
ARG TRAINBENCH_REF=main
ARG SWIFT_SKILLS_REPO
ARG MODELSCOPE_SKILLS_REPO
ARG HF_SKILLS_REPO
ARG FETCH_SKILLS=1
ARG INSTALL_SWIFT=1
ARG SWIFT_REPO=https://github.com/modelscope/ms-swift.git
ARG TWINKLE_REPO=https://github.com/modelscope/twinkle.git
ARG SWIFT_V5_BRANCH=dev-swift-v5
ARG PIP_INDEX_URL=https://mirrors.aliyun.com/pypi/simple/
ARG TORCH_INDEX_URL=https://download.pytorch.org/whl/cpu

# git: clone and skills bundle; procps: pgrep/ps for task adoption at startup;
# python3/python3-venv: the swift stack's interpreter
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates procps python3 python3-venv \
  && rm -rf /var/lib/apt/lists/*

RUN git clone --depth 1 --branch "${TRAINBENCH_REF}" "${TRAINBENCH_REPO}" /opt/trainbench

WORKDIR /opt/trainbench/webui
RUN npm ci --no-audit --no-fund --registry="${NPM_REGISTRY}"
RUN if [ "${FETCH_SKILLS}" = "1" ]; then \
      SWIFT_SKILLS_REPO="${SWIFT_SKILLS_REPO}" MODELSCOPE_SKILLS_REPO="${MODELSCOPE_SKILLS_REPO}" HF_SKILLS_REPO="${HF_SKILLS_REPO}" \
        node scripts/fetch-skills.mjs; \
    fi

# Python stack: venv with CPU torch first (so the editable installs do not pull a CUDA build),
# then twinkle-kit, twinkle-client (v5 branch layout only), ms-swift - all editable from source.
# torch goes through --extra-index-url, not --index-url: the torch index alone cannot serve
# every dependency and build tool, and a +cpu build outranks the same PyPI version in pip's ordering.
RUN if [ "${INSTALL_SWIFT}" = "1" ]; then set -eu; \
      git clone --depth 1 --branch main "${SWIFT_REPO}" /opt/src/ms-swift; \
      if python3 -c "import sys; exec(open('/opt/src/ms-swift/swift/version.py').read()); sys.exit(0 if int(__version__.split('.')[0]) >= 5 else 1)"; then \
        swift_ref=main; \
      else \
        swift_ref="${SWIFT_V5_BRANCH}"; \
        git -C /opt/src/ms-swift fetch --depth 1 origin "${swift_ref}"; \
        git -c advice.detachedHead=false -C /opt/src/ms-swift checkout FETCH_HEAD; \
      fi; \
      git clone --depth 1 --branch "${swift_ref}" "${TWINKLE_REPO}" /opt/src/ms-swift/twinkle; \
      python3 -m venv /opt/swift-venv; \
      /opt/swift-venv/bin/pip install --no-cache-dir --upgrade pip && /opt/swift-venv/bin/pip install --no-cache-dir --extra-index-url "${TORCH_INDEX_URL}" torch; \
      /opt/swift-venv/bin/pip install --no-cache-dir -e /opt/src/ms-swift/twinkle; \
      if [ -d /opt/src/ms-swift/twinkle/twinkle_cs/client ]; then \
        /opt/swift-venv/bin/pip install --no-cache-dir -e /opt/src/ms-swift/twinkle/twinkle_cs/client; \
      fi; \
      /opt/swift-venv/bin/pip install --no-cache-dir -e /opt/src/ms-swift; \
      /opt/swift-venv/bin/python -c "import swift, twinkle, twinkle_client, torch; print('swift', swift.__version__)"; \
    fi

ENV PORT=7860 \
    TRAINBENCH_HOME=/mnt/workspace/.trainbench
EXPOSE 7860

# vite directly rather than the `trainbench` bin (scripts/start.mjs): the bin's pre-start gate
# requires ms-swift, which INSTALL_SWIFT=0 leaves out; the stack is only needed once local tasks run.
# SWIFT_PYTHON points task subprocesses at the venv when it was installed.
CMD ["sh", "-c", "if [ -z \"${SWIFT_PYTHON}\" ] && [ -x /opt/swift-venv/bin/python ]; then export SWIFT_PYTHON=/opt/swift-venv/bin/python; fi; exec ./node_modules/.bin/vite --host 0.0.0.0 --port \"${PORT}\" --strictPort"]
