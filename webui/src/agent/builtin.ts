// Copyright (c) ModelScope Contributors. All rights reserved.

import { fsTool, shellTool, type ShellResult } from '../api/tools';
import { webSearch, type SearchHit } from '../api/search';
import { readSkillDoc } from '../api/skills';
import { listCatalog, type CatalogEntry } from '../api/catalog';
import { envInfo } from '../api/env';
import { getScriptLog, listScripts, startScript, stopScript } from '../api/scripts';
import { defineTool, type AgentTool } from './tools';

/** Built-in toolset: the four code-pattern tools migrated from ChatPage plus web search. Schemas and executors moved together; ChatPage keeps only the page semantics of which tools to select. */

/** Cap on agent tool rounds: prevents unbounded chained calls (each round also consumes its own max_tokens). 100 was chosen so long exploration/experiment tasks hit no artificial ceiling; runaway protection comes from the cap existing plus runAgentLoop's explicit exhaustion notice, not from a small value. */
export const MAX_TOOL_ROUNDS = 100;

/* The 'research' mode system prompt is no longer a constant here: both base and research prompts live in the preference prompt library (src/store/systemPrompts.ts) and send() reads them at use time. */

/** 'Web search' mode system injection: guides the model to use retrieval as a tool on its own (multiple rounds allowed) */
export const WEB_SEARCH_SYSTEM =
  'You may call the web_search tool at any time to retrieve information from the web. For questions about ' +
  'recency, version numbers or recent developments, search before answering; distill the query ' +
  'yourself and retry with different keywords when one search is not enough. Cite source ' +
  'numbers in the answer and say so honestly when nothing is found.';

/* 'Research' mode behavior guide (code-level injection, does not drift with old preset copy in user settings): priority - bundled skills (standing index + read_skill expands bodies on demand) / web_search > local file exploration. */
export const RESEARCH_GUIDANCE =
  'Prioritize the bundled skills and web_search over local file inspection: dataset ' +
  'formats, CLI flags, component usage and model ids are documented there — do not read local ' +
  'dataset files just to determine a format. Each skill is a one-line description in your context; ' +
  'when the task matches one, read its SKILL.md with the read_skill tool (path like ' +
  '"swift-usage/SKILL.md") before answering, and follow it to the listed companion files instead ' +
  'of hunting with read_file or shell. Read local workspace files only when the answer genuinely ' +
  'depends on their contents (data you created, logs, outputs). Keep tool usage minimal: prefer ' +
  'one decisive command over exploratory ones, and reuse conclusions you already drew instead of ' +
  're-checking the same file.';

/** Search result feedback format: numbered titles/links/summaries */
function formatSearchHits(hits: SearchHit[]): string {
  if (!hits.length) return 'No relevant results. Try different keywords, or state honestly that the search found nothing.';
  return hits.map((h, i) => `[${i + 1}] ${h.title}\n${h.url}\n${h.content}`).join('\n\n');
}

/* Cap on tool output fed back: exploration outputs (shell results, read_file, script logs) beyond it keep only head and tail, with the elided size noted in the middle. Large outputs enter conversation history and get resent every round; truncating the middle still lets the model narrow the command (head/tail/grep) to fetch what it needs. */
const FEEDBACK_LIMIT = 8192;

/** Truncation of exploration outputs: 6KB head + 1.5KB tail, middle replaced with an omission note (also reused by taskTools) */
export function clipFeedback(text: string, label: string): string {
  if (text.length <= FEEDBACK_LIMIT) return text;
  const head = text.slice(0, 6144);
  const tail = text.slice(-1536);
  const omitted = text.length - head.length - tail.length;
  return (
    `${head}\n…(${label}truncated: the middle ${omitted} of ${text.length} chars is omitted. ` +
    `To get other parts narrow the command/read range: head/tail/grep filters, or a smaller file segment)…\n${tail}`
  );
}

