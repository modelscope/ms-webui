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
  '你可以随时调用 web_search 工具检索网络信息。时效性、版本号、最新动态这类' +
  '问题先检索再回答；检索词自行提炼，一次结果不够可以换个关键词再搜。' +
  '回答时注明来源编号，检索不到的如实说明。';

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
  if (!hits.length) return '没有检索到相关结果。可以换个关键词再试，或如实说明无法检索到。';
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
    `${head}\n…（${label}已截断：省略中段 ${omitted} 字符、共 ${text.length} 字符。` +
    `需要别的片段就缩小命令/读取范围再取：head/tail/grep 过滤，或指定更小的文件段落）…\n${tail}`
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
            '读取文本文件的指定行范围（offset/limit，1-based 起始行 + 行数，默认前 200 行）。' +
            '定位工作流：先 grep 拿"文件:行号"再用 offset 读命中处片段，不要整读大文件。' +
            '默认在工作空间里（相对 ~/.trainbench/workspace）；root="external" 读用户登记的外部数据目录' +
            '（绝对路径，只读——探查原始数据用；GB 级大文件也走行范围读）',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: '文件路径：workspace 根的相对路径，或 external 模式下的绝对路径' },
              root: {
                type: 'string',
                enum: ['workspace', 'external'],
                description: '默认 workspace；external = 用户在偏好设置里登记的外部数据目录',
              },
              offset: { type: 'integer', description: '起始行号（1-based，默认 1）' },
              limit: { type: 'integer', description: '读取行数（默认 200，上限 2000）' },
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
              ? `（第 ${start}–${end} 行，已到文件尾）`
              : `（第 ${start}–${end} 行，其后还有内容——续读传 offset=${end + 1}）`;
            return clipFeedback(`${rangeNote}\n${r.content ?? ''}`, '文件内容 ');
          }
          return clipFeedback(r.content ?? '', '文件内容 ');
        } catch (e) {
          /* The error points the way: skill docs are not in the workspace, yet using this tool for them is the most common mistake */
          return `${String(e instanceof Error ? e.message : e)}\n提示：技能文档（如 swift-usage/cli-reference.md）用 read_skill 工具读取；` +
            `${root === 'external' ? '外部路径需要用户先在"偏好设置 → 外部数据目录"里登记。' : '原始数据等外部路径走 root="external"（需用户已登记）。'}`;
        }
      },
    ),
    defineTool(
      {
        type: 'function',
        function: {
          name: 'dataset_profile',
          description:
            '一次调用给出数据文件画像：行数/字节/列名/抽样 3 条/字段值分布（csv/tsv/jsonl/json，支持 GB 级流式）。' +
            '数据探查（几行、什么列、某字段取值）先用它，不要用 shell 连环 wc/head/grep 或单行 python 统计摸数据；' +
            '需要更复杂的统计才写脚本 run_script',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: '文件路径：workspace 根的相对路径，或 external 模式下的绝对路径' },
              root: {
                type: 'string',
                enum: ['workspace', 'external'],
                description: '默认 workspace；external = 用户在偏好设置里登记的外部数据目录',
              },
              field: { type: 'string', description: '可选：统计该字段的值分布（top 20 + distinct 总数）' },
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
            `文件 ${path} · ${r.sizeBytes ?? '?'} 字节 · ${r.rows ?? '?'} 行 · 列 ${r.columns?.length ?? 0} 个` +
              `${r.truncated ? '（扫描超 8s 截断，行数是下界）' : ''}${r.badRows ? ` · ${r.badRows} 行解析失败跳过` : ''}`,
            r.columns?.length ? `列名：${r.columns.join('、')}` : '',
            r.samples?.length ? `抽样（前 ${r.samples.length} 条）：\n${r.samples.join('\n')}` : '',
            r.fieldStats
              ? `字段 ${field} 值分布（distinct ${r.fieldStats.distinct}${r.fieldStats.truncated ? '（超上限只列 top）' : ''}）：\n` +
                r.fieldStats.top.map(([v, c]) => `  ${v}: ${c}`).join('\n')
              : '',
          ].filter(Boolean);
          return clipFeedback(parts.join('\n'), '数据画像 ');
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
            '用正则搜索文件内容，返回"相对路径:行号:该行内容"列表。定位信息的首选工具：' +
            '找到行号后用 read_file 的 offset/limit 读上下文片段。默认搜整个工作空间；' +
            'root="external" 搜用户登记的外部数据目录（path 给相对该根的路径）；root="swift" 搜安装的 swift 源码',
          parameters: {
            type: 'object',
            properties: {
              pattern: { type: 'string', description: '正则表达式（JavaScript RegExp 语法，如 "def train|loss_fn"）' },
              path: { type: 'string', description: '搜索起点：相对根的目录或文件路径（默认 "." 搜整个根）' },
              root: {
                type: 'string',
                enum: ['workspace', 'external', 'swift'],
                description: '默认 workspace',
              },
              max_results: { type: 'integer', description: '命中条数上限（默认 50，上限 200）' },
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
            return `没有命中（扫描 ${r.scanned ?? 0} 个文件）。换更宽的 pattern 或扩大 path 范围。`;
          }
          return clipFeedback(
            [
              `${matches.length} 处命中${r.truncated ? '（已截断：缩小 path 范围或收紧 pattern）' : ''}（扫描 ${r.scanned ?? 0} 个文件）：`,
              ...matches,
            ].join('\n'),
            'grep 命中 ',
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
          description: '把文本内容写入工作空间的文件（整体覆盖，父目录自动创建）',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: '相对工作空间根的路径' },
              content: { type: 'string', description: '要写入的全部文本内容' },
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
        return `已写入 ${r.bytes ?? 0} 字节`;
      },
    ),
    defineTool(
      {
        type: 'function',
        function: {
          name: 'edit_file',
          description:
            '精确替换工作空间里一个文件的一段文本。old_string 必须与文件当前内容完全一致且唯一' +
            '（不唯一就扩大上下文行）；整份文件里多处相同替换才用 replace_all。' +
            '修改已有文件优先用它，不要用 write_file 整体重写长文件，也不要用 shell sed',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: '相对工作空间根的路径' },
              old_string: { type: 'string', description: '要替换的原文（带上下文行保证唯一）' },
              new_string: { type: 'string', description: '替换后的内容' },
              replace_all: { type: 'boolean', description: '替换全部出现处（默认 false，仅唯一匹配时替换）' },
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
          return `已替换 ${r.replaced ?? 1} 处，文件现在 ${r.bytes ?? 0} 字节`;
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
            '列出一个目录下的条目。默认在工作空间里；root="external" 列用户登记的外部数据目录（只读）',
          parameters: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description: 'workspace 根的相对路径（默认根目录），或 external 模式下的目录路径',
              },
              root: { type: 'string', enum: ['workspace', 'external'], description: '默认 workspace' },
            },
          },
        },
      },
      async (args) => {
        const root = args.root === 'external' ? 'external' : 'workspace';
        const r = await fsTool({ op: 'list', path: String(args.path ?? '') || '.', root });
        return clipFeedback(
          (r.entries ?? []).map((e) => `${e.name}${e.dir ? '/' : ''}`).join('\n'),
          '目录清单 ',
        );
      },
    ),
    defineTool(
      {
        type: 'function',
        function: {
          name: 'run_script',
          description:
            '把工作空间里的一个脚本作为后台任务执行（长作业专用：前处理、数据分析；解释器按扩展名分派——python/bash/node，其余按 shebang 直接执行）。' +
            '立即返回任务 id；完成后结果会自动通知回本对话，中途输出用 read_script_log(task_id) 查看。' +
            '不要用 shell 跑长脚本（30 秒会超时）',
          parameters: {
            type: 'object',
            properties: {
              script: { type: 'string', description: '相对工作空间根的脚本路径' },
              args: { type: 'array', items: { type: 'string' }, description: '命令行参数（逐个传递）' },
              purpose: {
                type: 'string',
                description:
                  '一句话说明这个脚本用来干什么（用户在脚本面板参考这句话决定是否保存它）；写意图与产出，不写实现细节',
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
          return `脚本任务已启动：${id}。中途输出用 read_script_log(task_id="${id}") 查看；完成后会自动通知回本对话（无需反复轮询）。`;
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
            '读取一个脚本任务的日志（run_script 返回的 task_id），回执头部带任务状态与运行时长；带 tail 只取最后 N 行。' +
            '脚本完成后会自动唤醒本对话——本工具只用于中途诊断（怀疑跑偏/失败归因），不要反复轮询进度',
          parameters: {
            type: 'object',
            properties: {
              task_id: { type: 'string', description: 'run_script 返回的任务 id' },
              tail: { type: 'integer', description: '只取最后 N 行（长日志时用）' },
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
                  ? `[脚本 ${taskId} · running · 已运行 ${mins} 分钟] 完成后会自动唤醒本对话，无需反复查看。\n`
                  : `[脚本 ${taskId} · ${task.status} · 已结束]\n`;
            }
          } catch {
            /* A failing task-table read must not affect the log body */
          }
          const tail = Number.isInteger(args.tail) && Number(args.tail) > 0 ? Number(args.tail) : 0;
          const shown = tail ? lines.slice(-tail) : lines;
          return shown.length
            ? clipFeedback(head + shown.join('\n'), '脚本日志 ')
            : `${head}（暂无输出——脚本可能刚启动，稍后再查）`;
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
          description: '停止一个还在运行的脚本任务（发现脚本跑错了方向时及时止损）',
          parameters: {
            type: 'object',
            properties: { task_id: { type: 'string', description: 'run_script 返回的任务 id' } },
            required: ['task_id'],
          },
        },
      },
      async (args) => {
        try {
          await stopScript(String(args.task_id ?? ''));
          return '已发送停止信号。';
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
            '在工作空间目录执行一条 shell 命令并返回 stdout/stderr/退出码（限时 30 秒）。' +
            '只读命令（ls/cat/grep/jq/awk 等）直接执行，其余需要用户批准——' +
            '被拒绝时换不需要该命令的做法',
          parameters: {
            type: 'object',
            properties: { cmd: { type: 'string', description: '要执行的命令' } },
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
              return '用户拒绝了这条命令的执行。请换一种不需要它的做法，或向用户解释为什么需要。';
            }
            r = await shellTool(cmd, true);
          }
        }
        if (r.needApproval) {
          return '命令获批后服务端仍要求审批（异常状态），未执行。';
        }
        /* With strictNullChecks off the optional discriminant is not narrowed; explicitly fall through to the execution-result shape */
        const done = r as ShellResult;
        return [
          `exit=${done.code}${done.timedOut ? '（超时被终止）' : ''}`,
          `stdout:`,
          clipFeedback(done.stdout || '(空)', 'stdout '),
          `stderr:`,
          clipFeedback(done.stderr || '(空)', 'stderr '),
        ].join('\n');
      },
    ),
  ];
}

