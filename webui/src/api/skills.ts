// Copyright (c) ModelScope Contributors. All rights reserved.

/** Frontend client for the skill list (GET /api/skills). Skills are resolved server-side: the swift group comes from skills/ in the swift repo (edits show up live during development here), the modelscope group from copies made by fetch-skills into public/. The system prompt uses indexed on-demand expansion: each skill keeps only one usage line resident (frontmatter description); the body (SKILL.md and attached docs) is read on demand via the read_skill tool. */

import { apiBase } from './base';
import { tStatic } from '../i18n/static';

/** One skill. description is the one-line usage from frontmatter; content is the full SKILL.md */
export interface SkillEntry {
  group: 'swift' | 'modelscope' | 'huggingface';
  name: string;
  description: string;
  content: string;
  files: string[];
}

/** One page of skill docs (line window, same semantics as fs read) */
export interface SkillDocPage {
  content: string;
  offset: number;
  lines: number;
  reachedEnd: boolean;
}

export async function listSkills(): Promise<SkillEntry[]> {
  const res = await fetch(apiBase() + '/api/skills');
  if (!res.ok) throw new Error(tStatic('api.skillListFailed', { status: res.status }));
  const body = (await res.json()) as { skills: SkillEntry[] };
  return body.skills ?? [];
}

/** Read a skill's doc (for the agent's read_skill tool): the SKILL.md main doc or an attached .md. offset/limit are a line window (first 200 lines by default, 2000 max): the main doc can reach tens of thousands of characters, and reading it whole would flood the context. */
export async function readSkillDoc(
  skill: string,
  file: string,
  opts?: { offset?: number; limit?: number },
): Promise<SkillDocPage> {
  /* The agent's read_skill tool is also used on the engine (node) side: must go through apiBase to build an absolute URL */
  const res = await fetch(
    `${apiBase()}/api/skills/doc?skill=${encodeURIComponent(skill)}&file=${encodeURIComponent(file)}` +
      `${opts?.offset ? `&offset=${opts.offset}` : ''}` +
      `${opts?.limit ? `&limit=${opts.limit}` : ''}`,
  );
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? tStatic('api.skillDocFailed', { status: res.status }));
  return (await res.json()) as SkillDocPage;
}

/** Group name -> display label */
const GROUP_LABEL: Record<SkillEntry['group'], string> = {
  swift: 'swift',
  modelscope: 'modelscope',
  huggingface: 'huggingface',
};

/** Fallback when description is missing: the first 240 characters of the SKILL.md body (frontmatter stripped) */
function fallbackDescription(content: string): string {
  const body = content.replace(/^---\n[\s\S]*?\n---\n/, '').trim();
  return body ? `${body.slice(0, 240)}${body.length > 240 ? '…' : ''}` : '(no description: read the main doc to learn its purpose)';
}

/** Assembles the skill list into the system prompt section: indexed on-demand expansion. Each skill injects only one usage line + the list of readable docs; the body is read via the read_skill tool (main doc path like "swift-usage/SKILL.md", long docs in offset/limit windows). Keeps the resident footprint at the ~1k-character level (full-text residency was ~60k characters, about 15k tokens, and permanently ate the context budget); the cap is a runaway guard, not routine truncation. */
export function buildSkillsSystem(skills: SkillEntry[], maxLength = 120000): string {
  if (!skills.length) return '';
  const sections = skills.map((s) => {
    const desc = s.description.trim() || fallbackDescription(s.content);
    const docs = [
      `Main doc: ${s.name}/SKILL.md`,
      ...(s.files.length
        ? [`Attached in-depth docs (full CLI arguments, components, plugins, server-client, platform operations, etc.): ${s.files.map((f) => `${s.name}/${f}`).join(', ')}`]
        : []),
    ].join('\n');
    return [`### [${GROUP_LABEL[s.group]}] ${s.name}`, `Purpose: ${desc}`, `Readable docs (via the read_skill tool; long docs in offset/limit windows):\n${docs}`].join('\n');
  });
  let text = [
    '## Bundled skills (indexed, expanded on demand)',
    'This workbench bundles the skills below; only a one-line purpose per skill stays in the context, the bodies are not resident.',
    'When the current task matches a skill\'s purpose line, first read its main doc with read_skill',
    '(path like "swift-usage/SKILL.md"), then follow its guidance to the attached in-depth docs. Before answering questions on swift usage, plugin development, custom datasets or ModelScope platform operations,',
    'check the matching skill first instead of guessing from memory or swift --help.',
    '',
    ...sections,
  ].join('\n');
  if (text.length > maxLength) {
    text = `${text.slice(0, maxLength)}\n\n(Skill index too long, truncated; the files in the workbench are the complete list)`;
  }
  return text;
}