/** 'Research' mode file/shell toolset (execution plane in the vite middleware, permissions limited to the workspace). conv/modelId identify the owning column of the script wakeup channel: run_script registers them with the task, and when the script reaches a terminal state the middleware pushes the event back to this conversation column (the chat page polls every 2s and auto-continues). */
export function workspaceTools(conv?: string, modelId?: string): AgentTool[] {
  return [
    defineTool(
      {
        type: 'function',
        function: {
          name: 'read_file',
          description:
            'Read a line range of a text file (offset/limit: 1-based start line + line count, default the first 200 lines). ' +
            'Locating workflow: grep first to get "file:line", then read the hit with offset; never read a large file whole. ' +
            'Default root is the workspace (relative to ~/.trainbench/workspace); root="external" reads the ' +
            'external data directories the user registered (absolute paths, read-only - for probing raw ' +
            'data; GB-sized files go through line-range reads too)',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'File path: relative to the workspace root, or absolute under the external root' },
              root: {
                type: 'string',
                enum: ['workspace', 'external'],
                description: 'Default workspace; external = the external data directories the user registered in preferences',
              },
              offset: { type: 'integer', description: 'Start line (1-based, default 1)' },
              limit: { type: 'integer', description: 'Number of lines to read (default 200, max 2000)' },
            },
            required: ['path'],
          },
        },
      },
      async (args) => {
        const path = String(args.path ?? '');
        const root = args.root === 'external' ? 'external' : 'workspace';
        const offset = Number.isInteger(args.offset) && Number(args.offset) > 0 ? Number(args.offset) : undefined;
        const limit = Number.isInteger(args.limit) && Number(args.limit) > 0 ? Number(args.limit) : undefined;
        try {
          const r = await fsTool({ op: 'read', path, root, ...(offset ? { offset } : {}), ...(limit ? { limit } : {}) });
          /* Line-range form: carries a range metadata header so the model knows how much remains and how to continue reading */
          if (r.lines !== undefined) {
            const start = r.offset ?? offset ?? 1;
            const end = start + r.lines - 1;
            const rangeNote = r.reachedEnd
              ? `(lines ${start}-${end}, end of file reached)`
              : `(lines ${start}-${end}, more content follows - continue with offset=${end + 1})`;
            return clipFeedback(`${rangeNote}\n${r.content ?? ''}`, 'file content ');
          }
          return clipFeedback(r.content ?? '', 'file content ');
        } catch (e) {
          /* The error points the way: skill docs are not in the workspace, yet using this tool for them is the most common mistake */
          return `${String(e instanceof Error ? e.message : e)}\nHint: skill docs (e.g. swift-usage/cli-reference.md) are read with the read_skill tool; ` +
            `${root === 'external' ? 'an external path must be registered by the user under "Preferences -> External data directories" first.' : 'raw data and other external paths go through root="external" (the user must have registered it).'}`;
        }
      },
    ),
    defineTool(
      {
        type: 'function',
        function: {
          name: 'dataset_profile',
          description:
            'One call gives a data file profile: rows/bytes/columns/3 sample rows/field value distribution (csv/tsv/jsonl/json, GB-scale streaming supported). ' +
            'Use it first for data probing (how many rows, which columns, the values of a field) instead of chained shell wc/head/grep or one-line python; ' +
            'write a script with run_script only for statistics it cannot cover',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'File path: relative to the workspace root, or absolute under the external root' },
              root: {
                type: 'string',
                enum: ['workspace', 'external'],
                description: 'Default workspace; external = the external data directories the user registered in preferences',
              },
              field: { type: 'string', description: 'Optional: value distribution of this field (top 20 + distinct count)' },
            },
            required: ['path'],
          },
        },
      },
      async (args) => {
        const path = String(args.path ?? '');
        const root = args.root === 'external' ? 'external' : 'workspace';
        const field = String(args.field ?? '').trim();
        try {
          const r = await fsTool({ op: 'profile', path, root, ...(field ? { field } : {}) });
          const parts = [
            `File ${path} - ${r.sizeBytes ?? '?'} bytes - ${r.rows ?? '?'} rows - ${r.columns?.length ?? 0} columns` +
              `${r.truncated ? ' (scan cut off after 8s, the row count is a lower bound)' : ''}${r.badRows ? ` - ${r.badRows} unparsable rows skipped` : ''}`,
            r.columns?.length ? `Columns: ${r.columns.join(', ')}` : '',
            r.samples?.length ? `Samples (first ${r.samples.length}):\n${r.samples.join('\n')}` : '',
            r.fieldStats
              ? `Value distribution of field ${field} (distinct ${r.fieldStats.distinct}${r.fieldStats.truncated ? ', top values only' : ''}):\n` +
                r.fieldStats.top.map(([v, c]) => `  ${v}: ${c}`).join('\n')
              : '',
          ].filter(Boolean);
          return clipFeedback(parts.join('\n'), 'data profile ');
        } catch (e) {
          return String(e instanceof Error ? e.message : e);
        }
      },
    ),
    defineTool(
      {
        type: 'function',
        function: {
          name: 'grep',
          description:
            'Search file contents with a regex; returns a list of "relative/path:line:content". The preferred tool for locating information: ' +
            'once you have the line numbers, read the surrounding fragment with read_file offset/limit. Default searches the whole workspace; ' +
            'root="external" searches the external data directories the user registered (path is relative to that root); root="swift" searches the installed swift source',
          parameters: {
            type: 'object',
            properties: {
              pattern: { type: 'string', description: 'Regular expression (JavaScript RegExp syntax, e.g. "def train|loss_fn")' },
              path: { type: 'string', description: 'Search start: directory or file path relative to the root (default "." = the whole root)' },
              root: {
                type: 'string',
                enum: ['workspace', 'external', 'swift'],
                description: 'Default workspace',
              },
              max_results: { type: 'integer', description: 'Max number of hits (default 50, max 200)' },
            },
            required: ['pattern'],
          },
        },
      },
      async (args) => {
        const pattern = String(args.pattern ?? '');
        const root = args.root === 'external' ? 'external' : args.root === 'swift' ? 'swift' : 'workspace';
        const maxResults =
          Number.isInteger(args.max_results) && Number(args.max_results) > 0 ? Number(args.max_results) : undefined;
        try {
          const r = await fsTool({
            op: 'grep',
            path: String(args.path ?? '.') || '.',
            root,
            pattern,
            ...(maxResults ? { maxResults } : {}),
          });
          const matches = r.matches ?? [];
          if (!matches.length) {
            return `No hits (${r.scanned ?? 0} files scanned). Broaden the pattern or the path scope.`;
          }
          return clipFeedback(
            [
              `${matches.length} hits${r.truncated ? ' (truncated: narrow the path scope or tighten the pattern)' : ''} (${r.scanned ?? 0} files scanned):`,
              ...matches,
            ].join('\n'),
            'grep hits ',
          );
        } catch (e) {
          return String(e instanceof Error ? e.message : e);
        }
      },
    ),
    defineTool(
      {
        type: 'function',
        function: {
          name: 'write_file',
          description: 'Write text content to a file in the workspace (whole-file overwrite, parent directories created automatically)',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Path relative to the workspace root' },
              content: { type: 'string', description: 'The full text content to write' },
            },
            required: ['path', 'content'],
          },
        },
      },
      async (args) => {
        const r = await fsTool({
          op: 'write',
          path: String(args.path ?? ''),
          content: String(args.content ?? ''),
        });
        return `Wrote ${r.bytes ?? 0} bytes`;
      },
    ),
    defineTool(
      {
        type: 'function',
        function: {
          name: 'edit_file',
          description:
            'Replace one text fragment of a workspace file exactly. old_string must match the current file content exactly and be unique ' +
            '(widen the context lines when it is not); use replace_all only for replacing every identical occurrence in the file. ' +
            'Prefer it for modifying existing files; do not rewrite a long file wholesale with write_file, and do not use shell sed',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Path relative to the workspace root' },
              old_string: { type: 'string', description: 'The original text to replace (include context lines to make it unique)' },
              new_string: { type: 'string', description: 'The replacement text' },
              replace_all: { type: 'boolean', description: 'Replace every occurrence (default false: only when the match is unique)' },
            },
            required: ['path', 'old_string', 'new_string'],
          },
        },
      },
      async (args) => {
        try {
          const r = await fsTool({
            op: 'edit',
            path: String(args.path ?? ''),
            oldString: String(args.old_string ?? ''),
            newString: String(args.new_string ?? ''),
            ...(args.replace_all === true ? { replaceAll: true } : {}),
          });
          return `Replaced ${r.replaced ?? 1} occurrence(s); the file is now ${r.bytes ?? 0} bytes`;
        } catch (e) {
          return String(e instanceof Error ? e.message : e);
        }
      },
    ),
    defineTool(
      {
        type: 'function',
        function: {
          name: 'list_dir',
          description:
            'List the entries of a directory. Default is the workspace; root="external" lists the external data directories the user registered (read-only)',
          parameters: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description: 'Path relative to the workspace root (default: the root), or a directory path under the external root',
              },
              root: { type: 'string', enum: ['workspace', 'external'], description: 'Default workspace' },
            },
          },
        },
      },
      async (args) => {
        const root = args.root === 'external' ? 'external' : 'workspace';
        const r = await fsTool({ op: 'list', path: String(args.path ?? '') || '.', root });
        return clipFeedback(
          (r.entries ?? []).map((e) => `${e.name}${e.dir ? '/' : ''}`).join('\n'),
          'directory listing ',
        );
      },
    ),
    defineTool(
      {
        type: 'function',
        function: {
          name: 'run_script',
          description:
            'Run a workspace script as a background task (for long jobs: preprocessing, data analysis; the interpreter is picked by extension - python/bash/node, anything else runs by its shebang). ' +
            'Returns a task id immediately; the result is reported back to this conversation automatically on completion, and interim output is read with read_script_log(task_id). ' +
            'Do not run long scripts through shell (30s timeout)',
          parameters: {
            type: 'object',
            properties: {
              script: { type: 'string', description: 'Script path relative to the workspace root' },
              args: { type: 'array', items: { type: 'string' }, description: 'Command-line arguments (passed one by one)' },
              purpose: {
                type: 'string',
                description:
                  'One sentence on what the script is for (the user reads it in the scripts panel to decide whether to keep it); state the intent and the output, not the implementation',
              },
            },
            required: ['script', 'purpose'],
          },
        },
      },
      async (args) => {
        try {
          const id = await startScript(
            String(args.script ?? ''),
            Array.isArray(args.args) ? args.args.map(String) : undefined,
            conv,
            modelId,
            undefined,
            String(args.purpose ?? '').trim() || undefined,
          );
          return `Script task started: ${id}. Interim output: read_script_log(task_id="${id}"); the result is reported back to this conversation automatically on completion (no need to poll).`;
        } catch (e) {
          return String(e instanceof Error ? e.message : e);
        }
      },
    ),
    defineTool(
      {
        type: 'function',
        function: {
          name: 'read_script_log',
          description:
            'Read the log of a script task (the task_id returned by run_script); the receipt header carries the task status and runtime. With tail only the last N lines are returned. ' +
            'The conversation is woken automatically when the script completes - use this tool only for interim diagnosis (suspected drift or failure attribution), do not poll for progress',
          parameters: {
            type: 'object',
            properties: {
              task_id: { type: 'string', description: 'Task id returned by run_script' },
              tail: { type: 'integer', description: 'Only the last N lines (for long logs)' },
            },
            required: ['task_id'],
          },
        },
      },
      async (args) => {
        try {
          const taskId = String(args.task_id ?? '');
          const lines = await getScriptLog(taskId);
          /* The receipt header carries the task status (facts + suggested action in one package): running tasks state that completion auto-wakes, ending the polling loop where the model treats read logs as its only progress signal */
          let head = '';
          try {
            const task = (await listScripts()).find((t) => t.id === taskId);
            if (task) {
              const mins = Math.max(
                1,
                Math.round((Date.now() - new Date(`${task.startedAt.replace(' ', 'T')}Z`).getTime()) / 60_000),
              );
              head =
                task.status === 'running'
                  ? `[script ${taskId} - running - ${mins} min elapsed] this conversation is woken automatically on completion; no need to check repeatedly.\n`
                  : `[script ${taskId} - ${task.status} - finished]\n`;
            }
          } catch {
            /* A failing task-table read must not affect the log body */
          }
          const tail = Number.isInteger(args.tail) && Number(args.tail) > 0 ? Number(args.tail) : 0;
          const shown = tail ? lines.slice(-tail) : lines;
          return shown.length
            ? clipFeedback(head + shown.join('\n'), 'script log ')
            : `${head}(no output yet - the script may have just started; check again later)`;
        } catch (e) {
          return String(e instanceof Error ? e.message : e);
        }
      },
    ),
    defineTool(
      {
        type: 'function',
        function: {
          name: 'stop_script',
          description: 'Stop a running script task (cut the loss as soon as a script is found heading the wrong way)',
          parameters: {
            type: 'object',
            properties: { task_id: { type: 'string', description: 'Task id returned by run_script' } },
            required: ['task_id'],
          },
        },
      },
      async (args) => {
        try {
          await stopScript(String(args.task_id ?? ''));
          return 'Stop signal sent.';
        } catch (e) {
          return String(e instanceof Error ? e.message : e);
        }
      },
    ),
    defineTool(
      {
        type: 'function',
        function: {
          name: 'shell',
          description:
            'Run one shell command in the workspace directory and return stdout/stderr/exit code (30s limit). ' +
            'Read-only commands (ls/cat/grep/jq/awk etc.) run directly; everything else needs user approval - ' +
            'when denied, switch to an approach that does not need the command',
          parameters: {
            type: 'object',
            properties: { cmd: { type: 'string', description: 'The command to run' } },
            required: ['cmd'],
          },
        },
      },
      async (args, ctx) => {
        const cmd = String(args.cmd ?? '');
        let r = await shellTool(cmd);
        if (r.needApproval) {
          /* The 'always allow in conversation' fast path is decided per segment of the whole command: having allowed only ls must not allow 'ls && rm -rf ...' - every segment's main command name must be in the allow set to pass, otherwise the card shows. */
          const heads = cmd
            .split(/&&|\|\||;|\||\n/)
            .map((seg) => seg.trim().split(/\s+/).filter((t) => t && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)))
            .map((toks) => {
              let i = 0;
              if (toks[0] === 'timeout') {
                i += 1;
                while (i < toks.length && /^[\d.]+[a-z]?$/i.test(toks[i])) i += 1;
              }
              return (toks[i] ?? '').replace(/^["']|["']$/g, '');
            })
            .filter(Boolean);
          if (heads.length && heads.every((n) => ctx.allowedCommands?.has(n))) {
            r = await shellTool(cmd, true);
          } else {
            const ok = await ctx.requestApproval(cmd, r.reason, r.command || heads[0] || '');
            if (!ok) {
              return 'The user denied this command. Switch to an approach that does not need it, or explain to the user why it is needed.';
            }
            r = await shellTool(cmd, true);
          }
        }
        if (r.needApproval) {
          return 'The server still requires approval after the command was approved (abnormal state); not executed.';
        }
        /* With strictNullChecks off the optional discriminant is not narrowed; explicitly fall through to the execution-result shape */
        const done = r as ShellResult;
        return [
          `exit=${done.code}${done.timedOut ? ' (killed on timeout)' : ''}`,
          `stdout:`,
          clipFeedback(done.stdout || '(empty)', 'stdout '),
          `stderr:`,
          clipFeedback(done.stderr || '(empty)', 'stderr '),
        ].join('\n');
      },
    ),
  ];
}