/** Compact guide for the config page (new-page assistants): form filling is narrow and does not need the workbench guide's data exploration/background scripts/plugins - long instructions push reasoning models into a chained-verification mode (long thinking + source digging) while here 90% of questions should be answered directly. No read_swift_source guidance: CLI arg details are covered by the cli-reference.md skill. */
export const CONFIG_ASSISTANT_GUIDE = [
  '## 配置助手行动指引',
  '- 填表问题先直接回答（起手值、字段含义、二选一建议都不要查工具）；需要参数细节时用 read_skill 查技能文档（swift-usage 的 cli-reference.md 列了 CLI 全参数），不要翻安装源码。',
  '- 环境事实（GPU 清单、swift/evalscope 版本、python 解释器）用 env_info 一次拿全，不要逐项探测。',
  '- 答案拿不准才查一次文档；查了还拿不准就如实告诉用户，不要连环查证。',
].join('\n');

/** Workbench action guide (standing injection): explains the correct entry points for four frequent questions - how to use swift, where to find datasets, who decides the model, how to pick GPU shard counts - without it the model navigates alone via swift --help, nvidia-smi and source digging, each needing approval. Task-specific domain knowledge (e.g. how to configure self-cognition) is not here: skills docs + list_catalog + user input cover it. */
export const WORKBENCH_GUIDE = [
  '## 工作台行动指引',
  '- swift 的用法以附带技能为准：上下文里是每份技能的一行用途索引，命中后用 read_skill 读主文档（如 swift-usage/SKILL.md）与附属文档（CLI 全参数、组件、插件、server-client）；不要用 swift --help 或翻安装源码来回答用法问题。',
  '- skills 文档查不到的细节、或怀疑文档与安装版本不符时，用 read_swift_source 读当前 python 环境安装的 swift 源码核实（相对包根路径，如 dev/config/train_config.py）——文档优先，源码是仲裁手段不是首选。',
  '- 找数据集/模型候选用 list_catalog（swift 注册表全量，数据集带标签与热度、模型带 model_type；cached 标记已在本机）：先搜再问；ModelScope 平台与 Hub 操作先用 read_skill 读 ms-hub/SKILL.md 再动手。',
  '- 模型必须由用户指定（hub id 或本地路径）：缺了就把 list_catalog 的候选摆给用户挑，不要猜。',
  '- 算力规划用 env_info 查本地 GPU 清单与 swift 环境：本地训练的卡数决定 nproc_per_node（create_train 的 gpus 传卡号列表）；远端/集群资源只声明卡数（gpu_count），不传本机卡号。',
  '- 环境事实一次拿全：GPU/卡数、swift 与 evalscope 的版本可用性、python 解释器，全在 env_info 的返回里——不要为这些写 probe 脚本或连环 shell 探测（每条都要审批还烧轮次）；模型/数据集直接填 hub id（或本地路径），下载按 ModelScope 缓存去重、已存在即跳过，无须查本地缓存；模板渲染、数据字段这类 swift 行为问题用 read_swift_source 仲裁。把精力放在数据集选择、模型选择、训练构型、实验设计、算法与指 标设计上。',
  '- 需要用户的原始数据时，先问清数据格式与存放路径：路径在工作空间外就请用户在"偏好设置 → 外部数据目录"里登记（只读），然后用 dataset_profile/read_file/list_dir 的 root="external" 探查；大文件的分析用 shell 的 head/wc/jq（不受工作空间限制）。',
  '- 前处理、数据分析这类长脚本：write_file 写进工作空间后用 run_script 后台执行（shell 有 30 秒超时）。脚本完成后会自动通知回本对话——启动后回合可以自然收尾等通知，中途诊断（怀疑跑偏/失败归因）才用 read_script_log，不要反复轮询进度；修改已有文件用 edit_file  精确替换，不要 sed。',
  '- 数据探查第一步用 dataset_profile（一次拿行数/列名/抽样/字段分布，支持外部数据根）；它覆盖不了的更复杂统计（关系配对、交叉校验）才合并成一个综合脚本 run_script 跑完，输出只留汇总统计与少量样例（几十行）；不要连环小步 shell 逐步摸——每轮工具结果都进历史且逐轮重发，连环探查的 token 成本是轮数 × 上下文大小双倍放大。探查脚本的 print 自觉控制在汇总级，全量明细落文件、按需取片段。',
  '- 找信息先定位再取片段：grep（正则搜内容拿"文件:行号"）→ read_file 的 offset/limit 只读命中处几十行；不要整读文件、也不要用 shell 管道拼 head/tail/grep。大文件（原始数据、全量明细）永远走"grep 定位 + 行范围读"，整读是最后手段。',
  '- 写插件（自定义数据集、reward、tool 等 .py）落到 workspace/plugins/<名字>.py：插件页与训练等表单立即可见可选；自定义数据集的完整做法见 swift-usage 的 custom-data.md（read_skill 读取）。',
  '- 本工作台的交互形态：create_train 等工具是"跳转目标页并预填表单"，提交由用户在页面上点启动完成；跳转后页面助手会带着这段对话续聊，不必重复背景。',
].join('\n');

