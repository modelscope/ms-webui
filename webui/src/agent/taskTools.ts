// Copyright (c) ModelScope Contributors. All rights reserved.

import { defineTool, type AgentTool, type ToolContext } from './tools';
import { clipFeedback } from './builtin';
import type { PrefillModule, PrefillPayload } from '../store/prefill';
import { getTrainLog, listTrains, renameTrain, startTrain, stopTrain, trainTaskLabel } from '../api/train';
import { getEvalLog, listEvals, renameEval, stopEval, type EvalTaskInfo } from '../api/eval';
import { getExportLog, listExports, renameExport, stopExport } from '../api/export';
import { listDeploys, getDeployLog, renameDeploy, stopDeploy } from '../api/deploy';
import { listScripts, renameScript, stopScript } from '../api/scripts';
import { tStatic, type MessageKey } from '../i18n/static';

/** Home page (chat page) task toolset: create four kinds of tasks, batch-start ablation experiments, list existing tasks, stop tasks. Three execution semantics: create_* are fill-in tools (prepare a prefill payload raised to the page; the reply area renders a 'go to view' button; navigation and launch are the user's call); start_train_batch executes immediately (spawns one by one after a single approval; ablation experiments are created and run together); list_tasks is read-only; delete_task executes immediately (sends the stop API after approval card confirmation). */

/** Home page system injection: guides the model to collect parameters before calling tools */
export const HOME_SYSTEM =
  'You operate this swift workbench through tools: create train/eval/export/deploy tasks, batch-start ablation experiments, list existing tasks, stop tasks. ' +
  'create_* are fill-in tools: in a page session the reply area shows a "go to view" button after the call; the user decides whether to click it (navigate to the target page and start) or keep adjusting in the conversation - never navigate on the user\'s behalf, just tell the user about the button. ' +
  'Note: in a server-side wakeup turn (no page listening) create_* shows no button; the receipt says so - relay the assembled parameters to the user and never claim the button appeared. ' +
  'To run several trainings at once (ablation experiments sharing a base config with only the differences varying) use start_train_batch: all start immediately after one approval. ' +
  'Collect the required parameters (model, datasets etc.) before calling; ask the user for what is missing instead of filling in guesses. ' +
  'Stopping tasks and batch starting execute immediately and show an approval card first for the user to confirm.';

/** Param sanitization: string array (tolerates non-array input) */
const strArr = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean) : [];

/** Param sanitization: non-negative integer array (GPU card indices) */
const gpuArr = (v: unknown): number[] =>
  Array.isArray(v)
    ? v.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n >= 0)
    : [];

/** Param sanitization: scalar KV (training knobs, key = CLI flag name) */
const scalarKv = (v: unknown): Record<string, string | number | boolean> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: Record<string, string | number | boolean> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') out[k] = val;
  }
  return out;
};

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** One-line list text for evaluation tasks: the completed state carries per-dataset scores and the report path (facts + suggested action in one package) */
function evalTaskLine(t: EvalTaskInfo): string {
  const head = `- ${t.id} · ${t.status} · ${t.name ?? t.modelId}`;
  const scores = (t.report ?? [])
    .map((r) => `${r.dataset}: ${r.rows.find((x) => x.score !== undefined)?.score ?? '?'}`)
    .join(', ');
  return scores ? `${head} - ${scores} (report ${t.resultJsonl})` : head;
}

export interface CreatedLink {
  /** Module of the target New page (the prefill channel is keyed by module) */
  module: PrefillModule;
  /** Navigation route (e.g. /train/new) */
  to: string;
  /** Module-name snapshot (hardcoded Chinese at construction, kept only for compatibility with persisted pending payloads; button/card text is now resolved by the rendering layer via i18n on the module key and no longer reads this) */
  label: string;
  /** Prefill payload written only on button click (including the conversation continuation context) */
  payload: PrefillPayload;
}

