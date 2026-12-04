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
#
# Runtime (docker run -e; the Studio: environment_variables in ms_deploy.json):
#   PORT                     listen port; the Studio requires 7860 (default 7860)
#   TRAINBENCH_MODE=expo     exhibition mode: settings stay in the visitor's browser, training is remote-only
#   MS_TOKEN / HF_TOKEN      platform tokens (normal mode only: they fill empty settings fields and are
#                            never written back or echoed; expo keeps tokens per browser session)
#   TRAINBENCH_HUB=ms|hf     hub for model/dataset downloads (default modelscope)
#   TRAINBENCH_HOME          data root; keep it on a persistent volume (/mnt/workspace on the Studio)
#   TRAINBENCH_ALLOWED_HOSTS extra Host names of the proxy in front (comma-separated; 'true' = any)
#
# Local training (mode=local/code/ray on this host) needs python + ms-swift in the image: derive
# from this image, pip install ms-swift, set SWIFT_PYTHON and start through scripts/start.mjs.

FROM node:22-bookworm-slim

ARG NPM_REGISTRY=https://registry.npmmirror.com
ARG TRAINBENCH_REPO=https://github.com/modelscope/trainbench.git
ARG TRAINBENCH_REF=main
ARG SWIFT_SKILLS_REPO
ARG MODELSCOPE_SKILLS_REPO
ARG HF_SKILLS_REPO
ARG FETCH_SKILLS=1

# git: clone and skills bundle; procps: pgrep/ps for task adoption at startup
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates procps \
  && rm -rf /var/lib/apt/lists/*

RUN git clone --depth 1 --branch "${TRAINBENCH_REF}" "${TRAINBENCH_REPO}" /opt/trainbench

WORKDIR /opt/trainbench/webui
RUN npm ci --no-audit --no-fund --registry="${NPM_REGISTRY}"
RUN if [ "${FETCH_SKILLS}" = "1" ]; then \
      SWIFT_SKILLS_REPO="${SWIFT_SKILLS_REPO}" MODELSCOPE_SKILLS_REPO="${MODELSCOPE_SKILLS_REPO}" HF_SKILLS_REPO="${HF_SKILLS_REPO}" \
        node scripts/fetch-skills.mjs; \
    fi

ENV PORT=7860 \
    TRAINBENCH_HOME=/mnt/workspace/.trainbench
EXPOSE 7860

# vite directly rather than the `trainbench` bin (scripts/start.mjs): the bin's pre-start gate
# requires ms-swift in the python environment, which this image does not have; expo needs none.
CMD ["sh", "-c", "exec ./node_modules/.bin/vite --host 0.0.0.0 --port \"${PORT}\" --strictPort"]
