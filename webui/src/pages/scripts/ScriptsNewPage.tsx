// Copyright (c) ModelScope Contributors. All rights reserved.

import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Play } from 'lucide-react';
import { toast } from 'sonner';
import { ConfigFormShell } from '@/components/ConfigFormShell';
import type { ConfigField } from '@/components/PageAssistant';
import { Field, FieldStack } from '@/components/FormField';
import { TagInput, SearchSelect } from '@/components/SearchSelect';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { MODULES } from '@/theme/modules';
import { listScriptCandidates, listScripts, startScript } from '@/api/scripts';
import { pushRecent } from '@/store/recent';
import { useT } from '@/i18n';

/** New script task: a script path inside the workspace (file or multi-file directory; directories locate the entry by convention: main.py / run.py / __main__.py first for python, then main.sh / run.sh / main.js / index.js for shell/node). Runs as a background task: any language (interpreter dispatched by extension), no time limit, live logs, stoppable anytime. New scripts are written with the agent in chat (write_file to the workspace, then rerun here) - paste/upload entries have been removed. */
export function ScriptsNewPage() {
  const { t } = useT();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  /* Template clone entry: 'New from template' on list/detail passes ?from=<task id> to prefill */
  const from = searchParams.get('from');
  const [script, setScript] = useState('');
  const [args, setArgs] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  /* Path field dropdown candidates: script files in the workspace (common script extensions, any language). Left empty on load failure; manual input is unaffected */
  const [candidates, setCandidates] = useState<string[]>([]);

  useEffect(() => {
    listScriptCandidates()
      .then(setCandidates)
      .catch(() => {
        /* Candidates are a shortcut, not a whitelist: fall back to manual input when they can't be fetched */
      });
  }, []);

  useEffect(() => {
    if (!from) return;
    listScripts()
      .then((tasks) => {
        const t = tasks.find((x) => x.id === from);
        if (!t) return; /* The in-memory task table is cleared on restart: silently falls back to a plain new task */
        setScript(t.script);
        setArgs([...t.args]);
      })
      .catch(() => {
        /* Backend unreachable: keep the form empty */
      });
  }, [from]);

  /* Interpreter dispatch for the command preview: same rule as the server's scriptCommand (python uses -u unbuffered) */
  const commandFor = (p: string) => {
    const dot = p.lastIndexOf('.');
    const ext = dot > p.lastIndexOf('/') ? p.slice(dot).toLowerCase() : '';
    const tail = args.length ? ` ${args.join(' ')}` : '';
    if (ext === '.sh' || ext === '.bash') return `bash ${p}${tail}`;
    if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return `node ${p}${tail}`;
    if (ext !== '.py') return `${p}${tail}`;
    return `python -u ${p}${tail}`;
  };

  const preview = useMemo(
    () => (script.trim() ? commandFor(script.trim()) : t('sc.cmdHint')),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [script, args],
  );

  const submit = async () => {
    if (!script.trim()) {
      toast.error(t('sc.errPath'));
      return;
    }
    const scriptPath = script.trim();
    setSubmitting(true);
    try {
      /* Display name is persisted with the task so the list can read it */
      const id = await startScript(
        scriptPath,
        args.length ? args : undefined,
        undefined,
        undefined,
        name.trim() || undefined,
      );
      pushRecent({
        id: `scripts:${id}`,
        label: name.trim() || t('sc.taskLabel', { path: scriptPath }),
        path: `/scripts/${id}/log`,
      });
      toast.success(t('sc.started'));
      navigate('/scripts');
    } catch (e) {
      toast.error(String(e));
    } finally {
      setSubmitting(false);
    }
  };

  const fields: ConfigField[] = [
    { key: 'script', label: t('sc.script'), value: script, apply: setScript },
    { key: 'args', label: t('sc.args'), value: args.join(' '), apply: (v) => setArgs(v.split(/[\s,]+/).filter(Boolean)) },
  ];

  return (
    <ConfigFormShell
      module={MODULES.scripts}
      title={t('sc.newScript')}
      desc={t('sc.desc')}
      preview={preview}
      fields={fields}
      onSubmit={() => void submit()}
      actions={
        <Button onClick={() => void submit()} disabled={submitting}>
          <Play /> {submitting ? t('tn.launching') : t('sc.launchBtn')}
        </Button>
      }
      sections={[
        {
          title: t('sc.secSource'),
          content: (
            <FieldStack>
              <Field label={t('sc.pathLabel')} hint={t('sc.pathHint')}>
                <SearchSelect
                  value={script}
                  onChange={setScript}
                  options={candidates.map((s) => ({ value: s, label: s.split('/').pop() }))}
                  placeholder={t('sc.pathPh')}
                />
              </Field>
            </FieldStack>
          ),
        },
        {
          title: t('sc.secRun'),
          content: (
            <FieldStack>
              <Field label={t('sc.args')} hint={t('sc.argsHint')}>
                <TagInput values={args} onChange={setArgs} options={[]} placeholder="--data a.jsonl --limit 100" />
              </Field>
              <Field label={t('sc.nameLabel')} hint={t('sc.nameHint')}>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t('sc.namePh')}
                  className="h-8 text-[13px]"
                />
              </Field>
            </FieldStack>
          ),
        },
      ]}
    />
  );
}