/** Compact guide for the config page (new-page assistants): form filling is narrow and does not need the workbench guide's data exploration/background scripts/plugins - long instructions push reasoning models into a chained-verification mode (long thinking + source digging) while here 90% of questions should be answered directly. No read_swift_source guidance: CLI arg details are covered by the cli-reference.md skill. */
export const CONFIG_ASSISTANT_GUIDE = [
  '## Config assistant action guide',
  '- Answer form-filling questions directly first (starting values, field meanings, either-or advice need no tool call); for parameter details use read_skill on the skill docs (swift-usage cli-reference.md lists every CLI argument) instead of digging through the installed source.',
  '- Environment facts (GPU list, swift/evalscope versions, python interpreter) come in one env_info call; do not probe them one by one.',
  '- Consult the docs only when unsure, and once; if still unsure afterwards tell the user honestly instead of chained verification.',
].join('\n');

/** Workbench action guide (standing injection): explains the correct entry points for four frequent questions - how to use swift, where to find datasets, who decides the model, how to pick GPU shard counts - without it the model navigates alone via swift --help, nvidia-smi and source digging, each needing approval. Task-specific domain knowledge (e.g. how to configure self-cognition) is not here: skills docs + list_catalog + user input cover it. */
export const WORKBENCH_GUIDE = [
  '## Workbench action guide',
  '- swift usage is governed by the bundled skills: your context holds a one-line purpose index per skill; on a match, read the main doc with read_skill (e.g. swift-usage/SKILL.md) and its companion docs (full CLI arguments, components, plugins, server-client). Do not answer usage questions with swift --help or by digging through the installed source.',
  '- For details the skills docs lack, or when the docs seem to disagree with the installed version, verify with read_swift_source against the swift source in the current python environment (path relative to the package root, e.g. dev/config/train_config.py) - docs first, source is the arbiter, not the first choice.',
  '- Find dataset/model candidates with list_catalog (the full swift registry: datasets carry tags and popularity, models carry model_type; cached marks a local copy): search before asking; for ModelScope platform and Hub operations read ms-hub/SKILL.md with read_skill first.',
  '- The model must be chosen by the user (hub id or local path): when missing, show the list_catalog candidates and let the user pick; do not guess.',
  '- Plan compute with env_info (local GPU list and swift environment): for local training the card count decides nproc_per_node (create_train gpus takes the card id list); for a ray cluster only pass ray_address, never local card ids.',
  '- When env_info shows no visible GPU, do not create a local training job (it cannot run): stop and ask the user whether to switch to the ModelScope training service (remote mode; the ModelScope token must be configured in Settings); only after the user agrees use create_train with remote=true. Never pick remote on the user\'s behalf.',
  '- Get environment facts in one go: GPU/card count, swift and evalscope availability, python interpreter are all in the env_info result - do not write probe scripts or chained shell commands for them (each needs approval and burns rounds). Fill model/dataset hub ids (or local paths) directly: downloads are deduplicated by the ModelScope cache and skipped when present, no need to check the local cache. For swift behavior questions (template rendering, data fields) arbitrate with read_swift_source. Spend your effort on dataset choice, model choice, training configuration, experiment design, algorithms and metric design.',
  '- When the user\'s raw data is needed, first ask about the format and where it lives: for paths outside the workspace, ask the user to register them under "Preferences -> External data directories" (read-only), then probe with dataset_profile/read_file/list_dir using root="external"; for large files use shell head/wc/jq (not limited to the workspace).',
  '- Long scripts (preprocessing, data analysis): write_file into the workspace, then run_script in the background (shell has a 30s timeout). The result is reported back to this conversation automatically on completion - after launching, the turn can wrap up and wait for the notice; use read_script_log only for interim diagnosis (suspected drift or failure attribution), never poll for progress. Modify existing files with edit_file exact replacement, not sed.',
  '- Start data probing with dataset_profile (row count/columns/samples/field distribution in one call, external roots supported); only for statistics it cannot cover (relational pairing, cross validation) write one consolidated run_script whose output is limited to summary statistics and a few samples (tens of lines). Do not probe in chained small shell steps - every tool result enters the history and is resent each round, so chained probing costs rounds x context size twice over. Keep the print output of probing scripts at the summary level: full details go to files and are fetched in fragments on demand.',
  '- Locate first, then fetch fragments: grep (regex search for "file:line") -> read_file offset/limit for only the few dozen lines around the hit; never read a whole file, and do not assemble head/tail/grep in a shell pipeline. Large files (raw data, full detail dumps) always go through "grep to locate + line-range read"; reading whole is the last resort.',
  '- Plugins (custom datasets, rewards, tools etc. as .py) go to workspace/plugins/<name>.py: the plugins page and the training forms pick them up immediately; the full custom-dataset procedure is in swift-usage custom-data.md (read with read_skill).',
  '- Interaction model of this workbench: create_train and friends "navigate to the target page and prefill the form"; submission is done by the user clicking start on that page. After navigation the page assistant continues this conversation, so there is no need to repeat the background.',
].join('\n');