export interface HomeToolOptions {
  /** The user's original words that triggered this tool call (into the prefill payload; the target page assistant uses it to restate the requirement) */
  userRequest: string;
  /* Create-intent suspension entry (passed in by the engine, the only constructor): raises the link to the page to render a 'go to view' button and suspends for the user's decision - clicking navigates and prefills, 'later' keeps the intent without blocking the conversation; the returned text is the tool result. With the page absent it suspends until the browser returns (same semantics as approval, no timeout). */
  onPendingCreate: (link: CreatedLink) => Promise<string>;
  /** Conversation id of the creating turn: passed with the prefill to the target page, whose assistant loads that conversation's turns bucket to continue */
  conv?: string;
  /** Model id of the creating turn: turns are bucketed by conversation x model, so continuing needs the matching bucket */
  model?: string;
}

export function homeTools({ userRequest, onPendingCreate, conv, model }: HomeToolOptions): AgentTool[] {
  /* Shared skeleton of create_*: prepare the prefill payload -> raise the create intent (page renders the button) -> feed back the result after the user's decision (including missing-param hints). */
  const createTool = (
    name: string,
    module: 'train' | 'eval' | 'export' | 'deploy',
    moduleLabel: string,
    description: string,
    parameters: Record<string, unknown>,
    toFields: (args: Record<string, unknown>) => { fields: Record<string, unknown>; missing: string[] },
  ): AgentTool =>
    defineTool(
      { type: 'function', function: { name, description, parameters } },
      async (args) => {
        const { fields, missing } = toFields(args);
        const outcome = await onPendingCreate({
          module,
          to: `/${module}/new`,
          label: moduleLabel,
          payload: {
            fields,
            context: {
              userRequest,
              ...(conv ? { conv } : {}),
              ...(model ? { model } : {}),
            },
          },
        });
        return [
          outcome,
          ...(missing.length
            ? [`Parameters not provided yet: ${missing.join(', ')} - the user can fill them on the page or continue in the conversation.`]
            : []),
        ].join('\n');
      },
    );

  const createTrain = createTool(
    'create_train',
    'train',
    '训练',
    'Create a training task: prepare the prefilled form of the new-training page (model/datasets/tuner etc.); a "go to view" button appears in the reply area, the user clicks to navigate, and the user submits. ' +
      'Training knobs (learning rate, epochs etc.) go in params, key = CLI flag name. ' +
      'When the dataset contains self-cognition, params must carry model_name (the name the model calls itself; ask the user which identity is wanted) and model_author (developer/author name); ' +
      'without them the {{NAME}}/{{AUTHOR}} placeholders in the training data are not replaced and no self-cognition is trained. ' +
      'When env_info shows no visible GPU, do not create a local training job directly: stop and ask the user whether to switch to the ModelScope training service (remote mode; the ModelScope token must be configured in Settings); pass remote=true only after the user agrees, never pick remote on the user\'s behalf. ' +
      'To start several trainings at once (ablation experiments) use start_train_batch instead',
    {
      type: 'object',
      properties: {
        model: { type: 'string', description: 'Model hub id or local path, e.g. Qwen/Qwen2.5-7B-Instruct' },
        task_type: { type: 'string', enum: ['sft', 'pt', 'rl'], description: 'Training command, default sft' },
        rl_type: { type: 'string', description: 'Algorithm when task_type=rl: dpo/kto/orpo/cpo/simpo/rm/grpo/ppo/rft/gkd/opsd/mopd' },
        datasets: { type: 'array', items: { type: 'string' }, description: 'Training dataset ids or local paths' },
        val_datasets: { type: 'array', items: { type: 'string' }, description: 'Validation datasets (optional)' },
        tuner: { type: 'string', enum: ['lora', 'full', 'trainable_tokens'], description: 'Tuner, default lora' },
        params: {
          type: 'object',
          description: 'Other training knobs (key = CLI flag name, scalar values), e.g. {"learning_rate": "1e-4", "num_train_epochs": 3}',
        },
        gpus: { type: 'array', items: { type: 'integer' }, description: 'Local GPU ids (CUDA_VISIBLE_DEVICES)' },
        ray_address: { type: 'string', description: 'Ray cluster address (effective when params.mode=ray): connect to an existing cluster, empty = local cluster auto' },
        remote: { type: 'boolean', description: 'Remote mode (ModelScope training service, LoRA only): true only when the machine has no GPU and the user has explicitly agreed; omitted = local' },
      },
    },
    (args) => {
      const model = str(args.model);
      const datasets = strArr(args.datasets);
      const params = scalarKv(args.params);
      const fields: Record<string, unknown> = {
        ...(model ? { model } : {}),
        taskType: args.task_type === 'pt' || args.task_type === 'rl' ? args.task_type : 'sft',
        ...(str(args.rl_type) ? { rlType: str(args.rl_type) } : {}),
        datasets,
        valDatasets: strArr(args.val_datasets),
        tuner: args.tuner === 'full' || args.tuner === 'trainable_tokens' ? args.tuner : 'lora',
        params,
        ...(gpuArr(args.gpus).length ? { gpus: gpuArr(args.gpus) } : {}),
        ...(str(args.ray_address) ? { ray_address: str(args.ray_address) } : {}),
        ...(args.remote === true ? { remote: true } : {}),
      };
      return {
        fields,
        missing: [...(model ? [] : ['model']), ...(datasets.length ? [] : ['training datasets'])],
      };
    },
  );

  /* Batch start of ablation experiments: same param sanitization as create_train but immediate execution - after one approval, POST /api/train one by one to really spawn. This is the boundary with the fill-in kind: with several experiments the page prefill channel holds only one and navigating to launch each by hand is impractical, so the agent launches them directly at the cost of the approval card. */
  const startTrainBatch = defineTool(
    {
      type: 'function',
      function: {
        name: 'start_train_batch',
        description:
          'Create and start several training tasks at once (ablation experiments): a shared base config where each experiment declares only its differences. ' +
          'An approval card is shown first; after the user confirms, all start immediately. Suited to comparisons like "same base model/dataset, vary learning rate or LoRA rank". ' +
          'Use create_train instead for a single training or when the user wants to inspect the config. Do not call it when the machine has no visible GPU: first ask the user whether to switch to the ModelScope training service (remote), and after agreement use create_train with remote=true so the user starts it on the page',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Experiment group name (optional; the common prefix of each task\'s display name, e.g. lr-sweep)' },
            base: {
              type: 'object',
              description: 'Base config shared by all experiments; fields same as create_train: model/datasets/val_datasets/task_type/rl_type/tuner/params/gpus/ray_address; for self-cognition datasets params must carry model_name and model_author (identity placeholder replacement)',
            },
            experiments: {
              type: 'array',
              description: 'Experiment list (2+ to be meaningful): each has name (short name, goes into the display name) and overrides (only the fields differing from base; params merge with base per key, experiment keys win)',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string', description: 'Experiment short name (e.g. lr1e-4)' },
                  overrides: { type: 'object', description: 'Differing fields, e.g. {"params": {"learning_rate": "1e-4"}}' },
                },
                required: ['name'],
              },
            },
          },
          required: ['base', 'experiments'],
        },
      },
    },
    async (args, ctx: ToolContext) => {
      /* Merges base + overrides into one experiment's complete input: top-level fields override, params merge deep per key */
      const mergeExp = (ov: Record<string, unknown>): Record<string, unknown> => ({
        ...base,
        ...ov,
        params: { ...baseParams, ...scalarKv(ov.params) },
      });
      const base = (args.base && typeof args.base === 'object' ? args.base : {}) as Record<string, unknown>;
      const baseParams = scalarKv(base.params);
      const group = str(args.name);
      const exps = Array.isArray(args.experiments)
        ? args.experiments
            .map((it) => {
              const e = it && typeof it === 'object' ? (it as Record<string, unknown>) : {};
              const name = str(e.name);
              const ov = (e.overrides && typeof e.overrides === 'object' ? e.overrides : {}) as Record<string, unknown>;
              return name ? { name, merged: mergeExp(ov) } : null;
            })
            .filter((it): it is { name: string; merged: Record<string, unknown> } => !!it)
        : [];
      const model = str(base.model);
      if (!model) return 'The base config lacks the model (base.model); collect it from the user first.';
      if (!strArr(base.datasets).length) return 'The base config lacks the training datasets (base.datasets); collect them from the user first.';
      if (!exps.length) return 'experiments is empty; each experiment needs name and overrides (name at least).';
      /* Show the experiment list about to start for user approval: every difference listed, confirm only when the user sees it */
      const summary = exps
        .map((it) => {
          const ov = (args.experiments as Record<string, unknown>[]).find(
            (e) => e && typeof e === 'object' && str((e as Record<string, unknown>).name) === it.name,
          );
          const diffs = Object.entries((ov as Record<string, unknown> | undefined)?.overrides as Record<string, unknown> ?? {})
            .map(([k, v]) =>
              k === 'params'
                ? Object.entries(scalarKv(v)).map(([pk, pv]) => `params.${pk}=${String(pv)}`).join(' ')
                : `${k}=${String(v)}`,
            )
            .filter(Boolean)
            .join('; ');
          return `- ${it.name}${diffs ? `: ${diffs}` : ' (same as base)'}`;
        })
        .join('\n');
      const ok = await ctx.requestApproval(
        group
          ? tStatic('agent.approveBatchStartGroup', { n: exps.length, group })
          : tStatic('agent.approveBatchStart', { n: exps.length }),
        summary,
      );
      if (!ok) return 'The user declined the batch start. Use create_train to prepare the configs one by one and let the user start them on the page.';
      const results: string[] = [];
      for (const it of exps) {
        const a = it.merged;
        try {
          const id = await startTrain({
            model: str(a.model),
            datasets: strArr(a.datasets),
            taskType: a.task_type === 'pt' || a.task_type === 'rl' ? a.task_type : 'sft',
            valDatasets: strArr(a.val_datasets),
            tuner: a.tuner === 'full' || a.tuner === 'trainable_tokens' ? a.tuner : 'lora',
            params: scalarKv(a.params),
            ...(gpuArr(a.gpus).length ? { gpus: gpuArr(a.gpus) } : {}),
            ...(str(a.ray_address) ? { rayAddress: str(a.ray_address) } : {}),
            ...(group || it.name ? { name: [group, it.name].filter(Boolean).join('-') } : {}),
          });
          results.push(`- ${it.name} -> ${id} started`);
        } catch (e) {
          results.push(`- ${it.name} -> start failed: ${String(e)}`);
        }
      }
      const failed = results.filter((l) => l.includes('start failed')).length;
      return [
        `Batch start finished: ${exps.length - failed}/${exps.length} experiments running.`,
        ...results,
        failed ? 'A failed one can be retried in the conversation, or prepared as a single config with create_train for the user to start.' : 'Training progress is on the "Train" page.',
      ].join('\n');
    },
  );

  const createEval = createTool(
    'create_eval',
    'eval',
    '评测',
    'Create an eval task: navigate to the new-eval page with a prefilled form; the user submits. The model under test must be an entry id configured on the "Models" page',
    {
      type: 'object',
      properties: {
        model_id: { type: 'string', description: 'Model under test (an entry id from the model config page, not a hub path)' },
        items: {
          type: 'array',
          description: 'Eval dataset list',
          items: {
            type: 'object',
            properties: {
              dataset: { type: 'string', description: 'Eval dataset name, e.g. gsm8k / ceval / mmlu' },
              limit: { type: 'integer', description: 'Evaluate only the first N rows (optional, default all)' },
            },
            required: ['dataset'],
          },
        },
        plugins: { type: 'array', items: { type: 'string' }, description: 'Plugin source paths (optional)' },
      },
    },
    (args) => {
      const modelId = str(args.model_id);
      const items = Array.isArray(args.items)
        ? args.items
            .map((it) => {
              const d = str((it as Record<string, unknown>).dataset);
              const limit = Number((it as Record<string, unknown>).limit);
              return d
                ? { dataset: d, ...(Number.isInteger(limit) && limit > 0 ? { limit } : {}) }
                : null;
            })
            .filter((it): it is { dataset: string; limit?: number } => !!it)
        : [];
      const fields: Record<string, unknown> = {
        ...(modelId ? { modelId } : {}),
        items,
        ...(strArr(args.plugins).length ? { plugins: strArr(args.plugins) } : {}),
      };
      return {
        fields,
        missing: [...(modelId ? [] : ['model under test']), ...(items.length ? [] : ['eval datasets'])],
      };
    },
  );

  const createExport = createTool(
    'create_export',
    'export',
    '导出',
    'Create an export task: navigate to the new-export page with a prefilled form (LoRA merge / quantization / push to Hub); the user submits',
    {
      type: 'object',
      properties: {
        model: { type: 'string', description: 'Base model hub id or local path' },
        adapters: { type: 'string', description: 'LoRA adapter (training checkpoint directory); required for merging' },
        merge_lora: { type: 'boolean', description: 'Merge the LoRA weights' },
        quant_method: { type: 'string', enum: ['awq', 'gptq', 'bnb'], description: 'Quantization method (optional)' },
        calib_dataset: { type: 'string', description: 'Calibration dataset id for awq/gptq' },
        push_to_hub: { type: 'boolean', description: 'Push to the ModelScope Hub' },
        hub_model_id: { type: 'string', description: 'Target repo of the push (org/name)' },
        gpus: { type: 'array', items: { type: 'integer' }, description: 'Local GPU ids' },
      },
    },
    (args) => {
      const model = str(args.model);
      const quant = args.quant_method === 'awq' || args.quant_method === 'gptq' || args.quant_method === 'bnb';
      const fields: Record<string, unknown> = {
        ...(model ? { model } : {}),
        ...(str(args.adapters) ? { adapters: str(args.adapters) } : {}),
        ...(typeof args.merge_lora === 'boolean' ? { mergeLora: args.merge_lora } : {}),
        ...(quant ? { quant: args.quant_method } : {}),
        ...(str(args.calib_dataset) ? { calibDataset: str(args.calib_dataset) } : {}),
        ...(typeof args.push_to_hub === 'boolean' ? { push: args.push_to_hub } : {}),
        ...(str(args.hub_model_id) ? { hubModelId: str(args.hub_model_id) } : {}),
        ...(gpuArr(args.gpus).length ? { gpus: gpuArr(args.gpus) } : {}),
      };
      return {
        fields,
        missing: model ? [] : ['base model'],
      };
    },
  );

  const createDeploy = createTool(
    'create_deploy',
    'deploy',
    '部署',
    'Create a deploy task: navigate to the new-deploy page with a prefilled form; the user submits. Once the model is ready it is registered in the model configs automatically',
    {
      type: 'object',
      properties: {
        model: { type: 'string', description: 'Model hub id or local path (or an export output directory)' },
        served_name: { type: 'string', description: 'Served model name (optional; empty = the last path segment of the model) - chat/eval request it by this name after deployment' },
        engine: { type: 'string', enum: ['vllm', 'sglang'], description: 'Inference engine, default vllm' },
        port: { type: 'integer', description: 'Port (optional; 0 = pick a free port automatically)' },
        gpus: { type: 'array', items: { type: 'integer' }, description: 'Local GPU ids' },
        gpu_count: { type: 'integer', description: 'Declared card count (no specific cards: locally assigned by the driver, remotely scheduled by the cluster)' },
        ray_address: { type: 'string', description: 'Ray cluster address (optional in the cluster card-count mode): connect to an existing cluster, empty = a dedicated cluster inside the task' },
        tp: { type: 'integer', description: 'Tensor parallelism TP (effective when >1): maps to --vllm_tensor_parallel_size for vLLM, --sglang_tp_size for SGLang' },
        pp: { type: 'integer', description: 'Pipeline parallelism PP (effective when >1): maps to --vllm_pipeline_parallel_size for vLLM, --sglang_pp_size for SGLang' },
        ep: { type: 'boolean', description: 'Expert parallelism (MoE): maps to --vllm_enable_expert_parallel for vLLM, --sglang_enable_ep_moe for SGLang' },
      },
    },
    (args) => {
      const model = str(args.model);
      const gpus = gpuArr(args.gpus);
      const gpuCount = Number(args.gpu_count);
      const tp = Number(args.tp);
      const pp = Number(args.pp);
      const servedName = str(args.served_name);
      const fields: Record<string, unknown> = {
        ...(model ? { model } : {}),
        ...(servedName ? { served_name: servedName } : {}),
        engine: args.engine === 'sglang' ? 'sglang' : 'vllm',
        ...(Number.isInteger(args.port) ? { port: args.port } : {}),
        ...(gpus.length ? { gpus } : Number.isInteger(gpuCount) && gpuCount > 0 ? { gpuCount } : {}),
        ...(str(args.ray_address) ? { ray_address: str(args.ray_address) } : {}),
        ...(Number.isInteger(tp) && tp > 1 ? { tp } : {}),
        ...(Number.isInteger(pp) && pp > 1 ? { pp } : {}),
        ...(args.ep === true ? { ep: true } : {}),
      };
      return { fields, missing: model ? [] : ['model'] };
    },
  );

  const listTasks = defineTool(
    {
      type: 'function',
      function: {
        name: 'list_tasks',
        description:
          'List existing tasks of one kind (train/eval/export/deploy/script): id, status, display name. ' +
          'Script entries carry runtime and the last log line - every in-flight script at a glance, no read_script_log per script. Verify with it before deleting',
        parameters: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['train', 'eval', 'export', 'deploy', 'script'], description: 'Task type' },
          },
          required: ['type'],
        },
      },
    },
    async (args) => {
      const type = args.type;
      const lines: string[] = [];
      try {
        if (type === 'train') {
          const tasks = await listTrains();
          /* Progress and resume hints - facts + suggested action in one package */
          lines.push(
            ...tasks.map((t) => {
              const head = `- ${t.id} · ${t.status} · ${trainTaskLabel(t)}`;
              const pos = t.totalSteps ? ` (${t.step ?? 0}/${t.totalSteps} steps)` : '';
              if (t.status === 'failed' || t.status === 'stopped') {
                return `${head}${pos} -- list_checkpoints shows the resume point; continue with --resume_from_checkpoint`;
              }
              return `${head}${pos}`;
            }),
          );
        } else if (type === 'eval') {
          const tasks = await listEvals();
          /* Facts + suggested action in one package: the completed state carries per-dataset scores and the report path, no need to open the research page to reconcile */
          lines.push(...tasks.map(evalTaskLine));
        } else if (type === 'export') {
          const tasks = await listExports();
          lines.push(...tasks.map((t) => `- ${t.id} · ${t.status} · ${t.name ?? t.model}`));
        } else if (type === 'deploy') {
          const tasks = await listDeploys();
          lines.push(...tasks.map((t) => `- ${t.id} · ${t.status} · ${t.name ?? t.servedName}`));
        } else if (type === 'script') {
          const tasks = await listScripts();
          /* Running state carries duration plus the last log line: one call shows all in-flight scripts (replacing repeated read_script_log polling) */
          lines.push(
            ...tasks.map((t) => {
              const mins = Math.max(1, Math.round((Date.now() - new Date(`${t.startedAt.replace(' ', 'T')}Z`).getTime()) / 60_000));
              const dur = t.status === 'running' ? ` (running ${mins} min; the originating conversation is woken on completion)` : '';
              return `- ${t.id} · ${t.status}${dur} · ${t.name ?? t.script}`;
            }),
          );
        } else {
          return `Unknown task type: ${String(type)}`;
        }
      } catch (e) {
        return `Task list read failed: ${String(e)}`;
      }
      return lines.length
        ? `${lines.length} ${type} tasks:\n${lines.join('\n')}`
        : `No ${type} tasks.`;
    },
  );

  /* On-demand task log reading: events only embed the last few lines; use this for deep failure attribution. The four task kinds share the same /log endpoint shape (ring buffer, last 500 lines); script tasks already have read_script_log and are not duplicated. */
  const readTaskLog = defineTool(
    {
      type: 'function',
      function: {
        name: 'read_task_log',
        description:
          'Read the tail of a task\'s execution log on demand (train/eval/export/deploy; script tasks use read_script_log). ' +
          'For deep failure attribution - the wakeup event only embeds the last few lines, here all retained lines are visible',
        parameters: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['train', 'eval', 'export', 'deploy'], description: 'Task type' },
            id: { type: 'string', description: 'Task id (the one given by list_tasks)' },
            tail: { type: 'integer', description: 'How many recent lines to read (default 50, max 500)' },
          },
          required: ['type', 'id'],
        },
      },
    },
    async (args) => {
      const type = String(args.type ?? '');
      const id = String(args.id ?? '').trim();
      if (!id) return 'Missing task id; verify with list_tasks first.';
      const tail = Math.min(Math.max(Number(args.tail) || 50, 1), 500);
      try {
        const lines =
          type === 'train'
            ? await getTrainLog(id)
            : type === 'eval'
              ? await getEvalLog(id)
              : type === 'export'
                ? await getExportLog(id)
                : type === 'deploy'
                  ? await getDeployLog(id)
                  : null;
        if (!lines) return `Unknown task type: ${type}`;
        const slice = lines.slice(-tail);
        /* Train/eval log lines are dense and long; 500 lines can still exceed 10k chars - same feedback truncation as read_script_log */
        return slice.length
          ? clipFeedback(
              `Last ${slice.length}/${lines.length} log lines of ${type} task ${id}:\n${slice.join('\n')}`,
              'task log ',
            )
          : `The log of ${type} task ${id} is empty (just created, or being restored).`;
      } catch (e) {
        return `Log read failed: ${String(e)}`;
      }
    },
  );

  const deleteTask = defineTool(
    {
      type: 'function',
      function: {
        name: 'delete_task',
        description:
          'Stop/delete a task (SIGTERM to the task process; produced checkpoints and reports are unaffected). ' +
          'Needs user approval before executing; verify the id with list_tasks',
        parameters: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['train', 'eval', 'export', 'deploy', 'script'], description: 'Task type' },
            id: { type: 'string', description: 'Task id (the one given by list_tasks)' },
          },
          required: ['type', 'id'],
        },
      },
    },
    async (args, ctx: ToolContext) => {
      const type = String(args.type ?? '');
      const id = String(args.id ?? '').trim();
      const stops: Record<string, (i: string) => Promise<void>> = {
        train: stopTrain,
        eval: stopEval,
        export: stopExport,
        deploy: stopDeploy,
        script: stopScript,
      };
      const stop = stops[type];
      if (!stop) return `Unknown task type: ${type}`;
      if (!id) return 'Missing task id; verify with list_tasks first.';
      /* Module name of the approval card follows the UI language */
      const navKeys: Record<string, MessageKey> = { train: 'nav.train', eval: 'nav.eval', export: 'nav.export', deploy: 'nav.deploy', script: 'nav.scripts' };
      const ok = await ctx.requestApproval(
        tStatic('agent.approveStopTask', { module: tStatic(navKeys[type]), id }),
        tStatic('agent.stopTaskReason'),
      );
      if (!ok) return `The user declined stopping the ${type} task ${id}. Confirm with the user whether another approach is needed.`;
      try {
        await stop(id);
        return `Stopped ${type} task ${id}.`;
      } catch (e) {
        return `Stop failed: ${String(e)}`;
      }
    },
  );

  return [createTrain, startTrainBatch, createEval, createExport, createDeploy, listTasks, readTaskLog, deleteTask];
}

