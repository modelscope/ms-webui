// Copyright (c) ModelScope Contributors. All rights reserved.

/** TrainBench backend client for the Challenger component template library. Templates are read-only on the server (TrainBench/challenger-templates/, shipped with the npm package); install copies them into workspace/challenger/ so the model can see and extend them via read_file/edit_file. Guardrails are built into the components (eval-set isolation / forced new directory / schema validation). */

import { apiBase } from './base';
import { tStatic } from '../i18n/static';

export interface ChallengerTemplate {
  name: string;
  desc: string;
  usage: string;
  guards: string;
}

export async function listChallengers(): Promise<ChallengerTemplate[]> {
  const res = await fetch(apiBase() + '/api/challenger');
  if (!res.ok) throw new Error(tStatic('api.loadTemplatesFailed', { status: res.status }));
  return (await res.json()).challengers;
}

/** Install a template to workspace/challenger/<name>.py; returns an error message if it already exists (extended version) */
export async function installChallenger(name: string): Promise<string> {
  const res = await fetch(apiBase() + '/api/challenger', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.installFailed'));
  return (await res.json()).path;
}