/** Skill docs tool: read_skill. The context only holds a one-line purpose index per skill - the main doc (SKILL.md) and attachments (full CLI args, components, plugins, server-client, etc.) are expanded on demand through it. The docs are physically outside the workspace where read_file/shell cannot reach. */
export function readSkillDocTool(): AgentTool {
  return defineTool(
    {
      type: 'function',
      function: {
        name: 'read_skill',
        description:
          'Expand the doc of a bundled skill: the main doc (e.g. "swift-usage/SKILL.md") or a companion doc (e.g. "swift-usage/cli-reference.md"). ' +
          'Your context only holds a one-line purpose per skill - when the task matches one, read its main doc first, then the companion docs it points to. ' +
          'Long docs are read in offset/limit segments (default the first 200 lines); the receipt header carries the line range and the continuation hint',
        parameters: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'Doc path like "swift-usage/SKILL.md" (main doc) or "swift-usage/cli-reference.md" (companion) - use the names listed in the skill index in your context',
            },
            offset: { type: 'integer', description: 'Start line (1-based, read a fragment together with limit)' },
            limit: { type: 'integer', description: 'Number of lines to read (default the first 200 lines, max 2000)' },
          },
          required: ['path'],
        },
      },
    },
    async (args) => {
      const path = String(args.path ?? '').replace(/^\/+/, '');
      const slash = path.indexOf('/');
      if (slash <= 0) {
        return 'Path looks like "<skill>/<file>": main doc e.g. "swift-usage/SKILL.md", companion doc e.g. "swift-usage/cli-reference.md" - use the names listed in the skill index in your context.';
      }
      const offset = Number.isInteger(args.offset) && Number(args.offset) > 0 ? Number(args.offset) : undefined;
      const limit = Number.isInteger(args.limit) && Number(args.limit) > 0 ? Number(args.limit) : undefined;
      try {
        const r = await readSkillDoc(path.slice(0, slash), path.slice(slash + 1), {
          ...(offset ? { offset } : {}),
          ...(limit ? { limit } : {}),
        });
        /* Line-range metadata header + truncation guard, same shape as read_swift_source: main docs can reach tens of thousands of chars, and an unbounded full read eats a large share of the context budget and is resent every round. */
        const end = r.offset + r.lines - 1;
        const rangeNote = r.reachedEnd
          ? `(lines ${r.offset}-${end}, end of file reached)`
          : `(lines ${r.offset}-${end}, more content follows - continue with offset=${end + 1})`;
        return clipFeedback(`${rangeNote}\n${r.content}`, 'skill doc ');
      } catch (e) {
        return String(e instanceof Error ? e.message : e);
      }
    },
  );
}

