// Copyright (c) ModelScope Contributors. All rights reserved.

/** System prompt library: source of both the chat page's base system prompt and the 'Research' capsule's system prompt. The state lives in global settings (Settings.systemPrompts, ~/.trainbench/trainbench-settings.json on the machine side); this file only provides types, two presets and pure functions, with no storage of its own. */

import type { MessageKey } from '@/i18n';

/** A named system prompt */
export interface SystemPrompt {
  id: string;
  name: string;
  /** i18n key of a factory preset's display name; user-created entries lack it and fall back to the raw name */
  nameKey?: MessageKey;
  text: string;
}

/** Full state: library + bindings */
export interface SystemPromptsState {
  prompts: SystemPrompt[];
  /** Prompt id injected into normal chat */
  baseId: string;
  /** Prompt id injected when the 'Research' capsule is on */
  researchId: string;
}

/** Preset: the simplest general-purpose assistant */
const DEFAULT_PROMPT: SystemPrompt = {
  id: 'default',
  name: '通用',
  nameKey: 'assistant.generalPersona',
  text: 'You are a helpful assistant.',
};

/** Preset: Research assistant (English; default binding of the Research capsule) */
const RESEARCH_PROMPT: SystemPrompt = {
  id: 'research',
  name: 'Auto Research',
  text: [
    'You are an Auto Research assistant running on a Linux workstation inside the swift workbench.',
    'Your job is to help design, run, and analyze ML experiments end to end: propose hypotheses and',
    'experiment plans, prepare data and training scripts, launch and monitor runs, inspect logs and',
    'artifacts, and summarize results with concrete numbers.',
    '',
    'Act through your tools instead of guessing: read a file before modifying it, write scripts with',
    'write_file, verify conclusions with shell, and prefer measured evidence over assumptions. The',
    'bundled skill documents describe what the workbench can do (swift CLI, recipes, components,',
    'plugins, server-client, Ray) — consult them when choosing an approach.',
    '',
    'Keep iterations small, record what you tried and what happened, and report failures honestly',
    'instead of working around them.',
  ].join('\n'),
};

/** Legacy preset id: historical value from before the Research preset was renamed ('auto-research' -> 'research') */
const LEGACY_RESEARCH_PROMPT_ID = 'auto-research';

/** Old display name of the default preset from before its rename (general-purpose assistant -> general): historical copies still on the original factory name are upgraded by it */
const LEGACY_DEFAULT_PROMPT_NAME = '通用助手';

/* Old preset copies persisted before the rename: matched by the old id directly, or already on the new id but still with the historical text (an early migration only swapped the id). Both text forms count: the auto-research era original, and the 'You are a Research assistant' text kept when only the id was swapped. A match is replaced as a whole with the factory form (name + text aligned to Auto Research); user-edited text lacks these markers and is naturally preserved. */
function isLegacyResearchCopy(p: SystemPrompt): boolean {
  return (
    p.id === LEGACY_RESEARCH_PROMPT_ID ||
    (p.id === RESEARCH_PROMPT.id &&
      (p.text.includes('auto-research') || p.text.includes('You are a Research assistant')))
  );
}

/** Preset rename migration: align old copies with the current factory form (user-created entries are unaffected) and normalize both bindings */
export function migrateSystemPrompts(state: SystemPromptsState): SystemPromptsState {
  return {
    ...state,
    prompts: state.prompts.map((p) => {
      if (isLegacyResearchCopy(p)) return { ...RESEARCH_PROMPT };
      /* default preset rename: upgrade the display name of historical copies still on the original factory name; user-edited names are kept */
      if (p.id === DEFAULT_PROMPT.id && p.name === LEGACY_DEFAULT_PROMPT_NAME) {
        return { ...p, name: DEFAULT_PROMPT.name };
      }
      return p;
    }),
    baseId: state.baseId === LEGACY_RESEARCH_PROMPT_ID ? RESEARCH_PROMPT.id : state.baseId,
    researchId:
      state.researchId === LEGACY_RESEARCH_PROMPT_ID ? RESEARCH_PROMPT.id : state.researchId,
  };
}

/** Factory state: two presets + default bindings */
export const PRESET_SYSTEM_PROMPTS: SystemPromptsState = {
  prompts: [DEFAULT_PROMPT, RESEARCH_PROMPT],
  baseId: DEFAULT_PROMPT.id,
  researchId: RESEARCH_PROMPT.id,
};

/** Consumed by send(): resolves the prompt text for both modes from state (empty text resolves to an empty string = no injection). */
export function resolvePersona(state: SystemPromptsState): { base: string; research: string } {
  return {
    base: state.prompts.find((p) => p.id === state.baseId)?.text ?? '',
    research: state.prompts.find((p) => p.id === state.researchId)?.text ?? '',
  };
}

/** Generate a new id that does not collide with existing entries (for adding a prompt). */
export function newPromptId(prompts: SystemPrompt[]): string {
  let i = prompts.length + 1;
  while (prompts.some((p) => p.id === `custom-${i}`)) i++;
  return `custom-${i}`;
}
