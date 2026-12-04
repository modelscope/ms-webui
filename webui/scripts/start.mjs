#!/usr/bin/env node
// Copyright (c) ModelScope Contributors. All rights reserved.

// The `TrainBench` bin: environment gate, then the full vite server.
//
// The TrainBench's backend (train/eval/deploy executors, model config, the OpenAI proxy) lives in
// the vite dev-server middleware — so "starting the TrainBench" means starting vite itself from the
// package's own source. The gate first: check-swift exits non-zero with an actionable message
// when the driven python environment lacks ms-swift >= 5.0, and we stop before binding a port.
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const trainbenchRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

const gate = spawnSync(process.execPath, [join(trainbenchRoot, 'scripts', 'check-swift.mjs')], {
  stdio: 'inherit',
});
if (gate.status !== 0) {
  process.exit(gate.status ?? 1);
}

const { createServer } = await import('vite');
const server = await createServer({
  root: trainbenchRoot,
  /* --host: a packaged install is typically driven from another machine / container */
  server: {
    host: true,
    /* PORT pins the listen port (managed hosts put the service behind a known port);
     * strictPort there — silently drifting to another port is worse than failing. */
    ...(process.env.PORT
      ? { port: Number(process.env.PORT), strictPort: true }
      : {}),
  },
});
await server.listen();
server.printUrls();
