// Copyright (c) ModelScope Contributors. All rights reserved.

import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { ConfigFormShell } from '@/components/ConfigFormShell';
import { Field, FieldStack } from '@/components/FormField';
import { TagInput } from '@/components/SearchSelect';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { MODULES } from '@/theme/modules';
import { listPlugins, savePlugin } from '@/api/plugins';
import { useT } from '@/i18n';
import { useSettings } from '@/settings/SettingsContext';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/** Type tag candidates: common kinds of swift plugin extension points - PluginRegistry's built-in kinds (reward/prm/tool/sampler/loss/callback/param_groups/harness) + function-style registrars (model/dataset/template). Not exhaustive: the mechanism is extensible and third parties can register_kind to define new kinds. Tags on this page can only be picked from this list (TagInput allowCustom=false); tagging other kinds requires extending the list. */
const TAG_OPTIONS = [
  { value: 'model' },
  { value: 'dataset' },
  { value: 'template' },
  { value: 'reward' },
  { value: 'prm' },
  { value: 'tool' },
  { value: 'sampler' },
  { value: 'loss' },
  { value: 'callback' },
  { value: 'param_groups' },
  { value: 'harness' },
];

/** Plugin registry page; create (/plugins/new) and edit (/plugins/:id/edit) share this component, in the same shell as the scripts module's NewPage (ConfigFormShell: back button/header/wide column fully automatic). id is the primary key: read-only in edit mode (renaming means adding a new entry); returns to the list on successful save. In expo mode saving is a write endpoint (server 403), so the save button is disabled with a hover explanation. */
export function PluginsNewPage() {
  const { t } = useT();
  const navigate = useNavigate();
  const { mode } = useSettings();
  const { id: editId } = useParams();
  const [id, setId] = useState('');
  const [source, setSource] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  /* Edit mode: load the entry to backfill the form; if not found (deleted/renamed) return to the list */
  useEffect(() => {
    if (!editId) return;
    listPlugins()
      .then((list) => {
        const p = list.find((x) => x.id === editId);
        if (!p) {
          toast.error(t('pg.gone', { id: editId }));
          navigate('/plugins');
          return;
        }
        setId(p.id);
        setSource(p.source);
        setTags(p.tags);
        setNote(p.note ?? '');
      })
      .catch((e) => {
        toast.error(String(e));
        navigate('/plugins');
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editId]);

  const submit = async () => {
    if (!source.trim()) {
      toast.error(t('pg.errSource'));
      return;
    }
    setSaving(true);
    try {
      await savePlugin({
        ...(id.trim() ? { id: id.trim() } : {}),
        source: source.trim(),
        tags,
        note,
      });
      toast.success(t('common.saved', { name: id.trim() || source.trim() }));
      navigate('/plugins');
    } catch (e) {
      toast.error(String(e));
    } finally {
      setSaving(false);
    }
  };

  /* How this entry ends up on the task command line - the registry page's 'will run' preview */
  const preview = useMemo(
    () => (source.trim() ? `--external_plugins ${source.trim()}` : t('pg.previewHint')),
    [source, t],
  );

  return (
    <ConfigFormShell
      module={MODULES.plugins}
      title={editId ? t('common.editing', { id: editId }) : t('pg.add')}
      desc={t('pg.desc')}
      preview={preview}
      /* Plugin registry has no AI assistant tool surface: an empty array is the explicit contract of the shell */
      fields={[]}
      onSubmit={() => void submit()}
      actions={
        /* Save disabled in expo mode: registering writes a surface shared by the runtime machine and the server already returns 403; a direct /plugins/new URL must also be blocked (the disabled list entry is only the first line). */
        mode === 'expo' ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex cursor-not-allowed">
                <Button disabled>{t('common.save')}</Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>{t('pg.expoDisabled')}</TooltipContent>
          </Tooltip>
        ) : (
          <Button onClick={() => void submit()} disabled={saving || (!!editId && !source)}>
            {t('common.save')}
          </Button>
        )
      }
      sections={[
        {
          title: t('pg.secSource'),
          content: (
            <FieldStack>
              <Field label={t('common.name')} hint={t('pg.nameHint')}>
                <Input
                  value={id}
                  disabled={!!editId}
                  placeholder={t('pg.namePh')}
                  onChange={(e) => setId(e.target.value)}
                  className="h-8 text-[13px]"
                />
              </Field>
              <Field
                label={t('pg.sourceLabel')}
                hint={t('pg.sourceHint')}
              >
                <Input
                  value={source}
                  placeholder={t('pg.sourcePh')}
                  onChange={(e) => setSource(e.target.value)}
                  className="h-8 font-mono text-[13px]"
                />
              </Field>
              <Field label={t('pg.tagsLabel')} hint={t('pg.tagsHint')}>
                <TagInput
                  values={tags}
                  onChange={setTags}
                  options={TAG_OPTIONS}
                  placeholder={t('pg.tagsPh')}
                  allowCustom={false}
                  filterMode="prefix"
                  emptyHint={t('select.pick')}
                />
              </Field>
              <Field label={t('common.note')}>
                <Input
                  value={note}
                  placeholder={t('pg.notePh')}
                  onChange={(e) => setNote(e.target.value)}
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