/** Registry candidate search tool: list_catalog. Same data source as the new-page dropdowns (full MODEL_MAPPING / DATASET_MAPPING + locally cached models) - the authoritative answer to where to find datasets and which models are candidates, replacing the model digging through cache directories with shell. */
export function listCatalogTool(): AgentTool {
  const format = (entries: CatalogEntry[]): string =>
    entries.length
      ? entries.map((e) => `- ${e.id}${e.tags.length ? ` (${e.tags.slice(0, 3).join(' - ')})` : ''}${e.cached ? ' [cached locally]' : ''}`).join('\n')
      : 'No matching candidates; try another keyword, or use the hub id / local path the user gave.';
  return defineTool(
    {
      type: 'function',
      function: {
        name: 'list_catalog',
        description:
          'Search the swift registry for model or dataset candidates (a shortcut when picking for a new train/eval/deploy task). ' +
          'Dataset entries carry tags (the fire emoji marks docs-flagged important datasets), model entries carry model_type, ' +
          'cached marks a local copy. The list is a shortcut, not a whitelist - ids outside it that the user gives work too',
        parameters: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['dataset', 'model'], description: 'Which kind to search' },
            query: { type: 'string', description: 'Keyword (substring match on id and tags, e.g. self, gsm8k, qwen); empty = high-priority candidates only' },
            limit: { type: 'integer', description: 'Max entries to return, default 20' },
          },
          required: ['kind'],
        },
      },
    },
    async (args) => {
      const kind = args.kind === 'model' ? 'model' : 'dataset';
      const query = String(args.query ?? '').toLowerCase();
      const limit = Number.isInteger(args.limit) && Number(args.limit) > 0 ? Number(args.limit) : 20;
      try {
        const catalog = await listCatalog();
        const all = kind === 'model' ? catalog.models : catalog.datasets;
        const matched = all.filter(
          (e) => !query || e.id.toLowerCase().includes(query) || e.tags.some((t) => t.toLowerCase().includes(query)),
        );
        /* Without a keyword, popular first (🔥 / cached / tagged); with a keyword, keep registry order */
        const ranked = query
          ? matched
          : matched.sort((a, b) => Number(b.cached ?? false) - Number(a.cached ?? false) || b.tags.length - a.tags.length);
        return `${kind} candidates (${matched.length} total, showing the first ${Math.min(limit, ranked.length)}):\n${format(ranked.slice(0, limit))}`;
      } catch (e) {
        return `Registry read failed: ${String(e instanceof Error ? e.message : e)}`;
      }
    },
  );
}