/* Toolset of the task page (list/detail) assistant: acts only on this page's module. Stop and delete are the same operation in the TrainBench task table (DELETE = SIGTERM to the process; completed tasks have no process to kill, so calling only marks stopped). Registering both names is a deliberate affordance - 'stop it' and 'delete it' land on the same endpoint; do not merge them as drift. */
export function moduleTaskTools(module: 'train' | 'eval' | 'export' | 'deploy' | 'script'): AgentTool[] {
  /* Module name for the model-facing texts (descriptions, receipts) */
  const labels: Record<typeof module, string> = {
    train: 'training',
    eval: 'eval',
    export: 'export',
    deploy: 'deployment',
    script: 'script',
  };
  const label = labels[module];
  /* Module name of the approval cards follows the UI language (resolved at execution time, not construction, so the per-turn locale mirror applies) */
  const cardNavKey: Record<typeof module, MessageKey> = {
    train: 'nav.train',
    eval: 'nav.eval',
    export: 'nav.export',
    deploy: 'nav.deploy',
    script: 'nav.scripts',
  };

  const list = defineTool(
    {
      type: 'function',
      function: {
        name: 'list_tasks',
        description: `List the tasks of the current ${label} module: id, status, display name`,
        parameters: { type: 'object', properties: {} },
      },
    },
    async () => {
      try {
        const lines: string[] =
          module === 'train'
            ? (await listTrains()).map((t) => `- ${t.id} · ${t.status} · ${trainTaskLabel(t)}`)
            : module === 'eval'
              ? (await listEvals()).map(evalTaskLine)
              : module === 'export'
                ? (await listExports()).map((t) => `- ${t.id} · ${t.status} · ${t.name ?? t.model}`)
                : module === 'deploy'
                  ? (await listDeploys()).map((t) => `- ${t.id} · ${t.status} · ${t.name ?? t.servedName}`)
                  : (await listScripts()).map((t) => `- ${t.id} · ${t.status} · ${t.name ?? t.script}`);
        return lines.length ? `${lines.length} ${label} tasks:\n${lines.join('\n')}` : `No ${label} tasks.`;
      } catch (e) {
        return `Task list read failed: ${String(e)}`;
      }
    },
  );

  const stop = (name: 'stop_task' | 'delete_task') =>
    defineTool(
      {
        type: 'function',
        function: {
          name,
          description:
            name === 'stop_task'
              ? `Stop a running ${label} task (SIGTERM graceful shutdown; produced checkpoints and reports are unaffected). Needs user approval before executing`
              : `Remove a ${label} task from the task table. In TrainBench delete and stop are the same operation (process terminated, status becomes stopped); the task table lives in memory and is cleared on a TrainBench restart. Needs user approval before executing`,
          parameters: {
            type: 'object',
            properties: { id: { type: 'string', description: 'Task id (the one given by list_tasks)' } },
            required: ['id'],
          },
        },
      },
      async (args, ctx: ToolContext) => {
        const id = String(args.id ?? '').trim();
        if (!id) return 'Missing task id; verify with list_tasks first.';
        const ok = await ctx.requestApproval(
          name === 'stop_task'
            ? tStatic('agent.approveStopTask', { module: tStatic(cardNavKey[module]), id })
            : tStatic('agent.approveDeleteTask', { module: tStatic(cardNavKey[module]), id }),
          tStatic(name === 'stop_task' ? 'agent.stopTaskReason' : 'agent.deleteTaskReason'),
        );
        if (!ok) return 'The user declined this operation. Confirm with the user whether another approach is needed.';
        try {
          if (module === 'train') await stopTrain(id);
          else if (module === 'eval') await stopEval(id);
          else if (module === 'export') await stopExport(id);
          else if (module === 'deploy') await stopDeploy(id);
          else await stopScript(id);
          return `Stopped ${label} task ${id}.`;
        } catch (e) {
          return `Operation failed: ${String(e)}`;
        }
      },
    );

  const rename = defineTool(
    {
      type: 'function',
      function: {
        name: 'rename_task',
        description: `Rename a ${label} task in TrainBench (its display name only; the task itself and its output directory are untouched)`,
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Task id' },
            name: { type: 'string', description: 'New display name' },
          },
          required: ['id', 'name'],
        },
      },
    },
    async (args) => {
      const id = String(args.id ?? '').trim();
      const name = String(args.name ?? '').trim();
      if (!id || !name) return 'Missing id or new name.';
      try {
        if (module === 'train') await renameTrain(id, name);
        else if (module === 'eval') await renameEval(id, name);
        else if (module === 'export') await renameExport(id, name);
        else if (module === 'deploy') await renameDeploy(id, name);
        else await renameScript(id, name);
        return `Renamed ${label} task ${id} to "${name}".`;
      } catch (e) {
        return `Rename failed: ${String(e)}`;
      }
    },
  );

  return [list, stop('stop_task'), stop('delete_task'), rename];
}