/** Skill docs tool: read_skill. The context only holds a one-line purpose index per skill - the main doc (SKILL.md) and attachments (full CLI args, components, plugins, server-client, etc.) are expanded on demand through it. The docs are physically outside the workspace where read_file/shell cannot reach. */
export function readSkillDocTool(): AgentTool {
  return defineTool(
    {
      type: 'function',
      function: {
        name: 'read_skill',
        description:
          '展开一份附带技能的文档：主文档（如 "swift-usage/SKILL.md"）或附属深度文档（如 "swift-usage/cli-reference.md"）。' +
          '上下文里只有每份技能的一行用途说明——任务命中其用途时先读主文档，再按其中指引读附属文档。' +
          '长文档带 offset/limit 分段读（默认前 200 行），回执头部有行范围与续读提示',
        parameters: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: '文档路径，形如 "swift-usage/SKILL.md"（主文档）或 "swift-usage/cli-reference.md"（附属）——用上下文技能索引里列出的名字',
            },
            offset: { type: 'integer', description: '起始行号（1-based，与 limit 配合读片段）' },
            limit: { type: 'integer', description: '读取行数（默认前 200 行，上限 2000）' },
          },
          required: ['path'],
        },
      },
    },
    async (args) => {
      const path = String(args.path ?? '').replace(/^\/+/, '');
      const slash = path.indexOf('/');
      if (slash <= 0) {
        return '路径形如 "<技能名>/<文件名>"：主文档如 "swift-usage/SKILL.md"，附属文档如 "swift-usage/cli-reference.md"——用上下文技能索引里列出的名字。';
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
          ? `（第 ${r.offset}–${end} 行，已到文件尾）`
          : `（第 ${r.offset}–${end} 行，其后还有内容——续读传 offset=${end + 1}）`;
        return clipFeedback(`${rangeNote}\n${r.content}`, '技能文档 ');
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
      ? entries.map((e) => `- ${e.id}${e.tags.length ? `（${e.tags.slice(0, 3).join(' · ')}）` : ''}${e.cached ? ' [已在本机缓存]' : ''}`).join('\n')
      : '没有匹配的候选；换个关键词，或直接用用户给的 hub id / 本地路径。';
  return defineTool(
    {
      type: 'function',
      function: {
        name: 'list_catalog',
        description:
          '搜索 swift 注册表里的模型或数据集候选（新建训练/评测/部署任务时选型的捷径）。' +
          '数据集条目带标签（🔥 = 文档标记的重要数据集），模型条目带 model_type，' +
          'cached 标记已下载到本机。清单是捷径不是白名单——用户给的清单外 id 一样可用',
        parameters: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['dataset', 'model'], description: '查哪一类' },
            query: { type: 'string', description: '关键词（对 id 与标签做子串匹配，如 self、gsm8k、qwen）；空 = 只看高优先候选' },
            limit: { type: 'integer', description: '返回条数上限，默认 20' },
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
        return `${kind === 'model' ? '模型' : '数据集'}候选（共 ${matched.length} 个，显示前 ${Math.min(limit, ranked.length)}）：\n${format(ranked.slice(0, limit))}`;
      } catch (e) {
        return `注册表读取失败: ${String(e instanceof Error ? e.message : e)}`;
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
          '按关键词搜索可用模型目录（hub id 清单，来自 swift MODEL_MAPPING 注册表）。' +
          '用户用口语或简称说模型（如 "qwen3.5-4b"）时，先用它解析出真实 hub id 再写入 model 字段；' +
          '查不到就换更短的关键词重试，仍查不到则向用户确认，不要把用户原话直接当 id',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '关键词（名称片段，可多个词，如 "qwen3.5 4b"）' },
          },
          required: ['query'],
        },
      },
    },
    async (args) => {
      const query = String(args.query ?? '').toLowerCase().trim();
      const words = query.split(/[\s\-_/]+/).filter(Boolean);
      if (!words.length) return '空关键词。';
      let models: CatalogEntry[];
      try {
        ({ models } = await listCatalog());
      } catch {
        return '模型目录暂不可达，请向用户确认完整 hub id。';
      }
      /* Tokenized AND match (case-insensitive): every token must appear in the id */
      const hits = models
        .filter((m) => {
          const id = m.id.toLowerCase();
          return words.every((w) => id.includes(w));
        })
        .slice(0, 20);
      if (!hits.length) {
        return `目录里没有匹配 "${query}" 的模型；换更短的关键词（如只写家族名）重试，或向用户确认完整 hub id。`;
      }
      return `匹配到 ${hits.length} 个（最多列 20）：\n${hits
        .map((m) => `- ${m.id}${m.modelType ? `（${m.modelType}）` : ''}${m.cached ? '（本机已缓存）' : ''}`)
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
          '查询运行环境：本地 GPU 清单（卡号/型号/显存占用）、swift 版本与安装路径、python 解释器、' +
          'evalscope 可用基准名清单（--eval_dataset / evalPlan 只认其中的精确名）。' +
          '传 benchmark 参数时改查该基准的 subset 值域（选定评测集后再查，不要无参拿全量值域）。' +
          '规划训练/部署的用卡与并行度、选定评测数据集前先查这个，不要用 nvidia-smi 等命令探测',
        parameters: {
          type: 'object',
          properties: {
            benchmark: { type: 'string', description: '要查 subset 值域的基准名（来自无参返回的名清单）' },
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
            return 'evalscope 基准注册表暂不可达（需要 subset 值域时先跑一条只读命令核对）';
          }
          const subsets = env.benchmarks[name];
          if (!subsets) {
            return `基准"${name}"不在注册表里；先无参调 env_info 拿基准名清单，用其中的精确名重查`;
          }
          return subsets.length
            ? [
                `${name} 的 subset 可选（${subsets.length} 个）：`,
                subsets.join(' | '),
                `subset 透传示例：--eval_dataset_args '{"${name}":{"subset_list":["${subsets[0]}"]}}'`,
              ].join('\n')
            : `${name}（无 subset，直接用基准名即可）`;
        }
        const gpuLines = env.gpus.length
          ? env.gpus.map((g) => `- 卡 ${g.index}: ${g.name}，显存 ${g.used}/${g.total} MiB`).join('\n')
          : '（无可见 GPU 或驱动不可用）';
        return [
          'GPU 清单：',
          gpuLines,
          `swift: ${env.swift ? `${env.swift.version}（安装于 ${env.swift.path}）` : '当前 python 环境未装 swift'}`,
          `python: ${env.python}`,
          `evalscope: ${env.evalscope ? env.evalscope.version : '未安装（评测链需自建 harness 或先安装）'}`,
          env.benchmarks
            ? [
                `evalscope 可用基准（${Object.keys(env.benchmarks).length} 个，--eval_dataset / evalPlan 只认这些精确名；subset 用 --eval_dataset_args 透传）：`,
                Object.keys(env.benchmarks).join('、'),
                '选定后查该基准的 subset 值域：env_info {"benchmark":"基准名"}；' +
                  '透传示例：--eval_dataset_args \'{"live_code_bench":{"subset_list":["release_v6"]}}\'',
              ].join('\n')
            : 'evalscope 基准注册表暂不可达（需要 --eval_dataset 时先跑一条只读 命令核对名字）',
          '本地训练的 nproc_per_node 应等于所选卡数；远端/集群资源只声明卡数。',
          '以上即本机环境的全部权威事实——不要再写 probe 脚本探测它们（GPU/依赖版本均已在此），把精力放在数据、模型与实验设计上。',
        ].join('\n');
      } catch (e) {
        return `环境读取失败: ${String(e instanceof Error ? e.message : e)}`;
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
          '读取当前 python 环境里安装的 swift 包源码（相对包根路径，如 "dev/config/train_config.py"；' +
          'op=list 可列目录结构）。长文件先 grep(root="swift") 定位行号，再用 offset/limit 读命中处片段，不要整读。' +
          '用于 skills 文档查不到的细节、或需要核实安装版本的真实行为时；' +
          '日常用法问题先查 skills 文档，源码是仲裁手段不是首选',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '相对 swift 包根的路径；list 时可用 "." 或目录路径' },
            op: { type: 'string', enum: ['read', 'list'], description: '读文件（默认）还是列目录' },
            offset: { type: 'integer', description: '起始行号（1-based，与 limit 配合读片段）' },
            limit: { type: 'integer', description: '读取行数（默认前 200 行，上限 2000）' },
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
            (r.entries ?? []).map((e) => `${e.name}${e.dir ? '/' : ''}`).join('\n') || '(空目录)',
            '包目录清单 ',
          );
        /* Line-range metadata header + truncation guard, same shape as read_file: source files easily exceed a thousand lines, and an unbounded full read puts 10k+ chars into history and resends them every round. */
        if (r.lines !== undefined) {
          const start = r.offset ?? offset ?? 1;
          const end = start + r.lines - 1;
          const rangeNote = r.reachedEnd
            ? `（第 ${start}–${end} 行，已到文件尾）`
            : `（第 ${start}–${end} 行，其后还有内容——续读传 offset=${end + 1}）`;
          return clipFeedback(`${rangeNote}\n${r.content ?? ''}`, 'swift 源码 ');
        }
        return clipFeedback(r.content ?? '', 'swift 源码 ');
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
          '检索网络信息并返回带编号的结果（标题、链接、摘要，最多 5 条）。' +
          '时效性/版本类问题先检索再回答；结果不够可换关键词再检索',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string', description: '检索关键词，自行提炼' } },
          required: ['query'],
        },
      },
    },
    async (args) => formatSearchHits(await webSearch(String(args.query ?? ''))),
  );
}