/** Model id resolution tool: search_models. Colloquial names/abbreviations (e.g. "qwen3.5-4b") -> tokenized AND match against real hub ids in the catalog. Shared by every New page config assistant and the main chat; when nothing matches, the feedback suggests shorter keywords or asking the user instead of using the raw text as an id. */
export function searchModelsTool(): AgentTool {
  return defineTool(
    {
      type: 'function',
      function: {
        name: 'search_models',
        description:
          'Search the model catalog by keyword (hub ids from the swift MODEL_MAPPING registry). ' +
          'When the user names a model colloquially or by abbreviation (e.g. "qwen3.5-4b"), resolve the real hub id with it before writing the model field; ' +
          'if nothing matches retry with a shorter keyword, and if still nothing ask the user - never use the user\'s raw words as the id',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Keyword (name fragments, several words allowed, e.g. "qwen3.5 4b")' },
          },
          required: ['query'],
        },
      },
    },
    async (args) => {
      const query = String(args.query ?? '').toLowerCase().trim();
      const words = query.split(/[\s\-_/]+/).filter(Boolean);
      if (!words.length) return 'Empty keyword.';
      let models: CatalogEntry[];
      try {
        ({ models } = await listCatalog());
      } catch {
        return 'Model catalog unreachable; ask the user for the full hub id.';
      }
      /* Tokenized AND match (case-insensitive): every token must appear in the id */
      const hits = models
        .filter((m) => {
          const id = m.id.toLowerCase();
          return words.every((w) => id.includes(w));
        })
        .slice(0, 20);
      if (!hits.length) {
        return `No model in the catalog matches "${query}"; retry with a shorter keyword (e.g. the family name only), or ask the user for the full hub id.`;
      }
      return `${hits.length} matches (max 20 listed):\n${hits
        .map((m) => `- ${m.id}${m.modelType ? ` (${m.modelType})` : ''}${m.cached ? ' (cached locally)' : ''}`)
        .join('\n')}`;
    },
  );
}

