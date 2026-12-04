// Copyright (c) ModelScope Contributors. All rights reserved.

/** Training memory estimate (per GPU, in bytes). Pure function: depends only on structure data and form knobs, no requests. Exact byte formulas for three terms (weights / gradients / optimizer states) + an empirical activation-coefficient model; the distribution model is data parallel (DDP full replication: one complete copy per GPU). Activation coefficients from Korthikanti et al. (with gradient checkpointing ~= 2B per element per layer storing only inputs, without ~= 34B, including attention softmax and MLP intermediates). MoE activations are not scaled up (routing-sparsity approximation). */
import type { ModelStructure } from '@/api/train';

export interface MemoryEstimateInput {
  structure: ModelStructure;
  tuner: 'lora' | 'full' | 'trainable_tokens';
  loraRank: number;
  /** per_device_train_batch_size */
  batch: number;
  /** Sequence length (max_length; 2048 if unknown) */
  seqLen: number;
  gradCheckpoint: boolean;
  /** Weight bytes per element: bf16/fp16 = 2 (default), fp32 = 4 */
  dtypeBytes: number;
  /** AdamW optimizer-state bytes per trainable parameter: fp32 m+v = 8 (default), 8-bit optimizer = 2 */
  optimizerBytes: number;
}

export interface MemoryBreakdown {
  /** Per-component bytes (per GPU) */
  weights: number;
  grads: number;
  optimizer: number;
  activations: number;
  /** Fixed overhead for CUDA context and fragmentation */
  ctx: number;
  /** Trainable parameter count */
  trainable: number;
  /** Total per-GPU requirement (bytes) */
  perCard: number;
}

const CTX_BYTES = 1.5 * 1024 ** 3;

/** LoRA trainable parameters: sum of module count x r x (in + out); module counts and shapes come from the safetensors header stats */
export function loraParams(s: ModelStructure, rank: number): number {
  let total = 0;
  for (const [name, count] of Object.entries(s.loraModules ?? {})) {
    const shape = (s.loraShapes ?? {})[name] ?? [];
    const outDim = shape[0] ?? 0;
    const inDim = shape[1] ?? 0;
    total += count * rank * (inDim + outDim);
  }
  return total;
}

/** Trainable magnitude for trainable_tokens: the trainable part is a subset of the embedding, upper bound = the whole embedding (vocab x hidden). The estimate takes the upper bound: over-estimate rather than misjudge OOM. */
function trainableTokensParams(s: ModelStructure): number {
  return (s.vocab ?? 0) * (s.hidden ?? 0) || Math.round(s.params * 0.3);
}

export function estimateMemory(input: MemoryEstimateInput): MemoryBreakdown {
  const { structure: s, tuner, loraRank, batch, seqLen, gradCheckpoint, dtypeBytes, optimizerBytes } = input;
  const trainable =
    tuner === 'full'
      ? s.params
      : tuner === 'lora'
        ? loraParams(s, loraRank) || Math.round(s.params * 0.001)
        : trainableTokensParams(s);
  const weights = s.params * dtypeBytes;
  const grads = trainable * dtypeBytes;
  const optimizer = trainable * optimizerBytes;
  const activations =
    (s.layers ?? 0) * (s.hidden ?? 0) * batch * seqLen * (gradCheckpoint ? 2 : 34);
  const perCard = weights + grads + optimizer + activations + CTX_BYTES;
  return { weights, grads, optimizer, activations, ctx: CTX_BYTES, trainable, perCard };
}

/** Bytes -> human-readable (GiB with 2 decimals / MiB) */
export function fmtBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MiB`;
  return `${(bytes / 1024).toFixed(0)} KiB`;
}

/** Parameter count -> human-readable (B/M) */
export function fmtParams(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  return `${(n / 1e3).toFixed(0)}K`;
}

/* Memory estimate under parallel sharding: dp / tp / pp / ZeRO degrees of freedom (same names as twinkle DeviceMesh dims). Sharding rules: TP shards weights and activations, PP shards layers (weights/gradients/optimizer count only this stage's layers), ZeRO1/2/3 shard optimizer/gradients/weights by dp in turn; LoRA trainable params are approximately TP-sharded (only local modules per GPU). The fixed ctx overhead isn't sharded. */
export interface ParallelSpec {
  dp: number;
  tp: number;
  pp: number;
  /** ZeRO stage: 0 = DDP full replication; 1 = optimizer sharded; 2 = + gradients; 3 = + weights */
  zero: 0 | 1 | 2 | 3;
}

export function estimateMemorySharded(
  input: MemoryEstimateInput,
  spec: ParallelSpec,
): MemoryBreakdown {
  const { structure: s, tuner, loraRank, batch, seqLen, gradCheckpoint, dtypeBytes, optimizerBytes } = input;
  const { dp, tp, pp, zero } = spec;
  /* Model sharding divisor: both TP and PP shrink the parameter count a single GPU carries */
  const shard = tp * pp;
  const trainableAll =
    tuner === 'full'
      ? s.params
      : tuner === 'lora'
        ? loraParams(s, loraRank) || Math.round(s.params * 0.001)
        : trainableTokensParams(s);
  const trainable = Math.max(1, Math.round(trainableAll / (tuner === 'lora' ? tp : 1)));
  /* ZeRO sharding of trainable state (zero=3 shards weights too; embedding-like tensors aren't sharded, roughly treated as shardable) */
  const zeroDiv = (n: number) => n / dp;
  const weights = zero >= 3 ? zeroDiv((s.params * dtypeBytes) / shard) : (s.params * dtypeBytes) / shard;
  const grads = (trainable * dtypeBytes) / (zero >= 2 ? dp : 1);
  const optimizer = (trainable * optimizerBytes) / (zero >= 1 ? dp : 1);
  const activations = ((s.layers ?? 0) / pp) * (s.hidden ?? 0) * batch * seqLen * (gradCheckpoint ? 2 : 34) / tp;
  const perCard = weights + grads + optimizer + activations + CTX_BYTES;
  return { weights, grads, optimizer, activations, ctx: CTX_BYTES, trainable, perCard };
}

/** DeviceMesh grid (isomorphic to twinkle get_device_placement): rows = dp, columns = tp, cells = global rank; pp expands into stage blocks */
export function meshGrid(spec: ParallelSpec): number[][][] {
  const grids: number[][][] = [];
  for (let stage = 0; stage < spec.pp; stage++) {
    const rows: number[][] = [];
    for (let d = 0; d < spec.dp; d++) {
      const row: number[] = [];
      for (let t = 0; t < spec.tp; t++) {
        row.push(stage * spec.dp * spec.tp + d * spec.tp + t);
      }
      rows.push(row);
    }
    grids.push(rows);
  }
  return grids;
}