/** Runtime environment tool: env_info. GPU + swift version/path + python; check this before planning shards. Benchmarks are two steps: the no-arg name list (for picking a benchmark) and the benchmark-arg query for one benchmark's subset value ranges (for building --eval_dataset_args). Split because the full ranges span 100+ benchmarks at ~20k chars, which would blow the per-turn context budget within a few tool rounds, while picking only needs names and only the chosen one needs its ranges. */
export function envInfoTool(): AgentTool {
  return defineTool(
    {
      type: 'function',
      function: {
        name: 'env_info',
        description:
          'Query the runtime environment: local GPU list (index/model/memory usage), swift version and install path, python interpreter, ' +
          'and the evalscope benchmark name list (--eval_dataset / evalPlan only accept those exact names). ' +
          'With the benchmark argument it instead returns that benchmark\'s subset value ranges (query after choosing the benchmark, not the full ranges without args). ' +
          'Check this before planning GPU/shard usage for training or deployment, or before choosing an eval dataset; do not probe with nvidia-smi or similar commands',
        parameters: {
          type: 'object',
          properties: {
            benchmark: { type: 'string', description: 'Benchmark name whose subset ranges are wanted (from the name list returned without args)' },
          },
        },
      },
    },
    async (args: { benchmark?: string } = {}) => {
      try {
        const env = await envInfo();
        /* With args: one benchmark's subset value ranges (large, given on demand) */
        if (args.benchmark) {
          const name = String(args.benchmark).trim();
          if (!env.benchmarks) {
            return 'evalscope benchmark registry unreachable (verify the subset names with a read-only command when needed)';
          }
          const subsets = env.benchmarks[name];
          if (!subsets) {
            return `Benchmark "${name}" is not in the registry; call env_info without args to get the benchmark name list and retry with an exact name`;
          }
          return subsets.length
            ? [
                `${name} subsets (${subsets.length}):`,
                subsets.join(' | '),
                `Subset passthrough example: --eval_dataset_args '{"${name}":{"subset_list":["${subsets[0]}"]}}'`,
              ].join('\n')
            : `${name} (no subsets; use the benchmark name directly)`;
        }
        const gpuLines = env.gpus.length
          ? env.gpus.map((g) => `- GPU ${g.index}: ${g.name}, memory ${g.used}/${g.total} MiB`).join('\n')
          : '(no visible GPU or no driver) - local training cannot run: do not create a local training job; first ask the user whether to switch to the ModelScope training service (remote mode; the ModelScope token must be configured in Settings) and use create_train with remote=true only after the user agrees';
        return [
          'GPU list:',
          gpuLines,
          `swift: ${env.swift ? `${env.swift.version} (installed at ${env.swift.path})` : 'not installed in the current python environment'}`,
          `python: ${env.python}`,
          `evalscope: ${env.evalscope ? env.evalscope.version : 'not installed (the eval chain needs a self-built harness or an install first)'}`,
          env.benchmarks
            ? [
                `evalscope benchmarks (${Object.keys(env.benchmarks).length}; --eval_dataset / evalPlan only accept these exact names; subsets are passed through with --eval_dataset_args):`,
                Object.keys(env.benchmarks).join(', '),
                'Once chosen, query its subset ranges: env_info {"benchmark":"<name>"}; ' +
                  'passthrough example: --eval_dataset_args \'{"live_code_bench":{"subset_list":["release_v6"]}}\'',
              ].join('\n')
            : 'evalscope benchmark registry unreachable (verify the names with a read-only command when --eval_dataset is needed)',
          'For local training nproc_per_node should equal the selected card count.',
          'These are all the authoritative facts about this machine - do not write probe scripts for them (GPU and dependency versions are all here); spend your effort on data, model and experiment design.',
        ].join('\n');
      } catch (e) {
        return `Environment read failed: ${String(e instanceof Error ? e.message : e)}`;
      }
    },
  );
}

/** Installed swift source tool: read_swift_source. The arbitration channel when skill docs come up empty or the docs seem out of step with the installed version - docs first, source verification is a fallback, not the first choice. The server pins the path inside the swift package root of the current python environment (read-only); the model need not know the absolute path and cannot read files outside the package. */
export function readSwiftSourceTool(): AgentTool {
  return defineTool(
    {
      type: 'function',
      function: {
        name: 'read_swift_source',
        description:
          'Read the source of the swift package installed in the current python environment (path relative to the package root, e.g. "dev/config/train_config.py"; ' +
          'op=list lists the directory structure). For long files locate the lines with grep(root="swift") first, then read the hit with offset/limit; never read whole. ' +
          'Use it for details the skills docs lack, or to verify the real behavior of the installed version; ' +
          'for everyday usage questions consult the skills docs first - source is the arbiter, not the first choice',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Path relative to the swift package root; "." or a directory path works with list' },
            op: { type: 'string', enum: ['read', 'list'], description: 'Read a file (default) or list a directory' },
            offset: { type: 'integer', description: 'Start line (1-based, read a fragment together with limit)' },
            limit: { type: 'integer', description: 'Number of lines to read (default the first 200 lines, max 2000)' },
          },
          required: ['path'],
        },
      },
    },
    async (args) => {
      /* Models often pass repo-relative paths like "swift/dev/..."; strip the package-name prefix */
      let path = String(args.path ?? '').replace(/^\/+/, '');
      if (path === 'swift' || path.startsWith('swift/')) path = path.slice('swift/'.length) || '.';
      const op = args.op === 'list' ? 'list' : 'read';
      const offset = Number.isInteger(args.offset) && Number(args.offset) > 0 ? Number(args.offset) : undefined;
      const limit = Number.isInteger(args.limit) && Number(args.limit) > 0 ? Number(args.limit) : undefined;
      try {
        const r = await fsTool({ op, path, root: 'swift', ...(offset ? { offset } : {}), ...(limit ? { limit } : {}) });
        if (op === 'list')
          return clipFeedback(
            (r.entries ?? []).map((e) => `${e.name}${e.dir ? '/' : ''}`).join('\n') || '(empty directory)',
            'package directory listing ',
          );
        /* Line-range metadata header + truncation guard, same shape as read_file: source files easily exceed a thousand lines, and an unbounded full read puts 10k+ chars into history and resends them every round. */
        if (r.lines !== undefined) {
          const start = r.offset ?? offset ?? 1;
          const end = start + r.lines - 1;
          const rangeNote = r.reachedEnd
            ? `(lines ${start}-${end}, end of file reached)`
            : `(lines ${start}-${end}, more content follows - continue with offset=${end + 1})`;
          return clipFeedback(`${rangeNote}\n${r.content ?? ''}`, 'swift source ');
        }
        return clipFeedback(r.content ?? '', 'swift source ');
      } catch (e) {
        return String(e instanceof Error ? e.message : e);
      }
    },
  );
}

/** Web search tool (via Tavily, relayed by the server) */
export function webSearchTool(): AgentTool {
  return defineTool(
    {
      type: 'function',
      function: {
        name: 'web_search',
        description:
          'Search the web and return numbered results (title, link, summary; max 5). ' +
          'For recency/version questions search before answering; retry with other keywords when the results are not enough',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string', description: 'Search keywords; distill them yourself' } },
          required: ['query'],
        },
      },
    },
    async (args) => formatSearchHits(await webSearch(String(args.query ?? ''))),
  );
}
